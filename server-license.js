import crypto from 'crypto';
import os from 'os';
import fs from 'fs';
import path from 'path';
import { execSync, execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Prefer server-side ARKA_LICENSE_SALT env var; fallback keeps existing activated production licenses valid
const MASTER_SALT = (process.env.ARKA_LICENSE_SALT || '').trim() || 'ARKA_ENTERPRISE_OFFLINE_SECRET_2026_HARDWARE_LOCK_#POS_SALT!';
const LICENSE_DATA_DIR = (process.env.ARKA_DATA_DIR || '').trim() || path.join(__dirname, 'data');
const LICENSE_FILE_PATH = path.join(LICENSE_DATA_DIR, 'arka_server_license.json');

// Cache hardware ID in memory after first detection
let cachedMachineId = null;

/**
 * Safely runs a system command and returns trimmed stdout (hidden console window on Windows)
 */
function safeExec(cmd) {
  try {
    return execSync(cmd, {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    }).trim();
  } catch (e) {
    return '';
  }
}

// Matches common virtual/VPN network interface names whose MACs appear/disappear when VPN is toggled
const VIRTUAL_IFACE_PATTERN = /(^|[-_\s])(tun|tap|wg|wireguard|ppp|veth|docker|br-|virbr|tailscale|zerotier|utun|ipsec|clash|sing|meta|v2ray|xray|openvpn|nordlynx|proton|warp|cloudflare|wintun|vboxnet|vmnet|hyper-v|wsl|teredo|isatap|softether|hamachi|outline|nekobox|hiddify|amnezia)/i;

let cachedPhysicalMachineId = null;
let cachedStableHardwareHash = null;

function collectBaseHardwareTokens() {
  const tokens = [];
  const platform = os.platform();

  if (platform === 'win32') {
    const mguidOut = safeExec('reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid');
    if (mguidOut) {
      const match = mguidOut.match(/MachineGuid\s+REG_SZ\s+([A-Fa-f0-9-]+)/i);
      if (match && match[1]) {
        tokens.push(`MGUID:${match[1].trim()}`);
      }
    }
    if (process.env.COMPUTERNAME) {
      tokens.push(`HOST:${process.env.COMPUTERNAME.trim()}`);
    }
    if (process.env.PROCESSOR_IDENTIFIER) {
      tokens.push(`CPU:${process.env.PROCESSOR_IDENTIFIER.trim()}`);
    }
  } else {
    const machineIdLinux = safeExec('cat /etc/machine-id 2>/dev/null || cat /var/lib/dbus/machine-id 2>/dev/null');
    if (machineIdLinux) tokens.push(`LNX_ID:${machineIdLinux}`);
    const cpuInfo = safeExec('grep "model name" /proc/cpuinfo | head -n 1');
    if (cpuInfo) tokens.push(`LNX_CPU:${cpuInfo}`);
  }

  tokens.push(`ARCH:${os.arch()}`);
  tokens.push(`CPUS:${os.cpus().length}-${os.cpus()[0]?.model || ''}`);
  return tokens;
}

function formatMachineIdFromHash(hashHex) {
  const hash = String(hashHex || '').toUpperCase();
  return `ARKA-SRV-${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}`;
}

/**
 * Stable hardware hash independent of VPN/virtual network adapters (MachineGuid / machine-id + CPU + Host)
 */
export function getStableBaseHardwareHash() {
  if (cachedStableHardwareHash) return cachedStableHardwareHash;
  const baseTokens = collectBaseHardwareTokens();
  cachedStableHardwareHash = crypto.createHash('sha256').update(baseTokens.join('|')).digest('hex').toUpperCase();
  return cachedStableHardwareHash;
}

/**
 * Gathers immutable hardware traits from the server machine (physical interfaces preferred, VPN-safe)
 */
export function getHardwareFingerprint() {
  if (cachedMachineId) {
    return cachedMachineId;
  }

  const baseTokens = collectBaseHardwareTokens();
  const networkInterfaces = os.networkInterfaces();
  const physicalMacs = [];
  const allMacs = [];

  for (const name of Object.keys(networkInterfaces)) {
    const isVirtual = VIRTUAL_IFACE_PATTERN.test(name);
    for (const net of networkInterfaces[name] || []) {
      if (!net.internal && net.mac && net.mac !== '00:00:00:00:00:00') {
        const mac = net.mac.toLowerCase();
        allMacs.push(mac);
        if (!isVirtual) physicalMacs.push(mac);
      }
    }
  }
  physicalMacs.sort();
  allMacs.sort();

  const physTokens = physicalMacs.length > 0 ? [...baseTokens, `MACS:${physicalMacs.join(',')}`] : [...baseTokens];
  cachedPhysicalMachineId = formatMachineIdFromHash(crypto.createHash('sha256').update(physTokens.join('|')).digest('hex'));

  // Primary fingerprint excludes virtual VPN adapters so turning VPN on/off never invalidates new licenses
  cachedMachineId = cachedPhysicalMachineId;

  // Keep legacy fingerprint (all MACs) computed only for checking previously issued licenses
  if (allMacs.length > 0 && allMacs.join(',') !== physicalMacs.join(',')) {
    const legacyTokens = [...baseTokens, `MACS:${allMacs.join(',')}`];
    cachedMachineIdLegacy = formatMachineIdFromHash(crypto.createHash('sha256').update(legacyTokens.join('|')).digest('hex'));
  } else {
    cachedMachineIdLegacy = cachedPhysicalMachineId;
  }

  return cachedMachineId;
}

let cachedMachineIdLegacy = null;

/**
 * Calculates the exact valid license activation key for a given machine ID
 */
export function computeActivationKey(machineId) {
  const cleanId = (machineId || '').trim().toUpperCase();
  const hmac = crypto.createHmac('sha256', MASTER_SALT);
  hmac.update(`SERVER_LICENSE:${cleanId}`);
  const signature = hmac.digest('hex').toUpperCase();

  const k1 = signature.slice(0, 4);
  const k2 = signature.slice(6, 10);
  const k3 = signature.slice(12, 16);
  const k4 = signature.slice(18, 22);

  return `ARKA-KEY-${k1}-${k2}-${k3}-${k4}`;
}

/**
 * Verifies if a given activation key is valid for this specific hardware
 */
export function verifyActivationKey(machineId, activationKey) {
  if (!machineId || !activationKey) return false;
  const expectedKey = computeActivationKey(machineId);
  const cleanInput = activationKey.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  return cleanInput === expectedKey;
}

/**
 * Returns all potential persistent license file paths across OS and user profile
 */
function getPersistentLicensePaths() {
  const paths = [LICENSE_FILE_PATH];
  if (os.platform() === 'win32') {
    if (process.env.PROGRAMDATA) {
      paths.push(path.join(process.env.PROGRAMDATA, 'ArkaPOS', 'arka_server_license.json'));
    }
    if (process.env.APPDATA) {
      paths.push(path.join(process.env.APPDATA, 'ArkaPOS', 'arka_server_license.json'));
    }
    if (process.env.LOCALAPPDATA) {
      paths.push(path.join(process.env.LOCALAPPDATA, 'com.arka.restaurantpos', 'arka_server_license.json'));
      paths.push(path.join(process.env.LOCALAPPDATA, 'ArkaPOS', 'arka_server_license.json'));
    }
  } else {
    // Linux / Unix persistent OS-level paths outside /opt/arka-pos so reinstallation on same VPS never asks again
    paths.push('/etc/arka-pos/arka_server_license.json');
    paths.push('/var/lib/arka-pos/arka_server_license.json');
    if (process.env.HOME) {
      paths.push(path.join(process.env.HOME, '.config', 'arka-pos', 'arka_server_license.json'));
    }
  }
  return paths;
}

/**
 * Reads permanent activation key from Windows Registry (HKCU/HKLM)
 */
function readWindowsRegistryLicense() {
  if (os.platform() !== 'win32') return null;
  const regPaths = [
    'HKCU\\Software\\ArkaRestaurantPOS',
    'HKLM\\SOFTWARE\\ArkaRestaurantPOS'
  ];
  for (const regPath of regPaths) {
    const out = safeExec(`reg query "${regPath}" /v LicenseKey`);
    if (out) {
      const match = out.match(/LicenseKey\s+REG_SZ\s+([A-Za-z0-9-]+)/i);
      if (match && match[1]) {
        return match[1].trim().toUpperCase();
      }
    }
  }
  return null;
}

/**
 * Checks current server license status on disk and permanent system registry
 */
export function checkServerLicenseStatus() {
  const machineId = getHardwareFingerprint();
  const legacyMachineId = cachedMachineIdLegacy || machineId;
  const stableHash = getStableBaseHardwareHash();
  const allPaths = getPersistentLicensePaths();

  const matchesThisMachine = (licenseData) => {
    if (!licenseData || !licenseData.licenseKey || !licenseData.machineId) return false;
    // Key must genuinely match the machineId stored in the license file
    if (!verifyActivationKey(licenseData.machineId, licenseData.licenseKey)) return false;
    // Exact match with physical (VPN-safe) ID
    if (licenseData.machineId === machineId) return true;
    // Backward compatibility: exact match with legacy (all-MACs) ID
    if (licenseData.machineId === legacyMachineId) return true;
    // VPN resilience: if stable base hardware hash (MachineGuid / machine-id + CPU + Host) matches,
    // accept the license even if VPN/TAP/TUN/WireGuard interfaces appeared or disappeared
    if (licenseData.stableHardwareHash && licenseData.stableHardwareHash === stableHash) return true;
    return false;
  };

  // 1. Check existing disk files
  for (const filePath of allPaths) {
    if (fs.existsSync(filePath)) {
      try {
        const content = fs.readFileSync(filePath, 'utf8');
        const licenseData = JSON.parse(content);
        if (matchesThisMachine(licenseData)) {
          // Upgrade record in-place with stableHardwareHash so future VPN toggles stay locked safely
          const needsUpgrade = !licenseData.stableHardwareHash;
          if (filePath !== LICENSE_FILE_PATH || needsUpgrade) {
            try {
              const dataDir = path.dirname(LICENSE_FILE_PATH);
              if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
              const upgraded = needsUpgrade ? { ...licenseData, stableHardwareHash: stableHash } : licenseData;
              fs.writeFileSync(LICENSE_FILE_PATH, JSON.stringify(upgraded, null, 2), 'utf8');
            } catch (e) {}
          }
          return {
            isActivated: true,
            machineId: licenseData.machineId,
            activatedAt: licenseData.activatedAt || null,
            licenseKey: licenseData.licenseKey
          };
        }
      } catch (e) {}
    }
  }

  // 2. Hardware Reinstallation Recovery: Check Windows Registry
  const regKey = readWindowsRegistryLicense();
  if (regKey && (verifyActivationKey(machineId, regKey) || verifyActivationKey(legacyMachineId, regKey))) {
    const matchedId = verifyActivationKey(machineId, regKey) ? machineId : legacyMachineId;
    const licensePayload = {
      machineId: matchedId,
      licenseKey: regKey,
      activatedAt: new Date().toISOString(),
      status: 'active',
      serverPlatform: os.platform(),
      restoredFromHardwareRegistry: true,
      stableHardwareHash: stableHash,
      hardwareSignature: crypto.createHash('md5').update(matchedId).digest('hex')
    };
    try {
      const dataDir = path.dirname(LICENSE_FILE_PATH);
      if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(LICENSE_FILE_PATH, JSON.stringify(licensePayload, null, 2), 'utf8');
    } catch (e) {}

    return {
      isActivated: true,
      machineId: matchedId,
      activatedAt: licensePayload.activatedAt,
      licenseKey: regKey
    };
  }

  return {
    isActivated: false,
    machineId,
    activatedAt: null,
    licenseKey: null
  };
}

/**
 * Activates the server with the given activation key and writes to all persistent storage
 */
export function activateServerLicense(activationKey) {
  const machineId = getHardwareFingerprint();
  const legacyMachineId = cachedMachineIdLegacy || machineId;
  const matchedId = verifyActivationKey(machineId, activationKey)
    ? machineId
    : verifyActivationKey(legacyMachineId, activationKey)
      ? legacyMachineId
      : null;

  if (!matchedId) {
    return {
      success: false,
      error: 'INVALID_KEY',
      message: 'کد فعال‌سازی وارد شده با شناسه سخت‌افزاری این سرور مطابقت ندارد.'
    };
  }

  const cleanKey = activationKey.trim().toUpperCase();
  const licensePayload = {
    machineId: matchedId,
    licenseKey: cleanKey,
    activatedAt: new Date().toISOString(),
    status: 'active',
    serverPlatform: os.platform(),
    stableHardwareHash: getStableBaseHardwareHash(),
    hardwareSignature: crypto.createHash('md5').update(matchedId).digest('hex')
  };

  const payloadStr = JSON.stringify(licensePayload, null, 2);

  // 1. Write to all persistent file paths
  const allPaths = getPersistentLicensePaths();
  let savedAny = false;
  for (const p of allPaths) {
    try {
      const dir = path.dirname(p);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(p, payloadStr, 'utf8');
      savedAny = true;
    } catch (e) {}
  }

  // 2. Permanently record in Windows Registry (persists even if app is completely uninstalled/reinstalled)
  if (os.platform() === 'win32') {
    const regKey = 'HKCU\\Software\\ArkaRestaurantPOS';
    const regWrites = [
      ['LicenseKey', String(cleanKey)],
      ['MachineId', String(machineId)],
      ['ActivatedAt', String(licensePayload.activatedAt)]
    ];
    for (const [valName, valData] of regWrites) {
      try {
        execFileSync('reg', ['add', regKey, '/v', valName, '/t', 'REG_SZ', '/d', valData, '/f'], {
          stdio: 'ignore',
          timeout: 3000,
          windowsHide: true
        });
      } catch {}
    }
  }

  if (!savedAny) {
    return {
      success: false,
      error: 'WRITE_ERROR',
      message: 'خطا در ذخیره فایل لایسنس سرور روی دیسک.'
    };
  }

  return {
    success: true,
    message: 'سرور آرکا با موفقیت فعال‌سازی گردید و به سخت‌افزار این سیستم متصل شد.',
    data: licensePayload
  };
}

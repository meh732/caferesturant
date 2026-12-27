import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const EDITION_FILE = path.join(ROOT, 'electron', 'edition.json');

const args = process.argv.slice(2).map((a) => String(a).trim().toLowerCase());
const checkOnly = args.includes('--check');
const target = args.find((a) => !a.startsWith('--')) || 'all';
if (!['server', 'client', 'all'].includes(target)) {
  console.error('Usage: node scripts/build-electron.mjs <server|client|all> [--check]');
  process.exit(1);
}

const REQUIRED_SERVER_FILES = [
  'main.cjs',
  'package.json',
  'server.js',
  'server-pg.js',
  'server-merge.js',
  'server-license.js',
  'pos-terminal-bridge.js',
  'electron/main.cjs',
  'electron/preload.cjs',
  'electron/server-daemon.cjs',
  'electron/installer-server.nsh',
  'electron/setup-win-background-service.ps1',
  'electron/resources/icon.ico',
  'electron/resources/icon.png',
  'src-tauri/resources/setup-win-postgres.ps1',
  'src-tauri/icons/icon.ico',
  'src-tauri/icons/icon.png',
  'public/activate.html'
];

const REQUIRED_SERVER_MODULES = ['express', 'pg', 'dotenv'];
const REQUIRED_PG_BINS = ['initdb.exe', 'pg_ctl.exe', 'postgres.exe', 'psql.exe', 'pg_dump.exe'];

function verifyServerOfflinePrerequisites({ strictPg = false } = {}) {
  const missingFiles = REQUIRED_SERVER_FILES.filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
  const missingModules = REQUIRED_SERVER_MODULES.filter(
    (pkg) => !fs.existsSync(path.join(ROOT, 'node_modules', pkg, 'package.json'))
  );
  const pgBinDir = path.join(ROOT, 'src-tauri', 'resources', 'postgres', 'bin');
  const missingPgBins = REQUIRED_PG_BINS.filter((exe) => !fs.existsSync(path.join(pgBinDir, exe)));
  const distExists = fs.existsSync(path.join(ROOT, 'dist', 'index.html'));

  console.log('\n[Offline Preflight] Checking Arka POS Electron Server prerequisites...');
  console.log(`  - Runtime files (${REQUIRED_SERVER_FILES.length - missingFiles.length}/${REQUIRED_SERVER_FILES.length}): ${missingFiles.length === 0 ? 'OK' : `MISSING: ${missingFiles.join(', ')}`}`);
  console.log(`  - Runtime npm deps (${REQUIRED_SERVER_MODULES.length - missingModules.length}/${REQUIRED_SERVER_MODULES.length}): ${missingModules.length === 0 ? 'OK' : `MISSING: ${missingModules.join(', ')}`}`);
  console.log(`  - Built frontend (dist/index.html): ${distExists ? 'OK' : 'WILL BE BUILT'}`);
  console.log(`  - Bundled Windows PostgreSQL 16 (${REQUIRED_PG_BINS.length - missingPgBins.length}/${REQUIRED_PG_BINS.length}): ${missingPgBins.length === 0 ? 'OK (OFFLINE READY)' : `MISSING: ${missingPgBins.join(', ')}`}`);

  if (missingFiles.length > 0 || missingModules.length > 0) {
    throw new Error(
      `Missing mandatory Server build prerequisites: ${[...missingFiles, ...missingModules.map((m) => `node_modules/${m}`)].join(', ')}`
    );
  }
  if (strictPg && missingPgBins.length > 0) {
    throw new Error(
      `Missing bundled Windows PostgreSQL binaries (${missingPgBins.join(', ')}). Copy postgresql-16.6-1-windows-x64-binaries.zip into scripts/cache/ or src-tauri/resources/ for fully offline builds.`
    );
  }
  return { missingFiles, missingModules, missingPgBins, distExists };
}

function run(cmd, envExtra = {}) {
  console.log(`\n[Electron Build] > ${cmd}`);
  execSync(cmd, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...envExtra }
  });
}

function writeEdition(edition) {
  fs.writeFileSync(EDITION_FILE, JSON.stringify({ edition }, null, 2) + '\n', 'utf8');
}

function buildServer() {
  console.log('\n====================================================================');
  console.log(' Building Arka POS Electron Windows SERVER Edition (+ PostgreSQL 16)');
  console.log('====================================================================');

  // 0. Ensure high-res >=256x256 Web-matched icons exist for Electron & NSIS
  run('node setup-pwa-assets.cjs --force && node fix-ico.cjs');

  // 1. Verify all offline runtime prerequisites before packaging
  verifyServerOfflinePrerequisites({ strictPg: false });

  // 2. Prepare portable Windows PostgreSQL 16 (offline zip or cached bin/ preferred)
  run('node scripts/prepare-win-postgres.mjs');
  verifyServerOfflinePrerequisites({ strictPg: true });

  // 3. Write server edition marker & build frontend in server mode
  writeEdition('server');
  run('npm run build:server');

  // 4. Package Windows NSIS installer via electron-builder
  run('npx electron-builder --win nsis --x64 --config electron/builder.server.json');

  console.log('\n[OK] Server installer ready in: release-electron/server/');
}

function buildClient() {
  console.log('\n====================================================================');
  console.log(' Building Arka POS Electron Windows CLIENT Edition (Lightweight)');
  console.log('====================================================================');

  // 0. Ensure high-res >=256x256 Web-matched icons exist for Electron & NSIS
  run('node setup-pwa-assets.cjs --force && node fix-ico.cjs');

  // 1. Write client edition marker & build frontend in client mode
  writeEdition('client');
  run('npm run build:client');

  // 2. Package lightweight Windows NSIS installer via electron-builder
  run('npx electron-builder --win nsis --x64 --config electron/builder.client.json');

  console.log('\n[OK] Client installer ready in: release-electron/client/');
}

try {
  if (checkOnly) {
    const result = verifyServerOfflinePrerequisites({ strictPg: false });
    if (result.missingPgBins.length > 0) {
      process.exitCode = 2;
    }
  } else {
    if (target === 'server' || target === 'all') {
      buildServer();
    }
    if (target === 'client' || target === 'all') {
      buildClient();
    }
  }
} finally {
  // Always restore default edition marker to 'server' for local dev
  writeEdition('server');
}

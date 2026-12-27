import { db, resetDatabaseToRawCleanStateLocally, isImportingServerData, setImportingServerData } from './db';
import { sanitizeDbRecord, compactObjectInPlace, toSafeQty } from './utils';
import { attachAuditHooks } from './activityLogger';
export { isImportingServerData, setImportingServerData };

const TABLES_TO_SYNC = [
  'categories',
  'menuItems',
  'orders',
  'settings',
  'customers',
  'users',
  'expenses',
  'employees',
  'salaryPayments',
  'restaurantTables',
  'networkOrders',
  'warehouses',
  'rawMaterials',
  'warehouseStocks',
  'warehouseTransfers',
  'stockTransactions',
  'recipes',
  'chatMessages',
  'systemNotifications',
  'bankAccounts',
  'cashBoxes',
  'chequeBooks',
  'cheques',
  'financialTransactions',
  'chartOfAccounts',
  'journalEntries',
  'rawMaterialCategories',
  'customerWalletTransactions',
  'activityLogs',
  'fiscalYears',
  'dailyClosings'
] as const;

let knownServerVersion = -1;
let isSyncing = false;
let isPushing = false;
let pendingPushQueued = false;
let localMutationSeq = 0;
let lastLocalMutationAt = 0;
let syncInterval: any = null;
let hooksAttached = false;
let eventSource: EventSource | null = null;
let pushDebounceTimer: any = null;
let pushRetryAttempt = 0;
let lastGeneratedUniqueId = 0;
let outboxHydrated = false;
let lifecycleFlushAttached = false;
let serverRequiresAuth = false;
let authBlockedPush = false;

const SYNC_OUTBOX_STORAGE_KEY = 'arka_sync_outbox_v1';

// Track dirty tables and per-table mutation sequences so pushes only send changed tables cleanly
const dirtySyncTables = new Set<string>();
const tableMutationSeq: Record<string, number> = {};

// Catalog & entity tables whose records carry updatedAt for safe conflict resolution
const TIMESTAMPED_SYNC_TABLES = new Set([
  'users',
  'categories',
  'menuItems',
  'recipes',
  'rawMaterials',
  'warehouses',
  'customers',
  'employees',
  'restaurantTables',
  'bankAccounts',
  'cashBoxes',
  'chequeBooks',
  'fiscalYears',
  'dailyClosings',
]);

// Interactive edit protection: while modals/bulk editors are open, pause incoming background pulls
// (outgoing local pushes still run immediately so other clients see saves right away).
const activeSyncHolds = new Set<symbol>();
let pendingPullAfterHold = false;

export function acquireServerSyncHold(reason = 'ui_edit'): () => void {
  const token = Symbol(reason);
  activeSyncHolds.add(token);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeSyncHolds.delete(token);
    if (activeSyncHolds.size === 0 && pendingPullAfterHold) {
      pendingPullAfterHold = false;
      if (typeof window !== 'undefined') {
        setTimeout(() => {
          void pullServerDbIfNewer();
        }, 80);
      }
    }
  };
}

export function getActiveSyncHoldCount(): number {
  return activeSyncHolds.size;
}

// Track pending deleted item IDs to sync deletions to the server
const pendingDeletedIds: Record<string, any[]> = {};
// Track locally created/updated IDs not yet confirmed pushed to server
const unsyncedUpsertIds: Record<string, Set<any>> = {};

export function nextUniqueSyncId(): number {
  const candidate = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  lastGeneratedUniqueId = Math.max(candidate, lastGeneratedUniqueId + 1);
  return lastGeneratedUniqueId;
}

function persistSyncOutbox(): void {
  if (typeof window === 'undefined') return;
  try {
    const upserts: Record<string, any[]> = {};
    let hasItems = false;
    for (const [tbl, set] of Object.entries(unsyncedUpsertIds)) {
      if (set && set.size > 0) {
        upserts[tbl] = Array.from(set);
        hasItems = true;
      }
    }
    const deleted: Record<string, any[]> = {};
    for (const [tbl, arr] of Object.entries(pendingDeletedIds)) {
      if (Array.isArray(arr) && arr.length > 0) {
        deleted[tbl] = arr;
        hasItems = true;
      }
    }
    const dirtyTables = Array.from(dirtySyncTables);
    if (dirtyTables.length > 0) hasItems = true;

    if (!hasItems && !pendingPushQueued) {
      localStorage.removeItem(SYNC_OUTBOX_STORAGE_KEY);
      return;
    }

    localStorage.setItem(
      SYNC_OUTBOX_STORAGE_KEY,
      JSON.stringify({
        upserts,
        deleted,
        dirtyTables,
        pendingPush: pendingPushQueued,
        updatedAt: Date.now()
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearSyncOutbox(): void {
  for (const key of Object.keys(pendingDeletedIds)) {
    pendingDeletedIds[key] = [];
  }
  for (const key of Object.keys(unsyncedUpsertIds)) {
    unsyncedUpsertIds[key]?.clear();
  }
  dirtySyncTables.clear();
  pendingPushQueued = false;
  pushRetryAttempt = 0;
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem(SYNC_OUTBOX_STORAGE_KEY);
    } catch {}
  }
}

function hydrateOutboxFromStorage(): void {
  if (outboxHydrated || typeof window === 'undefined') return;
  outboxHydrated = true;
  try {
    const raw = localStorage.getItem(SYNC_OUTBOX_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;

    if (parsed.upserts && typeof parsed.upserts === 'object') {
      for (const [tbl, ids] of Object.entries(parsed.upserts)) {
        if (!Array.isArray(ids) || ids.length === 0) continue;
        if (!unsyncedUpsertIds[tbl]) unsyncedUpsertIds[tbl] = new Set();
        ids.forEach((id) => unsyncedUpsertIds[tbl].add(id));
        dirtySyncTables.add(tbl);
      }
    }
    if (parsed.deleted && typeof parsed.deleted === 'object') {
      for (const [tbl, ids] of Object.entries(parsed.deleted)) {
        if (!Array.isArray(ids) || ids.length === 0) continue;
        const cur = new Set(pendingDeletedIds[tbl] || []);
        ids.forEach((id) => cur.add(id));
        pendingDeletedIds[tbl] = Array.from(cur);
        dirtySyncTables.add(tbl);
      }
    }
    if (Array.isArray(parsed.dirtyTables)) {
      parsed.dirtyTables.forEach((tbl: any) => {
        if (typeof tbl === 'string' && TABLES_TO_SYNC.includes(tbl as any)) {
          dirtySyncTables.add(tbl);
        }
      });
    }
    if (parsed.pendingPush || dirtySyncTables.size > 0 || hasPendingSyncOutboxItems()) {
      pendingPushQueued = true;
    }
  } catch {
    // Ignore malformed outbox cache
  }
}

function hasPendingSyncOutboxItems(): boolean {
  if (dirtySyncTables.size > 0) return true;
  for (const set of Object.values(unsyncedUpsertIds)) {
    if (set && set.size > 0) return true;
  }
  for (const arr of Object.values(pendingDeletedIds)) {
    if (Array.isArray(arr) && arr.length > 0) return true;
  }
  return false;
}

export function hasPendingServerSync(): boolean {
  hydrateOutboxFromStorage();
  return isPushing || pendingPushQueued || pushDebounceTimer !== null || hasPendingSyncOutboxItems();
}

// Session auth token stored only in sessionStorage (cleared immediately when the app/tab closes)
const SERVER_AUTH_TOKEN_KEY = 'arka_server_auth_token';

export function getServerAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return sessionStorage.getItem(SERVER_AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setServerAuthToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!token) {
      sessionStorage.removeItem(SERVER_AUTH_TOKEN_KEY);
    } else {
      sessionStorage.setItem(SERVER_AUTH_TOKEN_KEY, token);
      serverRequiresAuth = false;
      authBlockedPush = false;
    }
  } catch {}
}

export function resetServerSyncState(clearAuthToken = true): void {
  knownServerVersion = -1;
  serverRequiresAuth = false;
  authBlockedPush = false;
  if (clearAuthToken) {
    setServerAuthToken(null);
  }
  if (eventSource) {
    try { eventSource.close(); } catch {}
    eventSource = null;
  }
}

/**
 * Safe AbortSignal timeout helper with 100% compatibility for older iOS Safari (iOS 12-15)
 * and legacy mobile browsers where AbortSignal.timeout is not natively present.
 */
export function safeTimeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof window === 'undefined') return undefined;
  if (typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function') {
    try {
      return (AbortSignal as any).timeout(ms);
    } catch {}
  }
  if (typeof AbortController !== 'undefined') {
    try {
      const controller = new AbortController();
      setTimeout(() => {
        try { controller.abort(); } catch {}
      }, ms);
      return controller.signal;
    } catch {}
  }
  return undefined;
}

export function isTauriNative(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    '__TAURI_INTERNALS__' in window ||
    '__TAURI__' in window ||
    window.location.protocol.startsWith('tauri') ||
    window.location.hostname === 'tauri.localhost'
  );
}

export function isElectronNative(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).arkaElectron?.isElectron) || window.location.protocol === 'arka:';
}

/**
 * Returns true when the app is opened in a mobile phone, tablet, or secondary PC browser
 * over the LAN (e.g., http://192.168.1.100:3000) rather than localhost, Tauri, or Electron shell.
 */
export function isRemoteLanClientBrowser(): boolean {
  if (typeof window === 'undefined') return false;
  if (isTauriNative() || isElectronNative()) return false;
  const h = window.location.hostname;
  if (!h) return false;
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === 'tauri.localhost' ||
    h === '[::1]' ||
    h === '0.0.0.0' ||
    h.endsWith('.localhost')
  ) {
    return false;
  }
  return true;
}

export type AppBuildEdition = 'server' | 'client' | 'web';

export const APP_BUILD_EDITION: AppBuildEdition = (() => {
  try {
    const raw = String((import.meta as any)?.env?.VITE_APP_EDITION || '').trim().toLowerCase();
    if (raw === 'server' || raw === 'client') return raw;
  } catch {}
  return 'web';
})();

export function getAppExecutionMode(): 'server' | 'client' | 'standalone' {
  if (typeof window === 'undefined') return 'standalone';
  // Build-locked Windows Editions
  if (APP_BUILD_EDITION === 'client') return 'client';
  if (APP_BUILD_EDITION === 'server') return 'server';
  // Any mobile/tablet/browser connecting over LAN IP is a client of the central server
  if (isRemoteLanClientBrowser()) return 'client';
  const mode = localStorage.getItem('arka_tauri_mode');
  if (mode === 'server' || mode === 'client') return mode;
  // On Tauri or Linux host, default role is server unless configured as client
  return 'server';
}

export function setAppExecutionMode(mode: 'server' | 'client' | 'standalone', serverUrl?: string) {
  if (typeof window === 'undefined') return;
  const effectiveMode =
    APP_BUILD_EDITION === 'client' ? 'client' : APP_BUILD_EDITION === 'server' ? 'server' : mode;
  localStorage.setItem('arka_tauri_mode', effectiveMode);
  if (effectiveMode === 'client' && serverUrl) {
    let clean = serverUrl.trim().replace(/\/+$/, '');
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      clean = `http://${clean}`;
    }
    localStorage.setItem('arka_server_url', clean);
    localStorage.setItem('arka_local_db_independent', 'false');
  } else if (effectiveMode === 'server') {
    localStorage.removeItem('arka_server_url');
    localStorage.setItem('arka_local_db_independent', 'false');
  }
}

/**
 * Reads installer-generated configuration from Windows Tauri OR Electron Server/Client setup
 * (serverPort chosen during ArkaPOS-Server install, or serverUrl chosen during ArkaPOS-Client install).
 */
export async function bootstrapTauriInstallerConfig(): Promise<{
  edition: AppBuildEdition;
  serverPort?: number;
  serverUrl?: string;
}> {
  if (typeof window === 'undefined') {
    return { edition: APP_BUILD_EDITION };
  }

  // 1. Electron Desktop Bridge (Server & Client Editions)
  const electronBridge = (window as any).arkaElectron;
  if (electronBridge) {
    try {
      const runtimeEdition = await Promise.resolve(electronBridge.getEdition?.()).catch(() => APP_BUILD_EDITION);
      const edition: AppBuildEdition =
        runtimeEdition === 'client' || APP_BUILD_EDITION === 'client'
          ? 'client'
          : runtimeEdition === 'server' || APP_BUILD_EDITION === 'server'
            ? 'server'
            : 'web';

      const cfg = await Promise.resolve(electronBridge.getInstallerConfig?.()).catch(() => null);
      if (edition === 'client') {
        localStorage.setItem('arka_tauri_mode', 'client');
        const existingUrl = localStorage.getItem('arka_server_url');
        if (!existingUrl && cfg?.serverUrl && typeof cfg.serverUrl === 'string') {
          setAppExecutionMode('client', cfg.serverUrl);
        }
        return { edition, serverUrl: localStorage.getItem('arka_server_url') || cfg?.serverUrl };
      }

      if (edition === 'server') {
        localStorage.setItem('arka_tauri_mode', 'server');
        const livePort = await Promise.resolve(electronBridge.getServerPort?.()).catch(() => null);
        const instPort = Number(livePort || cfg?.serverPort);
        if (Number.isFinite(instPort) && instPort >= 80 && instPort <= 65535) {
          localStorage.setItem('arka_active_lan_port', String(instPort));
          return { edition, serverPort: instPort };
        }
      }
      return { edition };
    } catch {
      return { edition: APP_BUILD_EDITION };
    }
  }

  // 2. Tauri Desktop Bridge (Server & Client Editions)
  if (!isTauriNative()) {
    return { edition: APP_BUILD_EDITION };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const runtimeEdition = await invoke<string>('get_app_edition').catch(() => APP_BUILD_EDITION);
    const edition: AppBuildEdition =
      runtimeEdition === 'client' || APP_BUILD_EDITION === 'client'
        ? 'client'
        : runtimeEdition === 'server' || APP_BUILD_EDITION === 'server'
          ? 'server'
          : 'web';

    const cfg = await invoke<any>('get_installer_config').catch(() => null);
    if (edition === 'client') {
      localStorage.setItem('arka_tauri_mode', 'client');
      const existingUrl = localStorage.getItem('arka_server_url');
      if (!existingUrl && cfg?.serverUrl && typeof cfg.serverUrl === 'string') {
        setAppExecutionMode('client', cfg.serverUrl);
      }
      return { edition, serverUrl: localStorage.getItem('arka_server_url') || cfg?.serverUrl };
    }

    if (edition === 'server') {
      localStorage.setItem('arka_tauri_mode', 'server');
      const instPort = Number(cfg?.serverPort);
      if (Number.isFinite(instPort) && instPort >= 80 && instPort <= 65535) {
        // Always reflect the authoritative port chosen during installation or last saved in Settings
        localStorage.setItem('arka_active_lan_port', String(instPort));
        return { edition, serverPort: instPort };
      }
    }
    return { edition };
  } catch {
    return { edition: APP_BUILD_EDITION };
  }
}

export interface ServerPortChangeResult {
  ok: boolean;
  port: number;
  liveBound?: boolean;
  localIps?: string[];
  url?: string;
  message?: string;
  error?: string;
}

export async function fetchActiveServerPort(): Promise<number | null> {
  if (typeof window === 'undefined') return null;
  if (isTauriNative() && getAppExecutionMode() !== 'client') {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const info: any = await invoke('get_system_network_info').catch(() => null);
      const p = Number(info?.port);
      if (Number.isInteger(p) && p >= 80 && p <= 65535) {
        localStorage.setItem('arka_active_lan_port', String(p));
        return p;
      }
    } catch {}
  }
  try {
    const res = await serverFetch('/api/server/port', { signal: safeTimeoutSignal(3000) });
    if (res.ok) {
      const data = await res.json();
      const p = Number(data?.port);
      if (Number.isInteger(p) && p >= 80 && p <= 65535) {
        if (getAppExecutionMode() !== 'client') {
          localStorage.setItem('arka_active_lan_port', String(p));
        }
        return p;
      }
    }
  } catch {}
  return null;
}

export async function changeServerPort(newPort: number): Promise<ServerPortChangeResult> {
  const portNum = Number(newPort);
  if (!Number.isInteger(portNum) || portNum < 80 || portNum > 65535) {
    return { ok: false, port: portNum, error: 'شماره پورت باید عددی صحیح بین 80 تا 65535 باشد.' };
  }

  // 1. Native Windows/Desktop Tauri Server Edition
  if (typeof window !== 'undefined' && isTauriNative() && getAppExecutionMode() !== 'client') {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const netInfo: any = await invoke('start_lan_server', { port: portNum });
      localStorage.setItem('arka_active_lan_port', String(portNum));
      const localIps = Array.isArray(netInfo?.all_ips) ? netInfo.all_ips : (netInfo?.ip ? [netInfo.ip] : []);
      return {
        ok: true,
        port: portNum,
        liveBound: true,
        localIps,
        url: netInfo?.url,
        message: `پورت سرور ویندوز با موفقیت به ${portNum} تغییر یافت، فایروال تنظیم شد و بلافاصله فعال گردید.`
      };
    } catch (err: any) {
      return {
        ok: false,
        port: portNum,
        error: typeof err === 'string' ? err : (err?.message || `پورت ${portNum} قابل فعال‌سازی نیست.`)
      };
    }
  }

  // 2. Linux / Node.js Central Web Server
  try {
    const res = await serverFetch('/api/server/port', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ port: portNum }),
      signal: safeTimeoutSignal(6000)
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) {
      if (typeof window !== 'undefined' && getAppExecutionMode() !== 'client') {
        localStorage.setItem('arka_active_lan_port', String(portNum));
      }
      return {
        ok: true,
        port: portNum,
        liveBound: Boolean(data.liveBound),
        message: data.message || `پورت سرور با موفقیت به ${portNum} تغییر یافت و فعال شد.`
      };
    }
    return {
      ok: false,
      port: portNum,
      error: data?.error || `تغییر پورت به ${portNum} ناموفق بود (کد ${res.status}).`
    };
  } catch (err: any) {
    return {
      ok: false,
      port: portNum,
      error: err?.message || 'عدم دسترسی به سرور مرکزی برای تغییر پورت'
    };
  }
}

export interface DatabaseEngineStatus {
  engine: 'postgresql' | 'json-fallback' | 'client-remote';
  connected: boolean;
  database?: string | null;
  pgPort?: number | null;
  pgVersion?: string | null;
  version?: number;
  totalRecords?: number;
  tables?: Record<string, number>;
  backupCount?: number;
  lastBackupAt?: string | null;
  dbSizeBytes?: number;
  recordsSizeBytes?: number;
  backupsSizeBytes?: number;
  error?: string | null;
}

export async function fetchDatabaseEngineStatus(): Promise<DatabaseEngineStatus | null> {
  try {
    const res = await serverFetch('/api/db/status', { signal: safeTimeoutSignal(4000) });
    if (res.ok) {
      const data = await res.json();
      if (data && data.engine) return data as DatabaseEngineStatus;
    }
  } catch {}
  if (isTauriNative()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const res = await invoke<DatabaseEngineStatus>('get_postgres_status');
      if (res && res.engine) return res;
    } catch {}
  }
  return null;
}

export function getServerBaseUrl(): string {
  if (typeof window === 'undefined') return '';

  // 1. If a remote LAN browser opened http://192.168.x.x:PORT directly, its origin IS the central server
  if (isRemoteLanClientBrowser()) {
    const custom = localStorage.getItem('arka_server_url');
    if (custom && custom.trim()) {
      let clean = custom.trim().replace(/\/+$/, '');
      if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
        clean = `http://${clean}`;
      }
      return clean;
    }
    return window.location.origin;
  }

  // 2. If explicitly configured as Client with a target Server URL
  const mode = getAppExecutionMode();
  const custom = localStorage.getItem('arka_server_url');
  if (mode === 'client' && custom && custom.trim()) {
    let clean = custom.trim().replace(/\/+$/, '');
    if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
      clean = `http://${clean}`;
    }
    return clean;
  }

  // 3. If running inside Windows/Desktop Tauri as Server/Standalone, WebView origin is tauri.localhost,
  // so API requests MUST target the local embedded LAN server on http://127.0.0.1:PORT
  if (isTauriNative()) {
    const activePort = localStorage.getItem('arka_active_lan_port') || '3000';
    return `http://127.0.0.1:${activePort}`;
  }

  // 4. If running inside Electron on custom arka:// protocol in server mode, target local background server
  if (isElectronNative() && window.location.protocol === 'arka:' && mode !== 'client') {
    const activePort = localStorage.getItem('arka_active_lan_port') || '3000';
    return `http://127.0.0.1:${activePort}`;
  }

  return '';
}

export function serverFetch(endpoint: string, init?: RequestInit): Promise<Response> {
  const base = getServerBaseUrl();
  const path = endpoint.startsWith('/') ? endpoint : '/' + endpoint;
  const url = endpoint.startsWith('http://') || endpoint.startsWith('https://')
    ? endpoint
    : (base ? `${base}${path}` : path);
  const token = getServerAuthToken();
  if (!token) {
    return fetch(url, init);
  }
  const headers = new Headers(init?.headers || {});
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return fetch(url, { ...init, headers });
}

export interface UnifiedLicenseStatus {
  isActivated: boolean;
  machineId: string;
  licenseKey?: string | null;
  activatedAt: string | null;
  verificationState?: 'activated' | 'unactivated' | 'unreachable';
  errorReason?: string | null;
}

const LICENSE_VERIFIED_CACHE_PREFIX = 'arka_license_verified_host:';

function getLicenseVerifiedCacheKey(): string {
  if (typeof window === 'undefined') return `${LICENSE_VERIFIED_CACHE_PREFIX}local`;
  const base = getServerBaseUrl();
  if (base) return `${LICENSE_VERIFIED_CACHE_PREFIX}${base.toLowerCase()}`;
  return `${LICENSE_VERIFIED_CACHE_PREFIX}${window.location.host.toLowerCase()}`;
}

function readVerifiedLicenseCache(): { activatedAt: string; machineId: string } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(getLicenseVerifiedCacheKey());
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.machineId && parsed.verified === true) {
      return {
        activatedAt: parsed.activatedAt || new Date().toISOString(),
        machineId: parsed.machineId
      };
    }
  } catch {}
  return null;
}

function writeVerifiedLicenseCache(machineId: string, activatedAt: string | null): void {
  if (typeof window === 'undefined' || !machineId) return;
  try {
    localStorage.setItem(
      getLicenseVerifiedCacheKey(),
      JSON.stringify({
        verified: true,
        machineId,
        activatedAt: activatedAt || new Date().toISOString(),
        checkedAt: Date.now()
      })
    );
  } catch {}
}

function clearVerifiedLicenseCache(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(getLicenseVerifiedCacheKey());
  } catch {}
}

function sha256BytesPureJS(msgBytes: Uint8Array): Uint8Array {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  const l = msgBytes.length;
  const bitLenHi = Math.floor((l * 8) / 0x100000000);
  const bitLenLo = (l * 8) >>> 0;
  const padLen = ((l + 9 + 63) & ~63);
  const padded = new Uint8Array(padLen);
  padded.set(msgBytes);
  padded[l] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, bitLenHi, false);
  view.setUint32(padLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let i = 0; i < padLen; i += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getUint32(i + t * 4, false);
    }
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
      const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false); outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false); outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false); outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false); outView.setUint32(28, h7, false);
  return out;
}

// License activation is verified strictly on the server (/api/license/activate) and native desktop Rust layer.

async function getFallbackBrowserHardwareId(): Promise<string> {
  const cached = localStorage.getItem('arka_server_machine_id');
  if (cached && cached.startsWith('ARKA-SRV-')) {
    return cached;
  }
  const traits = [
    navigator.userAgent,
    navigator.platform,
    navigator.language,
    navigator.hardwareConcurrency || 4,
    screen.width,
    screen.height,
    screen.colorDepth,
    Intl.DateTimeFormat().resolvedOptions().timeZone
  ].join('|');
  const enc = new TextEncoder();
  const msgBytes = enc.encode(traits);
  let hashBytes: Uint8Array;
  if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) {
    try {
      const hashBuf = await window.crypto.subtle.digest('SHA-256', msgBytes);
      hashBytes = new Uint8Array(hashBuf);
    } catch {
      hashBytes = sha256BytesPureJS(msgBytes);
    }
  } else {
    hashBytes = sha256BytesPureJS(msgBytes);
  }
  const hex = Array.from(hashBytes).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const id = `ARKA-SRV-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
  localStorage.setItem('arka_server_machine_id', id);
  return id;
}

function normalizeActivatedAt(raw: any): string | null {
  if (!raw) return null;
  const str = String(raw).trim();
  if (!str) return null;
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    const d = new Date(num < 10000000000 ? num * 1000 : num);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  const d = new Date(str);
  if (!isNaN(d.getTime())) return d.toISOString();
  return null;
}

export async function fetchUnifiedLicenseStatus(): Promise<UnifiedLicenseStatus> {
  const mode = getAppExecutionMode();

  // 1. If inside Tauri Desktop (Windows/Linux) AND acting as Server/Standalone (NOT Client),
  // query native Rust hardware fingerprint & license command first
  if (isTauriNative() && mode !== 'client') {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const nativeInfo: any = await invoke('get_server_license_info');
      if (nativeInfo && nativeInfo.machineId) {
        localStorage.setItem('arka_server_machine_id', nativeInfo.machineId);
        if (nativeInfo.isActivated && nativeInfo.licenseKey) {
          localStorage.setItem('arka_server_license_key', nativeInfo.licenseKey);
          writeVerifiedLicenseCache(nativeInfo.machineId, normalizeActivatedAt(nativeInfo.activatedAt));
        } else if (!nativeInfo.isActivated) {
          clearVerifiedLicenseCache();
        }
        return {
          isActivated: !!nativeInfo.isActivated,
          machineId: nativeInfo.machineId,
          licenseKey: nativeInfo.licenseKey || null,
          activatedAt: normalizeActivatedAt(nativeInfo.activatedAt),
          verificationState: nativeInfo.isActivated ? 'activated' : 'unactivated'
        };
      }
    } catch (e) {
      console.warn('[License] Tauri invoke get_server_license_info fallback:', e);
    }
  }

  // 2. Query server HTTP endpoint (/api/license/status) with bounded timeouts (never hang on VPN/Net-Melli)
  let serverReturnedLicenseRequired = false;
  let lastErrorReason: string | null = null;
  const attempts = [5000, 4000];

  for (let i = 0; i < attempts.length; i++) {
    try {
      const signal = safeTimeoutSignal(attempts[i]);
      const res = await serverFetch('/api/license/status', {
        cache: 'no-store',
        ...(signal ? { signal } : {})
      });
      if (res.ok) {
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          // Captive portal / VPN proxy HTML error page — NOT an unlicensed server response
          lastErrorReason = 'پاسخ نامعتبر از شبکه یا پروکسی دریافت شد.';
          continue;
        }
        const data = await res.json().catch(() => null);
        if (data && data.machineId) {
          localStorage.setItem('arka_server_machine_id', data.machineId);
          const normAt = normalizeActivatedAt(data.activatedAt);
          if (data.isActivated) {
            writeVerifiedLicenseCache(data.machineId, normAt);
            return {
              isActivated: true,
              machineId: data.machineId,
              licenseKey: data.licenseKey || null,
              activatedAt: normAt,
              verificationState: 'activated'
            };
          } else {
            clearVerifiedLicenseCache();
            return {
              isActivated: false,
              machineId: data.machineId,
              licenseKey: null,
              activatedAt: normAt,
              verificationState: 'unactivated'
            };
          }
        }
        lastErrorReason = 'پاسخ وضعیت لایسنس ناقص بود.';
      } else if (res.status === 403) {
        const errJson = await res.json().catch(() => null);
        if (errJson?.error === 'LICENSE_REQUIRED') {
          serverReturnedLicenseRequired = true;
          clearVerifiedLicenseCache();
          return {
            isActivated: false,
            machineId: errJson.machineId || localStorage.getItem('arka_server_machine_id') || 'ARKA-SRV-UNACTIVATED',
            licenseKey: null,
            activatedAt: null,
            verificationState: 'unactivated'
          };
        }
        lastErrorReason = `پاسخ خطا از سرور (${res.status})`;
      } else {
        lastErrorReason = `خطای موقت سرور یا شبکه (${res.status})`;
      }
    } catch (err: any) {
      lastErrorReason = err?.name === 'AbortError'
        ? 'زمان انتظار برای پاسخ سرور به پایان رسید.'
        : 'عدم دسترسی موقت به سرور.';
    }
  }

  // 3. Server was genuinely unreachable (e.g., VPN interfering, Net-Melli route drop, transient 502/503/timeout).
  // NEVER falsely show the "لایسنس بده" screen when we couldn't reach the server!
  if (!serverReturnedLicenseRequired) {
    const cachedVerified = readVerifiedLicenseCache();
    if (cachedVerified) {
      return {
        isActivated: true,
        machineId: cachedVerified.machineId,
        licenseKey: null,
        activatedAt: cachedVerified.activatedAt,
        verificationState: 'activated',
        errorReason: lastErrorReason
      };
    }

    const cachedServerId = localStorage.getItem('arka_server_machine_id');
    return {
      isActivated: false,
      machineId: cachedServerId || 'ARKA-SRV-OFFLINE',
      licenseKey: null,
      activatedAt: null,
      verificationState: 'unreachable',
      errorReason: lastErrorReason || 'اتصال به سرور برقرار نشد.'
    };
  }

  // 4. Fallback if explicitly rejected
  const fallbackId = await getFallbackBrowserHardwareId();
  return {
    isActivated: false,
    machineId: fallbackId,
    licenseKey: null,
    activatedAt: null,
    verificationState: 'unactivated'
  };
}

export async function activateUnifiedServerLicense(rawKey: string): Promise<{
  success: boolean;
  message: string;
  status?: UnifiedLicenseStatus;
}> {
  const cleanKey = (rawKey || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (!cleanKey) {
    return { success: false, message: 'لطفاً کد فعال‌سازی را وارد فرمایید.' };
  }

  const currentStatus = await fetchUnifiedLicenseStatus();

  // 1. If in Tauri, persist via native Rust command so arka_server_license.json is written on disk
  let nativeVerified = false;
  if (isTauriNative()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('activate_server_license', { licenseKey: cleanKey });
      nativeVerified = true;
    } catch (e) {
      console.warn('[License] Tauri invoke activate_server_license warning:', e);
    }
  }

  // 2. Verify and activate authoritatively on HTTP backend (/api/license/activate)
  let serverMessage = 'سرور آرکا با موفقیت فعال‌سازی شد و روی این آدرس/سرور قفل گردید.';
  let resolvedMachineId = currentStatus.machineId;
  let resolvedActivatedAt = new Date().toISOString();
  let serverVerified = false;

  try {
    const srvRes = await serverFetch('/api/license/activate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenseKey: cleanKey }),
      signal: safeTimeoutSignal(6000)
    });
    const srvJson = await srvRes.json().catch(() => null);
    if (!srvRes.ok || (srvJson && srvJson.success === false)) {
      if (!nativeVerified) {
        return {
          success: false,
          message: srvJson?.message || 'کد فعال‌سازی وارد شده با شناسه سخت‌افزاری این سرور مطابقت ندارد.'
        };
      }
    } else if (srvJson && srvJson.success === true) {
      serverVerified = true;
      if (srvJson.message) serverMessage = srvJson.message;
      if (srvJson?.data?.machineId || srvJson?.machineId) {
        resolvedMachineId = srvJson.data?.machineId || srvJson.machineId;
      }
      if (srvJson?.data?.activatedAt || srvJson?.activatedAt) {
        resolvedActivatedAt = srvJson.data?.activatedAt || srvJson.activatedAt;
      }
    }
  } catch (e) {
    console.warn('[License] /api/license/activate warning:', e);
    if (!nativeVerified) {
      return {
        success: false,
        message: 'عدم دسترسی به سرور جهت اعتبارسنجی کد فعال‌سازی. لطفاً اتصال شبکه را بررسی کنید.'
      };
    }
  }

  if (!serverVerified && !nativeVerified) {
    return {
      success: false,
      message: 'اعتبارسنجی کد فعال‌سازی انجام نشد.'
    };
  }

  localStorage.setItem('arka_server_license_key', cleanKey);
  localStorage.setItem('arka_server_license_at', resolvedActivatedAt);
  writeVerifiedLicenseCache(resolvedMachineId, resolvedActivatedAt);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('arka_license_updated'));
  }

  return {
    success: true,
    message: serverMessage,
    status: {
      isActivated: true,
      machineId: resolvedMachineId,
      licenseKey: cleanKey,
      activatedAt: resolvedActivatedAt,
      verificationState: 'activated'
    }
  };
}

export function updateKnownServerVersion(ver: number) {
  if (typeof ver === 'number' && ver > knownServerVersion) {
    knownServerVersion = ver;
  }
}

export function isLocalDbIndependent(): boolean {
  if (typeof window === 'undefined') return false;
  // Remote LAN clients (phones, tablets, client PCs) and central servers must ALWAYS sync with the central DB
  if (isRemoteLanClientBrowser()) return false;
  if (getAppExecutionMode() === 'client' || getAppExecutionMode() === 'server') return false;
  return localStorage.getItem('arka_local_db_independent') === 'true';
}

// BroadcastChannel for instant same-browser multi-tab/window synchronization
const syncBroadcast = typeof window !== 'undefined' && 'BroadcastChannel' in window
  ? new BroadcastChannel('arka_db_sync_bus')
  : null;

if (syncBroadcast) {
  syncBroadcast.onmessage = (event) => {
    if (event.data?.type === 'db_reset') {
      resetDatabaseToRawCleanStateLocally().then(() => {
        if (typeof window !== 'undefined') {
          localStorage.removeItem('arka_user');
          window.dispatchEvent(new CustomEvent('arka_db_synced', { detail: { timestamp: Date.now() } }));
          window.location.reload();
        }
      });
    } else if (event.data?.type === 'db_updated') {
      pullServerDbIfNewer();
    }
  };
}

// Convert Dates in object/array to Date objects
function reviveDates(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (obj instanceof Date) return obj;
  if (typeof obj === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(obj)) {
      const d = new Date(obj);
      if (!isNaN(d.getTime())) return d;
    }
    return obj;
  }
  if (typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(reviveDates);
  const result: Record<string, any> = {};
  for (const key of Object.keys(obj)) {
    result[key] = reviveDates(obj[key]);
  }
  return result;
}

// Fast structural equality check to avoid overwriting unchanged Dexie rows (which triggers useLiveQuery resets)
function areSyncValuesEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) {
    return a === b;
  }
  if (a instanceof Date || b instanceof Date) {
    const timeA = a instanceof Date ? a.getTime() : new Date(a).getTime();
    const timeB = b instanceof Date ? b.getTime() : new Date(b).getTime();
    return timeA === timeB;
  }
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!areSyncValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
  const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!areSyncValuesEqual(a[k], b[k])) return false;
  }
  return true;
}

// Read selected or all local Dexie DB tables into a plain JSON object
export async function exportLocalDbTablesToData(tableNames: readonly string[]): Promise<Record<string, any[]>> {
  const data: Record<string, any[]> = {};
  for (const tableName of tableNames) {
    try {
      const table = (db as any)[tableName];
      if (table) {
        data[tableName] = await table.toArray();
      }
    } catch (e) {
      console.warn(`[Sync] Failed to read local table ${tableName}:`, e);
    }
  }
  return data;
}

// Read entire local Dexie DB into a plain JSON object
export async function exportLocalDbToData(): Promise<Record<string, any[]>> {
  return exportLocalDbTablesToData(TABLES_TO_SYNC);
}

// Export ONLY actually mutated records per dirty table so concurrent clients never resend untouched stale rows
async function exportDeltaTablesForPush(
  dirtyTables: Iterable<string>,
  upsertsMap: Record<string, any[]>,
  deletedMap: Record<string, any[]>
): Promise<Record<string, any[]>> {
  const data: Record<string, any[]> = {};
  for (const tableName of dirtyTables) {
    try {
      const table = (db as any)[tableName];
      if (!table) continue;

      if (tableName === 'settings') {
        data[tableName] = await table.toArray();
        continue;
      }

      const upsertIds = upsertsMap[tableName];
      const deletedIds = deletedMap[tableName];
      if (Array.isArray(upsertIds) && upsertIds.length > 0 && typeof table.bulkGet === 'function') {
        const rows = await table.bulkGet(upsertIds);
        data[tableName] = (rows || []).filter(Boolean);
      } else if (Array.isArray(deletedIds) && deletedIds.length > 0) {
        data[tableName] = [];
      } else {
        data[tableName] = await table.toArray();
      }
    } catch (e) {
      console.warn(`[Sync] Failed to export delta for table ${tableName}:`, e);
    }
  }
  return data;
}

// Push a complete restored backup to the central server with replaceAll: true
export async function pushFullRestoreToServer(restoredData?: Record<string, any[]>): Promise<boolean> {
  clearSyncOutbox();

  const data = restoredData || await exportLocalDbToData();
  let tauriReplaced = false;

  // 1. If running on Windows Tauri Server, directly update the Rust CENTRAL_DB & arka_central_db.json via native IPC
  if (isTauriNative() && getAppExecutionMode() !== 'client') {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const newVer: any = await invoke('replace_central_db_direct', {
        jsonPayload: JSON.stringify({ data })
      });
      if (typeof newVer === 'number') {
        knownServerVersion = newVer;
        tauriReplaced = true;
      }
    } catch (e) {
      console.warn('[Sync] Tauri replace_central_db_direct warning:', e);
    }
  }

  // 2. Also send to HTTP /api/db/sync endpoint (for Linux server, remote LAN server, or local port)
  try {
    const res = await serverFetch('/api/db/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data, replaceAll: true }),
      signal: safeTimeoutSignal(25000)
    });
    if (res.ok) {
      const result = await res.json().catch(() => null);
      if (result && typeof result.version === 'number') {
        knownServerVersion = result.version;
      }
      if (syncBroadcast) {
        try {
          syncBroadcast.postMessage({ type: 'db_updated', version: knownServerVersion, timestamp: Date.now() });
        } catch (e) {}
      }
      return true;
    }
  } catch (e) {
    console.warn('[Sync] pushFullRestoreToServer error:', e);
  }
  return tauriReplaced;
}

// Push local Dexie DB snapshot (incremental dirty tables when tracked, or full on bootstrap) to central server
export async function pushLocalDbToServer(options?: { forceFull?: boolean }): Promise<boolean> {
  if (isLocalDbIndependent() || isImportingServerData) return false;
  hydrateOutboxFromStorage();

  if (isPushing) {
    // Queue another push right after the current one finishes so no local save is ever lost
    pendingPushQueued = true;
    persistSyncOutbox();
    return false;
  }

  isPushing = true;
  const seqAtStart = localMutationSeq;

  // Snapshot unsynced upserts, deletions, and dirty tables + per-table seq at the start of this push
  const upsertsSnapshot: Record<string, any[]> = {};
  for (const tName of Object.keys(unsyncedUpsertIds)) {
    if (unsyncedUpsertIds[tName]?.size > 0) {
      upsertsSnapshot[tName] = Array.from(unsyncedUpsertIds[tName]);
    }
  }

  const deletedSnapshot: Record<string, any[]> = {};
  for (const key of Object.keys(pendingDeletedIds)) {
    if (pendingDeletedIds[key]?.length > 0) {
      deletedSnapshot[key] = [...pendingDeletedIds[key]];
    }
  }

  const snapDirtySet = new Set<string>(dirtySyncTables);
  for (const t of Object.keys(upsertsSnapshot)) snapDirtySet.add(t);
  for (const t of Object.keys(deletedSnapshot)) snapDirtySet.add(t);

  const useFullExport = options?.forceFull === true;
  if (!useFullExport && snapDirtySet.size === 0) {
    isPushing = false;
    pendingPushQueued = false;
    persistSyncOutbox();
    return true;
  }

  const targetTables: readonly string[] = useFullExport ? TABLES_TO_SYNC : Array.from(snapDirtySet);

  const snapTableSeq: Record<string, number> = {};
  for (const t of targetTables) {
    snapTableSeq[t] = tableMutationSeq[t] || 0;
  }

  let succeeded = false;
  let stopRetryForAuth = false;
  try {
    const data = useFullExport
      ? await exportLocalDbTablesToData(targetTables)
      : await exportDeltaTablesForPush(targetTables, upsertsSnapshot, deletedSnapshot);

    const res = await serverFetch('/api/db/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data, deleted: deletedSnapshot }),
      signal: safeTimeoutSignal(25000)
    });

    if (res.ok) {
      const result = await res.json();

      if (result && typeof result.version === 'number') {
        knownServerVersion = result.version;
      }

      // Clear recorded deletions that were successfully sent
      for (const key of Object.keys(deletedSnapshot)) {
        const sentSet = new Set(deletedSnapshot[key].map(String));
        pendingDeletedIds[key] = (pendingDeletedIds[key] || []).filter(
          id => !sentSet.has(String(id))
        );
      }

      // Clear recorded upserts that were part of this snapshot
      for (const tName of Object.keys(upsertsSnapshot)) {
        const set = unsyncedUpsertIds[tName];
        if (set) {
          for (const id of upsertsSnapshot[tName]) {
            set.delete(id);
          }
        }
      }

      // Remove tables from dirtySyncTables only if no newer mutations occurred on them while POST was in flight
      for (const tName of snapDirtySet) {
        const noMidFlightWrites = (tableMutationSeq[tName] || 0) === (snapTableSeq[tName] || 0);
        const noRemainingUpserts = (unsyncedUpsertIds[tName]?.size || 0) === 0;
        const noRemainingDeletes = (pendingDeletedIds[tName]?.length || 0) === 0;
        if (noMidFlightWrites && noRemainingUpserts && noRemainingDeletes) {
          dirtySyncTables.delete(tName);
        }
      }

      pushRetryAttempt = 0;
      authBlockedPush = false;
      serverRequiresAuth = false;

      // Only mark queue clean if no new local mutations happened while the POST was in flight
      if (localMutationSeq === seqAtStart && !hasPendingSyncOutboxItems()) {
        pendingPushQueued = false;
      } else {
        pendingPushQueued = true;
      }
      persistSyncOutbox();

      if (syncBroadcast) {
        try {
          syncBroadcast.postMessage({ type: 'db_updated', version: knownServerVersion, timestamp: Date.now() });
        } catch (e) {}
      }
      succeeded = true;
      return true;
    } else if (res.status === 401 || res.status === 403) {
      // Not authenticated yet or session expired: keep local mutations safely queued in outbox without retry storm or blocking pulls
      stopRetryForAuth = true;
      authBlockedPush = true;
      if (res.status === 401) {
        serverRequiresAuth = true;
      }
      pendingPushQueued = true;
      persistSyncOutbox();
      return false;
    } else {
      pendingPushQueued = true;
      pushRetryAttempt = Math.min(pushRetryAttempt + 1, 5);
      persistSyncOutbox();
    }
  } catch (e) {
    // Server push failed or offline; keep pendingPushQueued = true so local changes are preserved & retried
    pendingPushQueued = true;
    pushRetryAttempt = Math.min(pushRetryAttempt + 1, 5);
    persistSyncOutbox();
  } finally {
    isPushing = false;
    if (pendingPushQueued && !stopRetryForAuth) {
      const retryDelayMs =
        localMutationSeq !== seqAtStart
          ? 150
          : succeeded
            ? 150
            : Math.min(15000, 1500 * Math.pow(2, Math.max(0, pushRetryAttempt - 1)));
      triggerServerDbSync(retryDelayMs);
    }
  }
  return false;
}

let activeImportPromise: Promise<void> = Promise.resolve();

// Import server data object into Dexie DB safely inside atomic per-table transactions
// Only writes tables/rows that genuinely differ from local Dexie state to prevent unnecessary UI re-renders.
export async function importServerDataToLocalDb(data: Record<string, any[]>): Promise<void> {
  if (!data || typeof data !== 'object') return;

  const tableNames = Object.keys(data).filter(name => TABLES_TO_SYNC.includes(name as any));
  if (tableNames.length === 0) return;

  activeImportPromise = activeImportPromise.then(async () => {
    setImportingServerData(true);
    let anyTableChanged = false;

    try {
      for (const tableName of tableNames) {
        const records = data[tableName];
        if (Array.isArray(records)) {
          // Never overwrite local users table with an empty array during normal sync
          if (tableName === 'users' && records.length === 0) {
            continue;
          }
          const table = (db as any)[tableName];
          if (table) {
            try {
              let revivedRecords = reviveDates(records).map((r: any) => {
                const sanitized = sanitizeDbRecord(tableName, r);
                compactObjectInPlace(sanitized);
                return sanitized;
              });

              // Filter out any IDs that are currently pending deletion locally
              const localDeletedSet = new Set((pendingDeletedIds[tableName] || []).map(String));
              if (localDeletedSet.size > 0) {
                revivedRecords = revivedRecords.filter((r: any) => r?.id === undefined || !localDeletedSet.has(String(r.id)));
              }

              // Singleton normalization for settings table (always id = 1)
              if (tableName === 'settings') {
                if (revivedRecords.length > 0) {
                  const mergedSettings = revivedRecords.reduce((acc: any, item: any) => ({ ...acc, ...item }), {});
                  mergedSettings.id = 1;
                  await db.transaction('rw', table, async () => {
                    const existingAll = await table.toArray();
                    const existingOne = existingAll.find((r: any) => r.id === 1);
                    const extraKeys = existingAll.map((r: any) => r.id).filter((k: any) => k !== 1);
                    const needsPut = !existingOne || !areSyncValuesEqual(existingOne, mergedSettings);
                    if (extraKeys.length > 0) {
                      await table.bulkDelete(extraKeys);
                      anyTableChanged = true;
                    }
                    if (needsPut) {
                      await table.put(mergedSettings);
                      anyTableChanged = true;
                    }
                  });
                }
                continue;
              }

              // Deduplicate chartOfAccounts by code and ensure valid id
              if (tableName === 'chartOfAccounts') {
                const byCode = new Map<string, any>();
                let fallbackIdx = 1;
                for (const item of revivedRecords) {
                  if (!item || !item.code) continue;
                  const codeStr = String(item.code);
                  const existing = byCode.get(codeStr);
                  const resolvedId = item.id ?? existing?.id ?? (Number(codeStr) || fallbackIdx++);
                  byCode.set(codeStr, { ...existing, ...item, id: resolvedId });
                }
                revivedRecords = Array.from(byCode.values());
              }

              // Deduplicate warehouseStocks by (warehouseId, materialId) so stale/duplicate IDs never sum phantom grams
              if (tableName === 'warehouseStocks') {
                const byPair = new Map<string, any>();
                for (const item of revivedRecords) {
                  if (!item) continue;
                  const key = (item.warehouseId !== undefined && item.materialId !== undefined)
                    ? `${Number(item.warehouseId)}::${Number(item.materialId)}`
                    : (item.id !== undefined ? `id:${item.id}` : JSON.stringify(item));
                  const prev = byPair.get(key);
                  if (!prev) {
                    byPair.set(key, { ...item, quantity: toSafeQty(item.quantity) });
                  } else {
                    const prevTime = prev.lastUpdated ? new Date(prev.lastUpdated).getTime() : 0;
                    const nextTime = item.lastUpdated ? new Date(item.lastUpdated).getTime() : 0;
                    if (nextTime > prevTime || (nextTime === prevTime && (Number(item.id) || 0) >= (Number(prev.id) || 0))) {
                      byPair.set(key, { ...item, quantity: toSafeQty(item.quantity) });
                    }
                  }
                }
                revivedRecords = Array.from(byPair.values());
              }

              const protectedLocalIds = unsyncedUpsertIds[tableName] || new Set();

              await db.transaction('rw', table, async () => {
                const existingRecords = await table.toArray();
                const existingMap = new Map<any, any>();
                const existingKeys: any[] = [];
                for (const ex of existingRecords) {
                  if (ex && ex.id !== undefined) {
                    existingMap.set(ex.id, ex);
                    existingKeys.push(ex.id);
                  }
                }

                const incomingKeySet = new Set(revivedRecords.map((r: any) => r.id).filter((id: any) => id !== undefined));
                // Never delete local records that haven't finished pushing yet
                const keysToDelete = existingKeys.filter((k: any) => !incomingKeySet.has(k) && !protectedLocalIds.has(k));

                // Never overwrite local records that have unsynced local edits, and skip identical records
                const candidateRecords = protectedLocalIds.size > 0
                  ? revivedRecords.filter((r: any) => !protectedLocalIds.has(r.id))
                  : revivedRecords;
                const changedRecordsToPut = candidateRecords.filter((r: any) => {
                  if (r?.id === undefined) return true;
                  const existing = existingMap.get(r.id);
                  return !existing || !areSyncValuesEqual(existing, r);
                });

                if (keysToDelete.length === 0 && changedRecordsToPut.length === 0) {
                  return;
                }

                if (keysToDelete.length > 0) {
                  await table.bulkDelete(keysToDelete);
                }
                if (changedRecordsToPut.length > 0) {
                  await table.bulkPut(changedRecordsToPut);
                }
                anyTableChanged = true;
              });
            } catch (tableErr) {
              console.warn(`[Sync] Warning replacing local table ${tableName}:`, tableErr);
            }
          }
        }
      }

      // Sync currencyUnit & posCurrencyUnit cache if settings table was included
      if (Array.isArray(data.settings) && data.settings.length > 0) {
        const latestSetting = data.settings[data.settings.length - 1];
        if (typeof window !== 'undefined') {
          if (latestSetting?.currencyUnit) {
            localStorage.setItem('arka_currency_unit', latestSetting.currencyUnit);
          }
          const resolvedPosUnit = latestSetting?.posCurrencyUnit || latestSetting?.currencyUnit;
          if (resolvedPosUnit) {
            localStorage.setItem('arka_pos_currency_unit', resolvedPosUnit);
          }
        }
      }

      // Notify application UI only if local IndexedDB actually changed
      if (anyTableChanged && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arka_db_synced', { detail: { timestamp: Date.now() } }));
      }
    } catch (e) {
      console.error('[Sync] Error replacing local Dexie tables with server data:', e);
    } finally {
      setImportingServerData(false);
    }
  });

  return activeImportPromise;
}

// Attach mutation hooks to Dexie tables so any local create/update/delete triggers auto-push
export function attachSyncHooks() {
  if (hooksAttached) return;
  hooksAttached = true;
  hydrateOutboxFromStorage();

  try {
    TABLES_TO_SYNC.forEach((tableName) => {
      const table = (db as any)[tableName];
      if (table && table.hook) {
        table.hook('creating', (_primKey: any, obj: any) => {
          if (obj) {
            sanitizeDbRecord(tableName, obj);
            compactObjectInPlace(obj);
          }
          if (tableName === 'settings') {
            if (obj) obj.id = 1;
          } else if (obj && !obj.id) {
            // Strictly monotonic unique ID prevents intra-millisecond batch primary key collisions
            obj.id = nextUniqueSyncId();
          }
          if (!isImportingServerData) {
            if (TIMESTAMPED_SYNC_TABLES.has(tableName) && obj && !obj.updatedAt) {
              obj.updatedAt = new Date();
            }
            if (obj?.id !== undefined) {
              if (!unsyncedUpsertIds[tableName]) unsyncedUpsertIds[tableName] = new Set();
              unsyncedUpsertIds[tableName].add(obj.id);
            }
            dirtySyncTables.add(tableName);
            tableMutationSeq[tableName] = (tableMutationSeq[tableName] || 0) + 1;
            localMutationSeq++;
            lastLocalMutationAt = Date.now();
            pendingPushQueued = true;
            pushRetryAttempt = 0;
            persistSyncOutbox();
            triggerServerDbSync(200);
          }
        });

        table.hook('updating', (mods: any, primKey: any, obj: any) => {
          if (mods && typeof mods === 'object') {
            sanitizeDbRecord(tableName, mods);
          }
          if (!isImportingServerData) {
            const targetId = primKey ?? obj?.id;
            if (targetId !== undefined) {
              if (!unsyncedUpsertIds[tableName]) unsyncedUpsertIds[tableName] = new Set();
              unsyncedUpsertIds[tableName].add(targetId);
            }
            dirtySyncTables.add(tableName);
            tableMutationSeq[tableName] = (tableMutationSeq[tableName] || 0) + 1;
            localMutationSeq++;
            lastLocalMutationAt = Date.now();
            pendingPushQueued = true;
            pushRetryAttempt = 0;
            persistSyncOutbox();
            triggerServerDbSync(200);
            if (TIMESTAMPED_SYNC_TABLES.has(tableName) && (!mods || !mods.updatedAt)) {
              const now = new Date();
              if (mods && typeof mods === 'object') {
                mods.updatedAt = now;
              }
              return { updatedAt: now };
            }
          }
        });

        table.hook('deleting', (primKey: any) => {
          if (!isImportingServerData) {
            if (primKey !== undefined) {
              if (!pendingDeletedIds[tableName]) pendingDeletedIds[tableName] = [];
              pendingDeletedIds[tableName].push(Number(primKey) || primKey);
              unsyncedUpsertIds[tableName]?.delete(primKey);
            }
            dirtySyncTables.add(tableName);
            tableMutationSeq[tableName] = (tableMutationSeq[tableName] || 0) + 1;
            localMutationSeq++;
            lastLocalMutationAt = Date.now();
            pendingPushQueued = true;
            pushRetryAttempt = 0;
            persistSyncOutbox();
            triggerServerDbSync(200);
          }
        });
      }
    });
  } catch (err) {
    console.warn('[Sync] Failed to attach Dexie table sync hooks:', err);
  }

  attachAuditHooks();
}

// Check server DB version and pull if server has new data or local version is out of sync
export async function pullServerDbIfNewer(): Promise<boolean> {
  if (isLocalDbIndependent() || isSyncing || isPushing || isImportingServerData) return false;

  // Avoid spamming 401 requests every 3.5s before user signs in against an auth-protected server
  if (serverRequiresAuth && !getServerAuthToken()) return false;

  // Defer background pulls while an interactive editing modal/bulk-selection is open
  if (activeSyncHolds.size > 0) {
    pendingPullAfterHold = true;
    return false;
  }

  // Never pull & overwrite if there are unpushed local changes or a recent local write
  if ((pendingPushQueued && !authBlockedPush) || pushDebounceTimer !== null || (Date.now() - lastLocalMutationAt < 2500)) {
    if (pendingPushQueued && !authBlockedPush && !isPushing && pushDebounceTimer === null) {
      triggerServerDbSync(100);
    }
    return false;
  }

  isSyncing = true;
  const seqAtPullStart = localMutationSeq;

  try {
    const verRes = await serverFetch('/api/db/version', { signal: safeTimeoutSignal(3000) });
    if (!verRes.ok) {
      isSyncing = false;
      return false;
    }

    // Abort pull if user made local changes or opened an editing modal while version check was in flight
    if (
      activeSyncHolds.size > 0 ||
      localMutationSeq !== seqAtPullStart ||
      (pendingPushQueued && !authBlockedPush) ||
      isPushing ||
      pushDebounceTimer !== null
    ) {
      if (activeSyncHolds.size > 0) pendingPullAfterHold = true;
      isSyncing = false;
      return false;
    }

    const verData = await verRes.json();
    const serverVersion = verData.version || 0;

    if (serverVersion !== knownServerVersion) {
      const syncRes = await serverFetch('/api/db/sync', { signal: safeTimeoutSignal(8000) });
      if (syncRes.status === 401) {
        serverRequiresAuth = true;
        isSyncing = false;
        return false;
      }
      if (syncRes.ok) {
        serverRequiresAuth = false;
        // Abort pull if user made local changes or opened an editing modal while payload was downloading
        if (
          activeSyncHolds.size > 0 ||
          localMutationSeq !== seqAtPullStart ||
          (pendingPushQueued && !authBlockedPush) ||
          isPushing ||
          pushDebounceTimer !== null ||
          (Date.now() - lastLocalMutationAt < 2500)
        ) {
          if (activeSyncHolds.size > 0) pendingPullAfterHold = true;
          isSyncing = false;
          return false;
        }

        const syncData = await syncRes.json();
        const serverData = syncData.data || {};
        const isClient = isRemoteLanClientBrowser() || getAppExecutionMode() === 'client';
        const serverHasData = Object.keys(serverData).some(
          k => Array.isArray(serverData[k]) && serverData[k].length > 0
        );

        if (serverHasData || isClient) {
          await importServerDataToLocalDb(serverData);
          knownServerVersion = syncData.version || serverVersion;
        } else {
          // Server has no data yet; if local host has data, push to central server
          const localUsersCount = await db.users.count();
          knownServerVersion = syncData.version || serverVersion;
          if (localUsersCount > 0) {
            setTimeout(() => { pushLocalDbToServer(); }, 50);
          }
        }
        isSyncing = false;
        return true;
      }
    }
  } catch (e) {
    // Network error or offline
  } finally {
    isSyncing = false;
  }
  return false;
}

// Setup real-time Server-Sent Events (SSE) connection to listen for instant changes from other computers
function setupLiveSseConnection() {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  // In Tauri native shell, lightweight /api/db/version polling handles sync without holding open threads
  if (isTauriNative()) return;

  if (eventSource) {
    try { eventSource.close(); } catch (e) {}
    eventSource = null;
  }

  try {
    const base = getServerBaseUrl();
    const sseUrl = base ? `${base}/api/db/events` : '/api/db/events';
    eventSource = new EventSource(sseUrl);

    eventSource.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);
        if (payload?.type === 'DB_RESET') {
          resetDatabaseToRawCleanStateLocally().then(() => {
            if (typeof window !== 'undefined') {
              try {
                sessionStorage.removeItem('arka_pos_current_user_id');
              } catch {}
              localStorage.removeItem('arka_pos_current_user_id');
              localStorage.removeItem('arka_user');
              window.dispatchEvent(new CustomEvent('arka_db_synced', { detail: { timestamp: Date.now() } }));
              window.location.reload();
            }
          });
        } else if (payload?.type === 'DB_CHANGED') {
          if (typeof payload.version === 'number' && payload.version > knownServerVersion) {
            pullServerDbIfNewer();
          }
        }
      } catch (err) {}
    };

    eventSource.onerror = () => {
      if (eventSource) {
        try { eventSource.close(); } catch (e) {}
        eventSource = null;
      }
    };
  } catch (e) {
    console.warn('[Sync] EventSource setup error:', e);
  }
}

let activeInitialSyncPromise: Promise<boolean> | null = null;

// Initial sync on startup: pushes ONLY genuinely pending outbox mutations, then always pulls authoritative server DB
export async function initialTwoWaySync(options?: { forcePull?: boolean }): Promise<boolean> {
  if (isLocalDbIndependent()) return false;
  if (activeInitialSyncPromise) {
    if (!options?.forcePull) return activeInitialSyncPromise;
    await activeInitialSyncPromise.catch(() => {});
  }

  activeInitialSyncPromise = (async () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('arka_sync_status', { detail: { syncing: true } }));
    }
    try {
      hydrateOutboxFromStorage();
      const localUsersCount = await db.users.count();
      const isClient = isRemoteLanClientBrowser() || getAppExecutionMode() === 'client';

      if (options?.forcePull) {
        knownServerVersion = -1;
        serverRequiresAuth = false;
        authBlockedPush = false;
      }

      // If previous session closed before genuinely modified local mutations finished syncing, push the outbox delta FIRST
      // (skip pushing before login if server already requires auth and we have no token)
      if ((!serverRequiresAuth || Boolean(getServerAuthToken())) && (hasPendingSyncOutboxItems() || (pendingPushQueued && localUsersCount > 0 && !isClient))) {
        await pushLocalDbToServer().catch(() => false);
      }

      const syncRes = await serverFetch('/api/db/sync', { signal: safeTimeoutSignal(12000) });
      if (syncRes.status === 401) {
        serverRequiresAuth = true;
        return false;
      }
      if (syncRes.ok) {
        serverRequiresAuth = false;
        const syncData = await syncRes.json();
        const serverData = syncData.data || {};
        const serverHasData = Object.keys(serverData).some(
          k => Array.isArray(serverData[k]) && serverData[k].length > 0
        );

        if (serverHasData || isClient || options?.forcePull) {
          await importServerDataToLocalDb(serverData);
          if (syncData.version) {
            knownServerVersion = syncData.version;
          }
          if (hasPendingSyncOutboxItems() && !authBlockedPush) {
            setTimeout(() => { void pushLocalDbToServer(); }, 80);
          }
          return true;
        } else {
          if (syncData.version) {
            knownServerVersion = syncData.version;
          }
          if (localUsersCount > 0) {
            await pushLocalDbToServer({ forceFull: true });
          }
          return true;
        }
      }
    } catch (err) {
      console.warn('[Sync] Initial sync error (offline mode):', err);
    } finally {
      activeInitialSyncPromise = null;
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('arka_sync_status', { detail: { syncing: false } }));
      }
    }
    return false;
  })();

  return activeInitialSyncPromise;
}

// Attempt immediate flush when tab hides or page closes so pending mutations survive abrupt exits
function flushPendingSyncOnExit() {
  if (typeof window === 'undefined' || isLocalDbIndependent()) return;
  if (!pendingPushQueued && !hasPendingSyncOutboxItems() && pushDebounceTimer === null) return;

  persistSyncOutbox();
  if (pushDebounceTimer) {
    clearTimeout(pushDebounceTimer);
    pushDebounceTimer = null;
  }

  // Trigger async push AND best-effort keepalive flush for mutated delta records
  void pushLocalDbToServer();
  const dirtySet = new Set<string>(dirtySyncTables);
  const upsertsSnapshot: Record<string, any[]> = {};
  for (const tName of Object.keys(unsyncedUpsertIds)) {
    if (unsyncedUpsertIds[tName]?.size > 0) {
      upsertsSnapshot[tName] = Array.from(unsyncedUpsertIds[tName]);
      dirtySet.add(tName);
    }
  }
  const deletedSnapshot: Record<string, any[]> = {};
  for (const key of Object.keys(pendingDeletedIds)) {
    if (pendingDeletedIds[key]?.length > 0) {
      deletedSnapshot[key] = [...pendingDeletedIds[key]];
      dirtySet.add(key);
    }
  }
  if (dirtySet.size > 0) {
    exportDeltaTablesForPush(dirtySet, upsertsSnapshot, deletedSnapshot)
      .then((data) => {
        const body = JSON.stringify({ data, deleted: deletedSnapshot });
        if (body.length <= 60000) {
          serverFetch('/api/db/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            keepalive: true
          }).catch(() => {});
        }
      })
      .catch(() => {});
  }
}

// Start continuous background real-time sync with Linux/Windows server
export async function startServerDbSync(customIntervalMs?: number): Promise<boolean> {
  if (typeof window === 'undefined' || isLocalDbIndependent()) return false;

  // Poll /api/db/version every 3.5s so Windows Tauri Server and Mobile LAN clients stay linked in real-time
  const effectiveIntervalMs = customIntervalMs || 3500;

  // Attach mutation hooks to Dexie tables
  attachSyncHooks();

  // Initial two-way sync on mount FIRST before opening persistent SSE stream
  const synced = await initialTwoWaySync();

  // Connect to Live SSE push channel after initial load so it doesn't block HTTP/1.1 connection slots
  setTimeout(() => {
    setupLiveSseConnection();
  }, 800);

  if (syncInterval) clearInterval(syncInterval);

  // Periodic safety fallback interval
  syncInterval = setInterval(() => {
    pullServerDbIfNewer();
  }, effectiveIntervalMs);

  if (!lifecycleFlushAttached) {
    lifecycleFlushAttached = true;

    // Sync when window regains focus or device goes online
    window.addEventListener('focus', () => {
      if (pendingPushQueued && !isPushing) {
        void pushLocalDbToServer();
      } else {
        pullServerDbIfNewer();
      }
    });

    window.addEventListener('arka_auth_logged_in', (ev: Event) => {
      serverRequiresAuth = false;
      authBlockedPush = false;
      const skipInitialPull = Boolean((ev as CustomEvent)?.detail?.skipInitialPull);
      if (!skipInitialPull) {
        void initialTwoWaySync({ forcePull: true });
      }
      if (!eventSource) setupLiveSseConnection();
    });

    window.addEventListener('online', () => {
      if (pendingPushQueued || hasPendingSyncOutboxItems()) {
        void pushLocalDbToServer();
      } else {
        pullServerDbIfNewer();
      }
      if (!eventSource) setupLiveSseConnection();
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPendingSyncOnExit();
      }
    });

    window.addEventListener('pagehide', () => {
      flushPendingSyncOnExit();
    });

    window.addEventListener('beforeunload', (e) => {
      if (pendingPushQueued || isPushing || pushDebounceTimer !== null || hasPendingSyncOutboxItems()) {
        flushPendingSyncOnExit();
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  return synced;
}

// Debounced auto-push trigger to send any local changes to server
export function triggerServerDbSync(delayMs = 200) {
  pendingPushQueued = true;
  lastLocalMutationAt = Date.now();
  persistSyncOutbox();
  if (pushDebounceTimer) clearTimeout(pushDebounceTimer);
  pushDebounceTimer = setTimeout(() => {
    pushDebounceTimer = null;
    pushLocalDbToServer();
  }, delayMs);
}


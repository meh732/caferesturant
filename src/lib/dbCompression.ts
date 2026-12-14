import { db } from './db';

export interface ImageCompressOptions {
  maxSize?: number;
  quality?: number;
}

const ARRAY_PRESERVE_KEYS = new Set([
  'items',
  'lines',
  'ingredients',
  'permissions',
  'attachments',
  'changes',
  'allowedWarehouseIds',
  'bankBreakdown',
  'cashBoxBreakdown',
]);

/**
 * Compresses an uploaded image File into a compact WebP (or JPEG fallback) Data URL.
 * Typical reduction: 2-4 MB smartphone photo -> 10-30 KB (~99% smaller).
 */
export async function compressImageFile(
  file: File,
  options: ImageCompressOptions = {}
): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image file'));
    reader.readAsDataURL(file);
  });

  if (!rawDataUrl) return '';
  return compressImageDataUrl(rawDataUrl, options);
}

/**
 * Compresses an existing base64 image Data URL via offscreen canvas.
 * Leaves SVG icons and external HTTP(S) URLs untouched, and never enlarges already-tiny images.
 */
export async function compressImageDataUrl(
  dataUrl: string,
  options: ImageCompressOptions = {}
): Promise<string> {
  if (!dataUrl || typeof dataUrl !== 'string') return dataUrl;
  const trimmed = dataUrl.trim();
  if (!trimmed.startsWith('data:image/')) return trimmed;
  if (trimmed.startsWith('data:image/svg+xml')) return trimmed;

  // Skip already-compact images (< 16 KB base64)
  if (trimmed.length < 22000 && options.maxSize === undefined) {
    return trimmed;
  }

  const maxSize = options.maxSize ?? 380;
  const quality = options.quality ?? 0.72;

  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return trimmed;
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = trimmed;
    });

    const origW = img.naturalWidth || img.width || maxSize;
    const origH = img.naturalHeight || img.height || maxSize;
    const scale = Math.min(1, maxSize / Math.max(origW, origH));
    const targetW = Math.max(1, Math.round(origW * scale));
    const targetH = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return trimmed;

    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Prefer WebP (supports transparency & yields ~30% smaller output than JPEG)
    let compressed = '';
    try {
      const webp = canvas.toDataURL('image/webp', quality);
      if (webp.startsWith('data:image/webp')) {
        compressed = webp;
      }
    } catch {}

    if (!compressed) {
      // Preserve PNG alpha for logos if source was PNG & small, else JPEG
      const isPngSource = trimmed.startsWith('data:image/png');
      compressed = isPngSource
        ? canvas.toDataURL('image/png')
        : canvas.toDataURL('image/jpeg', quality);
    }

    return compressed && compressed.length < trimmed.length ? compressed : trimmed;
  } catch {
    return trimmed;
  }
}

/**
 * Strips null, undefined, and redundant empty-string properties from a record object
 * without removing required business arrays, booleans, numbers (0), or Dates.
 */
export function compactRecordForStorage<T>(record: T, _tableName?: string): T {
  if (!record || typeof record !== 'object' || record instanceof Date) {
    return record;
  }

  if (Array.isArray(record)) {
    return record.map((item) => compactRecordForStorage(item)) as unknown as T;
  }

  const out: Record<string, any> = {};
  for (const [key, val] of Object.entries(record as Record<string, any>)) {
    if (val === undefined || val === null) {
      continue;
    }
    if (typeof val === 'string' && val === '' && !ARRAY_PRESERVE_KEYS.has(key)) {
      continue;
    }
    if (val instanceof Date) {
      out[key] = val;
      continue;
    }
    if (Array.isArray(val)) {
      if (val.length === 0 && !ARRAY_PRESERVE_KEYS.has(key)) {
        continue;
      }
      out[key] = val.map((item) => compactRecordForStorage(item));
      continue;
    }
    if (typeof val === 'object') {
      const nested = compactRecordForStorage(val);
      if (Object.keys(nested).length > 0 || key === 'receiptSettings' || key === 'permissions') {
        out[key] = nested;
      }
      continue;
    }
    out[key] = val;
  }

  return out as T;
}

export function formatBytesFa(bytes: number): string {
  const safe = Math.max(0, Number(bytes) || 0);
  if (safe < 1024) {
    return `${Math.round(safe).toLocaleString('fa-IR')} بایت`;
  }
  if (safe < 1024 * 1024) {
    return `${(safe / 1024).toFixed(1).replace('.', '/')} کیلوبایت`;
  }
  return `${(safe / (1024 * 1024)).toFixed(2).replace('.', '/')} مگابایت`;
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function supportsNativeGzip(): boolean {
  return typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
}

export async function compressTextToGzipBytes(text: string): Promise<Uint8Array> {
  const rawBytes = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'undefined') {
    return rawBytes;
  }
  const stream = new Blob([rawBytes]).stream().pipeThrough(new CompressionStream('gzip'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

export async function decompressGzipBytesToText(bytes: Uint8Array): Promise<string> {
  if (!isGzipBytes(bytes)) {
    return new TextDecoder('utf-8').decode(bytes);
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('مرورگر یا سیستم فعلی از بازکردن فایل فشرده .gz پشتیبانی نمی‌کند.');
  }
  const cleanBytes = new Uint8Array(bytes);
  const stream = new Blob([cleanBytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const ab = await new Response(stream).arrayBuffer();
  return new TextDecoder('utf-8').decode(ab);
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export interface LocalDbFootprint {
  totalBytes: number;
  totalRecords: number;
  mediaBytes: number;
  tables: Array<{ tableName: string; count: number; bytes: number }>;
}

const COMPACT_ALL_TABLES = [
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
  'rawMaterialCategories',
  'journalEntries',
  'customerWalletTransactions',
  'waiterCalls',
  'activityLogs',
  'fiscalYears',
  'dailyClosings',
] as const;

export async function estimateLocalDbFootprint(): Promise<LocalDbFootprint> {
  const encoder = new TextEncoder();
  const tables: Array<{ tableName: string; count: number; bytes: number }> = [];
  let totalBytes = 0;
  let totalRecords = 0;
  let mediaBytes = 0;

  for (const tableName of COMPACT_ALL_TABLES) {
    const tbl = (db as any)[tableName];
    if (!tbl) continue;
    try {
      const rows = await tbl.toArray();
      const jsonStr = JSON.stringify(rows);
      const bytes = encoder.encode(jsonStr).length;
      totalBytes += bytes;
      totalRecords += rows.length;
      tables.push({ tableName, count: rows.length, bytes });

      if (tableName === 'menuItems') {
        for (const r of rows) {
          if (typeof r?.image === 'string' && r.image.startsWith('data:')) {
            mediaBytes += r.image.length;
          }
        }
      } else if (tableName === 'settings') {
        for (const r of rows) {
          if (typeof r?.logoUrl === 'string' && r.logoUrl.startsWith('data:')) {
            mediaBytes += r.logoUrl.length;
          }
          if (typeof r?.receiptSettings?.logoUrl === 'string' && r.receiptSettings.logoUrl.startsWith('data:')) {
            mediaBytes += r.receiptSettings.logoUrl.length;
          }
        }
      } else if (tableName === 'chatMessages') {
        for (const r of rows) {
          if (typeof r?.voiceNote?.dataUrl === 'string') {
            mediaBytes += r.voiceNote.dataUrl.length;
          }
          if (Array.isArray(r?.attachments)) {
            for (const att of r.attachments) {
              if (typeof att?.dataUrl === 'string') mediaBytes += att.dataUrl.length;
            }
          }
        }
      }
    } catch {}
  }

  tables.sort((a, b) => b.bytes - a.bytes);
  return { totalBytes, totalRecords, mediaBytes, tables };
}

export interface CompactionResult {
  beforeBytes: number;
  afterBytes: number;
  beforeRecords: number;
  afterRecords: number;
  compressedMediaCount: number;
  prunedEphemeralCount: number;
}

/**
 * Safely compacts local database without deleting ANY financial, invoice, customer,
 * warehouse, stock, recipe, cheque, or payroll records.
 */
export async function compactAndOptimizeLocalDatabase(): Promise<CompactionResult> {
  const before = await estimateLocalDbFootprint();
  let compressedMediaCount = 0;
  let prunedEphemeralCount = 0;

  // 1. Re-compress oversized base64 menu images
  try {
    const menuItems = await db.menuItems.toArray();
    const updatedMenu: any[] = [];
    for (const item of menuItems) {
      let next = compactRecordForStorage(item, 'menuItems');
      if (
        typeof next.image === 'string' &&
        next.image.startsWith('data:image/') &&
        !next.image.startsWith('data:image/svg+xml') &&
        next.image.length > 35000
      ) {
        const shrunk = await compressImageDataUrl(next.image, { maxSize: 360, quality: 0.72 });
        if (shrunk.length < next.image.length) {
          next.image = shrunk;
          compressedMediaCount++;
        }
      }
      if (JSON.stringify(next) !== JSON.stringify(item)) {
        updatedMenu.push(next);
      }
    }
    if (updatedMenu.length > 0) {
      await db.menuItems.bulkPut(updatedMenu);
    }
  } catch {}

  // 2. Re-compress oversized logos in settings
  try {
    const settingsRows = await db.settings.toArray();
    for (const s of settingsRows) {
      let changed = false;
      const next = compactRecordForStorage({ ...s }, 'settings') as any;
      if (
        typeof next.logoUrl === 'string' &&
        next.logoUrl.startsWith('data:image/') &&
        next.logoUrl.length > 35000
      ) {
        const shrunk = await compressImageDataUrl(next.logoUrl, { maxSize: 280, quality: 0.78 });
        if (shrunk.length < next.logoUrl.length) {
          next.logoUrl = shrunk;
          compressedMediaCount++;
          changed = true;
        }
      }
      if (
        next.receiptSettings &&
        typeof next.receiptSettings.logoUrl === 'string' &&
        next.receiptSettings.logoUrl.startsWith('data:image/') &&
        next.receiptSettings.logoUrl.length > 35000
      ) {
        const shrunk = await compressImageDataUrl(next.receiptSettings.logoUrl, { maxSize: 280, quality: 0.78 });
        if (shrunk.length < next.receiptSettings.logoUrl.length) {
          next.receiptSettings.logoUrl = shrunk;
          compressedMediaCount++;
          changed = true;
        }
      }
      if (changed || JSON.stringify(next) !== JSON.stringify(s)) {
        await db.settings.put(next);
      }
    }
  } catch {}

  // 3. Re-compress oversized image attachments in chatMessages
  try {
    const chatRows = await db.chatMessages.toArray();
    const updatedChat: any[] = [];
    for (const msg of chatRows) {
      let next = compactRecordForStorage(msg, 'chatMessages') as any;
      let modified = false;
      if (Array.isArray(next.attachments)) {
        for (let i = 0; i < next.attachments.length; i++) {
          const att = next.attachments[i];
          if (
            att?.type === 'image' &&
            typeof att.dataUrl === 'string' &&
            att.dataUrl.startsWith('data:image/') &&
            att.dataUrl.length > 55000
          ) {
            const shrunk = await compressImageDataUrl(att.dataUrl, { maxSize: 720, quality: 0.65 });
            if (shrunk.length < att.dataUrl.length) {
              att.dataUrl = shrunk;
              att.size = Math.round((shrunk.length * 3) / 4);
              compressedMediaCount++;
              modified = true;
            }
          }
        }
      }
      if (modified || JSON.stringify(next) !== JSON.stringify(msg)) {
        updatedChat.push(next);
      }
    }
    if (updatedChat.length > 0) {
      await db.chatMessages.bulkPut(updatedChat);
    }
  } catch {}

  // 4. Prune ONLY stale non-financial ephemeral notifications/calls/archived temp queue rows
  const now = Date.now();
  const fourteenDaysAgo = now - 14 * 24 * 60 * 60 * 1000;
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
  const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;

  try {
    const notifs = await db.systemNotifications.toArray();
    const staleNotifIds = notifs
      .filter((n) => n.id && n.isRead && new Date(n.createdAt).getTime() < fourteenDaysAgo)
      .map((n) => n.id!);
    if (staleNotifIds.length > 0) {
      await db.systemNotifications.bulkDelete(staleNotifIds);
      prunedEphemeralCount += staleNotifIds.length;
    }
  } catch {}

  try {
    const waiterCallsTable = (db as any).waiterCalls;
    if (waiterCallsTable) {
      const calls = await waiterCallsTable.toArray();
      const staleCallIds = calls
        .filter((c: any) => c.id && c.status !== 'pending' && new Date(c.createdAt).getTime() < sevenDaysAgo)
        .map((c: any) => c.id);
      if (staleCallIds.length > 0) {
        await waiterCallsTable.bulkDelete(staleCallIds);
        prunedEphemeralCount += staleCallIds.length;
      }
    }
  } catch {}

  try {
    const netOrders = await db.networkOrders.toArray();
    // Completed/rejected networkOrders already live permanently in `orders` once invoiced
    const staleNetIds = netOrders
      .filter(
        (o) =>
          o.id &&
          (o.status === 'completed' || o.status === 'rejected') &&
          new Date(o.createdAt).getTime() < thirtyDaysAgo
      )
      .map((o) => o.id!);
    if (staleNetIds.length > 0) {
      await db.networkOrders.bulkDelete(staleNetIds);
      prunedEphemeralCount += staleNetIds.length;
    }
  } catch {}

  // 5. Compact empty/null fields on core records (100% preserving every record & accounting field)
  const coreTablesToCompact = [
    'orders',
    'customers',
    'expenses',
    'journalEntries',
    'stockTransactions',
    'financialTransactions',
    'customerWalletTransactions',
    'rawMaterials',
    'warehouseTransfers',
    'recipes',
    'activityLogs',
  ] as const;

  for (const tName of coreTablesToCompact) {
    const tbl = (db as any)[tName];
    if (!tbl) continue;
    try {
      const rows = await tbl.toArray();
      const changedRows: any[] = [];
      for (const row of rows) {
        const compacted = compactRecordForStorage(row, tName);
        if (JSON.stringify(compacted) !== JSON.stringify(row)) {
          changedRows.push(compacted);
        }
      }
      if (changedRows.length > 0) {
        await tbl.bulkPut(changedRows);
      }
    } catch {}
  }

  const after = await estimateLocalDbFootprint();
  return {
    beforeBytes: before.totalBytes,
    afterBytes: after.totalBytes,
    beforeRecords: before.totalRecords,
    afterRecords: after.totalRecords,
    compressedMediaCount,
    prunedEphemeralCount,
  };
}

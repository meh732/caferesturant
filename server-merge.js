import { compactRecordPayload } from './server-pg.js';

export function getRecordTimestampMs(item) {
  if (!item || typeof item !== 'object') return 0;
  const raw = item.updatedAt !== undefined && item.updatedAt !== null ? item.updatedAt : item.lastUpdated;
  if (raw === undefined || raw === null || raw === '') return 0;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw < 1e11 ? Math.round(raw * 1000) : raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return n < 1e11 ? Math.round(n * 1000) : n;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  return 0;
}

export function capEphemeralTableRows(tableName, rows) {
  if (!Array.isArray(rows)) return rows;
  if (tableName === 'systemNotifications' && rows.length > 300) {
    const unread = rows.filter((r) => !r?.isRead);
    const read = rows
      .filter((r) => Boolean(r?.isRead))
      .sort((a, b) => new Date(b?.createdAt || 0).getTime() - new Date(a?.createdAt || 0).getTime());
    const keepReadCount = Math.max(0, 300 - unread.length);
    return [...unread, ...read.slice(0, keepReadCount)];
  }
  if (tableName === 'waiterCalls' && rows.length > 150) {
    const pending = rows.filter((r) => r?.status === 'pending');
    const resolved = rows
      .filter((r) => r?.status !== 'pending')
      .sort((a, b) => new Date(b?.createdAt || 0).getTime() - new Date(a?.createdAt || 0).getTime());
    const keepResolvedCount = Math.max(0, 150 - pending.length);
    return [...pending, ...resolved.slice(0, keepResolvedCount)];
  }
  if (tableName === 'networkOrders' && rows.length > 250) {
    const active = rows.filter((r) => r?.status === 'pending' || r?.status === 'accepted');
    const finished = rows
      .filter((r) => r?.status !== 'pending' && r?.status !== 'accepted')
      .sort((a, b) => new Date(b?.createdAt || 0).getTime() - new Date(a?.createdAt || 0).getTime());
    const keepFinishedCount = Math.max(0, 250 - active.length);
    return [...active, ...finished.slice(0, keepFinishedCount)];
  }
  return rows;
}

function stripUnsafeKeys(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    clean[k] = v;
  }
  return clean;
}

// Smart merge table records by ID (with singleton, natural-key deduplication & updatedAt conflict protection)
export function mergeTableData(existingArr = [], incomingArr = [], deletedIds = [], tableName = '') {
  if (tableName === 'settings') {
    const combined = [
      ...(Array.isArray(existingArr) ? existingArr : []),
      ...(Array.isArray(incomingArr) ? incomingArr : [])
    ].filter((it) => it && typeof it === 'object');
    if (combined.length === 0) return [];
    const merged = combined.reduce((acc, item) => ({ ...acc, ...stripUnsafeKeys(item) }), {});
    merged.id = 1;
    return [compactRecordPayload(merged)];
  }

  const deletedSet = new Set((deletedIds || []).map(String));

  if (tableName === 'chartOfAccounts') {
    const byCode = new Map();
    const processList = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || !item.code) continue;
        const idStr = item.id !== undefined ? String(item.id) : '';
        if (idStr && deletedSet.has(idStr)) continue;
        const codeStr = String(item.code);
        const prev = byCode.get(codeStr);
        byCode.set(codeStr, compactRecordPayload({
          ...prev,
          ...item,
          id: item.id || prev?.id || Number(codeStr)
        }));
      }
    };
    processList(existingArr);
    processList(incomingArr);
    return Array.from(byCode.values());
  }

  if (tableName === 'networkOrders') {
    const statusRank = { pending: 1, accepted: 2, rejected: 3, completed: 4 };
    const byKey = new Map();
    const processOrders = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item) continue;
        const idStr = item.id !== undefined ? String(item.id) : '';
        if (idStr && deletedSet.has(idStr)) continue;
        const naturalKey = item.tempId ? `temp:${String(item.tempId)}` : `id:${idStr || JSON.stringify(item)}`;
        const prev = byKey.get(naturalKey);
        if (!prev) {
          byKey.set(naturalKey, compactRecordPayload(item));
        } else {
          const prevRank = statusRank[prev.status] || 0;
          const nextRank = statusRank[item.status] || 0;
          const winner = nextRank >= prevRank ? { ...prev, ...item } : { ...item, ...prev };
          // Never downgrade completed order metadata
          if (prev.status === 'completed' || item.status === 'completed') {
            winner.status = 'completed';
            winner.completedOrderId = item.completedOrderId || prev.completedOrderId;
            winner.completedInvoiceNumber = item.completedInvoiceNumber || prev.completedInvoiceNumber;
          }
          byKey.set(naturalKey, compactRecordPayload(winner));
        }
      }
    };
    processOrders(existingArr);
    processOrders(incomingArr);
    return capEphemeralTableRows('networkOrders', Array.from(byKey.values()));
  }

  if (tableName === 'systemNotifications') {
    const byKey = new Map();
    const processNotifs = (list) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item) continue;
        const idStr = item.id !== undefined ? String(item.id) : '';
        if (idStr && deletedSet.has(idStr)) continue;
        let naturalKey = idStr ? `id:${idStr}` : JSON.stringify(item);
        if (item.type === 'new_order') {
          const tId = item.metadata?.tempId
            ? String(item.metadata.tempId)
            : (typeof item.category === 'string' && item.category.startsWith('order-')
              ? item.category.slice(6)
              : '');
          if (tId) {
            naturalKey = `new_order:${tId}`;
          }
        }
        const prev = byKey.get(naturalKey);
        if (!prev) {
          byKey.set(naturalKey, compactRecordPayload(item));
        } else {
          byKey.set(naturalKey, compactRecordPayload({
            ...prev,
            ...item,
            isRead: Boolean(prev.isRead || item.isRead)
          }));
        }
      }
    };
    processNotifs(existingArr);
    processNotifs(incomingArr);
    return capEphemeralTableRows('systemNotifications', Array.from(byKey.values()));
  }

  if (tableName === 'warehouseStocks') {
    const byPair = new Map();
    const processStocks = (list, isIncoming) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item) continue;
        const idStr = item.id !== undefined ? String(item.id) : (item.tempId ? String(item.tempId) : '');
        if (idStr && deletedSet.has(idStr)) continue;
        const naturalKey = (item.warehouseId !== undefined && item.materialId !== undefined)
          ? `${Number(item.warehouseId)}::${Number(item.materialId)}`
          : (idStr ? `id:${idStr}` : JSON.stringify(item));
        const prev = byPair.get(naturalKey);
        if (!prev) {
          byPair.set(naturalKey, compactRecordPayload(item));
        } else {
          // Compare lastUpdated timestamp first so an older stale retry never overwrites a newer stock balance
          const sameId = item.id !== undefined && prev.id !== undefined && String(item.id) === String(prev.id);
          const prevTime = getRecordTimestampMs(prev);
          const nextTime = getRecordTimestampMs(item);
          const pickIncoming =
            nextTime > prevTime ||
            (nextTime === prevTime && (sameId || isIncoming || (Number(item.id) || 0) >= (Number(prev.id) || 0)));
          if (pickIncoming) {
            byPair.set(naturalKey, compactRecordPayload(item));
          }
        }
      }
    };
    processStocks(existingArr, false);
    processStocks(incomingArr, true);
    return capEphemeralTableRows(tableName, Array.from(byPair.values()));
  }

  if (tableName === 'dailyClosings') {
    const byDateKey = new Map();
    const processClosings = (list, isIncoming) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item) continue;
        const idStr = item.id !== undefined ? String(item.id) : (item.tempId ? String(item.tempId) : '');
        if (idStr && deletedSet.has(idStr)) continue;
        const naturalKey = item.dateKey ? `date:${String(item.dateKey)}` : (idStr ? `id:${idStr}` : JSON.stringify(item));
        const prev = byDateKey.get(naturalKey);
        if (!prev) {
          byDateKey.set(naturalKey, compactRecordPayload(item));
        } else {
          const prevTime = getRecordTimestampMs(prev);
          const nextTime = getRecordTimestampMs(item);
          const pickIncoming =
            nextTime > prevTime ||
            (nextTime === prevTime && (isIncoming || (Number(item.id) || 0) >= (Number(prev.id) || 0)));
          if (pickIncoming) {
            byDateKey.set(naturalKey, compactRecordPayload(item));
          }
        }
      }
    };
    processClosings(existingArr, false);
    processClosings(incomingArr, true);
    return capEphemeralTableRows(tableName, Array.from(byDateKey.values()));
  }

  const map = new Map();

  if (Array.isArray(existingArr)) {
    for (const item of existingArr) {
      if (!item) continue;
      const key = item.id !== undefined ? String(item.id) : (item.tempId ? String(item.tempId) : JSON.stringify(item));
      if (!deletedSet.has(key)) {
        const prev = map.get(key);
        if (!prev) {
          map.set(key, compactRecordPayload(item));
        } else {
          const prevTime = getRecordTimestampMs(prev);
          const nextTime = getRecordTimestampMs(item);
          if ((prevTime === 0 && nextTime === 0) || nextTime >= prevTime) {
            map.set(key, compactRecordPayload(item));
          }
        }
      }
    }
  }

  if (Array.isArray(incomingArr)) {
    for (const item of incomingArr) {
      if (!item) continue;
      const key = item.id !== undefined ? String(item.id) : (item.tempId ? String(item.tempId) : JSON.stringify(item));
      if (!deletedSet.has(key)) {
        const prev = map.get(key);
        if (!prev) {
          map.set(key, compactRecordPayload(item));
        } else {
          const prevTime = getRecordTimestampMs(prev);
          const nextTime = getRecordTimestampMs(item);
          // Protect existing newer records against stale client snapshots or timestamp-less legacy full pushes
          if ((prevTime === 0 && nextTime === 0) || nextTime >= prevTime) {
            map.set(key, compactRecordPayload(item));
          }
        }
      }
    }
  }

  return capEphemeralTableRows(tableName, Array.from(map.values()));
}

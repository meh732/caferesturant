import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { execFile } from 'child_process';
import { promisify } from 'util';
import pg from 'pg';

const execFileAsync = promisify(execFile);
const { Pool } = pg;

export const ALLOWED_TABLES = new Set([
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
  'dailyClosings'
]);

function isValidTableName(name) {
  if (!name || typeof name !== 'string') return false;
  if (ALLOWED_TABLES.has(name)) return true;
  return /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name);
}

export function extractRecordId(tableName, item, fallbackIdx = 0) {
  if (!item || typeof item !== 'object') return `row_${fallbackIdx}`;
  if (tableName === 'settings') return '1';
  if (tableName === 'chartOfAccounts' && item.code !== undefined && item.code !== null && String(item.code).trim() !== '') {
    return String(item.code);
  }
  if (item.id !== undefined && item.id !== null && String(item.id).trim() !== '') {
    return String(item.id);
  }
  if (item.tempId !== undefined && item.tempId !== null && String(item.tempId).trim() !== '') {
    return String(item.tempId);
  }
  if (item.code !== undefined && item.code !== null && String(item.code).trim() !== '') {
    return String(item.code);
  }
  return `row_${fallbackIdx}`;
}

function getPgPoolConfig() {
  const connectionString = (process.env.DATABASE_URL || '').trim();
  if (connectionString) {
    return {
      connectionString,
      max: parseInt(process.env.PG_POOL_MAX || '12', 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000
    };
  }

  const host = (process.env.PGHOST || '').trim();
  const user = (process.env.PGUSER || '').trim();
  const database = (process.env.PGDATABASE || '').trim();
  const password = process.env.PGPASSWORD;
  const port = parseInt(process.env.PGPORT || '5432', 10);

  if (host && user && database) {
    return {
      host,
      port: Number.isFinite(port) ? port : 5432,
      user,
      password: password !== undefined ? String(password) : undefined,
      database,
      max: parseInt(process.env.PG_POOL_MAX || '12', 10),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000
    };
  }

  // Fallback for Windows Electron/Tauri Server bundled PostgreSQL (%LOCALAPPDATA%\ArkaPOS\pg_config.json)
  const pgConfigCandidates = [
    process.env.ARKA_PG_CONFIG_PATH,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ArkaPOS', 'pg_config.json') : null
  ].filter(Boolean);

  for (const cfgPath of pgConfigCandidates) {
    try {
      if (fs.existsSync(cfgPath)) {
        const raw = fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '');
        const cfg = JSON.parse(raw);
        if (cfg && cfg.host && cfg.user && cfg.database) {
          const parsedPort = parseInt(String(cfg.port || '5432'), 10);
          return {
            host: String(cfg.host),
            port: Number.isFinite(parsedPort) ? parsedPort : 5432,
            user: String(cfg.user),
            password: cfg.password !== undefined ? String(cfg.password) : undefined,
            database: String(cfg.database),
            max: parseInt(process.env.PG_POOL_MAX || '12', 10),
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 5000
          };
        }
      }
    } catch {}
  }

  return null;
}

let pool = null;
let pgActive = false;
let pgDatabaseName = '';
let pgServerVersion = '';
let lastPgError = null;
let writeQueue = Promise.resolve();

export function isPostgresActive() {
  return pgActive && pool !== null;
}

export function getPostgresPool() {
  return pool;
}

async function ensureSchema(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS arka_meta (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS arka_records (
      table_name TEXT NOT NULL,
      record_id TEXT NOT NULL,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (table_name, record_id)
    );
  `);

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_arka_records_table ON arka_records (table_name);
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS arka_backups (
      id BIGSERIAL PRIMARY KEY,
      backup_type TEXT NOT NULL,
      db_version BIGINT NOT NULL,
      stats JSONB NOT NULL DEFAULT '{}'::jsonb,
      payload JSONB,
      payload_gz BYTEA,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE arka_backups ADD COLUMN IF NOT EXISTS payload_gz BYTEA;
    ALTER TABLE arka_backups ALTER COLUMN payload DROP NOT NULL;
  `);
}

const PRESERVE_ARRAY_KEYS = new Set(['items', 'lines', 'ingredients', 'permissions', 'attachments', 'changes', 'allowedWarehouseIds', 'bankBreakdown', 'cashBoxBreakdown']);

export function compactRecordPayload(val) {
  if (val === null || val === undefined) return val;
  if (val instanceof Date) return val;
  if (Array.isArray(val)) {
    return val.map((item) => compactRecordPayload(item));
  }
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (v === null || v === undefined) continue;
      if (typeof v === 'string' && v === '' && !PRESERVE_ARRAY_KEYS.has(k)) continue;
      if (Array.isArray(v)) {
        if (v.length === 0 && !PRESERVE_ARRAY_KEYS.has(k)) continue;
        out[k] = v.map((item) => compactRecordPayload(item));
        continue;
      }
      if (typeof v === 'object' && !(v instanceof Date)) {
        const nested = compactRecordPayload(v);
        if (Object.keys(nested).length > 0 || k === 'receiptSettings' || k === 'permissions') {
          out[k] = nested;
        }
        continue;
      }
      out[k] = v;
    }
    return out;
  }
  return val;
}

function readJsonCandidate(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      if (parsed.data && typeof parsed.data === 'object') {
        return {
          version: Number(parsed.version || 1),
          lastUpdated: Number(parsed.lastUpdated || Date.now()),
          data: parsed.data
        };
      }
      // Support flat backup format where tables are at root
      const data = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (Array.isArray(v) && isValidTableName(k)) {
          data[k] = v;
        }
      }
      if (Object.keys(data).length > 0) {
        return {
          version: Number(parsed.version || 1),
          lastUpdated: Date.now(),
          data
        };
      }
    }
  } catch (err) {
    console.error(`[PostgreSQL] Failed reading JSON candidate ${filePath}:`, err.message);
  }
  return null;
}

function countBusinessRecords(dataObj = {}) {
  let count = 0;
  for (const [tableName, rows] of Object.entries(dataObj || {})) {
    if (!Array.isArray(rows)) continue;
    if (tableName === 'chartOfAccounts' || tableName === 'rawMaterialCategories') continue;
    count += rows.length;
  }
  return count;
}

function computeStats(dataObj = {}) {
  const tableCounts = {};
  let totalRecords = 0;
  for (const [tableName, rows] of Object.entries(dataObj || {})) {
    if (!Array.isArray(rows)) continue;
    tableCounts[tableName] = rows.length;
    totalRecords += rows.length;
  }
  return {
    totalRecords,
    orders: (dataObj.orders || []).length,
    menuItems: (dataObj.menuItems || []).length,
    customers: (dataObj.customers || []).length,
    warehouses: (dataObj.warehouses || []).length,
    rawMaterials: (dataObj.rawMaterials || []).length,
    recipes: (dataObj.recipes || []).length,
    journalEntries: (dataObj.journalEntries || []).length,
    tableCounts
  };
}

async function batchInsertTableRecords(client, tableName, rows) {
  if (!Array.isArray(rows) || rows.length === 0) return;

  // Deduplicate by recordId keeping the latest occurrence so UNNEST upsert never hits SQLSTATE 21000
  const deduped = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || typeof row !== 'object') continue;
    const compactedRow = compactRecordPayload(row);
    const recordId = extractRecordId(tableName, compactedRow, i);
    deduped.set(recordId, JSON.stringify(compactedRow));
  }

  if (deduped.size === 0) return;
  const entries = Array.from(deduped.entries());
  const CHUNK_SIZE = 500;

  for (let offset = 0; offset < entries.length; offset += CHUNK_SIZE) {
    const chunk = entries.slice(offset, offset + CHUNK_SIZE);
    const ids = chunk.map(([id]) => id);
    const payloads = chunk.map(([, payload]) => payload);
    await client.query(
      `INSERT INTO arka_records (table_name, record_id, payload, updated_at)
       SELECT $1, u.record_id, u.payload::jsonb, NOW()
       FROM UNNEST($2::text[], $3::text[]) AS u(record_id, payload)
       ON CONFLICT (table_name, record_id)
       DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()`,
      [tableName, ids, payloads]
    );
  }
}

async function writeFullStateTx(client, state, { recordSnapshotType = null } = {}) {
  const version = Number(state.version || 1);
  const lastUpdated = Number(state.lastUpdated || Date.now());
  const data = state.data && typeof state.data === 'object' ? state.data : {};
  const isRawClean = data.isRawClean === true;

  await client.query('DELETE FROM arka_records');

  for (const [tableName, rows] of Object.entries(data)) {
    if (tableName === 'isRawClean' || !isValidTableName(tableName) || !Array.isArray(rows)) continue;
    await batchInsertTableRecords(client, tableName, rows);
  }

  await client.query(
    `INSERT INTO arka_meta (key, value, updated_at)
     VALUES ('db_version', $1::jsonb, NOW()),
            ('last_updated', $2::jsonb, NOW()),
            ('is_raw_clean', $3::jsonb, NOW())
     ON CONFLICT (key)
     DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(version), JSON.stringify(lastUpdated), JSON.stringify(isRawClean)]
  );

  if (recordSnapshotType) {
    const stats = computeStats(data);
    const snapshotJson = JSON.stringify({
      version,
      lastUpdated,
      exportedAt: new Date().toISOString(),
      storageEngine: 'postgresql',
      data
    });
    const gzBuffer = zlib.gzipSync(Buffer.from(snapshotJson, 'utf-8'), { level: 9 });
    await client.query(
      `INSERT INTO arka_backups (backup_type, db_version, stats, payload, payload_gz)
       VALUES ($1, $2, $3::jsonb, NULL, $4)`,
      [String(recordSnapshotType), version, JSON.stringify(stats), gzBuffer]
    );
    // Retain latest 3 compressed snapshots inside PG table to prevent unbounded disk bloat
    await client.query(
      `DELETE FROM arka_backups
       WHERE id NOT IN (SELECT id FROM arka_backups ORDER BY id DESC LIMIT 3)`
    );
  }
}

export async function loadStateFromPg() {
  if (!isPostgresActive()) return null;

  const metaRes = await pool.query('SELECT key, value FROM arka_meta');
  const metaMap = new Map();
  for (const row of metaRes.rows) {
    metaMap.set(row.key, row.value);
  }

  const recRes = await pool.query(
    'SELECT table_name, record_id, payload FROM arka_records ORDER BY table_name ASC, record_id ASC'
  );

  const data = {};
  // Always materialize every known Arka table key so empty tables are explicitly synced and cleared cleanly
  for (const tbl of ALLOWED_TABLES) {
    data[tbl] = [];
  }
  for (const row of recRes.rows) {
    if (!data[row.table_name]) data[row.table_name] = [];
    data[row.table_name].push(row.payload);
  }

  if (metaMap.get('is_raw_clean') === true) {
    data.isRawClean = true;
  }

  return {
    version: Number(metaMap.get('db_version') || 1),
    lastUpdated: Number(metaMap.get('last_updated') || Date.now()),
    data
  };
}

export async function saveFullStateToPg(state, { recordSnapshotType = null } = {}) {
  if (!isPostgresActive()) return false;

  const job = async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await writeFullStateTx(client, state, { recordSnapshotType });
      await client.query('COMMIT');
      return true;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('[PostgreSQL] Transaction failed during saveFullStateToPg:', err.message);
      throw err;
    } finally {
      client.release();
    }
  };

  writeQueue = writeQueue.then(job, job);
  return writeQueue;
}

export async function upsertTablesToPg(tablesObj, deletedMap = {}, meta = {}) {
  if (!isPostgresActive()) return false;

  const job = async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      for (const [tableName, rows] of Object.entries(tablesObj || {})) {
        if (tableName === 'isRawClean' || !isValidTableName(tableName) || !Array.isArray(rows)) continue;

        // Replace that table cleanly within the transaction using fast batched UNNEST upsert
        await client.query('DELETE FROM arka_records WHERE table_name = $1', [tableName]);
        await batchInsertTableRecords(client, tableName, rows);
      }

      for (const [tableName, deletedIds] of Object.entries(deletedMap || {})) {
        if (!isValidTableName(tableName) || !Array.isArray(deletedIds) || deletedIds.length === 0) continue;
        const stringIds = deletedIds.map(String);
        await client.query(
          'DELETE FROM arka_records WHERE table_name = $1 AND record_id = ANY($2::text[])',
          [tableName, stringIds]
        );
      }

      if (meta.version !== undefined) {
        await client.query(
          `INSERT INTO arka_meta (key, value, updated_at)
           VALUES ('db_version', $1::jsonb, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [JSON.stringify(Number(meta.version))]
        );
      }
      if (meta.lastUpdated !== undefined) {
        await client.query(
          `INSERT INTO arka_meta (key, value, updated_at)
           VALUES ('last_updated', $1::jsonb, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [JSON.stringify(Number(meta.lastUpdated))]
        );
      }
      if (meta.isRawClean !== undefined) {
        await client.query(
          `INSERT INTO arka_meta (key, value, updated_at)
           VALUES ('is_raw_clean', $1::jsonb, NOW())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
          [JSON.stringify(Boolean(meta.isRawClean))]
        );
      }

      await client.query('COMMIT');
      return true;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('[PostgreSQL] Transaction failed during upsertTablesToPg:', err.message);
      throw err;
    } finally {
      client.release();
    }
  };

  writeQueue = writeQueue.then(job, job);
  return writeQueue;
}

export async function recordPgBackupSnapshot(backupType, state) {
  if (!isPostgresActive()) return null;
  const data = state?.data || {};
  const version = Number(state?.version || 1);
  const stats = computeStats(data);
  const snapshotJson = JSON.stringify({
    version,
    lastUpdated: Number(state?.lastUpdated || Date.now()),
    exportedAt: new Date().toISOString(),
    storageEngine: 'postgresql',
    data
  });
  const gzBuffer = zlib.gzipSync(Buffer.from(snapshotJson, 'utf-8'), { level: 9 });
  const res = await pool.query(
    `INSERT INTO arka_backups (backup_type, db_version, stats, payload, payload_gz)
     VALUES ($1, $2, $3::jsonb, NULL, $4)
     RETURNING id, created_at`,
    [String(backupType || 'manual'), version, JSON.stringify(stats), gzBuffer]
  );
  await pool.query(
    `DELETE FROM arka_backups
     WHERE id NOT IN (SELECT id FROM arka_backups ORDER BY id DESC LIMIT 3)`
  );
  return res.rows[0] || null;
}

export async function exportFullSnapshotFromPg() {
  if (!isPostgresActive()) return null;
  const state = await loadStateFromPg();
  if (!state) return null;
  return {
    version: state.version || 1,
    lastUpdated: state.lastUpdated || Date.now(),
    exportedAt: new Date().toISOString(),
    storageEngine: 'postgresql',
    database: pgDatabaseName,
    ...state.data,
    data: state.data
  };
}

function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  return `'${String(val).replace(/'/g, "''")}'`;
}

function escapePgCopyField(val) {
  if (val === null || val === undefined) return '\\N';
  return String(val)
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

function buildPortableSqlDumpFromRows(metaRows, recordRows, dbLabel = 'arka_pos') {
  const tableCounts = {};
  for (const tbl of ALLOWED_TABLES) tableCounts[tbl] = 0;
  for (const row of recordRows) {
    tableCounts[row.table_name] = (tableCounts[row.table_name] || 0) + 1;
  }
  const summaryParts = Object.entries(tableCounts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`);

  const exportedAt = new Date().toISOString();
  const lines = [
    '-- Arka POS PostgreSQL Full Transactional Backup (100% Complete - Compact COPY Format)',
    '-- Format Version: 4 (Cross-Version Compatible: PostgreSQL 12-18 Linux/Windows)',
    `-- Exported At: ${exportedAt}`,
    `-- Database: ${dbLabel}`,
    `-- Total Tables Covered: ${Object.keys(tableCounts).length} | Total Records: ${recordRows.length}`,
    `-- Table Manifest: ${summaryParts.join(', ')}`,
    "SET client_encoding = 'UTF8';",
    'SET standard_conforming_strings = on;',
    'BEGIN;',
    '',
    'CREATE TABLE IF NOT EXISTS arka_meta (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
    'CREATE TABLE IF NOT EXISTS arka_records (table_name TEXT NOT NULL, record_id TEXT NOT NULL, payload JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (table_name, record_id));',
    'CREATE INDEX IF NOT EXISTS idx_arka_records_table ON arka_records (table_name);',
    "CREATE TABLE IF NOT EXISTS arka_backups (id BIGSERIAL PRIMARY KEY, backup_type TEXT NOT NULL, db_version BIGINT NOT NULL, stats JSONB NOT NULL DEFAULT '{}'::jsonb, payload JSONB, payload_gz BYTEA, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());",
    '',
    'TRUNCATE TABLE arka_meta;',
    'TRUNCATE TABLE arka_records;'
  ];

  const metaWithManifest = [
    ...metaRows.filter((r) => r && r.key !== 'backup_manifest'),
    {
      key: 'backup_manifest',
      value: {
        formatVersion: 4,
        exportedAt,
        totalTables: Object.keys(tableCounts).length,
        totalRecords: recordRows.length,
        tableCounts
      }
    }
  ];

  lines.push('COPY arka_meta (key, value) FROM stdin;');
  for (const row of metaWithManifest) {
    lines.push(`${escapePgCopyField(row.key)}\t${escapePgCopyField(JSON.stringify(row.value))}`);
  }
  lines.push('\\.');
  lines.push('');

  lines.push('COPY arka_records (table_name, record_id, payload) FROM stdin;');
  for (const row of recordRows) {
    const compacted = compactRecordPayload(row.payload);
    lines.push(
      `${escapePgCopyField(row.table_name)}\t${escapePgCopyField(row.record_id)}\t${escapePgCopyField(JSON.stringify(compacted))}`
    );
  }
  lines.push('\\.');
  lines.push('COMMIT;');
  lines.push('');
  return lines.join('\n');
}

export async function generatePgSqlDump(fallbackState = null) {
  // Always flush any in-flight DB writes first so the backup captures 100% of latest committed changes
  await writeQueue.catch(() => {});

  // Produce an atomic REPEATABLE READ transactional PostgreSQL SQL dump covering every table & detail
  if (isPostgresActive()) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const metaRes = await client.query('SELECT key, value FROM arka_meta ORDER BY key ASC');
      const recRes = await client.query(
        'SELECT table_name, record_id, payload FROM arka_records ORDER BY table_name ASC, record_id ASC'
      );
      await client.query('COMMIT');
      const sql = buildPortableSqlDumpFromRows(metaRes.rows, recRes.rows, pgDatabaseName || 'arka_pos');
      return {
        sql,
        method: 'postgresql-transactional-sql',
        recordCount: recRes.rows.length
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  if (fallbackState && fallbackState.data && typeof fallbackState.data === 'object') {
    const metaRows = [
      { key: 'db_version', value: Number(fallbackState.version || 1) },
      { key: 'last_updated', value: Number(fallbackState.lastUpdated || Date.now()) },
      { key: 'is_raw_clean', value: fallbackState.data.isRawClean === true }
    ];
    const recordRows = [];
    for (const [tableName, rows] of Object.entries(fallbackState.data)) {
      if (tableName === 'isRawClean' || !isValidTableName(tableName) || !Array.isArray(rows)) continue;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row || typeof row !== 'object') continue;
        recordRows.push({
          table_name: tableName,
          record_id: extractRecordId(tableName, row, i),
          payload: row
        });
      }
    }
    const sql = buildPortableSqlDumpFromRows(metaRows, recordRows, 'arka_pos');
    return {
      sql,
      method: 'portable-sql-snapshot',
      recordCount: recordRows.length
    };
  }

  throw new Error('PostgreSQL is not active and no state snapshot is available.');
}

/**
 * Safely parses SQL single-quoted string literals inside a VALUES (...) clause.
 * Walks strictly from the opening '(' of VALUES until its matching closing ')' at depth 0,
 * handling '' escaped single quotes and ::jsonb casts without ever executing raw SQL.
 */
function parseSqlValuesFromInsertLine(line) {
  const upper = line.toUpperCase();
  const valIdx = upper.indexOf('VALUES');
  if (valIdx === -1) return [];
  const openIdx = line.indexOf('(', valIdx + 6);
  if (openIdx === -1) return [];

  const results = [];
  let i = openIdx + 1;
  const n = line.length;

  while (i < n) {
    while (i < n && /[\s,]/.test(line[i])) i++;
    if (i >= n || line[i] === ')') break;

    if (line[i] === "'") {
      i++; // skip opening quote
      let out = '';
      while (i < n) {
        if (line[i] === "'") {
          if (i + 1 < n && line[i + 1] === "'") {
            out += "'";
            i += 2;
          } else {
            i++; // closing quote
            break;
          }
        } else {
          out += line[i];
          i++;
        }
      }
      results.push(out);
      // Skip optional PostgreSQL type cast like ::jsonb or ::text
      while (i < n && line[i] !== ',' && line[i] !== ')') i++;
      if (i < n && line[i] === ')') break;
    } else {
      // Non-string token (e.g., NOW(), NULL, numeric)
      let token = '';
      let depth = 0;
      while (i < n) {
        const ch = line[i];
        if (ch === '(') {
          depth++;
          token += ch;
          i++;
        } else if (ch === ')') {
          if (depth === 0) break;
          depth--;
          token += ch;
          i++;
        } else if (ch === ',' && depth === 0) {
          break;
        } else {
          token += ch;
          i++;
        }
      }
      results.push(token.trim());
      if (i < n && line[i] === ')') break;
    }
  }
  return results;
}

function unescapePgCopyField(field) {
  if (field === '\\N') return null;
  let out = '';
  for (let i = 0; i < field.length; i++) {
    if (field[i] === '\\' && i + 1 < field.length) {
      const next = field[i + 1];
      if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else if (next === 'f') out += '\f';
      else if (next === '\\') out += '\\';
      else out += next;
      i++;
    } else {
      out += field[i];
    }
  }
  return out;
}

/**
 * Strictly allowlisted parser for Arka POS PostgreSQL .sql backups.
 * Supports both Arka transactional INSERT dumps and pg_dump COPY dumps for arka_meta & arka_records.
 * Never executes raw uploaded SQL — prevents SQL injection & command execution completely.
 */
export function parseArkaSqlDump(sqlText) {
  const cleanSql = String(sqlText || '').replace(/^\uFEFF/, '');
  if (!cleanSql.trim()) {
    throw new Error('فایل بکاپ SQL خالی است.');
  }

  // Reject dangerous PostgreSQL execution primitives outside data literals
  const lines = cleanSql.split(/\r?\n/);
  const data = {};
  for (const tbl of ALLOWED_TABLES) {
    data[tbl] = [];
  }
  const meta = {};
  let parsedRecordCount = 0;
  let copyMode = null; // null | 'arka_meta' | 'arka_records'

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const trimmed = rawLine.trim();

    if (copyMode) {
      if (trimmed === '\\.') {
        copyMode = null;
        continue;
      }
      const cols = rawLine.split('\t');
      if (copyMode === 'arka_meta' && cols.length >= 2) {
        const key = unescapePgCopyField(cols[0]);
        const valRaw = unescapePgCopyField(cols[1]);
        if (key && valRaw !== null) {
          try {
            meta[key] = JSON.parse(valRaw);
          } catch (err) {
            throw new Error(`خطا در خواندن متادیتای ${key} در خط ${lineIdx + 1}: ${err.message}`);
          }
        }
      } else if (copyMode === 'arka_records' && cols.length >= 3) {
        const tableName = unescapePgCopyField(cols[0]);
        const payloadRaw = unescapePgCopyField(cols[2]);
        if (tableName && isValidTableName(tableName) && payloadRaw !== null) {
          try {
            const parsedObj = JSON.parse(payloadRaw);
            if (parsedObj && typeof parsedObj === 'object') {
              if (!data[tableName]) data[tableName] = [];
              data[tableName].push(parsedObj);
              parsedRecordCount++;
            } else {
              throw new Error('ساختار رکورد باید JSON object باشد.');
            }
          } catch (err) {
            throw new Error(`خطا در خواندن رکورد جدول ${tableName} در خط ${lineIdx + 1}: ${err.message}`);
          }
        }
      }
      continue;
    }

    if (!trimmed || trimmed.startsWith('--')) continue;

    // Detect forbidden execution directives at statement level
    if (
      /^\s*\\!/i.test(trimmed) ||
      /\bCOPY\b[\s\S]*\bFROM\s+PROGRAM\b/i.test(trimmed) ||
      /\b(CREATE\s+(OR\s+REPLACE\s+)?FUNCTION|ALTER\s+ROLE|DROP\s+DATABASE|DO\s+\$)/i.test(trimmed)
    ) {
      throw new Error('فایل SQL شامل دستورات غیرمجاز امنیتی است و رد شد.');
    }

    // 1. Handle pg_dump COPY blocks for arka_meta / arka_records
    if (/^COPY\s+(?:public\.)?"?arka_meta"?\s*\(/i.test(trimmed) && /\bFROM\s+stdin\s*;$/i.test(trimmed)) {
      copyMode = 'arka_meta';
      continue;
    }
    if (/^COPY\s+(?:public\.)?"?arka_records"?\s*\(/i.test(trimmed) && /\bFROM\s+stdin\s*;$/i.test(trimmed)) {
      copyMode = 'arka_records';
      continue;
    }

    // 2. Handle Arka transactional INSERT INTO arka_meta
    if (/^INSERT\s+INTO\s+(?:public\.)?"?arka_meta"?\s*\([^)]*\)\s*VALUES\s*\(/i.test(trimmed)) {
      const vals = parseSqlValuesFromInsertLine(trimmed);
      if (vals.length >= 2) {
        const key = vals[0];
        try {
          meta[key] = JSON.parse(vals[1]);
        } catch {
          meta[key] = vals[1];
        }
      }
      continue;
    }

    // 3. Handle Arka transactional INSERT INTO arka_records
    if (/^INSERT\s+INTO\s+(?:public\.)?"?arka_records"?\s*\([^)]*\)\s*VALUES\s*\(/i.test(trimmed)) {
      const vals = parseSqlValuesFromInsertLine(trimmed);
      if (vals.length >= 3) {
        const tableName = vals[0];
        const payloadStr = vals[2];
        if (isValidTableName(tableName)) {
          try {
            const payloadObj = JSON.parse(payloadStr);
            if (payloadObj && typeof payloadObj === 'object') {
              if (!data[tableName]) data[tableName] = [];
              data[tableName].push(payloadObj);
              parsedRecordCount++;
            } else {
              throw new Error('ساختار رکورد باید JSON object باشد.');
            }
          } catch (err) {
            throw new Error(`خطا در خواندن رکورد جدول ${tableName} در خط ${lineIdx + 1}: ${err.message}`);
          }
        }
      }
      continue;
    }
  }

  if (copyMode !== null) {
    throw new Error(`فایل بکاپ SQL ناقص است: بخش COPY (${copyMode}) پیش از پایان فایل بسته نشده است (نبود \\.).`);
  }

  const expectedManifestCount = meta.backup_manifest?.totalRecords;
  if (Number.isInteger(expectedManifestCount) && expectedManifestCount >= 0 && parsedRecordCount !== expectedManifestCount) {
    throw new Error(
      `فایل بکاپ SQL با اطلاعات مانیفست همخوانی ندارد (تعداد خوانده‌شده: ${parsedRecordCount}، تعداد ثبت‌شده: ${expectedManifestCount}). فایل ممکن است ناقص یا آسیب‌دیده باشد.`
    );
  }

  const restoredTableNames = Object.keys(data);
  if (parsedRecordCount === 0 && Object.keys(meta).length === 0) {
    throw new Error('هیچ رکورد معتبر آرکا (arka_records) در فایل بکاپ SQL یافت نشد. لطفاً از فایل بکاپ رسمی PostgreSQL آرکا استفاده کنید.');
  }

  if (meta.is_raw_clean === true) {
    data.isRawClean = true;
  }

  return {
    version: Number(meta.db_version || 1),
    lastUpdated: Number(meta.last_updated || Date.now()),
    meta,
    data,
    restoredTables: restoredTableNames.length,
    totalRecords: parsedRecordCount
  };
}

function mergeFiscalYearIntoLiveData(existingData = {}, importedData = {}, fyMeta = {}) {
  const startMs = fyMeta.startDate ? new Date(fyMeta.startDate).getTime() : 0;
  const endMs = fyMeta.endDate ? new Date(fyMeta.endDate).getTime() : Number.MAX_SAFE_INTEGER;
  const fyId = fyMeta.id !== undefined && fyMeta.id !== null ? Number(fyMeta.id) : null;
  const fyCode = fyMeta.code ? String(fyMeta.code) : '';

  const inRange = (rawDate) => {
    if (!rawDate) return false;
    const ms = new Date(rawDate).getTime();
    return Number.isFinite(ms) && ms >= startMs && ms <= endMs;
  };

  const merged = {};
  const MASTER_TABLES = [
    'categories', 'menuItems', 'settings', 'customers', 'users', 'employees',
    'restaurantTables', 'warehouses', 'rawMaterials', 'warehouseStocks', 'recipes',
    'bankAccounts', 'cashBoxes', 'chequeBooks', 'chartOfAccounts', 'rawMaterialCategories',
    'chatMessages', 'systemNotifications', 'waiterCalls'
  ];

  for (const tbl of MASTER_TABLES) {
    const baseRows = Array.isArray(existingData[tbl]) ? existingData[tbl] : [];
    const incomingRows = Array.isArray(importedData[tbl]) ? importedData[tbl] : [];

    if (tbl === 'warehouseStocks') {
      const byPair = new Map();
      const getPairKey = (row, idx) => {
        if (row && row.warehouseId !== undefined && row.materialId !== undefined) {
          return `${Number(row.warehouseId)}::${Number(row.materialId)}`;
        }
        return `id:${extractRecordId(tbl, row, idx)}`;
      };
      const pickNewer = (a, b) => {
        const ta = a?.lastUpdated ? new Date(a.lastUpdated).getTime() : 0;
        const tb = b?.lastUpdated ? new Date(b.lastUpdated).getTime() : 0;
        if (tb !== ta) return tb > ta ? b : a;
        return (Number(b?.id) || 0) >= (Number(a?.id) || 0) ? b : a;
      };
      // Always keep current live warehouse stock balances authoritative ahead of old fiscal year backups
      baseRows.forEach((row, idx) => {
        if (!row || typeof row !== 'object') return;
        const key = getPairKey(row, idx);
        const prev = byPair.get(key);
        byPair.set(key, prev ? pickNewer(prev, row) : row);
      });
      incomingRows.forEach((row, idx) => {
        if (!row || typeof row !== 'object') return;
        const key = getPairKey(row, idx);
        if (!byPair.has(key)) {
          byPair.set(key, row);
        }
      });
      merged[tbl] = Array.from(byPair.values());
      continue;
    }

    const byId = new Map();
    baseRows.forEach((row, idx) => {
      if (row && typeof row === 'object') byId.set(extractRecordId(tbl, row, idx), row);
    });
    incomingRows.forEach((row, idx) => {
      if (row && typeof row === 'object') byId.set(extractRecordId(tbl, row, idx), row);
    });
    merged[tbl] = Array.from(byId.values());
  }

  // Merge fiscalYears metadata: replace matching id/code while preserving all other years
  const baseFys = Array.isArray(existingData.fiscalYears) ? existingData.fiscalYears : [];
  const incomingFys = Array.isArray(importedData.fiscalYears) ? importedData.fiscalYears : [];
  const keptFys = baseFys.filter((fy) => {
    if (!fy || typeof fy !== 'object') return false;
    if (fyId !== null && Number(fy.id) === fyId) return false;
    if (fyCode && String(fy.code) === fyCode) return false;
    return true;
  });
  merged.fiscalYears = [...keptFys, ...incomingFys];

  // Replace only records inside target fiscal year date bounds for transactional tables
  const DATE_SCOPED_TABLES = {
    orders: 'createdAt',
    expenses: 'date',
    salaryPayments: 'paymentDate',
    financialTransactions: 'date',
    stockTransactions: 'date',
    warehouseTransfers: 'transferDate',
    customerWalletTransactions: 'date',
    activityLogs: 'createdAt',
    networkOrders: 'createdAt',
    dailyClosings: 'date'
  };

  for (const [tbl, dateField] of Object.entries(DATE_SCOPED_TABLES)) {
    const baseRows = Array.isArray(existingData[tbl]) ? existingData[tbl] : [];
    const incomingRows = Array.isArray(importedData[tbl]) ? importedData[tbl] : [];
    const preserved = baseRows.filter((row) => !inRange(row?.[dateField] || row?.createdAt));
    merged[tbl] = [...preserved, ...incomingRows];
  }

  // Journal entries: scope by fiscalYearId first, else date window
  const baseJournals = Array.isArray(existingData.journalEntries) ? existingData.journalEntries : [];
  const incomingJournals = Array.isArray(importedData.journalEntries) ? importedData.journalEntries : [];
  const keptJournals = baseJournals.filter((je) => {
    if (fyId !== null && je?.fiscalYearId !== undefined && je?.fiscalYearId !== null) {
      return Number(je.fiscalYearId) !== fyId;
    }
    return !inRange(je?.date);
  });
  merged.journalEntries = [...keptJournals, ...incomingJournals];

  // Cheques: merge cleanly so carried-forward cheques from other years aren't dropped
  const baseCheques = Array.isArray(existingData.cheques) ? existingData.cheques : [];
  const incomingCheques = Array.isArray(importedData.cheques) ? importedData.cheques : [];
  const incomingChequeIds = new Set(incomingCheques.map((c) => c?.id).filter((id) => id !== undefined && id !== null));
  const keptCheques = baseCheques.filter((ch) => {
    if (!ch || typeof ch !== 'object') return false;
    if (ch.id !== undefined && ch.id !== null && incomingChequeIds.has(ch.id)) return false;
    const ownedByTargetFy =
      (fyId !== null && Number(ch.fiscalYearId) === fyId) ||
      (!ch.fiscalYearId && inRange(ch.issueDate || ch.dueDate));
    return !ownedByTargetFy;
  });
  merged.cheques = [...keptCheques, ...incomingCheques];

  return merged;
}

export async function restoreSqlDumpToPg(sqlText, { currentVersion = 1, ensureDefaultSeedData = null, fallbackData = null } = {}) {
  const parsed = parseArkaSqlDump(sqlText);
  const nextVersion = Math.max(Number(currentVersion || 1), Number(parsed.version || 1)) + 100;

  const isFiscalYearScope = parsed.meta?.backup_scope === 'fiscal_year' && parsed.meta?.fiscal_year_meta;
  let finalData = parsed.data;
  let scope = 'full';
  let fiscalYearCode = null;

  if (isFiscalYearScope) {
    scope = 'fiscal_year';
    fiscalYearCode = parsed.meta.fiscal_year_meta?.code ? String(parsed.meta.fiscal_year_meta.code) : null;
    let liveData = fallbackData;
    if (isPostgresActive()) {
      const currentLiveState = await loadStateFromPg().catch(() => null);
      if (currentLiveState?.data) {
        liveData = currentLiveState.data;
      }
    }
    finalData = mergeFiscalYearIntoLiveData(liveData || {}, parsed.data, parsed.meta.fiscal_year_meta);
  }

  const restoredState = {
    version: nextVersion,
    lastUpdated: Date.now(),
    data: finalData
  };

  if (typeof ensureDefaultSeedData === 'function') {
    ensureDefaultSeedData(restoredState);
  }

  if (isPostgresActive()) {
    // Take mandatory safety snapshot of current live PostgreSQL state BEFORE replacing it
    const currentLiveState = await loadStateFromPg().catch(() => null);
    if (currentLiveState) {
      await recordPgBackupSnapshot(isFiscalYearScope ? 'pre_fy_restore_safety' : 'pre_sql_restore_safety', currentLiveState).catch(() => {});
    }
    await saveFullStateToPg(restoredState, { recordSnapshotType: isFiscalYearScope ? 'fy_sql_restore_commit' : 'sql_restore_commit' });
  }

  const stats = computeStats(restoredState.data);
  return {
    state: restoredState,
    stats,
    scope,
    fiscalYearCode,
    restoredTables: Object.keys(stats.tableCounts || {}).length,
    totalRecords: isFiscalYearScope ? parsed.totalRecords : stats.totalRecords,
    storageEngine: isPostgresActive() ? 'postgresql' : 'memory-fallback'
  };
}

export async function getPgStatus(fallbackState = null) {
  if (!isPostgresActive()) {
    const fallbackData = fallbackState?.data || {};
    const stats = computeStats(fallbackData);
    return {
      engine: 'json-fallback',
      connected: false,
      database: null,
      pgVersion: null,
      version: Number(fallbackState?.version || 1),
      totalRecords: stats.totalRecords,
      tables: stats.tableCounts,
      lastBackupAt: null,
      backupCount: 0,
      error: lastPgError
    };
  }

  try {
    const countRes = await pool.query(
      'SELECT table_name, COUNT(*)::int AS cnt FROM arka_records GROUP BY table_name ORDER BY table_name ASC'
    );
    const tables = {};
    let totalRecords = 0;
    for (const r of countRes.rows) {
      tables[r.table_name] = r.cnt;
      totalRecords += r.cnt;
    }

    const metaRes = await pool.query("SELECT key, value FROM arka_meta WHERE key IN ('db_version', 'migrated_from_json')");
    let dbVersion = 1;
    let migrationInfo = null;
    for (const r of metaRes.rows) {
      if (r.key === 'db_version') dbVersion = Number(r.value || 1);
      if (r.key === 'migrated_from_json') migrationInfo = r.value;
    }

    const bkRes = await pool.query(
      'SELECT COUNT(*)::int AS cnt, MAX(created_at) AS last_at FROM arka_backups'
    );

    const sizeRes = await pool.query(
      `SELECT pg_database_size(current_database())::bigint AS db_bytes,
              pg_total_relation_size('arka_records')::bigint AS records_bytes,
              pg_total_relation_size('arka_backups')::bigint AS backups_bytes`
    ).catch(() => ({ rows: [{}] }));

    const sizeRow = sizeRes.rows[0] || {};

    return {
      engine: 'postgresql',
      connected: true,
      database: pgDatabaseName,
      pgVersion: pgServerVersion,
      version: dbVersion,
      totalRecords,
      tables,
      lastBackupAt: bkRes.rows[0]?.last_at || null,
      backupCount: bkRes.rows[0]?.cnt || 0,
      dbSizeBytes: Number(sizeRow.db_bytes || 0),
      recordsSizeBytes: Number(sizeRow.records_bytes || 0),
      backupsSizeBytes: Number(sizeRow.backups_bytes || 0),
      migrationInfo
    };
  } catch (err) {
    return {
      engine: 'postgresql',
      connected: false,
      database: pgDatabaseName,
      error: err.message
    };
  }
}

export async function compactPgStorage() {
  if (!isPostgresActive()) {
    return { active: false, beforeBytes: 0, afterBytes: 0, compactedRecords: 0, purgedSnapshots: 0 };
  }

  const beforeSizeRes = await pool.query(
    `SELECT pg_total_relation_size('arka_records')::bigint + pg_total_relation_size('arka_backups')::bigint AS total_bytes`
  ).catch(() => ({ rows: [{ total_bytes: 0 }] }));
  const beforeBytes = Number(beforeSizeRes.rows[0]?.total_bytes || 0);

  let compactedRecords = 0;
  let purgedSnapshots = 0;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Keep at most 3 snapshots and gzip any legacy uncompressed snapshots
    const delRes = await client.query(
      `DELETE FROM arka_backups WHERE id NOT IN (SELECT id FROM arka_backups ORDER BY id DESC LIMIT 3)`
    );
    purgedSnapshots = delRes.rowCount || 0;

    const legacyBackups = await client.query(
      `SELECT id, payload FROM arka_backups WHERE payload IS NOT NULL AND payload_gz IS NULL`
    );
    for (const bk of legacyBackups.rows) {
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(bk.payload), 'utf-8'), { level: 9 });
      await client.query(`UPDATE arka_backups SET payload = NULL, payload_gz = $2 WHERE id = $1`, [bk.id, gz]);
    }

    // 2. Compact arka_records payloads (strip redundant null/empty strings without losing any field data)
    const recRes = await client.query(`SELECT table_name, record_id, payload FROM arka_records`);
    for (const r of recRes.rows) {
      const origStr = JSON.stringify(r.payload);
      const compacted = compactRecordPayload(r.payload);
      const nextStr = JSON.stringify(compacted);
      if (nextStr.length < origStr.length) {
        await client.query(
          `UPDATE arka_records SET payload = $3::jsonb, updated_at = NOW() WHERE table_name = $1 AND record_id = $2`,
          [r.table_name, r.record_id, nextStr]
        );
        compactedRecords++;
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Reclaim dead tuple & TOAST disk pages outside transaction
  await pool.query('VACUUM ANALYZE arka_records').catch(() => {});
  await pool.query('VACUUM ANALYZE arka_backups').catch(() => {});
  await pool.query('VACUUM ANALYZE arka_meta').catch(() => {});

  const afterSizeRes = await pool.query(
    `SELECT pg_total_relation_size('arka_records')::bigint + pg_total_relation_size('arka_backups')::bigint AS total_bytes`
  ).catch(() => ({ rows: [{ total_bytes: 0 }] }));
  const afterBytes = Number(afterSizeRes.rows[0]?.total_bytes || 0);

  return { active: true, beforeBytes, afterBytes, compactedRecords, purgedSnapshots };
}

function retireLegacyJsonFile(dbFilePath) {
  if (!dbFilePath) return;
  if (fs.existsSync(dbFilePath)) {
    const archivePath = `${dbFilePath}.migrated_to_pg.bak`;
    try {
      fs.renameSync(dbFilePath, archivePath);
      console.log(`[PostgreSQL] Active legacy JSON retired and archived to ${archivePath}`);
    } catch (e) {
      try {
        fs.copyFileSync(dbFilePath, archivePath);
        fs.unlinkSync(dbFilePath);
        console.log(`[PostgreSQL] Active legacy JSON retired (copy+unlink) to ${archivePath}`);
      } catch (e2) {
        console.warn('[PostgreSQL] Could not retire legacy JSON file:', e2.message);
      }
    }
  }
  const bakPath = `${dbFilePath}.bak`;
  if (fs.existsSync(bakPath)) {
    const bakArchive = `${bakPath}.migrated_to_pg.bak`;
    try {
      fs.renameSync(bakPath, bakArchive);
    } catch {}
  }
}

export async function initPostgresStore({ dbFilePath, ensureDefaultSeedData }) {
  const cfg = getPgPoolConfig();
  if (!cfg) {
    pgActive = false;
    lastPgError = 'DATABASE_URL / PGHOST not configured';
    return { active: false, migrated: false, state: null };
  }

  try {
    const testPool = new Pool(cfg);
    testPool.on('error', (err) => {
      console.error('[PostgreSQL] Unexpected idle client error:', err.message);
    });

    const client = await testPool.connect();
    try {
      const verRes = await client.query('SELECT current_database() AS db, version() AS ver');
      pgDatabaseName = verRes.rows[0]?.db || process.env.PGDATABASE || 'arka_pos';
      pgServerVersion = String(verRes.rows[0]?.ver || '').split(',')[0];
      await ensureSchema(client);

      pool = testPool;
      pgActive = true;
      lastPgError = null;

      // Check existing PG contents
      const existingState = await loadStateFromPg();
      const existingBusinessCount = countBusinessRecords(existingState?.data || {});
      const migratedMetaRes = await client.query("SELECT value FROM arka_meta WHERE key = 'migrated_from_json'");
      const alreadyMigrated = migratedMetaRes.rows.length > 0;

      let migrated = false;
      let finalState = existingState || { version: 1, lastUpdated: Date.now(), data: {} };

      // Zero-data-loss auto-migration from legacy JSON file if PG has no business records yet
      if (existingBusinessCount === 0 && !alreadyMigrated) {
        const candidates = [
          dbFilePath,
          dbFilePath ? `${dbFilePath}.bak` : null,
          '/tmp/arka_db_latest_backup.json'
        ].filter(Boolean);

        let chosenCandidatePath = null;
        let parsedJson = null;
        for (const cand of candidates) {
          const read = readJsonCandidate(cand);
          if (read && countBusinessRecords(read.data) > 0) {
            chosenCandidatePath = cand;
            parsedJson = read;
            break;
          }
        }

        if (parsedJson) {
          console.log(`[PostgreSQL] Auto-migrating existing JSON database (${chosenCandidatePath}) into PostgreSQL...`);
          finalState = {
            version: Math.max(Number(parsedJson.version || 1), 1),
            lastUpdated: Date.now(),
            data: parsedJson.data
          };
          if (typeof ensureDefaultSeedData === 'function') {
            ensureDefaultSeedData(finalState);
          }

          await client.query('BEGIN');
          await writeFullStateTx(client, finalState, { recordSnapshotType: 'auto_migration_from_json' });
          const stats = computeStats(finalState.data);
          await client.query(
            `INSERT INTO arka_meta (key, value, updated_at)
             VALUES ('migrated_from_json', $1::jsonb, NOW())
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
            [
              JSON.stringify({
                migratedAt: new Date().toISOString(),
                sourceFile: path.basename(chosenCandidatePath),
                totalRecords: stats.totalRecords,
                tableCounts: stats.tableCounts
              })
            ]
          );
          await client.query('COMMIT');
          migrated = true;

          // Retire active legacy JSON file so PostgreSQL is the sole authoritative database
          retireLegacyJsonFile(dbFilePath);
          console.log(`[PostgreSQL] Migration complete! Total records migrated: ${stats.totalRecords}`);
        }
      } else if (alreadyMigrated || existingBusinessCount > 0) {
        // Retire any lingering active arka_db.json from older versions once PostgreSQL holds the live data
        retireLegacyJsonFile(dbFilePath);
      }

      if (typeof ensureDefaultSeedData === 'function') {
        const beforeStr = JSON.stringify({
          coa: (finalState.data?.chartOfAccounts || []).length,
          rmc: (finalState.data?.rawMaterialCategories || []).length,
          st: (finalState.data?.settings || []).length
        });
        ensureDefaultSeedData(finalState);
        const afterStr = JSON.stringify({
          coa: (finalState.data?.chartOfAccounts || []).length,
          rmc: (finalState.data?.rawMaterialCategories || []).length,
          st: (finalState.data?.settings || []).length
        });
        if (beforeStr !== afterStr || (existingBusinessCount === 0 && !migrated)) {
          await client.query('BEGIN');
          await writeFullStateTx(client, finalState);
          await client.query('COMMIT');
        }
      }

      console.log(`[PostgreSQL] Connected and authoritative on database "${pgDatabaseName}" (${pgServerVersion})`);
      return { active: true, migrated, state: finalState };
    } finally {
      client.release();
    }
  } catch (err) {
    pgActive = false;
    lastPgError = err.message;
    console.warn(`[PostgreSQL] Connection unavailable (${err.message}). Falling back to local JSON storage.`);
    return { active: false, migrated: false, state: null };
  }
}

export async function closePostgresPool() {
  if (pool) {
    try {
      await pool.end();
    } catch {}
    pool = null;
    pgActive = false;
  }
}

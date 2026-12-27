import { db, setImportingServerData, cleanupOrphanedMenuItemsAndRecipes } from './db';
import {
  pushFullRestoreToServer,
  pullServerDbIfNewer,
  updateKnownServerVersion,
  serverFetch,
  safeTimeoutSignal
} from './serverSync';
import {
  compactRecordForStorage,
  compressTextToGzipBytes,
  decompressGzipBytesToText,
  isGzipBytes,
  supportsNativeGzip,
  uint8ArrayToBase64
} from './dbCompression';

export type CurrencyUnit = 'toman' | 'rial';

export const getCurrencyUnit = (): CurrencyUnit => {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('arka_currency_unit');
    if (saved === 'rial' || saved === 'toman') return saved;
  }
  return 'toman';
};

export const setCurrencyUnitCache = (unit: CurrencyUnit): void => {
  if (typeof window !== 'undefined') {
    localStorage.setItem('arka_currency_unit', unit);
  }
};

export const getPosCurrencyUnit = (): CurrencyUnit => {
  if (typeof window !== 'undefined') {
    const savedPos = localStorage.getItem('arka_pos_currency_unit');
    if (savedPos === 'rial' || savedPos === 'toman') return savedPos;
  }
  return getCurrencyUnit();
};

export const setPosCurrencyUnitCache = (unit: CurrencyUnit): void => {
  if (typeof window !== 'undefined') {
    localStorage.setItem('arka_pos_currency_unit', unit);
  }
};

export const isHybridCurrencyMode = (): boolean => {
  return getPosCurrencyUnit() !== getCurrencyUnit();
};

export const getCurrencyLabel = (unitOverride?: CurrencyUnit): string => {
  const unit = unitOverride || getCurrencyUnit();
  return unit === 'rial' ? 'ریال' : 'تومان';
};

export const getPosCurrencyLabel = (unitOverride?: CurrencyUnit): string => {
  const unit = unitOverride || getPosCurrencyUnit();
  return unit === 'rial' ? 'ریال' : 'تومان';
};

export const getPosToAccountingMultiplier = (
  posUnitOverride?: CurrencyUnit,
  accountingUnitOverride?: CurrencyUnit
): number => {
  const posUnit = posUnitOverride || getPosCurrencyUnit();
  const accUnit = accountingUnitOverride || getCurrencyUnit();
  if (posUnit === 'toman' && accUnit === 'rial') return 10;
  if (posUnit === 'rial' && accUnit === 'toman') return 0.1;
  return 1;
};

/**
 * Converts a POS monetary amount (e.g. Toman) into the Accounting/System currency (e.g. Rial).
 * When POS and Accounting share the same unit, returns the exact integer unchanged.
 */
export const posToAccountingAmount = (
  amount: unknown,
  posUnitOverride?: CurrencyUnit,
  accountingUnitOverride?: CurrencyUnit
): number => {
  const num = toSafeMoney(amount);
  if (!num) return 0;
  const mult = getPosToAccountingMultiplier(posUnitOverride, accountingUnitOverride);
  if (mult === 1) return num;
  return Math.round(num * mult);
};

/**
 * Converts an Accounting/System monetary amount (e.g. Rial) into the POS currency (e.g. Toman).
 */
export const accountingToPosAmount = (
  amount: unknown,
  posUnitOverride?: CurrencyUnit,
  accountingUnitOverride?: CurrencyUnit
): number => {
  const num = toSafeMoney(amount);
  if (!num) return 0;
  const mult = getPosToAccountingMultiplier(posUnitOverride, accountingUnitOverride);
  if (mult === 1) return num;
  return Math.round(num / mult);
};

export const formatPosCurrency = (amount: number, unitOverride?: CurrencyUnit): string => {
  return formatCurrency(amount, unitOverride || getPosCurrencyUnit());
};

export const posNumberToPersianWords = (num: number, unitOverride?: CurrencyUnit): string => {
  return numberToPersianWords(num, unitOverride || getPosCurrencyUnit());
};

/**
 * Strips accidental duplicate currency units like 'تومان تومان', 'ریال ریال', 'تومان ریال'
 */
export const cleanDuplicateCurrencyLabels = (text: string): string => {
  if (!text) return text;
  return text
    .replace(/(تومان)(\s*تومان)+/g, '$1')
    .replace(/(ریال)(\s*ریال)+/g, '$1')
    .replace(/(تومان)(\s*ریال)+/g, '$1')
    .replace(/(ریال)(\s*تومان)+/g, '$1')
    .trim();
};

/**
 * Converts Persian/Arabic digits and formatted strings into a clean finite JS number.
 * Prevents string concatenation ("6 zeros added") and NaN/Infinity bugs.
 */
export const parseSafeNumber = (val: unknown): number => {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : 0;
  }
  if (typeof val === 'string') {
    const normalized = val
      .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 1776))
      .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 1632))
      .replace(/[,٬_\s]/g, '')
      .replace(/تومان|ریال/g, '')
      .trim();
    if (!normalized) return 0;
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
};

/**
 * Ensures monetary values (Toman / Rial) are ALWAYS exact integers with zero decimals
 * and never strings (preventing string concatenation like 100000 + "200000" -> "100000200000").
 */
export const toSafeMoney = (val: unknown): number => {
  const rounded = Math.round(parseSafeNumber(val));
  return Object.is(rounded, -0) ? 0 : rounded;
};

/**
 * Ensures inventory quantities (kg, liter, gram, unit) are rounded to at most 4 decimal places,
 * eliminating IEEE-754 floating-point drift like 0.1 + 0.2 = 0.30000000000000004.
 */
export const toSafeQty = (val: unknown): number => {
  const num = parseSafeNumber(val);
  const rounded = Math.round((num + Number.EPSILON) * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/**
 * Ensures percentage values are clean numbers with at most 2 decimal places.
 */
export const toSafePercent = (val: unknown): number => {
  const num = parseSafeNumber(val);
  const rounded = Math.round((num + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const MONEY_FIELDS_BY_TABLE: Record<string, string[]> = {
  menuItems: ['price'],
  orders: [
    'subtotal',
    'taxAmount',
    'total',
    'cogsAmount',
    'walletAmount',
    'cardAmount',
    'cashAmount',
    'deliveryFee',
    'serviceFee',
    'snappfoodDeliveryFee'
  ],
  customers: ['walletBalance', 'creditLimit', 'balance', 'totalSpent', 'loyaltyPoints'],
  customerWalletTransactions: ['amount', 'walletBalanceAfter', 'balanceAfter'],
  networkOrders: ['subtotal', 'topupAmount'],
  expenses: ['amount', 'unitPrice'],
  rawMaterials: ['unitPrice', 'weightedAveragePrice'],
  warehouseTransfers: ['totalValue'],
  stockTransactions: ['unitCost', 'totalCost'],
  recipes: ['overheadCost', 'totalCost'],
  employees: ['baseSalary'],
  salaryPayments: ['baseAmount', 'bonusAmount', 'deductionsAmount', 'totalPaid'],
  bankAccounts: ['initialBalance', 'balance'],
  cashBoxes: ['initialBalance', 'balance'],
  cheques: ['amount'],
  financialTransactions: ['amount', 'balanceAfter'],
  journalEntries: ['totalDebit', 'totalCredit'],
  fiscalYears: ['netProfitOrLoss'],
  dailyClosings: [
    'grossSalesTotal',
    'totalCardSales',
    'totalCashSales',
    'totalOtherInflowsBank',
    'totalBankOutflows',
    'totalCashOtherInflows',
    'totalCashOutflows',
    'combinedCardAndCashSales',
    'combinedTreasuryDayNet',
    'totalBankEndBalances',
    'totalCashEndBalances',
    'combinedBankAndCashBalances',
    'walletSalesTotal',
    'creditSalesTotal',
    'chequeSalesTotal',
    'snappfoodSalesTotal',
    'openingCash',
    'expectedBookCash',
    'physicalCashCount',
    'cashDiscrepancy'
  ]
};

const QTY_FIELDS_BY_TABLE: Record<string, string[]> = {
  menuItems: ['directSaleQuantity'],
  expenses: ['quantity'],
  rawMaterials: ['minStockAlert'],
  warehouseStocks: ['quantity'],
  warehouseTransfers: ['totalQuantity'],
  stockTransactions: ['quantityChange', 'quantityBefore', 'quantityAfter'],
  recipes: ['yieldQuantity']
};

/**
 * Sanitizes all monetary and quantity fields on a database record in-place and returns it,
 * guaranteeing that no string numbers or floating-point artifacts ever enter or leave the database.
 */
export function sanitizeDbRecord<T = any>(tableName: string, record: T): T {
  if (!record || typeof record !== 'object') return record;
  const obj = record as Record<string, any>;

  const moneyFields = MONEY_FIELDS_BY_TABLE[tableName];
  if (moneyFields) {
    for (const field of moneyFields) {
      if (obj[field] !== undefined && obj[field] !== null) {
        obj[field] = toSafeMoney(obj[field]);
      }
    }
  }

  const qtyFields = QTY_FIELDS_BY_TABLE[tableName];
  if (qtyFields) {
    for (const field of qtyFields) {
      if (obj[field] !== undefined && obj[field] !== null) {
        obj[field] = toSafeQty(obj[field]);
      }
    }
  }

  if (tableName === 'orders') {
    if (obj.discountValue !== undefined && obj.discountValue !== null) {
      obj.discountValue = obj.discountType === 'percent' ? toSafePercent(obj.discountValue) : toSafeMoney(obj.discountValue);
    }
    if (obj.taxPercentage !== undefined && obj.taxPercentage !== null) {
      obj.taxPercentage = toSafePercent(obj.taxPercentage);
    }
    if (Array.isArray(obj.items)) {
      obj.items = obj.items.map((it: any) => ({
        ...it,
        price: toSafeMoney(it?.price),
        quantity: toSafeQty(it?.quantity)
      }));
    }
  } else if (tableName === 'networkOrders') {
    if (Array.isArray(obj.items)) {
      obj.items = obj.items.map((it: any) => ({
        ...it,
        price: toSafeMoney(it?.price),
        quantity: toSafeQty(it?.quantity)
      }));
    }
  } else if (tableName === 'warehouseTransfers') {
    if (Array.isArray(obj.items)) {
      obj.items = obj.items.map((it: any) => ({
        ...it,
        quantity: toSafeQty(it?.quantity),
        unitPrice: toSafeMoney(it?.unitPrice),
        totalAmount: toSafeMoney(it?.totalAmount)
      }));
    }
  } else if (tableName === 'recipes') {
    if (Array.isArray(obj.ingredients)) {
      obj.ingredients = obj.ingredients.map((ing: any) => ({
        ...ing,
        quantity: toSafeQty(ing?.quantity),
        unitCost: toSafeMoney(ing?.unitCost),
        itemTotalCost: toSafeMoney(ing?.itemTotalCost)
      }));
    }
  } else if (tableName === 'journalEntries') {
    if (Array.isArray(obj.lines)) {
      obj.lines = obj.lines.map((ln: any) => ({
        ...ln,
        debit: toSafeMoney(ln?.debit),
        credit: toSafeMoney(ln?.credit)
      }));
    }
  } else if (tableName === 'customers') {
    if (obj.cashbackPercent !== undefined && obj.cashbackPercent !== null) {
      obj.cashbackPercent = toSafePercent(obj.cashbackPercent);
    }
  }

  return record;
}

export function compactObjectInPlace(obj: any): void {
  if (!obj || typeof obj !== 'object' || obj instanceof Date) return;
  const compacted = compactRecordForStorage(obj);
  if (!compacted || typeof compacted !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (!(key in compacted)) {
      delete obj[key];
    } else {
      obj[key] = (compacted as Record<string, any>)[key];
    }
  }
}

export const formatCurrency = (amount: unknown, unitOverride?: CurrencyUnit): string => {
  const label = getCurrencyLabel(unitOverride);
  const cleanInt = toSafeMoney(amount);
  const formattedNum = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 0 }).format(cleanInt);
  return `${formattedNum} ${label}`;
};

/**
 * Formats inventory quantity with sub-unit (e.g. 0.15 kg -> 150 گرم (0.15 کیلوگرم))
 * to ensure sub-kilogram quantities like grams are crystal clear.
 */
export const formatQuantityWithSubUnit = (qty: unknown, unit: string = ''): string => {
  const numQty = toSafeQty(qty);
  const cleanUnit = (unit || '').trim();
  const lowerUnit = cleanUnit.toLowerCase();

  // If unit is kg / کیلوگرم
  if (lowerUnit.includes('کیلو') || lowerUnit === 'kg') {
    const grams = Math.round(numQty * 1000);
    const formattedKg = numQty.toLocaleString('fa-IR', { maximumFractionDigits: 3 });
    const formattedGrams = grams.toLocaleString('fa-IR', { maximumFractionDigits: 0 });

    if (Math.abs(numQty) < 1 && numQty !== 0) {
      return `${formattedGrams} گرم (${formattedKg} کیلوگرم)`;
    }
    return `${formattedKg} کیلوگرم (${formattedGrams} گرم)`;
  }

  // If unit is liter / لیتر
  if (lowerUnit.includes('لیتر') || lowerUnit === 'l') {
    const ml = Math.round(numQty * 1000);
    const formattedL = numQty.toLocaleString('fa-IR', { maximumFractionDigits: 3 });
    const formattedMl = ml.toLocaleString('fa-IR', { maximumFractionDigits: 0 });

    if (Math.abs(numQty) < 1 && numQty !== 0) {
      return `${formattedMl} سی‌سی (${formattedL} لیتر)`;
    }
    return `${formattedL} لیتر (${formattedMl} سی‌سی)`;
  }

  // Standard units (عدد، بسته، گرم، کارتن...)
  const formattedNum = numQty.toLocaleString('fa-IR', { maximumFractionDigits: 3 });
  return `${formattedNum} ${cleanUnit}`;
};

const ALL_DB_TABLES = [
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
  'waiterCalls',
  'activityLogs',
  'fiscalYears',
  'dailyClosings'
] as const;

function reviveBackupDates(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(obj)) {
      const d = new Date(obj);
      if (!isNaN(d.getTime())) return d;
    }
    return obj;
  }
  if (typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(reviveBackupDates);
  const res: Record<string, any> = {};
  for (const k of Object.keys(obj)) {
    res[k] = reviveBackupDates(obj[k]);
  }
  return res;
}

function sqlEscapeLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  return `'${String(val).replace(/'/g, "''")}'`;
}

function extractClientRecordId(tableName: string, row: any, idx: number): string {
  if (!row || typeof row !== 'object') return `row_${idx}`;
  if (tableName === 'settings') return '1';
  if (tableName === 'chartOfAccounts' && row.code !== undefined && row.code !== null && String(row.code).trim() !== '') {
    return String(row.code);
  }
  if (row.id !== undefined && row.id !== null && String(row.id).trim() !== '') {
    return String(row.id);
  }
  if (row.tempId !== undefined && row.tempId !== null && String(row.tempId).trim() !== '') {
    return String(row.tempId);
  }
  return `row_${idx}`;
}

function escapeClientCopyField(val: unknown): string {
  if (val === null || val === undefined) return '\\N';
  return String(val)
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

/**
 * Exports a complete, cross-version PostgreSQL transactional backup (.sql) in compact COPY format.
 * Always prefers live PostgreSQL dump from the central server; generates identical portable SQL from local DB if offline.
 */
export const exportPostgreSqlDump = async (): Promise<string> => {
  if (typeof window !== 'undefined') {
    try {
      const res = await serverFetch('/api/db/backup/sql', {
        signal: safeTimeoutSignal(25000)
      });
      if (res.ok) {
        const sqlText = await res.text();
        if (sqlText && (sqlText.includes('arka_records') || sqlText.includes('BEGIN;'))) {
          return sqlText;
        }
      }
    } catch (e) {
      console.warn('[PostgreSQL Backup] Server SQL dump unavailable, generating portable PostgreSQL SQL from local DB:', e);
    }
  }

  const lines: string[] = [
    '-- Arka POS PostgreSQL Full Transactional Backup (100% Complete - Compact COPY Format)',
    '-- Format Version: 4 (Cross-Version Compatible: PostgreSQL 12-18 Linux/Windows)',
    `-- Exported At: ${new Date().toISOString()}`,
    '-- Database: arka_pos',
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

  const recordLines: string[] = [];
  const tableCounts: Record<string, number> = {};
  for (const tableName of ALL_DB_TABLES) {
    tableCounts[tableName] = 0;
    try {
      const table = (db as any)[tableName];
      if (!table) continue;
      const rows = await table.toArray();
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row || typeof row !== 'object') continue;
        const compacted = compactRecordForStorage(row, tableName);
        const recId = extractClientRecordId(tableName, compacted, i);
        recordLines.push(
          `${escapeClientCopyField(tableName)}\t${escapeClientCopyField(recId)}\t${escapeClientCopyField(JSON.stringify(compacted))}`
        );
        tableCounts[tableName]++;
      }
    } catch (e) {
      console.warn(`[PostgreSQL Backup] Failed reading local table ${tableName}:`, e);
    }
  }

  const exportedAt = new Date().toISOString();
  const manifest = {
    formatVersion: 4,
    exportedAt,
    totalTables: ALL_DB_TABLES.length,
    totalRecords: recordLines.length,
    tableCounts
  };

  lines.push(
    'COPY arka_meta (key, value) FROM stdin;',
    `db_version\t1`,
    `last_updated\t${Date.now()}`,
    `is_raw_clean\tfalse`,
    `backup_manifest\t${escapeClientCopyField(JSON.stringify(manifest))}`,
    '\\.',
    '',
    'COPY arka_records (table_name, record_id, payload) FROM stdin;',
    ...recordLines,
    '\\.',
    'COMMIT;',
    ''
  );
  return lines.join('\n');
};

export interface CompressedBackupExport {
  blob: Blob;
  fileName: string;
  base64: string;
  isGzip: boolean;
  rawBytes: number;
  compressedBytes: number;
  sqlText: string;
}

export const exportCompressedSqlBackup = async (): Promise<CompressedBackupExport> => {
  const sqlText = await exportPostgreSqlDump();
  const rawBytesArr = new TextEncoder().encode(sqlText);
  const stamp = new Date().toISOString().split('T')[0];

  if (supportsNativeGzip()) {
    const gzBytes = await compressTextToGzipBytes(sqlText);
    const cleanBytes = new Uint8Array(gzBytes);
    const blob = new Blob([cleanBytes], { type: 'application/gzip' });
    return {
      blob,
      fileName: `ArkaPos_PostgreSQL_Backup_${stamp}.sql.gz`,
      base64: uint8ArrayToBase64(cleanBytes),
      isGzip: true,
      rawBytes: rawBytesArr.length,
      compressedBytes: cleanBytes.length,
      sqlText
    };
  }

  const blob = new Blob([sqlText], { type: 'application/sql;charset=utf-8' });
  return {
    blob,
    fileName: `ArkaPos_PostgreSQL_Backup_${stamp}.sql`,
    base64: '',
    isGzip: false,
    rawBytes: rawBytesArr.length,
    compressedBytes: rawBytesArr.length,
    sqlText
  };
};

export interface SqlBackupScopeInfo {
  scope: 'full' | 'fiscal_year';
  fiscalYearId?: number;
  fiscalYearCode?: string;
  fiscalYearTitle?: string;
  startDate?: string;
  endDate?: string;
  totalRecords: number;
}

const FISCAL_YEAR_MASTER_TABLES = [
  'settings',
  'users',
  'chartOfAccounts',
  'categories',
  'menuItems',
  'rawMaterialCategories',
  'rawMaterials',
  'warehouses',
  'warehouseStocks',
  'recipes',
  'customers',
  'employees',
  'bankAccounts',
  'cashBoxes',
  'chequeBooks',
  'restaurantTables'
] as const;

const FISCAL_YEAR_DATE_TABLE_FIELDS: Record<string, string> = {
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

export const exportFiscalYearPostgreSqlDump = async (fiscalYearId: number): Promise<{ sqlText: string; fiscalYear: any; recordCount: number }> => {
  const [fy, allFiscalYears] = await Promise.all([
    db.fiscalYears.get(fiscalYearId),
    db.fiscalYears.toArray()
  ]);
  if (!fy) {
    throw new Error('سال مالی انتخاب‌شده در پایگاه داده یافت نشد.');
  }
  const startMs = new Date(fy.startDate).getTime();
  const endMs = new Date(fy.endDate).getTime();
  const hasEarlier = allFiscalYears.some(
    (other) => Number(other.id) !== Number(fy.id) && new Date(other.startDate).getTime() < startMs
  );
  const inFyWindow = (rawDate: any) => {
    if (!rawDate) return false;
    const ms = new Date(rawDate).getTime();
    if (!Number.isFinite(ms)) return false;
    return hasEarlier ? ms >= startMs && ms <= endMs : ms <= endMs;
  };

  const fyMetaPayload = {
    id: fy.id,
    code: fy.code,
    title: fy.title,
    startDate: new Date(fy.startDate).toISOString(),
    endDate: new Date(fy.endDate).toISOString(),
    status: fy.status
  };

  const lines: string[] = [
    `-- Arka POS PostgreSQL Fiscal Year Backup (${fy.title} - ${fy.code})`,
    '-- Format Version: 4 (Cross-Version Compatible: PostgreSQL 12-18 Linux/Windows)',
    `-- Backup Scope: fiscal_year (${fy.code})`,
    `-- Exported At: ${new Date().toISOString()}`,
    '-- Database: arka_pos',
    "SET client_encoding = 'UTF8';",
    'SET standard_conforming_strings = on;',
    'BEGIN;',
    '',
    'CREATE TABLE IF NOT EXISTS arka_meta (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());',
    'CREATE TABLE IF NOT EXISTS arka_records (table_name TEXT NOT NULL, record_id TEXT NOT NULL, payload JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (table_name, record_id));',
    'CREATE INDEX IF NOT EXISTS idx_arka_records_table ON arka_records (table_name);',
    '',
    'COPY arka_meta (key, value) FROM stdin;',
    `db_version\t1`,
    `last_updated\t${Date.now()}`,
    `is_raw_clean\tfalse`,
    `backup_scope\t"fiscal_year"`,
    `fiscal_year_meta\t${escapeClientCopyField(JSON.stringify(fyMetaPayload))}`,
    '\\.',
    '',
    'COPY arka_records (table_name, record_id, payload) FROM stdin;'
  ];

  let recordCount = 0;
  const pushRow = (tableName: string, row: any, idx: number) => {
    const compacted = compactRecordForStorage(row, tableName);
    const recId = extractClientRecordId(tableName, compacted, idx);
    lines.push(
      `${escapeClientCopyField(tableName)}\t${escapeClientCopyField(recId)}\t${escapeClientCopyField(JSON.stringify(compacted))}`
    );
    recordCount++;
  };

  // 1. Selected Fiscal Year row
  pushRow('fiscalYears', fy, 0);

  // 2. Shared catalog/master tables
  for (const tbl of FISCAL_YEAR_MASTER_TABLES) {
    try {
      const rows = await (db as any)[tbl].toArray();
      rows.forEach((row: any, idx: number) => {
        if (row && typeof row === 'object') pushRow(tbl, row, idx);
      });
    } catch {}
  }

  // 3. Date-scoped transactional tables strictly inside [fy.startDate .. fy.endDate]
  for (const [tbl, dateField] of Object.entries(FISCAL_YEAR_DATE_TABLE_FIELDS)) {
    try {
      const rows = await (db as any)[tbl].toArray();
      let idx = 0;
      for (const row of rows) {
        if (row && typeof row === 'object' && inFyWindow(row[dateField] || row.createdAt)) {
          pushRow(tbl, row, idx++);
        }
      }
    } catch {}
  }

  // 4. Journal entries belonging to this fiscal year
  try {
    const journals = await db.journalEntries.toArray();
    let idx = 0;
    for (const je of journals) {
      const belongs =
        je.fiscalYearId !== undefined && je.fiscalYearId !== null
          ? Number(je.fiscalYearId) === Number(fy.id)
          : inFyWindow(je.date);
      if (belongs) pushRow('journalEntries', je, idx++);
    }
  } catch {}

  // 5. Cheques belonging to or carried into this fiscal year
  try {
    const cheques = await db.cheques.toArray();
    let idx = 0;
    for (const ch of cheques) {
      const belongs =
        Number(ch.fiscalYearId) === Number(fy.id) ||
        (Array.isArray(ch.carriedFiscalYearIds) && ch.carriedFiscalYearIds.includes(Number(fy.id))) ||
        inFyWindow(ch.issueDate) ||
        inFyWindow(ch.dueDate) ||
        inFyWindow(ch.clearedDate) ||
        inFyWindow(ch.bounceDate) ||
        inFyWindow(ch.transferredDate);
      if (belongs) pushRow('cheques', ch, idx++);
    }
  } catch {}

  lines.push('\\.');
  lines.push('COMMIT;');
  lines.push('');
  return { sqlText: lines.join('\n'), fiscalYear: fy, recordCount };
};

export const exportFiscalYearCompressedBackup = async (fiscalYearId: number): Promise<CompressedBackupExport & { fiscalYear: any; recordCount: number }> => {
  const { sqlText, fiscalYear, recordCount } = await exportFiscalYearPostgreSqlDump(fiscalYearId);
  const rawBytesArr = new TextEncoder().encode(sqlText);
  const stamp = new Date().toISOString().split('T')[0];
  const safeCode = String(fiscalYear.code || 'FY').replace(/[^a-zA-Z0-9_-]/g, '');

  if (supportsNativeGzip()) {
    const gzBytes = await compressTextToGzipBytes(sqlText);
    const cleanBytes = new Uint8Array(gzBytes);
    const blob = new Blob([cleanBytes], { type: 'application/gzip' });
    return {
      blob,
      fileName: `ArkaPos_FY_${safeCode}_Backup_${stamp}.sql.gz`,
      base64: uint8ArrayToBase64(cleanBytes),
      isGzip: true,
      rawBytes: rawBytesArr.length,
      compressedBytes: cleanBytes.length,
      sqlText,
      fiscalYear,
      recordCount
    };
  }

  const blob = new Blob([sqlText], { type: 'application/sql;charset=utf-8' });
  return {
    blob,
    fileName: `ArkaPos_FY_${safeCode}_Backup_${stamp}.sql`,
    base64: '',
    isGzip: false,
    rawBytes: rawBytesArr.length,
    compressedBytes: rawBytesArr.length,
    sqlText,
    fiscalYear,
    recordCount
  };
};

export const decodeBackupFileContent = async (file: File): Promise<string> => {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  if (isGzipBytes(bytes)) {
    return decompressGzipBytesToText(bytes);
  }
  return new TextDecoder('utf-8').decode(bytes);
};

function parseClientSqlValuesFromInsertLine(line: string): string[] {
  const upper = line.toUpperCase();
  const valIdx = upper.indexOf('VALUES');
  if (valIdx === -1) return [];
  const openIdx = line.indexOf('(', valIdx + 6);
  if (openIdx === -1) return [];

  const results: string[] = [];
  let i = openIdx + 1;
  const n = line.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(line[i])) i++;
    if (i >= n || line[i] === ')') break;
    if (line[i] === "'") {
      i++;
      let out = '';
      while (i < n) {
        if (line[i] === "'") {
          if (i + 1 < n && line[i + 1] === "'") {
            out += "'";
            i += 2;
          } else {
            i++;
            break;
          }
        } else {
          out += line[i];
          i++;
        }
      }
      results.push(out);
      while (i < n && line[i] !== ',' && line[i] !== ')') i++;
      if (i < n && line[i] === ')') break;
    } else {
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

function unescapeClientCopyField(field: string): string | null {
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

function parseArkaSqlClient(sqlText: string): { meta: Record<string, any>; tablesData: Record<string, any[]>; parsedRowsCount: number } {
  const cleanSql = (sqlText || '').replace(/^\uFEFF/, '');
  const lines = cleanSql.split(/\r?\n/);
  const tablesData: Record<string, any[]> = {};
  for (const tbl of ALL_DB_TABLES) {
    tablesData[tbl] = [];
  }
  const meta: Record<string, any> = {};
  let parsedRowsCount = 0;
  let copyMode: null | 'meta' | 'records' = null;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const trimmed = rawLine.trim();
    if (copyMode) {
      if (trimmed === '\\.') {
        copyMode = null;
        continue;
      }
      const cols = rawLine.split('\t');
      if (copyMode === 'meta' && cols.length >= 2) {
        const key = unescapeClientCopyField(cols[0]);
        const valRaw = unescapeClientCopyField(cols[1]);
        if (key && valRaw !== null) {
          try {
            meta[key] = JSON.parse(valRaw);
          } catch {
            meta[key] = valRaw;
          }
        }
      } else if (copyMode === 'records' && cols.length >= 3) {
        const tableName = unescapeClientCopyField(cols[0]);
        const payloadRaw = unescapeClientCopyField(cols[2]);
        if (tableName && payloadRaw && (ALL_DB_TABLES as readonly string[]).includes(tableName)) {
          try {
            const obj = JSON.parse(payloadRaw);
            if (obj && typeof obj === 'object') {
              if (!tablesData[tableName]) tablesData[tableName] = [];
              tablesData[tableName].push(obj);
              parsedRowsCount++;
            } else {
              throw new Error('ساختار رکورد باید JSON object باشد.');
            }
          } catch (err: any) {
            throw new Error(`خطا در خواندن رکورد جدول ${tableName} در خط ${lineIdx + 1}: ${err?.message || err}`);
          }
        }
      }
      continue;
    }

    if (!trimmed || trimmed.startsWith('--')) continue;
    if (/^COPY\s+(?:public\.)?"?arka_meta"?\s*\(/i.test(trimmed) && /\bFROM\s+stdin\s*;$/i.test(trimmed)) {
      copyMode = 'meta';
      continue;
    }
    if (/^COPY\s+(?:public\.)?"?arka_records"?\s*\(/i.test(trimmed) && /\bFROM\s+stdin\s*;$/i.test(trimmed)) {
      copyMode = 'records';
      continue;
    }
    if (/^INSERT\s+INTO\s+(?:public\.)?"?arka_meta"?\s*\([^)]*\)\s*VALUES\s*\(/i.test(trimmed)) {
      const vals = parseClientSqlValuesFromInsertLine(trimmed);
      if (vals.length >= 2) {
        try {
          meta[vals[0]] = JSON.parse(vals[1]);
        } catch {
          meta[vals[0]] = vals[1];
        }
      }
      continue;
    }
    if (/^INSERT\s+INTO\s+(?:public\.)?"?arka_records"?\s*\([^)]*\)\s*VALUES\s*\(/i.test(trimmed)) {
      const vals = parseClientSqlValuesFromInsertLine(trimmed);
      if (vals.length >= 3 && (ALL_DB_TABLES as readonly string[]).includes(vals[0])) {
        try {
          const obj = JSON.parse(vals[2]);
          if (obj && typeof obj === 'object') {
            if (!tablesData[vals[0]]) tablesData[vals[0]] = [];
            tablesData[vals[0]].push(obj);
            parsedRowsCount++;
          }
        } catch (err: any) {
          throw new Error(`خطا در خواندن رکورد جدول ${vals[0]} در خط ${lineIdx + 1}: ${err?.message || err}`);
        }
      }
    }
  }

  if (copyMode !== null) {
    throw new Error(`فایل بکاپ SQL ناقص است: بخش COPY (${copyMode}) پیش از پایان فایل بسته نشده است.`);
  }

  return { meta, tablesData, parsedRowsCount };
}

export const inspectSqlBackupScope = (sqlText: string): SqlBackupScopeInfo => {
  const { meta, parsedRowsCount } = parseArkaSqlClient(sqlText);
  if (meta?.backup_scope === 'fiscal_year' && meta?.fiscal_year_meta) {
    const fm = meta.fiscal_year_meta;
    return {
      scope: 'fiscal_year',
      fiscalYearId: fm.id !== undefined ? Number(fm.id) : undefined,
      fiscalYearCode: fm.code ? String(fm.code) : undefined,
      fiscalYearTitle: fm.title ? String(fm.title) : undefined,
      startDate: fm.startDate ? String(fm.startDate) : undefined,
      endDate: fm.endDate ? String(fm.endDate) : undefined,
      totalRecords: parsedRowsCount
    };
  }
  return { scope: 'full', totalRecords: parsedRowsCount };
};

export const importFiscalYearSqlBackup = async (
  sqlText: string,
  options?: { skipServerPush?: boolean }
): Promise<{ restoredTables: number; totalRecords: number; storageEngine: string; scope: 'fiscal_year'; fiscalYearCode?: string }> => {
  const cleanSql = (sqlText || '').replace(/^\uFEFF/, '');
  if (!cleanSql.trim()) {
    throw new Error('فایل بکاپ SQL خالی است.');
  }

  const { meta, tablesData, parsedRowsCount } = parseArkaSqlClient(cleanSql);
  if (parsedRowsCount === 0) {
    throw new Error('هیچ رکورد معتبر آرکا در فایل بکاپ یافت نشد.');
  }
  const fyMeta = meta?.fiscal_year_meta || tablesData.fiscalYears?.[0];
  if (!fyMeta?.startDate || !fyMeta?.endDate) {
    throw new Error('اطلاعات محدوده سال مالی در فایل بکاپ یافت نشد.');
  }

  const startMs = new Date(fyMeta.startDate).getTime();
  const endMs = new Date(fyMeta.endDate).getTime();
  const rawFyId = fyMeta.id !== undefined && fyMeta.id !== null ? Number(fyMeta.id) : null;
  const fyCode = fyMeta.code ? String(fyMeta.code).trim() : '';

  const currentFys = await db.fiscalYears.toArray();
  const existingTargetFy =
    currentFys.find((ef) => fyCode && String(ef.code).trim() === fyCode) ||
    currentFys.find(
      (ef) =>
        Math.abs(new Date(ef.startDate).getTime() - startMs) < 86400000 &&
        Math.abs(new Date(ef.endDate).getTime() - endMs) < 86400000
    );

  const otherFys = currentFys.filter(
    (other) => !(existingTargetFy && Number(other.id) === Number(existingTargetFy.id))
  );

  // Whether an even earlier fiscal year exists before this incoming year
  const hasEarlier = otherFys.some((other) => new Date(other.startDate).getTime() < startMs);
  // Whether a newer fiscal year (e.g. 1405 while importing 1404) ALREADY exists in DB
  const hasNewerFyInDb = otherFys.some((other) => new Date(other.startDate).getTime() > endMs);

  // Resolve a non-colliding local ID for this fiscal year (NEVER delete another fiscal year just because raw ID matched!)
  let targetLocalFyId: number;
  if (existingTargetFy?.id !== undefined) {
    targetLocalFyId = Number(existingTargetFy.id);
  } else if (
    rawFyId !== null &&
    Number.isFinite(rawFyId) &&
    !otherFys.some((ef) => Number(ef.id) === rawFyId)
  ) {
    targetLocalFyId = rawFyId;
  } else {
    targetLocalFyId = currentFys.reduce((max, ef) => Math.max(max, Number(ef.id) || 0), 0) + 1;
  }

  const inRange = (rawDate: any) => {
    if (!rawDate) return false;
    const ms = new Date(rawDate).getTime();
    if (!Number.isFinite(ms)) return false;
    return hasEarlier ? ms >= startMs && ms <= endMs : ms <= endMs;
  };

  // Remap primary IDs only when a row's ID collides with a record belonging to ANOTHER fiscal year
  const allocateNonCollidingRows = (rows: any[], remainingRows: any[]) => {
    const occupiedIds = new Set(
      remainingRows.map((r) => r?.id).filter((id) => id !== undefined && id !== null)
    );
    let maxId = remainingRows.reduce(
      (m, r) => Math.max(m, Number.isFinite(Number(r?.id)) ? Number(r.id) : 0),
      0
    );
    for (const r of rows) {
      if (r?.id !== undefined && r?.id !== null && !occupiedIds.has(r.id)) {
        const n = Number(r.id);
        if (Number.isFinite(n) && n > maxId) maxId = n;
      }
    }
    const idMap = new Map<number, number>();
    const normalized = rows.map((row) => {
      if (row?.id !== undefined && row?.id !== null && occupiedIds.has(row.id)) {
        const oldId = Number(row.id);
        maxId += 1;
        if (Number.isFinite(oldId)) idMap.set(oldId, maxId);
        occupiedIds.add(maxId);
        return { ...row, id: maxId };
      }
      if (row?.id !== undefined && row?.id !== null) {
        occupiedIds.add(row.id);
      }
      return row;
    });
    return { rows: normalized, idMap };
  };

  setImportingServerData(true);
  let restoredTables = 0;
  try {
    // 1. Upsert shared catalogs cleanly:
    //    If newer fiscal years already exist in DB (e.g. live 1405 when uploading 1404),
    //    ONLY insert missing master items without overwriting current live balances/settings/users!
    for (const tbl of FISCAL_YEAR_MASTER_TABLES) {
      const rawRows = tablesData[tbl];
      if (!Array.isArray(rawRows) || rawRows.length === 0) continue;
      const table = (db as any)[tbl];
      if (!table) continue;
      const prepared = rawRows.map((item) => sanitizeDbRecord(tbl, reviveBackupDates(item)));

      if (hasNewerFyInDb) {
        if (tbl === 'settings') continue; // Never revert live app settings/currency/fiscal pointer to an older year
        const existingRows: any[] = await table.toArray();
        const existingIds = new Set(
          existingRows.map((r) => r?.id).filter((id) => id !== undefined && id !== null)
        );
        const existingCodes =
          tbl === 'chartOfAccounts'
            ? new Set(existingRows.map((r) => String(r?.code || '').trim()).filter(Boolean))
            : null;
        const missingOnly = prepared.filter((item) => {
          if (item?.id !== undefined && item?.id !== null && existingIds.has(item.id)) return false;
          if (existingCodes && item?.code && existingCodes.has(String(item.code).trim())) return false;
          return true;
        });
        if (missingOnly.length > 0) {
          await table.bulkPut(missingOnly);
          restoredTables++;
        }
      } else {
        await table.bulkPut(prepared);
        restoredTables++;
      }
    }

    // 2. Replace ONLY the matching fiscalYear row (matched by code/date, NEVER by colliding raw id)
    if (existingTargetFy?.id !== undefined) {
      await db.fiscalYears.delete(existingTargetFy.id);
    }
    const rawIncomingFys = (tablesData.fiscalYears || []).map((item) =>
      sanitizeDbRecord('fiscalYears', reviveBackupDates(item))
    );
    const fyRowsToPut = (rawIncomingFys.length > 0 ? rawIncomingFys : [sanitizeDbRecord('fiscalYears', reviveBackupDates(fyMeta))]).map(
      (item, idx) => ({
        ...item,
        id: idx === 0 ? targetLocalFyId : item.id,
        isDefault: hasNewerFyInDb ? false : item.isDefault
      })
    );
    if (fyRowsToPut.length > 0) {
      await db.fiscalYears.bulkPut(fyRowsToPut);
      restoredTables++;
    }

    // 3. Replace ONLY records belonging to this fiscal year window for date-scoped tables (collision-safe IDs)
    const idRemaps: Record<string, Map<number, number>> = {};
    for (const [tbl, dateField] of Object.entries(FISCAL_YEAR_DATE_TABLE_FIELDS)) {
      const table = (db as any)[tbl];
      if (!table) continue;
      const existing: any[] = await table.toArray();
      const idsToDelete = existing
        .filter((row: any) => inRange(row?.[dateField] || row?.createdAt))
        .map((row: any) => row.id)
        .filter((id: any) => id !== undefined && id !== null);
      if (idsToDelete.length > 0) {
        await table.bulkDelete(idsToDelete);
      }
      const deletedSet = new Set(idsToDelete);
      const remaining = existing.filter((row: any) => !deletedSet.has(row?.id));
      const rawIncoming = (tablesData[tbl] || []).map((item) => sanitizeDbRecord(tbl, reviveBackupDates(item)));
      const { rows: safeIncoming, idMap } = allocateNonCollidingRows(rawIncoming, remaining);
      if (idMap.size > 0) idRemaps[tbl] = idMap;

      // Remap referenceId on financialTransactions if parent order/expense/salary ID changed
      if (tbl === 'financialTransactions') {
        for (const tx of safeIncoming) {
          if (tx.referenceType === 'sale' && idRemaps.orders?.has(Number(tx.referenceId))) {
            tx.referenceId = idRemaps.orders.get(Number(tx.referenceId));
          } else if (tx.referenceType === 'expense' && idRemaps.expenses?.has(Number(tx.referenceId))) {
            tx.referenceId = idRemaps.expenses.get(Number(tx.referenceId));
          } else if (tx.referenceType === 'salary' && idRemaps.salaryPayments?.has(Number(tx.referenceId))) {
            tx.referenceId = idRemaps.salaryPayments.get(Number(tx.referenceId));
          }
        }
      }

      if (safeIncoming.length > 0) {
        await table.bulkPut(safeIncoming);
      }
      restoredTables++;
    }

    // 4. Merge cheques cleanly (collision-safe and protecting cheques updated in newer years)
    const existingCheques = await db.cheques.toArray();
    const chequeIdsToDelete = existingCheques
      .filter((ch) => {
        if (hasNewerFyInDb) {
          const settledLater = [ch.clearedDate, ch.transferredDate, ch.bounceDate].some(
            (d) => d && new Date(d).getTime() > endMs
          );
          const ownedByNewer =
            ch.fiscalYearId !== undefined &&
            ch.fiscalYearId !== null &&
            Number(ch.fiscalYearId) !== targetLocalFyId &&
            new Date(ch.issueDate || ch.createdAt).getTime() > endMs;
          if (settledLater || ownedByNewer) return false;
        }
        return (
          Number(ch.fiscalYearId) === targetLocalFyId ||
          ((ch.fiscalYearId === undefined || ch.fiscalYearId === null) && inRange(ch.issueDate || ch.dueDate))
        );
      })
      .map((ch) => ch.id)
      .filter((id): id is number => id !== undefined);
    if (chequeIdsToDelete.length > 0) await db.cheques.bulkDelete(chequeIdsToDelete);

    const deletedChequeSet = new Set(chequeIdsToDelete);
    const remainingCheques = existingCheques.filter((c) => !deletedChequeSet.has(c.id));
    const remainingChequeByKey = new Map<string, any>();
    for (const c of remainingCheques) {
      remainingChequeByKey.set(`${c.chequeNumber}::${c.bankName}::${c.type}`, c);
    }

    const rawIncomingCheques = (tablesData.cheques || []).map((item) => {
      const revived = sanitizeDbRecord('cheques', reviveBackupDates(item));
      const remappedCarried = Array.isArray(revived.carriedFiscalYearIds)
        ? revived.carriedFiscalYearIds.map((cid: any) =>
            rawFyId !== null && Number(cid) === rawFyId ? targetLocalFyId : Number(cid)
          )
        : revived.carriedFiscalYearIds;
      const mappedFyId =
        revived.fiscalYearId === undefined ||
        revived.fiscalYearId === null ||
        (rawFyId !== null && Number(revived.fiscalYearId) === rawFyId)
          ? targetLocalFyId
          : Number(revived.fiscalYearId);
      return {
        ...revived,
        fiscalYearId: mappedFyId,
        carriedFiscalYearIds: remappedCarried
      };
    });

    const chequesToPut: any[] = [];
    const chequesPendingAlloc: any[] = [];
    for (const ch of rawIncomingCheques) {
      const natKey = `${ch.chequeNumber}::${ch.bankName}::${ch.type}`;
      const newerMatch = hasNewerFyInDb
        ? remainingCheques.find((rc) => rc.id === ch.id) || remainingChequeByKey.get(natKey)
        : undefined;
      if (newerMatch) {
        // Newer year already tracks this cheque (e.g. cleared in 1405); keep newer status & just link targetLocalFyId
        const mergedCarried = Array.from(
          new Set([...(newerMatch.carriedFiscalYearIds || []), targetLocalFyId].map(Number))
        );
        chequesToPut.push({ ...newerMatch, carriedFiscalYearIds: mergedCarried });
      } else {
        chequesPendingAlloc.push(ch);
      }
    }
    const { rows: safeNewCheques, idMap: chequeIdMap } = allocateNonCollidingRows(
      chequesPendingAlloc,
      remainingCheques
    );
    if (chequeIdMap.size > 0) idRemaps.cheques = chequeIdMap;
    const allChequesToPut = [...chequesToPut, ...safeNewCheques];
    if (allChequesToPut.length > 0) await db.cheques.bulkPut(allChequesToPut);
    restoredTables++;

    // 5. Replace journal entries belonging strictly to this fiscal year (with remapped fiscalYearId & referenceId)
    const existingJournals = await db.journalEntries.toArray();
    const journalIdsToDelete = existingJournals
      .filter((je) =>
        je.fiscalYearId !== undefined && je.fiscalYearId !== null
          ? Number(je.fiscalYearId) === targetLocalFyId
          : inRange(je.date)
      )
      .map((je) => je.id)
      .filter((id): id is number => id !== undefined);
    if (journalIdsToDelete.length > 0) await db.journalEntries.bulkDelete(journalIdsToDelete);

    const deletedJeSet = new Set(journalIdsToDelete);
    const remainingJournals = existingJournals.filter((je) => !deletedJeSet.has(je.id));
    const rawIncomingJournals = (tablesData.journalEntries || []).map((item) => {
      const je = sanitizeDbRecord('journalEntries', reviveBackupDates(item));
      let nextRefId = je.referenceId;
      if (je.referenceType === 'sale' && idRemaps.orders?.has(Number(nextRefId))) {
        nextRefId = idRemaps.orders.get(Number(nextRefId));
      } else if (je.referenceType === 'expense' && idRemaps.expenses?.has(Number(nextRefId))) {
        nextRefId = idRemaps.expenses.get(Number(nextRefId));
      } else if (je.referenceType === 'salary' && idRemaps.salaryPayments?.has(Number(nextRefId))) {
        nextRefId = idRemaps.salaryPayments.get(Number(nextRefId));
      } else if (je.referenceType === 'cheque' && idRemaps.cheques?.has(Number(nextRefId))) {
        nextRefId = idRemaps.cheques.get(Number(nextRefId));
      }
      return {
        ...je,
        fiscalYearId: targetLocalFyId,
        referenceId: nextRefId
      };
    });
    const { rows: safeJournals } = allocateNonCollidingRows(rawIncomingJournals, remainingJournals);
    if (safeJournals.length > 0) await db.journalEntries.bulkPut(safeJournals);
    restoredTables++;
  } finally {
    setImportingServerData(false);
  }

  // Push merged state atomically to PostgreSQL server unless batched
  if (!options?.skipServerPush && typeof window !== 'undefined') {
    await pushFullRestoreToServer().catch(() => {});
    window.dispatchEvent(new CustomEvent('arka_db_synced', { detail: { timestamp: Date.now(), restored: true } }));
    window.dispatchEvent(new CustomEvent('arka_fiscal_year_changed', { detail: { fiscalYearId: null } }));
  }

  return {
    restoredTables,
    totalRecords: parsedRowsCount,
    storageEngine: 'postgresql',
    scope: 'fiscal_year',
    fiscalYearCode: fyCode || undefined
  };
};

export interface MultiFiscalYearBackupItem {
  fileName: string;
  sqlText: string;
  scopeTitle: string;
  fiscalYearCode?: string;
  startDate?: string;
  endDate?: string;
  totalRecords: number;
}

export interface MultiFiscalYearInspectionResult {
  validItems: MultiFiscalYearBackupItem[];
  rejectedFiles: { fileName: string; reason: string }[];
}

export const inspectMultipleFiscalYearFiles = async (
  files: File[]
): Promise<MultiFiscalYearInspectionResult> => {
  const validByCode = new Map<string, MultiFiscalYearBackupItem>();
  const rejectedFiles: { fileName: string; reason: string }[] = [];

  for (const file of files) {
    try {
      const sqlText = await decodeBackupFileContent(file);
      const info = inspectSqlBackupScope(sqlText);
      if (info.scope !== 'fiscal_year') {
        rejectedFiles.push({
          fileName: file.name,
          reason: 'این فایل بکاپ یکپارچه کل سیستم است نه بکاپ تفکیک‌شده یک سال مالی.'
        });
        continue;
      }
      if (info.totalRecords === 0) {
        rejectedFiles.push({
          fileName: file.name,
          reason: 'هیچ رکورد معتبری در فایل یافت نشد.'
        });
        continue;
      }
      const key = (info.fiscalYearCode || file.name).trim();
      validByCode.set(key, {
        fileName: file.name,
        sqlText,
        scopeTitle: info.fiscalYearTitle || `سال مالی ${info.fiscalYearCode || ''}`,
        fiscalYearCode: info.fiscalYearCode,
        startDate: info.startDate,
        endDate: info.endDate,
        totalRecords: info.totalRecords
      });
    } catch (err: any) {
      rejectedFiles.push({
        fileName: file.name,
        reason: err?.message || 'فرمت فایل معتبر نیست یا خوانده نشد.'
      });
    }
  }

  // Sort chronologically (oldest year -> newest year) so carried states and shared catalogs finish cleanly
  const validItems = Array.from(validByCode.values()).sort((a, b) => {
    const aMs = a.startDate ? new Date(a.startDate).getTime() : 0;
    const bMs = b.startDate ? new Date(b.startDate).getTime() : 0;
    if (aMs && bMs && aMs !== bMs) return aMs - bMs;
    const aNum = Number(a.fiscalYearCode) || 0;
    const bNum = Number(b.fiscalYearCode) || 0;
    if (aNum !== bNum) return aNum - bNum;
    return a.fileName.localeCompare(b.fileName);
  });

  return { validItems, rejectedFiles };
};

export interface MultiFiscalYearImportResult {
  importedYears: { fiscalYearCode?: string; scopeTitle: string; totalRecords: number; fileName: string }[];
  totalYears: number;
  totalRecords: number;
  storageEngine: string;
}

export const importMultipleFiscalYearSqlBackups = async (
  items: MultiFiscalYearBackupItem[],
  onProgress?: (progress: { current: number; total: number; item: MultiFiscalYearBackupItem }) => void
): Promise<MultiFiscalYearImportResult> => {
  if (!items || items.length === 0) {
    throw new Error('هیچ فایل بکاپ سال مالی معتبری برای بازیابی انتخاب نشده است.');
  }

  // Ensure chronological order before merging
  const sorted = [...items].sort((a, b) => {
    const aMs = a.startDate ? new Date(a.startDate).getTime() : 0;
    const bMs = b.startDate ? new Date(b.startDate).getTime() : 0;
    if (aMs && bMs && aMs !== bMs) return aMs - bMs;
    const aNum = Number(a.fiscalYearCode) || 0;
    const bNum = Number(b.fiscalYearCode) || 0;
    return aNum - bNum;
  });

  if (typeof window !== 'undefined') {
    localStorage.removeItem('user_wants_raw_clean');
  }

  const importedYears: MultiFiscalYearImportResult['importedYears'] = [];
  let totalRecords = 0;

  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    onProgress?.({ current: i + 1, total: sorted.length, item });
    const res = await importFiscalYearSqlBackup(item.sqlText, { skipServerPush: true });
    importedYears.push({
      fiscalYearCode: res.fiscalYearCode || item.fiscalYearCode,
      scopeTitle: item.scopeTitle,
      totalRecords: res.totalRecords,
      fileName: item.fileName
    });
    totalRecords += res.totalRecords;
  }

  // Normalize default active fiscal year so exactly one clean year stays active
  const allFys = (await db.fiscalYears.toArray()).sort(
    (a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime()
  );
  if (allFys.length > 0) {
    const preferred =
      [...allFys].reverse().find((f) => f.status === 'open') ||
      allFys[allFys.length - 1];
    for (const fy of allFys) {
      const shouldBeDefault = Number(fy.id) === Number(preferred?.id);
      if (fy.id !== undefined && Boolean(fy.isDefault) !== shouldBeDefault) {
        await db.fiscalYears.update(fy.id, { isDefault: shouldBeDefault });
      }
    }
    const settingsRow = await db.settings.toCollection().first();
    if (settingsRow?.id && preferred?.id) {
      await db.settings.update(settingsRow.id, { activeFiscalYearId: preferred.id });
    }
    if (typeof window !== 'undefined' && preferred?.id) {
      localStorage.setItem('arka_active_fiscal_year_id', String(preferred.id));
    }
  }

  if (typeof window !== 'undefined') {
    await pushFullRestoreToServer().catch(() => {});
    window.dispatchEvent(new CustomEvent('arka_db_synced', { detail: { timestamp: Date.now(), restored: true } }));
    window.dispatchEvent(new CustomEvent('arka_fiscal_year_changed', { detail: { fiscalYearId: null } }));
  }

  return {
    importedYears,
    totalYears: importedYears.length,
    totalRecords,
    storageEngine: 'postgresql'
  };
};

/**
 * Restores a PostgreSQL .sql backup file directly into the central PostgreSQL server
 * and refreshes local IndexedDB cache immediately. Automatically supports both full backups
 * and single fiscal-year backups (non-destructive merge preserving other years).
 */
export const importSqlBackup = async (
  sqlText: string
): Promise<{ restoredTables: number; totalRecords: number; storageEngine: string; scope?: 'full' | 'fiscal_year'; fiscalYearCode?: string }> => {
  const cleanSql = (sqlText || '').replace(/^\uFEFF/, '');
  if (!cleanSql.trim()) {
    throw new Error('فایل بکاپ SQL خالی است.');
  }

  const scopeInfo = inspectSqlBackupScope(cleanSql);

  // Per-year backups ALWAYS perform a non-destructive date/year-scoped merge preserving other fiscal years
  if (scopeInfo.scope === 'fiscal_year') {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('user_wants_raw_clean');
    }
    return importFiscalYearSqlBackup(cleanSql);
  }

  // 1. Primary path: Restore full PostgreSQL dump atomically via POST /api/db/restore/sql
  if (typeof window !== 'undefined') {
    try {
      let bodyPayload: Record<string, string> = { sql: cleanSql };
      if (supportsNativeGzip() && cleanSql.length > 4096) {
        try {
          const gzBytes = await compressTextToGzipBytes(cleanSql);
          bodyPayload = { sqlGzipBase64: uint8ArrayToBase64(gzBytes) };
        } catch {
          bodyPayload = { sql: cleanSql };
        }
      }

      let res = await serverFetch('/api/db/restore/sql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
        signal: safeTimeoutSignal(45000)
      });

      let payload = await res.json().catch(() => null);

      // Compatibility fallback if embedded Tauri HTTP server expects plain { sql }
      if (!res.ok && bodyPayload.sqlGzipBase64 && res.status === 400) {
        res = await serverFetch('/api/db/restore/sql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sql: cleanSql }),
          signal: safeTimeoutSignal(45000)
        });
        payload = await res.json().catch(() => null);
      }

      if (res.ok && payload?.status === 'ok') {
        // If Tauri Rust HTTP server overwrote full state because it doesn't inspect fiscal_year scope,
        // wait: Node Express server handles scope properly. Let's sync cache cleanly.
        localStorage.removeItem('user_wants_raw_clean');
        updateKnownServerVersion(0);
        await pullServerDbIfNewer().catch(() => {});

        // Ensure active session (if logged in) points to a valid restored user
        localStorage.removeItem('arka_pos_current_user_id');
        const currentSavedId = Number(sessionStorage.getItem('arka_pos_current_user_id'));
        if (currentSavedId) {
          const restoredUsers = await db.users.toArray();
          if (restoredUsers.length > 0) {
            const matchingCurrent = restoredUsers.find(u => u.id === currentSavedId && u.isActive);
            if (!matchingCurrent) {
              const adminUser = restoredUsers.find(u => u.role === 'admin' && u.isActive) || restoredUsers[0];
              if (adminUser?.id) {
                sessionStorage.setItem('arka_pos_current_user_id', String(adminUser.id));
              } else {
                sessionStorage.removeItem('arka_pos_current_user_id');
              }
            }
          } else {
            sessionStorage.removeItem('arka_pos_current_user_id');
          }
        }

        window.dispatchEvent(new CustomEvent('arka_db_synced', { detail: { timestamp: Date.now(), restored: true } }));
        return {
          restoredTables: Number(payload.restoredTables || 0),
          totalRecords: Number(payload.totalRecords || 0),
          storageEngine: String(payload.storageEngine || 'postgresql'),
          scope: payload.scope || scopeInfo.scope,
          fiscalYearCode: payload.fiscalYearCode || scopeInfo.fiscalYearCode
        };
      }

      // If server returned a validation/security/server error, surface it directly so we never falsely report success!
      if (res.status >= 400) {
        throw new Error(payload?.error || payload?.details || `خطای سرور هنگام بازیابی بکاپ (کد ${res.status})`);
      }
    } catch (err: any) {
      // Re-throw explicit validation/security/server errors; only fall through on genuine network offline failure
      if (err?.message && !String(err.message).includes('Failed to fetch') && !String(err.message).includes('NetworkError') && !String(err.name).includes('Abort')) {
        throw err;
      }
    }
  }

  // 2. Offline / fallback full-backup restore path

  const { tablesData, parsedRowsCount } = parseArkaSqlClient(cleanSql);
  if (parsedRowsCount === 0) {
    throw new Error('هیچ رکورد معتبر PostgreSQL آرکا در فایل SQL یافت نشد.');
  }

  const localRes = await importDB(JSON.stringify({ data: tablesData }));
  return {
    ...localRes,
    storageEngine: 'postgresql',
    scope: 'full'
  };
};

// Backward-compatible legacy JSON restore helper (automatically converts old JSON backups directly into PostgreSQL)
export const importDB = async (jsonString: string): Promise<{ restoredTables: number; totalRecords: number }> => {
  const cleanJson = (jsonString || '').trim().replace(/^\uFEFF/, '');
  if (!cleanJson) {
    throw new Error('فایل بکاپ خالی است.');
  }

  let rawParsed: any;
  try {
    rawParsed = JSON.parse(cleanJson);
  } catch (parseErr) {
    console.error('Failed to parse backup JSON:', parseErr);
    throw new Error('فرمت فایل بکاپ معتبر نیست (JSON نامعتبر).');
  }

  // Unwrap Bale/Telegram bot wrapper ({ version, exportedAt, data: { ... } }) or nested .data structures
  let sourceData: any = rawParsed;
  if (
    sourceData &&
    typeof sourceData === 'object' &&
    !Array.isArray(sourceData) &&
    sourceData.data &&
    typeof sourceData.data === 'object' &&
    !Array.isArray(sourceData.data)
  ) {
    // Check if actual tables live inside .data
    const hasTablesInData = ALL_DB_TABLES.some(t => Array.isArray(sourceData.data[t]));
    const hasTablesAtRoot = ALL_DB_TABLES.some(t => Array.isArray(sourceData[t]));
    if (hasTablesInData || !hasTablesAtRoot) {
      sourceData = sourceData.data;
    }
  }

  // Validate that at least one known table exists in the backup
  const matchedTables = ALL_DB_TABLES.filter(t => Array.isArray(sourceData?.[t]));
  if (matchedTables.length === 0) {
    throw new Error('هیچ جدول معتبری در فایل بکاپ یافت نشد.');
  }

  let restoredTablesCount = 0;
  let totalRecordsCount = 0;

  setImportingServerData(true);
  try {
    // Clear and restore every single table atomically per table so all 28 tables (including users/passwords) are 100% restored
    for (const tableName of ALL_DB_TABLES) {
      const table = (db as any)[tableName];
      if (!table) continue;

      const rawRecords = Array.isArray(sourceData[tableName]) ? sourceData[tableName] : [];
      let revivedRecords: any[] = reviveBackupDates(rawRecords).map((r: any) => sanitizeDbRecord(tableName, r));

      if (tableName === 'settings') {
        await db.transaction('rw', table, async () => {
          await table.clear();
          if (revivedRecords.length > 0) {
            const mergedSettings = revivedRecords.reduce((acc: any, item: any) => ({ ...acc, ...item }), {});
            mergedSettings.id = 1;
            await table.put(mergedSettings);
            if (mergedSettings.currencyUnit) {
              setCurrencyUnitCache(mergedSettings.currencyUnit);
            }
            if (mergedSettings.posCurrencyUnit || mergedSettings.currencyUnit) {
              setPosCurrencyUnitCache(mergedSettings.posCurrencyUnit || mergedSettings.currencyUnit);
            }
            restoredTablesCount++;
            totalRecordsCount++;
          }
        });
        continue;
      }

      if (tableName === 'chartOfAccounts' && revivedRecords.length > 0) {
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

      await db.transaction('rw', table, async () => {
        await table.clear();
        if (revivedRecords.length > 0) {
          await table.bulkPut(revivedRecords);
          restoredTablesCount++;
          totalRecordsCount += revivedRecords.length;
        }
      });
    }

    // Ensure restored users & passwords immediately take effect in active sessionStorage session
    if (typeof window !== 'undefined') {
      localStorage.removeItem('user_wants_raw_clean');
      localStorage.removeItem('arka_pos_current_user_id');
      const currentSavedId = Number(sessionStorage.getItem('arka_pos_current_user_id'));
      if (currentSavedId) {
        const restoredUsers = await db.users.toArray();
        if (restoredUsers.length > 0) {
          const matchingCurrent = restoredUsers.find(u => u.id === currentSavedId && u.isActive);
          if (!matchingCurrent) {
            const adminUser = restoredUsers.find(u => u.role === 'admin' && u.isActive) || restoredUsers[0];
            if (adminUser?.id) {
              sessionStorage.setItem('arka_pos_current_user_id', String(adminUser.id));
            } else {
              sessionStorage.removeItem('arka_pos_current_user_id');
            }
          }
        } else {
          sessionStorage.removeItem('arka_pos_current_user_id');
        }
      }
    }
  } finally {
    setImportingServerData(false);
  }

  // Clean up any orphaned menu items from deleted categories or orphaned recipes
  try {
    await cleanupOrphanedMenuItemsAndRecipes();
  } catch (cleanErr) {
    console.warn('[Backup] Warning cleaning orphaned items on import:', cleanErr);
  }

  // Push the complete restored database with replaceAll: true to the central server (Linux / Windows Tauri)
  try {
    await pushFullRestoreToServer();
  } catch (syncErr) {
    console.warn('[Backup] Warning pushing full restore to server:', syncErr);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('arka_db_synced', { detail: { timestamp: Date.now(), restored: true } }));
  }

  return { restoredTables: restoredTablesCount, totalRecords: totalRecordsCount };
};


const ONES = ['', 'یک', 'دو', 'سه', 'چهار', 'پنج', 'شش', 'هفت', 'هشت', 'نه'];
const TEENS = ['ده', 'یازده', 'دوازده', 'سیزده', 'چهارده', 'پانزده', 'شانزده', 'هفده', 'هجده', 'نوزده'];
const TENS = ['', 'ده', 'بیست', 'سی', 'چهل', 'پنجاه', 'شصت', 'هفتاد', 'هشتاد', 'نود'];
const HUNDREDS = ['', 'صد', 'دویست', 'سیصد', 'چهارصد', 'پانصد', 'ششصد', 'هفتصد', 'هشتصد', 'نهصد'];
const SCALES = ['', 'هزار', 'میلیون', 'میلیارد', 'تریلیون'];

export const numberToPersianWords = (num: number, unitOverride?: CurrencyUnit): string => {
  const label = getCurrencyLabel(unitOverride);
  if (isNaN(num) || num === 0) return `صفر ${label}`;
  const isNegative = num < 0;
  let absNum = Math.floor(Math.abs(num));

  const chunks: number[] = [];
  while (absNum > 0) {
    chunks.push(absNum % 1000);
    absNum = Math.floor(absNum / 1000);
  }

  const chunkToWords = (n: number): string => {
    const parts: string[] = [];
    const h = Math.floor(n / 100);
    const r = n % 100;
    if (h > 0) parts.push(HUNDREDS[h]);
    if (r > 0) {
      if (r < 10) {
        parts.push(ONES[r]);
      } else if (r >= 10 && r < 20) {
        parts.push(TEENS[r - 10]);
      } else {
        const t = Math.floor(r / 10);
        const u = r % 10;
        parts.push(TENS[t]);
        if (u > 0) parts.push(ONES[u]);
      }
    }
    return parts.join(' و ');
  };

  const words: string[] = [];
  for (let i = chunks.length - 1; i >= 0; i--) {
    const chunk = chunks[i];
    if (chunk === 0) continue;
    const chunkWord = chunkToWords(chunk);
    const scale = SCALES[i];
    if (scale) {
      words.push(`${chunkWord} ${scale}`);
    } else {
      words.push(chunkWord);
    }
  }

  return (isNegative ? 'منفی ' : '') + words.join(' و ') + ` ${label}`;
};


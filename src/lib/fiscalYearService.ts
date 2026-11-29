import {
  db,
  FiscalYear,
  JournalEntry,
  JournalEntryLine,
  Cheque,
  BankAccount,
  CashBox,
  FinancialTransaction
} from './db';
import {
  startOfYear,
  endOfYear,
  startOfDay,
  endOfDay,
  addDays,
  getYear,
  setYear,
  format as formatJalali
} from 'date-fns-jalali';
import { getNextJournalEntryNumber, syncHistoricalJournalEntries } from './accountingJournalService';
import { posToAccountingAmount, toSafeMoney } from './utils';
import { triggerServerDbSync } from './serverSync';
import { recordUserActivity } from './activityLogger';

const ACTIVE_FY_CACHE_KEY = 'arka_active_fiscal_year_id';

export function getJalaliYearBounds(jalaliYearNum: number): { startDate: Date; endDate: Date; code: string; title: string } {
  const safeYear = Math.max(1380, Math.min(1499, Math.round(jalaliYearNum)));
  // Construct a mid-year anchor date in the target Jalali year safely
  const anchor = setYear(new Date(2024, 6, 15, 12, 0, 0, 0), safeYear);
  const startDate = startOfDay(startOfYear(anchor));
  const endDate = endOfDay(endOfYear(anchor));
  const code = String(safeYear);
  const title = `سال مالی ${safeYear.toLocaleString('fa-IR', { useGrouping: false })}`;
  return { startDate, endDate, code, title };
}

export function getCachedActiveFiscalYearId(): number | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem(ACTIVE_FY_CACHE_KEY);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function setCachedActiveFiscalYearId(id: number | null): void {
  if (typeof window === 'undefined') return;
  if (id && id > 0) {
    localStorage.setItem(ACTIVE_FY_CACHE_KEY, String(id));
  } else {
    localStorage.removeItem(ACTIVE_FY_CACHE_KEY);
  }
  window.dispatchEvent(new CustomEvent('arka_fiscal_year_changed', { detail: { fiscalYearId: id } }));
}

export const BASELINE_JALALI_YEAR = 1405;
let ensureFiscalYearsInFlight: Promise<FiscalYear[]> | null = null;

export function isDateInFiscalYear(
  rawDate: Date | string | number | undefined,
  fy: Pick<FiscalYear, 'id' | 'startDate' | 'endDate'> | null | undefined,
  allFiscalYears?: FiscalYear[]
): boolean {
  if (!fy) return true;
  if (!rawDate) return false;
  const ms = new Date(rawDate).getTime();
  if (!Number.isFinite(ms)) return false;
  const startMs = new Date(fy.startDate).getTime();
  const endMs = new Date(fy.endDate).getTime();
  if (ms >= startMs && ms <= endMs) return true;

  // If this is the earliest (baseline) fiscal year and no prior fiscal year exists before it,
  // any earlier legacy/initial record (<= fy.endDate) safely belongs to this baseline fiscal year.
  if (allFiscalYears && allFiscalYears.length > 0 && ms <= endMs) {
    const hasEarlier = allFiscalYears.some(
      other => Number(other.id) !== Number(fy.id) && new Date(other.startDate).getTime() < startMs
    );
    if (!hasEarlier) return true;
  }
  return false;
}

export function doesChequeBelongToFiscalYear(
  cheque: Cheque,
  fy: FiscalYear | null | undefined,
  allFiscalYears?: FiscalYear[]
): boolean {
  if (!fy || !fy.id) return true;
  if (Number(cheque.fiscalYearId) === Number(fy.id)) return true;
  if (Array.isArray(cheque.carriedFiscalYearIds) && cheque.carriedFiscalYearIds.includes(Number(fy.id))) {
    return true;
  }
  // Historical cheques without explicit fiscalYearId: check issue/due/settlement dates
  if (
    isDateInFiscalYear(cheque.issueDate, fy, allFiscalYears) ||
    isDateInFiscalYear(cheque.clearedDate, fy, allFiscalYears) ||
    isDateInFiscalYear(cheque.transferredDate, fy, allFiscalYears) ||
    isDateInFiscalYear(cheque.bounceDate, fy, allFiscalYears)
  ) {
    return true;
  }
  // Open/bounced cheque issued BEFORE this year's end still pending
  if ((cheque.status === 'pending' || cheque.status === 'bounced') && new Date(cheque.issueDate).getTime() <= new Date(fy.endDate).getTime()) {
    return fy.status === 'open';
  }
  return false;
}

/**
 * Ensures the active Jalali fiscal year (baseline 1405+) exists without altering any existing
 * business records or inventing phantom pre-1405 fiscal years.
 */
export async function ensureDefaultFiscalYears(): Promise<FiscalYear[]> {
  if (ensureFiscalYearsInFlight) {
    return ensureFiscalYearsInFlight;
  }

  ensureFiscalYearsInFlight = (async () => {
    let existing = await db.fiscalYears.toArray();
    const currentJalaliYear = Math.max(BASELINE_JALALI_YEAR, getYear(new Date()));

    if (existing.length === 0) {
      const bounds = getJalaliYearBounds(currentJalaliYear);
      const id = await db.fiscalYears.add({
        code: bounds.code,
        title: bounds.title,
        startDate: bounds.startDate,
        endDate: bounds.endDate,
        status: 'open',
        isDefault: true,
        createdAt: new Date()
      });
      const rec = await db.fiscalYears.get(id as number);
      existing = rec ? [rec] : [];
    } else {
      // Deduplicate identical open codes if a multi-device race ever inserted duplicates
      const byCode = new Map<string, FiscalYear[]>();
      for (const fy of existing) {
        const k = String(fy.code || '').trim();
        if (!byCode.has(k)) byCode.set(k, []);
        byCode.get(k)!.push(fy);
      }
      let removedAny = false;
      for (const group of byCode.values()) {
        if (group.length <= 1) continue;
        const sortedGroup = [...group].sort((a, b) => {
          if (a.status !== b.status) return a.status === 'closed' ? -1 : 1;
          return (a.id || 0) - (b.id || 0);
        });
        for (let i = 1; i < sortedGroup.length; i++) {
          const dup = sortedGroup[i];
          if (dup.status === 'open' && !dup.closingEntryId && !dup.openingEntryId && dup.id) {
            await db.fiscalYears.delete(dup.id).catch(() => {});
            removedAny = true;
          }
        }
      }
      if (removedAny) {
        existing = await db.fiscalYears.toArray();
      }
    }

    existing.sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());

    // Resolve active fiscal year cleanly
    const cachedId = getCachedActiveFiscalYearId();
    const settings = await db.settings.toCollection().first();
    const candidates = [
      cachedId ? existing.find(f => f.id === cachedId) : undefined,
      settings?.activeFiscalYearId ? existing.find(f => f.id === settings.activeFiscalYearId) : undefined,
      existing.find(f => f.isDefault && f.status === 'open'),
      existing.find(f => f.status === 'open' && isDateInFiscalYear(new Date(), f, existing)),
      existing.find(f => f.status === 'open'),
      existing[existing.length - 1]
    ];
    const resolved = candidates.find(Boolean);

    if (resolved?.id) {
      if (getCachedActiveFiscalYearId() !== resolved.id) {
        setCachedActiveFiscalYearId(resolved.id);
      }
      if (settings?.id && settings.activeFiscalYearId !== resolved.id) {
        await db.settings.update(settings.id, { activeFiscalYearId: resolved.id }).catch(() => {});
      }
    }

    return existing;
  })();

  try {
    return await ensureFiscalYearsInFlight;
  } finally {
    ensureFiscalYearsInFlight = null;
  }
}

export async function getAllFiscalYears(): Promise<FiscalYear[]> {
  const list = await db.fiscalYears.toArray();
  if (list.length === 0) {
    return ensureDefaultFiscalYears();
  }
  return list.sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
}

export async function getActiveFiscalYear(): Promise<FiscalYear | null> {
  const all = await getAllFiscalYears();
  if (all.length === 0) return null;
  const cachedId = getCachedActiveFiscalYearId();
  if (cachedId) {
    const match = all.find(f => f.id === cachedId);
    if (match) return match;
  }
  const settings = await db.settings.toCollection().first();
  if (settings?.activeFiscalYearId) {
    const match = all.find(f => f.id === settings.activeFiscalYearId);
    if (match) return match;
  }
  return all.find(f => f.isDefault && f.status === 'open') || all.find(f => f.status === 'open') || all[all.length - 1] || null;
}

export async function setActiveFiscalYear(fiscalYearId: number): Promise<FiscalYear> {
  const fy = await db.fiscalYears.get(fiscalYearId);
  if (!fy) throw new Error('سال مالی انتخاب‌شده یافت نشد.');

  const all = await db.fiscalYears.toArray();
  for (const item of all) {
    if (item.id && item.isDefault && item.id !== fy.id) {
      await db.fiscalYears.update(item.id, { isDefault: false });
    }
  }
  if (!fy.isDefault) {
    await db.fiscalYears.update(fy.id!, { isDefault: true });
  }

  const settings = await db.settings.toCollection().first();
  if (settings?.id) {
    await db.settings.update(settings.id, { activeFiscalYearId: fy.id });
  }

  setCachedActiveFiscalYearId(fy.id!);
  triggerServerDbSync(100);
  return { ...fy, isDefault: true };
}

export async function findFiscalYearForDate(date: Date | string | number): Promise<FiscalYear | null> {
  const list = await db.fiscalYears.toArray();
  if (list.length === 0) return null;
  const ms = new Date(date).getTime();
  if (!Number.isFinite(ms)) return null;
  return list.find(fy => {
    const s = new Date(fy.startDate).getTime();
    const e = new Date(fy.endDate).getTime();
    return ms >= s && ms <= e;
  }) || null;
}

/**
 * Prevents creating, modifying, or deleting operational/accounting records inside a closed fiscal year.
 */
export async function assertFiscalYearOpenForDate(date: Date | string | number, actionLabel?: string): Promise<FiscalYear | null> {
  const fy = await findFiscalYearForDate(date);
  if (fy && fy.status === 'closed') {
    const prefix = actionLabel ? `امکان ${actionLabel}` : 'امکان ثبت یا تغییر سند';
    throw new Error(`${prefix} در «${fy.title}» وجود ندارد؛ این سال مالی بسته شده و قطعی گردیده است.`);
  }
  return fy;
}

export async function assertActiveFiscalYearOpen(actionLabel?: string): Promise<FiscalYear | null> {
  const fy = await getActiveFiscalYear();
  if (fy && fy.status === 'closed') {
    const prefix = actionLabel ? `امکان ${actionLabel}` : 'امکان انجام عملیات جدید';
    throw new Error(`${prefix} در «${fy.title}» وجود ندارد؛ سال مالی انتخابی بسته شده است. لطفاً به سال مالی باز سوییچ کنید.`);
  }
  return fy;
}

export async function createFiscalYear(params: {
  jalaliYear?: number;
  code?: string;
  title?: string;
  startDate?: Date;
  endDate?: Date;
  setAsActive?: boolean;
}): Promise<FiscalYear> {
  const existing = await getAllFiscalYears();
  let code = (params.code || '').trim();
  let title = (params.title || '').trim();
  let startDate = params.startDate;
  let endDate = params.endDate;

  if (params.jalaliYear) {
    const bounds = getJalaliYearBounds(params.jalaliYear);
    if (!code) code = bounds.code;
    if (!title) title = bounds.title;
    if (!startDate) startDate = bounds.startDate;
    if (!endDate) endDate = bounds.endDate;
  }

  if (!code || !title || !startDate || !endDate) {
    throw new Error('لطفاً کد، عنوان و بازه تاریخ شروع و پایان سال مالی را کامل وارد کنید.');
  }

  const normalizedStart = startOfDay(new Date(startDate));
  const normalizedEnd = endOfDay(new Date(endDate));
  if (normalizedEnd.getTime() <= normalizedStart.getTime()) {
    throw new Error('تاریخ پایان سال مالی باید بعد از تاریخ شروع باشد.');
  }

  if (existing.some(f => f.code.trim() === code)) {
    throw new Error(`سال مالی با کد «${code}» قبلاً تعریف شده است.`);
  }

  const overlap = existing.find(f => {
    const fStart = new Date(f.startDate).getTime();
    const fEnd = new Date(f.endDate).getTime();
    return normalizedStart.getTime() <= fEnd && normalizedEnd.getTime() >= fStart;
  });
  if (overlap) {
    throw new Error(`بازه زمانی انتخاب‌شده با «${overlap.title}» تداخل دارد.`);
  }

  const id = await db.fiscalYears.add({
    code,
    title,
    startDate: normalizedStart,
    endDate: normalizedEnd,
    status: 'open',
    isDefault: Boolean(params.setAsActive),
    createdAt: new Date()
  });

  const created = (await db.fiscalYears.get(id as number))!;
  if (params.setAsActive) {
    await setActiveFiscalYear(created.id!);
  } else {
    triggerServerDbSync(100);
  }

  recordUserActivity({
    action: 'create',
    module: 'accounting',
    entityType: 'fiscal_year',
    entityId: created.id,
    referenceNumber: created.code,
    title: `تعریف ${created.title}`,
    details: `از ${formatJalali(created.startDate, 'yyyy/MM/dd')} تا ${formatJalali(created.endDate, 'yyyy/MM/dd')}`
  });

  return created;
}

/**
 * Computes exact bank & cashbox ending balances as of the end of a specific fiscal year
 * (or live balance if the fiscal year is currently open).
 */
export async function getTreasuryBalancesAsOfFiscalYear(fy: FiscalYear | null): Promise<{
  banks: Array<BankAccount & { periodBalance: number }>;
  cashBoxes: Array<CashBox & { periodBalance: number }>;
  totalBankBalance: number;
  totalCashBalance: number;
}> {
  const [allBanks, allCashBoxes, allTxs] = await Promise.all([
    db.bankAccounts.toArray(),
    db.cashBoxes.toArray(),
    db.financialTransactions.toArray()
  ]);

  if (!fy || fy.status === 'open') {
    const banks = allBanks.map(b => ({ ...b, periodBalance: toSafeMoney(b.balance) }));
    const cashBoxes = allCashBoxes.map(c => ({ ...c, periodBalance: toSafeMoney(c.balance) }));
    return {
      banks,
      cashBoxes,
      totalBankBalance: banks.reduce((s, b) => s + b.periodBalance, 0),
      totalCashBalance: cashBoxes.reduce((s, c) => s + c.periodBalance, 0)
    };
  }

  const endMs = new Date(fy.endDate).getTime();
  const postEndBankDelta = new Map<number, number>();
  const postEndCashDelta = new Map<number, number>();

  for (const tx of allTxs) {
    const txMs = new Date(tx.date).getTime();
    if (!Number.isFinite(txMs) || txMs <= endMs) continue;
    const amt = toSafeMoney(tx.amount);
    if (!amt) continue;
    if (tx.targetType === 'bank' && tx.targetId) {
      postEndBankDelta.set(tx.targetId, (postEndBankDelta.get(tx.targetId) || 0) + amt);
    }
    if (tx.sourceType === 'bank' && tx.sourceId) {
      postEndBankDelta.set(tx.sourceId, (postEndBankDelta.get(tx.sourceId) || 0) - amt);
    }
    if (tx.targetType === 'cashbox' && tx.targetId) {
      postEndCashDelta.set(tx.targetId, (postEndCashDelta.get(tx.targetId) || 0) + amt);
    }
    if (tx.sourceType === 'cashbox' && tx.sourceId) {
      postEndCashDelta.set(tx.sourceId, (postEndCashDelta.get(tx.sourceId) || 0) - amt);
    }
  }

  const banks = allBanks
    .filter(b => new Date(b.createdAt).getTime() <= endMs)
    .map(b => {
      const periodBalance = Math.round(toSafeMoney(b.balance) - (postEndBankDelta.get(b.id!) || 0));
      return { ...b, periodBalance };
    });

  const cashBoxes = allCashBoxes
    .filter(c => new Date(c.createdAt).getTime() <= endMs)
    .map(c => {
      const periodBalance = Math.round(toSafeMoney(c.balance) - (postEndCashDelta.get(c.id!) || 0));
      return { ...c, periodBalance };
    });

  return {
    banks,
    cashBoxes,
    totalBankBalance: banks.reduce((s, b) => s + b.periodBalance, 0),
    totalCashBalance: cashBoxes.reduce((s, c) => s + c.periodBalance, 0)
  };
}

export interface FiscalYearSummaryStats {
  ordersCount: number;
  salesTotal: number;
  expensesCount: number;
  expensesTotal: number;
  salaryCount: number;
  salaryTotal: number;
  journalsCount: number;
  pendingChequesCount: number;
  bouncedChequesCount: number;
}

export async function getFiscalYearOperationalSummary(fy: FiscalYear): Promise<FiscalYearSummaryStats> {
  const [orders, expenses, salaries, journals, cheques, allFiscalYears] = await Promise.all([
    db.orders.toArray(),
    db.expenses.toArray(),
    db.salaryPayments.toArray(),
    db.journalEntries.toArray(),
    db.cheques.toArray(),
    getAllFiscalYears()
  ]);

  const fyOrders = orders.filter(o => o.status !== 'cancelled' && isDateInFiscalYear(o.createdAt, fy, allFiscalYears));
  const fyExpenses = expenses.filter(e => isDateInFiscalYear(e.date, fy, allFiscalYears));
  const fySalaries = salaries.filter(s => isDateInFiscalYear(s.paymentDate, fy, allFiscalYears));
  const fyJournals = journals.filter(j =>
    j.fiscalYearId !== undefined && j.fiscalYearId !== null
      ? Number(j.fiscalYearId) === Number(fy.id)
      : isDateInFiscalYear(j.date, fy, allFiscalYears)
  );
  const fyCheques = cheques.filter(ch => doesChequeBelongToFiscalYear(ch, fy, allFiscalYears));

  return {
    ordersCount: fyOrders.length,
    salesTotal: fyOrders.reduce((s, o) => s + posToAccountingAmount(o.total || 0, o.currencyUnit), 0),
    expensesCount: fyExpenses.length,
    expensesTotal: fyExpenses.reduce((s, e) => s + toSafeMoney(e.amount), 0),
    salaryCount: fySalaries.length,
    salaryTotal: fySalaries.reduce((s, x) => s + toSafeMoney(x.totalPaid), 0),
    journalsCount: fyJournals.length,
    pendingChequesCount: fyCheques.filter(c => c.status === 'pending').length,
    bouncedChequesCount: fyCheques.filter(c => c.status === 'bounced').length
  };
}

export interface FiscalYearCloseOverrides {
  closingEndDate?: Date;
  nextStartDate?: Date;
  nextEndDate?: Date;
  nextCode?: string;
  nextTitle?: string;
}

export interface FiscalYearClosePreview {
  fiscalYear: FiscalYear;
  closingEndDate: Date;
  nextFiscalYearDraft: {
    existingId?: number;
    code: string;
    title: string;
    startDate: Date;
    endDate: Date;
  };
  readiness: {
    canClose: boolean;
    syncedHistoricalCount: number;
    unbalancedEntriesCount: number;
    draftEntriesCount: number;
    totalJournalCount: number;
    warnings: string[];
    errors: string[];
  };
  temporarySummary: {
    totalRevenue: number;
    totalDiscounts: number;
    totalCogs: number;
    totalOperatingExpenses: number;
    nonOperatingNet: number;
    netProfitOrLoss: number;
  };
  profitClosingLines: JournalEntryLine[];
  closingEntryLines: JournalEntryLine[];
  openingEntryLines: JournalEntryLine[];
  permanentTotals: {
    assetsTotal: number;
    liabilitiesTotal: number;
    equityTotal: number;
    totalClosingDebit: number;
    totalClosingCredit: number;
    isBalanced: boolean;
  };
  chequesToCarryForward: Cheque[];
}

function getEntriesForFiscalYear(entries: JournalEntry[], fy: FiscalYear, allFiscalYears?: FiscalYear[]): JournalEntry[] {
  const hasAnyExplicitOpeningOrTagged = entries.some(e => Number(e.fiscalYearId) === Number(fy.id));
  return entries.filter(e => {
    if (e.fiscalYearId !== undefined && e.fiscalYearId !== null) {
      return Number(e.fiscalYearId) === Number(fy.id);
    }
    if (hasAnyExplicitOpeningOrTagged && (e.entryNature === 'closing' || e.entryNature === 'opening' || e.entryNature === 'profit_closing')) {
      return false;
    }
    return isDateInFiscalYear(e.date, fy, allFiscalYears);
  });
}

export async function previewFiscalYearClose(
  fiscalYearId: number,
  overrides?: FiscalYearCloseOverrides
): Promise<FiscalYearClosePreview> {
  const fy = await db.fiscalYears.get(fiscalYearId);
  if (!fy) throw new Error('سال مالی مورد نظر یافت نشد.');
  if (fy.status === 'closed') {
    throw new Error(`«${fy.title}» قبلاً بسته شده است.`);
  }

  // 1. Ensure all operational events are journalized first
  const syncRes = await syncHistoricalJournalEntries();

  const [accounts, allEntries, allCheques, allFiscalYears] = await Promise.all([
    db.chartOfAccounts.toArray(),
    db.journalEntries.toArray(),
    db.cheques.toArray(),
    getAllFiscalYears()
  ]);

  const effectiveClosingEndDate = overrides?.closingEndDate
    ? endOfDay(new Date(overrides.closingEndDate))
    : endOfDay(new Date(fy.endDate));
  const closingEndMs = effectiveClosingEndDate.getTime();
  const fyStartMs = startOfDay(new Date(fy.startDate)).getTime();

  const accountNameMap = new Map<string, string>();
  accounts.forEach(a => accountNameMap.set(a.code, a.name));

  // Target entries in this fiscal year (excluding any stale closing/profit_closing if partially present)
  const rawFyEntries = getEntriesForFiscalYear(allEntries, fy, allFiscalYears).filter(
    e => e.entryNature !== 'closing' && e.entryNature !== 'profit_closing'
  );
  const laterEntriesInFy = rawFyEntries.filter(e => new Date(e.date).getTime() > closingEndMs);
  const fyEntries = rawFyEntries.filter(e => new Date(e.date).getTime() <= closingEndMs);

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!Number.isFinite(closingEndMs) || closingEndMs < fyStartMs) {
    errors.push('تاریخ بستن سال مالی نمی‌تواند قبل از تاریخ شروع آن باشد.');
  }

  if (laterEntriesInFy.length > 0) {
    errors.push(
      `${laterEntriesInFy.length.toLocaleString('fa-IR')} سند حسابداری بعد از تاریخ بستن انتخابی (${formatJalali(effectiveClosingEndDate, 'yyyy/MM/dd')}) در این سال ثبت شده است. لطفاً تاریخ بستن را مساوی یا بعد از آخرین سند انتخاب کنید.`
    );
  }

  const unbalancedEntries = fyEntries.filter(e => Math.abs((e.totalDebit || 0) - (e.totalCredit || 0)) > 1);
  const draftEntries = fyEntries.filter(e => e.status === 'draft');

  if (unbalancedEntries.length > 0) {
    errors.push(`${unbalancedEntries.length.toLocaleString('fa-IR')} سند حسابداری نامتوازن در این سال مالی وجود دارد. لطفاً پیش از بستن سال آن‌ها را تراز کنید.`);
  }
  if (draftEntries.length > 0) {
    warnings.push(`${draftEntries.length.toLocaleString('fa-IR')} سند پیش‌نویس (غیرقطعی) در این سال مالی وجود دارد و در محاسبات تراز لحاظ شده است.`);
  }

  // 2. Aggregate balances by (accountCode, detailName)
  interface Bucket {
    accountCode: string;
    accountName: string;
    detailId?: string | number;
    detailName?: string;
    debit: number;
    credit: number;
  }

  const buckets = new Map<string, Bucket>();
  const addLineToBuckets = (line: JournalEntryLine) => {
    const detailKey = (line.detailName || '').trim();
    const key = `${line.accountCode}::${detailKey}`;
    const existing = buckets.get(key) || {
      accountCode: line.accountCode,
      accountName: accountNameMap.get(line.accountCode) || line.accountName || line.accountCode,
      detailId: line.detailId,
      detailName: detailKey || undefined,
      debit: 0,
      credit: 0
    };
    existing.debit += toSafeMoney(line.debit);
    existing.credit += toSafeMoney(line.credit);
    buckets.set(key, existing);
  };

  for (const entry of fyEntries) {
    for (const line of entry.lines || []) {
      addLineToBuckets(line);
    }
  }

  // 3. Temporary accounts (5xxx, 6xxx, 7xxx, 8xxx) -> Close to 4102 -> 4101
  let totalRevenue = 0;
  let totalDiscounts = 0;
  let totalCogs = 0;
  let totalOperatingExpenses = 0;
  let nonOperatingIncome = 0;
  let nonOperatingExpenses = 0;

  const profitClosingLines: JournalEntryLine[] = [];
  let tempClosingDebitSum = 0;
  let tempClosingCreditSum = 0;

  const sortedTempBuckets = Array.from(buckets.values())
    .filter(b => /^[5678]/.test(b.accountCode))
    .sort((a, b) => a.accountCode.localeCompare(b.accountCode, undefined, { numeric: true }));

  for (const b of sortedTempBuckets) {
    const net = b.debit - b.credit; // >0 debtor (expense/discount), <0 creditor (revenue)
    if (b.accountCode.startsWith('5001')) totalRevenue += Math.max(0, -net);
    else if (b.accountCode.startsWith('5002')) totalDiscounts += Math.max(0, net);
    else if (b.accountCode.startsWith('6')) totalCogs += Math.max(0, net);
    else if (b.accountCode.startsWith('7')) totalOperatingExpenses += Math.max(0, net);
    else if (b.accountCode.startsWith('8001')) nonOperatingIncome += Math.max(0, -net);
    else if (b.accountCode.startsWith('8002')) nonOperatingExpenses += Math.max(0, net);

    if (net === 0) continue;

    if (net < 0) {
      // Credit-balance revenue closed by debiting
      const amt = Math.abs(net);
      profitClosingLines.push({
        accountCode: b.accountCode,
        accountName: b.accountName,
        debit: amt,
        credit: 0,
        detailId: b.detailId,
        detailName: b.detailName,
        description: `بستن حساب موقت ${b.accountName}${b.detailName ? ` (${b.detailName})` : ''} در پایان ${fy.title}`
      });
      tempClosingDebitSum += amt;
    } else {
      // Debit-balance expense/COGS/discount closed by crediting
      profitClosingLines.push({
        accountCode: b.accountCode,
        accountName: b.accountName,
        debit: 0,
        credit: net,
        detailId: b.detailId,
        detailName: b.detailName,
        description: `بستن حساب موقت ${b.accountName}${b.detailName ? ` (${b.detailName})` : ''} در پایان ${fy.title}`
      });
      tempClosingCreditSum += net;
    }
  }

  // Net Profit = Closing Debits (revenues) - Closing Credits (expenses)
  const netProfitOrLoss = tempClosingDebitSum - tempClosingCreditSum;
  const account4102Name = accountNameMap.get('4102') || 'سود (زیان) جاری دوره مالی';
  const account4101Name = accountNameMap.get('4101') || 'سود (زیان) انباشته سنواتی';

  if (netProfitOrLoss !== 0) {
    const absNet = Math.abs(netProfitOrLoss);
    if (netProfitOrLoss > 0) {
      // Profit: Credit 4102 (summary), then Debit 4102 and Credit 4101 (retained earnings)
      profitClosingLines.push({
        accountCode: '4102',
        accountName: account4102Name,
        debit: 0,
        credit: absNet,
        description: `شناسایی سود خالص ${fy.title} در حساب خلاصه سود و زیان`
      });
      profitClosingLines.push({
        accountCode: '4102',
        accountName: account4102Name,
        debit: absNet,
        credit: 0,
        description: `بستن سود جاری دوره و انتقال به سود انباشته سنواتی`
      });
      profitClosingLines.push({
        accountCode: '4101',
        accountName: account4101Name,
        debit: 0,
        credit: absNet,
        description: `انتقال سود خالص ${fy.title} به سود (زیان) انباشته`
      });
    } else {
      // Loss: Debit 4102, then Credit 4102 and Debit 4101
      profitClosingLines.push({
        accountCode: '4102',
        accountName: account4102Name,
        debit: absNet,
        credit: 0,
        description: `شناسایی زیان خالص ${fy.title} در حساب خلاصه سود و زیان`
      });
      profitClosingLines.push({
        accountCode: '4102',
        accountName: account4102Name,
        debit: 0,
        credit: absNet,
        description: `بستن زیان جاری دوره و انتقال به سود و زیان انباشته سنواتی`
      });
      profitClosingLines.push({
        accountCode: '4101',
        accountName: account4101Name,
        debit: absNet,
        credit: 0,
        description: `انتقال زیان خالص ${fy.title} به سود (زیان) انباشته`
      });
    }
  }

  // Apply profit_closing effect onto permanent buckets so closing/opening reflect retained earnings accurately
  for (const pl of profitClosingLines) {
    if (/^[1234]/.test(pl.accountCode)) {
      addLineToBuckets(pl);
    }
  }

  // 4. Permanent accounts (1xxx, 2xxx, 3xxx, 4xxx) -> Closing Entry & Next Year Opening Entry
  const closingEntryLines: JournalEntryLine[] = [];
  const openingEntryLines: JournalEntryLine[] = [];

  let assetsTotal = 0;
  let liabilitiesTotal = 0;
  let equityTotal = 0;
  let totalClosingDebit = 0;
  let totalClosingCredit = 0;

  const sortedPermBuckets = Array.from(buckets.values())
    .filter(b => /^[1234]/.test(b.accountCode))
    .sort((a, b) => a.accountCode.localeCompare(b.accountCode, undefined, { numeric: true }));

  for (const b of sortedPermBuckets) {
    const net = b.debit - b.credit;
    if (net === 0) continue;

    if (b.accountCode.startsWith('1') || b.accountCode.startsWith('2')) {
      assetsTotal += net;
    } else if (b.accountCode.startsWith('3')) {
      liabilitiesTotal += -net;
    } else if (b.accountCode.startsWith('4')) {
      equityTotal += -net;
    }

    const detailLabel = b.detailName ? ` - ${b.detailName}` : '';

    if (net > 0) {
      // Closing: Credit | Opening: Debit
      closingEntryLines.push({
        accountCode: b.accountCode,
        accountName: b.accountName,
        debit: 0,
        credit: net,
        detailId: b.detailId,
        detailName: b.detailName,
        description: `بستن مانده حساب دائمی ${b.accountName}${detailLabel}`
      });
      openingEntryLines.push({
        accountCode: b.accountCode,
        accountName: b.accountName,
        debit: net,
        credit: 0,
        detailId: b.detailId,
        detailName: b.detailName,
        description: `نقل مانده افتتاحیه از ${fy.title}: ${b.accountName}${detailLabel}`
      });
      totalClosingCredit += net;
    } else {
      const absAmt = Math.abs(net);
      // Closing: Debit | Opening: Credit
      closingEntryLines.push({
        accountCode: b.accountCode,
        accountName: b.accountName,
        debit: absAmt,
        credit: 0,
        detailId: b.detailId,
        detailName: b.detailName,
        description: `بستن مانده حساب دائمی ${b.accountName}${detailLabel}`
      });
      openingEntryLines.push({
        accountCode: b.accountCode,
        accountName: b.accountName,
        debit: 0,
        credit: absAmt,
        detailId: b.detailId,
        detailName: b.detailName,
        description: `نقل مانده افتتاحیه از ${fy.title}: ${b.accountName}${detailLabel}`
      });
      totalClosingDebit += absAmt;
    }
  }

  const isBalanced = Math.abs(totalClosingDebit - totalClosingCredit) <= 1;
  if (!isBalanced) {
    errors.push(`تراز اختتامیه نامتوازن است (اختلاف بدهکار و بستانکار: ${Math.abs(totalClosingDebit - totalClosingCredit).toLocaleString('fa-IR')}).`);
  }

  // 5. Cheques to carry forward into Next Fiscal Year (pending & bounced)
  const chequesToCarryForward = allCheques.filter(
    ch => (ch.status === 'pending' || ch.status === 'bounced') && doesChequeBelongToFiscalYear(ch, fy, allFiscalYears)
  );
  if (chequesToCarryForward.length > 0) {
    warnings.push(`${chequesToCarryForward.length.toLocaleString('fa-IR')} فقره چک در جریان وصول / برگشتی به سال مالی بعد منتقل خواهد شد.`);
  }

  // 6. Determine Next Fiscal Year (supports custom closingEndDate and custom nextStartDate / nextEndDate)
  const nextFyExisting = allFiscalYears.find(
    other => other.id !== fy.id && new Date(other.startDate).getTime() > new Date(fy.endDate).getTime()
  );
  const currYearNum = Number(fy.code) || getYear(new Date(fy.startDate));
  const defaultNextStart = startOfDay(addDays(effectiveClosingEndDate, 1));
  const nextStartJalaliYear = getYear(defaultNextStart);
  const nextBounds = getJalaliYearBounds(
    defaultNextStart.getTime() === startOfYear(defaultNextStart).getTime()
      ? nextStartJalaliYear
      : currYearNum + 1
  );

  const resolvedNextStart = overrides?.nextStartDate
    ? startOfDay(new Date(overrides.nextStartDate))
    : nextFyExisting && !overrides?.closingEndDate
    ? startOfDay(new Date(nextFyExisting.startDate))
    : defaultNextStart;

  const resolvedNextEnd = overrides?.nextEndDate
    ? endOfDay(new Date(overrides.nextEndDate))
    : nextFyExisting && !overrides?.closingEndDate
    ? endOfDay(new Date(nextFyExisting.endDate))
    : endOfDay(endOfYear(resolvedNextStart));

  const resolvedCode =
    overrides?.nextCode?.trim() ||
    nextFyExisting?.code ||
    String(getYear(resolvedNextStart)) ||
    nextBounds.code;

  const resolvedTitle =
    overrides?.nextTitle?.trim() ||
    nextFyExisting?.title ||
    `سال مالی ${Number(resolvedCode) ? Number(resolvedCode).toLocaleString('fa-IR', { useGrouping: false }) : resolvedCode}`;

  if (resolvedNextStart.getTime() <= closingEndMs) {
    errors.push('تاریخ شروع سال مالی جدید باید حداقل یک روز بعد از تاریخ بستن سال مالی فعلی باشد.');
  }
  if (resolvedNextEnd.getTime() <= resolvedNextStart.getTime()) {
    errors.push('تاریخ پایان سال مالی جدید باید بعد از تاریخ شروع آن باشد.');
  }
  if (!resolvedCode || !resolvedTitle) {
    errors.push('کد و عنوان سال مالی جدید نمی‌تواند خالی باشد.');
  }

  const nextFiscalYearDraft = {
    existingId: nextFyExisting?.id,
    code: resolvedCode,
    title: resolvedTitle,
    startDate: resolvedNextStart,
    endDate: resolvedNextEnd
  };

  return {
    fiscalYear: fy,
    closingEndDate: effectiveClosingEndDate,
    nextFiscalYearDraft,
    readiness: {
      canClose: errors.length === 0,
      syncedHistoricalCount: syncRes.generatedCount,
      unbalancedEntriesCount: unbalancedEntries.length,
      draftEntriesCount: draftEntries.length,
      totalJournalCount: fyEntries.length,
      warnings,
      errors
    },
    temporarySummary: {
      totalRevenue,
      totalDiscounts,
      totalCogs,
      totalOperatingExpenses,
      nonOperatingNet: nonOperatingIncome - nonOperatingExpenses,
      netProfitOrLoss
    },
    profitClosingLines,
    closingEntryLines,
    openingEntryLines,
    permanentTotals: {
      assetsTotal,
      liabilitiesTotal,
      equityTotal,
      totalClosingDebit,
      totalClosingCredit,
      isBalanced
    },
    chequesToCarryForward
  };
}

export async function executeFiscalYearClose(params: {
  fiscalYearId: number;
  closedBy?: string;
  closingNotes?: string;
  switchToNextYear?: boolean;
  closingEndDate?: Date;
  nextStartDate?: Date;
  nextEndDate?: Date;
  nextCode?: string;
  nextTitle?: string;
}): Promise<{
  closedYear: FiscalYear;
  nextYear: FiscalYear;
  profitClosingEntryId?: number;
  closingEntryId?: number;
  openingEntryId?: number;
  chequesCarriedCount: number;
}> {
  const preview = await previewFiscalYearClose(params.fiscalYearId, {
    closingEndDate: params.closingEndDate,
    nextStartDate: params.nextStartDate,
    nextEndDate: params.nextEndDate,
    nextCode: params.nextCode,
    nextTitle: params.nextTitle
  });
  if (!preview.readiness.canClose) {
    throw new Error(preview.readiness.errors[0] || 'شرایط بستن سال مالی تکمیل نیست.');
  }

  const fy = preview.fiscalYear;
  const effectiveEndDate = preview.closingEndDate;
  const closedBy = params.closedBy || 'مدیر مالی';
  let profitClosingEntryId: number | undefined;
  let closingEntryId: number | undefined;
  let openingEntryId: number | undefined;

  // 1. Ensure next fiscal year exists with chosen start/end/code/title
  let nextYear: FiscalYear;
  if (preview.nextFiscalYearDraft.existingId) {
    await db.fiscalYears.update(preview.nextFiscalYearDraft.existingId, {
      code: preview.nextFiscalYearDraft.code,
      title: preview.nextFiscalYearDraft.title,
      startDate: preview.nextFiscalYearDraft.startDate,
      endDate: preview.nextFiscalYearDraft.endDate
    });
    const found = await db.fiscalYears.get(preview.nextFiscalYearDraft.existingId);
    if (!found) throw new Error('سال مالی بعدی یافت نشد.');
    nextYear = found;
  } else {
    const newId = await db.fiscalYears.add({
      code: preview.nextFiscalYearDraft.code,
      title: preview.nextFiscalYearDraft.title,
      startDate: preview.nextFiscalYearDraft.startDate,
      endDate: preview.nextFiscalYearDraft.endDate,
      status: 'open',
      isDefault: false,
      createdAt: new Date()
    });
    nextYear = (await db.fiscalYears.get(newId as number))!;
  }

  // 2. Issue Temporary Accounts Closing Voucher (profit_closing) at chosen closingEndDate
  if (preview.profitClosingLines.length >= 2) {
    const entryNum1 = await getNextJournalEntryNumber();
    const totalD1 = preview.profitClosingLines.reduce((s, l) => s + (l.debit || 0), 0);
    const totalC1 = preview.profitClosingLines.reduce((s, l) => s + (l.credit || 0), 0);
    profitClosingEntryId = (await db.journalEntries.add({
      entryNumber: entryNum1,
      date: new Date(effectiveEndDate),
      description: `سند بستن حساب‌های موقت (درآمد و هزینه) و انتقال سود و زیان ${fy.title}`,
      status: 'permanent',
      referenceType: 'closing',
      referenceId: fy.id,
      fiscalYearId: fy.id,
      entryNature: 'profit_closing',
      createdBy: closedBy,
      totalDebit: totalD1,
      totalCredit: totalC1,
      lines: preview.profitClosingLines.map((l, idx) => ({ ...l, id: `pclose_${fy.id}_${idx}` })),
      createdAt: new Date()
    })) as number;
  }

  // 3. Issue Permanent Closing Voucher (سند اختتامیه) at chosen closingEndDate
  if (preview.closingEntryLines.length >= 2) {
    const entryNum2 = await getNextJournalEntryNumber();
    const totalD2 = preview.closingEntryLines.reduce((s, l) => s + (l.debit || 0), 0);
    const totalC2 = preview.closingEntryLines.reduce((s, l) => s + (l.credit || 0), 0);
    closingEntryId = (await db.journalEntries.add({
      entryNumber: entryNum2,
      date: new Date(effectiveEndDate),
      description: `سند اختتامیه رسمی پایان ${fy.title}`,
      status: 'permanent',
      referenceType: 'closing',
      referenceId: fy.id,
      fiscalYearId: fy.id,
      entryNature: 'closing',
      createdBy: closedBy,
      totalDebit: totalD2,
      totalCredit: totalC2,
      lines: preview.closingEntryLines.map((l, idx) => ({ ...l, id: `close_${fy.id}_${idx}` })),
      createdAt: new Date()
    })) as number;
  }

  // 4. Issue Next Year Opening Voucher (سند افتتاحیه) at nextYear.startDate
  // Clean any prior auto-generated opening entry on nextYear first
  const priorAutoOpenings = await db.journalEntries
    .filter(j => Number(j.fiscalYearId) === Number(nextYear.id) && j.entryNature === 'opening' && j.referenceType === 'opening')
    .toArray();
  for (const oldOpen of priorAutoOpenings) {
    if (oldOpen.id) await db.journalEntries.delete(oldOpen.id);
  }

  if (preview.openingEntryLines.length >= 2) {
    const entryNum3 = await getNextJournalEntryNumber();
    const totalD3 = preview.openingEntryLines.reduce((s, l) => s + (l.debit || 0), 0);
    const totalC3 = preview.openingEntryLines.reduce((s, l) => s + (l.credit || 0), 0);
    openingEntryId = (await db.journalEntries.add({
      entryNumber: entryNum3,
      date: new Date(nextYear.startDate),
      description: `سند افتتاحیه رسمی ابتدای ${nextYear.title} (نقل از ${fy.title})`,
      status: 'permanent',
      referenceType: 'opening',
      referenceId: nextYear.id,
      fiscalYearId: nextYear.id,
      entryNature: 'opening',
      createdBy: closedBy,
      totalDebit: totalD3,
      totalCredit: totalC3,
      lines: preview.openingEntryLines.map((l, idx) => ({ ...l, id: `open_${nextYear.id}_${idx}` })),
      createdAt: new Date()
    })) as number;
  }

  // 5. Carry forward pending & bounced cheques into nextYear
  for (const ch of preview.chequesToCarryForward) {
    if (!ch.id) continue;
    const prevCarried = Array.isArray(ch.carriedFiscalYearIds) ? ch.carriedFiscalYearIds : [];
    const nextCarried = prevCarried.includes(nextYear.id!) ? prevCarried : [...prevCarried, nextYear.id!];
    await db.cheques.update(ch.id, {
      fiscalYearId: ch.fiscalYearId || fy.id,
      carriedFiscalYearIds: nextCarried
    });
  }

  // 6. Lock current fiscal year as closed (updating its effective endDate cleanly so dates never overlap)
  await db.fiscalYears.update(fy.id!, {
    endDate: effectiveEndDate,
    status: 'closed',
    profitClosingEntryId,
    closingEntryId,
    openingEntryId,
    netProfitOrLoss: preview.temporarySummary.netProfitOrLoss,
    chequesCarriedCount: preview.chequesToCarryForward.length,
    closedAt: new Date(),
    closedBy,
    closingNotes: params.closingNotes?.trim() || undefined
  });

  if (openingEntryId) {
    await db.fiscalYears.update(nextYear.id!, { openingEntryId });
  }

  if (params.switchToNextYear !== false) {
    await setActiveFiscalYear(nextYear.id!);
  }

  const closedYear = (await db.fiscalYears.get(fy.id!))!;
  const updatedNextYear = (await db.fiscalYears.get(nextYear.id!))!;

  recordUserActivity({
    action: 'approve',
    module: 'accounting',
    entityType: 'fiscal_year',
    entityId: fy.id,
    referenceNumber: fy.code,
    title: `بستن قطعی ${fy.title} و افتتاح ${nextYear.title}`,
    amount: Math.abs(preview.temporarySummary.netProfitOrLoss),
    details: `${preview.chequesToCarryForward.length} چک منتقل شد`
  });

  triggerServerDbSync(100);

  return {
    closedYear,
    nextYear: updatedNextYear,
    profitClosingEntryId,
    closingEntryId,
    openingEntryId,
    chequesCarriedCount: preview.chequesToCarryForward.length
  };
}

export async function reopenClosedFiscalYear(fiscalYearId: number): Promise<FiscalYear> {
  const fy = await db.fiscalYears.get(fiscalYearId);
  if (!fy) throw new Error('سال مالی مورد نظر یافت نشد.');
  if (fy.status !== 'closed') {
    throw new Error('این سال مالی در حال حاضر باز است.');
  }

  // Remove auto-generated closing/opening entries
  if (fy.profitClosingEntryId) {
    await db.journalEntries.delete(fy.profitClosingEntryId).catch(() => {});
  }
  if (fy.closingEntryId) {
    await db.journalEntries.delete(fy.closingEntryId).catch(() => {});
  }
  if (fy.openingEntryId) {
    await db.journalEntries.delete(fy.openingEntryId).catch(() => {});
  }

  // Also clear any leftover auto-entries tagged closing/profit_closing for this fy
  const extraClosing = await db.journalEntries
    .filter(e => Number(e.fiscalYearId) === Number(fy.id) && (e.entryNature === 'closing' || e.entryNature === 'profit_closing'))
    .toArray();
  for (const e of extraClosing) {
    if (e.id) await db.journalEntries.delete(e.id);
  }

  await db.fiscalYears.update(fy.id!, {
    status: 'open',
    profitClosingEntryId: undefined,
    closingEntryId: undefined,
    openingEntryId: undefined,
    closedAt: undefined,
    closedBy: undefined
  });

  const reopened = (await db.fiscalYears.get(fy.id!))!;

  recordUserActivity({
    action: 'update',
    module: 'accounting',
    entityType: 'fiscal_year',
    entityId: fy.id,
    referenceNumber: fy.code,
    title: `بازگشایی مجدد ${fy.title}`
  });

  triggerServerDbSync(100);
  return reopened;
}

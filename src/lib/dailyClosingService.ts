import {
  db,
  BankAccount,
  CashBox,
  DailyClosing,
  DailyClosingBankItem,
  DailyClosingCashBoxItem,
  Expense,
  FinancialTransaction,
  Order,
  SalaryPayment,
} from './db';
import { format as formatJalali } from 'date-fns-jalali';
import { posToAccountingAmount, toSafeMoney } from './utils';
import { nextUniqueSyncId, pushLocalDbToServer, triggerServerDbSync } from './serverSync';
import { assertFiscalYearOpenForDate, findFiscalYearForDate } from './fiscalYearService';
import { recordUserActivity } from './activityLogger';

export interface DailyRegisterSummary {
  dateKey: string;
  jalaliDate: string;
  date: Date;
  ordersCount: number;
  cancelledOrdersCount: number;
  grossSalesTotal: number;
  totalCardSales: number;
  totalCashSales: number;
  totalOtherInflowsBank: number;
  totalBankOutflows: number;
  totalBankDayNet: number;
  totalCashOtherInflows: number;
  totalCashExpenses: number;
  totalCashSalaries: number;
  totalCashOtherOutflows: number;
  totalCashOutflows: number;
  netCashDayChange: number;
  combinedCardAndCashSales: number;
  combinedTreasuryDayNet: number;
  totalBankEndBalances: number;
  totalBankLiveBalances: number;
  totalCashEndBalances: number;
  totalCashLiveBalances: number;
  combinedBankAndCashBalances: number;
  combinedLiveBalances: number;
  walletSalesTotal: number;
  creditSalesTotal: number;
  chequeSalesTotal: number;
  snappfoodSalesTotal: number;
  ledgerOpeningCash: number;
  suggestedOpeningCash: number;
  bankBreakdown: DailyClosingBankItem[];
  cashBoxBreakdown: DailyClosingCashBoxItem[];
  existingClosing: DailyClosing | null;
  previousClosedClosing: DailyClosing | null;
}

export function toLocalDateKey(rawDate: Date | string | number): string {
  const d = new Date(rawDate);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function toLocalNoonDate(rawDate: Date | string | number): Date {
  const d = new Date(rawDate);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0);
  }
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0, 0);
}

export function getLocalDayBounds(rawDate: Date | string | number): {
  start: Date;
  end: Date;
  startMs: number;
  endMs: number;
  noonDate: Date;
  dateKey: string;
  jalaliDate: string;
} {
  const noonDate = toLocalNoonDate(rawDate);
  const start = new Date(noonDate.getFullYear(), noonDate.getMonth(), noonDate.getDate(), 0, 0, 0, 0);
  const end = new Date(noonDate.getFullYear(), noonDate.getMonth(), noonDate.getDate(), 23, 59, 59, 999);
  return {
    start,
    end,
    startMs: start.getTime(),
    endMs: end.getTime(),
    noonDate,
    dateKey: toLocalDateKey(noonDate),
    jalaliDate: formatJalaliDateStr(noonDate),
  };
}

export function formatJalaliDateStr(rawDate: Date | string | number): string {
  try {
    return formatJalali(toLocalNoonDate(rawDate), 'yyyy/MM/dd');
  } catch {
    return toLocalDateKey(rawDate);
  }
}

export function dateKeyToLocalDate(dateKey: string): Date {
  const parts = String(dateKey || '').split('-').map(Number);
  if (parts.length === 3 && parts.every(n => Number.isFinite(n))) {
    return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0, 0);
  }
  return toLocalNoonDate(new Date());
}

function getTxAmountSignedForTarget(tx: FinancialTransaction): number {
  const amt = toSafeMoney(tx.amount);
  return amt;
}

export interface ComputeDailyRegisterInput {
  targetDate: Date | string | number;
  orders: Order[];
  expenses: Expense[];
  salaryPayments: SalaryPayment[];
  bankAccounts: BankAccount[];
  cashBoxes: CashBox[];
  financialTransactions: FinancialTransaction[];
  existingClosing?: DailyClosing | null;
  previousClosedClosing?: DailyClosing | null;
}

/**
 * Pure calculation engine for daily register closing, per-bank card POS reconciliation,
 * cashbox flow, historical end-of-day treasury balances, and combined card + cashbox totals.
 */
export function computeDailyRegisterSummaryFromData(input: ComputeDailyRegisterInput): DailyRegisterSummary {
  const {
    targetDate,
    orders,
    expenses,
    salaryPayments,
    bankAccounts,
    cashBoxes,
    financialTransactions,
    existingClosing = null,
    previousClosedClosing = null,
  } = input;

  const { startMs, endMs, noonDate, dateKey, jalaliDate } = getLocalDayBounds(targetDate);

  // Resolve default bank & cashbox matching processOrderPayment fallback rules
  const defaultBank =
    bankAccounts.find(b => b.isActive && b.isDefaultPos) ||
    bankAccounts.find(b => b.isActive) ||
    bankAccounts[0];
  const defaultBankId = defaultBank?.id ?? -1;

  const defaultCashBox =
    cashBoxes.find(c => c.isActive && c.isDefault) ||
    cashBoxes.find(c => c.isActive) ||
    cashBoxes[0];
  const defaultCashBoxId = defaultCashBox?.id ?? -1;

  // Map bank/cash targets recorded in financialTransactions for POS orders so card splits always land on the true credited bank
  const orderBankTxTargetMap = new Map<number, number>();
  const orderCashTxTargetMap = new Map<number, number>();
  const postDayBankDelta = new Map<number, number>();
  const postDayCashDelta = new Map<number, number>();

  for (const tx of financialTransactions) {
    const amt = getTxAmountSignedForTarget(tx);
    if (tx.orderId && tx.type === 'income_sale') {
      if (tx.targetType === 'bank' && tx.targetId && !orderBankTxTargetMap.has(tx.orderId)) {
        orderBankTxTargetMap.set(tx.orderId, tx.targetId);
      }
      if (tx.targetType === 'cashbox' && tx.targetId && !orderCashTxTargetMap.has(tx.orderId)) {
        orderCashTxTargetMap.set(tx.orderId, tx.targetId);
      }
    }

    const txMs = new Date(tx.date || tx.createdAt).getTime();
    if (!Number.isFinite(txMs) || txMs <= endMs) continue;

    if (tx.targetType === 'bank' && tx.targetId) {
      postDayBankDelta.set(tx.targetId, toSafeMoney((postDayBankDelta.get(tx.targetId) || 0) + amt));
    }
    if (tx.sourceType === 'bank' && tx.sourceId) {
      postDayBankDelta.set(tx.sourceId, toSafeMoney((postDayBankDelta.get(tx.sourceId) || 0) - amt));
    }
    if (tx.targetType === 'cashbox' && tx.targetId) {
      postDayCashDelta.set(tx.targetId, toSafeMoney((postDayCashDelta.get(tx.targetId) || 0) + amt));
    }
    if (tx.sourceType === 'cashbox' && tx.sourceId) {
      postDayCashDelta.set(tx.sourceId, toSafeMoney((postDayCashDelta.get(tx.sourceId) || 0) - amt));
    }
  }

  // Mutable accumulators per bank and cashbox
  const bankAccMap = new Map<number, DailyClosingBankItem>();
  for (const b of bankAccounts) {
    if (!b.id) continue;
    const liveBalance = toSafeMoney(b.balance);
    const endOfDayBalance = toSafeMoney(liveBalance - (postDayBankDelta.get(b.id) || 0));
    bankAccMap.set(b.id, {
      bankAccountId: b.id,
      bankName: b.bankName || 'حساب بانکی',
      accountNumber: b.accountNumber,
      cardNumber: b.cardNumber,
      isDefaultPos: b.isDefaultPos,
      isActive: b.isActive,
      cardSalesAmount: 0,
      cardSalesCount: 0,
      otherInflows: 0,
      outflows: 0,
      netDayChange: 0,
      endOfDayBalance,
      liveBalance,
    });
  }

  const ensureBankBucket = (bankId: number, fallbackName?: string): DailyClosingBankItem => {
    const existing = bankAccMap.get(bankId);
    if (existing) return existing;
    const created: DailyClosingBankItem = {
      bankAccountId: bankId,
      bankName: fallbackName || (bankId === -1 ? 'کارتخوان پیش‌فرض / بدون حساب متصل' : `حساب بانکی #${bankId}`),
      isActive: true,
      cardSalesAmount: 0,
      cardSalesCount: 0,
      otherInflows: 0,
      outflows: 0,
      netDayChange: 0,
      endOfDayBalance: 0,
      liveBalance: 0,
    };
    bankAccMap.set(bankId, created);
    return created;
  };

  const cashBoxAccMap = new Map<number, DailyClosingCashBoxItem>();
  for (const c of cashBoxes) {
    if (!c.id) continue;
    const liveBalance = toSafeMoney(c.balance);
    const endOfDayBalance = toSafeMoney(liveBalance - (postDayCashDelta.get(c.id) || 0));
    cashBoxAccMap.set(c.id, {
      cashBoxId: c.id,
      name: c.name || 'صندوق نقدی',
      cashierName: c.cashierName,
      isDefault: c.isDefault,
      isActive: c.isActive,
      cashSalesAmount: 0,
      cashSalesCount: 0,
      otherInflows: 0,
      cashExpenses: 0,
      cashSalaries: 0,
      otherOutflows: 0,
      netDayChange: 0,
      endOfDayBalance,
      liveBalance,
    });
  }

  const ensureCashBucket = (cashBoxId: number, fallbackName?: string): DailyClosingCashBoxItem => {
    const existing = cashBoxAccMap.get(cashBoxId);
    if (existing) return existing;
    const created: DailyClosingCashBoxItem = {
      cashBoxId,
      name: fallbackName || (cashBoxId === -1 ? 'صندوق نقدی پیش‌فرض' : `صندوق #${cashBoxId}`),
      isActive: true,
      cashSalesAmount: 0,
      cashSalesCount: 0,
      otherInflows: 0,
      cashExpenses: 0,
      cashSalaries: 0,
      otherOutflows: 0,
      netDayChange: 0,
      endOfDayBalance: 0,
      liveBalance: 0,
    };
    cashBoxAccMap.set(cashBoxId, created);
    return created;
  };

  // 1. Aggregate orders inside target calendar date
  let ordersCount = 0;
  let cancelledOrdersCount = 0;
  let grossSalesTotal = 0;
  let walletSalesTotal = 0;
  let creditSalesTotal = 0;
  let chequeSalesTotal = 0;
  let snappfoodSalesTotal = 0;

  for (const o of orders) {
    const orderMs = new Date(o.createdAt).getTime();
    if (!Number.isFinite(orderMs) || orderMs < startMs || orderMs > endMs) continue;

    if (o.status === 'cancelled') {
      cancelledOrdersCount += 1;
      continue;
    }
    if (o.status && o.status !== 'paid') continue;

    ordersCount += 1;
    const orderTotal = posToAccountingAmount(o.total || 0, o.currencyUnit);
    grossSalesTotal = toSafeMoney(grossSalesTotal + orderTotal);

    if (o.source === 'snappfood') {
      snappfoodSalesTotal = toSafeMoney(snappfoodSalesTotal + orderTotal);
      continue;
    }

    const method = o.paymentMethod || (!o.cashBoxId ? 'card' : 'cash');

    if (method === 'card') {
      const targetBankId =
        (o.id ? orderBankTxTargetMap.get(o.id) : undefined) ??
        o.bankAccountId ??
        defaultBankId;
      const bucket = ensureBankBucket(targetBankId);
      bucket.cardSalesAmount = toSafeMoney(bucket.cardSalesAmount + orderTotal);
      bucket.cardSalesCount += 1;
    } else if (method === 'cash') {
      const targetCashId =
        (o.id ? orderCashTxTargetMap.get(o.id) : undefined) ??
        o.cashBoxId ??
        defaultCashBoxId;
      const bucket = ensureCashBucket(targetCashId);
      bucket.cashSalesAmount = toSafeMoney(bucket.cashSalesAmount + orderTotal);
      bucket.cashSalesCount += 1;
    } else if (method === 'mixed') {
      const cardAmt = posToAccountingAmount(o.cardAmount || 0, o.currencyUnit);
      const cashAmt = posToAccountingAmount(o.cashAmount || 0, o.currencyUnit);
      const walletAmt = posToAccountingAmount(o.walletAmount || 0, o.currencyUnit);

      if (cardAmt > 0) {
        const targetBankId =
          (o.id ? orderBankTxTargetMap.get(o.id) : undefined) ??
          o.bankAccountId ??
          defaultBankId;
        const bucket = ensureBankBucket(targetBankId);
        bucket.cardSalesAmount = toSafeMoney(bucket.cardSalesAmount + cardAmt);
        bucket.cardSalesCount += 1;
      }
      if (cashAmt > 0) {
        const targetCashId =
          (o.id ? orderCashTxTargetMap.get(o.id) : undefined) ??
          o.cashBoxId ??
          defaultCashBoxId;
        const bucket = ensureCashBucket(targetCashId);
        bucket.cashSalesAmount = toSafeMoney(bucket.cashSalesAmount + cashAmt);
        bucket.cashSalesCount += 1;
      }
      if (walletAmt > 0) {
        walletSalesTotal = toSafeMoney(walletSalesTotal + walletAmt);
      }
      const leftover = toSafeMoney(orderTotal - cardAmt - cashAmt - walletAmt);
      if (leftover > 0) {
        creditSalesTotal = toSafeMoney(creditSalesTotal + leftover);
      }
    } else if (method === 'wallet') {
      walletSalesTotal = toSafeMoney(walletSalesTotal + orderTotal);
    } else if (method === 'credit') {
      creditSalesTotal = toSafeMoney(creditSalesTotal + orderTotal);
    } else if (method === 'cheque') {
      chequeSalesTotal = toSafeMoney(chequeSalesTotal + orderTotal);
    } else {
      const targetBankId =
        (o.id ? orderBankTxTargetMap.get(o.id) : undefined) ??
        o.bankAccountId ??
        defaultBankId;
      const bucket = ensureBankBucket(targetBankId);
      bucket.cardSalesAmount = toSafeMoney(bucket.cardSalesAmount + orderTotal);
      bucket.cardSalesCount += 1;
    }
  }

  // 2. Aggregate non-POS-sale financial transactions in target calendar date
  const expenseIdsCoveredByTx = new Set<number>();
  const salaryIdsCoveredByTx = new Set<number>();

  for (const tx of financialTransactions) {
    const txMs = new Date(tx.date || tx.createdAt).getTime();
    if (!Number.isFinite(txMs) || txMs < startMs || txMs > endMs) continue;

    if (tx.expenseId) expenseIdsCoveredByTx.add(tx.expenseId);
    if (tx.salaryPaymentId) salaryIdsCoveredByTx.add(tx.salaryPaymentId);

    const amt = toSafeMoney(tx.amount);
    if (amt <= 0) continue;

    // Skip POS invoice direct income_sale so we never double-count cardSalesAmount / cashSalesAmount
    const isPosOrderSaleTx = tx.type === 'income_sale' && Boolean(tx.orderId);
    if (!isPosOrderSaleTx) {
      if (tx.targetType === 'bank' && tx.targetId) {
        const b = ensureBankBucket(tx.targetId, tx.targetName);
        b.otherInflows = toSafeMoney(b.otherInflows + amt);
      }
      if (tx.targetType === 'cashbox' && tx.targetId) {
        const c = ensureCashBucket(tx.targetId, tx.targetName);
        c.otherInflows = toSafeMoney(c.otherInflows + amt);
      }
    }

    if (tx.sourceType === 'bank' && tx.sourceId) {
      const b = ensureBankBucket(tx.sourceId, tx.sourceName);
      b.outflows = toSafeMoney(b.outflows + amt);
    }

    if (tx.sourceType === 'cashbox' && tx.sourceId) {
      const c = ensureCashBucket(tx.sourceId, tx.sourceName);
      if (tx.expenseId || tx.type === 'expense_purchase') {
        c.cashExpenses = toSafeMoney(c.cashExpenses + amt);
      } else if (tx.salaryPaymentId || tx.type === 'salary_payment') {
        c.cashSalaries = toSafeMoney(c.cashSalaries + amt);
      } else {
        c.otherOutflows = toSafeMoney(c.otherOutflows + amt);
      }
    }
  }

  // 3. Include any paid cash expenses / cash salaries on target date that lacked a cashbox financialTransaction row
  for (const exp of expenses) {
    const expMs = new Date(exp.date).getTime();
    if (!Number.isFinite(expMs) || expMs < startMs || expMs > endMs) continue;
    if (exp.status !== 'paid' || exp.paymentMethod !== 'cash') continue;
    if (exp.id && expenseIdsCoveredByTx.has(exp.id)) continue;

    const amt = toSafeMoney(exp.amount);
    if (amt <= 0) continue;
    const c = ensureCashBucket(exp.cashBoxId || defaultCashBoxId);
    c.cashExpenses = toSafeMoney(c.cashExpenses + amt);
  }

  for (const sal of salaryPayments) {
    const salMs = new Date(sal.paymentDate).getTime();
    if (!Number.isFinite(salMs) || salMs < startMs || salMs > endMs) continue;
    if (sal.paymentMethod !== 'cash') continue;
    if (sal.id && salaryIdsCoveredByTx.has(sal.id)) continue;

    const amt = toSafeMoney(sal.totalPaid);
    if (amt <= 0) continue;
    const c = ensureCashBucket(sal.cashBoxId || defaultCashBoxId);
    c.cashSalaries = toSafeMoney(c.cashSalaries + amt);
  }

  // 4. Finalize per-bank and per-cashbox items & filter out pure empty virtual/inactive zero rows
  const bankBreakdown: DailyClosingBankItem[] = Array.from(bankAccMap.values())
    .map(item => ({
      ...item,
      netDayChange: toSafeMoney(item.cardSalesAmount + item.otherInflows - item.outflows),
    }))
    .filter(item => {
      if (item.bankAccountId === -1) {
        return item.cardSalesAmount > 0 || item.otherInflows > 0 || item.outflows > 0;
      }
      return (
        item.isActive !== false ||
        item.cardSalesAmount > 0 ||
        item.otherInflows > 0 ||
        item.outflows > 0 ||
        item.endOfDayBalance !== 0
      );
    })
    .sort((a, b) => {
      if (Boolean(a.isDefaultPos) !== Boolean(b.isDefaultPos)) return a.isDefaultPos ? -1 : 1;
      if (b.cardSalesAmount !== a.cardSalesAmount) return b.cardSalesAmount - a.cardSalesAmount;
      return a.bankAccountId - b.bankAccountId;
    });

  const cashBoxBreakdown: DailyClosingCashBoxItem[] = Array.from(cashBoxAccMap.values())
    .map(item => ({
      ...item,
      netDayChange: toSafeMoney(
        item.cashSalesAmount +
          item.otherInflows -
          item.cashExpenses -
          item.cashSalaries -
          item.otherOutflows
      ),
    }))
    .filter(item => {
      if (item.cashBoxId === -1) {
        return (
          item.cashSalesAmount > 0 ||
          item.otherInflows > 0 ||
          item.cashExpenses > 0 ||
          item.cashSalaries > 0 ||
          item.otherOutflows > 0
        );
      }
      return (
        item.isActive !== false ||
        item.cashSalesAmount > 0 ||
        item.otherInflows > 0 ||
        item.cashExpenses > 0 ||
        item.cashSalaries > 0 ||
        item.otherOutflows > 0 ||
        item.endOfDayBalance !== 0
      );
    })
    .sort((a, b) => {
      if (Boolean(a.isDefault) !== Boolean(b.isDefault)) return a.isDefault ? -1 : 1;
      if (b.cashSalesAmount !== a.cashSalesAmount) return b.cashSalesAmount - a.cashSalesAmount;
      return a.cashBoxId - b.cashBoxId;
    });

  // 5. Totals & Combined Cards + Cashbox metrics
  const totalCardSales = toSafeMoney(bankBreakdown.reduce((s, b) => s + b.cardSalesAmount, 0));
  const totalOtherInflowsBank = toSafeMoney(bankBreakdown.reduce((s, b) => s + b.otherInflows, 0));
  const totalBankOutflows = toSafeMoney(bankBreakdown.reduce((s, b) => s + b.outflows, 0));
  const totalBankDayNet = toSafeMoney(bankBreakdown.reduce((s, b) => s + b.netDayChange, 0));
  const totalBankEndBalances = toSafeMoney(bankBreakdown.reduce((s, b) => s + b.endOfDayBalance, 0));
  const totalBankLiveBalances = toSafeMoney(bankBreakdown.reduce((s, b) => s + b.liveBalance, 0));

  const totalCashSales = toSafeMoney(cashBoxBreakdown.reduce((s, c) => s + c.cashSalesAmount, 0));
  const totalCashOtherInflows = toSafeMoney(cashBoxBreakdown.reduce((s, c) => s + c.otherInflows, 0));
  const totalCashExpenses = toSafeMoney(cashBoxBreakdown.reduce((s, c) => s + c.cashExpenses, 0));
  const totalCashSalaries = toSafeMoney(cashBoxBreakdown.reduce((s, c) => s + c.cashSalaries, 0));
  const totalCashOtherOutflows = toSafeMoney(cashBoxBreakdown.reduce((s, c) => s + c.otherOutflows, 0));
  const totalCashOutflows = toSafeMoney(totalCashExpenses + totalCashSalaries + totalCashOtherOutflows);
  const netCashDayChange = toSafeMoney(cashBoxBreakdown.reduce((s, c) => s + c.netDayChange, 0));
  const totalCashEndBalances = toSafeMoney(cashBoxBreakdown.reduce((s, c) => s + c.endOfDayBalance, 0));
  const totalCashLiveBalances = toSafeMoney(cashBoxBreakdown.reduce((s, c) => s + c.liveBalance, 0));

  const combinedCardAndCashSales = toSafeMoney(totalCardSales + totalCashSales);
  const combinedTreasuryDayNet = toSafeMoney(totalBankDayNet + netCashDayChange);
  const combinedBankAndCashBalances = toSafeMoney(totalBankEndBalances + totalCashEndBalances);
  const combinedLiveBalances = toSafeMoney(totalBankLiveBalances + totalCashLiveBalances);

  // Ledger opening cash = end-of-day cashbox ledger balance minus net cash movement on target date
  const ledgerOpeningCash = toSafeMoney(totalCashEndBalances - netCashDayChange);
  const suggestedOpeningCash =
    existingClosing !== null
      ? toSafeMoney(existingClosing.openingCash)
      : Math.max(0, ledgerOpeningCash);

  return {
    dateKey,
    jalaliDate,
    date: noonDate,
    ordersCount,
    cancelledOrdersCount,
    grossSalesTotal,
    totalCardSales,
    totalCashSales,
    totalOtherInflowsBank,
    totalBankOutflows,
    totalBankDayNet,
    totalCashOtherInflows,
    totalCashExpenses,
    totalCashSalaries,
    totalCashOtherOutflows,
    totalCashOutflows,
    netCashDayChange,
    combinedCardAndCashSales,
    combinedTreasuryDayNet,
    totalBankEndBalances,
    totalBankLiveBalances,
    totalCashEndBalances,
    totalCashLiveBalances,
    combinedBankAndCashBalances,
    combinedLiveBalances,
    walletSalesTotal,
    creditSalesTotal,
    chequeSalesTotal,
    snappfoodSalesTotal,
    ledgerOpeningCash,
    suggestedOpeningCash,
    bankBreakdown,
    cashBoxBreakdown,
    existingClosing,
    previousClosedClosing,
  };
}

export async function calculateDailyRegisterSummary(
  targetDate: Date | string | number
): Promise<DailyRegisterSummary> {
  const dateKey = toLocalDateKey(targetDate);
  const [
    orders,
    expenses,
    salaryPayments,
    bankAccounts,
    cashBoxes,
    financialTransactions,
    allClosings,
  ] = await Promise.all([
    db.orders.toArray(),
    db.expenses.toArray(),
    db.salaryPayments.toArray(),
    db.bankAccounts.toArray(),
    db.cashBoxes.toArray(),
    db.financialTransactions.toArray(),
    db.dailyClosings.toArray(),
  ]);

  const matchingForDay = allClosings
    .filter(c => c.dateKey === dateKey)
    .sort((a, b) => new Date(b.updatedAt || b.closedAt).getTime() - new Date(a.updatedAt || a.closedAt).getTime());

  const existingClosing = matchingForDay[0] || null;

  const previousClosedClosing =
    allClosings
      .filter(c => c.dateKey < dateKey && c.status === 'closed')
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey))[0] || null;

  return computeDailyRegisterSummaryFromData({
    targetDate,
    orders,
    expenses,
    salaryPayments,
    bankAccounts,
    cashBoxes,
    financialTransactions,
    existingClosing,
    previousClosedClosing,
  });
}

export interface CloseDailyRegisterParams {
  targetDate: Date | string | number;
  openingCash: number;
  physicalCashCount: number;
  notes?: string;
  closedByName: string;
  closedByUsername: string;
}

export async function closeDailyRegister(params: CloseDailyRegisterParams): Promise<DailyClosing> {
  const targetNoon = toLocalNoonDate(params.targetDate);
  await assertFiscalYearOpenForDate(targetNoon, 'بستن صندوق روزانه');

  const summary = await calculateDailyRegisterSummary(targetNoon);
  const fy = await findFiscalYearForDate(targetNoon);

  const safeOpeningCash = toSafeMoney(params.openingCash);
  const safePhysicalCash = toSafeMoney(params.physicalCashCount);
  const expectedBookCash = toSafeMoney(safeOpeningCash + summary.netCashDayChange);
  const cashDiscrepancy = toSafeMoney(safePhysicalCash - expectedBookCash);
  const now = new Date();

  const payload: Omit<DailyClosing, 'id'> = {
    dateKey: summary.dateKey,
    jalaliDate: summary.jalaliDate,
    date: summary.date,
    fiscalYearId: fy?.id,
    status: 'closed',
    ordersCount: summary.ordersCount,
    cancelledOrdersCount: summary.cancelledOrdersCount,
    grossSalesTotal: summary.grossSalesTotal,
    totalCardSales: summary.totalCardSales,
    totalCashSales: summary.totalCashSales,
    totalOtherInflowsBank: summary.totalOtherInflowsBank,
    totalBankOutflows: summary.totalBankOutflows,
    totalCashOtherInflows: summary.totalCashOtherInflows,
    totalCashOutflows: summary.totalCashOutflows,
    combinedCardAndCashSales: summary.combinedCardAndCashSales,
    combinedTreasuryDayNet: summary.combinedTreasuryDayNet,
    totalBankEndBalances: summary.totalBankEndBalances,
    totalCashEndBalances: summary.totalCashEndBalances,
    combinedBankAndCashBalances: summary.combinedBankAndCashBalances,
    walletSalesTotal: summary.walletSalesTotal,
    creditSalesTotal: summary.creditSalesTotal,
    chequeSalesTotal: summary.chequeSalesTotal,
    snappfoodSalesTotal: summary.snappfoodSalesTotal,
    openingCash: safeOpeningCash,
    expectedBookCash,
    physicalCashCount: safePhysicalCash,
    cashDiscrepancy,
    bankBreakdown: summary.bankBreakdown,
    cashBoxBreakdown: summary.cashBoxBreakdown,
    notes: params.notes?.trim() || undefined,
    closedByName: params.closedByName || 'کاربر صندوق',
    closedByUsername: params.closedByUsername || 'pos',
    closedAt: now,
    reopenedAt: undefined,
    reopenedBy: undefined,
    updatedAt: now,
  };

  let savedId: number;
  const existing = await db.dailyClosings.where('dateKey').equals(summary.dateKey).first();
  if (existing?.id) {
    await db.dailyClosings.update(existing.id, payload);
    savedId = existing.id;
  } else {
    savedId = nextUniqueSyncId();
    await db.dailyClosings.put({ ...payload, id: savedId });
  }

  const saved = (await db.dailyClosings.get(savedId))!;

  recordUserActivity({
    action: 'approve',
    module: 'pos',
    entityType: 'daily_closing',
    entityId: savedId,
    referenceNumber: summary.jalaliDate,
    title: `بستن صندوق روزانه ${summary.jalaliDate}`,
    amount: summary.combinedCardAndCashSales,
    details: `کارتخوان: ${summary.totalCardSales} | نقدی: ${summary.totalCashSales} | مغایرت نقدی: ${cashDiscrepancy}`,
  });

  await pushLocalDbToServer().catch(() => {
    triggerServerDbSync(50);
  });

  return saved;
}

export async function reopenDailyRegister(params: {
  closingId: number;
  reopenedByName: string;
}): Promise<DailyClosing> {
  const existing = await db.dailyClosings.get(params.closingId);
  if (!existing) {
    throw new Error('سند بستن صندوق انتخاب‌شده یافت نشد.');
  }

  await assertFiscalYearOpenForDate(existing.date || dateKeyToLocalDate(existing.dateKey), 'بازگشایی صندوق روزانه');

  const now = new Date();
  await db.dailyClosings.update(existing.id!, {
    status: 'reopened',
    reopenedAt: now,
    reopenedBy: params.reopenedByName || 'مدیر سیستم',
    updatedAt: now,
  });

  const updated = (await db.dailyClosings.get(existing.id!))!;

  recordUserActivity({
    action: 'update',
    module: 'pos',
    entityType: 'daily_closing',
    entityId: existing.id,
    referenceNumber: existing.jalaliDate,
    title: `بازگشایی مجدد صندوق ${existing.jalaliDate}`,
    details: `بازگشایی توسط ${params.reopenedByName}`,
  });

  await pushLocalDbToServer().catch(() => {
    triggerServerDbSync(50);
  });

  return updated;
}

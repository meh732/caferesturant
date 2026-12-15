import { 
  db, ChartOfAccount, JournalEntry, JournalEntryLine, JournalEntryNature, AccountLevel, AccountNature,
  Order, Expense, Cheque, SalaryPayment, FiscalYear
} from './db';
import { formatCurrency, posToAccountingAmount, toSafeMoney } from './utils';
import * as XLSX from 'xlsx';

// Direct Dexie fiscal-year helpers (kept local to avoid circular imports with fiscalYearService.ts)
async function findFiscalYearForDateDirect(date: Date | string | number): Promise<FiscalYear | null> {
  const list = await db.fiscalYears.toArray();
  if (list.length === 0) return null;
  const ms = new Date(date).getTime();
  if (!Number.isFinite(ms)) return null;
  return list.find(fy => ms >= new Date(fy.startDate).getTime() && ms <= new Date(fy.endDate).getTime()) || null;
}

async function assertOpenFiscalYearDirect(date: Date | string | number, actionLabel?: string): Promise<FiscalYear | null> {
  const fy = await findFiscalYearForDateDirect(date);
  if (fy && fy.status === 'closed') {
    const prefix = actionLabel ? `امکان ${actionLabel}` : 'امکان ثبت یا تغییر سند';
    throw new Error(`${prefix} در «${fy.title}» وجود ندارد؛ این سال مالی بسته شده و قطعی گردیده است.`);
  }
  return fy;
}

// ============================================================================
// 1. CHART OF ACCOUNTS (کدینگ حساب‌ها)
// ============================================================================

export interface AccountTreeNode extends ChartOfAccount {
  children?: AccountTreeNode[];
  debitTotal: number;
  creditTotal: number;
  balance: number;
}

/**
 * دریافت لیست کامل سرفصل‌های حسابداری با مانده تجمیعی لحظه‌ای
 */
export async function getChartOfAccountsWithBalances(): Promise<ChartOfAccount[]> {
  const accounts = await db.chartOfAccounts.toArray();
  return accounts.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

/**
 * افزودن حساب جدید در کدینگ حسابداری
 */
export async function addAccount(params: {
  parentCode?: string;
  code: string;
  name: string;
  level: AccountLevel;
  nature: AccountNature;
  description?: string;
}): Promise<number> {
  const existing = await db.chartOfAccounts.where('code').equals(params.code.trim()).first();
  if (existing) {
    throw new Error(`حسابی با کد ${params.code} قبلاً در سیستم ثبت شده است.`);
  }

  const id = await db.chartOfAccounts.add({
    code: params.code.trim(),
    name: params.name.trim(),
    level: params.level,
    parentCode: params.parentCode ? params.parentCode.trim() : undefined,
    nature: params.nature,
    description: params.description?.trim(),
    isSystem: false,
    isActive: true,
    createdAt: new Date()
  });

  return id as number;
}

/**
 * ویرایش مشخصات حساب
 */
export async function updateAccount(id: number, params: {
  name: string;
  nature: AccountNature;
  description?: string;
  isActive?: boolean;
}): Promise<void> {
  const acc = await db.chartOfAccounts.get(id);
  if (!acc) throw new Error('حساب مورد نظر یافت نشد.');

  await db.chartOfAccounts.update(id, {
    name: params.name.trim(),
    nature: params.nature,
    description: params.description?.trim(),
    isActive: params.isActive !== undefined ? params.isActive : acc.isActive
  });
}

/**
 * حذف حساب با بررسی عدم استفاده در اسناد مالی
 */
export async function deleteAccount(id: number): Promise<void> {
  const acc = await db.chartOfAccounts.get(id);
  if (!acc) throw new Error('حساب مورد نظر یافت نشد.');

  if (acc.isSystem) {
    throw new Error('سرفصل‌های سیستمی و پایه قابل حذف نیستند.');
  }

  // بررسی فرزندان در درخت
  const childrenCount = await db.chartOfAccounts.where('parentCode').equals(acc.code).count();
  if (childrenCount > 0) {
    throw new Error('این حساب دارای زیرمجموعه است؛ ابتدا زیرمجموعه‌های آن را حذف یا جابجا فرمایید.');
  }

  // بررسی استفاده در آرتیکل اسناد
  const allEntries = await db.journalEntries.toArray();
  const isUsed = allEntries.some(entry => 
    entry.lines.some(l => l.accountCode === acc.code)
  );

  if (isUsed) {
    throw new Error(`حساب «${acc.name}» در اسناد حسابداری دارای گردش مالی است و امکان حذف آن وجود ندارد.`);
  }

  await db.chartOfAccounts.delete(id);
}

// ============================================================================
// 2. JOURNAL ENTRIES & ENGINE (موتور اسناد مالی دوبل)
// ============================================================================

/**
 * دریافت شماره سند حسابداری بعدی
 */
export async function getNextJournalEntryNumber(): Promise<number> {
  const last = await db.journalEntries.orderBy('entryNumber').last();
  return last ? (last.entryNumber + 1) : 1;
}

/**
 * اعتبارسنجی تراز بودن سند حسابداری
 */
export function validateJournalLines(lines: JournalEntryLine[]): { isValid: boolean; diff: number; error?: string } {
  if (!lines || lines.length < 2) {
    return { isValid: false, diff: 0, error: 'سند حسابداری باید حداقل دارای ۲ آرتیکل (یک بدهکار و یک بستانکار) باشد.' };
  }

  let totalDebit = 0;
  let totalCredit = 0;

  for (const line of lines) {
    if (!line.accountCode || !line.accountName) {
      return { isValid: false, diff: 0, error: 'تمامی ردیف‌ها باید دارای کد و عنوان حساب معتبر باشند.' };
    }
    totalDebit += (Number(line.debit) || 0);
    totalCredit += (Number(line.credit) || 0);
  }

  const diff = Math.round(totalDebit - totalCredit);
  if (Math.abs(diff) > 0) {
    return { 
      isValid: false, 
      diff, 
      error: `سند تراز نیست! اختلاف بدهکار و بستانکار: ${formatCurrency(Math.abs(diff))}` 
    };
  }

  if (totalDebit <= 0) {
    return { isValid: false, diff: 0, error: 'مبلغ سند باید بیشتر از صفر باشد.' };
  }

  return { isValid: true, diff: 0 };
}

/**
 * ثبت سند دستی حسابداری با کنترل توازن و قفل سال مالی
 */
export async function createManualJournalEntry(params: {
  date: Date;
  description: string;
  lines: JournalEntryLine[];
  status?: 'draft' | 'permanent';
  createdBy?: string;
  fiscalYearId?: number;
  entryNature?: JournalEntryNature;
}): Promise<number> {
  const val = validateJournalLines(params.lines);
  if (!val.isValid) {
    throw new Error(val.error);
  }

  const targetFy = await assertOpenFiscalYearDirect(params.date, 'ثبت سند حسابداری');
  const resolvedFyId = params.fiscalYearId ?? targetFy?.id;
  if (resolvedFyId) {
    const explicitFy = await db.fiscalYears.get(resolvedFyId);
    if (explicitFy && explicitFy.status === 'closed') {
      throw new Error(`امکان ثبت سند در «${explicitFy.title}» وجود ندارد؛ این سال مالی بسته شده است.`);
    }
  }

  const entryNumber = await getNextJournalEntryNumber();
  const totalDebit = params.lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  const totalCredit = params.lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);

  const id = await db.journalEntries.add({
    entryNumber,
    date: params.date,
    description: params.description.trim(),
    status: params.status || 'permanent',
    referenceType: params.entryNature === 'opening' ? 'opening' : params.entryNature === 'closing' ? 'closing' : 'manual',
    fiscalYearId: resolvedFyId,
    entryNature: params.entryNature || 'normal',
    createdBy: params.createdBy || 'حسابدار',
    totalDebit,
    totalCredit,
    lines: params.lines.map((l, idx) => ({
      ...l,
      id: l.id || `line_${idx}_${Date.now()}`,
      debit: Number(l.debit) || 0,
      credit: Number(l.credit) || 0
    })),
    createdAt: new Date()
  });

  return id as number;
}

/**
 * ویرایش سند حسابداری با کنترل قفل سال مالی و اسناد سیستمی پایان دوره
 */
export async function updateJournalEntry(id: number, params: {
  date: Date;
  description: string;
  lines: JournalEntryLine[];
  status?: 'draft' | 'permanent';
}): Promise<void> {
  const existing = await db.journalEntries.get(id);
  if (!existing) throw new Error('سند حسابداری مورد نظر یافت نشد.');

  if (existing.entryNature === 'closing' || existing.entryNature === 'opening' || existing.entryNature === 'profit_closing') {
    throw new Error('اسناد سیستمی افتتاحیه، اختتامیه و بستن سود و زیان مستقیماً قابل ویرایش نیستند؛ برای تغییر، از بخش مدیریت سال مالی اقدام کنید.');
  }

  if (existing.fiscalYearId) {
    const oldFy = await db.fiscalYears.get(existing.fiscalYearId);
    if (oldFy && oldFy.status === 'closed') {
      throw new Error(`سند متعلق به «${oldFy.title}» است و پس از بستن سال مالی قابل ویرایش نیست.`);
    }
  } else {
    await assertOpenFiscalYearDirect(existing.date, 'ویرایش سند');
  }

  const newFy = await assertOpenFiscalYearDirect(params.date, 'انتقال تاریخ سند');

  const val = validateJournalLines(params.lines);
  if (!val.isValid) {
    throw new Error(val.error);
  }

  const totalDebit = params.lines.reduce((s, l) => s + (Number(l.debit) || 0), 0);
  const totalCredit = params.lines.reduce((s, l) => s + (Number(l.credit) || 0), 0);

  await db.journalEntries.update(id, {
    date: params.date,
    fiscalYearId: newFy?.id ?? existing.fiscalYearId,
    description: params.description.trim(),
    status: params.status || 'permanent',
    totalDebit,
    totalCredit,
    lines: params.lines.map((l, idx) => ({
      ...l,
      id: l.id || `line_${idx}_${Date.now()}`,
      debit: Number(l.debit) || 0,
      credit: Number(l.credit) || 0
    }))
  });
}

/**
 * حذف سند حسابداری با محافظت از اسناد سال مالی بسته‌شده و افتتاحیه/اختتامیه
 */
export async function deleteJournalEntry(id: number): Promise<void> {
  const existing = await db.journalEntries.get(id);
  if (!existing) return;

  if (existing.entryNature === 'closing' || existing.entryNature === 'opening' || existing.entryNature === 'profit_closing') {
    throw new Error('حذف مستقیم اسناد افتتاحیه، اختتامیه و بستن حساب‌های موقت مجاز نیست؛ از تب سال مالی گزینه بازگشایی سال مالی را استفاده کنید.');
  }

  if (existing.fiscalYearId) {
    const fy = await db.fiscalYears.get(existing.fiscalYearId);
    if (fy && fy.status === 'closed') {
      throw new Error(`امکان حذف اسناد متعلق به «${fy.title}» پس از بستن سال مالی وجود ندارد.`);
    }
  } else {
    await assertOpenFiscalYearDirect(existing.date, 'حذف سند');
  }

  await db.journalEntries.delete(id);
}

// ============================================================================
// 3. AUTO-JOURNAL ENGINE FOR OPERATIONAL EVENTS
// ============================================================================

/**
 * حذف سند حسابداری مرتبط با فاکتور فروش
 */
export async function deleteSaleJournalEntry(orderId: number): Promise<void> {
  const existingEntries = await db.journalEntries.where('referenceType').equals('pos')
    .and(e => e.referenceId === orderId || e.referenceId === String(orderId)).toArray();
  for (const entry of existingEntries) {
    if (entry.id) {
      await db.journalEntries.delete(entry.id);
    }
  }
}

/**
 * صدور یا بروزرسانی خودکار سند حسابداری دوبل برای فاکتور فروش
 */
export async function recordSaleJournalEntry(order: Order): Promise<number | null> {
  if (!order || order.status === 'cancelled') {
    if (order?.id) {
      await deleteSaleJournalEntry(order.id);
    }
    return null;
  }

  const existing = await db.journalEntries.where('referenceType').equals('pos')
    .and(e => e.referenceId === order.id || e.referenceId === String(order.id)).first();

  // Convert POS invoice amounts (e.g. Toman) automatically to Accounting currency (e.g. Rial)
  const total = posToAccountingAmount(order.total || 0, order.currencyUnit);
  if (total <= 0) {
    if (existing?.id) await db.journalEntries.delete(existing.id);
    return null;
  }

  const lines: JournalEntryLine[] = [];
  const taxAmount = posToAccountingAmount(order.taxAmount || 0, order.currencyUnit);
  const rawPosDiscount = order.discountType === 'amount'
    ? (order.discountValue || 0)
    : (order.discountType === 'percent' ? Math.round(((order.subtotal || order.total || 0) * (order.discountValue || 0)) / 100) : 0);
  const discountAmount = posToAccountingAmount(rawPosDiscount, order.currencyUnit);

  // بدهکار: تسویه وجه (بانک، صندوق، یا حساب مشتری)
  if (order.paymentMethod === 'card') {
    lines.push({
      accountCode: '1002',
      accountName: 'حساب‌های بانکی و پوز',
      debit: total,
      credit: 0,
      description: `دریافت وجه فاکتور فروش #${order.invoiceNumber} از طریق کارتخوان`,
      detailName: order.bankAccountName || 'دستگاه پوز'
    });
  } else if (order.paymentMethod === 'cash') {
    lines.push({
      accountCode: '1001',
      accountName: 'صندوق‌های فروشگاه و سالن',
      debit: total,
      credit: 0,
      description: `دریافت نقدی وجه فاکتور فروش #${order.invoiceNumber}`,
      detailName: order.cashBoxName || 'صندوق سالن'
    });
  } else if (order.paymentMethod === 'mixed') {
    const cardAmt = posToAccountingAmount(order.cardAmount || 0, order.currencyUnit);
    const cashAmt = posToAccountingAmount(order.cashAmount || 0, order.currencyUnit);
    if (cardAmt > 0) {
      lines.push({
        accountCode: '1002',
        accountName: 'حساب‌های بانکی و پوز',
        debit: cardAmt,
        credit: 0,
        description: `بخش کارتخوان فاکتور فروش #${order.invoiceNumber}`,
        detailName: order.bankAccountName || 'دستگاه پوز'
      });
    }
    if (cashAmt > 0) {
      lines.push({
        accountCode: '1001',
        accountName: 'صندوق‌های فروشگاه و سالن',
        debit: cashAmt,
        credit: 0,
        description: `بخش نقدی فاکتور فروش #${order.invoiceNumber}`,
        detailName: order.cashBoxName || 'صندوق سالن'
      });
    }
  } else if (order.paymentMethod === 'wallet') {
    lines.push({
      accountCode: '3301',
      accountName: 'پیش‌دریافت سفارشات و بیعانه',
      debit: total,
      credit: 0,
      description: `کسر از کیف پول باشگاه مشتریان بابت فاکتور فروش #${order.invoiceNumber}`,
      detailName: order.customerName || order.customerPhone || 'عضو باشگاه مشتریان'
    });
  } else if (order.paymentMethod === 'cheque') {
    lines.push({
      accountCode: '1101',
      accountName: 'چک‌های دریافتنی در جریان وصول',
      debit: total,
      credit: 0,
      description: `چک صیادی دریافتی بابت فاکتور فروش #${order.invoiceNumber}`,
      detailName: order.chequeDrawer || order.customerName || 'مشتری'
    });
  } else {
    // نسیه یا حساب دفتری مشتری
    lines.push({
      accountCode: '1201',
      accountName: 'بستانکاری و مطالبات از خریداران و مشتریان',
      debit: total,
      credit: 0,
      description: `حساب دفتری (نسیه) فاکتور فروش #${order.invoiceNumber}`,
      detailName: order.customerName || order.customerPhone || 'مشتری آزاد'
    });
  }

  // بدهکار: تخفیف (در صورت وجود)
  if (discountAmount > 0) {
    lines.push({
      accountCode: '5002',
      accountName: 'تخفیفات اعطایی به مشتریان (کاهنده)',
      debit: discountAmount,
      credit: 0,
      description: `تخفیف فاکتور فروش #${order.invoiceNumber}`
    });
  }

  // بستانکار: مالیات ارزش افزوده (در صورت وجود)
  if (taxAmount > 0) {
    lines.push({
      accountCode: '3202',
      accountName: 'مالیات بر ارزش افزوده پرداختنی',
      debit: 0,
      credit: taxAmount,
      description: `مالیات ارزش افزوده فاکتور #${order.invoiceNumber}`
    });
  }

  // بستانکار: درآمد فروش غذا و سفارشات
  const netSalesRevenue = total + discountAmount - taxAmount;
  lines.push({
    accountCode: '5001',
    accountName: 'درآمد حاصل از فروش غذا و سفارشات',
    debit: 0,
    credit: netSalesRevenue,
    description: `فروش فاکتور #${order.invoiceNumber} (${order.tableNumber ? `میز ${order.tableNumber}` : 'بیرون‌بر'})`
  });

  // ثبت دوبل بهای تمام‌شده کالای فروش‌رفته (COGS) و کسر از موجودی انبار پخت
  const cogsAmt = Math.round(Number(order.cogsAmount) || 0);
  if (cogsAmt > 0) {
    lines.push({
      accountCode: '6001',
      accountName: 'مصرف مستقیم مواد اولیه در تولید غذا',
      debit: cogsAmt,
      credit: 0,
      description: `بهای تمام‌شده مواد مصرفی فاکتور فروش #${order.invoiceNumber}`
    });
    lines.push({
      accountCode: '1302',
      accountName: 'موجودی پای خط تولید و آشپزخانه',
      debit: 0,
      credit: cogsAmt,
      description: `خروج مواد اولیه مصرفی از انبار بابت فاکتور #${order.invoiceNumber}`
    });
  }

  const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
  const orderDate = new Date(order.createdAt);
  const fy = await findFiscalYearForDateDirect(orderDate);

  if (existing && existing.id) {
    await db.journalEntries.update(existing.id, {
      date: orderDate,
      fiscalYearId: fy?.id ?? existing.fiscalYearId,
      entryNature: existing.entryNature || 'normal',
      description: `فروش فاکتور #${order.invoiceNumber} (${order.customerName ? `مشتری: ${order.customerName}` : 'مشتری حضوری'})`,
      totalDebit,
      totalCredit,
      lines
    });
    return existing.id;
  }

  const entryNumber = await getNextJournalEntryNumber();
  const id = await db.journalEntries.add({
    entryNumber,
    date: orderDate,
    description: `فروش فاکتور #${order.invoiceNumber} (${order.customerName ? `مشتری: ${order.customerName}` : 'مشتری حضوری'})`,
    status: 'permanent',
    referenceType: 'pos',
    referenceId: order.id,
    fiscalYearId: fy?.id,
    entryNature: 'normal',
    createdBy: 'صندوق فروش',
    totalDebit,
    totalCredit,
    lines,
    createdAt: new Date()
  });

  return id as number;
}

/**
 * حذف سند حسابداری مرتبط با فاکتور هزینه و خرید
 */
export async function deleteExpenseJournalEntry(expenseId: number): Promise<void> {
  const existingEntries = await db.journalEntries.where('referenceType').equals('expense')
    .and(e => e.referenceId === expenseId || e.referenceId === String(expenseId)).toArray();
  for (const entry of existingEntries) {
    if (entry.id) {
      await db.journalEntries.delete(entry.id);
    }
  }
}

/**
 * حذف اسناد حسابداری مرتبط با چک
 */
export async function deleteChequeJournalEntries(chequeId: number): Promise<void> {
  const existingEntries = await db.journalEntries.where('referenceType').equals('cheque')
    .and(e => e.referenceId === chequeId || e.referenceId === String(chequeId)).toArray();
  for (const entry of existingEntries) {
    if (entry.id) {
      await db.journalEntries.delete(entry.id);
    }
  }
}

/**
 * صدور یا بروزرسانی خودکار سند حسابداری دوبل برای فاکتور هزینه و خرید
 */
export async function recordExpenseJournalEntry(expense: Expense): Promise<number | null> {
  if (!expense || expense.amount <= 0) return null;

  const existing = await db.journalEntries.where('referenceType').equals('expense')
    .and(e => e.referenceId === expense.id || e.referenceId === String(expense.id)).first();

  const lines: JournalEntryLine[] = [];

  // ۱. بدهکار: سرفصل هزینه یا موجودی انبار بر اساس نوع
  let debitAccountCode = '7501';
  let debitAccountName = 'سایر هزینه‌های جاری و استهلاک';

  if (expense.type === 'material' || expense.materialId) {
    let isKitchenWh = false;
    if (expense.warehouseId) {
      const wh = await db.warehouses.get(expense.warehouseId);
      if (wh && (wh.isProductionDefault || wh.type === 'kitchen_production')) {
        isKitchenWh = true;
      }
    }
    debitAccountCode = isKitchenWh ? '1302' : '1301';
    debitAccountName = isKitchenWh ? 'موجودی پای خط تولید و آشپزخانه' : 'موجودی انبار مرکزی و تدارکات';
  } else if (expense.category?.includes('حقوق') || expense.category?.includes('دستمزد')) {
    debitAccountCode = '7001';
    debitAccountName = 'حقوق و دستمزد پایه پرسنل';
  } else if (expense.category?.includes('اجاره')) {
    debitAccountCode = '7101';
    debitAccountName = 'هزینه اجاره محل کسب';
  } else if (expense.category?.includes('قبض') || expense.category?.includes('برق') || expense.category?.includes('گاز')) {
    debitAccountCode = '7201';
    debitAccountName = 'قبوض آب، برق، گاز و اینترنت';
  } else if (expense.category?.includes('تبلیغ')) {
    debitAccountCode = '7301';
    debitAccountName = 'تبلیغات آنلاین و محیطی و منو';
  } else if (expense.category?.includes('پیک') || expense.category?.includes('حمل')) {
    debitAccountCode = '7401';
    debitAccountName = 'هزینه پیک موتوری و حمل سفارشات';
  }

  lines.push({
    accountCode: debitAccountCode,
    accountName: debitAccountName,
    debit: expense.amount,
    credit: 0,
    description: expense.title || expense.note || `هزینه ${expense.category}`,
    detailName: expense.supplierOrPerson
  });

  // ۲. بستانکار: منبع پرداخت (بانک، صندوق، یا بستانکاران تجاری)
  if (expense.status === 'paid' && expense.paymentMethod === 'card') {
    lines.push({
      accountCode: '1002',
      accountName: 'حساب‌های بانکی و پوز',
      debit: 0,
      credit: expense.amount,
      description: `پرداخت هزینه از حساب بانکی`,
      detailName: expense.bankAccountName
    });
  } else if (expense.status === 'paid' && expense.paymentMethod === 'cash') {
    lines.push({
      accountCode: '1001',
      accountName: 'صندوق‌های فروشگاه و سالن',
      debit: 0,
      credit: expense.amount,
      description: `پرداخت نقدی هزینه از صندوق`,
      detailName: expense.cashBoxName
    });
  } else if (expense.paymentMethod === 'cheque') {
    lines.push({
      accountCode: '3101',
      accountName: 'چک‌های صادره سررسیدنشده',
      debit: 0,
      credit: expense.amount,
      description: `صدور چک بابت ${expense.title || expense.category}`,
      detailName: expense.supplierOrPerson
    });
  } else {
    // نسیه / بستانکاران تجاری
    lines.push({
      accountCode: '3001',
      accountName: 'بستانکاران تجاری و فروشندگان مواد اولیه',
      debit: 0,
      credit: expense.amount,
      description: `بستانکاری تأمین‌کننده بابت ${expense.title || expense.category}`,
      detailName: expense.supplierOrPerson
    });
  }

  const expDate = new Date(expense.date);
  const fy = await findFiscalYearForDateDirect(expDate);

  if (existing && existing.id) {
    await db.journalEntries.update(existing.id, {
      date: expDate,
      fiscalYearId: fy?.id ?? existing.fiscalYearId,
      entryNature: existing.entryNature || 'normal',
      description: `سند هزینه/خرید #${expense.id}: ${expense.title || expense.category} (${expense.supplierOrPerson || 'عمومی'})`,
      totalDebit: expense.amount,
      totalCredit: expense.amount,
      lines
    });
    return existing.id;
  }

  const entryNumber = await getNextJournalEntryNumber();
  const id = await db.journalEntries.add({
    entryNumber,
    date: expDate,
    description: `سند هزینه/خرید #${expense.id}: ${expense.title || expense.category} (${expense.supplierOrPerson || 'عمومی'})`,
    status: 'permanent',
    referenceType: 'expense',
    referenceId: expense.id,
    fiscalYearId: fy?.id,
    entryNature: 'normal',
    createdBy: 'ثبت هزینه',
    totalDebit: expense.amount,
    totalCredit: expense.amount,
    lines,
    createdAt: new Date()
  });

  return id as number;
}

/**
 * حذف سند حسابداری مرتبط با فیش پرداختی حقوق
 */
export async function deleteSalaryJournalEntry(salaryId: number): Promise<void> {
  const existingEntries = await db.journalEntries.where('referenceType').equals('payroll')
    .and(e => e.referenceId === salaryId || e.referenceId === String(salaryId)).toArray();
  for (const entry of existingEntries) {
    if (entry.id) {
      await db.journalEntries.delete(entry.id);
    }
  }
}

/**
 * صدور یا بروزرسانی خودکار سند حسابداری دوبل برای پرداخت حقوق و دستمزد پرسنل
 */
export async function recordSalaryJournalEntry(salary: SalaryPayment): Promise<number | null> {
  if (!salary || (salary.totalPaid || 0) <= 0) return null;

  const existing = await db.journalEntries.where('referenceType').equals('payroll')
    .and(e => e.referenceId === salary.id || e.referenceId === String(salary.id)).first();

  const totalPaid = Math.round(Number(salary.totalPaid) || 0);
  const lines: JournalEntryLine[] = [
    {
      accountCode: '7001',
      accountName: 'حقوق و دستمزد پایه پرسنل',
      debit: totalPaid,
      credit: 0,
      description: `${salary.periodMonth || 'حقوق'} - ${salary.employeeName}`,
      detailName: salary.employeeName
    }
  ];

  if (salary.paymentMethod === 'cash') {
    lines.push({
      accountCode: '1001',
      accountName: 'صندوق‌های فروشگاه و سالن',
      debit: 0,
      credit: totalPaid,
      description: `پرداخت نقدی حقوق ${salary.employeeName}`,
      detailName: salary.cashBoxName || 'صندوق'
    });
  } else if (salary.paymentMethod === 'cheque') {
    lines.push({
      accountCode: '3101',
      accountName: 'چک‌های صادره سررسیدنشده',
      debit: 0,
      credit: totalPaid,
      description: `صدور چک بابت حقوق ${salary.employeeName}`,
      detailName: salary.employeeName
    });
  } else {
    lines.push({
      accountCode: '1002',
      accountName: 'حساب‌های بانکی و پوز',
      debit: 0,
      credit: totalPaid,
      description: `واریز بانکی حقوق ${salary.employeeName}`,
      detailName: salary.bankAccountName || 'حساب بانکی'
    });
  }

  const desc = `پرداخت حقوق و دستمزد: ${salary.employeeName} (${salary.periodMonth || 'دوره جاری'})`;
  const payDate = new Date(salary.paymentDate);
  const fy = await findFiscalYearForDateDirect(payDate);

  if (existing && existing.id) {
    await db.journalEntries.update(existing.id, {
      date: payDate,
      fiscalYearId: fy?.id ?? existing.fiscalYearId,
      entryNature: existing.entryNature || 'normal',
      description: desc,
      totalDebit: totalPaid,
      totalCredit: totalPaid,
      lines
    });
    return existing.id;
  }

  const entryNumber = await getNextJournalEntryNumber();
  const id = await db.journalEntries.add({
    entryNumber,
    date: payDate,
    description: desc,
    status: 'permanent',
    referenceType: 'payroll',
    referenceId: salary.id,
    fiscalYearId: fy?.id,
    entryNature: 'normal',
    createdBy: 'حسابداری حقوق',
    totalDebit: totalPaid,
    totalCredit: totalPaid,
    lines,
    createdAt: new Date()
  });

  return id as number;
}

/**
 * صدور خودکار سند حسابداری دوبل برای چک‌های دریافتی و پرداختی (دریافت/صدور، وصول، واگذاری، برگشت)
 */
export async function recordChequeJournalEntry(
  cheque: Cheque,
  event: 'received' | 'issued' | 'cleared' | 'transferred' | 'bounced',
  options?: { fromStatus?: Cheque['status']; eventDate?: Date }
): Promise<number | null> {
  const amt = toSafeMoney(cheque?.amount);
  if (!cheque || amt <= 0) return null;

  const lines: JournalEntryLine[] = [];
  let description = '';
  const fromStatus = options?.fromStatus;
  const eventDate = options?.eventDate
    ? new Date(options.eventDate)
    : event === 'cleared' && cheque.clearedDate
      ? new Date(cheque.clearedDate)
      : event === 'transferred' && cheque.transferredDate
        ? new Date(cheque.transferredDate)
        : event === 'bounced' && cheque.bounceDate
          ? new Date(cheque.bounceDate)
          : new Date(cheque.issueDate || new Date());

  if (cheque.type === 'paid') {
    if (event === 'issued' || event === 'received') {
      if (cheque.expenseId) {
        const expEntry = await db.journalEntries
          .where('referenceType')
          .equals('expense')
          .and(e => e.referenceId === cheque.expenseId || e.referenceId === String(cheque.expenseId))
          .first();
        if (expEntry?.lines?.some(l => l.accountCode === '3101' && l.credit > 0)) {
          return expEntry.id || null;
        }
      }
      lines.push({
        accountCode: '3001',
        accountName: 'بستانکاران تجاری و فروشندگان مواد اولیه',
        debit: amt,
        credit: 0,
        description: `صدور چک پرداختی #${cheque.chequeNumber} در وجه ${cheque.recipientName || 'تأمین‌کننده'}`,
        detailName: cheque.recipientName || 'تأمین‌کننده'
      });
      lines.push({
        accountCode: '3101',
        accountName: 'چک‌های صادره سررسیدنشده',
        debit: 0,
        credit: amt,
        description: `بابت چک صادره #${cheque.chequeNumber}`,
        detailName: cheque.recipientName || 'تأمین‌کننده'
      });
      description = `صدور چک پرداختی #${cheque.chequeNumber} به سررسید ${new Date(cheque.dueDate).toLocaleDateString('fa-IR')}`;
    } else if (event === 'cleared') {
      const clearSourceCode = fromStatus === 'bounced' ? '3102' : '3101';
      const clearSourceName = fromStatus === 'bounced' ? 'چک‌های صادره برگشتی و پرداخت‌نشده' : 'چک‌های صادره سررسیدنشده';
      lines.push({
        accountCode: clearSourceCode,
        accountName: clearSourceName,
        debit: amt,
        credit: 0,
        description: `پاس شدن چک صادره #${cheque.chequeNumber} در وجه ${cheque.recipientName || 'تأمین‌کننده'}`,
        detailName: cheque.recipientName || 'تأمین‌کننده'
      });
      lines.push({
        accountCode: '1002',
        accountName: 'حساب‌های بانکی و پوز',
        debit: 0,
        credit: amt,
        description: `کسر وجه چک صادره #${cheque.chequeNumber} از حساب بانکی`,
        detailName: cheque.bankName
      });
      description = `پاس شدن چک پرداختی #${cheque.chequeNumber} از بانک ${cheque.bankName}`;
    } else if (event === 'bounced') {
      if (fromStatus === 'cleared') {
        lines.push({
          accountCode: '1002',
          accountName: 'حساب‌های بانکی و پوز',
          debit: amt,
          credit: 0,
          description: `برگشت مبلغ چک صادره #${cheque.chequeNumber} به حساب بانکی`,
          detailName: cheque.bankName
        });
      } else {
        lines.push({
          accountCode: '3101',
          accountName: 'چک‌های صادره سررسیدنشده',
          debit: amt,
          credit: 0,
          description: `انتقال چک صادره #${cheque.chequeNumber} به سرفصل برگشتی`,
          detailName: cheque.recipientName || 'تأمین‌کننده'
        });
      }
      lines.push({
        accountCode: '3102',
        accountName: 'چک‌های صادره برگشتی و پرداخت‌نشده',
        debit: 0,
        credit: amt,
        description: `ثبت چک پرداختی برگشتی #${cheque.chequeNumber} (${cheque.bounceReason || 'کسری موجودی'})`,
        detailName: cheque.recipientName || 'تأمین‌کننده'
      });
      description = `برگشت چک پرداختی #${cheque.chequeNumber} (${cheque.bounceReason || 'کسری موجودی'})`;
    } else {
      return null;
    }
  } else {
    // Received cheques
    if (event === 'received') {
      if (cheque.orderId) {
        const posEntry = await db.journalEntries
          .where('referenceType')
          .equals('pos')
          .and(e => e.referenceId === cheque.orderId || e.referenceId === String(cheque.orderId))
          .first();
        if (posEntry?.lines?.some(l => l.accountCode === '1101' && l.debit > 0)) {
          return posEntry.id || null;
        }
      }
      lines.push({
        accountCode: '1101',
        accountName: 'چک‌های دریافتنی در جریان وصول',
        debit: amt,
        credit: 0,
        description: `دریافت چک صیادی #${cheque.chequeNumber} از ${cheque.drawerName}`,
        detailName: cheque.drawerName
      });
      lines.push({
        accountCode: '1201',
        accountName: 'بستانکاری و مطالبات از خریداران و مشتریان',
        debit: 0,
        credit: amt,
        description: `تسویه با چک صیادی #${cheque.chequeNumber}`,
        detailName: cheque.drawerName
      });
      description = `دریافت چک صیادی #${cheque.chequeNumber} به سررسید ${new Date(cheque.dueDate).toLocaleDateString('fa-IR')}`;
    } else if (event === 'cleared') {
      const creditCode = fromStatus === 'bounced' ? '1103' : '1101';
      const creditName = fromStatus === 'bounced' ? 'چک‌های دریافتنی واخواست‌شده / برگشتی' : 'چک‌های دریافتنی در جریان وصول';
      lines.push({
        accountCode: '1002',
        accountName: 'حساب‌های بانکی و پوز',
        debit: amt,
        credit: 0,
        description: `وصول چک صیادی #${cheque.chequeNumber} به حساب بانکی`,
        detailName: cheque.bankName
      });
      lines.push({
        accountCode: creditCode,
        accountName: creditName,
        debit: 0,
        credit: amt,
        description: `خروج چک #${cheque.chequeNumber} بابت وصول`,
        detailName: cheque.drawerName
      });
      description = `وصول چک صیادی #${cheque.chequeNumber} در بانک ${cheque.bankName}`;
    } else if (event === 'transferred') {
      const creditCode = fromStatus === 'bounced' ? '1103' : '1101';
      const creditName = fromStatus === 'bounced' ? 'چک‌های دریافتنی واخواست‌شده / برگشتی' : 'چک‌های دریافتنی در جریان وصول';
      lines.push({
        accountCode: '3001',
        accountName: 'بستانکاران تجاری و فروشندگان مواد اولیه',
        debit: amt,
        credit: 0,
        description: `واگذاری و خرج چک #${cheque.chequeNumber} به ${cheque.transferredTo}`,
        detailName: cheque.transferredTo
      });
      lines.push({
        accountCode: creditCode,
        accountName: creditName,
        debit: 0,
        credit: amt,
        description: `خروج چک واگذارشده #${cheque.chequeNumber}`,
        detailName: cheque.drawerName
      });
      description = `خرج و واگذاری چک صیادی #${cheque.chequeNumber} به ${cheque.transferredTo}`;
    } else if (event === 'bounced') {
      lines.push({
        accountCode: '1103',
        accountName: 'چک‌های دریافتنی واخواست‌شده / برگشتی',
        debit: amt,
        credit: 0,
        description: `برگشت چک #${cheque.chequeNumber} (علت: ${cheque.bounceReason || 'کسری موجودی'})`,
        detailName: cheque.drawerName
      });
      if (fromStatus === 'cleared') {
        lines.push({
          accountCode: '1002',
          accountName: 'حساب‌های بانکی و پوز',
          debit: 0,
          credit: amt,
          description: `کسر برگشتی چک واخواست‌شده #${cheque.chequeNumber} از بانک`,
          detailName: cheque.bankName
        });
      } else {
        lines.push({
          accountCode: '1101',
          accountName: 'چک‌های دریافتنی در جریان وصول',
          debit: 0,
          credit: amt,
          description: `خروج چک برگشتی #${cheque.chequeNumber} از جریان وصول`,
          detailName: cheque.drawerName
        });
      }
      description = `اعلام برگشت چک صیادی #${cheque.chequeNumber} (${cheque.bounceReason || 'کسری موجودی'})`;
    } else {
      return null;
    }
  }

  const fy = await findFiscalYearForDateDirect(eventDate);
  const entryNumber = await getNextJournalEntryNumber();
  const id = await db.journalEntries.add({
    entryNumber,
    date: eventDate,
    description,
    status: 'permanent',
    referenceType: 'cheque',
    referenceId: cheque.id,
    fiscalYearId: fy?.id ?? cheque.fiscalYearId,
    entryNature: 'normal',
    chequeEvent: event,
    createdBy: 'گردش چک',
    totalDebit: amt,
    totalCredit: amt,
    lines,
    createdAt: new Date()
  });

  return id as number;
}

/**
 * همگام‌سازی و صدور اسناد برای تمامی تراکنش‌های تاریخی که سند دوبل ندارند و تطبیق سال مالی اسناد
 */
export async function syncHistoricalJournalEntries(): Promise<{ generatedCount: number }> {
  let count = 0;

  // تطبیق fiscalYearId اسنادی که هنوز برچسب سال مالی ندارند (بدون تغییر تاریخ اسناد موجود)
  const fiscalYears = (await db.fiscalYears.toArray())
    .sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
  if (fiscalYears.length > 0) {
    const earliestFy = fiscalYears[0];
    const earliestEndMs = new Date(earliestFy.endDate).getTime();
    const allExistingEntries = await db.journalEntries.toArray();
    for (const je of allExistingEntries) {
      if ((je.fiscalYearId === undefined || je.fiscalYearId === null) && je.id) {
        const ms = new Date(je.date).getTime();
        const matchFy =
          fiscalYears.find(fy => ms >= new Date(fy.startDate).getTime() && ms <= new Date(fy.endDate).getTime()) ||
          (Number.isFinite(ms) && ms <= earliestEndMs ? earliestFy : undefined);
        if (matchFy?.id) {
          await db.journalEntries.update(je.id, {
            fiscalYearId: matchFy.id,
            entryNature: je.entryNature || 'normal'
          });
        }
      }
    }
  }

  // ۱. فاکتورهای فروش (به همراه تطبیق بهای تمام‌شده ۶۰۰۱)
  const orders = await db.orders.toArray();
  for (const order of orders) {
    if (order.status !== 'cancelled' && (order.total || 0) > 0) {
      const existing = await db.journalEntries.where('referenceType').equals('pos')
        .and(e => e.referenceId === order.id || e.referenceId === String(order.id)).first();
      if (!existing) {
        await recordSaleJournalEntry(order);
        count++;
      } else if ((order.cogsAmount || 0) > 0 && !existing.lines.some(l => l.accountCode === '6001')) {
        await recordSaleJournalEntry(order);
        count++;
      }
    }
  }

  // ۲. هزینه‌ها و خریدهای انبار
  const expenses = await db.expenses.toArray();
  for (const exp of expenses) {
    if (exp.amount > 0) {
      const existing = await db.journalEntries.where('referenceType').equals('expense')
        .and(e => e.referenceId === exp.id || e.referenceId === String(exp.id)).first();
      if (!existing) {
        await recordExpenseJournalEntry(exp);
        count++;
      }
    }
  }

  // ۳. فیش‌های پرداختی حقوق و دستمزد
  const salaries = await db.salaryPayments.toArray();
  for (const sal of salaries) {
    if ((sal.totalPaid || 0) > 0) {
      const existing = await db.journalEntries.where('referenceType').equals('payroll')
        .and(e => e.referenceId === sal.id || e.referenceId === String(sal.id)).first();
      if (!existing) {
        await recordSalaryJournalEntry(sal);
        count++;
      }
    }
  }

  // ۴. چک‌ها (دریافتی و پرداختی به تفکیک رخداد اولیه و وضعیت نهایی)
  const cheques = await db.cheques.toArray();
  for (const ch of cheques) {
    if (!ch.id || (ch.amount || 0) <= 0) continue;
    const chEntries = await db.journalEntries.where('referenceType').equals('cheque')
      .and(e => e.referenceId === ch.id || e.referenceId === String(ch.id)).toArray();

    // الف) سند اولیه دریافت / صدور
    const hasInitial = chEntries.some(e =>
      e.chequeEvent === 'received' ||
      e.chequeEvent === 'issued' ||
      e.lines.some(l => l.accountCode === '1101' && l.debit > 0) ||
      e.lines.some(l => l.accountCode === '3101' && l.credit > 0)
    );
    if (!hasInitial) {
      const createdId = await recordChequeJournalEntry(ch, ch.type === 'paid' ? 'issued' : 'received', {
        eventDate: new Date(ch.issueDate || ch.createdAt || new Date())
      });
      if (createdId) count++;
    }

    // ب) سند تغییر وضعیت (وصول / خرج / برگشت)
    if (ch.status === 'cleared') {
      const hasCleared = chEntries.some(e => e.chequeEvent === 'cleared' || e.description.includes('وصول چک') || e.description.includes('پاس شدن چک'));
      if (!hasCleared) {
        await recordChequeJournalEntry(ch, 'cleared', {
          fromStatus: 'pending',
          eventDate: new Date(ch.clearedDate || ch.dueDate || new Date())
        });
        count++;
      }
    } else if (ch.status === 'transferred' && ch.type === 'received') {
      const hasTransferred = chEntries.some(e => e.chequeEvent === 'transferred' || e.description.includes('خرج و واگذاری'));
      if (!hasTransferred) {
        await recordChequeJournalEntry(ch, 'transferred', {
          fromStatus: 'pending',
          eventDate: new Date(ch.transferredDate || ch.dueDate || new Date())
        });
        count++;
      }
    } else if (ch.status === 'bounced') {
      const hasBounced = chEntries.some(e => e.chequeEvent === 'bounced' || e.description.includes('برگشت چک'));
      if (!hasBounced) {
        await recordChequeJournalEntry(ch, 'bounced', {
          fromStatus: 'pending',
          eventDate: new Date(ch.bounceDate || ch.dueDate || new Date())
        });
        count++;
      }
    }
  }

  return { generatedCount: count };
}

// ============================================================================
// 4. FINANCIAL STATEMENTS REPORTING ENGINE
// ============================================================================

export interface TrialBalanceRow {
  code: string;
  name: string;
  level: AccountLevel;
  parentCode?: string;
  openingDebit: number;
  openingCredit: number;
  periodDebit: number;
  periodCredit: number;
  closingDebit: number;
  closingCredit: number;
  nature: AccountNature;
}

function doesEntryBelongToFiscalYear(entry: JournalEntry, fy: FiscalYear): boolean {
  if (entry.fiscalYearId !== undefined && entry.fiscalYearId !== null) {
    return Number(entry.fiscalYearId) === Number(fy.id);
  }
  const ms = new Date(entry.date).getTime();
  return ms >= new Date(fy.startDate).getTime() && ms <= new Date(fy.endDate).getTime();
}

/**
 * تراز آزمایشی استاندارد (۴ ستونی و ۶ ستونی) با تفکیک دقیق سال مالی و افتتاحیه/اختتامیه
 */
export async function getTrialBalance(params?: {
  fromDate?: Date;
  toDate?: Date;
  level?: AccountLevel;
  fiscalYearId?: number;
  includeClosingEntries?: boolean;
}): Promise<{
  rows: TrialBalanceRow[];
  totalOpeningDebit: number;
  totalOpeningCredit: number;
  totalPeriodDebit: number;
  totalPeriodCredit: number;
  totalClosingDebit: number;
  totalClosingCredit: number;
  isBalanced: boolean;
}> {
  const [accounts, entries, targetFy, allFiscalYears] = await Promise.all([
    db.chartOfAccounts.toArray(),
    db.journalEntries.toArray(),
    params?.fiscalYearId ? db.fiscalYears.get(params.fiscalYearId) : Promise.resolve(undefined),
    params?.fiscalYearId ? db.fiscalYears.toArray() : Promise.resolve([] as FiscalYear[])
  ]);

  const fyStartMs = targetFy ? new Date(targetFy.startDate).getTime() : 0;
  const fyEndMs = targetFy ? new Date(targetFy.endDate).getTime() : Infinity;
  const fromTime = params?.fromDate ? params.fromDate.getTime() : fyStartMs;
  const toTime = params?.toDate ? params.toDate.getTime() : fyEndMs;

  const hasEarlierFy = targetFy
    ? allFiscalYears.some(other => Number(other.id) !== Number(targetFy.id) && new Date(other.startDate).getTime() < fyStartMs)
    : false;

  const belongsToTargetFy = (entry: JournalEntry): boolean => {
    if (!targetFy) return true;
    if (doesEntryBelongToFiscalYear(entry, targetFy)) return true;
    if ((entry.entryNature || 'normal') === 'normal' && !hasEarlierFy && (entry.fiscalYearId === undefined || entry.fiscalYearId === null)) {
      return new Date(entry.date).getTime() <= fyEndMs;
    }
    return false;
  };

  const fyHasOpening = targetFy
    ? entries.some(e => Number(e.fiscalYearId) === Number(targetFy.id) && e.entryNature === 'opening')
    : false;

  const accountTotals = new Map<string, {
    openingDebit: number;
    openingCredit: number;
    periodDebit: number;
    periodCredit: number;
  }>();

  for (const acc of accounts) {
    accountTotals.set(acc.code, { openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0 });
  }

  for (const entry of entries) {
    const nature = entry.entryNature || 'normal';
    const entryTime = new Date(entry.date).getTime();

    // مدیریت اسناد بستن سود و زیان و اختتامیه
    if (nature === 'closing' || nature === 'profit_closing') {
      if (!params?.includeClosingEntries) continue;
      if (targetFy && !belongsToTargetFy(entry)) continue;
      if (!targetFy) continue; // در نمای تجمیعی کل تاریخ، اسناد اختتامیه مانده‌ها را صفر می‌کنند
    }

    let bucket: 'opening' | 'period' | 'skip' = 'skip';

    if (nature === 'opening') {
      if (targetFy) {
        if (belongsToTargetFy(entry)) {
          bucket = 'opening';
        }
      } else if (fromTime > 0 && entryTime < fromTime) {
        bucket = 'opening';
      }
    } else if (targetFy) {
      if (fyHasOpening) {
        // وقتی سال دارای سند افتتاحیه رسمی است، مانده‌های قبل در همان سند افتتاحیه آمده‌اند
        if (belongsToTargetFy(entry)) {
          if (entryTime < fromTime) bucket = 'opening';
          else if (entryTime <= toTime) bucket = 'period';
        }
      } else if (!hasEarlierFy) {
        // اولین سال مالی پایه (بدون سال مالی ماقبل، مثل ۱۴۰۵):
        // تمام اسناد عادی متعلق به این سال در دوره سال جاری منعکس می‌شوند
        if (belongsToTargetFy(entry)) {
          if (params?.fromDate && entryTime < fromTime) bucket = 'opening';
          else if (entryTime <= toTime) bucket = 'period';
        }
      } else {
        // سال مالی بعدی که هنوز سند افتتاحیه رسمی ندارد
        if (entryTime < fromTime) {
          bucket = 'opening';
        } else if (entryTime >= fromTime && entryTime <= toTime && belongsToTargetFy(entry)) {
          bucket = 'period';
        }
      }
    } else {
      if (entryTime < fromTime) {
        bucket = 'opening';
      } else if (entryTime >= fromTime && entryTime <= toTime) {
        bucket = 'period';
      }
    }

    if (bucket === 'skip') continue;

    for (const line of entry.lines) {
      const code = line.accountCode;
      const d = line.debit || 0;
      const c = line.credit || 0;

      const codesToUpdate = [
        code,
        code.slice(0, 4), // معین
        code.slice(0, 2), // کل
        code.slice(0, 1)  // گروه
      ].filter((v, idx, arr) => arr.indexOf(v) === idx && accountTotals.has(v));

      for (const targetCode of codesToUpdate) {
        const item = accountTotals.get(targetCode)!;
        if (bucket === 'opening') {
          item.openingDebit += d;
          item.openingCredit += c;
        } else {
          item.periodDebit += d;
          item.periodCredit += c;
        }
      }
    }
  }

  const rows: TrialBalanceRow[] = [];
  let totalOpeningDebit = 0;
  let totalOpeningCredit = 0;
  let totalPeriodDebit = 0;
  let totalPeriodCredit = 0;
  let totalClosingDebit = 0;
  let totalClosingCredit = 0;

  for (const acc of accounts) {
    if (params?.level && acc.level !== params.level) continue;

    const data = accountTotals.get(acc.code) || { openingDebit: 0, openingCredit: 0, periodDebit: 0, periodCredit: 0 };

    const netBalance = (data.openingDebit - data.openingCredit) + (data.periodDebit - data.periodCredit);
    const closingDebit = netBalance > 0 ? netBalance : 0;
    const closingCredit = netBalance < 0 ? Math.abs(netBalance) : 0;

    if (data.openingDebit > 0 || data.openingCredit > 0 || data.periodDebit > 0 || data.periodCredit > 0 || acc.level === 'group') {
      rows.push({
        code: acc.code,
        name: acc.name,
        level: acc.level,
        parentCode: acc.parentCode,
        openingDebit: data.openingDebit,
        openingCredit: data.openingCredit,
        periodDebit: data.periodDebit,
        periodCredit: data.periodCredit,
        closingDebit,
        closingCredit,
        nature: acc.nature
      });

      if (acc.level === 'group') {
        totalOpeningDebit += data.openingDebit;
        totalOpeningCredit += data.openingCredit;
        totalPeriodDebit += data.periodDebit;
        totalPeriodCredit += data.periodCredit;
        totalClosingDebit += closingDebit;
        totalClosingCredit += closingCredit;
      }
    }
  }

  rows.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));

  const isBalanced = Math.abs(totalPeriodDebit - totalPeriodCredit) < 1 && Math.abs(totalOpeningDebit - totalOpeningCredit) < 1;

  return {
    rows,
    totalOpeningDebit,
    totalOpeningCredit,
    totalPeriodDebit,
    totalPeriodCredit,
    totalClosingDebit,
    totalClosingCredit,
    isBalanced
  };
}

/**
 * ترازنامه استاندارد مالی (Balance Sheet)
 * معادله اساسی: دارایی‌ها = بدهی‌ها + حقوق صاحبان سهام و سرمایه
 */
export async function getBalanceSheet(asOfDateOrParams?: Date | { asOfDate?: Date; fiscalYearId?: number }): Promise<{
  currentAssets: { code: string; name: string; amount: number }[];
  totalCurrentAssets: number;
  nonCurrentAssets: { code: string; name: string; amount: number }[];
  totalNonCurrentAssets: number;
  totalAssets: number;

  currentLiabilities: { code: string; name: string; amount: number }[];
  totalCurrentLiabilities: number;

  equityItems: { code: string; name: string; amount: number }[];
  currentPeriodProfit: number;
  totalEquity: number;

  totalLiabilitiesAndEquity: number;
  isBalanced: boolean;
}> {
  const normalizedParams: { asOfDate?: Date; fiscalYearId?: number } =
    asOfDateOrParams instanceof Date
      ? { asOfDate: asOfDateOrParams }
      : asOfDateOrParams === undefined
      ? {}
      : asOfDateOrParams;

  const [trial, pAndL, targetFy, allEntries, allFiscalYears] = await Promise.all([
    getTrialBalance({
      toDate: normalizedParams.asOfDate,
      fiscalYearId: normalizedParams.fiscalYearId,
      level: 'ledger',
      includeClosingEntries: false
    }),
    getProfitAndLossStatement({
      toDate: normalizedParams.asOfDate,
      fiscalYearId: normalizedParams.fiscalYearId
    }),
    normalizedParams.fiscalYearId ? db.fiscalYears.get(normalizedParams.fiscalYearId) : Promise.resolve(undefined),
    db.journalEntries.toArray(),
    normalizedParams.fiscalYearId ? db.fiscalYears.toArray() : Promise.resolve([] as FiscalYear[])
  ]);

  const currentAssets: { code: string; name: string; amount: number }[] = [];
  let totalCurrentAssets = 0;

  const nonCurrentAssets: { code: string; name: string; amount: number }[] = [];
  let totalNonCurrentAssets = 0;

  const currentLiabilities: { code: string; name: string; amount: number }[] = [];
  let totalCurrentLiabilities = 0;

  const equityItems: { code: string; name: string; amount: number }[] = [];
  let totalEquityBase = 0;

  for (const row of trial.rows) {
    const net = row.closingDebit - row.closingCredit;
    if (Math.abs(net) === 0) continue;

    if (row.code.startsWith('1')) {
      currentAssets.push({ code: row.code, name: row.name, amount: net });
      totalCurrentAssets += net;
    } else if (row.code.startsWith('2')) {
      nonCurrentAssets.push({ code: row.code, name: row.name, amount: net });
      totalNonCurrentAssets += net;
    } else if (row.code.startsWith('3')) {
      // حساب با ماهیت بستانکار (در صورت مانده بدهکار، با علامت منفی لحاظ شود تا معادله تراز همیشه دقیق بماند)
      const liabAmount = -net;
      currentLiabilities.push({ code: row.code, name: row.name, amount: liabAmount });
      totalCurrentLiabilities += liabAmount;
    } else if (row.code.startsWith('4')) {
      const eqAmount = -net;
      equityItems.push({ code: row.code, name: row.name, amount: eqAmount });
      totalEquityBase += eqAmount;
    }
  }

  // اگر سال مالی انتخابی هنوز فاقد سند افتتاحیه از سال قبل باشد و سال مالی قبل از آن وجود داشته باشد (مثلاً ۱۴۰۶ پیش از بستن ۱۴۰۵)
  // سود و زیان حساب‌های موقت قبل از شروع این سال مالی را جهت حفظ تراز کامل در حقوق صاحبان سهام نشان می‌دهیم
  if (targetFy) {
    const fyStartMs = new Date(targetFy.startDate).getTime();
    const hasEarlierFy = allFiscalYears.some(
      other => Number(other.id) !== Number(targetFy.id) && new Date(other.startDate).getTime() < fyStartMs
    );
    const fyHasOpening = allEntries.some(
      e => Number(e.fiscalYearId) === Number(targetFy.id) && e.entryNature === 'opening'
    );
    if (hasEarlierFy && !fyHasOpening) {
      let priorNetTemp = 0;
      for (const e of allEntries) {
        const n = e.entryNature || 'normal';
        if (n !== 'normal') continue;
        if (new Date(e.date).getTime() >= fyStartMs) continue;
        for (const l of e.lines || []) {
          if (/^[5678]/.test(l.accountCode)) {
            priorNetTemp += (l.credit || 0) - (l.debit || 0);
          }
        }
      }
      if (Math.abs(priorNetTemp) > 0) {
        equityItems.push({
          code: '4101-prior',
          name: 'سود (زیان) سنوات قبل (در انتظار بستن سال پیش)',
          amount: priorNetTemp
        });
        totalEquityBase += priorNetTemp;
      }
    }
  }

  const currentPeriodProfit = pAndL.netProfit;
  const totalEquity = totalEquityBase + currentPeriodProfit;
  const totalAssets = totalCurrentAssets + totalNonCurrentAssets;
  const totalLiabilitiesAndEquity = totalCurrentLiabilities + totalEquity;

  const isBalanced = Math.abs(totalAssets - totalLiabilitiesAndEquity) < 100;

  return {
    currentAssets,
    totalCurrentAssets,
    nonCurrentAssets,
    totalNonCurrentAssets,
    totalAssets,
    currentLiabilities,
    totalCurrentLiabilities,
    equityItems,
    currentPeriodProfit,
    totalEquity,
    totalLiabilitiesAndEquity,
    isBalanced
  };
}

/**
 * صورت سود و زیان چندمرحله‌ای استاندارد (Profit & Loss / Income Statement)
 */
export async function getProfitAndLossStatement(params?: {
  fromDate?: Date;
  toDate?: Date;
  fiscalYearId?: number;
}): Promise<{
  grossSales: number;
  salesDiscounts: number;
  netRevenue: number;

  cogsDirectMaterials: number;
  cogsWastage: number;
  totalCogs: number;

  grossProfit: number;
  grossMarginPercent: number;

  salariesExpense: number;
  rentExpense: number;
  utilitiesExpense: number;
  marketingExpense: number;
  deliveryExpense: number;
  otherOperatingExpenses: number;
  totalOperatingExpenses: number;

  operatingProfit: number;
  operatingMarginPercent: number;

  nonOperatingIncome: number;
  nonOperatingExpenses: number;
  netNonOperating: number;

  netProfit: number;
  netMarginPercent: number;
}> {
  const trial = await getTrialBalance({
    fromDate: params?.fromDate,
    toDate: params?.toDate,
    fiscalYearId: params?.fiscalYearId,
    level: 'subsidiary',
    includeClosingEntries: false
  });

  let grossSales = 0;
  let salesDiscounts = 0;
  let cogsDirectMaterials = 0;
  let cogsWastage = 0;
  let salariesExpense = 0;
  let rentExpense = 0;
  let utilitiesExpense = 0;
  let marketingExpense = 0;
  let deliveryExpense = 0;
  let otherOperatingExpenses = 0;
  let nonOperatingIncome = 0;
  let nonOperatingExpenses = 0;

  for (const r of trial.rows) {
    if (r.code === '5001') {
      grossSales += r.periodCredit - r.periodDebit;
    } else if (r.code === '5002') {
      salesDiscounts += r.periodDebit - r.periodCredit;
    } else if (r.code === '6001') {
      cogsDirectMaterials += r.periodDebit - r.periodCredit;
    } else if (r.code === '6002') {
      cogsWastage += r.periodDebit - r.periodCredit;
    } else if (r.code.startsWith('70')) {
      salariesExpense += r.periodDebit - r.periodCredit;
    } else if (r.code.startsWith('71')) {
      rentExpense += r.periodDebit - r.periodCredit;
    } else if (r.code.startsWith('72')) {
      utilitiesExpense += r.periodDebit - r.periodCredit;
    } else if (r.code.startsWith('73')) {
      marketingExpense += r.periodDebit - r.periodCredit;
    } else if (r.code.startsWith('74')) {
      deliveryExpense += r.periodDebit - r.periodCredit;
    } else if (r.code.startsWith('75')) {
      otherOperatingExpenses += r.periodDebit - r.periodCredit;
    } else if (r.code === '8001') {
      nonOperatingIncome += r.periodCredit - r.periodDebit;
    } else if (r.code === '8002') {
      nonOperatingExpenses += r.periodDebit - r.periodCredit;
    }
  }

  const netRevenue = Math.max(0, grossSales - salesDiscounts);
  const totalCogs = cogsDirectMaterials + cogsWastage;
  const grossProfit = netRevenue - totalCogs;
  const grossMarginPercent = netRevenue > 0 ? (grossProfit / netRevenue) * 100 : 0;

  const totalOperatingExpenses =
    salariesExpense + rentExpense + utilitiesExpense +
    marketingExpense + deliveryExpense + otherOperatingExpenses;

  const operatingProfit = grossProfit - totalOperatingExpenses;
  const operatingMarginPercent = netRevenue > 0 ? (operatingProfit / netRevenue) * 100 : 0;

  const netNonOperating = nonOperatingIncome - nonOperatingExpenses;
  const netProfit = operatingProfit + netNonOperating;
  const netMarginPercent = netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0;

  return {
    grossSales,
    salesDiscounts,
    netRevenue,
    cogsDirectMaterials,
    cogsWastage,
    totalCogs,
    grossProfit,
    grossMarginPercent,
    salariesExpense,
    rentExpense,
    utilitiesExpense,
    marketingExpense,
    deliveryExpense,
    otherOperatingExpenses,
    totalOperatingExpenses,
    operatingProfit,
    operatingMarginPercent,
    nonOperatingIncome,
    nonOperatingExpenses,
    netNonOperating,
    netProfit,
    netMarginPercent
  };
}

/**
 * دفتر کل و دفتر معین برای یک حساب معین با پشتیبانی از سال مالی
 */
export async function getGeneralLedger(params: {
  accountCode: string;
  fromDate?: Date;
  toDate?: Date;
  fiscalYearId?: number;
  includeClosingEntries?: boolean;
}): Promise<{
  account: ChartOfAccount | null;
  openingBalance: number;
  articles: Array<{
    entryId: number;
    entryNumber: number;
    date: Date;
    description: string;
    debit: number;
    credit: number;
    runningBalance: number;
    status: 'debtor' | 'creditor' | 'settled';
    detailName?: string;
    entryNature?: JournalEntryNature;
  }>;
  totalPeriodDebit: number;
  totalPeriodCredit: number;
  closingBalance: number;
}> {
  const [account, allEntries, targetFy] = await Promise.all([
    db.chartOfAccounts.where('code').equals(params.accountCode).first().then(r => r || null),
    db.journalEntries.orderBy('date').toArray(),
    params.fiscalYearId ? db.fiscalYears.get(params.fiscalYearId) : Promise.resolve(undefined)
  ]);

  const fyStartMs = targetFy ? new Date(targetFy.startDate).getTime() : 0;
  const fyEndMs = targetFy ? new Date(targetFy.endDate).getTime() : Infinity;
  const fromTime = params.fromDate ? params.fromDate.getTime() : fyStartMs;
  const toTime = params.toDate ? params.toDate.getTime() : fyEndMs;

  const fyHasOpening = targetFy
    ? allEntries.some(e => Number(e.fiscalYearId) === Number(targetFy.id) && e.entryNature === 'opening')
    : false;

  let openingBalance = 0;
  const periodArticles: Array<{
    entryId: number;
    entryNumber: number;
    date: Date;
    description: string;
    debit: number;
    credit: number;
    runningBalance: number;
    status: 'debtor' | 'creditor' | 'settled';
    detailName?: string;
    entryNature?: JournalEntryNature;
  }> = [];

  let sumDebit = 0;
  let sumCredit = 0;

  for (const entry of allEntries) {
    const nature = entry.entryNature || 'normal';
    const entryTime = new Date(entry.date).getTime();

    if (nature === 'closing' || nature === 'profit_closing') {
      if (!params.includeClosingEntries) continue;
      if (targetFy && !doesEntryBelongToFiscalYear(entry, targetFy)) continue;
      if (!targetFy) continue;
    }

    let bucket: 'opening' | 'period' | 'skip' = 'skip';
    if (nature === 'opening') {
      if (targetFy && doesEntryBelongToFiscalYear(entry, targetFy)) {
        bucket = 'opening';
      } else if (!targetFy && fromTime > 0 && entryTime < fromTime) {
        bucket = 'opening';
      }
    } else if (targetFy) {
      if (fyHasOpening) {
        if (doesEntryBelongToFiscalYear(entry, targetFy)) {
          if (entryTime < fromTime) bucket = 'opening';
          else if (entryTime <= toTime) bucket = 'period';
        }
      } else {
        if (entryTime < fromTime) {
          bucket = 'opening';
        } else if (entryTime >= fromTime && entryTime <= toTime && doesEntryBelongToFiscalYear(entry, targetFy)) {
          bucket = 'period';
        }
      }
    } else {
      if (entryTime < fromTime) {
        bucket = 'opening';
      } else if (entryTime >= fromTime && entryTime <= toTime) {
        bucket = 'period';
      }
    }

    if (bucket === 'skip') continue;

    for (const line of entry.lines) {
      if (line.accountCode === params.accountCode || line.accountCode.startsWith(params.accountCode)) {
        const d = line.debit || 0;
        const c = line.credit || 0;

        if (bucket === 'opening') {
          openingBalance += (d - c);
        } else {
          periodArticles.push({
            entryId: entry.id!,
            entryNumber: entry.entryNumber,
            date: new Date(entry.date),
            description: line.description || entry.description,
            debit: d,
            credit: c,
            runningBalance: 0,
            status: 'settled',
            detailName: line.detailName,
            entryNature: nature
          });
          sumDebit += d;
          sumCredit += c;
        }
      }
    }
  }

  let currentBalance = openingBalance;
  const articles = periodArticles.map(art => {
    currentBalance += (art.debit - art.credit);
    const status: 'debtor' | 'creditor' | 'settled' =
      currentBalance > 0 ? 'debtor' : currentBalance < 0 ? 'creditor' : 'settled';

    return {
      ...art,
      runningBalance: Math.abs(currentBalance),
      status
    };
  });

  return {
    account,
    openingBalance,
    articles,
    totalPeriodDebit: sumDebit,
    totalPeriodCredit: sumCredit,
    closingBalance: currentBalance
  };
}

// ============================================================================
// 5. EXCEL EXPORT HELPER (XLSX با UTF-8 و فرمول‌های محاسباتی)
// ============================================================================

/**
 * خروجی اکسل کامل گزارشات مالی
 */
export function exportFinancialStatementToExcel(params: {
  reportTitle: string;
  headers: string[];
  rows: (string | number)[][];
  fileName: string;
  sheetName?: string;
}): void {
  const wsData = [
    [params.reportTitle],
    [`تاریخ تولید گزارش: ${new Date().toLocaleDateString('fa-IR')} - سامانه حسابداری آرکا`],
    [],
    params.headers,
    ...params.rows
  ];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(wsData);

  // تنظیم RTL برای نمایش استاندارد در اکسل فارسی
  ws['!views'] = [{ rightToLeft: true }];

  XLSX.utils.book_append_sheet(wb, ws, params.sheetName || 'گزارش مالی');
  XLSX.writeFile(wb, `${params.fileName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}


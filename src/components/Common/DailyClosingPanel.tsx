import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useReactToPrint } from 'react-to-print';
import DatePicker from 'react-multi-date-picker';
import persian from 'react-date-object/calendars/persian';
import persian_fa from 'react-date-object/locales/persian_fa';
import DateObject from 'react-date-object';
import { format as formatJalali, subDays } from 'date-fns-jalali';
import {
  AlertTriangle,
  Banknote,
  Building2,
  Calculator,
  Calendar,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  History,
  Landmark,
  Lock,
  LockOpen,
  Printer,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { DailyClosingThermalReceipt } from './DailyClosingThermalReceipt';
import { db, DailyClosing } from '../../lib/db';
import { useAuth } from '../../context/AuthContext';
import { useFiscalYear } from '../../context/FiscalYearContext';
import { isDateInFiscalYear } from '../../lib/fiscalYearService';
import { formatCurrency, getCurrencyLabel, toSafeMoney } from '../../lib/utils';
import { exportMultipleSheetsToExcel, printReportPDF } from '../../lib/reportExporter';
import {
  closeDailyRegister,
  computeDailyRegisterSummaryFromData,
  dateKeyToLocalDate,
  reopenDailyRegister,
  toLocalDateKey,
  toLocalNoonDate,
} from '../../lib/dailyClosingService';

interface DailyClosingPanelProps {
  compact?: boolean;
  initialDate?: Date;
  canClose?: boolean;
  onClosingSaved?: (closing: DailyClosing) => void;
}

function formatCardOrAccountSubtitle(cardNumber?: string, accountNumber?: string): string {
  const card = (cardNumber || '').replace(/\s+/g, '');
  if (card.length >= 4) {
    return `کارت •••• ${card.slice(-4)}`;
  }
  const acc = (accountNumber || '').trim();
  if (acc.length >= 4) {
    return `حساب ${acc}`;
  }
  return '';
}

function formatSignedCurrency(val: number): string {
  const safe = toSafeMoney(val);
  if (safe > 0) return `+ ${formatCurrency(safe)}`;
  if (safe < 0) return `- ${formatCurrency(Math.abs(safe))}`;
  return formatCurrency(0);
}

export default function DailyClosingPanel({
  compact = false,
  initialDate,
  canClose = true,
  onClosingSaved,
}: DailyClosingPanelProps) {
  const { currentUser } = useAuth();
  const { fiscalYears } = useFiscalYear();

  const [selectedDate, setSelectedDate] = useState<Date>(() => toLocalNoonDate(initialDate || new Date()));

  useEffect(() => {
    if (initialDate) {
      setSelectedDate(toLocalNoonDate(initialDate));
    }
  }, [initialDate?.getTime()]);

  const selectedDateKey = useMemo(() => toLocalDateKey(selectedDate), [selectedDate]);
  const todayKey = toLocalDateKey(new Date());
  const yesterdayKey = toLocalDateKey(subDays(new Date(), 1));

  // Reactive live queries so every POS checkout, expense, bank transfer, or closing reflects instantly
  const orders = useLiveQuery(() => db.orders.toArray(), [], []);
  const expenses = useLiveQuery(() => db.expenses.toArray(), [], []);
  const salaryPayments = useLiveQuery(() => db.salaryPayments.toArray(), [], []);
  const bankAccounts = useLiveQuery(() => db.bankAccounts.toArray(), [], []);
  const cashBoxes = useLiveQuery(() => db.cashBoxes.toArray(), [], []);
  const financialTransactions = useLiveQuery(() => db.financialTransactions.toArray(), [], []);
  const allClosings = useLiveQuery(() => db.dailyClosings.toArray(), [], []);
  const settings = useLiveQuery(() => db.settings.toCollection().first(), [], undefined);

  const existingClosing = useMemo(() => {
    const matches = allClosings
      .filter(c => c.dateKey === selectedDateKey)
      .sort(
        (a, b) =>
          new Date(b.updatedAt || b.closedAt).getTime() - new Date(a.updatedAt || a.closedAt).getTime()
      );
    return matches[0] || null;
  }, [allClosings, selectedDateKey]);

  const previousClosedClosing = useMemo(() => {
    return (
      allClosings
        .filter(c => c.dateKey < selectedDateKey && c.status === 'closed')
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey))[0] || null
    );
  }, [allClosings, selectedDateKey]);

  const summary = useMemo(() => {
    return computeDailyRegisterSummaryFromData({
      targetDate: selectedDate,
      orders,
      expenses,
      salaryPayments,
      bankAccounts,
      cashBoxes,
      financialTransactions,
      existingClosing,
      previousClosedClosing,
    });
  }, [
    selectedDate,
    orders,
    expenses,
    salaryPayments,
    bankAccounts,
    cashBoxes,
    financialTransactions,
    existingClosing,
    previousClosedClosing,
  ]);

  const matchingFiscalYear = useMemo(() => {
    return fiscalYears.find(fy => isDateInFiscalYear(selectedDate, fy, fiscalYears)) || null;
  }, [fiscalYears, selectedDate]);

  const isSelectedFyClosed = matchingFiscalYear?.status === 'closed';
  const isDayClosed = summary.existingClosing?.status === 'closed';

  // Form states synced cleanly per selected date / existing closing record
  const [openingCashInput, setOpeningCashInput] = useState<string>('');
  const [physicalCashInput, setPhysicalCashInput] = useState<string>('');
  const [notesInput, setNotesInput] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);
  const [confirmReopen, setConfirmReopen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  useEffect(() => {
    setConfirmReopen(false);
    setFeedback(null);
    if (existingClosing) {
      setOpeningCashInput(String(toSafeMoney(existingClosing.openingCash)));
      setPhysicalCashInput(String(toSafeMoney(existingClosing.physicalCashCount)));
      setNotesInput(existingClosing.notes || '');
    } else {
      setOpeningCashInput(String(Math.max(0, summary.ledgerOpeningCash)));
      setPhysicalCashInput('');
      setNotesInput('');
    }
  }, [selectedDateKey, existingClosing?.id, existingClosing?.updatedAt, existingClosing?.status]);

  // If still unclosed and ledger opening updates before user edits, keep openingCash aligned cleanly
  useEffect(() => {
    if (!existingClosing && openingCashInput === '') {
      setOpeningCashInput(String(Math.max(0, summary.ledgerOpeningCash)));
    }
  }, [summary.ledgerOpeningCash, existingClosing]);

  const parsedOpeningCash = toSafeMoney(openingCashInput || 0);
  const expectedBookCash = toSafeMoney(parsedOpeningCash + summary.netCashDayChange);
  const hasPhysicalInput = physicalCashInput.trim() !== '';
  const parsedPhysicalCash = hasPhysicalInput ? toSafeMoney(physicalCashInput) : null;
  const cashDiscrepancy = parsedPhysicalCash !== null ? toSafeMoney(parsedPhysicalCash - expectedBookCash) : null;

  // Detect whether live totals drifted after closing (e.g., an invoice was added/edited after register closed)
  const postCloseDrift = useMemo(() => {
    if (!existingClosing || existingClosing.status !== 'closed') return null;
    const cardDiff = toSafeMoney(summary.totalCardSales - existingClosing.totalCardSales);
    const cashDiff = toSafeMoney(summary.totalCashSales - existingClosing.totalCashSales);
    if (cardDiff === 0 && cashDiff === 0) return null;
    return { cardDiff, cashDiff };
  }, [existingClosing, summary.totalCardSales, summary.totalCashSales]);

  const closedHistory = useMemo(() => {
    return [...allClosings].sort((a, b) => b.dateKey.localeCompare(a.dateKey)).slice(0, 20);
  }, [allClosings]);

  const currencyLabel = getCurrencyLabel();

  const handleCloseDay = async () => {
    if (!canClose || isSelectedFyClosed) return;
    if (!hasPhysicalInput || parsedPhysicalCash === null) {
      setFeedback({
        type: 'error',
        message: 'لطفاً قبل از بستن صندوق، مبلغ اسکناس شمارش‌شده داخل کشو را وارد کنید.',
      });
      return;
    }

    setIsSaving(true);
    setFeedback(null);
    try {
      const saved = await closeDailyRegister({
        targetDate: selectedDate,
        openingCash: parsedOpeningCash,
        physicalCashCount: parsedPhysicalCash,
        notes: notesInput,
        closedByName: currentUser?.name || currentUser?.username || 'صندوق‌دار',
        closedByUsername: currentUser?.username || 'pos',
      });
      setFeedback({
        type: 'success',
        message: `صندوق روز ${saved.jalaliDate} با موفقیت بسته و ثبت شد.`,
      });
      onClosingSaved?.(saved);
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'خطا در ثبت بستن صندوق روزانه.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleReopenDay = async () => {
    if (!canClose || isSelectedFyClosed || !existingClosing?.id) return;
    setIsSaving(true);
    setFeedback(null);
    try {
      const updated = await reopenDailyRegister({
        closingId: existingClosing.id,
        reopenedByName: currentUser?.name || currentUser?.username || 'مدیر',
      });
      setConfirmReopen(false);
      setFeedback({
        type: 'success',
        message: `صندوق روز ${updated.jalaliDate} مجدداً باز شد و آماده ویرایش و بستن مجدد است.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        message: err?.message || 'خطا در بازگشایی صندوق.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportExcel = () => {
    const overviewSheet = [
      { 'شاخص': 'تاریخ شمسی', 'مقدار': summary.jalaliDate },
      { 'شاخص': 'وضعیت صندوق', 'مقدار': isDayClosed ? 'بسته‌شده' : 'باز' },
      { 'شاخص': 'تعداد فاکتورهای تسویه‌شده', 'مقدار': summary.ordersCount },
      { 'شاخص': `جمع فروش کارتخوان (همه کارت‌ها) (${currencyLabel})`, 'مقدار': summary.totalCardSales },
      { 'شاخص': `جمع فروش نقدی صندوق (${currencyLabel})`, 'مقدار': summary.totalCashSales },
      { 'شاخص': `جمع فروش کارتخوان + نقدی صندوق (${currencyLabel})`, 'مقدار': summary.combinedCardAndCashSales },
      { 'شاخص': `جمع سایر واریزی‌های بانکی (${currencyLabel})`, 'مقدار': summary.totalOtherInflowsBank },
      { 'شاخص': `جمع خروجی‌های بانکی (${currencyLabel})`, 'مقدار': summary.totalBankOutflows },
      { 'شاخص': `خروجی‌های نقدی صندوق (${currencyLabel})`, 'مقدار': summary.totalCashOutflows },
      { 'شاخص': `جمع مانده پایان روز کارت‌ها و بانک‌ها (${currencyLabel})`, 'مقدار': summary.totalBankEndBalances },
      { 'شاخص': `جمع مانده پایان روز صندوق‌های نقدی (${currencyLabel})`, 'مقدار': summary.totalCashEndBalances },
      { 'شاخص': `جمع کل مانده کارت‌ها + صندوق‌ها (${currencyLabel})`, 'مقدار': summary.combinedBankAndCashBalances },
      { 'شاخص': `موجودی اول روز صندوق (${currencyLabel})`, 'مقدار': parsedOpeningCash },
      { 'شاخص': `مانده دفتری مورد انتظار صندوق (${currencyLabel})`, 'مقدار': expectedBookCash },
      { 'شاخص': `مبلغ شمارش‌شده فیزیکی (${currencyLabel})`, 'مقدار': parsedPhysicalCash ?? 'ثبت‌نشده' },
      { 'شاخص': `مغایرت نقدی (${currencyLabel})`, 'مقدار': cashDiscrepancy ?? 'ثبت‌نشده' },
    ];

    const bankSheet = summary.bankBreakdown.map(b => ({
      'نام بانک / کارت': b.bankName,
      'شماره کارت / حساب': formatCardOrAccountSubtitle(b.cardNumber, b.accountNumber) || '-',
      'تعداد تراکنش پوز': b.cardSalesCount,
      [`فروش کارتخوان روز (${currencyLabel})`]: b.cardSalesAmount,
      [`سایر واریزی‌ها (${currencyLabel})`]: b.otherInflows,
      [`خروجی‌های حساب (${currencyLabel})`]: b.outflows,
      [`تغییر خالص روز (${currencyLabel})`]: b.netDayChange,
      [`مانده پایان روز کارت/حساب (${currencyLabel})`]: b.endOfDayBalance,
      [`مانده فعلی لحظه‌ای (${currencyLabel})`]: b.liveBalance,
    }));

    const cashSheet = summary.cashBoxBreakdown.map(c => ({
      'نام صندوق': c.name,
      'تحویل‌دار': c.cashierName || '-',
      'تعداد فیش نقدی': c.cashSalesCount,
      [`فروش نقدی روز (${currencyLabel})`]: c.cashSalesAmount,
      [`سایر واریزی‌های صندوق (${currencyLabel})`]: c.otherInflows,
      [`هزینه‌های نقدی (${currencyLabel})`]: c.cashExpenses,
      [`حقوق و مساعده نقدی (${currencyLabel})`]: c.cashSalaries,
      [`سایر خروجی‌ها (${currencyLabel})`]: c.otherOutflows,
      [`تغییر خالص روز (${currencyLabel})`]: c.netDayChange,
      [`مانده پایان روز صندوق (${currencyLabel})`]: c.endOfDayBalance,
    }));

    exportMultipleSheetsToExcel(
      [
        { name: 'خلاصه و جمع با صندوق', data: overviewSheet },
        { name: 'تفکیک کارت‌ها و بانک‌ها', data: bankSheet },
        { name: 'تفکیک صندوق‌های نقدی', data: cashSheet },
      ],
      `بستن_صندوق_${summary.jalaliDate.replace(/\//g, '-')}`
    );
  };

  const handlePrintZReport = () => {
    const cards = [
      { label: 'جمع فروش کارتخوان (پوز)', value: formatCurrency(summary.totalCardSales) },
      { label: 'جمع فروش نقدی صندوق', value: formatCurrency(summary.totalCashSales) },
      { label: 'جمع فروش کارتخوان + صندوق', value: formatCurrency(summary.combinedCardAndCashSales) },
      { label: 'جمع مانده کارت‌ها + صندوق‌ها', value: formatCurrency(summary.combinedBankAndCashBalances) },
    ];

    const bankRows = summary.bankBreakdown.map(b => [
      `${b.bankName}${b.cardNumber ? ` (${formatCardOrAccountSubtitle(b.cardNumber, b.accountNumber)})` : ''}`,
      `${b.cardSalesCount.toLocaleString('fa-IR')} فیش`,
      formatCurrency(b.cardSalesAmount),
      formatCurrency(b.otherInflows),
      formatCurrency(b.outflows),
      formatCurrency(b.endOfDayBalance),
    ]);
    bankRows.push([
      'جمع کل کارت‌ها و حساب‌های بانکی',
      `${summary.bankBreakdown.reduce((s, b) => s + b.cardSalesCount, 0).toLocaleString('fa-IR')} فیش`,
      formatCurrency(summary.totalCardSales),
      formatCurrency(summary.totalOtherInflowsBank),
      formatCurrency(summary.totalBankOutflows),
      formatCurrency(summary.totalBankEndBalances),
    ]);

    const cashRows = summary.cashBoxBreakdown.map(c => [
      c.name,
      formatCurrency(c.cashSalesAmount),
      formatCurrency(c.otherInflows),
      formatCurrency(c.cashExpenses + c.cashSalaries + c.otherOutflows),
      formatSignedCurrency(c.netDayChange),
      formatCurrency(c.endOfDayBalance),
    ]);
    cashRows.push([
      'جمع کل صندوق‌های نقدی',
      formatCurrency(summary.totalCashSales),
      formatCurrency(summary.totalCashOtherInflows),
      formatCurrency(summary.totalCashOutflows),
      formatSignedCurrency(summary.netCashDayChange),
      formatCurrency(summary.totalCashEndBalances),
    ]);

    const reconciliationRows: (string | number)[][] = [
      ['جمع فروش کارتخوان (همه کارت‌ها)', formatCurrency(summary.totalCardSales)],
      ['جمع فروش نقدی صندوق', formatCurrency(summary.totalCashSales)],
      ['جمع فروش کارتخوان + نقدی صندوق', formatCurrency(summary.combinedCardAndCashSales)],
      ['جمع مانده پایان روز کارت‌ها / بانک‌ها', formatCurrency(summary.totalBankEndBalances)],
      ['جمع مانده پایان روز صندوق‌های نقدی', formatCurrency(summary.totalCashEndBalances)],
      ['جمع کل مانده کارت‌ها + صندوق‌ها', formatCurrency(summary.combinedBankAndCashBalances)],
      ['موجودی اولیه اول روز صندوق', formatCurrency(parsedOpeningCash)],
      ['تغییر خالص نقدی امروز', formatSignedCurrency(summary.netCashDayChange)],
      ['مانده دفتری مورد انتظار صندوق', formatCurrency(expectedBookCash)],
      [
        'مبلغ شمارش‌شده فیزیکی کشو',
        parsedPhysicalCash !== null ? formatCurrency(parsedPhysicalCash) : 'ثبت‌نشده',
      ],
      [
        'مغایرت صندوق',
        cashDiscrepancy !== null ? formatSignedCurrency(cashDiscrepancy) : 'ثبت‌نشده',
      ],
    ];

    printReportPDF(
      `گزارش بستن صندوق روزانه (${summary.jalaliDate})`,
      `تفکیک کارتخوان هر بانک، مانده پایان روز حساب‌ها و جمع نهایی با صندوق نقدی`,
      cards,
      [
        {
          title: 'تفکیک واریزی و مانده کارت‌ها / حساب‌های بانکی',
          headers: ['نام بانک / کارت', 'تعداد', 'فروش کارتخوان', 'سایر واریزی', 'خروجی', 'مانده پایان روز'],
          rows: bankRows,
        },
        {
          title: 'گردش و مانده صندوق‌های نقدی',
          headers: ['نام صندوق', 'فروش نقدی', 'سایر واریزی', 'خروجی نقدی', 'تغییر خالص', 'مانده پایان روز'],
          rows: cashRows,
        },
        {
          title: 'جمع نهایی با صندوق و تسویه اسکناس',
          headers: ['شرح ردیف', `مبلغ (${currencyLabel})`],
          rows: reconciliationRows,
        },
      ],
      settings?.restaurantName || 'آرکا سیستم',
      {
        reportTypeLabel: 'گزارش Z-Report بستن صندوق روزانه',
        metaLines: [
          `تاریخ صندوق: ${summary.jalaliDate}`,
          `وضعیت: ${isDayClosed ? `بسته‌شده توسط ${existingClosing?.closedByName || '-'}` : 'باز (پیش‌نویس)'}`,
          `تعداد فاکتور تسویه‌شده: ${summary.ordersCount.toLocaleString('fa-IR')}`,
          notesInput ? `توضیحات: ${notesInput}` : '',
        ].filter(Boolean),
      }
    );
  };

  const thermalReceiptRef = useRef<HTMLDivElement>(null);
  const is58mm = settings?.receiptSettings?.paperWidth === '58mm';

  const handlePrintThermalZReport = useReactToPrint({
    contentRef: thermalReceiptRef,
    documentTitle: `Z-Report-${summary.jalaliDate.replace(/\//g, '-')}`,
    pageStyle: `
      @page {
        size: ${is58mm ? '58mm auto' : '80mm auto'};
        margin: 1.5mm 2mm 1.5mm 2mm;
      }
      @media print {
        * {
          box-sizing: border-box !important;
        }
        html, body {
          width: 100% !important;
          max-width: ${is58mm ? '52mm' : '72mm'} !important;
          margin: 0 auto !important;
          padding: 0 !important;
          background: #fff !important;
          color: #000 !important;
          -webkit-print-color-adjust: exact !important;
          print-color-adjust: exact !important;
        }
        .daily-closing-thermal-wrapper {
          width: 100% !important;
          max-width: ${is58mm ? '50mm' : '70mm'} !important;
          margin: 0 auto !important;
          padding: 1mm 1.5mm !important;
          box-sizing: border-box !important;
          overflow: hidden !important;
        }
      }
    `,
  });

  const gridColsClass = compact
    ? 'grid-cols-1 sm:grid-cols-2 gap-3'
    : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5';

  return (
    <div className="space-y-4" dir="rtl">
      {/* Top Toolbar: Date Picker + Quick Jump + Export/Print */}
      <div className="bg-white rounded-2xl border border-black/[0.07] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center bg-black/[0.04] p-1 rounded-xl border border-black/[0.05]">
            <button
              type="button"
              onClick={() => setSelectedDate(toLocalNoonDate(new Date()))}
              className={`px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                selectedDateKey === todayKey
                  ? 'bg-white text-neutral-900 shadow-2xs font-bold'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              امروز
            </button>
            <button
              type="button"
              onClick={() => setSelectedDate(toLocalNoonDate(subDays(new Date(), 1)))}
              className={`px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                selectedDateKey === yesterdayKey
                  ? 'bg-white text-neutral-900 shadow-2xs font-bold'
                  : 'text-neutral-600 hover:text-neutral-900'
              }`}
            >
              دیروز
            </button>
          </div>

          <div className="flex items-center gap-1.5 bg-neutral-50 border border-black/[0.08] rounded-xl px-2.5 py-1 min-h-[40px]">
            <Calendar size={15} className="text-[#007AFF] shrink-0" />
            <DatePicker
              calendar={persian}
              locale={persian_fa}
              value={new DateObject({ date: selectedDate, calendar: persian, locale: persian_fa })}
              onChange={(d: any) => {
                if (!d) return;
                const jsDate = typeof d.toDate === 'function' ? d.toDate() : new Date(d);
                if (!Number.isNaN(jsDate.getTime())) {
                  setSelectedDate(toLocalNoonDate(jsDate));
                }
              }}
              inputClass="w-28 bg-transparent text-xs font-mono font-bold text-neutral-900 outline-none cursor-pointer"
            />
          </div>

          <div className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1.5 rounded-xl border border-black/[0.06] bg-neutral-50">
            {isDayClosed ? (
              <>
                <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                <span className="text-emerald-800">بسته‌شده</span>
              </>
            ) : summary.existingClosing?.status === 'reopened' ? (
              <>
                <LockOpen size={15} className="text-amber-600 shrink-0" />
                <span className="text-amber-800">بازگشایی‌شده</span>
              </>
            ) : (
              <>
                <Clock size={15} className="text-[#007AFF] shrink-0" />
                <span className="text-neutral-700">باز · در انتظار بستن</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportExcel}
            className="px-3.5 py-2 min-h-[40px] rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200/80 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download size={15} />
            <span>خروجی اکسل</span>
          </button>

          <button
            type="button"
            onClick={() => handlePrintThermalZReport()}
            title={`چاپ مستقیم گزارش بستن صندوق روی فیش‌پرینتر حرارتی (${is58mm ? '۵۸' : '۸۰'} میلی‌متر)`}
            className="px-3.5 py-2 min-h-[40px] rounded-xl bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <ReceiptText size={15} />
            <span>چاپ فیش پرینتر</span>
          </button>

          <button
            type="button"
            onClick={handlePrintZReport}
            title="چاپ گزارش رسمی در ابعاد A4 یا ذخیره فایل PDF"
            className="px-3.5 py-2 min-h-[40px] rounded-xl bg-[#007AFF] hover:bg-[#0062cc] text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Printer size={15} />
            <span>چاپ گزارش A4</span>
          </button>
        </div>
      </div>

      {/* Closed Fiscal Year Lock Notice */}
      {isSelectedFyClosed && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 flex items-center gap-2.5 text-xs text-amber-900">
          <Lock size={16} className="text-amber-700 shrink-0" />
          <span>
            این تاریخ متعلق به <strong>{matchingFiscalYear?.title}</strong> (بسته‌شده) است. گزارش قابل مشاهده و چاپ است اما بستن یا بازگشایی جدید روی سال مالی بسته مجاز نیست.
          </span>
        </div>
      )}

      {/* Post-closing variance notice if new transactions arrived after register closing */}
      {postCloseDrift && (
        <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} className="text-amber-600 shrink-0" />
            <span>
              پس از آخرین بستن صندوق این روز، تراکنش جدید ثبت شده است (اختلاف کارتخوان:{' '}
              <strong className="font-mono tabular-nums">{formatSignedCurrency(postCloseDrift.cardDiff)}</strong>
              {' · '}اختلاف نقدی:{' '}
              <strong className="font-mono tabular-nums">{formatSignedCurrency(postCloseDrift.cashDiff)}</strong>).
              در صورت نیاز صندوق را بازگشایی و مجدداً ببندید.
            </span>
          </div>
        </div>
      )}

      {/* 4 Key KPI Cards */}
      <div className={`grid ${gridColsClass}`}>
        <div className="bg-white rounded-2xl border border-black/[0.07] p-4 flex flex-col justify-between gap-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-500 font-medium">
            <span>فروش کارتخوان (همه کارت‌ها)</span>
            <CreditCard size={16} className="text-indigo-600 shrink-0" />
          </div>
          <div className="text-lg font-black text-neutral-900 font-mono tabular-nums">
            {formatCurrency(summary.totalCardSales)}
          </div>
          <div className="text-[11px] text-neutral-500 font-mono tabular-nums">
            {summary.bankBreakdown.filter(b => b.cardSalesAmount > 0).length} کارت فعال
            {summary.totalOtherInflowsBank > 0 && ` · واریزی غیرفروش: ${formatCurrency(summary.totalOtherInflowsBank)}`}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-black/[0.07] p-4 flex flex-col justify-between gap-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-500 font-medium">
            <span>فروش نقدی صندوق</span>
            <Banknote size={16} className="text-emerald-600 shrink-0" />
          </div>
          <div className="text-lg font-black text-neutral-900 font-mono tabular-nums">
            {formatCurrency(summary.totalCashSales)}
          </div>
          <div className="text-[11px] text-neutral-500 font-mono tabular-nums">
            خروجی نقدی: {formatCurrency(summary.totalCashOutflows)} · خالص روز:{' '}
            <span className={summary.netCashDayChange >= 0 ? 'text-emerald-700 font-bold' : 'text-rose-600 font-bold'}>
              {formatSignedCurrency(summary.netCashDayChange)}
            </span>
          </div>
        </div>

        <div className="bg-neutral-900 text-white rounded-2xl border border-neutral-800 p-4 flex flex-col justify-between gap-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-300 font-semibold">
            <span>جمع با صندوق (کارتخوان + نقدی)</span>
            <Calculator size={16} className="text-[#34C759] shrink-0" />
          </div>
          <div className="text-lg font-black text-white font-mono tabular-nums">
            {formatCurrency(summary.combinedCardAndCashSales)}
          </div>
          <div className="text-[11px] text-emerald-300 font-mono tabular-nums font-semibold">
            جمع کل مانده کارت‌ها + صندوق‌ها: {formatCurrency(summary.combinedBankAndCashBalances)}
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-black/[0.07] p-4 flex flex-col justify-between gap-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-500 font-medium">
            <span>کل فروش روز ({summary.ordersCount.toLocaleString('fa-IR')} فاکتور)</span>
            <Wallet size={16} className="text-[#007AFF] shrink-0" />
          </div>
          <div className="text-lg font-black text-[#007AFF] font-mono tabular-nums">
            {formatCurrency(summary.grossSalesTotal)}
          </div>
          <div className="text-[11px] text-neutral-500 truncate font-mono tabular-nums">
            {[
              summary.snappfoodSalesTotal > 0 ? `اسنپ‌فود: ${formatCurrency(summary.snappfoodSalesTotal)}` : '',
              summary.walletSalesTotal > 0 ? `کیف پول: ${formatCurrency(summary.walletSalesTotal)}` : '',
              summary.creditSalesTotal > 0 ? `نسیه: ${formatCurrency(summary.creditSalesTotal)}` : '',
              summary.chequeSalesTotal > 0 ? `چک: ${formatCurrency(summary.chequeSalesTotal)}` : '',
            ]
              .filter(Boolean)
              .join(' · ') || 'تمام تسویه از طریق کارتخوان و نقدی'}
          </div>
        </div>
      </div>

      {/* Section 1: Per-Card / Per-Bank Breakdown & End-of-Day Balances */}
      <div className="bg-white rounded-2xl border border-black/[0.07] overflow-hidden">
        <div className="px-4 py-3.5 border-b border-black/[0.06] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Landmark size={18} className="text-indigo-600 shrink-0" />
            <div>
              <h3 className="text-sm font-bold text-neutral-900">
                تفکیک پرداخت‌ها و مانده هر کارت / حساب بانکی ({summary.jalaliDate})
              </h3>
              <p className="text-[11px] text-neutral-500">
                دریافتی دستگاه پوز، سایر واریزی‌ها، برداشت‌ها و مانده پایان روز هر کارت به تفکیک
              </p>
            </div>
          </div>
          <div className="text-xs font-mono tabular-nums font-bold text-neutral-800">
            جمع مانده کارت‌ها: {formatCurrency(summary.totalBankEndBalances)}
          </div>
        </div>

        {summary.bankBreakdown.length === 0 ? (
          <div className="p-8 text-center text-xs text-neutral-500">
            هنوز حساب بانکی یا دستگاه کارتخوانی در بخش حسابداری ثبت نشده است.
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="bg-neutral-50/90 text-neutral-500 border-b border-black/[0.06]">
                    <th className="py-2.5 px-4 font-semibold">بانک / شماره کارت</th>
                    <th className="py-2.5 px-3 font-semibold text-center">تعداد</th>
                    <th className="py-2.5 px-3 font-semibold">فروش کارتخوان امروز</th>
                    <th className="py-2.5 px-3 font-semibold">سایر واریزی‌ها</th>
                    <th className="py-2.5 px-3 font-semibold">خروجی حساب</th>
                    <th className="py-2.5 px-3 font-semibold">تغییر خالص روز</th>
                    <th className="py-2.5 px-4 font-semibold">مانده پایان روز کارت</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {summary.bankBreakdown.map(bank => {
                    const cardSub = formatCardOrAccountSubtitle(bank.cardNumber, bank.accountNumber);
                    const hasDriftFromLive = bank.liveBalance !== bank.endOfDayBalance;
                    return (
                      <tr key={bank.bankAccountId} className="hover:bg-neutral-50/70 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-bold text-neutral-900">
                            {bank.bankName}
                            {bank.isDefaultPos && (
                              <span className="text-[11px] font-medium text-indigo-600 mr-1.5">
                                · پوز پیش‌فرض
                              </span>
                            )}
                          </div>
                          {cardSub && (
                            <div className="text-[11px] text-neutral-500 font-mono tabular-nums mt-0.5">
                              {cardSub}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums text-neutral-700">
                          {bank.cardSalesCount.toLocaleString('fa-IR')}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums font-bold text-indigo-700">
                          {formatCurrency(bank.cardSalesAmount)}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-emerald-700">
                          {bank.otherInflows > 0 ? `+ ${formatCurrency(bank.otherInflows)}` : '—'}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-rose-600">
                          {bank.outflows > 0 ? `- ${formatCurrency(bank.outflows)}` : '—'}
                        </td>
                        <td
                          className={`py-3 px-3 font-mono tabular-nums font-semibold ${
                            bank.netDayChange > 0
                              ? 'text-emerald-700'
                              : bank.netDayChange < 0
                              ? 'text-rose-600'
                              : 'text-neutral-400'
                          }`}
                        >
                          {formatSignedCurrency(bank.netDayChange)}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-mono tabular-nums font-black text-neutral-900">
                            {formatCurrency(bank.endOfDayBalance)}
                          </div>
                          {hasDriftFromLive && (
                            <div className="text-[10px] text-neutral-400 font-mono tabular-nums">
                              مانده فعلی امروز: {formatCurrency(bank.liveBalance)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-neutral-50 border-t border-black/[0.08] font-bold text-neutral-900">
                    <td className="py-3 px-4">جمع کل کارت‌ها و حساب‌های بانکی</td>
                    <td className="py-3 px-3 text-center font-mono tabular-nums">
                      {summary.bankBreakdown.reduce((s, b) => s + b.cardSalesCount, 0).toLocaleString('fa-IR')}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-indigo-700">
                      {formatCurrency(summary.totalCardSales)}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-emerald-700">
                      {formatCurrency(summary.totalOtherInflowsBank)}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums text-rose-600">
                      {formatCurrency(summary.totalBankOutflows)}
                    </td>
                    <td className="py-3 px-3 font-mono tabular-nums">
                      {formatSignedCurrency(summary.totalBankDayNet)}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-neutral-950">
                      {formatCurrency(summary.totalBankEndBalances)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-black/[0.06]">
              {summary.bankBreakdown.map(bank => {
                const cardSub = formatCardOrAccountSubtitle(bank.cardNumber, bank.accountNumber);
                return (
                  <div key={bank.bankAccountId} className="p-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold text-neutral-900">
                          {bank.bankName}
                          {bank.isDefaultPos && (
                            <span className="text-[11px] font-medium text-indigo-600 mr-1">· پیش‌فرض</span>
                          )}
                        </div>
                        {cardSub && (
                          <div className="text-[11px] text-neutral-500 font-mono tabular-nums">{cardSub}</div>
                        )}
                      </div>
                      <div className="text-left">
                        <div className="text-[10px] text-neutral-500">مانده پایان روز</div>
                        <div className="text-xs font-black text-neutral-900 font-mono tabular-nums">
                          {formatCurrency(bank.endOfDayBalance)}
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px] pt-1">
                      <div className="bg-neutral-50 rounded-xl px-2.5 py-1.5">
                        <div className="text-neutral-500">فروش پوز ({bank.cardSalesCount})</div>
                        <div className="font-mono tabular-nums font-bold text-indigo-700 mt-0.5">
                          {formatCurrency(bank.cardSalesAmount)}
                        </div>
                      </div>
                      <div className="bg-neutral-50 rounded-xl px-2.5 py-1.5">
                        <div className="text-neutral-500">سایر واریزی</div>
                        <div className="font-mono tabular-nums font-semibold text-emerald-700 mt-0.5">
                          {formatCurrency(bank.otherInflows)}
                        </div>
                      </div>
                      <div className="bg-neutral-50 rounded-xl px-2.5 py-1.5">
                        <div className="text-neutral-500">خروجی</div>
                        <div className="font-mono tabular-nums font-semibold text-rose-600 mt-0.5">
                          {formatCurrency(bank.outflows)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
              <div className="p-3.5 bg-neutral-50 flex items-center justify-between text-xs font-bold">
                <span>جمع کل مانده کارت‌ها</span>
                <span className="font-mono tabular-nums text-neutral-950">
                  {formatCurrency(summary.totalBankEndBalances)}
                </span>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Section 2: Cash Boxes Breakdown & Combined Card + Cash Totals */}
      <div className="bg-white rounded-2xl border border-black/[0.07] overflow-hidden">
        <div className="px-4 py-3.5 border-b border-black/[0.06] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Banknote size={18} className="text-emerald-600 shrink-0" />
            <div>
              <h3 className="text-sm font-bold text-neutral-900">
                گردش صندوق‌های نقدی و جمع نهایی با کارت‌ها
              </h3>
              <p className="text-[11px] text-neutral-500">
                فروش نقدی، پرداخت هزینه‌ها و مساعده نقدی و سرجمع کامل کارتخوان + صندوق
              </p>
            </div>
          </div>
          <div className="text-xs font-mono tabular-nums font-bold text-emerald-700">
            جمع مانده صندوق‌ها: {formatCurrency(summary.totalCashEndBalances)}
          </div>
        </div>

        {summary.cashBoxBreakdown.length > 0 && (
          <>
            {/* Desktop CashBox Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="bg-neutral-50/90 text-neutral-500 border-b border-black/[0.06]">
                    <th className="py-2.5 px-4 font-semibold">نام صندوق</th>
                    <th className="py-2.5 px-3 font-semibold text-center">تعداد فیش</th>
                    <th className="py-2.5 px-3 font-semibold">فروش نقدی روز</th>
                    <th className="py-2.5 px-3 font-semibold">سایر واریزی</th>
                    <th className="py-2.5 px-3 font-semibold">هزینه و حقوق نقدی</th>
                    <th className="py-2.5 px-3 font-semibold">تغییر خالص روز</th>
                    <th className="py-2.5 px-4 font-semibold">مانده پایان روز صندوق</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05]">
                  {summary.cashBoxBreakdown.map(cb => {
                    const outflowsSum = toSafeMoney(cb.cashExpenses + cb.cashSalaries + cb.otherOutflows);
                    return (
                      <tr key={cb.cashBoxId} className="hover:bg-neutral-50/70 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-bold text-neutral-900">
                            {cb.name}
                            {cb.isDefault && (
                              <span className="text-[11px] font-medium text-emerald-600 mr-1.5">· پیش‌فرض</span>
                            )}
                          </div>
                          {cb.cashierName && (
                            <div className="text-[11px] text-neutral-500">{cb.cashierName}</div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center font-mono tabular-nums">
                          {cb.cashSalesCount.toLocaleString('fa-IR')}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums font-bold text-emerald-700">
                          {formatCurrency(cb.cashSalesAmount)}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-neutral-700">
                          {cb.otherInflows > 0 ? `+ ${formatCurrency(cb.otherInflows)}` : '—'}
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-rose-600">
                          {outflowsSum > 0 ? `- ${formatCurrency(outflowsSum)}` : '—'}
                        </td>
                        <td
                          className={`py-3 px-3 font-mono tabular-nums font-semibold ${
                            cb.netDayChange > 0
                              ? 'text-emerald-700'
                              : cb.netDayChange < 0
                              ? 'text-rose-600'
                              : 'text-neutral-400'
                          }`}
                        >
                          {formatSignedCurrency(cb.netDayChange)}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums font-black text-neutral-900">
                          {formatCurrency(cb.endOfDayBalance)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile CashBox Cards */}
            <div className="md:hidden divide-y divide-black/[0.06]">
              {summary.cashBoxBreakdown.map(cb => {
                const outflowsSum = toSafeMoney(cb.cashExpenses + cb.cashSalaries + cb.otherOutflows);
                return (
                  <div key={cb.cashBoxId} className="p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-bold text-neutral-900">{cb.name}</div>
                      <div className="text-xs font-black text-neutral-900 font-mono tabular-nums">
                        مانده: {formatCurrency(cb.endOfDayBalance)}
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div className="bg-neutral-50 rounded-xl px-2.5 py-1.5">
                        <div className="text-neutral-500">فروش نقدی</div>
                        <div className="font-mono tabular-nums font-bold text-emerald-700 mt-0.5">
                          {formatCurrency(cb.cashSalesAmount)}
                        </div>
                      </div>
                      <div className="bg-neutral-50 rounded-xl px-2.5 py-1.5">
                        <div className="text-neutral-500">خروجی نقدی</div>
                        <div className="font-mono tabular-nums font-semibold text-rose-600 mt-0.5">
                          {formatCurrency(outflowsSum)}
                        </div>
                      </div>
                      <div className="bg-neutral-50 rounded-xl px-2.5 py-1.5">
                        <div className="text-neutral-500">تغییر خالص</div>
                        <div className="font-mono tabular-nums font-bold mt-0.5">
                          {formatSignedCurrency(cb.netDayChange)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* Combined Reconciliation Strip: Cards + CashBox */}
        <div className="border-t border-black/[0.08] bg-neutral-50/90 p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="bg-white rounded-xl border border-black/[0.07] p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-bold text-neutral-800">جمع فروش کارت‌ها + فروش نقدی صندوق</div>
              <div className="text-[11px] text-neutral-500 font-mono tabular-nums mt-0.5">
                {formatCurrency(summary.totalCardSales)} کارت + {formatCurrency(summary.totalCashSales)} نقدی
              </div>
            </div>
            <div className="text-sm sm:text-base font-black text-[#007AFF] font-mono tabular-nums shrink-0">
              {formatCurrency(summary.combinedCardAndCashSales)}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-black/[0.07] p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-bold text-neutral-800">جمع کل مانده کارت‌ها + مانده صندوق نقدی</div>
              <div className="text-[11px] text-neutral-500 font-mono tabular-nums mt-0.5">
                {formatCurrency(summary.totalBankEndBalances)} بانک‌ها + {formatCurrency(summary.totalCashEndBalances)} صندوق
              </div>
            </div>
            <div className="text-sm sm:text-base font-black text-emerald-700 font-mono tabular-nums shrink-0">
              {formatCurrency(summary.combinedBankAndCashBalances)}
            </div>
          </div>
        </div>
      </div>

      {/* Section 3: Daily Cash Count & Close/Reopen Action */}
      <div className="bg-white rounded-2xl border border-black/[0.07] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-black/[0.06]">
          <div className="flex items-center gap-2">
            <ShieldCheck size={18} className="text-[#007AFF] shrink-0" />
            <div>
              <h3 className="text-sm font-bold text-neutral-900">
                تطبیق کشوی اسکناس و بستن صندوق روز {summary.jalaliDate}
              </h3>
              <p className="text-[11px] text-neutral-500">
                موجودی اول وقت + خالص فروش نقدی روز مقایسه با شمارش فیزیکی و ثبت سند بستن روزانه
              </p>
            </div>
          </div>

          {isDayClosed && existingClosing && (
            <div className="text-[11px] text-emerald-800 font-medium">
              بسته‌شده توسط <strong>{existingClosing.closedByName}</strong> در{' '}
              <span className="font-mono tabular-nums">
                {(() => {
                  try {
                    return formatJalali(new Date(existingClosing.closedAt), 'yyyy/MM/dd · HH:mm');
                  } catch {
                    return '';
                  }
                })()}
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left: Cash Ledger Math */}
          <div className="space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-neutral-50 border border-black/[0.06]">
              <div>
                <span className="font-semibold text-neutral-800 block">موجودی اولیه صندوق اول وقت</span>
                {!isDayClosed &&
                  previousClosedClosing &&
                  previousClosedClosing.physicalCashCount !== parsedOpeningCash && (
                    <button
                      type="button"
                      onClick={() => setOpeningCashInput(String(toSafeMoney(previousClosedClosing.physicalCashCount)))}
                      disabled={isSelectedFyClosed || !canClose}
                      className="text-[11px] text-[#007AFF] hover:underline mt-0.5 cursor-pointer"
                    >
                      اعمال مانده شمارش‌شده {previousClosedClosing.jalaliDate}:{' '}
                      <span className="font-mono tabular-nums">
                        {formatCurrency(previousClosedClosing.physicalCashCount)}
                      </span>
                    </button>
                  )}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  value={openingCashInput}
                  onChange={e => setOpeningCashInput(e.target.value)}
                  disabled={isDayClosed || isSelectedFyClosed || !canClose}
                  className="w-36 min-h-[40px] px-3 py-1.5 rounded-xl border border-black/[0.1] bg-white disabled:bg-neutral-100 text-left font-mono tabular-nums font-bold text-neutral-900 outline-none focus:border-[#007AFF]"
                />
                <span className="text-neutral-500">{currencyLabel}</span>
              </div>
            </div>

            <div className="flex items-center justify-between p-3 rounded-xl bg-emerald-50/60 border border-emerald-200/60 text-emerald-900">
              <span>+ فروش نقدی امروز</span>
              <span className="font-mono tabular-nums font-bold">{formatCurrency(summary.totalCashSales)}</span>
            </div>

            {summary.totalCashOtherInflows > 0 && (
              <div className="flex items-center justify-between p-3 rounded-xl bg-emerald-50/40 border border-emerald-200/50 text-emerald-800">
                <span>+ سایر واریزی‌های نقدی به صندوق</span>
                <span className="font-mono tabular-nums font-bold">
                  {formatCurrency(summary.totalCashOtherInflows)}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between p-3 rounded-xl bg-rose-50/60 border border-rose-200/60 text-rose-800">
              <span>- خروجی‌های نقدی (هزینه، حقوق و برداشت)</span>
              <span className="font-mono tabular-nums font-bold">
                - {formatCurrency(summary.totalCashOutflows)}
              </span>
            </div>

            <div className="flex items-center justify-between p-3.5 rounded-xl bg-neutral-900 text-white font-bold">
              <span>= مانده دفتری مورد انتظار صندوق</span>
              <span className="font-mono tabular-nums text-sm text-[#34C759]">
                {formatCurrency(expectedBookCash)}
              </span>
            </div>
          </div>

          {/* Right: Physical Count + Discrepancy + Close Button */}
          <div className="space-y-3 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-neutral-50 border border-black/[0.06] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-neutral-800">
                    مبلغ اسکناس شمارش‌شده داخل صندوق ({currencyLabel}):
                  </label>
                  {!isDayClosed && !isSelectedFyClosed && canClose && (
                    <button
                      type="button"
                      onClick={() => setPhysicalCashInput(String(expectedBookCash))}
                      className="text-[11px] font-semibold text-[#007AFF] hover:underline cursor-pointer"
                    >
                      تنظیم برابر با مانده دفتری
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  value={physicalCashInput}
                  onChange={e => setPhysicalCashInput(e.target.value)}
                  disabled={isDayClosed || isSelectedFyClosed || !canClose}
                  placeholder="مبلغ واقعی شمارش‌شده را وارد کنید..."
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-black/[0.12] bg-white disabled:bg-neutral-100 font-mono tabular-nums text-sm font-bold text-neutral-900 outline-none focus:border-[#007AFF]"
                />
              </div>

              {cashDiscrepancy !== null && (
                <div
                  className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                    cashDiscrepancy === 0
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : cashDiscrepancy < 0
                      ? 'bg-rose-50 border-rose-200 text-rose-900'
                      : 'bg-sky-50 border-sky-200 text-sky-900'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {cashDiscrepancy === 0 ? (
                      <CheckCircle2 size={20} className="text-emerald-600 shrink-0" />
                    ) : cashDiscrepancy < 0 ? (
                      <AlertTriangle size={20} className="text-rose-600 shrink-0" />
                    ) : (
                      <RefreshCw size={20} className="text-sky-600 shrink-0" />
                    )}
                    <div className="text-xs">
                      <div className="font-bold">
                        {cashDiscrepancy === 0
                          ? 'تطابق کامل صندوق (بدون مغایرت)'
                          : cashDiscrepancy < 0
                          ? 'کسری صندوق'
                          : 'فزونی صندوق'}
                      </div>
                      <div className="text-[11px] opacity-80">
                        {cashDiscrepancy === 0
                          ? 'موجودی فیزیکی دقیقاً برابر با مانده دفتری است.'
                          : `اختلاف شمارش تا مانده دفتری`}
                      </div>
                    </div>
                  </div>
                  <div className="font-mono tabular-nums text-sm font-black shrink-0">
                    {formatSignedCurrency(cashDiscrepancy)}
                  </div>
                </div>
              )}

              <input
                type="text"
                value={notesInput}
                onChange={e => setNotesInput(e.target.value)}
                disabled={isDayClosed || isSelectedFyClosed || !canClose}
                placeholder="توضیحات اختیاری تحویل شیفت / علت مغایرت..."
                className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-black/[0.08] bg-neutral-50 focus:bg-white disabled:bg-neutral-100 text-xs text-neutral-900 outline-none focus:border-[#007AFF]"
              />
            </div>

            {feedback && (
              <div
                className={`p-3 rounded-xl border text-xs font-medium flex flex-wrap items-center justify-between gap-2 ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-rose-50 border-rose-200 text-rose-900'
                }`}
              >
                <span>{feedback.message}</span>
                {feedback.type === 'success' && (
                  <button
                    type="button"
                    onClick={() => handlePrintThermalZReport()}
                    className="px-3 py-1.5 min-h-[34px] rounded-lg bg-neutral-900 hover:bg-neutral-800 text-white text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                  >
                    <ReceiptText size={14} />
                    <span>چاپ روی فیش پرینتر</span>
                  </button>
                )}
              </div>
            )}

            {canClose && !isSelectedFyClosed && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {!isDayClosed ? (
                  <button
                    type="button"
                    onClick={handleCloseDay}
                    disabled={isSaving}
                    className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-neutral-900 hover:bg-neutral-800 disabled:opacity-60 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Lock size={16} />
                    <span>
                      {isSaving ? 'در حال ثبت...' : `بستن نهایی صندوق روز ${summary.jalaliDate}`}
                    </span>
                  </button>
                ) : !confirmReopen ? (
                  <button
                    type="button"
                    onClick={() => setConfirmReopen(true)}
                    disabled={isSaving}
                    className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <LockOpen size={15} />
                    <span>بازگشایی مجدد صندوق برای ویرایش</span>
                  </button>
                ) : (
                  <div className="w-full flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-50 border border-amber-200">
                    <span className="text-xs font-semibold text-amber-950">
                      مطمئن هستید؟ پس از بازگشایی باید دوباره صندوق را ببندید.
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmReopen(false)}
                        className="px-3 py-1.5 min-h-[36px] rounded-lg bg-white border border-black/[0.08] text-xs font-semibold text-neutral-700 cursor-pointer"
                      >
                        انصراف
                      </button>
                      <button
                        type="button"
                        onClick={handleReopenDay}
                        disabled={isSaving}
                        className="px-3 py-1.5 min-h-[36px] rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
                      >
                        {isSaving ? 'صبر کنید...' : 'تایید بازگشایی'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Section 4: Closed Days Archive */}
      <div className="bg-white rounded-2xl border border-black/[0.07] overflow-hidden">
        <div className="px-4 py-3 border-b border-black/[0.06] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History size={17} className="text-neutral-600 shrink-0" />
            <h3 className="text-sm font-bold text-neutral-900">تاریخچه بستن صندوق روزهای قبل</h3>
          </div>
          <span className="text-[11px] text-neutral-500 font-mono tabular-nums">
            {closedHistory.length.toLocaleString('fa-IR')} رکورد
          </span>
        </div>

        {closedHistory.length === 0 ? (
          <div className="p-6 text-center text-xs text-neutral-500">
            هنوز صندوق هیچ روزی به صورت ثبت‌شده بسته نشده است. پس از بستن صندوق هر روز، سوابق آن اینجا نگهداری می‌شود.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead>
                <tr className="bg-neutral-50 text-neutral-500 border-b border-black/[0.06]">
                  <th className="py-2.5 px-4 font-semibold">تاریخ</th>
                  <th className="py-2.5 px-3 font-semibold">وضعیت</th>
                  <th className="py-2.5 px-3 font-semibold">فروش کارتخوان</th>
                  <th className="py-2.5 px-3 font-semibold">فروش نقدی</th>
                  <th className="py-2.5 px-3 font-semibold">جمع کارت + صندوق</th>
                  <th className="py-2.5 px-3 font-semibold">مانده کل کارت‌ها + صندوق</th>
                  <th className="py-2.5 px-3 font-semibold">مغایرت نقدی</th>
                  <th className="py-2.5 px-4 font-semibold">مسئول</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05]">
                {closedHistory.map(row => {
                  const isCurrent = row.dateKey === selectedDateKey;
                  return (
                    <tr
                      key={row.id ?? row.dateKey}
                      onClick={() => setSelectedDate(dateKeyToLocalDate(row.dateKey))}
                      className={`cursor-pointer transition-colors ${
                        isCurrent ? 'bg-[#007AFF]/[0.06]' : 'hover:bg-neutral-50'
                      }`}
                    >
                      <td className="py-2.5 px-4 font-mono tabular-nums font-bold text-neutral-900">
                        {row.jalaliDate}
                      </td>
                      <td className="py-2.5 px-3">
                        {row.status === 'closed' ? (
                          <span className="text-emerald-700 font-semibold">بسته‌شده</span>
                        ) : (
                          <span className="text-amber-700 font-semibold">بازگشایی</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-indigo-700">
                        {formatCurrency(row.totalCardSales)}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-emerald-700">
                        {formatCurrency(row.totalCashSales)}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums font-bold text-neutral-900">
                        {formatCurrency(row.combinedCardAndCashSales)}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums font-bold text-neutral-900">
                        {formatCurrency(row.combinedBankAndCashBalances)}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono tabular-nums font-semibold ${
                          row.cashDiscrepancy === 0
                            ? 'text-emerald-700'
                            : row.cashDiscrepancy < 0
                            ? 'text-rose-600'
                            : 'text-sky-700'
                        }`}
                      >
                        {formatSignedCurrency(row.cashDiscrepancy)}
                      </td>
                      <td className="py-2.5 px-4 text-neutral-600 truncate max-w-[140px]">
                        {row.closedByName}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Off-screen Thermal Receipt Z-Report for 80mm/58mm POS Receipt Printers */}
      <div className="fixed -top-[9999px] -left-[9999px] pointer-events-none print:static">
        <DailyClosingThermalReceipt
          ref={thermalReceiptRef}
          summary={summary}
          settings={settings}
          existingClosing={existingClosing}
          openingCash={parsedOpeningCash}
          expectedBookCash={expectedBookCash}
          physicalCash={parsedPhysicalCash}
          cashDiscrepancy={cashDiscrepancy}
          notes={notesInput}
          operatorName={currentUser?.name || currentUser?.username || 'صندوق‌دار'}
        />
      </div>
    </div>
  );
}

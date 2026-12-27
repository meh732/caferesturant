import React, { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, Order } from '../../lib/db';
import { formatCurrency, formatPosCurrency, posToAccountingAmount, toSafeMoney } from '../../lib/utils';
import { format as formatJalali } from 'date-fns-jalali';
import {
  X,
  Search,
  Printer,
  ChefHat,
  Edit3,
  Receipt as ReceiptIcon,
  Clock,
  CreditCard,
  Banknote,
  Wallet,
  UtensilsCrossed,
  ShoppingBag,
  Truck,
  User,
  Lock,
  ArrowLeft,
} from 'lucide-react';
import { ReceiptPrintMode } from './Receipt';
import DailyClosingPanel from '../Common/DailyClosingPanel';

export type POSDailyDrawerTab = 'orders' | 'closing';

interface POSDailySalesDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  todayOrders: Order[];
  canEdit: boolean;
  canCloseRegister?: boolean;
  initialTab?: POSDailyDrawerTab;
  onPrintOrder: (order: Order, mode: ReceiptPrintMode) => void;
  onEditOrder: (order: Order) => void;
}

const PAYMENT_LABELS: Record<string, string> = {
  card: 'کارتخوان',
  cash: 'نقدی',
  wallet: 'کیف پول',
  credit: 'نسیه',
  mixed: 'ترکیبی',
  cheque: 'چک',
};

export default function POSDailySalesDrawer({
  isOpen,
  onClose,
  todayOrders,
  canEdit,
  canCloseRegister,
  initialTab = 'orders',
  onPrintOrder,
  onEditOrder,
}: POSDailySalesDrawerProps) {
  const [activeTab, setActiveTab] = useState<POSDailyDrawerTab>(initialTab);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'paid' | 'cancelled'>('all');

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
    }
  }, [isOpen, initialTab]);

  const bankAccounts = useLiveQuery(() => db.bankAccounts.toArray(), [], []);

  const todayDateLabel = useMemo(() => {
    try {
      return formatJalali(new Date(), 'EEEE dd MMMM yyyy');
    } catch {
      return 'امروز';
    }
  }, []);

  const summary = useMemo(() => {
    const paid = todayOrders.filter(o => o.status !== 'cancelled');
    let totalRevenue = 0;
    let cardTotal = 0;
    let cashTotal = 0;
    let otherTotal = 0;

    // Quick per-bank POS receipt summary in accounting currency for the header strip
    const defaultBank =
      bankAccounts.find(b => b.isActive && b.isDefaultPos) ||
      bankAccounts.find(b => b.isActive) ||
      bankAccounts[0];
    const bankReceiptTotals = new Map<number, { name: string; amount: number; count: number }>();

    const addBankReceipt = (bankId: number | undefined, posAmt: number, currencyUnit?: any) => {
      const resolvedId = bankId ?? defaultBank?.id ?? -1;
      const matched = bankAccounts.find(b => b.id === resolvedId);
      const name = matched?.bankName || 'کارتخوان پیش‌فرض';
      const accAmt = posToAccountingAmount(posAmt, currencyUnit);
      const cur = bankReceiptTotals.get(resolvedId) || { name, amount: 0, count: 0 };
      cur.amount = toSafeMoney(cur.amount + accAmt);
      cur.count += 1;
      bankReceiptTotals.set(resolvedId, cur);
    };

    for (const o of paid) {
      const amt = Number(o.total) || 0;
      totalRevenue += amt;
      if (o.paymentMethod === 'card' || (!o.paymentMethod && !o.cashBoxId)) {
        cardTotal += amt;
        addBankReceipt(o.bankAccountId, amt, o.currencyUnit);
      } else if (o.paymentMethod === 'cash') {
        cashTotal += amt;
      } else if (o.paymentMethod === 'mixed') {
        const cAmt = Number(o.cardAmount) || 0;
        const cashAmt = Number(o.cashAmount) || 0;
        cardTotal += cAmt;
        cashTotal += cashAmt;
        if (cAmt > 0) addBankReceipt(o.bankAccountId, cAmt, o.currencyUnit);
      } else {
        otherTotal += amt;
      }
    }

    return {
      count: paid.length,
      cancelledCount: todayOrders.length - paid.length,
      totalRevenue,
      cardTotal,
      cashTotal,
      combinedCardAndCash: cardTotal + cashTotal,
      otherTotal,
      bankBreakdownPreview: Array.from(bankReceiptTotals.values()).sort((a, b) => b.amount - a.amount),
    };
  }, [todayOrders, bankAccounts]);

  const filteredOrders = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return todayOrders.filter(order => {
      if (statusFilter === 'paid' && order.status === 'cancelled') return false;
      if (statusFilter === 'cancelled' && order.status !== 'cancelled') return false;
      if (!q) return true;

      const invMatch = String(order.invoiceNumber || '').includes(q);
      const custMatch = (order.customerName || '').toLowerCase().includes(q);
      const phoneMatch = (order.customerPhone || '').includes(q);
      const tableMatch = (order.tableTitle || '').toLowerCase().includes(q);
      const itemMatch = (order.items || []).some(it => (it.name || '').toLowerCase().includes(q));
      return invMatch || custMatch || phoneMatch || tableMatch || itemMatch;
    });
  }, [todayOrders, searchTerm, statusFilter]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[95] bg-black/45 backdrop-blur-xs flex justify-end animate-in fade-in duration-150"
      dir="rtl"
      onClick={onClose}
    >
      <div
        className={`w-full ${
          activeTab === 'closing' ? 'max-w-4xl' : 'max-w-2xl'
        } h-full bg-[#F5F5F7] shadow-2xl border-r border-black/10 flex flex-col overflow-hidden transition-[max-width] duration-200`}
        onClick={e => e.stopPropagation()}
      >
        {/* Drawer Header */}
        <div className="bg-white border-b border-black/[0.06] px-3.5 sm:px-5 py-3 sm:py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3 shrink-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl bg-[#007AFF]/10 text-[#007AFF] flex items-center justify-center shrink-0">
                {activeTab === 'closing' ? <Lock size={18} /> : <ReceiptIcon size={19} />}
              </div>
              <div className="min-w-0">
                <h2 className="text-sm sm:text-base font-bold text-neutral-900 truncate">
                  {activeTab === 'closing' ? 'بستن صندوق و مانده کارت‌ها' : 'فروش‌های امروز صندوق'}
                </h2>
                <p className="text-[11px] sm:text-xs text-neutral-500 font-medium truncate">
                  {todayDateLabel} — <span className="font-mono tabular-nums">{summary.count}</span> فاکتور ثبت‌شده
                </p>
              </div>
            </div>

            <button
              type="button"
              data-kbd-close="true"
              onClick={onClose}
              className="sm:hidden w-9 h-9 rounded-xl bg-black/[0.05] hover:bg-black/[0.1] text-neutral-600 flex items-center justify-center transition-colors cursor-pointer shrink-0"
              aria-label="بستن"
            >
              <X size={18} />
            </button>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            {/* Segmented Mode Switcher */}
            <div className="flex items-center bg-black/[0.05] p-1 rounded-xl border border-black/[0.04] text-xs font-semibold flex-1 sm:flex-initial">
              <button
                type="button"
                onClick={() => setActiveTab('orders')}
                className={`flex-1 sm:flex-initial justify-center px-2.5 sm:px-3 py-1.5 min-h-[36px] rounded-lg transition-all cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                  activeTab === 'orders'
                    ? 'bg-white text-neutral-900 shadow-2xs font-bold'
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                <ReceiptIcon size={13} className="shrink-0" />
                <span>فاکتورهای امروز</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('closing')}
                className={`flex-1 sm:flex-initial justify-center px-2.5 sm:px-3 py-1.5 min-h-[36px] rounded-lg transition-all cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                  activeTab === 'closing'
                    ? 'bg-neutral-900 text-white shadow-2xs font-bold'
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                <Lock size={13} className="shrink-0" />
                <span className="sm:hidden">بستن صندوق</span>
                <span className="hidden sm:inline">بستن صندوق و مانده کارت‌ها</span>
              </button>
            </div>

            <button
              type="button"
              data-kbd-close="true"
              onClick={onClose}
              className="hidden sm:flex w-9 h-9 rounded-xl bg-black/[0.05] hover:bg-black/[0.1] text-neutral-600 items-center justify-center transition-colors cursor-pointer shrink-0"
              aria-label="بستن"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {activeTab === 'closing' ? (
          <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-5 scrollbar-none">
            <DailyClosingPanel
              compact
              canClose={canCloseRegister ?? canEdit}
            />
          </div>
        ) : (
          <>
            {/* Summary Strip */}
            <div className="bg-white border-b border-black/[0.06] px-4 sm:px-5 py-3 space-y-2.5 shrink-0">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-[#007AFF]/[0.06] border border-[#007AFF]/15 rounded-2xl px-3 py-2">
                  <div className="text-[11px] font-medium text-neutral-600">جمع فروش امروز</div>
                  <div className="text-sm font-black text-[#007AFF] font-mono tabular-nums mt-0.5">
                    {formatPosCurrency(summary.totalRevenue)}
                  </div>
                </div>

                <div className="bg-neutral-50 border border-black/[0.05] rounded-2xl px-3 py-2">
                  <div className="text-[11px] font-medium text-neutral-500 flex items-center gap-1">
                    <CreditCard size={12} className="text-indigo-500" />
                    <span>کارتخوان</span>
                  </div>
                  <div className="text-xs sm:text-sm font-bold text-neutral-900 font-mono tabular-nums mt-0.5">
                    {formatPosCurrency(summary.cardTotal)}
                  </div>
                </div>

                <div className="bg-neutral-50 border border-black/[0.05] rounded-2xl px-3 py-2">
                  <div className="text-[11px] font-medium text-neutral-500 flex items-center gap-1">
                    <Banknote size={12} className="text-emerald-600" />
                    <span>نقدی</span>
                  </div>
                  <div className="text-xs sm:text-sm font-bold text-neutral-900 font-mono tabular-nums mt-0.5">
                    {formatPosCurrency(summary.cashTotal)}
                  </div>
                </div>

                <div className="bg-neutral-50 border border-black/[0.05] rounded-2xl px-3 py-2">
                  <div className="text-[11px] font-medium text-neutral-500 flex items-center gap-1">
                    <Wallet size={12} className="text-amber-600" />
                    <span>سایر / کیف پول</span>
                  </div>
                  <div className="text-xs sm:text-sm font-bold text-neutral-900 font-mono tabular-nums mt-0.5">
                    {formatPosCurrency(summary.otherTotal)}
                  </div>
                </div>
              </div>

              {/* Per-Bank Quick Breakdown + Jump to Register Closing */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-neutral-600">
                  <span className="font-semibold text-neutral-800">
                    جمع کارتخوان + نقدی:{' '}
                    <strong className="font-mono tabular-nums text-neutral-950">
                      {formatPosCurrency(summary.combinedCardAndCash)}
                    </strong>
                  </span>
                  {summary.bankBreakdownPreview.length > 0 && (
                    <span className="text-neutral-500 font-mono tabular-nums">
                      ({summary.bankBreakdownPreview
                        .map(b => `${b.name}: ${formatCurrency(b.amount)}`)
                        .join(' · ')})
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setActiveTab('closing')}
                  className="text-xs font-bold text-[#007AFF] hover:underline flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <span>مشاهده مانده هر کارت و بستن صندوق</span>
                  <ArrowLeft size={13} />
                </button>
              </div>
            </div>

            {/* Search & Filter Controls */}
            <div className="px-4 sm:px-5 py-3 bg-white/80 border-b border-black/[0.06] flex flex-wrap items-center gap-2 shrink-0">
              <div className="relative flex-1 min-w-[180px]">
                <Search size={15} className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                  placeholder="جستجو بر اساس شماره فاکتور، نام غذا یا مشتری..."
                  className="w-full pr-9 pl-8 py-2 bg-black/[0.04] focus:bg-white border border-black/[0.06] focus:border-[#007AFF] rounded-xl text-xs text-neutral-900 outline-none transition-all"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              <div className="flex items-center bg-black/[0.05] p-0.5 rounded-xl text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setStatusFilter('all')}
                  className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                    statusFilter === 'all'
                      ? 'bg-white text-neutral-900 shadow-2xs'
                      : 'text-neutral-500 hover:text-neutral-800'
                  }`}
                >
                  همه ({todayOrders.length})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('paid')}
                  className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                    statusFilter === 'paid'
                      ? 'bg-white text-emerald-700 shadow-2xs'
                      : 'text-neutral-500 hover:text-neutral-800'
                  }`}
                >
                  تسویه ({summary.count})
                </button>
                {summary.cancelledCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter('cancelled')}
                    className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                      statusFilter === 'cancelled'
                        ? 'bg-white text-rose-600 shadow-2xs'
                        : 'text-neutral-500 hover:text-neutral-800'
                    }`}
                  >
                    لغو ({summary.cancelledCount})
                  </button>
                )}
              </div>
            </div>

            {/* Orders List (Item-by-Item) */}
            <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-5 pb-8 space-y-3 scrollbar-none">
              {filteredOrders.length === 0 ? (
                <div className="bg-white rounded-3xl border border-black/[0.06] py-16 px-6 text-center text-neutral-400">
                  <ReceiptIcon size={40} className="mx-auto mb-3 opacity-30" />
                  <p className="text-sm font-semibold text-neutral-600">
                    {todayOrders.length === 0
                      ? 'هنوز هیچ فروشی برای امروز ثبت نشده است.'
                      : 'فاکتوری با این مشخصات یافت نشد.'}
                  </p>
                  <p className="text-xs text-neutral-400 mt-1">
                    به محض ثبت اولین فاکتور در صندوق، لیست فروش‌های امروز اینجا نمایش داده می‌شود.
                  </p>
                </div>
              ) : (
                filteredOrders.map(order => {
                  let timeStr = '';
                  try {
                    timeStr = formatJalali(new Date(order.createdAt), 'HH:mm');
                  } catch {
                    timeStr = '';
                  }

                  const isCancelled = order.status === 'cancelled';
                  const totalQty = (order.items || []).reduce((s, it) => s + (Number(it.quantity) || 0), 0);
                  const paymentLabel = PAYMENT_LABELS[order.paymentMethod || 'card'] || order.paymentMethod || 'کارتخوان';

                  return (
                    <div
                      key={order.id ?? order.invoiceNumber}
                      className={`bg-white rounded-2xl border p-4 transition-all ${
                        isCancelled
                          ? 'border-rose-200 bg-rose-50/30 opacity-80'
                          : 'border-black/[0.07] hover:border-black/[0.14]'
                      }`}
                    >
                      {/* Top Row */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-black/[0.05]">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-black text-sm text-neutral-900 tabular-nums">
                            #{order.invoiceNumber}
                          </span>

                          <span className="inline-flex items-center gap-1 text-xs text-neutral-500 font-mono tabular-nums">
                            <Clock size={12} />
                            <span>{timeStr}</span>
                          </span>

                          <span className="text-neutral-300">•</span>

                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-700">
                            {order.tableTitle ? (
                              <>
                                <UtensilsCrossed size={12} className="text-[#007AFF]" />
                                <span>{order.tableTitle}</span>
                              </>
                            ) : order.orderType === 'delivery' ? (
                              <>
                                <Truck size={12} className="text-amber-600" />
                                <span>پیک</span>
                              </>
                            ) : (
                              <>
                                <ShoppingBag size={12} className="text-neutral-500" />
                                <span>بیرون‌بر / حضوری</span>
                              </>
                            )}
                          </span>

                          {order.customerName && (
                            <>
                              <span className="text-neutral-300">•</span>
                              <span className="inline-flex items-center gap-1 text-xs text-neutral-600 font-medium">
                                <User size={12} className="text-neutral-400" />
                                <span>{order.customerName}</span>
                              </span>
                            </>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-semibold text-neutral-500">
                            {paymentLabel}
                          </span>
                          {isCancelled ? (
                            <span className="text-xs font-bold text-rose-600">لغوشده</span>
                          ) : (
                            <span className="text-sm font-black text-[#007AFF] font-mono tabular-nums">
                              {formatPosCurrency(order.total)}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Ordered Items Breakdown */}
                      <div className="py-2.5 space-y-1">
                        {(order.items || []).map((item, idx) => (
                          <div
                            key={idx}
                            className="flex items-center justify-between text-xs text-neutral-800"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono font-bold text-[#007AFF] tabular-nums shrink-0">
                                {item.quantity}×
                              </span>
                              <span className="font-medium truncate">{item.name}</span>
                              {item.notes && (
                                <span className="text-[11px] text-neutral-400 truncate">({item.notes})</span>
                              )}
                            </div>
                            <span className="font-mono tabular-nums text-neutral-500 shrink-0 mr-2">
                              {formatPosCurrency((Number(item.price) || 0) * (Number(item.quantity) || 0))}
                            </span>
                          </div>
                        ))}
                      </div>

                      {/* Quick Print & Edit Actions */}
                      <div className="pt-2.5 border-t border-black/[0.05] flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] text-neutral-400 font-medium tabular-nums">
                          تعداد کل اقلام: {totalQty} عدد
                        </span>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onPrintOrder(order, 'customer')}
                            className="px-3 py-1.5 rounded-xl bg-black/[0.05] hover:bg-black/[0.1] text-neutral-800 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                            title="چاپ مجدد فیش مشتری (با مبلغ)"
                          >
                            <Printer size={13} />
                            <span>فیش مشتری</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onPrintOrder(order, 'kitchen')}
                            className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200/80 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                            title="چاپ فیش آشپزخانه / بار (بدون مبلغ)"
                          >
                            <ChefHat size={13} />
                            <span>فیش آشپزخانه</span>
                          </button>

                          {canEdit && !isCancelled && (
                            <button
                              type="button"
                              onClick={() => onEditOrder(order)}
                              className="px-3 py-1.5 rounded-xl bg-[#007AFF]/10 hover:bg-[#007AFF]/20 text-[#007AFF] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                              title="ویرایش اقلام یا روش پرداخت فاکتور"
                            >
                              <Edit3 size={13} />
                              <span>ویرایش</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

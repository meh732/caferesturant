import React, { useEffect, useMemo, useState } from 'react';
import { Category, MenuItem } from '../../lib/db';
import { acquireServerSyncHold } from '../../lib/serverSync';
import {
  formatPosCurrency,
  getPosCurrencyLabel,
  getPosCurrencyUnit,
} from '../../lib/utils';
import {
  applyBulkPriceUpdates,
  buildBulkPricePreview,
  BulkPriceDirection,
  BulkPriceMode,
  BulkPriceRounding,
  BulkPriceScope,
  BulkPriceUndoSnapshot,
} from '../../lib/menuBulkPricing';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Percent,
  Search,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';

interface BulkPriceModalProps {
  categories: Category[];
  menuItems: MenuItem[];
  defaultCategoryId?: number | null;
  onClose: () => void;
  onApplied: (result: {
    updatedCount: number;
    netDeltaSum: number;
    snapshot: BulkPriceUndoSnapshot[];
    description: string;
  }) => void;
}

const PERCENT_PRESETS = [5, 10, 15, 20, 25, 30];

export default function BulkPriceModal({
  categories,
  menuItems,
  defaultCategoryId,
  onClose,
  onApplied,
}: BulkPriceModalProps) {
  const currencyLabel = getPosCurrencyLabel();
  const currencyUnit = getPosCurrencyUnit();

  const amountPresets = useMemo(
    () =>
      currencyUnit === 'rial'
        ? [50000, 100000, 200000, 500000, 1000000]
        : [5000, 10000, 20000, 50000, 100000],
    [currencyUnit]
  );

  const [scope, setScope] = useState<BulkPriceScope>('all');
  const [selectedCategoryId, setSelectedCategoryId] = useState<number>(
    defaultCategoryId && defaultCategoryId > 0
      ? defaultCategoryId
      : categories[0]?.id || 0
  );
  const [direction, setDirection] = useState<BulkPriceDirection>('increase');
  const [mode, setMode] = useState<BulkPriceMode>('percent');
  const [valueInput, setValueInput] = useState<string>('10');
  const [rounding, setRounding] = useState<BulkPriceRounding>('1000');
  const [searchQuery, setSearchQuery] = useState('');
  const [excludedIds, setExcludedIds] = useState<Set<number>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    return acquireServerSyncHold('menu_bulk_price_modal');
  }, []);

  const numericValue = useMemo(() => {
    const cleaned = valueInput.replace(/,/g, '').trim();
    if (!cleaned) return 0;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [valueInput]);

  const params = useMemo(
    () => ({
      scope,
      categoryId: scope === 'category' ? selectedCategoryId : undefined,
      direction,
      mode,
      value: numericValue,
      rounding,
    }),
    [scope, selectedCategoryId, direction, mode, numericValue, rounding]
  );

  const { rows, summary } = useMemo(
    () => buildBulkPricePreview(menuItems, categories, params, excludedIds),
    [menuItems, categories, params, excludedIds]
  );

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.categoryName.toLowerCase().includes(q)
    );
  }, [rows, searchQuery]);

  const toggleIncludeRow = (id: number) => {
    setConfirming(false);
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleToggleAllFiltered = () => {
    setConfirming(false);
    const allFilteredIncluded =
      filteredRows.length > 0 && filteredRows.every((r) => r.included);
    setExcludedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredIncluded) {
        filteredRows.forEach((r) => next.add(r.id));
      } else {
        filteredRows.forEach((r) => next.delete(r.id));
      }
      return next;
    });
  };

  const handleModeSwitch = (nextMode: BulkPriceMode) => {
    if (nextMode === mode) return;
    setConfirming(false);
    setErrorMsg(null);
    setMode(nextMode);
    if (nextMode === 'percent') {
      setValueInput('10');
    } else {
      setValueInput(currencyUnit === 'rial' ? '100000' : '10000');
    }
  };

  const handleRequestConfirm = () => {
    setErrorMsg(null);
    if (numericValue <= 0) {
      setErrorMsg(
        mode === 'percent'
          ? 'لطفاً درصد افزایش یا کاهش معتبر (بزرگ‌تر از صفر) وارد کنید.'
          : `لطفاً مبلغ تغییر معتبر (بزرگ‌تر از صفر ${currencyLabel}) وارد کنید.`
      );
      return;
    }
    if (direction === 'decrease' && mode === 'percent' && numericValue > 100) {
      setErrorMsg('درصد کاهش قیمت نمی‌تواند بیشتر از ۱۰۰٪ باشد.');
      return;
    }
    if (summary.changedCount === 0) {
      setErrorMsg('با تنظیمات فعلی، قیمت هیچ محصولی تغییر نمی‌کند.');
      return;
    }
    setConfirming(true);
  };

  const handleConfirmApply = async () => {
    if (isApplying) return;
    setIsApplying(true);
    setErrorMsg(null);

    try {
      const targetCategoryName =
        scope === 'category'
          ? categories.find((c) => c.id === selectedCategoryId)?.name
          : undefined;

      const result = await applyBulkPriceUpdates(rows, {
        params,
        categoryName: targetCategoryName,
        currencyLabel,
        currencyUnit,
      });

      if (result.updatedCount === 0) {
        setErrorMsg('هیچ تغییری برای ثبت وجود نداشت.');
        setConfirming(false);
        setIsApplying(false);
        return;
      }

      const dirText = direction === 'increase' ? 'افزایش' : 'کاهش';
      const valText =
        mode === 'percent'
          ? `${numericValue}٪`
          : `${numericValue.toLocaleString('en-US')} ${currencyLabel}`;

      onApplied({
        ...result,
        description: `${dirText} ${valText} روی ${result.updatedCount} محصول منو با موفقیت اعمال شد.`,
      });
    } catch (err: any) {
      console.error('Bulk price update failed:', err);
      setErrorMsg(
        'خطا در به‌روزرسانی قیمت‌ها: ' + (err?.message || 'خطای نامشخص')
      );
      setConfirming(false);
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/50 backdrop-blur-md flex items-end sm:items-center justify-center z-[110] p-0 sm:p-4 animate-in fade-in"
      dir="rtl"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isApplying) onClose();
      }}
    >
      <div
        className="bg-white/98 backdrop-blur-2xl w-full sm:max-w-4xl rounded-t-3xl sm:rounded-3xl shadow-2xl border border-black/[0.08] max-h-[94dvh] sm:max-h-[90dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-black/[0.06] bg-white shrink-0">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-lg font-bold text-neutral-900 tracking-tight truncate">
              تغییر قیمت گروهی محصولات صندوق
            </h3>
            <p className="text-[11px] sm:text-xs text-neutral-500 mt-0.5 truncate">
              اعمال افزایش یا کاهش درصدی و مبلغی روی تمام اقلام منو بدون تغییر در فاکتورهای قبلی
            </p>
          </div>
          <button
            type="button"
            disabled={isApplying}
            onClick={onClose}
            className="w-9 h-9 rounded-xl flex items-center justify-center text-neutral-500 hover:text-neutral-900 hover:bg-black/[0.05] transition-all cursor-pointer active:scale-95 shrink-0"
            aria-label="بستن"
          >
            <X size={20} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-2xl bg-[#FF3B30]/10 border border-[#FF3B30]/25 text-[#FF3B30] text-xs font-semibold flex items-center gap-2">
              <AlertCircle size={16} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Controls Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 bg-[#F5F5F7]/90 p-3.5 sm:p-4 rounded-2xl border border-black/[0.05]">
            {/* Scope Selector */}
            <div className="lg:col-span-5 space-y-2">
              <label className="block text-[11px] font-bold text-neutral-600">
                ۱. محدوده محصولات مشمول
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setScope('all');
                    setConfirming(false);
                  }}
                  className={`min-h-[40px] px-2 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer border ${
                    scope === 'all'
                      ? 'bg-[#007AFF] text-white border-[#007AFF] shadow-sm'
                      : 'bg-white text-neutral-700 border-black/[0.06] hover:bg-neutral-50'
                  }`}
                >
                  همه محصولات
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScope('active_only');
                    setConfirming(false);
                  }}
                  className={`min-h-[40px] px-2 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer border ${
                    scope === 'active_only'
                      ? 'bg-[#007AFF] text-white border-[#007AFF] shadow-sm'
                      : 'bg-white text-neutral-700 border-black/[0.06] hover:bg-neutral-50'
                  }`}
                >
                  فقط فعال‌ها
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScope('category');
                    setConfirming(false);
                  }}
                  disabled={categories.length === 0}
                  className={`min-h-[40px] px-2 py-1.5 rounded-xl text-[11px] font-bold transition-all cursor-pointer border disabled:opacity-40 ${
                    scope === 'category'
                      ? 'bg-[#007AFF] text-white border-[#007AFF] shadow-sm'
                      : 'bg-white text-neutral-700 border-black/[0.06] hover:bg-neutral-50'
                  }`}
                >
                  گروه خاص
                </button>
              </div>

              {scope === 'category' && categories.length > 0 && (
                <select
                  value={selectedCategoryId}
                  onChange={(e) => {
                    setSelectedCategoryId(Number(e.target.value));
                    setConfirming(false);
                  }}
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-white border border-black/[0.1] focus:border-[#007AFF] outline-none text-xs font-bold text-neutral-800"
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              )}

              {/* Rounding */}
              <div className="pt-1">
                <label className="block text-[11px] font-bold text-neutral-600 mb-1">
                  رند کردن قیمت نهایی
                </label>
                <select
                  value={rounding}
                  onChange={(e) => {
                    setRounding(e.target.value as BulkPriceRounding);
                    setConfirming(false);
                  }}
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl bg-white border border-black/[0.1] focus:border-[#007AFF] outline-none text-xs font-semibold text-neutral-800"
                >
                  <option value="1000">رند به نزدیک‌ترین ۱,۰۰۰ {currencyLabel} (پیشنهادی)</option>
                  <option value="5000">رند به نزدیک‌ترین ۵,۰۰۰ {currencyLabel}</option>
                  <option value="10000">رند به نزدیک‌ترین ۱۰,۰۰۰ {currencyLabel}</option>
                  <option value="500">رند به نزدیک‌ترین ۵۰۰ {currencyLabel}</option>
                  <option value="100">رند به نزدیک‌ترین ۱۰۰ {currencyLabel}</option>
                  <option value="none">بدون رند (دقیق تا عدد صحیح)</option>
                </select>
              </div>
            </div>

            {/* Direction & Mode & Value */}
            <div className="lg:col-span-7 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {/* Direction */}
                <div>
                  <label className="block text-[11px] font-bold text-neutral-600 mb-1.5">
                    ۲. نوع تغییر قیمت
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setDirection('increase');
                        setConfirming(false);
                      }}
                      className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer border ${
                        direction === 'increase'
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                          : 'bg-white text-neutral-700 border-black/[0.06] hover:bg-emerald-50/60'
                      }`}
                    >
                      <TrendingUp size={15} />
                      <span>افزایش قیمت</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDirection('decrease');
                        setConfirming(false);
                      }}
                      className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer border ${
                        direction === 'decrease'
                          ? 'bg-[#FF3B30] text-white border-[#FF3B30] shadow-sm'
                          : 'bg-white text-neutral-700 border-black/[0.06] hover:bg-red-50/60'
                      }`}
                    >
                      <TrendingDown size={15} />
                      <span>کاهش قیمت</span>
                    </button>
                  </div>
                </div>

                {/* Mode */}
                <div>
                  <label className="block text-[11px] font-bold text-neutral-600 mb-1.5">
                    ۳. نحوه محاسبه
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleModeSwitch('percent')}
                      className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer border ${
                        mode === 'percent'
                          ? 'bg-neutral-900 text-white border-neutral-900 shadow-sm'
                          : 'bg-white text-neutral-700 border-black/[0.06] hover:bg-neutral-50'
                      }`}
                    >
                      <Percent size={14} />
                      <span>درصدی (٪)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleModeSwitch('amount')}
                      className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer border ${
                        mode === 'amount'
                          ? 'bg-neutral-900 text-white border-neutral-900 shadow-sm'
                          : 'bg-white text-neutral-700 border-black/[0.06] hover:bg-neutral-50'
                      }`}
                    >
                      <Wallet size={14} />
                      <span>مبلغی ({currencyLabel})</span>
                    </button>
                  </div>
                </div>
              </div>

              {/* Amount / Percent Input + Quick Chips */}
              <div>
                <label className="block text-[11px] font-bold text-neutral-600 mb-1.5">
                  ۴. مقدار {direction === 'increase' ? 'افزایش' : 'کاهش'}{' '}
                  {mode === 'percent' ? '(به درصد)' : `(به ${currencyLabel})`}
                </label>
                <div className="relative">
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={mode === 'percent' && direction === 'decrease' ? 100 : undefined}
                    step={mode === 'percent' ? '0.5' : '100'}
                    value={valueInput}
                    onChange={(e) => {
                      setValueInput(e.target.value);
                      setErrorMsg(null);
                      setConfirming(false);
                    }}
                    dir="ltr"
                    placeholder={mode === 'percent' ? '10' : '10000'}
                    className="w-full min-h-[46px] pl-20 pr-4 py-2.5 rounded-xl bg-white border border-black/[0.12] focus:border-[#007AFF] focus:ring-2 focus:ring-[#007AFF]/20 outline-none text-base font-mono font-bold text-neutral-900"
                  />
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-neutral-500 bg-neutral-100 px-2.5 py-1 rounded-lg pointer-events-none">
                    {mode === 'percent' ? 'درصد ٪' : currencyLabel}
                  </span>
                </div>

                {/* Quick preset chips */}
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {mode === 'percent'
                    ? PERCENT_PRESETS.map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          onClick={() => {
                            setValueInput(String(pct));
                            setErrorMsg(null);
                            setConfirming(false);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold border transition-all cursor-pointer active:scale-95 ${
                            Number(valueInput) === pct
                              ? 'bg-[#007AFF] text-white border-[#007AFF]'
                              : 'bg-white text-neutral-700 border-black/[0.08] hover:border-[#007AFF]/40'
                          }`}
                        >
                          {pct}٪
                        </button>
                      ))
                    : amountPresets.map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          onClick={() => {
                            setValueInput(String(amt));
                            setErrorMsg(null);
                            setConfirming(false);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-mono font-bold border transition-all cursor-pointer active:scale-95 ${
                            Number(valueInput) === amt
                              ? 'bg-[#007AFF] text-white border-[#007AFF]'
                              : 'bg-white text-neutral-700 border-black/[0.08] hover:border-[#007AFF]/40'
                          }`}
                        >
                          {amt.toLocaleString('en-US')}
                        </button>
                      ))}
                </div>
              </div>
            </div>
          </div>

          {/* Live Impact Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-3 rounded-2xl bg-neutral-50 border border-black/[0.06]">
              <div className="text-[10px] font-semibold text-neutral-500">محصولات مشمول</div>
              <div className="text-sm sm:text-base font-extrabold text-neutral-900 font-mono mt-0.5">
                {summary.selectedCount} <span className="text-[10px] font-sans font-normal text-neutral-500">از {summary.totalEligibleCount}</span>
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-blue-50/70 border border-blue-200/70">
              <div className="text-[10px] font-semibold text-blue-700">تعداد تغییر قیمت</div>
              <div className="text-sm sm:text-base font-extrabold text-blue-900 font-mono mt-0.5">
                {summary.changedCount} <span className="text-[10px] font-sans font-normal text-blue-700">قلم</span>
              </div>
            </div>
            <div
              className={`p-3 rounded-2xl border ${
                summary.netDeltaSum >= 0
                  ? 'bg-emerald-50/70 border-emerald-200/70'
                  : 'bg-rose-50/70 border-rose-200/70'
              }`}
            >
              <div
                className={`text-[10px] font-semibold ${
                  summary.netDeltaSum >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                میانگین تغییر قیمت
              </div>
              <div
                className={`text-sm sm:text-base font-extrabold font-mono mt-0.5 ${
                  summary.netDeltaSum >= 0 ? 'text-emerald-900' : 'text-rose-900'
                }`}
                dir="ltr"
              >
                {summary.avgDeltaPercent > 0 ? '+' : ''}
                {summary.avgDeltaPercent.toFixed(1)}%
              </div>
            </div>
            <div className="p-3 rounded-2xl bg-neutral-50 border border-black/[0.06]">
              <div className="text-[10px] font-semibold text-neutral-500">تغییر جمع منو</div>
              <div
                className={`text-xs sm:text-sm font-extrabold font-mono mt-1 truncate ${
                  summary.netDeltaSum >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
                dir="ltr"
              >
                {summary.netDeltaSum > 0 ? '+' : ''}
                {summary.netDeltaSum.toLocaleString('en-US')}
              </div>
            </div>
          </div>

          {summary.zeroedCount > 0 && (
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold flex items-center gap-2">
              <AlertCircle size={16} className="text-amber-600 shrink-0" />
              <span>
                توجه: با این میزان کاهش، قیمت {summary.zeroedCount} محصول به صفر ({formatPosCurrency(0)}) می‌رسد. در صورت نیاز تیک آن‌ها را در جدول زیر بردارید.
              </span>
            </div>
          )}

          {/* Search & Toggle All Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="relative flex-1">
              <Search
                size={15}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="جستجوی سریع نام محصول یا گروه در پیش‌نمایش..."
                className="w-full min-h-[40px] pr-9 pl-3 py-2 rounded-xl bg-neutral-100/80 border border-black/[0.06] focus:bg-white focus:border-[#007AFF] outline-none text-xs text-neutral-800"
              />
            </div>
            <button
              type="button"
              onClick={handleToggleAllFiltered}
              disabled={filteredRows.length === 0}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-neutral-100 hover:bg-neutral-200/80 text-neutral-800 text-xs font-bold transition-all cursor-pointer shrink-0 disabled:opacity-40"
            >
              {filteredRows.length > 0 && filteredRows.every((r) => r.included)
                ? 'لغو انتخاب لیست فعلی'
                : 'انتخاب همه لیست فعلی'}
            </button>
          </div>

          {/* Preview List: Desktop Table */}
          <div className="hidden md:block border border-black/[0.08] rounded-2xl overflow-hidden bg-white">
            <div className="max-h-72 overflow-y-auto">
              <table className="w-full text-right border-collapse">
                <thead className="bg-neutral-50 sticky top-0 z-10 border-b border-black/[0.06] text-[11px] font-bold text-neutral-500">
                  <tr>
                    <th className="py-2.5 px-3 w-10 text-center">اعمال</th>
                    <th className="py-2.5 px-3">نام محصول</th>
                    <th className="py-2.5 px-3">دسته‌بندی</th>
                    <th className="py-2.5 px-3 text-left">قیمت فعلی</th>
                    <th className="py-2.5 px-3 text-left">اختلاف</th>
                    <th className="py-2.5 px-3 text-left">قیمت جدید</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/[0.05] text-xs">
                  {filteredRows.map((row) => (
                    <tr
                      key={row.id}
                      onClick={() => toggleIncludeRow(row.id)}
                      className={`cursor-pointer transition-colors ${
                        row.included
                          ? 'hover:bg-blue-50/40'
                          : 'bg-neutral-50/80 opacity-55 hover:opacity-80'
                      }`}
                    >
                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`inline-flex w-5 h-5 rounded-md items-center justify-center border transition-all ${
                            row.included
                              ? 'bg-[#007AFF] border-[#007AFF] text-white'
                              : 'bg-white border-neutral-300 text-transparent'
                          }`}
                        >
                          <Check size={13} />
                        </span>
                      </td>
                      <td className="py-2.5 px-3 font-bold text-neutral-900">
                        <div className="flex items-center gap-1.5">
                          <span>{row.name}</span>
                          {!row.isActive && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">
                              غیرفعال
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-neutral-500">{row.categoryName}</td>
                      <td className="py-2.5 px-3 text-left font-mono text-neutral-600">
                        {formatPosCurrency(row.oldPrice)}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-left font-mono font-bold ${
                          row.delta > 0
                            ? 'text-emerald-600'
                            : row.delta < 0
                            ? 'text-[#FF3B30]'
                            : 'text-neutral-400'
                        }`}
                        dir="ltr"
                      >
                        {row.delta > 0 ? '+' : ''}
                        {row.delta.toLocaleString('en-US')}
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono font-extrabold text-[#007AFF]">
                        {formatPosCurrency(row.newPrice)}
                      </td>
                    </tr>
                  ))}
                  {filteredRows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-neutral-400 text-xs">
                        محصولی برای نمایش در این محدوده یافت نشد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Preview List: Mobile & Android Cards (No horizontal overflow) */}
          <div className="md:hidden space-y-2 max-h-64 overflow-y-auto pr-0.5">
            {filteredRows.map((row) => (
              <div
                key={row.id}
                onClick={() => toggleIncludeRow(row.id)}
                className={`p-3 rounded-2xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                  row.included
                    ? 'bg-white border-black/[0.08] shadow-2xs'
                    : 'bg-neutral-100/70 border-black/[0.04] opacity-60'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-6 h-6 rounded-lg shrink-0 flex items-center justify-center border ${
                      row.included
                        ? 'bg-[#007AFF] border-[#007AFF] text-white'
                        : 'bg-white border-neutral-300 text-transparent'
                    }`}
                  >
                    <Check size={14} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-neutral-900 truncate">
                      {row.name}
                    </div>
                    <div className="text-[10px] text-neutral-500 flex items-center gap-1.5 mt-0.5">
                      <span className="truncate">{row.categoryName}</span>
                      {!row.isActive && (
                        <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-semibold">
                          غیرفعال
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="text-left shrink-0">
                  <div className="text-[10px] text-neutral-400 line-through font-mono">
                    {row.oldPrice.toLocaleString('en-US')}
                  </div>
                  <div className="text-xs font-extrabold text-[#007AFF] font-mono">
                    {formatPosCurrency(row.newPrice)}
                  </div>
                </div>
              </div>
            ))}
            {filteredRows.length === 0 && (
              <div className="py-8 text-center text-xs text-neutral-400 bg-neutral-50 rounded-2xl border border-black/[0.05]">
                محصولی برای نمایش در این محدوده یافت نشد.
              </div>
            )}
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-black/[0.06] bg-white">
          {confirming ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-blue-50/90 border border-blue-200 p-3 rounded-2xl">
              <div className="flex items-center gap-2 text-xs font-bold text-blue-950">
                <CheckCircle2 size={18} className="text-[#007AFF] shrink-0" />
                <span>
                  آیا تغییر قیمت روی {summary.changedCount} محصول (با مجموع اختلاف{' '}
                  {summary.netDeltaSum >= 0 ? '+' : ''}
                  {summary.netDeltaSum.toLocaleString('en-US')} {currencyLabel}) به‌صورت قطعی اعمال شود؟
                </span>
              </div>
              <div className="flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isApplying}
                  onClick={() => setConfirming(false)}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-white border border-black/[0.08] text-neutral-700 text-xs font-bold hover:bg-neutral-50 cursor-pointer"
                >
                  بازگشت
                </button>
                <button
                  type="button"
                  disabled={isApplying}
                  onClick={handleConfirmApply}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-[#34C759] hover:bg-emerald-600 text-white text-xs font-bold shadow-sm cursor-pointer active:scale-95 transition-all disabled:opacity-60"
                >
                  {isApplying ? 'در حال ثبت قیمت‌ها...' : 'بله، اعمال قطعی شود'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-4 py-2.5 rounded-xl text-neutral-600 text-xs font-bold hover:bg-black/[0.05] cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                onClick={handleRequestConfirm}
                disabled={summary.changedCount === 0}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#007AFF] hover:bg-[#0062cc] disabled:bg-neutral-300 text-white text-xs sm:text-sm font-bold shadow-sm cursor-pointer active:scale-95 transition-all flex items-center gap-2"
              >
                <span>اعمال تغییر قیمت روی {summary.changedCount} محصول</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

import React, { useState, useMemo, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Calendar, Plus, Lock, Unlock, CheckCircle2, AlertTriangle,
  ArrowLeft, Download, Upload, FileSpreadsheet, ShieldCheck,
  RefreshCw, X, Receipt, TrendingUp, TrendingDown, Layers, Info
} from 'lucide-react';
import { format, getYear, addDays, endOfYear, startOfDay, endOfDay } from 'date-fns-jalali';
import DatePicker from 'react-multi-date-picker';
import persian from 'react-date-object/calendars/persian';
import persian_fa from 'react-date-object/locales/persian_fa';
import DateObject from 'react-date-object';
import { db, FiscalYear } from '../../lib/db';
import { useFiscalYear } from '../../context/FiscalYearContext';
import { useAuth } from '../../context/AuthContext';
import {
  createFiscalYear,
  previewFiscalYearClose,
  executeFiscalYearClose,
  reopenClosedFiscalYear,
  getJalaliYearBounds,
  isDateInFiscalYear,
  doesChequeBelongToFiscalYear,
  BASELINE_JALALI_YEAR,
  FiscalYearClosePreview
} from '../../lib/fiscalYearService';
import {
  formatCurrency,
  posToAccountingAmount,
  exportFiscalYearCompressedBackup,
  inspectMultipleFiscalYearFiles,
  importMultipleFiscalYearSqlBackups,
  MultiFiscalYearBackupItem,
  toSafeMoney
} from '../../lib/utils';

export default function FiscalYearTab() {
  const { fiscalYears, activeFiscalYear, setActiveFiscalYearById, refreshFiscalYears } = useFiscalYear();
  const { currentUser, can } = useAuth();
  const canManage = can('fiscal_year_manage') || currentUser?.role === 'admin';

  // Live operational datasets to display real-time stats per fiscal year card
  const orders = useLiveQuery(() => db.orders.toArray(), [], []);
  const expenses = useLiveQuery(() => db.expenses.toArray(), [], []);
  const salaries = useLiveQuery(() => db.salaryPayments.toArray(), [], []);
  const journals = useLiveQuery(() => db.journalEntries.toArray(), [], []);
  const cheques = useLiveQuery(() => db.cheques.toArray(), [], []);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [busyYearId, setBusyYearId] = useState<number | null>(null);

  // Create New Fiscal Year Modal state
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const currentJalali = Math.max(BASELINE_JALALI_YEAR, getYear(new Date()));
  const defaultNextYear = useMemo(() => {
    const maxCode = fiscalYears.reduce((m, f) => Math.max(m, Number(f.code) || 0), currentJalali);
    return maxCode >= currentJalali ? maxCode + 1 : currentJalali + 1;
  }, [fiscalYears, currentJalali]);

  const [newYearNum, setNewYearNum] = useState<number>(currentJalali + 1);
  const [newTitle, setNewTitle] = useState<string>('');
  const [newCode, setNewCode] = useState<string>('');
  const [useCustomDates, setUseCustomDates] = useState(false);
  const [customStartObj, setCustomStartObj] = useState<DateObject>(new DateObject({ calendar: persian, locale: persian_fa }));
  const [customEndObj, setCustomEndObj] = useState<DateObject>(new DateObject({ calendar: persian, locale: persian_fa }));
  const [switchAfterCreate, setSwitchAfterCreate] = useState(true);
  const [isCreating, setIsCreating] = useState(false);

  // Close Fiscal Year Wizard Modal state
  const [closePreview, setClosePreview] = useState<FiscalYearClosePreview | null>(null);
  const [previewTab, setPreviewTab] = useState<'summary' | 'profit' | 'closing' | 'opening' | 'cheques'>('summary');
  const [closingNotes, setClosingNotes] = useState('');
  const [switchToNextOnClose, setSwitchToNextOnClose] = useState(true);
  const [isClosingExec, setIsClosingExec] = useState(false);
  const [isRefreshingPreview, setIsRefreshingPreview] = useState(false);
  const [closeEndObj, setCloseEndObj] = useState<DateObject>(new DateObject({ calendar: persian, locale: persian_fa }));
  const [nextStartObj, setNextStartObj] = useState<DateObject>(new DateObject({ calendar: persian, locale: persian_fa }));
  const [nextEndObj, setNextEndObj] = useState<DateObject>(new DateObject({ calendar: persian, locale: persian_fa }));
  const [closeNextCode, setCloseNextCode] = useState('');
  const [closeNextTitle, setCloseNextTitle] = useState('');

  // Reopen Modal state
  const [reopenTarget, setReopenTarget] = useState<FiscalYear | null>(null);
  const [isReopening, setIsReopening] = useState(false);

  // Restore Per-Year Backup state (supports single or multiple fiscal years simultaneously)
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pendingRestoreFiles, setPendingRestoreFiles] = useState<MultiFiscalYearBackupItem[]>([]);
  const [restoreProgress, setRestoreProgress] = useState<{ current: number; total: number; title: string } | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);

  const openCreateModal = () => {
    const suggested = defaultNextYear;
    const b = getJalaliYearBounds(suggested);
    setNewYearNum(suggested);
    setNewCode(b.code);
    setNewTitle(b.title);
    setCustomStartObj(new DateObject({ date: b.startDate, calendar: persian, locale: persian_fa }));
    setCustomEndObj(new DateObject({ date: b.endDate, calendar: persian, locale: persian_fa }));
    setUseCustomDates(false);
    setIsCreateOpen(true);
  };

  const handleJalaliYearSelectChange = (yr: number) => {
    setNewYearNum(yr);
    const b = getJalaliYearBounds(yr);
    setNewCode(b.code);
    setNewTitle(b.title);
    setCustomStartObj(new DateObject({ date: b.startDate, calendar: persian, locale: persian_fa }));
    setCustomEndObj(new DateObject({ date: b.endDate, calendar: persian, locale: persian_fa }));
  };

  const handleCreateFiscalYear = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCreating(true);
    setFeedback(null);
    try {
      const created = await createFiscalYear({
        jalaliYear: useCustomDates ? undefined : newYearNum,
        code: newCode,
        title: newTitle,
        startDate: useCustomDates ? customStartObj.toDate() : undefined,
        endDate: useCustomDates ? customEndObj.toDate() : undefined,
        setAsActive: switchAfterCreate
      });
      await refreshFiscalYears();
      setIsCreateOpen(false);
      setFeedback({
        type: 'success',
        message: `${created.title} با موفقیت تعریف شد${switchAfterCreate ? ' و به عنوان سال مالی فعال انتخاب گردید' : ''}.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'خطا در تعریف سال مالی جدید' });
    } finally {
      setIsCreating(false);
    }
  };

  const syncWizardDatesFromPreview = (preview: FiscalYearClosePreview) => {
    setCloseEndObj(new DateObject({ date: new Date(preview.closingEndDate), calendar: persian, locale: persian_fa }));
    setNextStartObj(new DateObject({ date: new Date(preview.nextFiscalYearDraft.startDate), calendar: persian, locale: persian_fa }));
    setNextEndObj(new DateObject({ date: new Date(preview.nextFiscalYearDraft.endDate), calendar: persian, locale: persian_fa }));
    setCloseNextCode(preview.nextFiscalYearDraft.code);
    setCloseNextTitle(preview.nextFiscalYearDraft.title);
  };

  const refreshClosePreviewDates = async (nextOverrides: {
    closingEndDate?: Date;
    nextStartDate?: Date;
    nextEndDate?: Date;
    nextCode?: string;
    nextTitle?: string;
  }) => {
    if (!closePreview?.fiscalYear.id) return;
    setIsRefreshingPreview(true);
    try {
      const updated = await previewFiscalYearClose(closePreview.fiscalYear.id, nextOverrides);
      setClosePreview(updated);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'خطا در بروزرسانی پیش‌نمایش تاریخ‌ها' });
    } finally {
      setIsRefreshingPreview(false);
    }
  };

  const handleOpenCloseWizard = async (fy: FiscalYear) => {
    if (!fy.id) return;
    setBusyYearId(fy.id);
    setFeedback(null);
    try {
      const preview = await previewFiscalYearClose(fy.id);
      setClosePreview(preview);
      syncWizardDatesFromPreview(preview);
      setPreviewTab('summary');
      setClosingNotes('');
      setSwitchToNextOnClose(true);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'خطا در بررسی پیش‌نیازهای بستن سال مالی' });
    } finally {
      setBusyYearId(null);
    }
  };

  const handleCloseDateChanged = async (val: DateObject) => {
    const newClosingDate = endOfDay(val.toDate());
    const autoNextStart = startOfDay(addDays(newClosingDate, 1));
    const autoNextEnd = endOfDay(endOfYear(autoNextStart));
    const nextStartVal = new DateObject({ date: autoNextStart, calendar: persian, locale: persian_fa });
    const nextEndVal = new DateObject({ date: autoNextEnd, calendar: persian, locale: persian_fa });
    setCloseEndObj(val);
    setNextStartObj(nextStartVal);
    setNextEndObj(nextEndVal);
    await refreshClosePreviewDates({
      closingEndDate: newClosingDate,
      nextStartDate: autoNextStart,
      nextEndDate: autoNextEnd,
      nextCode: closeNextCode,
      nextTitle: closeNextTitle
    });
  };

  const handleNextStartChanged = async (val: DateObject) => {
    const newStart = startOfDay(val.toDate());
    setNextStartObj(val);
    let nextEndToUse = endOfDay(nextEndObj.toDate());
    if (nextEndToUse.getTime() <= newStart.getTime()) {
      nextEndToUse = endOfDay(endOfYear(newStart));
      setNextEndObj(new DateObject({ date: nextEndToUse, calendar: persian, locale: persian_fa }));
    }
    await refreshClosePreviewDates({
      closingEndDate: endOfDay(closeEndObj.toDate()),
      nextStartDate: newStart,
      nextEndDate: nextEndToUse,
      nextCode: closeNextCode,
      nextTitle: closeNextTitle
    });
  };

  const handleNextEndChanged = async (val: DateObject) => {
    const newEnd = endOfDay(val.toDate());
    setNextEndObj(val);
    await refreshClosePreviewDates({
      closingEndDate: endOfDay(closeEndObj.toDate()),
      nextStartDate: startOfDay(nextStartObj.toDate()),
      nextEndDate: newEnd,
      nextCode: closeNextCode,
      nextTitle: closeNextTitle
    });
  };

  const handleExecuteClose = async () => {
    if (!closePreview?.fiscalYear.id) return;
    setIsClosingExec(true);
    setFeedback(null);
    try {
      const res = await executeFiscalYearClose({
        fiscalYearId: closePreview.fiscalYear.id,
        closedBy: currentUser?.name || currentUser?.username || 'مدیر مالی',
        closingNotes,
        switchToNextYear: switchToNextOnClose,
        closingEndDate: endOfDay(closeEndObj.toDate()),
        nextStartDate: startOfDay(nextStartObj.toDate()),
        nextEndDate: endOfDay(nextEndObj.toDate()),
        nextCode: closeNextCode.trim() || undefined,
        nextTitle: closeNextTitle.trim() || undefined
      });
      await refreshFiscalYears();
      setClosePreview(null);
      setFeedback({
        type: 'success',
        message: `«${res.closedYear.title}» تا تاریخ ${format(new Date(res.closedYear.endDate), 'yyyy/MM/dd')} بسته شد، و «${res.nextYear.title}» از تاریخ ${format(new Date(res.nextYear.startDate), 'yyyy/MM/dd')} با ${res.chequesCarriedCount.toLocaleString('fa-IR')} فقره چک انتقالی افتتاح گردید.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'خطا هنگام بستن سال مالی' });
    } finally {
      setIsClosingExec(false);
    }
  };

  const handleConfirmReopen = async () => {
    if (!reopenTarget?.id) return;
    setIsReopening(true);
    setFeedback(null);
    try {
      const reopened = await reopenClosedFiscalYear(reopenTarget.id);
      await refreshFiscalYears();
      setReopenTarget(null);
      setFeedback({
        type: 'info',
        message: `«${reopened.title}» بازگشایی شد و اسناد اختتامیه/افتتاحیه قبلی آن حذف گردید. پس از اصلاحات می‌توانید دوباره سال را ببندید.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'خطا در بازگشایی سال مالی' });
    } finally {
      setIsReopening(false);
    }
  };

  const handleExportYearBackup = async (fy: FiscalYear) => {
    if (!fy.id) return;
    setBusyYearId(fy.id);
    setFeedback(null);
    try {
      const res = await exportFiscalYearCompressedBackup(fy.id);
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.fileName;
      a.click();
      URL.revokeObjectURL(url);
      const kbSize = (res.compressedBytes / 1024).toFixed(1);
      setFeedback({
        type: 'success',
        message: `بکاپ اختصاصی ${fy.title} (${res.recordCount.toLocaleString('fa-IR')} رکورد - حجم ${kbSize} کیلوبایت) ذخیره و دانلود شد.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'خطا در تهیه بکاپ سال مالی' });
    } finally {
      setBusyYearId(null);
    }
  };

  const handleFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    setFeedback(null);

    try {
      const { validItems, rejectedFiles } = await inspectMultipleFiscalYearFiles(files);
      if (validItems.length === 0) {
        setFeedback({
          type: 'error',
          message: rejectedFiles[0]?.reason || 'هیچ فایل بکاپ سال مالی معتبری انتخاب نشده است. برای بکاپ یکپارچه از بخش تنظیمات اقدام کنید.'
        });
        return;
      }

      setPendingRestoreFiles((prev) => {
        const byCode = new Map<string, MultiFiscalYearBackupItem>();
        for (const item of prev) byCode.set((item.fiscalYearCode || item.fileName).trim(), item);
        for (const item of validItems) byCode.set((item.fiscalYearCode || item.fileName).trim(), item);
        return Array.from(byCode.values()).sort((a, b) => {
          const aMs = a.startDate ? new Date(a.startDate).getTime() : 0;
          const bMs = b.startDate ? new Date(b.startDate).getTime() : 0;
          if (aMs && bMs && aMs !== bMs) return aMs - bMs;
          return (Number(a.fiscalYearCode) || 0) - (Number(b.fiscalYearCode) || 0);
        });
      });

      if (rejectedFiles.length > 0) {
        setFeedback({
          type: 'error',
          message: `${validItems.length.toLocaleString('fa-IR')} فایل سال مالی آماده بازیابی شد، اما ${rejectedFiles.length.toLocaleString('fa-IR')} فایل نادیده گرفته شد (${rejectedFiles.map(r => r.fileName).join('، ')}).`
        });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'خطا در خواندن فایل‌های بکاپ سال مالی' });
    }
  };

  const handleConfirmYearRestore = async () => {
    if (pendingRestoreFiles.length === 0) return;
    setIsRestoring(true);
    setFeedback(null);
    setRestoreProgress(null);
    try {
      const res = await importMultipleFiscalYearSqlBackups(pendingRestoreFiles, (p) => {
        setRestoreProgress({
          current: p.current,
          total: p.total,
          title: p.item.scopeTitle
        });
      });
      await refreshFiscalYears();
      setPendingRestoreFiles([]);
      setRestoreProgress(null);
      const yearLabels = res.importedYears.map((y) => y.fiscalYearCode || y.scopeTitle).join('، ');
      setFeedback({
        type: 'success',
        message: `بکاپ ${res.totalYears.toLocaleString('fa-IR')} سال مالی (${yearLabels}) با مجموع ${res.totalRecords.toLocaleString('fa-IR')} رکورد بدون تغییر در داده‌های سایر سال‌های مالی بازیابی شد.`
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'خطا در بازیابی بکاپ سال‌های مالی' });
    } finally {
      setIsRestoring(false);
      setRestoreProgress(null);
    }
  };

  const statsByYearId = useMemo(() => {
    const map = new Map<number, {
      ordersCount: number;
      salesTotal: number;
      expensesCount: number;
      expensesTotal: number;
      salariesCount: number;
      journalsCount: number;
      openChequesCount: number;
    }>();

    for (const fy of fiscalYears) {
      if (!fy.id) continue;
      const fyOrders = orders.filter(o => o.status !== 'cancelled' && isDateInFiscalYear(o.createdAt, fy, fiscalYears));
      const fyExp = expenses.filter(ex => isDateInFiscalYear(ex.date, fy, fiscalYears));
      const fySal = salaries.filter(s => isDateInFiscalYear(s.paymentDate, fy, fiscalYears));
      const fyJournals = journals.filter(j =>
        j.fiscalYearId !== undefined && j.fiscalYearId !== null
          ? Number(j.fiscalYearId) === Number(fy.id)
          : isDateInFiscalYear(j.date, fy, fiscalYears)
      );
      const fyCheques = cheques.filter(ch => doesChequeBelongToFiscalYear(ch, fy));

      map.set(fy.id, {
        ordersCount: fyOrders.length,
        salesTotal: fyOrders.reduce((s, o) => s + posToAccountingAmount(o.total || 0, o.currencyUnit), 0),
        expensesCount: fyExp.length,
        expensesTotal: fyExp.reduce((s, ex) => s + toSafeMoney(ex.amount), 0),
        salariesCount: fySal.length,
        journalsCount: fyJournals.length,
        openChequesCount: fyCheques.filter(c => c.status === 'pending' || c.status === 'bounced').length
      });
    }
    return map;
  }, [fiscalYears, orders, expenses, salaries, journals, cheques]);

  return (
    <div className="space-y-5" dir="rtl">
      {/* Header Banner */}
      <div className="bg-gradient-to-l from-indigo-900 via-slate-900 to-slate-800 rounded-2xl p-4 sm:p-6 text-white shadow-lg border border-indigo-500/20">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2.5 flex-wrap">
              <div className="w-10 h-10 rounded-xl bg-indigo-500/25 border border-indigo-400/30 flex items-center justify-center shrink-0">
                <Calendar size={20} className="text-indigo-200" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-black">مدیریت سال‌های مالی، بستن دوره و انتقال اسناد</h2>
                <p className="text-xs text-slate-300 leading-relaxed">
                  سوییچ آنی بین دوره‌های مالی، صدور خودکار سند بستن حساب‌های موقت (۴۱۰۲ به ۴۱۰۱)، سند اختتامیه، سند افتتاحیه، انتقال چک‌های باز و بکاپ‌گیری سال‌به‌سال
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".sql,.gz,.sql.gz"
              className="hidden"
              onChange={handleFileChosen}
            />
            {canManage && (
              <>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Upload size={16} />
                  <span>بازیابی یک یا چند سال مالی</span>
                </button>
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="min-h-[42px] px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-black shadow-md flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Plus size={16} />
                  <span>تعریف سال مالی جدید</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Active Year Quick Bar */}
        {activeFiscalYear && (
          <div className="mt-4 pt-4 border-t border-white/10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-slate-300">سال مالی فعال فعلی در کل برنامه:</span>
              <span className="px-2.5 py-1 rounded-lg bg-white/15 font-black text-white">
                {activeFiscalYear.title}
              </span>
              <span className="text-slate-300 tabular-nums">
                ({format(new Date(activeFiscalYear.startDate), 'yyyy/MM/dd')} تا {format(new Date(activeFiscalYear.endDate), 'yyyy/MM/dd')})
              </span>
              {activeFiscalYear.status === 'closed' ? (
                <span className="px-2.5 py-0.5 rounded-lg bg-amber-500/25 border border-amber-400/40 text-amber-200 font-bold flex items-center gap-1">
                  <Lock size={12} />
                  بسته‌شده (فقط گزارش و مشاهده)
                </span>
              ) : (
                <span className="px-2.5 py-0.5 rounded-lg bg-emerald-500/25 border border-emerald-400/40 text-emerald-200 font-bold flex items-center gap-1">
                  <CheckCircle2 size={12} />
                  باز و عملیاتی
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Inline Feedback Banner */}
      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs sm:text-sm font-bold flex items-start justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : feedback.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-blue-50 border-blue-200 text-blue-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {feedback.type === 'success' ? (
              <CheckCircle2 size={18} className="shrink-0 mt-0.5 text-emerald-600" />
            ) : feedback.type === 'error' ? (
              <AlertTriangle size={18} className="shrink-0 mt-0.5 text-rose-600" />
            ) : (
              <Info size={18} className="shrink-0 mt-0.5 text-blue-600" />
            )}
            <span className="leading-relaxed">{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-1 rounded-lg hover:bg-black/5 shrink-0 cursor-pointer"
            aria-label="بستن پیام"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* Fiscal Years Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {fiscalYears.map((fy) => {
          const isCurrent = Number(activeFiscalYear?.id) === Number(fy.id);
          const isClosed = fy.status === 'closed';
          const stats = statsByYearId.get(fy.id!) || {
            ordersCount: 0,
            salesTotal: 0,
            expensesCount: 0,
            expensesTotal: 0,
            salariesCount: 0,
            journalsCount: 0,
            openChequesCount: 0
          };
          const isBusy = busyYearId === fy.id;

          return (
            <div
              key={fy.id || fy.code}
              className={`rounded-2xl border p-4 sm:p-5 transition-all bg-white shadow-sm flex flex-col justify-between gap-4 ${
                isCurrent ? 'border-indigo-500 ring-2 ring-indigo-500/15' : 'border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="space-y-3.5">
                {/* Card Top */}
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-base font-black text-slate-900">{fy.title}</h3>
                      {isCurrent && (
                        <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 text-[11px] font-black">
                          فعال در سیستم
                        </span>
                      )}
                      {isClosed ? (
                        <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 text-[11px] font-bold flex items-center gap-1">
                          <Lock size={11} />
                          بسته‌شده
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[11px] font-bold flex items-center gap-1">
                          <Unlock size={11} />
                          باز
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 tabular-nums">
                      از <span className="font-bold text-slate-700">{format(new Date(fy.startDate), 'yyyy/MM/dd')}</span> تا{' '}
                      <span className="font-bold text-slate-700">{format(new Date(fy.endDate), 'yyyy/MM/dd')}</span>
                      <span className="mx-1.5 text-slate-300">|</span>
                      <span>کد دوره: {fy.code}</span>
                    </div>
                  </div>
                </div>

                {/* Operational & Accounting Stats Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 bg-slate-50 rounded-xl p-3 border border-slate-100">
                  <div>
                    <div className="text-[11px] text-slate-500">فروش دوره</div>
                    <div className="text-xs sm:text-sm font-black text-emerald-700 tabular-nums mt-0.5">
                      {formatCurrency(stats.salesTotal)}
                    </div>
                    <div className="text-[10px] text-slate-400 tabular-nums">{stats.ordersCount.toLocaleString('fa-IR')} فاکتور</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">خرید و هزینه</div>
                    <div className="text-xs sm:text-sm font-black text-rose-700 tabular-nums mt-0.5">
                      {formatCurrency(stats.expensesTotal)}
                    </div>
                    <div className="text-[10px] text-slate-400 tabular-nums">{stats.expensesCount.toLocaleString('fa-IR')} سند</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">اسناد حسابداری</div>
                    <div className="text-xs sm:text-sm font-black text-slate-800 tabular-nums mt-0.5">
                      {stats.journalsCount.toLocaleString('fa-IR')} سند
                    </div>
                    <div className="text-[10px] text-slate-400 tabular-nums">{stats.salariesCount.toLocaleString('fa-IR')} فیش حقوق</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500">چک‌های باز/برگشتی</div>
                    <div className="text-xs sm:text-sm font-black text-amber-700 tabular-nums mt-0.5">
                      {stats.openChequesCount.toLocaleString('fa-IR')} فقره
                    </div>
                    <div className="text-[10px] text-slate-400">در انتظار تسویه</div>
                  </div>
                </div>

                {/* Closed Year Details */}
                {isClosed && (
                  <div className="rounded-xl bg-amber-50/70 border border-amber-200/80 p-3 text-xs space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-amber-900">
                        نتیجه نهایی سود (زیان) انتقالی به سود انباشته:
                      </span>
                      <span
                        className={`font-black tabular-nums ${
                          (fy.netProfitOrLoss || 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {(fy.netProfitOrLoss || 0) >= 0 ? '+' : '-'}
                        {formatCurrency(Math.abs(fy.netProfitOrLoss || 0))}
                      </span>
                    </div>
                    <div className="text-[11px] text-amber-800 flex flex-wrap items-center gap-x-3 gap-y-1">
                      {fy.closedAt && (
                        <span>تاریخ بستن: {format(new Date(fy.closedAt), 'yyyy/MM/dd HH:mm')}</span>
                      )}
                      {fy.closedBy && <span>توسط: {fy.closedBy}</span>}
                      {(fy.chequesCarriedCount || 0) > 0 && (
                        <span>{fy.chequesCarriedCount?.toLocaleString('fa-IR')} چک به سال بعد منتقل شد</span>
                      )}
                    </div>
                    {fy.closingNotes && (
                      <div className="text-[11px] text-amber-700 pt-0.5">یادداشت: {fy.closingNotes}</div>
                    )}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                {!isCurrent && fy.id && (
                  <button
                    type="button"
                    onClick={() => setActiveFiscalYearById(fy.id!)}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RefreshCw size={14} />
                    <span>سوییچ به این سال مالی</span>
                  </button>
                )}

                {canManage && !isClosed && (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleOpenCloseWizard(fy)}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Lock size={14} />
                    <span>{isBusy ? 'در حال بررسی...' : 'بستن سال مالی و صدور افتتاحیه'}</span>
                  </button>
                )}

                {canManage && isClosed && (
                  <button
                    type="button"
                    onClick={() => setReopenTarget(fy)}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Unlock size={14} />
                    <span>بازگشایی مجدد</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleExportYearBackup(fy)}
                  className="min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer mr-auto"
                >
                  <Download size={14} />
                  <span>بکاپ سال (.sql.gz)</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Create Fiscal Year Modal */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-[110] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4" dir="rtl">
          <form
            onSubmit={handleCreateFiscalYear}
            className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden border border-slate-200"
          >
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Plus size={18} className="text-emerald-400" />
                <h3 className="text-sm sm:text-base font-black">تعریف سال مالی جدید</h3>
              </div>
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">انتخاب سریع سال مالی (از {currentJalali.toLocaleString('fa-IR', { useGrouping: false })} به بعد)</label>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                  {[currentJalali, currentJalali + 1, currentJalali + 2, currentJalali + 3, currentJalali + 4, currentJalali + 5].map((yr) => {
                    const alreadyExists = fiscalYears.some(f => String(f.code).trim() === String(yr));
                    return (
                      <button
                        key={yr}
                        type="button"
                        disabled={alreadyExists}
                        onClick={() => handleJalaliYearSelectChange(yr)}
                        className={`min-h-[42px] rounded-xl text-xs font-black border transition-colors tabular-nums flex flex-col items-center justify-center ${
                          alreadyExists
                            ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                            : newYearNum === yr && !useCustomDates
                            ? 'bg-indigo-600 text-white border-indigo-600 cursor-pointer'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100 cursor-pointer'
                        }`}
                      >
                        <span>{yr.toLocaleString('fa-IR', { useGrouping: false })}</span>
                        {alreadyExists && <span className="text-[9px] font-bold">موجود</span>}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">کد سال مالی</label>
                  <input
                    type="text"
                    required
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-bold tabular-nums focus:ring-2 focus:ring-indigo-500 outline-none"
                    placeholder="مثلاً 1406"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">عنوان سال مالی</label>
                  <input
                    type="text"
                    required
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none"
                    placeholder="مثلاً سال مالی ۱۴۰۶"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={useCustomDates}
                  onChange={(e) => setUseCustomDates(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600 rounded"
                />
                <span>تنظیم دستی تاریخ شروع و پایان (برای دوره‌های مالی میانی / خاص)</span>
              </label>

              {useCustomDates ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">تاریخ شروع</label>
                    <DatePicker
                      value={customStartObj}
                      onChange={(val) => val instanceof DateObject && setCustomStartObj(val)}
                      calendar={persian}
                      locale={persian_fa}
                      inputClass="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">تاریخ پایان</label>
                    <DatePicker
                      value={customEndObj}
                      onChange={(val) => val instanceof DateObject && setCustomEndObj(val)}
                      calendar={persian}
                      locale={persian_fa}
                      inputClass="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-bold"
                    />
                  </div>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 tabular-nums">
                  محدوده خودکار سال شمسی: از{' '}
                  <strong className="text-slate-900">{format(getJalaliYearBounds(newYearNum).startDate, 'yyyy/MM/dd')}</strong>{' '}
                  تا{' '}
                  <strong className="text-slate-900">{format(getJalaliYearBounds(newYearNum).endDate, 'yyyy/MM/dd')}</strong>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={switchAfterCreate}
                  onChange={(e) => setSwitchAfterCreate(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600 rounded"
                />
                <span>بلافاصله پس از ایجاد، به این سال مالی سوییچ شود</span>
              </label>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setIsCreateOpen(false)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={isCreating}
                className="min-h-[42px] px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black cursor-pointer"
              >
                {isCreating ? 'در حال ثبت...' : 'ثبت سال مالی'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Year-End Closing Wizard Modal */}
      {closePreview && (
        <div className="fixed inset-0 z-[115] bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4" dir="rtl">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden border border-slate-200">
            {/* Header */}
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm sm:text-base font-black flex items-center gap-2">
                  <Lock size={18} className="text-amber-400" />
                  <span>بستن قطعی {closePreview.fiscalYear.title} و انتقال افتتاحیه به {closePreview.nextFiscalYearDraft.title}</span>
                </h3>
                <p className="text-[11px] text-slate-300 mt-0.5">
                  پیش‌نمایش کامل اسناد بستن حساب‌های موقت، سند اختتامیه، سند افتتاحیه و چک‌های انتقالی پیش از تایید نهایی
                </p>
              </div>
              <button
                type="button"
                onClick={() => setClosePreview(null)}
                className="p-1.5 rounded-lg hover:bg-white/10 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Sub-Tabs inside Wizard */}
            <div className="px-4 py-2.5 bg-slate-100 border-b border-slate-200 flex flex-wrap gap-1.5 shrink-0">
              {[
                { id: 'summary', label: 'خلاصه و کنترل تراز' },
                { id: 'profit', label: `بستن حساب‌های موقت (${closePreview.profitClosingLines.length})` },
                { id: 'closing', label: `سند اختتامیه (${closePreview.closingEntryLines.length})` },
                { id: 'opening', label: `سند افتتاحیه سال بعد (${closePreview.openingEntryLines.length})` },
                { id: 'cheques', label: `چک‌های انتقالی (${closePreview.chequesToCarryForward.length})` }
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPreviewTab(t.id as any)}
                  className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                    previewTab === t.id
                      ? 'bg-slate-900 text-white'
                      : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* Scrollable Body */}
            <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
              {closePreview.readiness.errors.length > 0 && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1 font-bold">
                  {closePreview.readiness.errors.map((err, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <AlertTriangle size={16} className="shrink-0 mt-0.5 text-rose-600" />
                      <span>{err}</span>
                    </div>
                  ))}
                </div>
              )}

              {closePreview.readiness.warnings.length > 0 && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1 font-medium">
                  {closePreview.readiness.warnings.map((w, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <Info size={16} className="shrink-0 mt-0.5 text-amber-600" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {previewTab === 'summary' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">درآمد خالص فروش</div>
                      <div className="text-sm sm:text-base font-black text-emerald-700 tabular-nums mt-1">
                        {formatCurrency(closePreview.temporarySummary.totalRevenue - closePreview.temporarySummary.totalDiscounts)}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="text-[11px] text-slate-500">بهای تمام‌شده و هزینه‌ها</div>
                      <div className="text-sm sm:text-base font-black text-rose-700 tabular-nums mt-1">
                        {formatCurrency(closePreview.temporarySummary.totalCogs + closePreview.temporarySummary.totalOperatingExpenses)}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 col-span-2 sm:col-span-1">
                      <div className="text-[11px] text-indigo-700">سود (زیان) خالص انتقالی به ۴۱۰۱</div>
                      <div
                        className={`text-sm sm:text-base font-black tabular-nums mt-1 ${
                          closePreview.temporarySummary.netProfitOrLoss >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {closePreview.temporarySummary.netProfitOrLoss >= 0 ? '+' : '-'}
                        {formatCurrency(Math.abs(closePreview.temporarySummary.netProfitOrLoss))}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-3.5 rounded-xl bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">جمع دارایی‌های انتقالی (کد ۱ و ۲)</div>
                      <div className="text-sm font-black text-slate-900 tabular-nums mt-1">
                        {formatCurrency(closePreview.permanentTotals.assetsTotal)}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">جمع بدهی‌های انتقالی (کد ۳)</div>
                      <div className="text-sm font-black text-slate-900 tabular-nums mt-1">
                        {formatCurrency(closePreview.permanentTotals.liabilitiesTotal)}
                      </div>
                    </div>
                    <div className="p-3.5 rounded-xl bg-white border border-slate-200">
                      <div className="text-[11px] text-slate-500">سرمایه و سود انباشته انتقالی (کد ۴)</div>
                      <div className="text-sm font-black text-slate-900 tabular-nums mt-1">
                        {formatCurrency(closePreview.permanentTotals.equityTotal)}
                      </div>
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200 text-xs text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold flex items-center gap-2">
                      <ShieldCheck size={16} className="text-emerald-600" />
                      <span>
                        توازن سند اختتامیه و افتتاحیه:{' '}
                        {closePreview.permanentTotals.isBalanced ? 'تاییدشده و کاملاً متوازن (اختلاف ۰)' : 'نامتوازن!'}
                      </span>
                    </div>
                    <span className="tabular-nums font-black">
                      جمع بدهکار/بستانکار: {formatCurrency(closePreview.permanentTotals.totalClosingDebit)}
                    </span>
                  </div>

                  <div className="p-4 rounded-xl bg-indigo-50/60 border border-indigo-200 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-black text-xs sm:text-sm text-indigo-950 flex items-center gap-2">
                        <Calendar size={16} className="text-indigo-600" />
                        <span>تنظیم تاریخ بستن دوره فعلی و شروع سال مالی جدید</span>
                      </div>
                      {isRefreshingPreview && (
                        <span className="text-[11px] font-bold text-indigo-700 flex items-center gap-1">
                          <RefreshCw size={12} className="animate-spin" />
                          در حال محاسبه مجدد اسناد...
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <label className="text-xs font-bold text-slate-700">تاریخ بستن {closePreview.fiscalYear.title}</label>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleCloseDateChanged(new DateObject({ date: new Date(), calendar: persian, locale: persian_fa }))}
                              className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                            >
                              امروز
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleCloseDateChanged(
                                  new DateObject({
                                    date: getJalaliYearBounds(Number(closePreview.fiscalYear.code) || getYear(new Date(closePreview.fiscalYear.startDate))).endDate,
                                    calendar: persian,
                                    locale: persian_fa
                                  })
                                )
                              }
                              className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                            >
                              پایان سال
                            </button>
                          </div>
                        </div>
                        <DatePicker
                          value={closeEndObj}
                          onChange={(val) => {
                            if (val instanceof DateObject) void handleCloseDateChanged(val);
                          }}
                          calendar={persian}
                          locale={persian_fa}
                          inputClass="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold tabular-nums outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">تاریخ شروع سال مالی جدید (افتتاحیه)</label>
                        <DatePicker
                          value={nextStartObj}
                          onChange={(val) => {
                            if (val instanceof DateObject) void handleNextStartChanged(val);
                          }}
                          calendar={persian}
                          locale={persian_fa}
                          inputClass="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold tabular-nums outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">تاریخ پایان سال مالی جدید</label>
                        <DatePicker
                          value={nextEndObj}
                          onChange={(val) => {
                            if (val instanceof DateObject) void handleNextEndChanged(val);
                          }}
                          calendar={persian}
                          locale={persian_fa}
                          inputClass="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold tabular-nums outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">کد سال مالی جدید</label>
                        <input
                          type="text"
                          value={closeNextCode}
                          onChange={(e) => setCloseNextCode(e.target.value)}
                          onBlur={() =>
                            refreshClosePreviewDates({
                              closingEndDate: endOfDay(closeEndObj.toDate()),
                              nextStartDate: startOfDay(nextStartObj.toDate()),
                              nextEndDate: endOfDay(nextEndObj.toDate()),
                              nextCode: closeNextCode,
                              nextTitle: closeNextTitle
                            })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold tabular-nums outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">عنوان سال مالی جدید</label>
                        <input
                          type="text"
                          value={closeNextTitle}
                          onChange={(e) => setCloseNextTitle(e.target.value)}
                          onBlur={() =>
                            refreshClosePreviewDates({
                              closingEndDate: endOfDay(closeEndObj.toDate()),
                              nextStartDate: startOfDay(nextStartObj.toDate()),
                              nextEndDate: endOfDay(nextEndObj.toDate()),
                              nextCode: closeNextCode,
                              nextTitle: closeNextTitle
                            })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs sm:text-sm font-bold outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3 pt-1">
                    <div>
                      <label className="block text-xs font-bold text-slate-700 mb-1">یادداشت بستن سال مالی (اختیاری)</label>
                      <input
                        type="text"
                        value={closingNotes}
                        onChange={(e) => setClosingNotes(e.target.value)}
                        className="w-full px-3 py-2.5 rounded-xl border border-slate-300 text-xs sm:text-sm outline-none focus:ring-2 focus:ring-indigo-500"
                        placeholder="مثلاً تایید نهایی حسابرس داخلی در پایان سال..."
                      />
                    </div>
                    <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={switchToNextOnClose}
                        onChange={(e) => setSwitchToNextOnClose(e.target.checked)}
                        className="w-4 h-4 accent-indigo-600 rounded"
                      />
                      <span>پس از بستن، سیستم به‌طور خودکار روی «{closeNextTitle || closePreview.nextFiscalYearDraft.title}» قرار گیرد</span>
                    </label>
                  </div>
                </div>
              )}

              {(previewTab === 'profit' || previewTab === 'closing' || previewTab === 'opening') && (
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-100 text-slate-700 font-bold">
                      <tr>
                        <th className="p-2.5">کد حساب</th>
                        <th className="p-2.5">عنوان حساب</th>
                        <th className="p-2.5">تفصیل</th>
                        <th className="p-2.5">شرح آرتیکل</th>
                        <th className="p-2.5">بدهکار</th>
                        <th className="p-2.5">بستانکار</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(previewTab === 'profit'
                        ? closePreview.profitClosingLines
                        : previewTab === 'closing'
                        ? closePreview.closingEntryLines
                        : closePreview.openingEntryLines
                      ).map((line, i) => (
                        <tr key={i} className="hover:bg-slate-50">
                          <td className="p-2.5 font-mono font-bold text-slate-700">{line.accountCode}</td>
                          <td className="p-2.5 font-bold text-slate-900">{line.accountName}</td>
                          <td className="p-2.5 text-slate-600">{line.detailName || '-'}</td>
                          <td className="p-2.5 text-slate-600">{line.description || '-'}</td>
                          <td className="p-2.5 font-bold tabular-nums text-emerald-700">
                            {line.debit > 0 ? formatCurrency(line.debit) : '-'}
                          </td>
                          <td className="p-2.5 font-bold tabular-nums text-rose-700">
                            {line.credit > 0 ? formatCurrency(line.credit) : '-'}
                          </td>
                        </tr>
                      ))}
                      {(previewTab === 'profit'
                        ? closePreview.profitClosingLines
                        : previewTab === 'closing'
                        ? closePreview.closingEntryLines
                        : closePreview.openingEntryLines
                      ).length === 0 && (
                        <tr>
                          <td colSpan={6} className="p-6 text-center text-slate-400">
                            آرتیکلی برای این بخش وجود ندارد.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {previewTab === 'cheques' && (
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-100 text-slate-700 font-bold">
                      <tr>
                        <th className="p-2.5">نوع</th>
                        <th className="p-2.5">شماره چک</th>
                        <th className="p-2.5">بانک</th>
                        <th className="p-2.5">طرف حساب</th>
                        <th className="p-2.5">سررسید</th>
                        <th className="p-2.5">وضعیت</th>
                        <th className="p-2.5">مبلغ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {closePreview.chequesToCarryForward.map((ch) => (
                        <tr key={ch.id} className="hover:bg-slate-50">
                          <td className="p-2.5 font-bold">
                            {ch.type === 'received' ? (
                              <span className="text-emerald-700">دریافتی</span>
                            ) : (
                              <span className="text-rose-700">پرداختی</span>
                            )}
                          </td>
                          <td className="p-2.5 font-mono font-bold">{ch.chequeNumber}</td>
                          <td className="p-2.5">{ch.bankName}</td>
                          <td className="p-2.5">{ch.type === 'received' ? ch.drawerName : ch.recipientName}</td>
                          <td className="p-2.5 tabular-nums">{format(new Date(ch.dueDate), 'yyyy/MM/dd')}</td>
                          <td className="p-2.5">
                            {ch.status === 'bounced' ? (
                              <span className="text-rose-700 font-bold">برگشتی</span>
                            ) : (
                              <span className="text-amber-700 font-bold">در جریان وصول</span>
                            )}
                          </td>
                          <td className="p-2.5 font-black tabular-nums">{formatCurrency(ch.amount)}</td>
                        </tr>
                      ))}
                      {closePreview.chequesToCarryForward.length === 0 && (
                        <tr>
                          <td colSpan={7} className="p-6 text-center text-slate-400">
                            هیچ چک در جریان وصول یا برگشتی برای انتقال به سال بعد وجود ندارد.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
              <div className="text-[11px] text-slate-500">
                پس از بستن سال مالی، ویرایش/حذف مستقیم اسناد این دوره قفل می‌شود (بازگشایی مجدد توسط مدیر امکان‌پذیر است).
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setClosePreview(null)}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="button"
                  disabled={!closePreview.readiness.canClose || isClosingExec}
                  onClick={handleExecuteClose}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black flex items-center gap-2 cursor-pointer"
                >
                  <Lock size={15} />
                  <span>{isClosingExec ? 'در حال صدور اسناد و بستن سال...' : 'تایید و بستن قطعی سال مالی'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Reopen Modal */}
      {reopenTarget && (
        <div className="fixed inset-0 z-[115] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4" dir="rtl">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-slate-200">
            <div className="px-5 py-4 bg-amber-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2 font-black text-sm">
                <Unlock size={18} />
                <span>بازگشایی مجدد {reopenTarget.title}</span>
              </div>
              <button type="button" onClick={() => setReopenTarget(null)} className="p-1 rounded-lg hover:bg-white/10 cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <div className="p-5 text-xs sm:text-sm text-slate-700 space-y-2 leading-relaxed">
              <p>
                با بازگشایی مجدد <strong>{reopenTarget.title}</strong>، اسناد سیستمی بستن سود و زیان، سند اختتامیه و سند افتتاحیه منتقل‌شده از این سال حذف می‌شوند تا امکان ثبت یا اصلاح سند فراهم شود.
              </p>
              <p className="text-xs text-slate-500">
                تمامی فاکتورها، هزینه‌ها، چک‌ها و تراکنش‌های واقعی شما دست‌نخورده باقی می‌مانند و پس از اصلاح می‌توانید مجدداً سال مالی را ببندید.
              </p>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setReopenTarget(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={isReopening}
                onClick={handleConfirmReopen}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-black cursor-pointer"
              >
                {isReopening ? 'در حال بازگشایی...' : 'تایید و بازگشایی سال مالی'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Per-Year / Multi-Year Restore Modal */}
      {pendingRestoreFiles.length > 0 && (
        <div className="fixed inset-0 z-[115] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4" dir="rtl">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-xl max-h-[88vh] flex flex-col overflow-hidden border border-slate-200">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 font-black text-sm">
                <Upload size={18} className="text-indigo-400" />
                <span>
                  تایید بازیابی بکاپ ({pendingRestoreFiles.length.toLocaleString('fa-IR')} سال مالی)
                </span>
              </div>
              <button
                type="button"
                disabled={isRestoring}
                onClick={() => setPendingRestoreFiles([])}
                className="p-1 rounded-lg hover:bg-white/10 cursor-pointer disabled:opacity-40"
              >
                <X size={18} />
              </button>
            </div>
            <div className="p-5 text-xs sm:text-sm text-slate-700 space-y-3 overflow-y-auto flex-1 leading-relaxed">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  مجموع رکوردهای آماده بازیابی:{' '}
                  <strong className="tabular-nums text-slate-900">
                    {pendingRestoreFiles.reduce((s, x) => s + x.totalRecords, 0).toLocaleString('fa-IR')}
                  </strong>
                </span>
                <button
                  type="button"
                  disabled={isRestoring}
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 cursor-pointer disabled:opacity-40"
                >
                  <Plus size={14} />
                  <span>افزودن سال مالی دیگر</span>
                </button>
              </div>

              <div className="space-y-2">
                {pendingRestoreFiles.map((item, idx) => (
                  <div
                    key={`${item.fiscalYearCode || item.fileName}-${idx}`}
                    className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-black text-slate-900 flex items-center gap-1.5 flex-wrap">
                        <span className="px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 text-[10px] font-black">
                          ترتیب {(idx + 1).toLocaleString('fa-IR')}
                        </span>
                        <span>{item.scopeTitle}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate mt-0.5 tabular-nums">
                        <span dir="ltr" className="font-mono">{item.fileName}</span> •{' '}
                        {item.totalRecords.toLocaleString('fa-IR')} رکورد
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isRestoring}
                      onClick={() =>
                        setPendingRestoreFiles((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 shrink-0 cursor-pointer disabled:opacity-40"
                      title="حذف از صف"
                    >
                      <X size={15} />
                    </button>
                  </div>
                ))}
              </div>

              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-bold">
                فایل‌ها به‌صورت خودکار به ترتیب زمانی (از قدیمی‌تر به جدیدتر) و کاملاً غیرمخرب ادغام می‌شوند؛ داده‌های سایر سال‌های مالی شما دست‌نخورده باقی می‌مانند.
              </div>
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                disabled={isRestoring}
                onClick={() => setPendingRestoreFiles([])}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 cursor-pointer disabled:opacity-40"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={isRestoring}
                onClick={handleConfirmYearRestore}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black cursor-pointer"
              >
                {restoreProgress
                  ? `در حال بازیابی ${restoreProgress.current.toLocaleString('fa-IR')} از ${restoreProgress.total.toLocaleString('fa-IR')}: ${restoreProgress.title}`
                  : pendingRestoreFiles.length > 1
                  ? `تایید و ادغام همزمان ${pendingRestoreFiles.length.toLocaleString('fa-IR')} سال مالی`
                  : 'تایید و ادغام ایمن بکاپ سال مالی'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

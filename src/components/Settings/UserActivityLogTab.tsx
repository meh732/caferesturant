import React, { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  ActivityActionType,
  ActivityLog,
  ActivityModuleType,
  db,
} from '../../lib/db';
import { useAuth } from '../../context/AuthContext';
import { formatCurrency } from '../../lib/utils';
import { printReportPDF } from '../../lib/reportExporter';
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Filter,
  Laptop,
  LogIn,
  LogOut,
  Monitor,
  PlusCircle,
  Printer,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
  User as UserIcon,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  endOfDay,
  endOfMonth,
  format as formatJalali,
  isWithinInterval,
  startOfDay,
  startOfMonth,
  subDays,
} from 'date-fns-jalali';
import DatePicker from 'react-multi-date-picker';
import persian from 'react-date-object/calendars/persian';
import persian_fa from 'react-date-object/locales/persian_fa';
import DateObject from 'react-date-object';

type DatePreset = 'all' | 'today' | 'yesterday' | 'last_7_days' | 'this_month' | 'custom';
type ActionGroupFilter = 'all' | 'create' | 'update' | 'delete' | 'auth' | 'workflow' | 'backup';

const ACTION_META: Record<
  ActivityActionType,
  { label: string; badgeClass: string; icon: React.ReactNode }
> = {
  create: {
    label: 'ثبت / ایجاد',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    icon: <PlusCircle size={12} />,
  },
  update: {
    label: 'ویرایش',
    badgeClass: 'bg-blue-50 text-blue-700 border-blue-200',
    icon: <Edit3 size={12} />,
  },
  delete: {
    label: 'حذف',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200',
    icon: <Trash2 size={12} />,
  },
  cancel: {
    label: 'ابطال',
    badgeClass: 'bg-red-50 text-red-700 border-red-200',
    icon: <XCircle size={12} />,
  },
  login: {
    label: 'ورود به سیستم',
    badgeClass: 'bg-violet-50 text-violet-700 border-violet-200',
    icon: <LogIn size={12} />,
  },
  logout: {
    label: 'خروج از سیستم',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-300',
    icon: <LogOut size={12} />,
  },
  switch_user: {
    label: 'تغییر کاربر',
    badgeClass: 'bg-indigo-50 text-indigo-700 border-indigo-200',
    icon: <Users size={12} />,
  },
  transfer: {
    label: 'انتقال / حواله',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    icon: <ArrowLeftRight size={12} />,
  },
  approve: {
    label: 'تایید / وصول',
    badgeClass: 'bg-teal-50 text-teal-700 border-teal-200',
    icon: <CheckCircle2 size={12} />,
  },
  reject: {
    label: 'رد / برگشت',
    badgeClass: 'bg-orange-50 text-orange-800 border-orange-200',
    icon: <AlertTriangle size={12} />,
  },
  export: {
    label: 'خروجی / بکاپ',
    badgeClass: 'bg-cyan-50 text-cyan-800 border-cyan-200',
    icon: <Download size={12} />,
  },
  restore: {
    label: 'بازیابی بکاپ',
    badgeClass: 'bg-purple-50 text-purple-700 border-purple-200',
    icon: <RefreshCw size={12} />,
  },
  other: {
    label: 'عملیات سیستمی',
    badgeClass: 'bg-neutral-100 text-neutral-700 border-neutral-200',
    icon: <Activity size={12} />,
  },
};

const MODULE_LABELS: Record<ActivityModuleType, string> = {
  pos: 'صندوق و فروش',
  accounting: 'اسناد و حسابداری',
  banking: 'بانک و صندوق نقدی',
  cheques: 'چک‌ها و دسته‌چک',
  warehouse: 'انبار و خرید',
  menu: 'منو و فرمول ساخت',
  customers: 'مشتریان و باشگاه',
  payroll: 'پرسنل و حقوق',
  users: 'کاربران و دسترسی',
  tables: 'مدیریت میزها',
  settings: 'تنظیمات و پشتیبان‌گیری',
  auth: 'احراز هویت',
  reports: 'گزارشات',
};

const ROLE_LABELS_FA: Record<string, string> = {
  admin: 'مدیر کل',
  accountant: 'حسابدار',
  cashier: 'صندوق‌دار',
  stock: 'انباردار',
  waiter: 'گارسون',
  system: 'سیستم',
};

const PLATFORM_LABELS: Record<string, { label: string; icon: React.ReactNode }> = {
  desktop: { label: 'دسکتاپ وب', icon: <Monitor size={12} /> },
  mobile_web: { label: 'موبایل وب', icon: <Smartphone size={12} /> },
  android: { label: 'اندروید', icon: <Smartphone size={12} /> },
  tauri: { label: 'نسخه ویندوز', icon: <Laptop size={12} /> },
};

function toPersianDateObj(d: Date): DateObject {
  return new DateObject({ date: d, calendar: persian, locale: persian_fa });
}

function safeDate(val: any): Date {
  if (val instanceof Date && !isNaN(val.getTime())) return val;
  const parsed = new Date(val);
  return isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

const PAGE_SIZE = 40;

export default function UserActivityLogTab() {
  const { currentUser } = useAuth();
  const isAdmin = currentUser?.role === 'admin';

  const rawLogs = useLiveQuery(async () => {
    const items = await db.activityLogs.toArray();
    return items.sort(
      (a, b) => safeDate(b.createdAt).getTime() - safeDate(a.createdAt).getTime()
    );
  }, []);

  const users = useLiveQuery(() => db.users.toArray()) || [];

  const [selectedUsername, setSelectedUsername] = useState<string>('all');
  const [actionFilter, setActionFilter] = useState<ActionGroupFilter>('all');
  const [moduleFilter, setModuleFilter] = useState<'all' | ActivityModuleType>('all');
  const [datePreset, setDatePreset] = useState<DatePreset>('all');
  const [startDateObj, setStartDateObj] = useState<DateObject>(() =>
    toPersianDateObj(subDays(new Date(), 7))
  );
  const [endDateObj, setEndDateObj] = useState<DateObject>(() =>
    toPersianDateObj(new Date())
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedLog, setSelectedLog] = useState<ActivityLog | null>(null);
  const [pruneConfirmMode, setPruneConfirmMode] = useState<'none' | '90days' | 'all'>('none');
  const [pruneMessage, setPruneMessage] = useState<string | null>(null);

  // Combine registered users + any deleted/legacy actors present in logs
  const userFilterOptions = useMemo(() => {
    const map = new Map<string, { username: string; name: string; role: string }>();
    for (const u of users) {
      map.set(u.username, {
        username: u.username,
        name: u.name,
        role: u.role,
      });
    }
    for (const log of rawLogs || []) {
      const uname = log.username || 'system';
      if (!map.has(uname)) {
        map.set(uname, {
          username: uname,
          name: log.userName || uname,
          role: log.userRole || 'system',
        });
      }
    }
    return Array.from(map.values());
  }, [users, rawLogs]);

  const dateRange = useMemo(() => {
    const now = new Date();
    switch (datePreset) {
      case 'today':
        return { start: startOfDay(now), end: endOfDay(now) };
      case 'yesterday': {
        const y = subDays(now, 1);
        return { start: startOfDay(y), end: endOfDay(y) };
      }
      case 'last_7_days':
        return { start: startOfDay(subDays(now, 6)), end: endOfDay(now) };
      case 'this_month':
        return { start: startOfMonth(now), end: endOfMonth(now) };
      case 'custom': {
        const s = startDateObj?.toDate?.() || subDays(now, 7);
        const e = endDateObj?.toDate?.() || now;
        return { start: startOfDay(s), end: endOfDay(e) };
      }
      case 'all':
      default:
        return null;
    }
  }, [datePreset, startDateObj, endDateObj]);

  const filteredLogs = useMemo(() => {
    const list = rawLogs || [];
    const q = searchQuery.trim().toLowerCase();

    return list.filter((log) => {
      if (selectedUsername !== 'all' && (log.username || 'system') !== selectedUsername) {
        return false;
      }

      if (moduleFilter !== 'all' && log.module !== moduleFilter) {
        return false;
      }

      if (actionFilter !== 'all') {
        if (actionFilter === 'create' && log.action !== 'create') return false;
        if (actionFilter === 'update' && log.action !== 'update') return false;
        if (
          actionFilter === 'delete' &&
          !['delete', 'cancel'].includes(log.action)
        )
          return false;
        if (
          actionFilter === 'auth' &&
          !['login', 'logout', 'switch_user'].includes(log.action)
        )
          return false;
        if (
          actionFilter === 'workflow' &&
          !['transfer', 'approve', 'reject'].includes(log.action)
        )
          return false;
        if (
          actionFilter === 'backup' &&
          !['export', 'restore'].includes(log.action)
        )
          return false;
      }

      if (dateRange) {
        const dt = safeDate(log.createdAt);
        if (!isWithinInterval(dt, dateRange)) return false;
      }

      if (q) {
        const haystack = [
          log.title,
          log.details,
          log.userName,
          log.username,
          log.referenceNumber,
          log.entityType,
          MODULE_LABELS[log.module],
          ACTION_META[log.action]?.label,
          ...(log.changes || []).map((c) => `${c.label} ${c.oldValue} ${c.newValue}`),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }, [rawLogs, selectedUsername, moduleFilter, actionFilter, dateRange, searchQuery]);

  const kpis = useMemo(() => {
    let creates = 0;
    let updates = 0;
    let deletes = 0;
    const activeActors = new Set<string>();

    for (const log of filteredLogs) {
      activeActors.add(log.username || log.userName);
      if (['create', 'transfer', 'approve'].includes(log.action)) creates++;
      else if (log.action === 'update') updates++;
      else if (['delete', 'cancel', 'reject'].includes(log.action)) deletes++;
    }

    return {
      total: filteredLogs.length,
      creates,
      updates,
      deletes,
      activeUsersCount: activeActors.size,
    };
  }, [filteredLogs]);

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedLogs = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredLogs.slice(start, start + PAGE_SIZE);
  }, [filteredLogs, safePage]);

  const handleSelectPreset = (preset: DatePreset) => {
    setDatePreset(preset);
    setCurrentPage(1);
    const now = new Date();
    if (preset === 'today') {
      setStartDateObj(toPersianDateObj(now));
      setEndDateObj(toPersianDateObj(now));
    } else if (preset === 'yesterday') {
      const y = subDays(now, 1);
      setStartDateObj(toPersianDateObj(y));
      setEndDateObj(toPersianDateObj(y));
    } else if (preset === 'last_7_days') {
      setStartDateObj(toPersianDateObj(subDays(now, 6)));
      setEndDateObj(toPersianDateObj(now));
    } else if (preset === 'this_month') {
      setStartDateObj(toPersianDateObj(startOfMonth(now)));
      setEndDateObj(toPersianDateObj(endOfMonth(now)));
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'ردیف',
      'تاریخ شمسی',
      'ساعت',
      'نام کاربر',
      'نام کاربری',
      'نقش',
      'عملیات',
      'بخش',
      'شماره سند / مرجع',
      'عنوان فعالیت',
      'شرح و جزئیات',
      'مبلغ',
      'واحد پول',
      'پلتفرم',
    ];

    const escapeCsv = (v: any) => {
      const s = String(v ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };

    const rows = filteredLogs.map((log, idx) => {
      const dt = safeDate(log.createdAt);
      const dateStr = formatJalali(dt, 'yyyy/MM/dd');
      const timeStr = formatJalali(dt, 'HH:mm:ss');
      return [
        idx + 1,
        dateStr,
        timeStr,
        log.userName,
        log.username,
        ROLE_LABELS_FA[log.userRole] || log.userRole,
        ACTION_META[log.action]?.label || log.action,
        MODULE_LABELS[log.module] || log.module,
        log.referenceNumber || '',
        log.title,
        log.details || '',
        log.amount !== undefined ? log.amount : '',
        log.currencyUnit === 'rial' ? 'ریال' : log.currencyUnit === 'toman' ? 'تومان' : '',
        PLATFORM_LABELS[log.platform || 'desktop']?.label || log.platform || '',
      ]
        .map(escapeCsv)
        .join(',');
    });

    const csvContent = '\uFEFF' + [headers.map(escapeCsv).join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Arka_User_Activity_${formatJalali(new Date(), 'yyyy-MM-dd')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrintActivityReport = async () => {
    const appSettings = await db.settings.toCollection().first();
    const rows: (string | number)[][] = filteredLogs.map((log, idx) => {
      const dt = safeDate(log.createdAt);
      return [
        (idx + 1).toLocaleString('fa-IR'),
        `${formatJalali(dt, 'yyyy/MM/dd')} - ${formatJalali(dt, 'HH:mm:ss')}`,
        `${log.userName} (@${log.username})`,
        ROLE_LABELS_FA[log.userRole] || log.userRole,
        ACTION_META[log.action]?.label || log.action,
        MODULE_LABELS[log.module] || log.module,
        log.referenceNumber || '-',
        `${log.title}${log.details ? ` — ${log.details}` : ''}`,
        log.amount !== undefined ? formatCurrency(log.amount, log.currencyUnit || 'toman') : '-',
      ];
    });

    printReportPDF(
      'گزارش جامع عملکرد و ممیزی کاربران',
      `تعداد کل عملیات فیلترشده: ${kpis.total.toLocaleString('fa-IR')} مورد`,
      [
        { label: 'کل عملیات', value: kpis.total.toLocaleString('fa-IR') },
        { label: 'ثبت، ایجاد و انتقال', value: kpis.creates.toLocaleString('fa-IR') },
        { label: 'ویرایش و تغییرات', value: kpis.updates.toLocaleString('fa-IR') },
        { label: 'حذف، ابطال و رد', value: kpis.deletes.toLocaleString('fa-IR') },
      ],
      [
        {
          title: 'فهرست ریز عملیات ثبت‌شده کاربران',
          headers: [
            'ردیف',
            'تاریخ و ساعت',
            'کاربر',
            'نقش',
            'نوع عملیات',
            'بخش',
            'شماره سند',
            'شرح و جزئیات',
            'مبلغ',
          ],
          rows,
        },
      ],
      appSettings?.restaurantName || 'مجموعه رستوران و کافه آرکا',
      {
        orientation: 'landscape',
        reportTypeLabel: 'گزارش ممیزی و عملکرد پرسنل',
        metaLines: [
          `کاربران فعال در گزارش: ${kpis.activeUsersCount.toLocaleString('fa-IR')} کاربر`,
        ],
      }
    );
  };

  const handlePruneLogs = async (mode: '90days' | 'all') => {
    try {
      if (mode === 'all') {
        const count = await db.activityLogs.count();
        await db.activityLogs.clear();
        setPruneMessage(`تمامی ${count.toLocaleString('fa-IR')} رکورد لاگ عملکرد پاک‌سازی شد.`);
      } else {
        const cutoff = subDays(new Date(), 90).getTime();
        const oldIds = (await db.activityLogs.toArray())
          .filter((l) => safeDate(l.createdAt).getTime() < cutoff)
          .map((l) => l.id)
          .filter((id): id is number => id !== undefined);
        if (oldIds.length > 0) {
          await db.activityLogs.bulkDelete(oldIds);
        }
        setPruneMessage(
          oldIds.length > 0
            ? `${oldIds.length.toLocaleString('fa-IR')} رکورد قدیمی‌تر از ۹۰ روز پاک‌سازی شد.`
            : 'هیچ لاگ قدیمی‌تر از ۹۰ روز برای حذف وجود نداشت.'
        );
      }
    } catch (err: any) {
      setPruneMessage(`خطا در پاک‌سازی لاگ‌ها: ${err?.message || err}`);
    } finally {
      setPruneConfirmMode('none');
      setTimeout(() => setPruneMessage(null), 5000);
    }
  };

  if (!isAdmin) {
    return (
      <div className="bg-white rounded-2xl border border-rose-200 p-8 text-center space-y-3">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center">
          <ShieldAlert size={28} />
        </div>
        <h3 className="text-base font-bold text-neutral-900">دسترسی محدود به مدیر کل</h3>
        <p className="text-xs text-neutral-500 max-w-md mx-auto leading-relaxed">
          گزارش جامع عملکرد کاربران شامل جزئیات ثبت، ویرایش و حذف اسناد فقط برای مدیر کل سیستم قابل مشاهده است.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5" dir="rtl">
      {/* Header Card */}
      <div className="bg-white rounded-2xl border border-black/[0.06] shadow-2xs p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-indigo-600 to-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <Activity size={22} />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-black text-neutral-900 flex flex-wrap items-center gap-2">
              <span>گزارش جامع عملکرد و ممیزی کاربران</span>
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
                ثبت خودکار لحظه‌ای
              </span>
            </h2>
            <p className="text-xs text-neutral-500 mt-0.5 leading-relaxed">
              ردیابی دقیق تاریخ و ساعت تمام عملیات ثبت، ویرایش، حذف، ابطال، ورود/خروج و تغییرات اسناد توسط هر کاربر در صندوق، حسابداری، انبار، باشگاه مشتریان و تنظیمات
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 justify-end print:hidden">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredLogs.length === 0}
            className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <FileSpreadsheet size={15} />
            <span>خروجی اکسل</span>
          </button>

          <button
            type="button"
            onClick={handlePrintActivityReport}
            disabled={filteredLogs.length === 0}
            className="px-3.5 py-2 rounded-xl bg-neutral-100 hover:bg-neutral-200 disabled:opacity-40 text-neutral-800 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Printer size={15} />
            <span>چاپ / PDF گزارش</span>
          </button>

          <button
            type="button"
            onClick={() => setPruneConfirmMode((m) => (m === '90days' ? 'none' : '90days'))}
            className="px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Trash2 size={14} />
            <span>پاک‌سازی قدیمی‌ها</span>
          </button>
        </div>
      </div>

      {/* Inline Safe Prune Confirmation / Feedback */}
      {pruneMessage && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center gap-2">
          <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
          <span>{pruneMessage}</span>
        </div>
      )}

      {pruneConfirmMode !== 'none' && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-900">
            <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">مدیریت فضای نگهداری گزارش عملکرد</p>
              <p className="text-[11px] text-amber-800 mt-0.5">
                می‌توانید فقط رکوردهای قدیمی‌تر از ۹۰ روز را حذف کنید یا کل تاریخچه لاگ عملکرد را پاک‌سازی نمایید (اسناد مالی و فاکتورها دست‌نخورده باقی می‌مانند).
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handlePruneLogs('90days')}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold cursor-pointer"
            >
              حذف قدیمی‌تر از ۹۰ روز
            </button>
            <button
              type="button"
              onClick={() => handlePruneLogs('all')}
              className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
            >
              پاک کردن کل لاگ‌ها
            </button>
            <button
              type="button"
              onClick={() => setPruneConfirmMode('none')}
              className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 text-xs font-bold cursor-pointer"
            >
              انصراف
            </button>
          </div>
        </div>
      )}

      {/* KPI Summary Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white rounded-2xl border border-black/[0.06] p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-neutral-500 font-semibold">
            <span>کل عملیات در فیلتر</span>
            <Activity size={16} className="text-indigo-600" />
          </div>
          <div className="mt-2 text-2xl font-black text-neutral-900">
            {kpis.total.toLocaleString('fa-IR')}
          </div>
          <div className="text-[11px] text-neutral-400 mt-1">
            توسط {kpis.activeUsersCount.toLocaleString('fa-IR')} کاربر فعال
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-emerald-200/70 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-emerald-700 font-semibold">
            <span>ثبت، ایجاد و انتقال</span>
            <PlusCircle size={16} className="text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-black text-emerald-700">
            {kpis.creates.toLocaleString('fa-IR')}
          </div>
          <div className="text-[11px] text-emerald-600/80 mt-1">
            فاکتور، سند مالی، حواله و پرونده
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-blue-200/70 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-blue-700 font-semibold">
            <span>ویرایش‌ها و تغییرات</span>
            <Edit3 size={16} className="text-blue-600" />
          </div>
          <div className="mt-2 text-2xl font-black text-blue-700">
            {kpis.updates.toLocaleString('fa-IR')}
          </div>
          <div className="text-[11px] text-blue-600/80 mt-1">
            با ثبت دقیق مقادیر قبل و بعد
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-rose-200/70 p-4 shadow-2xs">
          <div className="flex items-center justify-between text-xs text-rose-700 font-semibold">
            <span>حذف، ابطال و رد</span>
            <Trash2 size={16} className="text-rose-600" />
          </div>
          <div className="mt-2 text-2xl font-black text-rose-700">
            {kpis.deletes.toLocaleString('fa-IR')}
          </div>
          <div className="text-[11px] text-rose-600/80 mt-1">
            کنترل حساس عملیات حذف و ابطال
          </div>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white rounded-2xl border border-black/[0.06] shadow-2xs p-4 space-y-3.5 print:hidden">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Search */}
          <div className="relative">
            <Search size={15} className="absolute right-3 top-3 text-neutral-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="جستجو در نام کاربر، شماره سند، شرح..."
              className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-neutral-200 bg-neutral-50 focus:bg-white focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 text-xs outline-none transition-all"
            />
          </div>

          {/* User Dropdown */}
          <div className="relative">
            <UserIcon size={15} className="absolute right-3 top-3 text-neutral-400 pointer-events-none" />
            <select
              value={selectedUsername}
              onChange={(e) => {
                setSelectedUsername(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-neutral-200 bg-neutral-50 focus:bg-white focus:border-blue-500 text-xs font-bold text-neutral-800 outline-none cursor-pointer"
            >
              <option value="all">همه کاربران ({userFilterOptions.length.toLocaleString('fa-IR')})</option>
              {userFilterOptions.map((u) => (
                <option key={u.username} value={u.username}>
                  {u.name} (@{u.username}) - {ROLE_LABELS_FA[u.role] || u.role}
                </option>
              ))}
            </select>
          </div>

          {/* Action Type Filter */}
          <div className="relative">
            <Filter size={15} className="absolute right-3 top-3 text-neutral-400 pointer-events-none" />
            <select
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value as ActionGroupFilter);
                setCurrentPage(1);
              }}
              className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-neutral-200 bg-neutral-50 focus:bg-white focus:border-blue-500 text-xs font-bold text-neutral-800 outline-none cursor-pointer"
            >
              <option value="all">همه نوع عملیات</option>
              <option value="create">فقط ثبت و ایجاد</option>
              <option value="update">فقط ویرایش و تغییر</option>
              <option value="delete">فقط حذف و ابطال</option>
              <option value="workflow">انتقال، تایید و رد اسناد</option>
              <option value="auth">ورود، خروج و تغییر کاربر</option>
              <option value="backup">بکاپ و بازیابی</option>
            </select>
          </div>

          {/* Module Filter */}
          <div>
            <select
              value={moduleFilter}
              onChange={(e) => {
                setModuleFilter(e.target.value as 'all' | ActivityModuleType);
                setCurrentPage(1);
              }}
              className="w-full px-3 py-2.5 rounded-xl border border-neutral-200 bg-neutral-50 focus:bg-white focus:border-blue-500 text-xs font-bold text-neutral-800 outline-none cursor-pointer"
            >
              <option value="all">همه بخش‌های برنامه</option>
              {(Object.keys(MODULE_LABELS) as ActivityModuleType[]).map((mod) => (
                <option key={mod} value={mod}>
                  {MODULE_LABELS[mod]}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Date Presets & Exact Jalali Range */}
        <div className="pt-3 border-t border-neutral-100 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'کل تاریخچه' },
                { id: 'today', label: 'امروز' },
                { id: 'yesterday', label: 'دیروز' },
                { id: 'last_7_days', label: '۷ روز اخیر' },
                { id: 'this_month', label: 'این ماه' },
              ] as { id: DatePreset; label: string }[]
            ).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPreset(p.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  datePreset === p.id
                    ? 'bg-neutral-900 text-white shadow-2xs'
                    : 'bg-neutral-100 text-neutral-600 hover:bg-neutral-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-bold text-neutral-600 flex items-center gap-1.5">
              <Calendar size={14} className="text-blue-600" />
              <span>بازه دلخواه:</span>
            </span>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-neutral-500 font-semibold">از:</span>
              <DatePicker
                value={startDateObj}
                onChange={(val) => {
                  if (val instanceof DateObject) {
                    setStartDateObj(val);
                    setDatePreset('custom');
                    setCurrentPage(1);
                  }
                }}
                calendar={persian}
                locale={persian_fa}
                calendarPosition="bottom-right"
                inputClass={`w-28 sm:w-32 px-2.5 py-1.5 rounded-xl border text-xs font-mono font-bold text-center outline-none ${
                  datePreset === 'custom'
                    ? 'border-blue-400 bg-blue-50/50 text-blue-900'
                    : 'border-neutral-200 bg-neutral-50 text-neutral-700'
                }`}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-neutral-500 font-semibold">تا:</span>
              <DatePicker
                value={endDateObj}
                onChange={(val) => {
                  if (val instanceof DateObject) {
                    setEndDateObj(val);
                    setDatePreset('custom');
                    setCurrentPage(1);
                  }
                }}
                calendar={persian}
                locale={persian_fa}
                calendarPosition="bottom-right"
                inputClass={`w-28 sm:w-32 px-2.5 py-1.5 rounded-xl border text-xs font-mono font-bold text-center outline-none ${
                  datePreset === 'custom'
                    ? 'border-blue-400 bg-blue-50/50 text-blue-900'
                    : 'border-neutral-200 bg-neutral-50 text-neutral-700'
                }`}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Empty State */}
      {filteredLogs.length === 0 ? (
        <div className="bg-white rounded-2xl border border-black/[0.06] p-10 text-center space-y-2.5">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-neutral-100 text-neutral-400 flex items-center justify-center">
            <Clock size={26} />
          </div>
          <h3 className="text-sm font-bold text-neutral-800">
            موردی در گزارش عملکرد کاربران یافت نشد
          </h3>
          <p className="text-xs text-neutral-500 max-w-md mx-auto">
            از این لحظه تمام عملیات ثبت، ویرایش، حذف، ابطال، ورود و خروج کاربران به‌صورت خودکار با نام کاربر، تاریخ و ساعت دقیق در این بخش ثبت و نمایش داده می‌شود.
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Web Table */}
          <div className="hidden md:block bg-white rounded-2xl border border-black/[0.06] shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr className="bg-neutral-50 border-b border-neutral-200 text-[11px] font-bold text-neutral-600">
                    <th className="py-3 px-3.5 w-12 text-center">#</th>
                    <th className="py-3 px-3.5 whitespace-nowrap">تاریخ و ساعت</th>
                    <th className="py-3 px-3.5 whitespace-nowrap">کاربر</th>
                    <th className="py-3 px-3.5 whitespace-nowrap">نوع عملیات</th>
                    <th className="py-3 px-3.5 whitespace-nowrap">بخش</th>
                    <th className="py-3 px-3.5">شرح سند و جزئیات</th>
                    <th className="py-3 px-3.5 whitespace-nowrap">مبلغ</th>
                    <th className="py-3 px-3.5 whitespace-nowrap text-center print:hidden">جزئیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100 text-xs">
                  {paginatedLogs.map((log, idx) => {
                    const dt = safeDate(log.createdAt);
                    const actionInfo = ACTION_META[log.action] || ACTION_META.other;
                    const platInfo = PLATFORM_LABELS[log.platform || 'desktop'] || PLATFORM_LABELS.desktop;
                    const rowNumber = (safePage - 1) * PAGE_SIZE + idx + 1;

                    return (
                      <tr
                        key={log.id || `${rowNumber}-${dt.getTime()}`}
                        onClick={() => setSelectedLog(log)}
                        className="hover:bg-blue-50/35 transition-colors cursor-pointer"
                      >
                        <td className="py-3 px-3.5 text-center font-mono text-neutral-400">
                          {rowNumber.toLocaleString('fa-IR')}
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap">
                          <div className="font-mono font-bold text-neutral-800">
                            {formatJalali(dt, 'yyyy/MM/dd')}
                          </div>
                          <div className="text-[11px] font-mono text-neutral-500 mt-0.5">
                            ساعت {formatJalali(dt, 'HH:mm:ss')}
                          </div>
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <div className="w-7 h-7 rounded-full bg-indigo-50 text-indigo-700 font-bold text-[11px] flex items-center justify-center shrink-0">
                              {(log.userName || 'ک').slice(0, 1)}
                            </div>
                            <div>
                              <div className="font-bold text-neutral-900">{log.userName}</div>
                              <div className="text-[10px] text-neutral-500">
                                @{log.username} · {ROLE_LABELS_FA[log.userRole] || log.userRole}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-bold ${actionInfo.badgeClass}`}
                          >
                            {actionInfo.icon}
                            <span>{actionInfo.label}</span>
                          </span>
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-neutral-100 text-neutral-700 text-[11px] font-semibold">
                            {MODULE_LABELS[log.module] || log.module}
                          </span>
                        </td>
                        <td className="py-3 px-3.5 max-w-md">
                          <div className="font-bold text-neutral-900 flex flex-wrap items-center gap-1.5">
                            <span>{log.title}</span>
                            {log.referenceNumber && (
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                                {log.referenceNumber}
                              </span>
                            )}
                          </div>
                          {log.details && (
                            <p className="text-[11px] text-neutral-500 mt-0.5 line-clamp-1">
                              {log.details}
                            </p>
                          )}
                          <div className="flex items-center gap-2 mt-1 text-[10px] text-neutral-400">
                            <span className="inline-flex items-center gap-1">
                              {platInfo.icon}
                              {platInfo.label}
                            </span>
                            {log.changes && log.changes.length > 0 && (
                              <span className="text-blue-600 font-semibold">
                                • {log.changes.length.toLocaleString('fa-IR')} فیلد تغییر یافته
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap font-bold text-neutral-800">
                          {log.amount !== undefined
                            ? formatCurrency(log.amount, log.currencyUnit || 'toman')
                            : '—'}
                        </td>
                        <td className="py-3 px-3.5 text-center print:hidden">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedLog(log);
                            }}
                            className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                            title="مشاهده جزئیات کامل"
                          >
                            <Eye size={16} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile Web & Android Cards */}
          <div className="md:hidden space-y-3">
            {paginatedLogs.map((log, idx) => {
              const dt = safeDate(log.createdAt);
              const actionInfo = ACTION_META[log.action] || ACTION_META.other;
              const platInfo = PLATFORM_LABELS[log.platform || 'desktop'] || PLATFORM_LABELS.desktop;

              return (
                <div
                  key={log.id || `${idx}-${dt.getTime()}`}
                  onClick={() => setSelectedLog(log)}
                  className="bg-white rounded-2xl border border-black/[0.06] p-4 shadow-2xs space-y-2.5 active:scale-[0.99] transition-transform cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-bold ${actionInfo.badgeClass}`}
                    >
                      {actionInfo.icon}
                      <span>{actionInfo.label}</span>
                    </span>
                    <div className="text-[11px] font-mono text-neutral-500">
                      {formatJalali(dt, 'yyyy/MM/dd')} · {formatJalali(dt, 'HH:mm:ss')}
                    </div>
                  </div>

                  <div>
                    <div className="text-xs font-bold text-neutral-900 leading-snug">
                      {log.title}
                    </div>
                    {log.details && (
                      <p className="text-[11px] text-neutral-500 mt-1 line-clamp-2 leading-relaxed">
                        {log.details}
                      </p>
                    )}
                  </div>

                  <div className="pt-2 border-t border-neutral-100 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-1.5 text-neutral-700 font-semibold">
                      <UserIcon size={13} className="text-indigo-600" />
                      <span>{log.userName}</span>
                      <span className="text-neutral-400">({MODULE_LABELS[log.module]})</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {log.amount !== undefined && (
                        <span className="font-bold text-neutral-900">
                          {formatCurrency(log.amount, log.currencyUnit || 'toman')}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 text-[10px] text-neutral-400">
                        {platInfo.icon}
                        {platInfo.label}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white rounded-2xl border border-black/[0.06] p-3.5 print:hidden">
              <span className="text-xs text-neutral-500 font-semibold">
                صفحه {safePage.toLocaleString('fa-IR')} از {totalPages.toLocaleString('fa-IR')} (
                {filteredLogs.length.toLocaleString('fa-IR')} مورد)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-xl border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 disabled:opacity-40 text-xs font-bold cursor-pointer"
                >
                  قبلی
                </button>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1.5 rounded-xl border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 disabled:opacity-40 text-xs font-bold cursor-pointer"
                >
                  بعدی
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Detail Modal */}
      {selectedLog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm animate-in fade-in"
          onClick={() => setSelectedLog(null)}
        >
          <div
            className="bg-white rounded-3xl max-w-xl w-full p-5 sm:p-6 shadow-2xl border border-black/[0.08] space-y-4 max-h-[88vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-neutral-100">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                  <ShieldCheck size={20} />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-black text-neutral-900">
                    {selectedLog.title}
                  </h3>
                  <p className="text-[11px] text-neutral-500 font-mono mt-0.5">
                    {formatJalali(safeDate(selectedLog.createdAt), 'yyyy/MM/dd - HH:mm:ss')}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="p-1.5 rounded-xl text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-100">
                <span className="text-[11px] text-neutral-500 block">کاربر انجام‌دهنده</span>
                <span className="font-bold text-neutral-900 mt-0.5 block">
                  {selectedLog.userName} (@{selectedLog.username})
                </span>
                <span className="text-[10px] text-indigo-600 font-semibold">
                  {ROLE_LABELS_FA[selectedLog.userRole] || selectedLog.userRole}
                </span>
              </div>

              <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-100">
                <span className="text-[11px] text-neutral-500 block">بخش و عملیات</span>
                <span className="font-bold text-neutral-900 mt-0.5 block">
                  {MODULE_LABELS[selectedLog.module] || selectedLog.module}
                </span>
                <span className="text-[10px] text-neutral-600 font-semibold">
                  {ACTION_META[selectedLog.action]?.label || selectedLog.action}
                </span>
              </div>

              {selectedLog.referenceNumber && (
                <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-100">
                  <span className="text-[11px] text-neutral-500 block">شماره سند / مرجع</span>
                  <span className="font-mono font-bold text-neutral-900 mt-0.5 block">
                    {selectedLog.referenceNumber}
                  </span>
                </div>
              )}

              {selectedLog.amount !== undefined && (
                <div className="p-3 rounded-xl bg-neutral-50 border border-neutral-100">
                  <span className="text-[11px] text-neutral-500 block">مبلغ مرتبط</span>
                  <span className="font-bold text-neutral-900 mt-0.5 block">
                    {formatCurrency(selectedLog.amount, selectedLog.currencyUnit || 'toman')}
                  </span>
                </div>
              )}
            </div>

            {selectedLog.details && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed">
                <span className="font-bold text-slate-900 block mb-1">شرح عملیات:</span>
                {selectedLog.details}
              </div>
            )}

            {selectedLog.changes && selectedLog.changes.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-bold text-neutral-800">
                  فیلدهای ویرایش‌شده (قبل ← بعد):
                </h4>
                <div className="rounded-xl border border-neutral-200 overflow-hidden">
                  <table className="w-full text-right text-xs">
                    <thead>
                      <tr className="bg-neutral-50 border-b border-neutral-200 text-[11px] text-neutral-600">
                        <th className="py-2 px-3">فیلد</th>
                        <th className="py-2 px-3">مقدار قبلی</th>
                        <th className="py-2 px-3">مقدار جدید</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {selectedLog.changes.map((c, idx) => (
                        <tr key={`${c.field}-${idx}`}>
                          <td className="py-2 px-3 font-bold text-neutral-800">{c.label}</td>
                          <td className="py-2 px-3 text-rose-600">{c.oldValue || '—'}</td>
                          <td className="py-2 px-3 text-emerald-700 font-semibold">
                            {c.newValue || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="px-5 py-2 rounded-xl bg-neutral-900 text-white text-xs font-bold cursor-pointer"
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

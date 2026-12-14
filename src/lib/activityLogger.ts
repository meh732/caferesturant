import Dexie from 'dexie';
import {
  db,
  isImportingServerData,
  ActivityActionType,
  ActivityModuleType,
  ActivityLog,
  ActivityLogChange,
  UserRole,
} from './db';

const AUDIT_USER_SNAPSHOT_KEY = 'arka_pos_current_user_snapshot';

export interface AuditActorSnapshot {
  id?: number;
  username: string;
  name: string;
  role: UserRole | 'system';
}

let activityLoggingSuppressedDepth = 0;
let auditHooksAttached = false;

export function setActivityLoggingSuppressed(suppressed: boolean): void {
  if (suppressed) {
    activityLoggingSuppressedDepth++;
  } else {
    activityLoggingSuppressedDepth = Math.max(0, activityLoggingSuppressedDepth - 1);
  }
}

export function isActivityLoggingSuppressed(): boolean {
  return activityLoggingSuppressedDepth > 0 || isImportingServerData;
}

export function setActiveAuditActor(user: {
  id?: number;
  username?: string;
  name?: string;
  role?: UserRole;
} | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!user) {
      localStorage.removeItem(AUDIT_USER_SNAPSHOT_KEY);
      return;
    }
    const snapshot: AuditActorSnapshot = {
      id: user.id,
      username: String(user.username || '').trim(),
      name: String(user.name || user.username || 'کاربر'),
      role: user.role || 'cashier',
    };
    localStorage.setItem(AUDIT_USER_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors
  }
}

export function getActiveAuditActor(): AuditActorSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(AUDIT_USER_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && (parsed.username || parsed.name)) {
      return {
        id: parsed.id ? Number(parsed.id) : undefined,
        username: String(parsed.username || ''),
        name: String(parsed.name || parsed.username || 'کاربر'),
        role: parsed.role || 'cashier',
      };
    }
  } catch {
    // Ignore malformed snapshot
  }
  return null;
}

export function detectAuditPlatform(): 'desktop' | 'mobile_web' | 'android' | 'tauri' {
  if (typeof window === 'undefined') return 'desktop';
  const w = window as any;
  if (w.__TAURI_INTERNALS__ || w.__TAURI__ || w.arkaElectron) {
    return 'tauri';
  }
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  if (ua.includes('android') || w.Capacitor?.getPlatform?.() === 'android') {
    return 'android';
  }
  if (
    window.innerWidth < 768 ||
    /iphone|ipad|ipod|mobile|opera mini|iemobile/i.test(ua)
  ) {
    return 'mobile_web';
  }
  return 'desktop';
}

function getLocalCurrencyUnit(type: 'accounting' | 'pos'): 'toman' | 'rial' {
  if (typeof window === 'undefined') return 'toman';
  try {
    const acc = localStorage.getItem('arka_currency_unit') === 'rial' ? 'rial' : 'toman';
    if (type === 'accounting') return acc;
    const pos = localStorage.getItem('arka_pos_currency_unit');
    return pos === 'rial' ? 'rial' : pos === 'toman' ? 'toman' : acc;
  } catch {
    return 'toman';
  }
}

export interface RecordActivityInput {
  action: ActivityActionType;
  module: ActivityModuleType;
  entityType: string;
  entityId?: string | number;
  referenceNumber?: string;
  title: string;
  details?: string;
  amount?: number;
  currencyUnit?: 'toman' | 'rial';
  changes?: ActivityLogChange[];
  actorOverride?: AuditActorSnapshot | null;
}

/**
 * Safely writes an activity log outside any active Dexie transaction so it
 * never triggers NotFoundError when another rw transaction omits activityLogs.
 */
let lastAuditLogId = 0;
function nextAuditLogId(): number {
  const candidate = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  lastAuditLogId = Math.max(candidate, lastAuditLogId + 1);
  return lastAuditLogId;
}

export function recordUserActivity(input: RecordActivityInput): void {
  if (typeof window === 'undefined') return;
  const actor = input.actorOverride ?? getActiveAuditActor();
  const resolvedActor: AuditActorSnapshot = actor || {
    username: 'system',
    name: 'سیستم',
    role: 'system',
  };

  const entry: ActivityLog = {
    id: nextAuditLogId(),
    userId: resolvedActor.id,
    username: resolvedActor.username || 'system',
    userName: resolvedActor.name || 'سیستم',
    userRole: resolvedActor.role || 'system',
    action: input.action,
    module: input.module,
    entityType: input.entityType,
    entityId: input.entityId,
    referenceNumber: input.referenceNumber,
    title: input.title,
    details: input.details,
    amount:
      typeof input.amount === 'number' && Number.isFinite(input.amount)
        ? input.amount
        : undefined,
    currencyUnit: input.currencyUnit,
    platform: detectAuditPlatform(),
    changes:
      Array.isArray(input.changes) && input.changes.length > 0
        ? input.changes.slice(0, 15)
        : undefined,
    createdAt: new Date(),
  };

  setTimeout(() => {
    try {
      Dexie.ignoreTransaction(() => {
        db.activityLogs.add(entry).catch((err) => {
          console.warn('[ActivityLogger] Failed to save activity log:', err);
        });
      });
    } catch (err) {
      console.warn('[ActivityLogger] Error scheduling activity log:', err);
    }
  }, 0);
}

// ---------------------------------------------------------------------------
// Sensitive field protection & Persian formatting helpers
// ---------------------------------------------------------------------------
const SENSITIVE_FIELDS = new Set([
  'password',
  'telegramBotToken',
  'baleBotToken',
  'eitaaToken',
  'snappfoodApiKey',
  'wifiPassword',
  'clientSecret',
]);

const IGNORED_DIFF_FIELDS = new Set([
  'id',
  'tempId',
  'updatedAt',
  'createdAt',
  'lastSyncedAt',
]);

const FIELD_LABELS: Record<string, string> = {
  name: 'نام',
  title: 'عنوان',
  description: 'شرح',
  notes: 'توضیحات',
  amount: 'مبلغ',
  totalAmount: 'مبلغ کل',
  subtotal: 'جمع اقلام',
  discountAmount: 'تخفیف',
  taxAmount: 'مالیات',
  deliveryFee: 'هزینه ارسال',
  status: 'وضعیت',
  paymentMethod: 'روش پرداخت',
  bankName: 'نام بانک',
  accountNumber: 'شماره حساب',
  cardNumber: 'شماره کارت',
  shabaNumber: 'شماره شبا',
  accountHolder: 'صاحب حساب',
  initialBalance: 'موجودی اول دوره',
  balance: 'موجودی',
  isDefaultPos: 'پوز پیش‌فرض',
  isDefault: 'پیش‌فرض',
  isActive: 'وضعیت فعال',
  posEnabled: 'اتصال پوز',
  posIp: 'آی‌پی دستگاه پوز',
  posPort: 'پورت پوز',
  posDriver: 'درایور پوز',
  posTerminalId: 'شماره پایانه',
  posMerchantId: 'شماره پذیرنده',
  phone: 'تلفن / موبایل',
  address: 'آدرس',
  tier: 'سطح باشگاه',
  isClubMember: 'عضویت باشگاه',
  discountPercentage: 'درصد تخفیف اختصاصی',
  creditLimit: 'سقف اعتبار',
  walletBalance: 'موجودی کیف پول',
  debtBalance: 'بدهی حساب دفتری',
  loyaltyPoints: 'امتیاز باشگاه',
  price: 'قیمت فروش',
  unitPrice: 'قیمت واحد',
  weightedAveragePrice: 'میانگین موزون قیمت',
  quantity: 'تعداد / مقدار',
  minStockAlert: 'حداقل هشدار موجودی',
  unit: 'واحد سنجش',
  category: 'دسته‌بندی',
  categoryId: 'شناسه دسته‌بندی',
  isAvailable: 'موجودی برای فروش',
  dueDate: 'تاریخ سررسید',
  issueDate: 'تاریخ صدور',
  clearedDate: 'تاریخ وصول',
  chequeNumber: 'شماره چک',
  sayadNumber: 'شناسه صیاد',
  drawerName: 'صادرکننده',
  recipientName: 'در وجه',
  transferredTo: 'واگذار شده به',
  bounceReason: 'علت برگشت',
  username: 'نام کاربری',
  password: 'رمز عبور',
  role: 'نقش کاربری',
  permissions: 'سطوح دسترسی',
  baseSalary: 'حقوق پایه',
  roleTitle: 'سمت شغلی',
  totalPaid: 'مبلغ پرداختی',
  bonusAmount: 'پاداش / اضافه‌کار',
  deductionsAmount: 'کسورات',
  periodMonth: 'ماه دوره',
  restaurantName: 'نام مجموعه',
  currencyUnit: 'واحد پول حسابداری',
  posCurrencyUnit: 'واحد پول صندوق',
  taxEnabled: 'محاسبه مالیات',
  taxPercentage: 'درصد مالیات',
  date: 'تاریخ',
  entryNumber: 'شماره سند',
  lines: 'آرتیکل‌های سند',
  items: 'اقلام',
  ingredients: 'مواد اولیه فرمول',
  overheadCost: 'هزینه سربار',
  totalCost: 'بهای تمام‌شده',
  telegramBotToken: 'توکن ربات تلگرام',
  baleBotToken: 'توکن ربات بله',
  snappfoodApiKey: 'کلید API اسنپ‌فود',
  wifiPassword: 'رمز وای‌فای',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'نقدی',
  card: 'کارتخوان (پوز)',
  card_to_card: 'کارت به کارت',
  transfer: 'حواله بانکی',
  cheque: 'چک',
  credit: 'نسیه / حساب دفتری',
  wallet: 'کیف پول / اعتبار باشگاه',
  club: 'باشگاه مشتریان',
  mixed: 'ترکیبی',
  snappfood: 'اسنپ‌فود',
};

const ORDER_STATUS_LABELS: Record<string, string> = {
  paid: 'پرداخت شده',
  pending: 'در انتظار پرداخت',
  credit: 'نسیه',
  cancelled: 'ابطال شده',
};

const CHEQUE_STATUS_LABELS: Record<string, string> = {
  pending: 'در جریان',
  cleared: 'وصول / پاس شده',
  bounced: 'برگشت خورده',
  returned: 'عودت شده',
  transferred: 'خرج / واگذار شده',
  cancelled: 'ابطال شده',
};

const ROLE_LABELS_FA: Record<string, string> = {
  admin: 'مدیر کل',
  accountant: 'حسابدار',
  cashier: 'صندوق‌دار',
  stock: 'انباردار',
  waiter: 'گارسون',
  system: 'سیستم',
};

function fmtNum(val: any): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return String(val ?? '-');
  return n.toLocaleString('fa-IR');
}

function formatAuditValue(field: string, val: any): string {
  if (SENSITIVE_FIELDS.has(field)) {
    return val ? '*** (محرمانه)' : '(خالی)';
  }
  if (val === undefined || val === null || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'بله / فعال' : 'خیر / غیرفعال';
  if (val instanceof Date) {
    return val.toLocaleDateString('fa-IR');
  }
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(val)) {
    const d = new Date(val);
    if (!isNaN(d.getTime())) return d.toLocaleDateString('fa-IR');
  }
  if (Array.isArray(val)) {
    if (field === 'permissions') return `${val.length.toLocaleString('fa-IR')} مجوز`;
    return `${val.length.toLocaleString('fa-IR')} مورد`;
  }
  if (typeof val === 'object') {
    return 'تغییر جزئیات';
  }
  if (field === 'paymentMethod' && PAYMENT_METHOD_LABELS[String(val)]) {
    return PAYMENT_METHOD_LABELS[String(val)];
  }
  if (field === 'role' && ROLE_LABELS_FA[String(val)]) {
    return ROLE_LABELS_FA[String(val)];
  }
  if (field === 'currencyUnit' || field === 'posCurrencyUnit') {
    return val === 'rial' ? 'ریال' : 'تومان';
  }
  if (field === 'status') {
    return (
      ORDER_STATUS_LABELS[String(val)] ||
      CHEQUE_STATUS_LABELS[String(val)] ||
      String(val)
    );
  }
  if (typeof val === 'number') {
    return fmtNum(val);
  }
  const str = String(val);
  return str.length > 80 ? str.slice(0, 77) + '...' : str;
}

function areValuesEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if ((a === undefined || a === null || a === '') && (b === undefined || b === null || b === '')) {
    return true;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (a instanceof Date || b instanceof Date) {
    const da = a instanceof Date ? a.getTime() : new Date(a).getTime();
    const dbTime = b instanceof Date ? b.getTime() : new Date(b).getTime();
    if (!isNaN(da) && !isNaN(dbTime)) return da === dbTime;
  }
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

function getNestedValue(obj: any, path: string): any {
  if (!obj || typeof obj !== 'object') return undefined;
  if (path in obj) return obj[path];
  if (!path.includes('.')) return undefined;
  return path.split('.').reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), obj);
}

function buildFieldChanges(oldObj: any, mods: any): ActivityLogChange[] {
  if (!mods || typeof mods !== 'object') return [];
  const changes: ActivityLogChange[] = [];
  for (const key of Object.keys(mods)) {
    const baseKey = key.includes('.') ? key.split('.').pop() || key : key;
    if (IGNORED_DIFF_FIELDS.has(key) || IGNORED_DIFF_FIELDS.has(baseKey)) continue;
    const newVal = mods[key];
    const oldVal = getNestedValue(oldObj, key);
    if (areValuesEqual(oldVal, newVal)) continue;

    const label = FIELD_LABELS[key] || FIELD_LABELS[baseKey] || key;
    changes.push({
      field: key,
      label,
      oldValue: formatAuditValue(baseKey, oldVal),
      newValue: formatAuditValue(baseKey, newVal),
    });
  }
  return changes;
}

function summarizeChangesText(changes: ActivityLogChange[]): string {
  if (!changes || changes.length === 0) return '';
  return changes
    .slice(0, 4)
    .map((c) => `${c.label}: ${c.oldValue} ← ${c.newValue}`)
    .join(' | ');
}

function stockTxnTypeLabel(type?: string): string {
  switch (type) {
    case 'purchase_in':
      return 'ورود خرید به انبار';
    case 'sale_deduction':
      return 'کسر بابت فروش';
    case 'transfer_in':
      return 'ورود انتقالی';
    case 'transfer_out':
      return 'خروج انتقالی';
    case 'waste':
      return 'ضایعات / مرجوعی';
    case 'manual_adjust':
      return 'تعدیل دستی موجودی';
    case 'opening':
      return 'موجودی اول دوره';
    default:
      return 'گردش انبار';
  }
}

interface TableAuditDescriptor {
  module: ActivityModuleType;
  entityType: string;
  currencyType?: 'pos' | 'accounting';
  buildCreate?: (obj: any, actor: AuditActorSnapshot | null) => Partial<RecordActivityInput> | null;
  buildUpdate?: (oldObj: any, mods: any, changes: ActivityLogChange[], actor: AuditActorSnapshot | null) => Partial<RecordActivityInput> | null;
  buildDelete?: (oldObj: any, primKey: any, actor: AuditActorSnapshot | null) => Partial<RecordActivityInput> | null;
}

const TABLE_AUDIT_CONFIG: Record<string, TableAuditDescriptor> = {
  orders: {
    module: 'pos',
    entityType: 'order',
    currencyType: 'pos',
    buildCreate: (obj) => {
      const inv = obj.invoiceNumber ? `#${obj.invoiceNumber}` : `#${obj.id || ''}`;
      const payLabel = PAYMENT_METHOD_LABELS[obj.paymentMethod] || obj.paymentMethod || 'نامشخص';
      const itemsCount = Array.isArray(obj.items) ? obj.items.length : 0;
      const parts = [
        `${itemsCount.toLocaleString('fa-IR')} قلم`,
        `پرداخت: ${payLabel}`,
        obj.tableNumber ? `میز ${obj.tableNumber}` : obj.orderType === 'takeaway' ? 'بیرون‌بر' : 'حضوری',
      ];
      if (obj.customerName) parts.push(`مشتری: ${obj.customerName}`);
      return {
        action: 'create',
        referenceNumber: obj.invoiceNumber ? String(obj.invoiceNumber) : undefined,
        title: `ثبت فاکتور فروش ${inv}`,
        details: parts.join(' | '),
        amount: Number(obj.totalAmount) || 0,
      };
    },
    buildUpdate: (oldObj, mods, changes) => {
      const inv = oldObj?.invoiceNumber ? `#${oldObj.invoiceNumber}` : `#${oldObj?.id || ''}`;
      const isCancel = mods?.status === 'cancelled' && oldObj?.status !== 'cancelled';
      return {
        action: isCancel ? 'cancel' : 'update',
        referenceNumber: oldObj?.invoiceNumber ? String(oldObj.invoiceNumber) : undefined,
        title: isCancel ? `ابطال فاکتور فروش ${inv}` : `ویرایش فاکتور فروش ${inv}`,
        details: summarizeChangesText(changes) || 'بروزرسانی اطلاعات فاکتور',
        amount: Number(mods?.totalAmount ?? oldObj?.totalAmount) || 0,
      };
    },
    buildDelete: (oldObj, primKey) => {
      const inv = oldObj?.invoiceNumber ? `#${oldObj.invoiceNumber}` : `#${primKey}`;
      return {
        action: 'delete',
        referenceNumber: oldObj?.invoiceNumber ? String(oldObj.invoiceNumber) : undefined,
        title: `حذف فاکتور فروش ${inv}`,
        details: oldObj?.customerName ? `مشتری: ${oldObj.customerName}` : undefined,
        amount: Number(oldObj?.totalAmount) || undefined,
      };
    },
  },

  expenses: {
    module: 'accounting',
    entityType: 'expense',
    currencyType: 'accounting',
    buildCreate: (obj) => {
      const kind = obj.type === 'purchase' ? 'فاکتور خرید کالا' : 'سند هزینه';
      return {
        action: 'create',
        referenceNumber: obj.id ? `EXP-${obj.id}` : undefined,
        title: `ثبت ${kind}: ${obj.title || obj.category || 'بدون عنوان'}`,
        details: [
          obj.supplierOrPerson ? `طرف‌حساب: ${obj.supplierOrPerson}` : null,
          obj.paymentMethod ? `پرداخت: ${PAYMENT_METHOD_LABELS[obj.paymentMethod] || obj.paymentMethod}` : null,
        ].filter(Boolean).join(' | '),
        amount: Number(obj.amount) || 0,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش ${oldObj?.type === 'purchase' ? 'خرید' : 'هزینه'}: ${oldObj?.title || oldObj?.category || ''}`,
      details: summarizeChangesText(changes),
      amount: Number(oldObj?.amount) || undefined,
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف ${oldObj?.type === 'purchase' ? 'خرید' : 'هزینه'}: ${oldObj?.title || oldObj?.category || ''}`,
      details: oldObj?.supplierOrPerson ? `طرف‌حساب: ${oldObj.supplierOrPerson}` : undefined,
      amount: Number(oldObj?.amount) || undefined,
    }),
  },

  financialTransactions: {
    module: 'banking',
    entityType: 'financialTransaction',
    currencyType: 'accounting',
    buildCreate: (obj) => {
      const action: ActivityActionType = obj.type === 'transfer' ? 'transfer' : 'create';
      return {
        action,
        referenceNumber: obj.transactionNumber,
        title: `ثبت سند مالی ${obj.transactionNumber || ''}${obj.category ? ` (${obj.category})` : ''}`.trim(),
        details: obj.description || [obj.sourceName, obj.targetName].filter(Boolean).join(' ← '),
        amount: Number(obj.amount) || 0,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      referenceNumber: oldObj?.transactionNumber,
      title: `ویرایش سند مالی ${oldObj?.transactionNumber || ''}`.trim(),
      details: summarizeChangesText(changes) || oldObj?.description,
      amount: Number(oldObj?.amount) || undefined,
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.transactionNumber,
      title: `حذف / برگشت سند مالی ${oldObj?.transactionNumber || ''}`.trim(),
      details: oldObj?.description,
      amount: Number(oldObj?.amount) || undefined,
    }),
  },

  journalEntries: {
    module: 'accounting',
    entityType: 'journalEntry',
    currencyType: 'accounting',
    buildCreate: (obj) => ({
      action: 'create',
      referenceNumber: obj.entryNumber ? `#${obj.entryNumber}` : undefined,
      title: `ثبت سند حسابداری #${obj.entryNumber || ''}`,
      details: obj.description || `${Array.isArray(obj.lines) ? obj.lines.length : 0} آرتیکل`,
      amount: Number(obj.totalDebit) || 0,
    }),
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      referenceNumber: oldObj?.entryNumber ? `#${oldObj.entryNumber}` : undefined,
      title: `ویرایش سند حسابداری #${oldObj?.entryNumber || ''}`,
      details: summarizeChangesText(changes) || oldObj?.description,
      amount: Number(oldObj?.totalDebit) || undefined,
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.entryNumber ? `#${oldObj.entryNumber}` : undefined,
      title: `حذف سند حسابداری #${oldObj?.entryNumber || ''}`,
      details: oldObj?.description,
      amount: Number(oldObj?.totalDebit) || undefined,
    }),
  },

  chartOfAccounts: {
    module: 'accounting',
    entityType: 'chartOfAccount',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        referenceNumber: obj.code,
        title: `ایجاد سرفصل حسابداری ${obj.code} - ${obj.name}`,
      };
    },
    buildUpdate: (oldObj, _mods, changes, actor) => {
      if (!actor) return null;
      return {
        action: 'update',
        referenceNumber: oldObj?.code,
        title: `ویرایش سرفصل حسابداری ${oldObj?.code || ''} - ${oldObj?.name || ''}`,
        details: summarizeChangesText(changes),
      };
    },
    buildDelete: (oldObj, _pk, actor) => {
      if (!actor) return null;
      return {
        action: 'delete',
        referenceNumber: oldObj?.code,
        title: `حذف سرفصل حسابداری ${oldObj?.code || ''} - ${oldObj?.name || ''}`,
      };
    },
  },

  bankAccounts: {
    module: 'banking',
    entityType: 'bankAccount',
    currencyType: 'accounting',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        title: `تعریف حساب بانکی / کارتخوان: ${obj.bankName}`,
        details: obj.accountNumber ? `شماره حساب: ${obj.accountNumber}` : obj.accountHolder,
        amount: Number(obj.initialBalance) || 0,
      };
    },
    buildUpdate: (oldObj, mods, changes) => {
      // Skip automatic balance increments triggered by orders/transactions (those log their own documents)
      const modKeys = Object.keys(mods || {}).filter((k) => !IGNORED_DIFF_FIELDS.has(k));
      if (modKeys.length === 0 || (modKeys.length === 1 && modKeys[0] === 'balance')) {
        return null;
      }
      const meaningful = changes.filter((c) => c.field !== 'balance');
      if (meaningful.length === 0) return null;
      return {
        action: 'update',
        title: `ویرایش حساب بانکی: ${oldObj?.bankName || ''}`,
        details: summarizeChangesText(meaningful),
      };
    },
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف حساب بانکی: ${oldObj?.bankName || ''}`,
      details: oldObj?.accountNumber ? `شماره حساب: ${oldObj.accountNumber}` : undefined,
    }),
  },

  cashBoxes: {
    module: 'banking',
    entityType: 'cashBox',
    currencyType: 'accounting',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        title: `ایجاد صندوق نقدی: ${obj.name}`,
        details: obj.cashierName ? `مسئول: ${obj.cashierName}` : undefined,
        amount: Number(obj.initialBalance) || 0,
      };
    },
    buildUpdate: (oldObj, mods, changes) => {
      const modKeys = Object.keys(mods || {}).filter((k) => !IGNORED_DIFF_FIELDS.has(k));
      if (modKeys.length === 0 || (modKeys.length === 1 && modKeys[0] === 'balance')) {
        return null;
      }
      const meaningful = changes.filter((c) => c.field !== 'balance');
      if (meaningful.length === 0) return null;
      return {
        action: 'update',
        title: `ویرایش صندوق نقدی: ${oldObj?.name || ''}`,
        details: summarizeChangesText(meaningful),
      };
    },
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف صندوق نقدی: ${oldObj?.name || ''}`,
    }),
  },

  cheques: {
    module: 'cheques',
    entityType: 'cheque',
    currencyType: 'accounting',
    buildCreate: (obj) => ({
      action: 'create',
      referenceNumber: obj.chequeNumber,
      title: `ثبت چک ${obj.type === 'received' ? 'دریافتی' : 'پرداختی'} شماره ${obj.chequeNumber}`,
      details: `بانک ${obj.bankName}${obj.drawerName ? ` | صادرکننده: ${obj.drawerName}` : ''}`,
      amount: Number(obj.amount) || 0,
    }),
    buildUpdate: (oldObj, mods, changes) => {
      let titlePrefix = 'ویرایش چک';
      let action: ActivityActionType = 'update';
      if (mods?.status && mods.status !== oldObj?.status) {
        if (mods.status === 'cleared') {
          titlePrefix = 'وصول / پاس شدن چک';
          action = 'approve';
        } else if (mods.status === 'bounced') {
          titlePrefix = 'ثبت برگشت چک';
          action = 'reject';
        } else if (mods.status === 'transferred') {
          titlePrefix = 'خرج / واگذاری چک';
          action = 'transfer';
        } else if (mods.status === 'cancelled') {
          titlePrefix = 'ابطال چک';
          action = 'cancel';
        }
      }
      return {
        action,
        referenceNumber: oldObj?.chequeNumber,
        title: `${titlePrefix} شماره ${oldObj?.chequeNumber || ''}`.trim(),
        details: summarizeChangesText(changes),
        amount: Number(mods?.amount ?? oldObj?.amount) || undefined,
      };
    },
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.chequeNumber,
      title: `حذف چک شماره ${oldObj?.chequeNumber || ''}`.trim(),
      amount: Number(oldObj?.amount) || undefined,
    }),
  },

  chequeBooks: {
    module: 'cheques',
    entityType: 'chequeBook',
    buildCreate: (obj) => ({
      action: 'create',
      title: `ثبت دسته‌چک جدید: ${obj.title || obj.bankName}`,
      details: `سری ${obj.series || ''} | از ${obj.startSerial} تا ${obj.endSerial}`,
    }),
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش دسته‌چک: ${oldObj?.title || oldObj?.bankName || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف دسته‌چک: ${oldObj?.title || oldObj?.bankName || ''}`,
    }),
  },

  warehouses: {
    module: 'warehouse',
    entityType: 'warehouse',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        referenceNumber: obj.code,
        title: `تعریف انبار جدید: ${obj.name}`,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      referenceNumber: oldObj?.code,
      title: `ویرایش انبار: ${oldObj?.name || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.code,
      title: `حذف انبار: ${oldObj?.name || ''}`,
    }),
  },

  rawMaterials: {
    module: 'warehouse',
    entityType: 'rawMaterial',
    currencyType: 'accounting',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        referenceNumber: obj.code,
        title: `تعریف کالای انبار: ${obj.name}`,
        details: `واحد: ${obj.unit || '-'} | گروه: ${obj.category || '-'}`,
        amount: Number(obj.unitPrice) || undefined,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      referenceNumber: oldObj?.code,
      title: `ویرایش کالای انبار: ${oldObj?.name || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.code,
      title: `حذف کالای انبار: ${oldObj?.name || ''}`,
    }),
  },

  rawMaterialCategories: {
    module: 'warehouse',
    entityType: 'rawMaterialCategory',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        title: `ایجاد گروه مواد اولیه: ${obj.name}`,
      };
    },
    buildUpdate: (oldObj, _mods, changes, actor) => {
      if (!actor) return null;
      return {
        action: 'update',
        title: `ویرایش گروه مواد اولیه: ${oldObj?.name || ''}`,
        details: summarizeChangesText(changes),
      };
    },
    buildDelete: (oldObj, _pk, actor) => {
      if (!actor) return null;
      return {
        action: 'delete',
        title: `حذف گروه مواد اولیه: ${oldObj?.name || ''}`,
      };
    },
  },

  warehouseTransfers: {
    module: 'warehouse',
    entityType: 'warehouseTransfer',
    currencyType: 'accounting',
    buildCreate: (obj) => ({
      action: 'transfer',
      referenceNumber: obj.transferNumber,
      title: `ثبت حواله انتقال بین انبارها ${obj.transferNumber || ''}`.trim(),
      details: `از ${obj.sourceWarehouseName} به ${obj.destWarehouseName} (${Array.isArray(obj.items) ? obj.items.length : 0} قلم)`,
      amount: Number(obj.totalValue) || undefined,
    }),
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      referenceNumber: oldObj?.transferNumber,
      title: `ویرایش حواله انتقال ${oldObj?.transferNumber || ''}`.trim(),
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.transferNumber,
      title: `حذف حواله انتقال ${oldObj?.transferNumber || ''}`.trim(),
    }),
  },

  stockTransactions: {
    module: 'warehouse',
    entityType: 'stockTransaction',
    currencyType: 'accounting',
    buildCreate: (obj) => {
      // Skip automatic sale_deduction rows generated per ingredient during POS checkout (already traced via order invoice)
      if (obj.type === 'sale_deduction' || obj.referenceType === 'order') {
        return null;
      }
      return {
        action: 'create',
        title: `${stockTxnTypeLabel(obj.type)}: ${obj.materialName || ''}`,
        details: `${obj.warehouseName || ''} | مقدار: ${fmtNum(obj.quantity)} ${obj.unit || ''}${obj.description ? ` | ${obj.description}` : ''}`,
        amount: Number(obj.totalCost) || undefined,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش سند گردش انبار: ${oldObj?.materialName || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف سند گردش انبار: ${oldObj?.materialName || ''}`,
      details: oldObj?.warehouseName,
    }),
  },

  recipes: {
    module: 'menu',
    entityType: 'recipe',
    currencyType: 'accounting',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        title: `ثبت فرمول ساخت (BOM): ${obj.menuItemName}`,
        details: `${Array.isArray(obj.ingredients) ? obj.ingredients.length : 0} ماده اولیه`,
        amount: Number(obj.totalCost) || undefined,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش فرمول ساخت: ${oldObj?.menuItemName || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف فرمول ساخت: ${oldObj?.menuItemName || ''}`,
    }),
  },

  categories: {
    module: 'menu',
    entityType: 'category',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        title: `ایجاد دسته‌بندی منو: ${obj.name}`,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش دسته‌بندی منو: ${oldObj?.name || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف دسته‌بندی منو: ${oldObj?.name || ''}`,
    }),
  },

  menuItems: {
    module: 'menu',
    entityType: 'menuItem',
    currencyType: 'pos',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        title: `افزودن آیتم منو: ${obj.name}`,
        amount: Number(obj.price) || 0,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش آیتم منو: ${oldObj?.name || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف آیتم منو: ${oldObj?.name || ''}`,
    }),
  },

  customers: {
    module: 'customers',
    entityType: 'customer',
    currencyType: 'accounting',
    buildCreate: (obj) => ({
      action: 'create',
      referenceNumber: obj.subscriptionCode || obj.phone,
      title: `ثبت مشتری جدید: ${obj.name}`,
      details: `موبایل: ${obj.phone}${obj.isClubMember ? ' | عضو باشگاه' : ''}`,
    }),
    buildUpdate: (oldObj, mods, changes) => {
      // Skip automatic counter increments triggered alongside POS checkout
      const autoCounterFields = new Set(['totalOrders', 'totalSpent', 'lastOrderDate', 'loyaltyPoints', 'walletBalance', 'debtBalance']);
      const modKeys = Object.keys(mods || {}).filter((k) => !IGNORED_DIFF_FIELDS.has(k));
      const hasOrderCounterTick = modKeys.includes('totalOrders') || modKeys.includes('lastOrderDate');
      if (hasOrderCounterTick && modKeys.every((k) => autoCounterFields.has(k))) {
        return null;
      }
      return {
        action: 'update',
        referenceNumber: oldObj?.subscriptionCode || oldObj?.phone,
        title: `ویرایش پرونده مشتری: ${oldObj?.name || ''}`,
        details: summarizeChangesText(changes),
      };
    },
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.subscriptionCode || oldObj?.phone,
      title: `حذف مشتری: ${oldObj?.name || ''}`,
      details: oldObj?.phone ? `موبایل: ${oldObj.phone}` : undefined,
    }),
  },

  customerWalletTransactions: {
    module: 'customers',
    entityType: 'customerWalletTransaction',
    currencyType: 'accounting',
    buildCreate: (obj) => {
      const typeMap: Record<string, string> = {
        topup: 'شارژ کیف پول / پرداخت بدهی باشگاه',
        deduct: 'پرداخت با اعتبار باشگاه مشتریان',
        debt_charge: 'ثبت بدهی در حساب باشگاه',
        debt_payment: 'تسویه بدهی باشگاه مشتریان',
        refund: 'برگشت به کیف پول',
      };
      return {
        action: 'create',
        referenceNumber: obj.customerPhone,
        title: `${typeMap[obj.type] || 'تراکنش کیف پول'}: ${obj.customerName || obj.customerPhone || ''}`,
        details: obj.description,
        amount: Number(obj.amount) || 0,
      };
    },
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش تراکنش باشگاه: ${oldObj?.customerName || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف تراکنش باشگاه: ${oldObj?.customerName || ''}`,
      amount: Number(oldObj?.amount) || undefined,
    }),
  },

  employees: {
    module: 'payroll',
    entityType: 'employee',
    currencyType: 'accounting',
    buildCreate: (obj) => ({
      action: 'create',
      title: `ثبت پرسنل جدید: ${obj.name}`,
      details: obj.roleTitle ? `سمت: ${obj.roleTitle}` : undefined,
      amount: Number(obj.baseSalary) || undefined,
    }),
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش اطلاعات پرسنل: ${oldObj?.name || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف پرسنل: ${oldObj?.name || ''}`,
    }),
  },

  salaryPayments: {
    module: 'payroll',
    entityType: 'salaryPayment',
    currencyType: 'accounting',
    buildCreate: (obj) => ({
      action: 'create',
      title: `ثبت پرداخت حقوق / مساعده: ${obj.employeeName}`,
      details: `دوره: ${obj.periodMonth || '-'} | روش: ${PAYMENT_METHOD_LABELS[obj.paymentMethod] || obj.paymentMethod}`,
      amount: Number(obj.totalPaid) || 0,
    }),
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      title: `ویرایش فیش حقوق: ${oldObj?.employeeName || ''}`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف پرداخت حقوق: ${oldObj?.employeeName || ''}`,
      amount: Number(oldObj?.totalPaid) || undefined,
    }),
  },

  users: {
    module: 'users',
    entityType: 'user',
    buildCreate: (obj) => ({
      action: 'create',
      referenceNumber: obj.username,
      title: `تعریف کاربر جدید: ${obj.name} (@${obj.username})`,
      details: `نقش: ${ROLE_LABELS_FA[obj.role] || obj.role}`,
    }),
    buildUpdate: (oldObj, _mods, changes) => ({
      action: 'update',
      referenceNumber: oldObj?.username,
      title: `ویرایش کاربر / سطوح دسترسی: ${oldObj?.name || ''} (@${oldObj?.username || ''})`,
      details: summarizeChangesText(changes),
    }),
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.username,
      title: `حذف کاربر: ${oldObj?.name || ''} (@${oldObj?.username || ''})`,
    }),
  },

  restaurantTables: {
    module: 'tables',
    entityType: 'restaurantTable',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        title: `ایجاد میز شماره ${obj.number}${obj.name ? ` (${obj.name})` : ''}`,
        details: obj.section ? `سالن: ${obj.section}` : undefined,
      };
    },
    buildUpdate: (oldObj, mods, changes) => {
      const modKeys = Object.keys(mods || {}).filter((k) => !IGNORED_DIFF_FIELDS.has(k));
      const isOnlyAutoTableState =
        modKeys.every((k) => k === 'status' || k === 'currentOrderId') && mods?.status !== 'reserved';
      if (isOnlyAutoTableState) return null;
      return {
        action: 'update',
        title: `ویرایش میز شماره ${oldObj?.number || ''}`,
        details: summarizeChangesText(changes),
      };
    },
    buildDelete: (oldObj) => ({
      action: 'delete',
      title: `حذف میز شماره ${oldObj?.number || ''}`,
    }),
  },

  networkOrders: {
    module: 'pos',
    entityType: 'networkOrder',
    currencyType: 'pos',
    buildCreate: (obj, actor) => {
      // Only log staff-submitted waiter/tablet orders directly; public QR customer orders log when staff approves/rejects
      if (!actor) return null;
      return {
        action: 'create',
        referenceNumber: obj.tempId,
        title: `ثبت سفارش شبکه‌ای (میز ${obj.tableNumber || '-'})`,
        details: obj.waiterName ? `توسط: ${obj.waiterName}` : undefined,
        amount: Number(obj.totalAmount) || undefined,
      };
    },
    buildUpdate: (oldObj, mods, changes) => {
      if (mods?.status && mods.status !== oldObj?.status) {
        if (mods.status === 'accepted') {
          return {
            action: 'approve',
            referenceNumber: oldObj?.tempId,
            title: `تایید و ارسال سفارش به صندوق (میز ${oldObj?.tableNumber || '-'})`,
            amount: Number(oldObj?.totalAmount) || undefined,
          };
        }
        if (mods.status === 'rejected') {
          return {
            action: 'reject',
            referenceNumber: oldObj?.tempId,
            title: `رد / لغو سفارش آنلاین (میز ${oldObj?.tableNumber || '-'})`,
            amount: Number(oldObj?.totalAmount) || undefined,
          };
        }
        if (mods.status === 'completed') {
          // Order invoice creation already logs the complete POS sale
          return null;
        }
      }
      if (changes.length === 0) return null;
      return {
        action: 'update',
        referenceNumber: oldObj?.tempId,
        title: `ویرایش سفارش شبکه‌ای (میز ${oldObj?.tableNumber || '-'})`,
        details: summarizeChangesText(changes),
      };
    },
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.tempId,
      title: `حذف سفارش شبکه‌ای (میز ${oldObj?.tableNumber || '-'})`,
      amount: Number(oldObj?.totalAmount) || undefined,
    }),
  },

  settings: {
    module: 'settings',
    entityType: 'settings',
    buildCreate: (obj, actor) => {
      if (!actor) return null;
      return {
        action: 'create',
        title: 'ثبت تنظیمات اولیه سیستم',
        details: obj.restaurantName ? `مجموعه: ${obj.restaurantName}` : undefined,
      };
    },
    buildUpdate: (_oldObj, _mods, changes, actor) => {
      if (!actor || changes.length === 0) return null;
      return {
        action: 'update',
        title: 'ویرایش تنظیمات سیستم',
        details: summarizeChangesText(changes),
        changes,
      };
    },
  },

  dailyClosings: {
    module: 'pos',
    entityType: 'dailyClosing',
    currencyType: 'accounting',
    buildCreate: (obj) => ({
      action: 'approve',
      referenceNumber: obj.jalaliDate || obj.dateKey,
      title: `بستن صندوق روزانه تاریخ ${obj.jalaliDate || obj.dateKey}`,
      details: `فروش کارتخوان: ${fmtNum(obj.totalCardSales)} | نقدی: ${fmtNum(obj.totalCashSales)} | جمع با صندوق: ${fmtNum(obj.combinedCardAndCashSales)} | شمارش نقدی: ${fmtNum(obj.physicalCashCount)}`,
      amount: Number(obj.combinedCardAndCashSales) || 0,
    }),
    buildUpdate: (oldObj, mods, changes) => {
      const isReopen = mods?.status === 'reopened' && oldObj?.status === 'closed';
      const isReclose = mods?.status === 'closed';
      return {
        action: isReopen ? 'update' : 'approve',
        referenceNumber: oldObj?.jalaliDate || oldObj?.dateKey,
        title: isReopen
          ? `بازگشایی مجدد صندوق تاریخ ${oldObj?.jalaliDate || oldObj?.dateKey || ''}`
          : isReclose
            ? `بستن مجدد صندوق روزانه تاریخ ${oldObj?.jalaliDate || oldObj?.dateKey || ''}`
            : `بروزرسانی بستن صندوق تاریخ ${oldObj?.jalaliDate || oldObj?.dateKey || ''}`,
        details: summarizeChangesText(changes),
        amount: Number(mods?.combinedCardAndCashSales ?? oldObj?.combinedCardAndCashSales) || undefined,
      };
    },
    buildDelete: (oldObj) => ({
      action: 'delete',
      referenceNumber: oldObj?.jalaliDate || oldObj?.dateKey,
      title: `حذف سابقه بستن صندوق ${oldObj?.jalaliDate || oldObj?.dateKey || ''}`,
    }),
  },
};

export function attachAuditHooks(): void {
  if (auditHooksAttached) return;
  auditHooksAttached = true;

  try {
    Object.entries(TABLE_AUDIT_CONFIG).forEach(([tableName, cfg]) => {
      const table = (db as any)[tableName];
      if (!table || !table.hook) return;

      table.hook('creating', (_primKey: any, obj: any) => {
        if (isActivityLoggingSuppressed() || !obj) return;
        const actor = getActiveAuditActor();
        const partial = cfg.buildCreate?.(obj, actor);
        if (!partial || !partial.title) return;

        recordUserActivity({
          action: partial.action || 'create',
          module: partial.module || cfg.module,
          entityType: cfg.entityType,
          entityId: obj.id,
          referenceNumber: partial.referenceNumber,
          title: partial.title,
          details: partial.details,
          amount: partial.amount,
          currencyUnit:
            partial.amount !== undefined && cfg.currencyType
              ? getLocalCurrencyUnit(cfg.currencyType)
              : undefined,
          actorOverride: actor,
        });
      });

      table.hook('updating', (mods: any, primKey: any, obj: any) => {
        if (isActivityLoggingSuppressed() || !mods || typeof mods !== 'object') return;
        const actor = getActiveAuditActor();
        const changes = buildFieldChanges(obj, mods);
        if (changes.length === 0) return;

        const partial = cfg.buildUpdate?.(obj, mods, changes, actor);
        if (!partial || !partial.title) return;

        recordUserActivity({
          action: partial.action || 'update',
          module: partial.module || cfg.module,
          entityType: cfg.entityType,
          entityId: primKey ?? obj?.id,
          referenceNumber: partial.referenceNumber,
          title: partial.title,
          details: partial.details,
          amount: partial.amount,
          currencyUnit:
            partial.amount !== undefined && cfg.currencyType
              ? getLocalCurrencyUnit(cfg.currencyType)
              : undefined,
          changes: partial.changes || changes,
          actorOverride: actor,
        });
      });

      table.hook('deleting', (primKey: any, obj: any) => {
        if (isActivityLoggingSuppressed()) return;
        const actor = getActiveAuditActor();
        const partial = cfg.buildDelete?.(obj, primKey, actor);
        if (!partial || !partial.title) return;

        recordUserActivity({
          action: partial.action || 'delete',
          module: cfg.module,
          entityType: cfg.entityType,
          entityId: primKey ?? obj?.id,
          referenceNumber: partial.referenceNumber,
          title: partial.title,
          details: partial.details,
          amount: partial.amount,
          currencyUnit:
            partial.amount !== undefined && cfg.currencyType
              ? getLocalCurrencyUnit(cfg.currencyType)
              : undefined,
          actorOverride: actor,
        });
      });
    });
  } catch (err) {
    console.warn('[ActivityLogger] Failed attaching Dexie audit hooks:', err);
  }
}

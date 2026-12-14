import Dexie, { Table } from 'dexie';
import { triggerServerDbSync, pushFullRestoreToServer, hasPendingServerSync } from './serverSync';

export interface Category {
  id?: number;
  name: string;
  order?: number; // ترتیب نمایش دلخواه با درگ اند دراپ
  updatedAt?: Date | string;
}

export interface RawMaterialCategory {
  id?: number;
  name: string;
  order?: number; // ترتیب نمایش و چیدمان دلخواه
}

export interface MenuItem {
  id?: number;
  categoryId: number;
  name: string;
  price: number;
  isActive: boolean;
  image?: string;
  description?: string; // ترکیبات و مواد تشکیل‌دهنده (جهت نمایش به مشتری)
  order?: number; // ترتیب نمایش دلخواه با درگ اند دراپ
  saleMode?: 'recipe' | 'direct'; // 'recipe' = تولیدی (فرمول ساخت) | 'direct' = خرید و فروش مستقیم (کسر از انبار)
  linkedMaterialId?: number; // شناسه کالای متصل در انبار برای فروش مستقیم
  directSaleQuantity?: number; // مقدار کسر به ازای هر ۱ واحد فروش (پیش‌فرض ۱)
  directSaleUnit?: string; // واحد مصرف در فروش مستقیم (در صورت خالی بودن، واحد کالا در انبار)
  directWarehouseId?: number; // شناسه انبار اختصاصی کسر فروش مستقیم (اختیاری)
  updatedAt?: Date | string;
}

export interface OrderItem {
  menuItemId: number;
  name: string;
  price: number;
  quantity: number;
  notes?: string;
}

export interface Order {
  id?: number;
  invoiceNumber: number;
  createdAt: Date;
  customerPhone: string;
  customerName?: string;
  customerSubscriptionCode?: string;
  customerAddress?: string;
  tableNumber?: number;
  tableTitle?: string;
  orderType?: 'dine_in' | 'takeaway' | 'delivery';
  source?: 'pos' | 'waiter_tablet' | 'customer_qr' | 'snappfood';
  snappfoodOrderCode?: string; // شماره سفارش اسنپ فود (مثلا SF-48192)
  snappfoodDeliveryFee?: number; // کرایه حمل / پیک اسنپ‌فود
  snappfoodPrepTime?: number; // مدت زمان تخمینی آماده‌سازی (دقیقه)
  snappfoodCustomerNote?: string; // یادداشت مشتری در اسنپ فود
  waiterName?: string;
  items: OrderItem[];
  subtotal: number;
  discountType: 'none' | 'percent' | 'amount';
  discountValue: number;
  taxEnabled: boolean;
  taxPercentage: number;
  taxAmount: number;
  total: number;
  cogsAmount?: number; // بهای تمام شده کالای فروش رفته بر اساس فرمول تولید
  productionWarehouseId?: number; // شناسه انبار کسر مواد اولیه (مثلا آشپزخانه)
  paymentMethod?: 'card' | 'cash' | 'cheque' | 'mixed' | 'credit' | 'wallet';
  customerId?: number;
  walletAmount?: number;
  bankAccountId?: number;
  bankAccountName?: string;
  cashBoxId?: number;
  cashBoxName?: string;
  cardAmount?: number;
  cashAmount?: number;
  posTrackingCode?: string;
  chequeNumber?: string;
  chequeDueDate?: Date;
  chequeSayad?: string;
  chequeBankName?: string;
  chequeDrawer?: string;
  deliveryFee?: number; // هزینه پیک
  serviceFee?: number; // حق سرویس
  networkOrderTempId?: string; // شناسه سفارش شبکه‌ای مبدا
  currencyUnit?: 'toman' | 'rial'; // واحد پولی ثبت فاکتور در صندوق (تومان یا ریال)
  status: 'paid' | 'cancelled';
}

export interface Customer {
  id?: number;
  phone: string;
  name: string;
  subscriptionCode: string; // کد اشتراک اتوماتیک یا اختصاصی
  birthDate?: string; // تاریخ تولد شمسی (اختیاری) - مثال: 1372/04/15
  address: string; // آدرس مشتری جهت غذاهای بیرون بر
  walletBalance?: number; // موجودی کیف پول مشتری (تومان)
  creditLimit?: number; // سقف اعتبار نسیه (تومان)
  loyaltyPoints?: number; // امتیاز وفاداری باشگاه مشتریان
  cashbackPercent?: number; // درصد کش‌بک اختصاصی به کیف پول
  tier?: 'bronze' | 'silver' | 'gold' | 'vip'; // سطح عضویت باشگاه
  isClubApproved?: boolean; // عضو تایید شده باشگاه مشتریان (مجاز به پرداخت از طریق باشگاه و ثبت در لیست بدهی)
  defaultDiscountType?: 'none' | 'percent' | 'amount'; // نوع تخفیف اختصاصی پیش‌فرض مشتری
  defaultDiscountValue?: number; // مقدار تخفیف اختصاصی پیش‌فرض (درصد یا مبلغ ثابت)
  telegramChatId?: string; // چت‌آیدی تلگرام مشتری جهت اطلاع‌رسانی و بات
  baleChatId?: string; // چت‌آیدی بله مشتری جهت اطلاع‌رسانی و بات
  notes?: string;
  balance?: number;
  orderCount?: number;
  OrderCount?: number;
  createdAt: Date;
}

export interface CustomerWalletTransaction {
  id?: number;
  customerId: number;
  customerPhone: string;
  customerName?: string;
  type: 'topup' | 'purchase_deduction' | 'credit_purchase' | 'credit_settlement' | 'cashback' | 'refund';
  amount: number; // مبلغ تراکنش (تومان)
  walletBalanceAfter: number; // مانده کیف پول پس از تراکنش
  paymentMethod?: 'card' | 'cash' | 'wallet' | 'credit' | 'online_request';
  bankAccountId?: number;
  bankAccountName?: string;
  cashBoxId?: number;
  cashBoxName?: string;
  orderId?: number;
  invoiceNumber?: number;
  trackingCode?: string;
  description: string;
  date: Date;
  createdAt: Date;
}

export type UserRole = 'admin' | 'accountant' | 'cashier' | 'stock' | 'waiter';

export interface User {
  id?: number;
  name: string;
  username: string;
  password: string;
  role: UserRole;
  isActive: boolean;
  createdAt: Date;
  permissions?: string[]; // دسترسی‌های تفکیک‌شده و سفارشی کاربر
}

export interface RestaurantTable {
  id?: number;
  number: number;
  title: string;
  section: string;
  capacity: number;
  status: 'empty' | 'occupied' | 'reserved' | 'needs_waiter';
  activeInvoiceTabId?: string;
  notes?: string;
  createdAt: Date;
}

export interface NetworkOrder {
  id?: number;
  tempId: string;
  tableNumber: number;
  tableTitle: string;
  customerName?: string;
  customerPhone?: string;
  customerSubscriptionCode?: string;
  paymentMethod?: 'pay_at_pos' | 'wallet' | 'credit' | 'card_to_card' | 'pos';
  requestType?: 'order' | 'wallet_topup';
  topupAmount?: number;
  trackingCode?: string;
  waiterName?: string;
  source: 'waiter_tablet' | 'customer_qr' | 'customer_wallet';
  items: (OrderItem & { note?: string })[];
  subtotal: number;
  discountType?: 'none' | 'percent' | 'amount';
  discountValue?: number;
  discountAmount?: number;
  taxEnabled?: boolean;
  taxPercentage?: number;
  taxAmount?: number;
  total?: number;
  notes?: string;
  status: 'pending' | 'accepted' | 'rejected' | 'completed';
  completedOrderId?: number;
  completedInvoiceNumber?: number;
  acceptedAt?: Date;
  completedAt?: Date;
  createdAt: Date;
}

export type ExpenseType = 'material' | 'general_expense';

export interface Expense {
  id?: number;
  title: string; // عنوان هزینه یا کالای خریداری شده
  type: ExpenseType; // 'material' (خرید مواد اولیه) | 'general_expense' (هزینه عمومی / اداری / جاری)
  category: string; // دسته‌بندی (گوشت، سبزیجات، قبوض، اجاره، بسته بندی و ...)
  amount: number; // مبلغ کل (تومان)
  quantity?: number; // مقدار یا تعداد (مثلا ۲۰)
  unit?: string; // واحد (کیلوگرم، عدد، کارتن، لیتر، ...)
  unitPrice?: number; // قیمت هر واحد
  supplierOrPerson: string; // نام طرف حساب / فروشنده / تامین کننده
  paymentMethod: 'cash' | 'card' | 'credit' | 'cheque'; // روش پرداخت: نقدی، کارتخوان/بانک، نسیه/بدهی، چک
  status: 'paid' | 'pending'; // پرداخت شده یا نسیه/تسویه نشده
  date: Date; // تاریخ ثبت فاکتور/هزینه
  invoiceNumber?: string; // شماره فاکتور یا پیگیری خرید
  note?: string; // توضیحات
  warehouseId?: number; // شناسه انبار مقصد ورود کالا
  warehouseName?: string; // نام انبار مقصد
  materialId?: number; // شناسه کالا در جدول مواد اولیه
  bankAccountId?: number; // حساب بانکی پرداخت‌کننده
  bankAccountName?: string;
  cashBoxId?: number; // صندوق پرداخت‌کننده
  cashBoxName?: string;
  chequeNumber?: string; // شماره چک صادره
  chequeSayad?: string; // شناسه صیادی
  chequeDueDate?: Date; // تاریخ سررسید چک
  chequeBankName?: string; // نام بانک صادرکننده چک
  createdAt: Date;
}

export type WarehouseType = 
  | 'kitchen_production' // انبار خط تولید / آشپزخانه
  | 'central'            // انبار مرکزی و اصلی
  | 'cold_storage'        // سردخانه مواد پروتئینی و لبنی
  | 'dry_storage'         // انبار مواد خشک و غلات
  | 'bar'                 // انبار نوشیدنی و بار
  | 'waste'               // انبار ضایعات و افت بار
  | 'other';              // سایر انبارها

export interface Warehouse {
  id?: number;
  code: string; // کد انبار (مثلا WH-01)
  name: string; // نام انبار (مثلا انبار مرکزی، انبار آشپزخانه و خط تولید)
  type: WarehouseType;
  manager: string; // نام انباردار / مسئول
  phone?: string; // شماره تماس
  location?: string; // موقعیت فیزیکی یا آدرس
  isProductionDefault: boolean; // آیا انبار پیش‌فرض خط تولید جهت کسر خودکار هنگام فروش غذا است؟
  isPurchaseDefault: boolean;   // آیا انبار پیش‌فرض فاکتورهای خرید کالا است؟
  isActive: boolean;
  notes?: string;
  createdAt: Date;
}

export interface RawMaterial {
  id?: number;
  code: string; // کد کالا یا بارکد (مثلا RM-101)
  name: string; // نام کالا (گوشت فیله، پنیر پیتزا، روغن سرخ‌کردنی، نان برگر، نوشابه و ...)
  category: string; // دسته‌بندی
  unit: string; // واحد اصلی سنجش (کیلوگرم، گرم، لیتر، عدد، بسته و ...)
  unitPrice: number; // آخرین قیمت خرید هر واحد (تومان)
  weightedAveragePrice: number; // میانگین موزون نرخ خرید برای بهای تمام شده دقیق
  minStockAlert: number; // حداقل موجودی جهت هشدار کسر موجودی
  /**
   * لیست شناسه انبارهایی که این کالا در آن‌ها فعال و قابل نمایش است.
   * اگر undefined باشد یعنی کالا در تمام انبارها نمایش داده می‌شود (سازگار با داده‌های قبلی).
   * اگر آرایه مشخص شده باشد، کالا فقط در همان انبارها نمایش داده می‌شود.
   */
  allowedWarehouseIds?: number[];
  notes?: string;
  createdAt: Date;
}

export interface WarehouseStock {
  id?: number;
  warehouseId: number;
  materialId: number;
  quantity: number; // موجودی زنده در این انبار
  lastUpdated: Date;
}

export interface TransferItem {
  materialId: number;
  materialName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
  notes?: string;
}

export interface WarehouseTransfer {
  id?: number;
  transferNumber: string; // شماره حواله انبار (مثلا TR-1001)
  sourceWarehouseId: number;
  sourceWarehouseName: string;
  destWarehouseId: number;
  destWarehouseName: string;
  transferDate: Date;
  transferredBy?: string; // تحویل‌دهنده
  receivedBy?: string; // تحویل‌گیرنده
  items: TransferItem[];
  totalQuantity: number;
  totalValue: number;
  status: 'completed' | 'draft' | 'cancelled';
  notes?: string;
  createdAt: Date;
}

export type StockTransactionType = 
  | 'purchase_in'          // ورود از فاکتور خرید
  | 'transfer_in'          // ورود حواله انتقالی بین انبارها
  | 'transfer_out'         // خروج حواله انتقالی بین انبارها
  | 'sale_production_out'  // خروج اتوماتیک مصرف در فروش غذا
  | 'waste_out'            // خروج ضایعات و افت
  | 'manual_adjust';       // تعدیل دستی انبارگردانی

export interface StockTransaction {
  id?: number;
  warehouseId: number;
  warehouseName: string;
  materialId: number;
  materialName: string;
  unit: string;
  type: StockTransactionType;
  quantityChange: number; // مثبت برای ورود، منفی برای خروج
  quantityBefore: number;
  quantityAfter: number;
  unitCost: number; // نرخ واحد در لحظه تراکنش (تومان)
  totalCost: number; // ارزش ریالی کل تراکنش
  referenceId: string; // شماره فاکتور خرید / حواله / شماره سفارش فروش
  referenceType: 'expense_purchase' | 'transfer' | 'order_sale' | 'adjustment';
  orderId?: number; // شناسه دقیق فاکتور فروش برای بازگشت دقیق انبار بدون خطا
  description: string;
  date: Date;
  createdAt: Date;
}

export interface RecipeIngredient {
  materialId: number;
  materialName: string;
  quantity: number; // مقدار مصرف برای ۱ واحد غذا (مثلا 0.18 کیلوگرم یا 1 عدد)
  unit: string;
  unitCost: number; // نرخ خرید واحد ماده اولیه
  itemTotalCost: number; // quantity * unitCost
  notes?: string;
}

export interface Recipe {
  id?: number;
  menuItemId: number; // شناسه آیتم منو
  menuItemName: string;
  yieldQuantity: number; // تعداد پرس حاصل از فرمول (پیش‌فرض ۱)
  ingredients: RecipeIngredient[];
  overheadCost: number; // هزینه سربار متغیر پخت، بسته‌بندی، گاز، ظروف (تومان)
  totalCost: number; // بهای تمام شده دقیق فرمول = مجموع هزینه مواد + سربار
  isActive: boolean;
  updatedAt: Date;
}

/**
 * Extracts human-readable ingredients text for a menu item (from item description or recipe BOM)
 * Filters out non-edible packaging materials (boxes, cups, plastic containers, etc.)
 */
export function getMenuItemIngredients(item?: MenuItem, recipe?: Recipe): string {
  if (!item) return '';

  // 1. Explicit description given by manager
  if (item.description && item.description.trim()) {
    return item.description.trim();
  }

  // 2. Extracted from Recipe BOM (Production Formula)
  if (recipe && Array.isArray(recipe.ingredients) && recipe.ingredients.length > 0) {
    const packagingKeywords = ['جعبه', 'کارتن', 'ظرف', 'پاکت', 'کیسه', 'بسته‌بندی', 'بسته بندی', 'پلاستیک', 'سلفون', 'نایلون', 'لیوان', 'قاشق', 'چنگال', 'سفره'];
    const names = recipe.ingredients
      .filter(ing => {
        if (!ing.materialName) return false;
        const name = ing.materialName.trim();
        return !packagingKeywords.some(kw => name.includes(kw));
      })
      .map(ing => {
        let n = (ing.materialName || '').trim();
        // Remove prefixes like "مواد اولیه" if present
        return n;
      })
      .filter(Boolean);

    if (names.length > 0) {
      return names.join('، ');
    }
  }

  // 3. Fallback smart recognition for common restaurant foods if no description/recipe was explicitly configured
  const n = (item.name || '').toLowerCase();
  if (n.includes('پیتزا مخلوط')) {
    return 'پنیر موزارلا، گوشت گوساله، فیله مرغ، قارچ تازه، فلفل دلمه‌ای، سس مخصوص';
  }
  if (n.includes('پیتزا پپرونی')) {
    return 'پنیر پیتزا، پپرونی، فلفل هالوپینو، سس گوجه فرنگی تند';
  }
  if (n.includes('پیتزا رست بیف') || n.includes('پیتزا گوشت')) {
    return 'گوشت راسته گوساله ریش‌ریش، قارچ، پنیر موزارلا، فلفل دلمه‌ای، سس قارچ';
  }
  if (n.includes('پیتزا مارگاریتا')) {
    return 'پنیر موزارلا تازه، گوجه فرنگی، ریحان، روغن زیتون فرابکر، سس سیر';
  }
  if (n.includes('پیتزا مرغ') || n.includes('پیتزا چیکن')) {
    return 'فیله مرغ گریل‌شده، قارچ، زیتون سیاه، پنیر پیتزا، فلفل دلمه‌ای، سس آلفردو';
  }
  if (n.includes('برگر کلاسیک')) {
    return 'گوشت گوساله تازه، نان کنجدی، پنیر گودا، گوجه، خیارشور و سس مخصوص';
  }
  if (n.includes('دوبل برگر')) {
    return 'دو لایه گوشت گوساله، پنیر گودا دوبل، گوجه فرنگی، خیارشور و سس برگر';
  }
  if (n.includes('چیزبرگر') || n.includes('چیز برگر')) {
    return 'گوشت گوساله، پنیر چدار ذوب‌شده، نان تازه، کاهو، خیارشور و سس مخصوص';
  }
  if (n.includes('سیب‌زمینی') || n.includes('سیب زمینی')) {
    return 'سیب‌زمینی خلال تازه سرخ‌شده با ادویه مخصوص';
  }
  if (n.includes('سالاد سزار')) {
    return 'کاهو پیچ تازه، فیله مرغ گریل، پنیر پارمسان، نان تست سیردار و سس سزار';
  }

  return '';
}

export interface Employee {
  id?: number;
  name: string; // نام و نام خانوادگی پرسنل
  roleTitle: string; // سمت شغلی (سرآشپز، صندوق دار، باریستا، سالن کار، پیک و ...)
  phone: string; // شماره تماس
  nationalCode?: string; // کد ملی
  bankCard?: string; // شماره کارت یا شبا برای واریز حقوق
  baseSalary: number; // حقوق پایه (تومان)
  salaryType: 'monthly' | 'daily' | 'hourly'; // نوع حقوق
  hireDate?: Date; // تاریخ شروع به کار
  isActive: boolean; // فعال / غیرفعال
  notes?: string;
  createdAt: Date;
}

export interface SalaryPayment {
  id?: number;
  employeeId: number;
  employeeName: string; // نام کارمند
  periodMonth: string; // دوره حقوق (مثلا شهریور ۱۴۰۵)
  baseAmount: number; // مبلغ حقوق پایه
  bonusAmount: number; // اضافه کاری / پاداش
  deductionsAmount: number; // کسورات / مساعده / بیمه
  totalPaid: number; // خالص پرداختی = base + bonus - deductions
  paymentDate: Date; // تاریخ پرداخت
  paymentMethod: 'card' | 'cash' | 'cheque'; // روش پرداخت
  bankAccountId?: number; // حساب بانکی پرداخت‌کننده
  bankAccountName?: string;
  cashBoxId?: number; // صندوق پرداخت‌کننده
  cashBoxName?: string;
  trackingNumber?: string; // شماره پیگیری واریز
  notes?: string; // توضیحات
  createdAt: Date;
}

export interface AppSettings {
  id?: number;
  restaurantName: string;
  phone: string;
  address: string;
  website: string;
  instagram: string;
  telegram: string;
  logoUrl: string;
  taxEnabled: boolean;
  taxPercentage: number;
  requireCustomerPhone: boolean;
  currencyUnit?: 'toman' | 'rial'; // واحد پول سیستم و حسابداری: تومان یا ریال
  posCurrencyUnit?: 'toman' | 'rial'; // واحد پول بخش صندوق و منو (در حالت ترکیبی: تومان، حسابداری: ریال)
  wifiSsid?: string;
  wifiPassword?: string;
  localServerUrl?: string;
  localServerPort?: number; // پورت اختصاصی سرور شبکه محلی (پیش‌فرض ۳۰۰۰)
  
  // Telegram Bot Settings
  telegramBotToken?: string;
  telegramAdminChatIds?: string;
  telegramBackupEnabled?: boolean;

  // Bale Messenger Bot Settings
  baleBotToken?: string;
  baleAdminChatIds?: string;
  baleBackupEnabled?: boolean;

  // Auto Backup Schedule
  autoBackupIntervalHours?: number; // ۱ (ساعتی)، ۳، ۶، ۱۲، ۲۴ ساعت یا ۰ (غیرفعال)
  lastAutoBackupTime?: string; // تاریخ آخرین ارسال خودکار

  // SnappFood Integration Settings
  snappfoodEnabled?: boolean;
  snappfoodVendorCode?: string; // کد وندور در اسنپ‌فود
  snappfoodApiKey?: string; // کلید توکن API اسنپ‌فود
  snappfoodAutoAccept?: boolean; // تایید خودکار سفارشات ورودی
  snappfoodDefaultPrepTime?: number; // مدت زمان تخمینی آماده‌سازی (دقیقه، پیش‌فرض ۲۵)
  snappfoodAutoPrint?: boolean; // چاپ خودکار فاکتور
  snappfoodWebhookSecret?: string; // کلید اختصاصی امنیت وب‌هوک

  // Receipt Printer Design Settings
  receiptSettings?: ReceiptDesignConfig;

  // Fiscal Year Management
  activeFiscalYearId?: number;
}

export interface ReceiptDesignConfig {
  // Paper & Typography
  paperWidth: '80mm' | '58mm';
  fontSize: 'sm' | 'md' | 'lg'; // 9px, 11px, 12.5px
  fontFamily: 'sans' | 'mono';
  dividerStyle: 'dashed' | 'dotted' | 'solid' | 'double';
  compactSpacing: boolean;

  // Header & Branding
  showLogo: boolean;
  logoUrl?: string;
  logoSize: 'sm' | 'md' | 'lg'; // 36px, 48px, 64px
  logoGrayscale: boolean;
  restaurantName?: string;
  subTitle?: string; // شعار یا نوع کسب‌وکار
  branchName?: string; // نام یا کد شعبه
  showPhone: boolean;
  phone?: string;
  secondaryPhone?: string;
  showAddress: boolean;
  address?: string;
  economicCode?: string; // کد اقتصادی / شناسه ملی
  showEconomicCode: boolean;

  // Social & Online
  showWebsite: boolean;
  website?: string;
  showInstagram: boolean;
  instagram?: string;
  showTelegram: boolean;
  telegram?: string;
  showBale: boolean;
  bale?: string;
  showEitaa: boolean;
  eitaa?: string;
  showWhatsapp: boolean;
  whatsapp?: string;

  // QR Code
  showQrCode: boolean;
  qrCodeType: 'menu' | 'website' | 'instagram' | 'wifi' | 'custom';
  qrCodeCustomUrl?: string;
  qrCodeCaption?: string;

  // Invoice Meta
  receiptTitle: string; // عنوان فاکتور (صورتحساب فروش / فیش مشتری / فاکتور سفارش)
  showInvoiceNumber: boolean;
  invoicePrefix?: string; // e.g. # or فاکتور
  showDate: boolean;
  showTime: boolean;
  showTable: boolean;
  showOrderType: boolean; // سالن، بیرون‌بر، پیک
  showCashier: boolean;
  showWaiter: boolean;

  // Customer Info
  showCustomerInfo: boolean;
  showCustomerName: boolean;
  showCustomerPhone: boolean;
  showCustomerAddress: boolean;
  showCustomerCode: boolean;

  // Items Table Columns
  showItemRowNumber: boolean; // ستون ردیف
  showUnitPrice: boolean; // فی
  showQuantity: boolean; // تعداد
  showItemTotal: boolean; // مبلغ کل
  showItemNotes: boolean; // توضیحات قلم کالا

  // Totals & Financials
  showSubtotal: boolean;
  showDiscount: boolean;
  showTax: boolean;
  showServiceFee: boolean;
  showDeliveryFee: boolean;
  highlightTotal: 'box' | 'inverse' | 'bold' | 'double';
  showTotalInWords: boolean; // مبلغ به حروف
  showPaymentMethod: boolean; // نقدی، پوز و...

  // Footer & Notices
  thankYouMessage?: string; // پیام تشکر
  showWifiBox: boolean; // کادر اتصال وای‌فای
  wifiSsid?: string;
  wifiPassword?: string;
  footerNotes?: string; // قوانین یا توضیحات تکمیلی
  showCutLine: boolean; // خط راهنمای برش فیش
}

export const defaultReceiptConfig: ReceiptDesignConfig = {
  paperWidth: '80mm',
  fontSize: 'md',
  fontFamily: 'sans',
  dividerStyle: 'dashed',
  compactSpacing: false,

  showLogo: true,
  logoSize: 'md',
  logoGrayscale: true,
  restaurantName: '',
  subTitle: 'رستوران و فست‌فود',
  branchName: 'شعبه مرکزی',
  showPhone: true,
  phone: '',
  secondaryPhone: '',
  showAddress: true,
  address: '',
  economicCode: '',
  showEconomicCode: false,

  showWebsite: true,
  website: '',
  showInstagram: true,
  instagram: '',
  showTelegram: true,
  telegram: '',
  showBale: false,
  bale: '',
  showEitaa: false,
  eitaa: '',
  showWhatsapp: false,
  whatsapp: '',

  showQrCode: true,
  qrCodeType: 'menu',
  qrCodeCustomUrl: '',
  qrCodeCaption: 'اسکن جهت مشاهده منوی آنلاین',

  receiptTitle: 'صورتحساب فروش',
  showInvoiceNumber: true,
  invoicePrefix: 'فاکتور شماره',
  showDate: true,
  showTime: true,
  showTable: true,
  showOrderType: true,
  showCashier: true,
  showWaiter: true,

  showCustomerInfo: true,
  showCustomerName: true,
  showCustomerPhone: true,
  showCustomerAddress: true,
  showCustomerCode: true,

  showItemRowNumber: true,
  showUnitPrice: true,
  showQuantity: true,
  showItemTotal: true,
  showItemNotes: true,

  showSubtotal: true,
  showDiscount: true,
  showTax: true,
  showServiceFee: false,
  showDeliveryFee: true,
  highlightTotal: 'inverse',
  showTotalInWords: true,
  showPaymentMethod: true,

  thankYouMessage: 'از انتخاب و اعتماد شما صمیمانه سپاسگزاریم!',
  showWifiBox: false,
  wifiSsid: '',
  wifiPassword: '',
  footerNotes: 'لطفاً فاکتور را تا پایان دریافت سفارش نزد خود نگه دارید.',
  showCutLine: true,
};

export function getEffectiveReceiptConfig(settings?: AppSettings): ReceiptDesignConfig {
  const base = { ...defaultReceiptConfig };
  if (!settings) return base;

  const saved: Partial<ReceiptDesignConfig> = settings.receiptSettings || {};

  return {
    ...base,
    ...saved,
    // Fall back to main settings if receipt specific field is empty
    restaurantName: saved.restaurantName || settings.restaurantName || base.restaurantName,
    phone: saved.phone || settings.phone || base.phone,
    address: saved.address || settings.address || base.address,
    website: saved.website || settings.website || base.website,
    instagram: saved.instagram || settings.instagram || base.instagram,
    telegram: saved.telegram || settings.telegram || base.telegram,
    logoUrl: saved.logoUrl || settings.logoUrl || base.logoUrl,
    wifiSsid: saved.wifiSsid || settings.wifiSsid || base.wifiSsid,
    wifiPassword: saved.wifiPassword || settings.wifiPassword || base.wifiPassword,
  };
}

export interface ChatAttachment {
  id: string;
  name: string;
  type: 'image' | 'file' | 'audio' | 'report';
  mimeType?: string;
  size?: number;
  dataUrl?: string; // Base64 data url for files / images / voices
  reportData?: {
    reportType: 'sales_summary' | 'daily_z' | 'low_stock' | 'cash_drawer';
    title: string;
    periodText?: string;
    metrics: Array<{ label: string; value: string; color?: string }>;
    summaryText?: string;
  };
}

export interface ChatMessage {
  id?: number;
  channelId: string; // 'general' | 'kitchen' | 'waiters' | 'management'
  senderId?: number;
  senderName: string;
  senderRole?: UserRole;
  senderAvatar?: string;
  content: string;
  attachments?: ChatAttachment[];
  voiceNote?: {
    dataUrl: string;
    durationSeconds: number;
  };
  isSystemEvent?: boolean;
  createdAt: Date;
}

export type NotificationType = 'waiter_call' | 'new_order' | 'snappfood_order' | 'chat_message' | 'low_stock' | 'system_alert' | 'report_shared';

export interface SystemNotification {
  id?: number;
  type: NotificationType;
  title: string;
  message: string;
  category?: string;
  targetTab?: string; // 'chat' | 'tables' | 'pos' | 'accounting' | 'reports'
  metadata?: any;
  isRead: boolean;
  createdAt: Date;
}

// -------------------------------------------------------------
// BANKING, CASHBOX, CHEQUES & ACCOUNTING INTERFACES
// -------------------------------------------------------------
export interface BankAccount {
  id?: number;
  bankName: string; // نام بانک (ملت، سامان، ملی، صادرات، پاسارگاد و ...)
  accountNumber?: string; // شماره حساب
  cardNumber?: string; // شماره کارت ۱۶ رقمی
  shabaNumber?: string; // شماره شبا (IR...)
  branchName?: string; // نام یا کد شعبه
  accountHolder: string; // نام صاحب حساب
  initialBalance: number; // موجودی اول دوره / افتتاحیه
  balance: number; // موجودی زنده و لحظه‌ای
  isDefaultPos: boolean; // دستگاه پوز کارتخوان پیش‌فرض صندوق
  isActive: boolean;
  notes?: string;
  // تنظیمات اتصال خودکار به دستگاه کارتخوان روی شبکه داخلی (LAN / PC-POS)
  posEnabled?: boolean;
  posDriver?:
    | 'auto'
    | 'behpardakht'
    | 'sep_saman'
    | 'parsian_pec'
    | 'sadad_melli'
    | 'irankish'
    | 'pasargad'
    | 'fanava'
    | 'asan_pardakht'
    | 'novin'
    | 'mabna'
    | 'http_bridge';
  posConnectionMode?: 'tcp_direct' | 'http_bridge';
  posIp?: string;
  posPort?: number;
  posBridgeUrl?: string;
  posTerminalId?: string;
  posMerchantId?: string;
  posCurrencyUnit?: 'rial' | 'toman';
  posAutoSend?: boolean;
  createdAt: Date;
}

export interface CashBox {
  id?: number;
  name: string; // نام صندوق (صندوق ۱ سالن، صندوق دلیوری و پیک، ...)
  cashierName: string; // نام صندوق‌دار / مسئول
  initialBalance: number; // موجودی اول دوره نقدی
  balance: number; // موجودی زنده نقدی
  isDefault: boolean; // صندوق نقدی پیش‌فرض فروشگاه
  isActive: boolean;
  notes?: string;
  createdAt: Date;
}

export type ChequeType = 'received' | 'paid'; // دریافتی از مشتری در فروش | پرداختی به تأمین‌کننده در خرید
export type ChequeStatus = 'pending' | 'cleared' | 'bounced' | 'returned' | 'transferred' | 'cancelled';

export interface ChequeBook {
  id?: number;
  bankAccountId: number; // حساب جاری بانکی متصل
  bankName: string; // نام بانک
  accountNumber?: string; // شماره حساب جاری
  title: string; // عنوان (مثلا: دسته چک ۲۵ برگی بانک سامان شعبه ونک)
  series: string; // سری دسته چک (مثلا ص/۱۴ یا 12/الف)
  sayadPrefix?: string; // پیش‌شماره صیاد
  startSerial: number; // شماره برگ شروع (مثلا ۱۰۰۱)
  endSerial: number; // شماره برگ پایان (مثلا ۱۰۲۵)
  totalLeaves: number; // تعداد کل برگ‌ها (۲۵)
  notes?: string;
  isActive: boolean;
  createdAt: Date;
}

export interface Cheque {
  id?: number;
  type: ChequeType;
  chequeNumber: string; // شماره سریال چک
  sayadNumber?: string; // شناسه ۱۶ رقمی صیادی
  chequeBookId?: number; // شناسه دسته چک (برای چک‌های صادره)
  serialNumber?: number; // شماره برگ در دسته چک
  bankName: string; // نام بانک صادرکننده
  branch?: string; // شعبه
  amount: number; // مبلغ چک (تومان)
  issueDate: Date; // تاریخ صدور
  dueDate: Date; // تاریخ سررسید
  clearedDate?: Date; // تاریخ وصول
  drawerName: string; // صادرکننده / صاحب حساب
  recipientName?: string; // در وجه / ذینفع
  nationalCode?: string; // کدملی صادرکننده یا ذینفع
  orderId?: number; // فاکتور فروش مرتبط
  expenseId?: number; // فاکتور خرید یا هزینه مرتبط
  bankAccountId?: number; // حساب بانکی متصل (واریز چک دریافتی یا کسر چک پرداختی)
  cashBoxId?: number;
  status: ChequeStatus;
  transferredTo?: string; // شخص یا تأمین‌کننده‌ای که چک به او خرج/واگذار شده
  transferredDate?: Date; // تاریخ خرج شدن چک
  bounceReason?: string; // علت برگشت چک (کسری موجودی، عدم تطابق امضا و ...)
  bounceDate?: Date; // تاریخ برگشت چک
  certificateNumber?: string; // شماره گواهی عدم پرداخت
  notes?: string;
  fiscalYearId?: number;
  carriedFiscalYearIds?: number[];
  createdAt: Date;
}

export type FinancialTransactionType = 
  | 'income_sale'         // درآمد حاصل از فاکتور فروش
  | 'expense_purchase'    // هزینه خرید کالا یا هزینه عمومی
  | 'transfer'            // انتقال وجه بین بانک و صندوق
  | 'cheque_deposit'      // وصول چک دریافتی به بانک
  | 'cheque_payment'      // پاس شدن چک پرداختی از حساب بانک
  | 'cheque_transfer'     // خرج / واگذاری چک دریافتی به طرف‌حساب
  | 'cheque_bounce'       // برگشت چک صیادی
  | 'party_settlement'    // دریافت یا پرداخت مستقیم تسویه حساب شخص
  | 'deposit_manual'      // واریز متفرقه دستی به حساب/صندوق
  | 'withdrawal_manual'   // برداشت متفرقه دستی از حساب/صندوق
  | 'salary_payment'      // پرداخت حقوق پرسنل
  | 'wallet_topup'        // شارژ کیف پول باشگاه مشتریان
  | 'wallet_deduction';   // کسر از کیف پول باشگاه مشتریان

export interface FinancialTransaction {
  id?: number;
  transactionNumber: string; // شماره سند مالی (مثلا TX-1001)
  type: FinancialTransactionType;
  category: string;
  amount: number; // مبلغ تراکنش (تومان)
  sourceType?: 'bank' | 'cashbox' | 'customer' | 'supplier' | 'other';
  sourceId?: number;
  sourceName?: string;
  targetType?: 'bank' | 'cashbox' | 'customer' | 'supplier' | 'other';
  targetId?: number;
  targetName?: string;
  orderId?: number;
  expenseId?: number;
  chequeId?: number;
  salaryPaymentId?: number;
  customerId?: number;
  trackingCode?: string; // شماره پیگیری پوز / فیش / شماره چک
  date: Date;
  description: string;
  balanceAfter?: number; // مانده حساب مربوطه پس از تراکنش
  createdAt: Date;
}

// -------------------------------------------------------------
// Chart of Accounts (کدینگ استاندارد ۴ سطحی حسابداری)
// -------------------------------------------------------------
export type AccountLevel = 'group' | 'ledger' | 'subsidiary' | 'detail'; // گروه (۱ رقمی)، کل (۲ رقمی)، معین (۴ رقمی)، تفصیلی (۶ رقمی)
export type AccountNature = 'debtor' | 'creditor' | 'both'; // ماهیت حساب: بدهکار، بستانکار، دوگانه

export interface ChartOfAccount {
  id?: number;
  code: string; // e.g. "1", "10", "1001", "100101"
  name: string; // e.g. "دارایی‌های جاری", "موجودی نقد و بانک", "صندوق‌ها"
  level: AccountLevel;
  parentCode?: string; // کد والد
  nature: AccountNature;
  description?: string;
  isSystem: boolean; // سرفصل‌های پایه سیستم (غیرقابل حذف جهت حفظ یکپارچگی)
  isActive: boolean;
  createdAt: Date;
}

// -------------------------------------------------------------
// Journal Entries (اسناد حسابداری دوبل و دفاتر قانونی)
// -------------------------------------------------------------
export interface JournalEntryLine {
  id?: string;
  accountCode: string; // کد معین یا تفصیلی حساب
  accountName: string; // نام حساب
  debit: number; // مبلغ بدهکار (تومان)
  credit: number; // مبلغ بستانکار (تومان)
  description?: string; // شرح آرتیکل سطر
  detailId?: string | number; // شناسه تفصیلی (مشتری، تامین‌کننده، بانک، صندوق یا پرسنل)
  detailName?: string; // نام تفصیلی
}

export type JournalEntryNature = 'normal' | 'profit_closing' | 'closing' | 'opening';

export interface JournalEntry {
  id?: number;
  entryNumber: number; // شماره سند حسابداری یکتا
  date: Date; // تاریخ سند
  description: string; // شرح کلی سند حسابداری
  status: 'draft' | 'permanent'; // پیش‌نویس یا قطعی
  referenceType?: 'pos' | 'manual' | 'cheque' | 'expense' | 'payroll' | 'purchase' | 'transfer' | 'settlement' | 'closing' | 'opening';
  referenceId?: string | number;
  fiscalYearId?: number;
  entryNature?: JournalEntryNature;
  chequeEvent?: string;
  createdBy?: string;
  totalDebit: number; // جمع بدهکار سند
  totalCredit: number; // جمع بستانکار سند
  lines: JournalEntryLine[]; // آرتیکل‌های سند دوبل
  createdAt: Date;
}

// -------------------------------------------------------------
// Fiscal Years (سال‌های مالی و عملیات بستن سال)
// -------------------------------------------------------------
export type FiscalYearStatus = 'open' | 'closed';

export interface FiscalYear {
  id?: number;
  code: string; // e.g. "1404", "1405"
  title: string; // e.g. "سال مالی ۱۴۰۴"
  startDate: Date; // اول فروردین سال جاری
  endDate: Date; // ۲۹ یا ۳۰ اسفند (۲۳:۵۹:۵۹)
  status: FiscalYearStatus;
  isDefault?: boolean;
  profitClosingEntryId?: number;
  closingEntryId?: number;
  openingEntryId?: number;
  netProfitOrLoss?: number;
  chequesCarriedCount?: number;
  closedAt?: Date;
  closedBy?: string;
  closingNotes?: string;
  createdAt: Date;
}

// -------------------------------------------------------------
// User Activity / Audit Logs (گزارش عملکرد کاربران)
// -------------------------------------------------------------
export type ActivityActionType =
  | 'create'
  | 'update'
  | 'delete'
  | 'cancel'
  | 'login'
  | 'logout'
  | 'switch_user'
  | 'transfer'
  | 'approve'
  | 'reject'
  | 'export'
  | 'restore'
  | 'other';

export type ActivityModuleType =
  | 'pos'
  | 'accounting'
  | 'banking'
  | 'cheques'
  | 'warehouse'
  | 'menu'
  | 'customers'
  | 'payroll'
  | 'users'
  | 'tables'
  | 'settings'
  | 'auth'
  | 'reports';

export interface ActivityLogChange {
  field: string;
  label: string;
  oldValue?: string;
  newValue?: string;
}

export interface ActivityLog {
  id?: number;
  userId?: number;
  username: string;
  userName: string;
  userRole: UserRole | 'system';
  action: ActivityActionType;
  module: ActivityModuleType;
  entityType: string;
  entityId?: string | number;
  referenceNumber?: string;
  title: string;
  details?: string;
  amount?: number;
  currencyUnit?: 'toman' | 'rial';
  platform?: 'desktop' | 'mobile_web' | 'android' | 'tauri';
  changes?: ActivityLogChange[];
  createdAt: Date;
}

// -------------------------------------------------------------
// Daily Register Closings (بستن صندوق روزانه و تفکیک کارت/بانک و صندوق)
// -------------------------------------------------------------
export interface DailyClosingBankItem {
  bankAccountId: number;
  bankName: string;
  accountNumber?: string;
  cardNumber?: string;
  isDefaultPos?: boolean;
  isActive?: boolean;
  cardSalesAmount: number;
  cardSalesCount: number;
  otherInflows: number;
  outflows: number;
  netDayChange: number;
  endOfDayBalance: number;
  liveBalance: number;
}

export interface DailyClosingCashBoxItem {
  cashBoxId: number;
  name: string;
  cashierName?: string;
  isDefault?: boolean;
  isActive?: boolean;
  cashSalesAmount: number;
  cashSalesCount: number;
  otherInflows: number;
  cashExpenses: number;
  cashSalaries: number;
  otherOutflows: number;
  netDayChange: number;
  endOfDayBalance: number;
  liveBalance: number;
}

export interface DailyClosing {
  id?: number;
  dateKey: string; // YYYY-MM-DD (local date key)
  jalaliDate: string; // yyyy/MM/dd شمسی
  date: Date;
  fiscalYearId?: number;
  status: 'closed' | 'reopened';
  ordersCount: number;
  cancelledOrdersCount: number;
  grossSalesTotal: number;
  totalCardSales: number;
  totalCashSales: number;
  totalOtherInflowsBank: number;
  totalBankOutflows: number;
  totalCashOtherInflows: number;
  totalCashOutflows: number;
  combinedCardAndCashSales: number;
  combinedTreasuryDayNet: number;
  totalBankEndBalances: number;
  totalCashEndBalances: number;
  combinedBankAndCashBalances: number;
  walletSalesTotal: number;
  creditSalesTotal: number;
  chequeSalesTotal: number;
  snappfoodSalesTotal: number;
  openingCash: number;
  expectedBookCash: number;
  physicalCashCount: number;
  cashDiscrepancy: number;
  bankBreakdown: DailyClosingBankItem[];
  cashBoxBreakdown: DailyClosingCashBoxItem[];
  notes?: string;
  closedByName: string;
  closedByUsername: string;
  closedAt: Date;
  reopenedAt?: Date;
  reopenedBy?: string;
  updatedAt?: Date | string;
}

export class POSDatabase extends Dexie {
  categories!: Table<Category>;
  menuItems!: Table<MenuItem>;
  orders!: Table<Order>;
  settings!: Table<AppSettings>;
  customers!: Table<Customer>;
  users!: Table<User>;
  expenses!: Table<Expense>;
  employees!: Table<Employee>;
  salaryPayments!: Table<SalaryPayment>;
  restaurantTables!: Table<RestaurantTable>;
  networkOrders!: Table<NetworkOrder>;
  warehouses!: Table<Warehouse>;
  rawMaterials!: Table<RawMaterial>;
  warehouseStocks!: Table<WarehouseStock>;
  warehouseTransfers!: Table<WarehouseTransfer>;
  stockTransactions!: Table<StockTransaction>;
  recipes!: Table<Recipe>;
  chatMessages!: Table<ChatMessage>;
  systemNotifications!: Table<SystemNotification>;
  bankAccounts!: Table<BankAccount>;
  cashBoxes!: Table<CashBox>;
  chequeBooks!: Table<ChequeBook>;
  cheques!: Table<Cheque>;
  financialTransactions!: Table<FinancialTransaction>;
  chartOfAccounts!: Table<ChartOfAccount>;
  journalEntries!: Table<JournalEntry>;
  rawMaterialCategories!: Table<RawMaterialCategory>;
  customerWalletTransactions!: Table<CustomerWalletTransaction>;
  activityLogs!: Table<ActivityLog>;
  fiscalYears!: Table<FiscalYear>;
  dailyClosings!: Table<DailyClosing>;

  constructor() {
    super('RestaurantPOSDB');
    this.version(1).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id'
    });
    this.version(2).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id'
    }).upgrade(tx => {
      tx.table('settings').toCollection().modify(setting => {
        if (setting.taxEnabled === undefined) setting.taxEnabled = false;
        if (setting.taxPercentage === undefined) setting.taxPercentage = 0;
      });
      tx.table('orders').toCollection().modify(order => {
        if (order.subtotal === undefined) order.subtotal = order.total;
        if (order.discountType === undefined) order.discountType = 'none';
        if (order.discountValue === undefined) order.discountValue = 0;
        if (order.taxEnabled === undefined) order.taxEnabled = false;
        if (order.taxPercentage === undefined) order.taxPercentage = 0;
        if (order.taxAmount === undefined) order.taxAmount = 0;
      });
    });
    this.version(3).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id'
    }).upgrade(tx => {
      tx.table('settings').toCollection().modify(setting => {
        if (setting.requireCustomerPhone === undefined) setting.requireCustomerPhone = false;
      });
    });
    this.version(4).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id'
    }).upgrade(tx => {
      tx.table('menuItems').toCollection().modify(item => {
        if (item.image === undefined) item.image = '';
      });
    });
    this.version(5).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode'
    }).upgrade(tx => {
      tx.table('orders').toArray().then(ordersList => {
        const uniquePhones = new Set<string>();
        ordersList.forEach(order => {
          if (order.customerPhone && order.customerPhone.trim()) {
            uniquePhones.add(order.customerPhone.trim());
          }
        });
        uniquePhones.forEach(phone => {
          tx.table('customers').add({
            phone,
            name: '',
            subscriptionCode: '',
            address: '',
            createdAt: new Date()
          });
        });
      });
    });
    this.version(6).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod'
    });

    this.version(7).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt'
    });

    this.version(8).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive'
    });

    this.version(9).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt'
    });

    this.version(10).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status, paymentMethod, bankAccountId, cashBoxId',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId, bankAccountId, cashBoxId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod, bankAccountId, cashBoxId',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt',
      bankAccounts: '++id, bankName, accountNumber, cardNumber, isDefaultPos, isActive',
      cashBoxes: '++id, name, cashierName, isDefault, isActive',
      cheques: '++id, type, chequeNumber, bankName, dueDate, issueDate, status, orderId, expenseId, bankAccountId',
      financialTransactions: '++id, transactionNumber, type, sourceId, targetId, orderId, expenseId, chequeId, date'
    });

    this.version(11).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status, paymentMethod, bankAccountId, cashBoxId',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId, bankAccountId, cashBoxId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod, bankAccountId, cashBoxId',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt',
      bankAccounts: '++id, bankName, accountNumber, cardNumber, isDefaultPos, isActive',
      cashBoxes: '++id, name, cashierName, isDefault, isActive',
      chequeBooks: '++id, bankAccountId, bankName, series, startSerial, endSerial, isActive',
      cheques: '++id, type, chequeNumber, chequeBookId, bankName, dueDate, issueDate, status, orderId, expenseId, bankAccountId',
      financialTransactions: '++id, transactionNumber, type, sourceId, targetId, orderId, expenseId, chequeId, date'
    });

    this.version(12).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status, paymentMethod, bankAccountId, cashBoxId',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId, bankAccountId, cashBoxId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod, bankAccountId, cashBoxId',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt',
      bankAccounts: '++id, bankName, accountNumber, cardNumber, isDefaultPos, isActive',
      cashBoxes: '++id, name, cashierName, isDefault, isActive',
      chequeBooks: '++id, bankAccountId, bankName, series, startSerial, endSerial, isActive',
      cheques: '++id, type, chequeNumber, chequeBookId, bankName, dueDate, issueDate, status, orderId, expenseId, bankAccountId',
      financialTransactions: '++id, transactionNumber, type, sourceId, targetId, orderId, expenseId, chequeId, date',
      chartOfAccounts: '++id, code, name, level, parentCode, nature, isSystem, isActive',
      journalEntries: '++id, entryNumber, date, status, referenceType, referenceId, createdAt'
    });

    this.version(13).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status, paymentMethod, bankAccountId, cashBoxId',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId, bankAccountId, cashBoxId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod, bankAccountId, cashBoxId',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt',
      bankAccounts: '++id, bankName, accountNumber, cardNumber, isDefaultPos, isActive',
      cashBoxes: '++id, name, cashierName, isDefault, isActive',
      chequeBooks: '++id, bankAccountId, bankName, series, startSerial, endSerial, isActive',
      cheques: '++id, type, chequeNumber, chequeBookId, bankName, dueDate, issueDate, status, orderId, expenseId, bankAccountId',
      financialTransactions: '++id, transactionNumber, type, sourceId, targetId, orderId, expenseId, chequeId, date',
      chartOfAccounts: '++id, code, name, level, parentCode, nature, isSystem, isActive',
      journalEntries: '++id, entryNumber, date, status, referenceType, referenceId, createdAt',
      rawMaterialCategories: '++id, name, order'
    });

    this.version(14).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status, paymentMethod, bankAccountId, cashBoxId, customerPhone, customerId',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode, birthDate, tier',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId, bankAccountId, cashBoxId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod, bankAccountId, cashBoxId',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt',
      bankAccounts: '++id, bankName, accountNumber, cardNumber, isDefaultPos, isActive',
      cashBoxes: '++id, name, cashierName, isDefault, isActive',
      chequeBooks: '++id, bankAccountId, bankName, series, startSerial, endSerial, isActive',
      cheques: '++id, type, chequeNumber, chequeBookId, bankName, dueDate, issueDate, status, orderId, expenseId, bankAccountId',
      financialTransactions: '++id, transactionNumber, type, sourceId, targetId, orderId, expenseId, chequeId, customerId, date',
      chartOfAccounts: '++id, code, name, level, parentCode, nature, isSystem, isActive',
      journalEntries: '++id, entryNumber, date, status, referenceType, referenceId, createdAt',
      rawMaterialCategories: '++id, name, order',
      customerWalletTransactions: '++id, customerId, customerPhone, type, orderId, date'
    });

    this.version(15).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status, paymentMethod, bankAccountId, cashBoxId, customerPhone, customerId',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode, birthDate, tier',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId, bankAccountId, cashBoxId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod, bankAccountId, cashBoxId',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt',
      bankAccounts: '++id, bankName, accountNumber, cardNumber, isDefaultPos, isActive',
      cashBoxes: '++id, name, cashierName, isDefault, isActive',
      chequeBooks: '++id, bankAccountId, bankName, series, startSerial, endSerial, isActive',
      cheques: '++id, type, chequeNumber, chequeBookId, bankName, dueDate, issueDate, status, orderId, expenseId, bankAccountId',
      financialTransactions: '++id, transactionNumber, type, sourceId, targetId, orderId, expenseId, chequeId, customerId, date',
      chartOfAccounts: '++id, code, name, level, parentCode, nature, isSystem, isActive',
      journalEntries: '++id, entryNumber, date, status, referenceType, referenceId, createdAt',
      rawMaterialCategories: '++id, name, order',
      customerWalletTransactions: '++id, customerId, customerPhone, type, orderId, date',
      activityLogs: '++id, userId, username, action, module, entityType, entityId, createdAt'
    });

    this.version(16).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status, paymentMethod, bankAccountId, cashBoxId, customerPhone, customerId',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode, birthDate, tier',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId, bankAccountId, cashBoxId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod, bankAccountId, cashBoxId',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt',
      bankAccounts: '++id, bankName, accountNumber, cardNumber, isDefaultPos, isActive',
      cashBoxes: '++id, name, cashierName, isDefault, isActive',
      chequeBooks: '++id, bankAccountId, bankName, series, startSerial, endSerial, isActive',
      cheques: '++id, type, chequeNumber, chequeBookId, bankName, dueDate, issueDate, status, orderId, expenseId, bankAccountId, fiscalYearId',
      financialTransactions: '++id, transactionNumber, type, sourceId, targetId, orderId, expenseId, chequeId, customerId, date',
      chartOfAccounts: '++id, code, name, level, parentCode, nature, isSystem, isActive',
      journalEntries: '++id, entryNumber, date, status, referenceType, referenceId, fiscalYearId, entryNature, createdAt',
      rawMaterialCategories: '++id, name, order',
      customerWalletTransactions: '++id, customerId, customerPhone, type, orderId, date',
      activityLogs: '++id, userId, username, action, module, entityType, entityId, createdAt',
      fiscalYears: '++id, code, status, startDate, endDate, isDefault'
    });

    this.version(17).stores({
      categories: '++id, name',
      menuItems: '++id, categoryId, name',
      orders: '++id, invoiceNumber, createdAt, status, paymentMethod, bankAccountId, cashBoxId, customerPhone, customerId',
      settings: '++id',
      customers: '++id, phone, name, subscriptionCode, birthDate, tier',
      users: '++id, username, role, isActive',
      expenses: '++id, type, category, supplierOrPerson, date, paymentMethod, status, warehouseId, materialId, bankAccountId, cashBoxId',
      employees: '++id, name, phone, roleTitle, isActive',
      salaryPayments: '++id, employeeId, periodMonth, paymentDate, paymentMethod, bankAccountId, cashBoxId',
      restaurantTables: '++id, number, section, status',
      networkOrders: '++id, tempId, tableNumber, source, status, createdAt',
      warehouses: '++id, code, name, type, isProductionDefault, isPurchaseDefault, isActive',
      rawMaterials: '++id, code, name, category, unit, minStockAlert',
      warehouseStocks: '++id, warehouseId, materialId, [warehouseId+materialId]',
      warehouseTransfers: '++id, transferNumber, sourceWarehouseId, destWarehouseId, transferDate, status',
      stockTransactions: '++id, warehouseId, materialId, type, referenceType, referenceId, date',
      recipes: '++id, menuItemId, menuItemName, isActive',
      chatMessages: '++id, channelId, senderName, createdAt',
      systemNotifications: '++id, type, isRead, createdAt',
      bankAccounts: '++id, bankName, accountNumber, cardNumber, isDefaultPos, isActive',
      cashBoxes: '++id, name, cashierName, isDefault, isActive',
      chequeBooks: '++id, bankAccountId, bankName, series, startSerial, endSerial, isActive',
      cheques: '++id, type, chequeNumber, chequeBookId, bankName, dueDate, issueDate, status, orderId, expenseId, bankAccountId, fiscalYearId',
      financialTransactions: '++id, transactionNumber, type, sourceId, targetId, orderId, expenseId, chequeId, customerId, date',
      chartOfAccounts: '++id, code, name, level, parentCode, nature, isSystem, isActive',
      journalEntries: '++id, entryNumber, date, status, referenceType, referenceId, fiscalYearId, entryNature, createdAt',
      rawMaterialCategories: '++id, name, order',
      customerWalletTransactions: '++id, customerId, customerPhone, type, orderId, date',
      activityLogs: '++id, userId, username, action, module, entityType, entityId, createdAt',
      fiscalYears: '++id, code, status, startDate, endDate, isDefault',
      dailyClosings: '++id, dateKey, jalaliDate, date, fiscalYearId, status, closedAt'
    });
  }
}

export const db = new POSDatabase();

export const DEFAULT_CHART_OF_ACCOUNTS: Omit<ChartOfAccount, 'id'>[] = [
  // ----------------- ۱. دارایی‌های جاری -----------------
  { code: '1', name: 'دارایی‌های جاری', level: 'group', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '10', name: 'موجودی نقد و بانک', level: 'ledger', parentCode: '1', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1001', name: 'صندوق‌های فروشگاه و سالن', level: 'subsidiary', parentCode: '10', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1002', name: 'حساب‌های بانکی و پوز', level: 'subsidiary', parentCode: '10', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1003', name: 'تنخواه‌گردان‌ها', level: 'subsidiary', parentCode: '10', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '11', name: 'اسناد دریافتنی تجاری (چک‌ها)', level: 'ledger', parentCode: '1', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1101', name: 'چک‌های دریافتنی در جریان وصول', level: 'subsidiary', parentCode: '11', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1102', name: 'چک‌های دریافتنی واگذارشده / خرج‌شده', level: 'subsidiary', parentCode: '11', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1103', name: 'چک‌های دریافتنی واخواست‌شده / برگشتی', level: 'subsidiary', parentCode: '11', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '12', name: 'حساب‌های دریافتنی تجاری (مشتریان)', level: 'ledger', parentCode: '1', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1201', name: 'بستانکاری و مطالبات از خریداران و مشتریان', level: 'subsidiary', parentCode: '12', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '13', name: 'موجودی کالا و مواد اولیه', level: 'ledger', parentCode: '1', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1301', name: 'موجودی انبار مرکزی و تدارکات', level: 'subsidiary', parentCode: '13', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1302', name: 'موجودی پای خط تولید و آشپزخانه', level: 'subsidiary', parentCode: '13', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '14', name: 'پیش‌پرداخت‌ها', level: 'ledger', parentCode: '1', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '1401', name: 'پیش‌پرداخت خرید کالا و خدمات', level: 'subsidiary', parentCode: '14', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  // ----------------- ۲. دارایی‌های غیرجاری -----------------
  { code: '2', name: 'دارایی‌های غیرجاری', level: 'group', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '20', name: 'دارایی‌های ثابت مشهود', level: 'ledger', parentCode: '2', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '2001', name: 'ماشین‌آلات و تجهیزات آماده‌سازی و پخت', level: 'subsidiary', parentCode: '20', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '2002', name: 'اثاثه، دکوراسیون و تجهیزات سالن', level: 'subsidiary', parentCode: '20', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '2003', name: 'استهلاک انباشته دارایی‌های ثابت', level: 'subsidiary', parentCode: '20', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },

  // ----------------- ۳. بدهی‌های جاری -----------------
  { code: '3', name: 'بدهی‌های جاری', level: 'group', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '30', name: 'حساب‌های پرداختنی تجاری (تأمین‌کنندگان)', level: 'ledger', parentCode: '3', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '3001', name: 'بستانکاران تجاری و فروشندگان مواد اولیه', level: 'subsidiary', parentCode: '30', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '31', name: 'اسناد پرداختنی تجاری (چک‌های صادره)', level: 'ledger', parentCode: '3', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '3101', name: 'چک‌های صادره سررسیدنشده', level: 'subsidiary', parentCode: '31', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '3102', name: 'چک‌های صادره برگشتی و پرداخت‌نشده', level: 'subsidiary', parentCode: '31', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '32', name: 'سایر حساب‌ها و اسناد پرداختنی', level: 'ledger', parentCode: '3', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '3201', name: 'حقوق و دستمزد پرداختنی پرسنل', level: 'subsidiary', parentCode: '32', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '3202', name: 'مالیات بر ارزش افزوده پرداختنی', level: 'subsidiary', parentCode: '32', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '3203', name: 'بیمه پرداختنی تأمین اجتماعی', level: 'subsidiary', parentCode: '32', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '33', name: 'پیش‌دریافت‌ها', level: 'ledger', parentCode: '3', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '3301', name: 'پیش‌دریافت سفارشات و بیعانه', level: 'subsidiary', parentCode: '33', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },

  // ----------------- ۴. حقوق صاحبان سهام و سرمایه -----------------
  { code: '4', name: 'حقوق صاحبان سهام و سرمایه', level: 'group', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '40', name: 'سرمایه اولیه و ثبت‌شده', level: 'ledger', parentCode: '4', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '4001', name: 'سرمایه ثبت‌شده موسسین و شرکا', level: 'subsidiary', parentCode: '40', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '41', name: 'اندوخته‌ها و سود/زیان انباشته', level: 'ledger', parentCode: '4', nature: 'both', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '4101', name: 'سود (زیان) انباشته سنواتی', level: 'subsidiary', parentCode: '41', nature: 'both', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '4102', name: 'سود (زیان) جاری دوره مالی', level: 'subsidiary', parentCode: '41', nature: 'both', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '42', name: 'جاری شرکا و مالکان', level: 'ledger', parentCode: '4', nature: 'both', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '4201', name: 'برداشت‌ها و واریزهای جاری شرکا', level: 'subsidiary', parentCode: '42', nature: 'both', isSystem: true, isActive: true, createdAt: new Date() },

  // ----------------- ۵. درآمدها و فروش -----------------
  { code: '5', name: 'درآمدها و فروش', level: 'group', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '50', name: 'فروش ناخالص و درآمدهای عملیاتی', level: 'ledger', parentCode: '5', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '5001', name: 'درآمد حاصل از فروش غذا و سفارشات', level: 'subsidiary', parentCode: '50', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '5002', name: 'تخفیفات اعطایی به مشتریان (کاهنده)', level: 'subsidiary', parentCode: '50', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  // ----------------- ۶. بهای تمام‌شده کالای فروش‌رفته -----------------
  { code: '6', name: 'بهای تمام‌شده کالای فروش‌رفته (COGS)', level: 'group', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '60', name: 'بهای تمام‌شده کالای فروش‌رفته', level: 'ledger', parentCode: '6', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '6001', name: 'مصرف مستقیم مواد اولیه در تولید غذا', level: 'subsidiary', parentCode: '60', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '6002', name: 'افت، ضایعات و دورریز مواد غذایی', level: 'subsidiary', parentCode: '60', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  // ----------------- ۷. هزینه‌های عمومی و اداری -----------------
  { code: '7', name: 'هزینه‌های عمومی، اداری و تشکیلاتی', level: 'group', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '70', name: 'هزینه‌های حقوق و دستمزد', level: 'ledger', parentCode: '7', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7001', name: 'حقوق و دستمزد پایه پرسنل', level: 'subsidiary', parentCode: '70', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7002', name: 'اضافه کاری، عیدی و پاداش پرسنل', level: 'subsidiary', parentCode: '70', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7003', name: 'حق بیمه سهم کارفرما', level: 'subsidiary', parentCode: '70', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '71', name: 'هزینه‌های اجاره و نگهداری', level: 'ledger', parentCode: '7', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7101', name: 'هزینه اجاره محل کسب', level: 'subsidiary', parentCode: '71', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7102', name: 'هزینه سرویس و نگهداری تجهیزات', level: 'subsidiary', parentCode: '71', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '72', name: 'هزینه‌های انرژی و قبوض', level: 'ledger', parentCode: '7', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7201', name: 'قبوض آب، برق، گاز و اینترنت', level: 'subsidiary', parentCode: '72', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '73', name: 'هزینه‌های تبلیغات و بازاریابی', level: 'ledger', parentCode: '7', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7301', name: 'تبلیغات آنلاین و محیطی و منو', level: 'subsidiary', parentCode: '73', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '74', name: 'هزینه‌های حمل و ارسال پیک', level: 'ledger', parentCode: '7', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7401', name: 'هزینه پیک موتوری و حمل سفارشات', level: 'subsidiary', parentCode: '74', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  { code: '75', name: 'سایر هزینه‌های جاری و استهلاک', level: 'ledger', parentCode: '7', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7501', name: 'لوازم مصرفی، بهداشتی و بسته‌بندی', level: 'subsidiary', parentCode: '75', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '7502', name: 'هزینه استهلاک اموال و اثاثه', level: 'subsidiary', parentCode: '75', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() },

  // ----------------- ۸. درآمدها و هزینه‌های غیرعملیاتی -----------------
  { code: '8', name: 'درآمدها و هزینه‌های غیرعملیاتی', level: 'group', nature: 'both', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '80', name: 'درآمدها و هزینه‌های غیرعملیاتی', level: 'ledger', parentCode: '8', nature: 'both', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '8001', name: 'سود سپرده‌های بانکی و سرمایه‌گذاری (درآمد)', level: 'subsidiary', parentCode: '80', nature: 'creditor', isSystem: true, isActive: true, createdAt: new Date() },
  { code: '8002', name: 'کارمزد و هزینه‌های خدمات بانکی (هزینه)', level: 'subsidiary', parentCode: '80', nature: 'debtor', isSystem: true, isActive: true, createdAt: new Date() }
];

/**
 * Ensures standard default Chart of Accounts is ALWAYS present.
 * If database is empty or has zero accounts, it immediately populates the full standard 4-level tree.
 * If force=true, it inserts any missing standard accounts without overwriting user accounts.
 */
export async function ensureDefaultChartOfAccounts(force: boolean = false): Promise<void> {
  try {
    const existing = await db.chartOfAccounts.toArray();
    if (existing.length === 0) {
      for (const acc of DEFAULT_CHART_OF_ACCOUNTS) {
        await db.chartOfAccounts.put({ ...acc, id: Number(acc.code) });
      }
      triggerServerDbSync(100);
      return;
    }

    if (force) {
      const existingCodes = new Set(existing.map(a => a.code));
      let addedAny = false;
      for (const acc of DEFAULT_CHART_OF_ACCOUNTS) {
        if (!existingCodes.has(acc.code)) {
          await db.chartOfAccounts.put({ ...acc, id: Number(acc.code) });
          addedAny = true;
        }
      }
      if (addedAny) {
        triggerServerDbSync(100);
      }
    }
  } catch (err) {
    console.error('Failed to ensure default chart of accounts:', err);
  }
}

/**
 * Updates the display order of Menu Items (for Drag & Drop / custom sorting)
 */
export async function updateMenuItemsOrder(orderedIds: number[]): Promise<void> {
  const now = new Date();
  let index = 1;
  for (const id of orderedIds) {
    await db.menuItems.update(id, { order: index++, updatedAt: now });
  }
  triggerServerDbSync(50);
}

/**
 * Updates the display order of Categories
 */
export async function updateCategoriesOrder(orderedIds: number[]): Promise<void> {
  const now = new Date();
  let index = 1;
  for (const id of orderedIds) {
    await db.categories.update(id, { order: index++, updatedAt: now });
  }
  triggerServerDbSync(50);
}

/**
 * Checks how many non-cancelled orders contain a given menuItemId
 */
export async function getMenuItemSalesCount(menuItemId: number): Promise<number> {
  const allOrders = await db.orders.toArray();
  let count = 0;
  for (const order of allOrders) {
    if (order.status === 'cancelled') continue;
    if (Array.isArray(order.items) && order.items.some(it => Number(it.menuItemId) === Number(menuItemId))) {
      count++;
    }
  }
  return count;
}

/**
 * Safely deletes or deactivates a menu item:
 * - If the item has historical sales/production in non-cancelled orders, it CANNOT be physically deleted;
 *   instead it is deactivated (isActive = false) so it does not appear in the main POS menu while preserving
 *   historical sales & production records.
 * - If the item has NO historical sales, it is completely deleted from db.menuItems AND its recipe is deleted
 *   from db.recipes so it never remains in Production Recipes (فرمول تولید).
 */
export async function deleteMenuItemSafely(
  menuItemId: number
): Promise<{ action: 'deleted' | 'deactivated'; salesCount: number }> {
  const salesCount = await getMenuItemSalesCount(menuItemId);

  if (salesCount > 0) {
    await db.menuItems.update(menuItemId, { isActive: false, updatedAt: new Date() });
    triggerServerDbSync(50);
    return { action: 'deactivated', salesCount };
  }

  // No sales history -> delete both menuItem and any recipe tied to it
  const itemRecipes = await db.recipes.where('menuItemId').equals(menuItemId).toArray();
  const recipeIds = itemRecipes.map(r => r.id!).filter(Boolean);
  if (recipeIds.length > 0) {
    await db.recipes.bulkDelete(recipeIds);
  }
  await db.menuItems.delete(menuItemId);
  triggerServerDbSync(50);
  return { action: 'deleted', salesCount: 0 };
}

/**
 * Safely deletes a category:
 * If deleteContainedItems is true:
 *   - Items with no sales history are deleted along with their recipes in db.recipes.
 *   - Items WITH sales history are deactivated (isActive: false) and moved to fallback category.
 * If deleteContainedItems is false:
 *   - Reassigns items to fallbackCategoryId (or creates 'سایر اقلام و متفرقه') so no items become orphaned.
 */
export async function deleteCategorySafely(
  categoryId: number, 
  deleteContainedItems: boolean = false, 
  fallbackCategoryId?: number
): Promise<{ deletedItemsCount: number; movedItemsCount: number; deactivatedItemsCount: number }> {
  const items = await db.menuItems.where('categoryId').equals(categoryId).toArray();
  let deletedItemsCount = 0;
  let movedItemsCount = 0;
  let deactivatedItemsCount = 0;

  const getOrCreateFallbackCatId = async (): Promise<number> => {
    if (fallbackCategoryId && fallbackCategoryId !== categoryId) return fallbackCategoryId;
    const allCats = await db.categories.toArray();
    const existingOther = allCats.find(c => c.id !== categoryId && c.name === 'سایر اقلام و متفرقه');
    if (existingOther?.id) return existingOther.id;
    return await db.categories.add({ name: 'سایر اقلام و متفرقه', order: allCats.length + 1 });
  };

  if (deleteContainedItems && items.length > 0) {
    const allOrders = await db.orders.toArray();
    const soldItemIds = new Set<number>();
    for (const order of allOrders) {
      if (order.status === 'cancelled') continue;
      if (Array.isArray(order.items)) {
        for (const it of order.items) {
          if (it.menuItemId) soldItemIds.add(Number(it.menuItemId));
        }
      }
    }

    const idsToDelete: number[] = [];
    const itemsToDeactivate: MenuItem[] = [];

    for (const item of items) {
      if (!item.id) continue;
      if (soldItemIds.has(Number(item.id))) {
        itemsToDeactivate.push(item);
      } else {
        idsToDelete.push(item.id);
      }
    }

    if (idsToDelete.length > 0) {
      await db.menuItems.bulkDelete(idsToDelete);
      const allRecipes = await db.recipes.toArray();
      const recipeIdsToDelete = allRecipes
        .filter(r => idsToDelete.includes(Number(r.menuItemId)) && r.id)
        .map(r => r.id!);
      if (recipeIdsToDelete.length > 0) {
        await db.recipes.bulkDelete(recipeIdsToDelete);
      }
      deletedItemsCount = idsToDelete.length;
    }

    if (itemsToDeactivate.length > 0) {
      const targetCatId = await getOrCreateFallbackCatId();
      const now = new Date();
      for (const item of itemsToDeactivate) {
        if (item.id) {
          await db.menuItems.update(item.id, { categoryId: targetCatId, isActive: false, updatedAt: now });
          deactivatedItemsCount++;
          movedItemsCount++;
        }
      }
    }
  } else if (items.length > 0) {
    const targetCatId = await getOrCreateFallbackCatId();
    const now = new Date();
    for (const item of items) {
      if (item.id) {
        await db.menuItems.update(item.id, { categoryId: targetCatId, updatedAt: now });
        movedItemsCount++;
      }
    }
  }

  await db.categories.delete(categoryId);
  triggerServerDbSync(50);
  return { deletedItemsCount, movedItemsCount, deactivatedItemsCount };
}

/**
 * Self-healing cleanup for genuinely orphaned recipes whose parent menuItem was permanently deleted.
 * IMPORTANT: Never auto-deletes menuItems during background sync events (out-of-order category sync or
 * transient partial sync must never silently wipe newly added items; orphaned items are surfaced in MenuManager UI).
 */
export async function cleanupOrphanedMenuItemsAndRecipes(): Promise<{ removedItems: number; removedRecipes: number }> {
  try {
    if (isImportingServerData || hasPendingServerSync()) {
      return { removedItems: 0, removedRecipes: 0 };
    }

    const [categories, menuItems, recipes] = await Promise.all([
      db.categories.toArray(),
      db.menuItems.toArray(),
      db.recipes.toArray()
    ]);

    if (categories.length === 0 || menuItems.length === 0) {
      return { removedItems: 0, removedRecipes: 0 };
    }

    const remainingMenuItemIds = new Set<number>(
      menuItems
        .filter(m => m.id !== undefined && m.id !== null)
        .map(m => Number(m.id))
    );

    const recipeIdsToDelete = recipes
      .filter(r => r.id && !remainingMenuItemIds.has(Number(r.menuItemId)))
      .map(r => r.id!);

    if (recipeIdsToDelete.length > 0) {
      await db.recipes.bulkDelete(recipeIdsToDelete);
      triggerServerDbSync(100);
    }

    return { removedItems: 0, removedRecipes: recipeIdsToDelete.length };
  } catch (err) {
    console.warn('Failed to cleanup orphaned recipes:', err);
    return { removedItems: 0, removedRecipes: 0 };
  }
}

export const DEFAULT_RAW_MATERIAL_CATEGORIES: { name: string; order: number }[] = [
  { name: 'پروتئینی (گوشت، مرغ، ماهی)', order: 1 },
  { name: 'لبنیات و پنیر', order: 2 },
  { name: 'برنج، حبوبات و غلات', order: 3 },
  { name: 'نان و خمیر پیتزا', order: 4 },
  { name: 'روغن، سس و چاشنی‌ها', order: 5 },
  { name: 'سبزیجات، صیفی‌جات و ترشی', order: 6 },
  { name: 'نوشیدنی‌ها و شربت‌ها', order: 7 },
  { name: 'ملزومات بسته‌بندی و ظروف', order: 8 },
  { name: 'ادویه‌جات و طعم‌دهنده‌ها', order: 9 },
  { name: 'سایر اقلام مصرفی', order: 10 },
];

export async function ensureDefaultRawMaterialCategories(force: boolean = false): Promise<void> {
  try {
    const count = await db.rawMaterialCategories.count();
    if (count > 0 && !force) return;

    if (force) {
      await db.rawMaterialCategories.clear();
    }

    for (const cat of DEFAULT_RAW_MATERIAL_CATEGORIES) {
      const existing = await db.rawMaterialCategories.where('name').equals(cat.name).first();
      if (!existing) {
        await db.rawMaterialCategories.add(cat);
      }
    }
  } catch (err) {
    console.error('Error ensuring default raw material categories:', err);
  }
}

export async function addRawMaterialCategory(name: string): Promise<number> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('نام دسته‌بندی نمی‌تواند خالی باشد.');
  
  const existing = await db.rawMaterialCategories.where('name').equals(trimmed).first();
  if (existing) throw new Error('دسته‌بندی با این نام از قبل وجود دارد.');

  const all = await db.rawMaterialCategories.toArray();
  const maxOrder = all.reduce((max, c) => Math.max(max, c.order || 0), 0);
  
  const id = await db.rawMaterialCategories.add({
    name: trimmed,
    order: maxOrder + 1
  });
  
  triggerServerDbSync(50);
  return id;
}

export async function updateRawMaterialCategory(id: number, newName: string): Promise<void> {
  const trimmed = newName.trim();
  if (!trimmed) throw new Error('نام دسته‌بندی نمی‌تواند خالی باشد.');

  const current = await db.rawMaterialCategories.get(id);
  if (!current) throw new Error('دسته‌بندی مورد نظر یافت نشد.');

  const existingWithSameName = await db.rawMaterialCategories.where('name').equals(trimmed).first();
  if (existingWithSameName && existingWithSameName.id !== id) {
    throw new Error('دسته‌بندی دیگری با این نام وجود دارد.');
  }

  const oldName = current.name;
  await db.rawMaterialCategories.update(id, { name: trimmed });

  // Cascade rename to all existing raw materials with this category
  if (oldName !== trimmed) {
    const materialsToUpdate = await db.rawMaterials.where('category').equals(oldName).toArray();
    for (const mat of materialsToUpdate) {
      if (mat.id) {
        await db.rawMaterials.update(mat.id, { category: trimmed });
      }
    }
  }

  triggerServerDbSync(50);
}

export async function deleteRawMaterialCategory(id: number, fallbackCategoryName: string = 'سایر اقلام مصرفی'): Promise<void> {
  const current = await db.rawMaterialCategories.get(id);
  if (!current) return;

  const categoryName = current.name;

  // Move existing raw materials with this category to fallback category
  const materialsToReassign = await db.rawMaterials.where('category').equals(categoryName).toArray();
  if (materialsToReassign.length > 0) {
    let fallbackCat = await db.rawMaterialCategories.where('name').equals(fallbackCategoryName).first();
    if (!fallbackCat && fallbackCategoryName !== categoryName) {
      const all = await db.rawMaterialCategories.toArray();
      const maxOrder = all.reduce((max, c) => Math.max(max, c.order || 0), 0);
      await db.rawMaterialCategories.add({ name: fallbackCategoryName, order: maxOrder + 1 });
    }

    for (const mat of materialsToReassign) {
      if (mat.id) {
        await db.rawMaterials.update(mat.id, { category: fallbackCategoryName });
      }
    }
  }

  await db.rawMaterialCategories.delete(id);
  triggerServerDbSync(50);
}

export async function reorderRawMaterialCategories(orderedCategories: RawMaterialCategory[]): Promise<void> {
  for (let i = 0; i < orderedCategories.length; i++) {
    const cat = orderedCategories[i];
    if (cat.id) {
      await db.rawMaterialCategories.update(cat.id, { order: i + 1 });
    }
  }
  triggerServerDbSync(50);
}

export async function ensureDefaultTables(): Promise<RestaurantTable[]> {
  return await db.restaurantTables.toArray();
}

export async function ensureDefaultBankingData(force: boolean = false): Promise<void> {
  if (!force) return;
  try {
    const bankCount = await db.bankAccounts.count();
    if (bankCount === 0) {
      const b1 = await db.bankAccounts.add({
        bankName: 'بانک ملت',
        accountNumber: '4892110023',
        cardNumber: '6104-3378-9012-3456',
        shabaNumber: 'IR820120000000004892110023',
        branchName: 'شعبه مرکزی',
        accountHolder: 'فروشگاه من',
        initialBalance: 50000000,
        balance: 50000000,
        isDefaultPos: true,
        isActive: true,
        notes: 'حساب اصلی متصل به دستگاه پوز کارتخوان فروشگاه',
        createdAt: new Date()
      });
      const b2 = await db.bankAccounts.add({
        bankName: 'بانک سامان',
        accountNumber: '8201948211',
        cardNumber: '6219-8610-1122-3344',
        shabaNumber: 'IR560560000000008201948211',
        branchName: 'شعبه ونک',
        accountHolder: 'فروشگاه من',
        initialBalance: 25000000,
        balance: 25000000,
        isDefaultPos: false,
        isActive: true,
        notes: 'حساب جاری شرکتی و دسته‌چک صیادی',
        createdAt: new Date()
      });

      // Add initial opening transactions
      await db.financialTransactions.add({
        transactionNumber: 'TX-1001',
        type: 'deposit_manual',
        category: 'موجودی افتتاحیه',
        amount: 50000000,
        targetType: 'bank',
        targetId: b1 as number,
        targetName: 'بانک ملت',
        date: new Date(),
        description: 'ثبت موجودی اولیه افتتاح حساب بانک ملت',
        balanceAfter: 50000000,
        createdAt: new Date()
      });
      await db.financialTransactions.add({
        transactionNumber: 'TX-1002',
        type: 'deposit_manual',
        category: 'موجودی افتتاحیه',
        amount: 25000000,
        targetType: 'bank',
        targetId: b2 as number,
        targetName: 'بانک سامان',
        date: new Date(),
        description: 'ثبت موجودی اولیه افتتاح حساب بانک سامان',
        balanceAfter: 25000000,
        createdAt: new Date()
      });
    }

    const cashCount = await db.cashBoxes.count();
    if (cashCount === 0) {
      const c1 = await db.cashBoxes.add({
        name: 'صندوق اصلی سالن و پیشخوان',
        cashierName: 'صندوق‌دار شیفت',
        initialBalance: 5000000,
        balance: 5000000,
        isDefault: true,
        isActive: true,
        notes: 'صندوق نقدی پیش‌فرض دریافت وجه فروشگاه',
        createdAt: new Date()
      });
      const c2 = await db.cashBoxes.add({
        name: 'صندوق دلیوری و پیک',
        cashierName: 'مسئول ارسال',
        initialBalance: 2000000,
        balance: 2000000,
        isDefault: false,
        isActive: true,
        notes: 'صندوق نقدی سفارشات ارسالی پیک',
        createdAt: new Date()
      });

      await db.financialTransactions.add({
        transactionNumber: 'TX-1003',
        type: 'deposit_manual',
        category: 'موجودی افتتاحیه',
        amount: 5000000,
        targetType: 'cashbox',
        targetId: c1 as number,
        targetName: 'صندوق اصلی سالن و پیشخوان',
        date: new Date(),
        description: 'ثبت موجودی اولیه صندوق اصلی سالن',
        balanceAfter: 5000000,
        createdAt: new Date()
      });
      await db.financialTransactions.add({
        transactionNumber: 'TX-1004',
        type: 'deposit_manual',
        category: 'موجودی افتتاحیه',
        amount: 2000000,
        targetType: 'cashbox',
        targetId: c2 as number,
        targetName: 'صندوق دلیوری و پیک',
        date: new Date(),
        description: 'ثبت موجودی اولیه صندوق دلیوری و پیک',
        balanceAfter: 2000000,
        createdAt: new Date()
      });
    }

    // Ensure sample chequebook
    const cbCount = await db.chequeBooks.count();
    let sampleChequeBookId: number | undefined;
    if (cbCount === 0) {
      const samanBank = await db.bankAccounts.filter(b => b.bankName.includes('سامان')).first();
      if (samanBank?.id) {
        sampleChequeBookId = await db.chequeBooks.add({
          bankAccountId: samanBank.id,
          bankName: samanBank.bankName,
          accountNumber: samanBank.accountNumber,
          title: 'دسته چک ۲۵ برگی صیادی بنفش بانک سامان',
          series: 'ص/۱۴',
          sayadPrefix: '2847',
          startSerial: 1001,
          endSerial: 1025,
          totalLeaves: 25,
          notes: 'دسته چک فعال صیادی جهت پرداخت فاکتورهای عمده تأمین‌کنندگان',
          isActive: true,
          createdAt: new Date()
        }) as number;
      }
    }

    // Ensure sample cheque records if cheques count is 0
    const chequeCount = await db.cheques.count();
    if (chequeCount === 0) {
      const now = new Date();
      const inFiveDays = new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000);
      const inTwelveDays = new Date(now.getTime() + 12 * 24 * 60 * 60 * 1000);

      await db.cheques.add({
        type: 'received',
        chequeNumber: '741290',
        sayadNumber: '1920394817263541',
        bankName: 'بانک صادرات ایران',
        branch: 'شعبه جمهوری',
        amount: 4500000,
        issueDate: now,
        dueDate: inFiveDays,
        drawerName: 'آقای کمالی (مشتری شرکتی)',
        recipientName: 'فروشگاه من',
        status: 'pending',
        notes: 'بابت تسویه فاکتور مهمانی و رزرو سالن',
        createdAt: now
      });

      const samanBank = await db.bankAccounts.filter(b => b.bankName.includes('سامان')).first();

      await db.cheques.add({
        type: 'paid',
        chequeNumber: '1001',
        sayadNumber: '2847591039481726',
        chequeBookId: sampleChequeBookId,
        serialNumber: 1001,
        bankAccountId: samanBank?.id,
        bankName: 'بانک سامان',
        branch: 'شعبه ونک',
        amount: 18500000,
        issueDate: now,
        dueDate: inTwelveDays,
        drawerName: 'فروشگاه من',
        recipientName: 'شرکت گوشت و پروتئین پایتخت',
        status: 'pending',
        notes: 'بابت فاکتور خرید فیله گوساله و گوشت چرخ‌کرده',
        createdAt: now
      });
    }
  } catch (err) {
    console.error('Failed to ensure default banking data', err);
  }
}

/**
 * Calculates current real-time cost of goods sold (COGS) for a recipe based on live material prices
 */
export function calculateRecipeCost(recipe: Recipe, materialsMap: Map<number, RawMaterial>): {
  totalCost: number;
  ingredientsCost: number;
  overheadCost: number;
  breakdown: Array<{ materialName: string; quantity: number; unit: string; unitCost: number; total: number }>;
} {
  let ingredientsCost = 0;
  const breakdown: Array<{ materialName: string; quantity: number; unit: string; unitCost: number; total: number }> = [];

  recipe.ingredients.forEach(ing => {
    const liveMat = materialsMap.get(ing.materialId);
    const unitPrice = liveMat ? (liveMat.weightedAveragePrice || liveMat.unitPrice || ing.unitCost) : ing.unitCost;
    const { totalCost: itemTotal } = computeIngredientCostAndQty(
      ing.quantity,
      ing.unit,
      unitPrice,
      liveMat?.unit || 'کیلوگرم'
    );
    ingredientsCost += itemTotal;
    breakdown.push({
      materialName: liveMat?.name || ing.materialName,
      quantity: ing.quantity,
      unit: ing.unit || liveMat?.unit || 'واحد',
      unitCost: unitPrice,
      total: Math.round(itemTotal)
    });
  });

  const overhead = recipe.overheadCost || 0;
  const totalCost = Math.round(ingredientsCost + overhead);

  return {
    totalCost,
    ingredientsCost: Math.round(ingredientsCost),
    overheadCost: overhead,
    breakdown
  };
}

/**
 * Normalizes Persian/Arabic text for exact string comparison.
 */
export function normalizePersianText(str: string): string {
  if (!str) return '';
  return str
    .replace(/[\u064A\u0649]/g, '\u06CC') // Arabic Yeh (ي, ى) -> Persian Ye (ی)
    .replace(/\u0643/g, '\u06A9')         // Arabic Kaf (ك) -> Persian Keh (ک)
    .replace(/[\u064B\u064C\u064D\u064E\u064F\u0650\u0651\u0652]/g, '') // Remove diacritics
    .trim()
    .toLowerCase();
}

/**
 * Smart ingredient cost calculation that handles Grams -> Kg, ML -> Liters conversion,
 * and auto-converts raw quantities if specified in grams for Kg materials.
 */
export function computeIngredientCostAndQty(
  qty: number,
  ingUnit: string = '',
  matUnitPrice: number = 0,
  matUnit: string = ''
): { normalizedQty: number; totalCost: number; isUnitConverted: boolean } {
  const normIngUnit = normalizePersianText(ingUnit);
  const normMatUnit = normalizePersianText(matUnit);
  
  const rawQty = Number(qty) || 0;
  let normalizedQty = rawQty;
  let isUnitConverted = false;

  const cleanUnitPrice = Number(matUnitPrice) || 0;

  const isIngKg = normIngUnit.includes('کیلو') || normIngUnit === 'kg';
  const isIngGram = (normIngUnit === 'گرم' || normIngUnit === 'g' || normIngUnit === 'gm' || normIngUnit === 'grm' || (normIngUnit.includes('گرم') && !normIngUnit.includes('کیلو')));
  
  const isIngLiter = (normIngUnit.includes('لیتر') && !normIngUnit.includes('میلی'));
  const isIngMl = (normIngUnit.includes('میلی') || normIngUnit.includes('سی‌سی') || normIngUnit === 'ml' || normIngUnit === 'cc');

  const isMatKg = normMatUnit.includes('کیلو') || normMatUnit === 'kg' || normMatUnit === '';
  const isMatLiter = normMatUnit.includes('لیتر') || normMatUnit === 'l';

  // 1. Explicit Grams -> Kilograms conversion
  if (isIngGram && isMatKg) {
    normalizedQty = rawQty / 1000;
    isUnitConverted = true;
  }
  // 2. Explicit Milliliters / CC -> Liters conversion
  else if (isIngMl && isMatLiter) {
    normalizedQty = rawQty / 1000;
    isUnitConverted = true;
  }
  // 3. Explicit Kilograms -> Kilograms (keep exact raw decimal quantity like 0.150 kg)
  else if (isIngKg && isMatKg) {
    normalizedQty = rawQty;
    isUnitConverted = false;
  }
  // 4. Explicit Liters -> Liters (keep exact raw decimal quantity like 0.250 L)
  else if (isIngLiter && isMatLiter) {
    normalizedQty = rawQty;
    isUnitConverted = false;
  }
  // 5. Smart Fallback: If material is in Kg, unit is NOT explicitly Kg, and raw qty >= 10 (e.g. 150)
  else if (isMatKg && !isIngKg && rawQty >= 10) {
    normalizedQty = rawQty / 1000;
    isUnitConverted = true;
  }
  // 6. Smart Fallback for Liters
  else if (isMatLiter && !isIngLiter && rawQty >= 10) {
    normalizedQty = rawQty / 1000;
    isUnitConverted = true;
  }

  normalizedQty = Math.round((normalizedQty + Number.EPSILON) * 10000) / 10000;
  const totalCost = Math.round(normalizedQty * cleanUnitPrice);
  return { normalizedQty, totalCost, isUnitConverted };
}

export let isImportingServerData = false;
let importServerDataDepth = 0;

export function setImportingServerData(val: boolean) {
  if (val) {
    importServerDataDepth++;
    isImportingServerData = true;
  } else {
    importServerDataDepth = Math.max(0, importServerDataDepth - 1);
    if (importServerDataDepth === 0) {
      isImportingServerData = false;
    }
  }
}

/**
 * Resets database to 100% raw clean state (wipes all menus, orders, inventory, accounting, expenses, customers, tables, and everything to zero)
 */
export async function resetDatabaseToRawCleanStateLocally(): Promise<void> {
  setImportingServerData(true);
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem('arka_pos_current_user_id');
      localStorage.removeItem('arka_pos_current_user_snapshot');
      localStorage.removeItem('arka_user');
      localStorage.removeItem('arka_lan_ip');
      localStorage.removeItem('arka_last_read_chat_time');
      localStorage.removeItem('arka_sync_outbox_v1');
      localStorage.setItem('user_wants_raw_clean', 'true');
    } catch (e) {}

    try {
      sessionStorage.clear();
    } catch (e) {}

    if ('caches' in window) {
      try {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      } catch (e) {}
    }

    if ('serviceWorker' in navigator) {
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const reg of regs) {
          try { await reg.unregister(); } catch (e) {}
        }
      } catch (e) {}
    }
  }

  try {
    // Clear operational/transactional tables to guarantee clean state
    // BUT preserve standard Chart of Accounts & Raw Material Categories as required
    const allTables = db.tables;
    for (const table of allTables) {
      if (table.name === 'chartOfAccounts' || table.name === 'rawMaterialCategories') {
        continue;
      }
      try {
        await table.clear();
      } catch (tableErr) {
        console.warn(`[Reset] Warning clearing table ${table.name}:`, tableErr);
      }
    }
    // Always guarantee complete standard chart of accounts is present
    await ensureDefaultChartOfAccounts(true);
    await ensureDefaultRawMaterialCategories(false);
  } finally {
    setImportingServerData(false);
  }
}

export async function resetDatabaseToRawCleanState(): Promise<void> {
  // 1. Reset central server DB file & state first with strict timeout
  try {
    await fetch('/api/db/reset', { 
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: typeof (AbortSignal as any)?.timeout === 'function' ? (AbortSignal as any).timeout(4000) : undefined
    });
  } catch (e) {
    console.warn('[Reset] Central server reset call warning:', e);
  }

  // 2. Clear local Dexie database tables completely
  try {
    await resetDatabaseToRawCleanStateLocally();
  } catch (e) {
    console.warn('[Reset] Local Dexie wipe warning:', e);
  }

  // 3. Notify same-browser tabs via BroadcastChannel if present
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    try {
      const bc = new BroadcastChannel('arka_db_sync_bus');
      bc.postMessage({ type: 'db_reset', timestamp: Date.now() });
      bc.close();
    } catch (e) {}
  }

  // 4. Clear auth state and hard reload without serving stale cache
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem('arka_pos_current_user_id');
      localStorage.removeItem('arka_pos_current_user_id');
      localStorage.removeItem('arka_user');
      localStorage.setItem('user_wants_raw_clean', 'true');
      window.dispatchEvent(new CustomEvent('arka_db_synced', { detail: { timestamp: Date.now() } }));
    } catch (e) {}

    // Force hard navigate with clean timestamp
    window.location.href = window.location.pathname + '?raw_clean=1&t=' + Date.now();
  }
}

const safeRoundStockQty = (val: unknown): number => {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round((num + Number.EPSILON) * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
};

/**
 * Reads all local warehouseStocks records for (warehouseId, materialId), merges any duplicate rows
 * into one canonical record without losing any displayed balance, and returns the exact consolidated state.
 */
async function getAndConsolidateWarehouseStockRow(
  warehouseId: number,
  materialId: number
): Promise<{ row: WarehouseStock | undefined; totalQuantity: number }> {
  const whId = Number(warehouseId);
  const matId = Number(materialId);
  const rows = await db.warehouseStocks
    .where('[warehouseId+materialId]')
    .equals([whId, matId])
    .toArray();

  if (rows.length === 0) {
    return { row: undefined, totalQuantity: 0 };
  }

  if (rows.length === 1) {
    return {
      row: rows[0],
      totalQuantity: safeRoundStockQty(rows[0].quantity),
    };
  }

  const sorted = [...rows].sort((a, b) => {
    const ta = a.lastUpdated ? new Date(a.lastUpdated).getTime() : 0;
    const tb = b.lastUpdated ? new Date(b.lastUpdated).getTime() : 0;
    if (tb !== ta) return tb - ta;
    return (Number(a.id) || 0) - (Number(b.id) || 0);
  });

  const canonical = sorted[0];
  const duplicateIds = sorted.slice(1).map(r => r.id).filter((id): id is number => id !== undefined);
  const combinedQty = safeRoundStockQty(rows.reduce((sum, r) => sum + (Number(r.quantity) || 0), 0));

  if (canonical.id !== undefined) {
    await db.warehouseStocks.update(canonical.id, {
      quantity: combinedQty,
      lastUpdated: new Date(),
    });
  }
  if (duplicateIds.length > 0) {
    await db.warehouseStocks.bulkDelete(duplicateIds);
  }

  return {
    row: { ...canonical, quantity: combinedQty },
    totalQuantity: combinedQty,
  };
}

/**
 * Atomically sets the consolidated stock balance for (warehouseId, materialId) by updating the canonical
 * record (or inserting one) and eliminating any duplicate rows for the same pair.
 */
export async function upsertConsolidatedWarehouseStock(
  warehouseId: number,
  materialId: number,
  nextQuantity: number
): Promise<{ prevQty: number; newQty: number }> {
  const whId = Number(warehouseId);
  const matId = Number(materialId);
  const { row, totalQuantity: prevQty } = await getAndConsolidateWarehouseStockRow(whId, matId);
  const newQty = safeRoundStockQty(nextQuantity);
  const prevMs = row?.lastUpdated ? new Date(row.lastUpdated).getTime() : 0;
  const monotonicUpdated = new Date(Math.max(Date.now(), prevMs + 1));

  if (row && row.id !== undefined) {
    await db.warehouseStocks.update(row.id, {
      quantity: newQty,
      lastUpdated: monotonicUpdated,
    });
  } else {
    await db.warehouseStocks.add({
      warehouseId: whId,
      materialId: matId,
      quantity: newQty,
      lastUpdated: monotonicUpdated,
    });
  }

  return { prevQty, newQty };
}

/**
 * Atomically applies a relative delta (+/-) to the consolidated stock balance for (warehouseId, materialId).
 */
export async function applyDeltaToWarehouseStock(
  warehouseId: number,
  materialId: number,
  delta: number
): Promise<{ prevQty: number; newQty: number }> {
  const whId = Number(warehouseId);
  const matId = Number(materialId);
  const { row, totalQuantity: prevQty } = await getAndConsolidateWarehouseStockRow(whId, matId);
  const newQty = safeRoundStockQty(prevQty + (Number(delta) || 0));
  const prevMs = row?.lastUpdated ? new Date(row.lastUpdated).getTime() : 0;
  const monotonicUpdated = new Date(Math.max(Date.now(), prevMs + 1));

  if (row && row.id !== undefined) {
    await db.warehouseStocks.update(row.id, {
      quantity: newQty,
      lastUpdated: monotonicUpdated,
    });
  } else {
    await db.warehouseStocks.add({
      warehouseId: whId,
      materialId: matId,
      quantity: newQty,
      lastUpdated: monotonicUpdated,
    });
  }

  return { prevQty, newQty };
}

/**
 * Explicitly zeroes (or cleans orphaned warehouse links for) selected residual warehouseStocks entries
 * with full stockTransactions audit logging.
 */
export async function zeroOutResidualWarehouseStocks(
  entries: Array<{ warehouseId: number; materialId: number }>,
  reason = 'صفر کردن مانده خارج از انبار مجاز'
): Promise<number> {
  let cleanedCount = 0;
  for (const entry of entries) {
    const whId = Number(entry.warehouseId);
    const matId = Number(entry.materialId);
    if (!Number.isFinite(whId) || !Number.isFinite(matId)) continue;

    const wh = await db.warehouses.get(whId);
    const mat = await db.rawMaterials.get(matId);
    const { totalQuantity: prevQty } = await getAndConsolidateWarehouseStockRow(whId, matId);
    if (Math.abs(prevQty) <= 0.0001 && wh && mat) continue;

    if (wh && mat) {
      await adjustWarehouseStock({
        warehouseId: whId,
        materialId: matId,
        newQuantity: 0,
        reason,
        referenceId: `CLEAN-SCOPE-${matId}`,
      });
      cleanedCount++;
    } else {
      const staleRows = await db.warehouseStocks
        .where('[warehouseId+materialId]')
        .equals([whId, matId])
        .toArray();
      const staleIds = staleRows.map(r => r.id).filter((id): id is number => id !== undefined);
      if (staleIds.length > 0) {
        await db.warehouseStocks.bulkDelete(staleIds);
        cleanedCount++;
      }
      if (mat && Math.abs(prevQty) > 0.0001) {
        const diff = safeRoundStockQty(-prevQty);
        const unitCost = Number(mat.weightedAveragePrice) || Number(mat.unitPrice) || 0;
        await db.stockTransactions.add({
          warehouseId: whId,
          warehouseName: wh?.name || `انبار حذف‌شده (${whId})`,
          materialId: matId,
          materialName: mat.name,
          unit: mat.unit,
          type: diff < 0 ? 'waste_out' : 'manual_adjust',
          quantityChange: diff,
          quantityBefore: prevQty,
          quantityAfter: 0,
          unitCost,
          totalCost: Math.abs(Math.round(diff * unitCost)),
          referenceId: `CLEAN-ORPHAN-${matId}`,
          referenceType: 'adjustment',
          description: reason,
          date: new Date(),
          createdAt: new Date(),
        });
      }
    }
  }
  if (cleanedCount > 0) {
    triggerServerDbSync(100);
  }
  return cleanedCount;
}

/**
 * Records stock movement for a purchase invoice, updates warehouse inventory,
 * and updates moving weighted average unit cost.
 */
export async function recordPurchaseStock(params: {
  expenseId?: number;
  invoiceNumber?: string;
  warehouseId: number;
  materialId?: number;
  materialName: string;
  category: string;
  quantity: number;
  unit: string;
  unitPrice: number;
  totalAmount: number;
  date: Date;
  supplierName?: string;
}): Promise<{ materialId: number; warehouseId: number } | undefined> {
  const {
    expenseId,
    invoiceNumber,
    warehouseId,
    materialName,
    category,
    quantity,
    unit,
    unitPrice,
    totalAmount,
    date,
    supplierName
  } = params;

  if (quantity <= 0) return;

  const targetWhId = Number(warehouseId);

  // 1. Get or create Warehouse
  const warehouse = await db.warehouses.get(targetWhId);
  const warehouseName = warehouse ? warehouse.name : 'انبار نامشخص';

  // 2. Get or create RawMaterial
  let material: RawMaterial | undefined;
  if (params.materialId) {
    material = await db.rawMaterials.get(Number(params.materialId));
  }
  if (!material) {
    material = await db.rawMaterials.where('name').equalsIgnoreCase(materialName.trim()).first();
  }

  let finalMaterialId: number;
  const numQty = Number(quantity) || 1;
  const numTotal = Number(totalAmount) || 0;
  let numUnitPrice = Number(unitPrice) || 0;

  // Sanity check: if unitPrice was passed equal to totalAmount when quantity > 1, calculate true unit price
  if (numQty > 1 && numTotal > 0 && Math.abs(numUnitPrice - numTotal) < 1) {
    numUnitPrice = Math.round(numTotal / numQty);
  } else if (!numUnitPrice && numQty > 0 && numTotal > 0) {
    numUnitPrice = Math.round(numTotal / numQty);
  }

  if (material && material.id) {
    finalMaterialId = Number(material.id);
    // Calculate new moving weighted average cost across all stocks
    const allStocks = await db.warehouseStocks.where('materialId').equals(finalMaterialId).toArray();
    const currentTotalQty = allStocks.reduce((sum, s) => sum + (Number(s.quantity) || 0), 0);
    const prevAvg = Number(material.weightedAveragePrice) || Number(material.unitPrice) || numUnitPrice;

    const newTotalQty = Math.max(0, currentTotalQty) + numQty;
    const newWeightedAvg = newTotalQty > 0 
      ? Math.round(((Math.max(0, currentTotalQty) * prevAvg) + (numQty * numUnitPrice)) / newTotalQty)
      : numUnitPrice;

    await db.rawMaterials.update(finalMaterialId, {
      unitPrice: numUnitPrice,
      weightedAveragePrice: newWeightedAvg,
      unit: unit || material.unit
    });
  } else {
    // Create new material in catalog
    const count = await db.rawMaterials.count();
    const code = `RM-${101 + count}`;
    finalMaterialId = await db.rawMaterials.add({
      code,
      name: materialName.trim(),
      category: category || 'سایر اقلام مصرفی',
      unit: unit || 'کیلوگرم',
      unitPrice: numUnitPrice,
      weightedAveragePrice: numUnitPrice,
      minStockAlert: 10,
      createdAt: new Date()
    });
  }

  // 3. Update Warehouse Stock in specific warehouse (consolidated across any duplicates)
  const { prevQty, newQty } = await applyDeltaToWarehouseStock(targetWhId, finalMaterialId, numQty);

  // 4. Log StockTransaction (کاردکس ورود از خرید)
  await db.stockTransactions.add({
    warehouseId: targetWhId,
    warehouseName,
    materialId: finalMaterialId,
    materialName: materialName.trim(),
    unit: unit || 'کیلوگرم',
    type: 'purchase_in',
    quantityChange: numQty,
    quantityBefore: prevQty,
    quantityAfter: newQty,
    unitCost: numUnitPrice,
    totalCost: Number(totalAmount) || Math.round(numQty * numUnitPrice),
    referenceId: invoiceNumber || String(expenseId || 'خرید'),
    referenceType: 'expense_purchase',
    description: `ورود از فاکتور خرید ${invoiceNumber ? '#' + invoiceNumber : ''} (${supplierName || 'تامین‌کننده'})`,
    date: date || new Date(),
    createdAt: new Date()
  });

  triggerServerDbSync(200);
  return { materialId: finalMaterialId, warehouseId: targetWhId };
}

export async function upsertDirectSaleMenuLink(params: {
  materialId: number;
  materialName: string;
  price: number;
  categoryId: number;
  unit?: string;
  warehouseId?: number;
  directSaleQuantity?: number;
  existingMenuItemId?: number;
}): Promise<number> {
  const cleanQty = Math.max(0.0001, Math.round(((Number(params.directSaleQuantity) || 1) + Number.EPSILON) * 10000) / 10000);
  const cleanPrice = Math.max(0, Math.round(Number(params.price) || 0));
  const targetWhId = params.warehouseId ? Number(params.warehouseId) : undefined;
  const normalizedName = normalizePersianText(params.materialName);

  const allMenuItems = await db.menuItems.toArray();
  let targetItem = params.existingMenuItemId
    ? allMenuItems.find(m => Number(m.id) === Number(params.existingMenuItemId))
    : undefined;
  if (!targetItem) {
    targetItem = allMenuItems.find(m => m.saleMode === 'direct' && Number(m.linkedMaterialId) === Number(params.materialId));
  }
  if (!targetItem && normalizedName) {
    targetItem = allMenuItems.find(m => normalizePersianText(m.name) === normalizedName);
  }

  if (targetItem?.id) {
    await db.menuItems.update(targetItem.id, {
      saleMode: 'direct',
      linkedMaterialId: Number(params.materialId),
      directSaleQuantity: cleanQty,
      directSaleUnit: params.unit || targetItem.directSaleUnit,
      directWarehouseId: targetWhId ?? targetItem.directWarehouseId,
      ...(cleanPrice > 0 ? { price: cleanPrice } : {}),
      ...(params.categoryId ? { categoryId: Number(params.categoryId) } : {}),
      isActive: true,
    });
    triggerServerDbSync(50);
    return Number(targetItem.id);
  }

  const maxOrder = allMenuItems.reduce((mx, m) => Math.max(mx, Number(m.order ?? m.id ?? 0)), 0);
  const newId = await db.menuItems.add({
    categoryId: Number(params.categoryId),
    name: params.materialName.trim(),
    price: cleanPrice,
    isActive: true,
    order: maxOrder + 1,
    saleMode: 'direct',
    linkedMaterialId: Number(params.materialId),
    directSaleQuantity: cleanQty,
    directSaleUnit: params.unit,
    directWarehouseId: targetWhId,
  } as MenuItem);
  triggerServerDbSync(50);
  return Number(newId);
}

/**
 * Transfers stock between two warehouses and logs detailed ledger entries
 */
export async function transferStock(params: {
  transferNumber?: string;
  sourceWarehouseId: number;
  destWarehouseId: number;
  transferDate: Date;
  transferredBy?: string;
  receivedBy?: string;
  items: TransferItem[];
  notes?: string;
}): Promise<WarehouseTransfer> {
  const {
    transferDate,
    transferredBy,
    receivedBy,
    items,
    notes
  } = params;

  const sourceWarehouseId = Number(params.sourceWarehouseId);
  const destWarehouseId = Number(params.destWarehouseId);

  if (!sourceWarehouseId || !destWarehouseId) {
    throw new Error('شناسه انبار مبدا و مقصد نامعتبر است.');
  }

  if (sourceWarehouseId === destWarehouseId) {
    throw new Error('انبار مبدا و انبار مقصد نمی‌توانند یکسان باشند.');
  }

  const sourceWh = await db.warehouses.get(sourceWarehouseId);
  const destWh = await db.warehouses.get(destWarehouseId);

  const sourceWhName = sourceWh ? sourceWh.name : 'انبار مبدا';
  const destWhName = destWh ? destWh.name : 'انبار مقصد';

  const transferCount = await db.warehouseTransfers.count();
  const transferNum = params.transferNumber?.trim() || `TR-${1001 + transferCount}`;

  let totalQuantity = 0;
  let totalValue = 0;

  for (const item of items) {
    const matId = Number(item.materialId);
    const itemQty = Number(item.quantity) || 0;
    const itemUnitPrice = Number(item.unitPrice) || 0;

    if (itemQty <= 0) continue;

    totalQuantity = Math.round((totalQuantity + itemQty + Number.EPSILON) * 10000) / 10000;
    totalValue = Math.round(totalValue + (itemQty * itemUnitPrice));

    // 1. Decrement source warehouse stock (consolidated)
    const { prevQty: srcPrev, newQty: srcNew } = await applyDeltaToWarehouseStock(sourceWarehouseId, matId, -itemQty);

    // Log source transfer_out
    await db.stockTransactions.add({
      warehouseId: sourceWarehouseId,
      warehouseName: sourceWhName,
      materialId: matId,
      materialName: item.materialName,
      unit: item.unit,
      type: 'transfer_out',
      quantityChange: -itemQty,
      quantityBefore: srcPrev,
      quantityAfter: srcNew,
      unitCost: itemUnitPrice,
      totalCost: Math.round(itemQty * itemUnitPrice),
      referenceId: transferNum,
      referenceType: 'transfer',
      description: `حواله انتقالی خروجی به ${destWhName} (${transferNum})`,
      date: transferDate,
      createdAt: new Date()
    });

    // 2. Increment destination warehouse stock (consolidated)
    const { prevQty: destPrev, newQty: destNew } = await applyDeltaToWarehouseStock(destWarehouseId, matId, itemQty);

    // Log dest transfer_in
    await db.stockTransactions.add({
      warehouseId: destWarehouseId,
      warehouseName: destWhName,
      materialId: matId,
      materialName: item.materialName,
      unit: item.unit,
      type: 'transfer_in',
      quantityChange: itemQty,
      quantityBefore: destPrev,
      quantityAfter: destNew,
      unitCost: itemUnitPrice,
      totalCost: Math.round(itemQty * itemUnitPrice),
      referenceId: transferNum,
      referenceType: 'transfer',
      description: `حواله انتقالی ورودی از ${sourceWhName} (${transferNum})`,
      date: transferDate,
      createdAt: new Date()
    });
  }

  const transferRecord: WarehouseTransfer = {
    transferNumber: transferNum,
    sourceWarehouseId,
    sourceWarehouseName: sourceWhName,
    destWarehouseId,
    destWarehouseName: destWhName,
    transferDate,
    transferredBy: transferredBy || '',
    receivedBy: receivedBy || '',
    items,
    totalQuantity,
    totalValue,
    status: 'completed',
    notes: notes || '',
    createdAt: new Date()
  };

  const id = await db.warehouseTransfers.add(transferRecord);
  return { ...transferRecord, id };
}

/**
 * Reverses the inventory addition of a purchase expense (when editing or deleting a material purchase invoice).
 */
export async function reversePurchaseStockForExpense(expense: Expense): Promise<void> {
  if (!expense || expense.type !== 'material' || !expense.warehouseId || !expense.quantity || expense.quantity <= 0) {
    return;
  }

  const targetWhId = Number(expense.warehouseId);
  const numQty = Number(expense.quantity) || 0;
  let matId = expense.materialId ? Number(expense.materialId) : undefined;

  if (!matId && expense.title) {
    const foundMat = await db.rawMaterials.where('name').equalsIgnoreCase(expense.title.trim()).first();
    if (foundMat?.id) matId = Number(foundMat.id);
  }

  if (matId) {
    const { row } = await getAndConsolidateWarehouseStockRow(targetWhId, matId);
    if (row && row.id) {
      await applyDeltaToWarehouseStock(targetWhId, matId, -numQty);
    }
  }

  // Remove associated purchase_in stock transaction(s)
  const refCandidates = [
    expense.invoiceNumber,
    expense.id ? String(expense.id) : undefined,
  ].filter(Boolean) as string[];

  const allPurTxs = await db.stockTransactions.where('referenceType').equals('expense_purchase').toArray();
  for (const stx of allPurTxs) {
    if (
      stx.id &&
      stx.warehouseId === targetWhId &&
      (
        (stx.referenceId && refCandidates.includes(stx.referenceId)) ||
        (matId && stx.materialId === matId && Math.abs(stx.quantityChange - numQty) < 0.001)
      )
    ) {
      await db.stockTransactions.delete(stx.id);
      break;
    }
  }

  triggerServerDbSync(200);
}

/**
 * Reverses and deletes a warehouse transfer (حواله انتقال بین انبارها), restoring source and destination stocks.
 */
export async function deleteWarehouseTransfer(transferId: number): Promise<void> {
  const tr = await db.warehouseTransfers.get(transferId);
  if (!tr) return;

  const srcWhId = Number(tr.sourceWarehouseId);
  const dstWhId = Number(tr.destWarehouseId);

  for (const item of tr.items || []) {
    const matId = Number(item.materialId);
    const qty = Number(item.quantity) || 0;
    if (qty <= 0) continue;

    // 1. Add back to source warehouse (consolidated)
    await applyDeltaToWarehouseStock(srcWhId, matId, qty);

    // 2. Subtract from destination warehouse (consolidated)
    const { row: dstRow } = await getAndConsolidateWarehouseStockRow(dstWhId, matId);
    if (dstRow && dstRow.id) {
      await applyDeltaToWarehouseStock(dstWhId, matId, -qty);
    }
  }

  // Delete stockTransactions with referenceId === tr.transferNumber
  if (tr.transferNumber) {
    const stxs = await db.stockTransactions.where('referenceId').equals(tr.transferNumber).toArray();
    for (const s of stxs) {
      if (s.id) await db.stockTransactions.delete(s.id);
    }
  }

  await db.warehouseTransfers.delete(transferId);
  triggerServerDbSync(200);
}

/**
 * Updates an existing warehouse transfer by reversing old stock impact and applying the updated transfer items.
 */
export async function updateWarehouseTransfer(
  transferId: number,
  params: {
    transferNumber?: string;
    sourceWarehouseId: number;
    destWarehouseId: number;
    transferDate: Date;
    transferredBy?: string;
    receivedBy?: string;
    items: TransferItem[];
    notes?: string;
  }
): Promise<WarehouseTransfer> {
  const existing = await db.warehouseTransfers.get(transferId);
  if (!existing) throw new Error('حواله انتقال یافت نشد.');

  // First reverse the old transfer's stock impact and delete old stock transactions
  await deleteWarehouseTransfer(transferId);

  // Re-create with the same or updated transferNumber
  return await transferStock({
    ...params,
    transferNumber: params.transferNumber?.trim() || existing.transferNumber,
  });
}

export type ResolvedMenuItemStockMode =
  | { kind: 'recipe'; recipe: Recipe }
  | {
      kind: 'direct';
      material: RawMaterial;
      quantityPerSale: number;
      saleUnit: string;
      preferredWarehouseId?: number;
      isExplicitLink: boolean;
    }
  | { kind: 'none' };

/**
 * Single source of truth for resolving how a sold/menu item affects inventory & COGS:
 * - Explicit direct buy-and-sell items (saleMode === 'direct') NEVER require a recipe.
 * - Un-reciped items whose name matches a warehouse material resolve directly to that material (1 full unit unless overridden).
 */
export function resolveMenuItemStockMode(params: {
  menuItem?: MenuItem;
  itemName?: string;
  itemMenuItemId?: number;
  allRecipes: Recipe[];
  materialsList: RawMaterial[];
  materialsMap?: Map<number, RawMaterial>;
}): ResolvedMenuItemStockMode {
  const { menuItem, itemName, itemMenuItemId, allRecipes, materialsList } = params;
  const cleanItemName = normalizePersianText(itemName || menuItem?.name || '');
  const resolvedMenuId = Number(itemMenuItemId || menuItem?.id || 0);

  const lookupMat = (matId?: number): RawMaterial | undefined => {
    if (!matId) return undefined;
    if (params.materialsMap) return params.materialsMap.get(Number(matId));
    return materialsList.find(m => Number(m.id) === Number(matId));
  };

  // 1. Explicit Direct Buy & Sell Mode: bypass recipes completely
  if (menuItem?.saleMode === 'direct') {
    const linked =
      lookupMat(menuItem.linkedMaterialId) ||
      (cleanItemName ? materialsList.find(m => normalizePersianText(m.name) === cleanItemName) : undefined);
    if (linked && linked.id) {
      const qty = Math.round(((Number(menuItem.directSaleQuantity) || 1) + Number.EPSILON) * 10000) / 10000;
      return {
        kind: 'direct',
        material: linked,
        quantityPerSale: qty > 0 ? qty : 1,
        saleUnit: menuItem.directSaleUnit || linked.unit || 'عدد',
        preferredWarehouseId: menuItem.directWarehouseId ? Number(menuItem.directWarehouseId) : undefined,
        isExplicitLink: true,
      };
    }
    return { kind: 'none' };
  }

  // 2. Explicit active recipe by menuItemId or exact normalized name
  let recipe: Recipe | undefined;
  if (resolvedMenuId) {
    recipe = allRecipes.find(r => Number(r.menuItemId) === resolvedMenuId && r.isActive !== false && Array.isArray(r.ingredients) && r.ingredients.length > 0);
  }
  if (!recipe && cleanItemName) {
    recipe = allRecipes.find(r => normalizePersianText(r.menuItemName) === cleanItemName && r.isActive !== false && Array.isArray(r.ingredients) && r.ingredients.length > 0);
  }
  if (recipe) {
    return { kind: 'recipe', recipe };
  }

  // 3. Direct exact RawMaterial name match BEFORE fuzzy/keyword recipe guesses
  // (So ready-made items bought & sold under the same name never get hijacked by a dish keyword recipe)
  if (cleanItemName) {
    const exactDirectMat = materialsList.find(m => normalizePersianText(m.name) === cleanItemName);
    if (exactDirectMat && exactDirectMat.id) {
      const qty = Math.round(((Number(menuItem?.directSaleQuantity) || 1) + Number.EPSILON) * 10000) / 10000;
      return {
        kind: 'direct',
        material: exactDirectMat,
        quantityPerSale: qty > 0 ? qty : 1,
        saleUnit: menuItem?.directSaleUnit || exactDirectMat.unit || 'عدد',
        preferredWarehouseId: menuItem?.directWarehouseId ? Number(menuItem.directWarehouseId) : undefined,
        isExplicitLink: Boolean(menuItem?.linkedMaterialId),
      };
    }
  }

  // 4. Partial recipe name & dish category fallback for unlinked restaurant dishes
  if (cleanItemName) {
    recipe = allRecipes.find(r => {
      if (r.isActive === false || !Array.isArray(r.ingredients) || r.ingredients.length === 0) return false;
      const rName = normalizePersianText(r.menuItemName);
      return rName.includes(cleanItemName) || cleanItemName.includes(rName);
    });
    if (!recipe) {
      if (cleanItemName.includes('پیتزا') || cleanItemName.includes('pizza')) {
        recipe = allRecipes.find(r => normalizePersianText(r.menuItemName).includes('پیتزا') && r.isActive !== false && Array.isArray(r.ingredients) && r.ingredients.length > 0);
      } else if (cleanItemName.includes('برگر') || cleanItemName.includes('burger')) {
        recipe = allRecipes.find(r => normalizePersianText(r.menuItemName).includes('برگر') && r.isActive !== false && Array.isArray(r.ingredients) && r.ingredients.length > 0);
      } else if (cleanItemName.includes('سیب‌زمینی') || cleanItemName.includes('fries')) {
        recipe = allRecipes.find(r => normalizePersianText(r.menuItemName).includes('سیب‌زمینی') && r.isActive !== false && Array.isArray(r.ingredients) && r.ingredients.length > 0);
      } else if (cleanItemName.includes('مرغ') || cleanItemName.includes('جوجه')) {
        recipe = allRecipes.find(r => {
          const rNorm = normalizePersianText(r.menuItemName);
          return (rNorm.includes('مرغ') || rNorm.includes('جوجه')) && r.isActive !== false && Array.isArray(r.ingredients) && r.ingredients.length > 0;
        });
      }
    }
    if (recipe) {
      return { kind: 'recipe', recipe };
    }
  }

  // 5. Partial countable RawMaterial fallback (packaged retail goods with length >= 4)
  if (cleanItemName.length >= 4) {
    const isWeightOrVolUnit = (u?: string) => {
      const nu = normalizePersianText(u || '');
      return nu.includes('کیلو') || nu === 'kg' || nu.includes('گرم') || nu.includes('لیتر') || nu.includes('میلی');
    };
    const partialMat = materialsList.find(m => {
      if (isWeightOrVolUnit(m.unit)) return false;
      const mNorm = normalizePersianText(m.name);
      return mNorm.length >= 4 && (mNorm.includes(cleanItemName) || cleanItemName.includes(mNorm));
    });
    if (partialMat && partialMat.id) {
      const qty = Math.round(((Number(menuItem?.directSaleQuantity) || 1) + Number.EPSILON) * 10000) / 10000;
      return {
        kind: 'direct',
        material: partialMat,
        quantityPerSale: qty > 0 ? qty : 1,
        saleUnit: menuItem?.directSaleUnit || partialMat.unit || 'عدد',
        preferredWarehouseId: menuItem?.directWarehouseId ? Number(menuItem.directWarehouseId) : undefined,
        isExplicitLink: false,
      };
    }
  }

  return { kind: 'none' };
}

/**
 * Automatically deducts raw materials from warehouse inventory based on each sold item:
 * - Direct buy-and-sell items deduct directly from the linked/purchased warehouse & material without requiring a recipe.
 * - Manufactured menu items deduct BOM ingredients from the kitchen/production warehouse based on Recipe.
 */
export async function deductProductionStockForOrder(order: Order, preferredWhId?: number): Promise<{
  totalCOGS: number;
  productionWarehouseId: number;
  deductedCount: number;
}> {
  const roundQty4 = (v: number) => Math.round((v + Number.EPSILON) * 10000) / 10000;
  const isMatAllowedInWh = (mat: Pick<RawMaterial, 'allowedWarehouseIds'> | undefined, targetWhId: number): boolean => {
    if (!mat || !Array.isArray(mat.allowedWarehouseIds)) return true;
    return mat.allowedWarehouseIds.some(id => Number(id) === Number(targetWhId));
  };

  // 1. Load active warehouses, live stocks, menu items, raw materials, and recipes
  const [allWh, allExistingStocks, allMenuItems, materialsList, allRecipes] = await Promise.all([
    db.warehouses.toArray(),
    db.warehouseStocks.toArray(),
    db.menuItems.toArray(),
    db.rawMaterials.toArray(),
    db.recipes.toArray()
  ]);

  const activeNonWasteWhs = allWh.filter(w => w.id && w.isActive !== false && w.type !== 'waste');
  const candidatePool = activeNonWasteWhs.length > 0 ? activeNonWasteWhs : allWh.filter(w => Boolean(w.id));

  const explicitProdWh =
    allWh.find(w => Boolean(w.isProductionDefault) && w.isActive !== false)
    || allWh.find(w => Boolean(w.isProductionDefault))
    || allWh.find(w => w.type === 'kitchen_production' && w.isActive !== false)
    || allWh.find(w => w.type === 'kitchen_production');

  const hasExplicitProdWh = Boolean(explicitProdWh);

  let productionWh: Warehouse | undefined;
  if (preferredWhId) {
    productionWh = allWh.find(w => w.id === Number(preferredWhId));
  }
  if (!productionWh) {
    productionWh = explicitProdWh || candidatePool[0] || allWh[0];
  }

  if (!productionWh || !productionWh.id) {
    console.warn('No active warehouse found to deduct stock.');
    return { totalCOGS: 0, productionWarehouseId: 0, deductedCount: 0 };
  }

  const defaultWhId = Number(productionWh.id);

  // Live stock lookup per (whId::matId) so multi-item deductions stay consistent
  const stockQtyMap = new Map<string, number>();
  for (const s of allExistingStocks) {
    const key = `${Number(s.warehouseId)}::${Number(s.materialId)}`;
    stockQtyMap.set(key, roundQty4((stockQtyMap.get(key) || 0) + (Number(s.quantity) || 0)));
  }

  const resolveWarehouseForMaterial = (
    mat: RawMaterial | undefined,
    opts?: { isDirectSale?: boolean; explicitDirectWhId?: number }
  ): Warehouse | null => {
    const matId = mat?.id ? Number(mat.id) : 0;
    const allowedWhs = mat
      ? candidatePool.filter(w => w.id && isMatAllowedInWh(mat, Number(w.id)))
      : candidatePool;

    // If material is explicitly restricted to 0 warehouses (hidden everywhere), never touch any warehouse
    if (allowedWhs.length === 0) {
      return null;
    }

    // 1. Caller-passed explicit preferredWhId or menuItem.directWarehouseId wins if allowed
    const explicitWhId = preferredWhId ? Number(preferredWhId) : opts?.explicitDirectWhId;
    if (explicitWhId) {
      const explicitAllowed = allowedWhs.find(w => Number(w.id) === explicitWhId);
      if (explicitAllowed) return explicitAllowed;
    }

    // 2. For direct buy-and-sell items: deduct from the warehouse that actually holds stock
    //    (e.g. if item was bought into isPurchaseDefault/Central warehouse and kitchen has 0, do NOT drive kitchen negative while leaving purchase stock untouched!)
    if (opts?.isDirectSale && matId) {
      const defAllowed = allowedWhs.find(w => Number(w.id) === defaultWhId);
      const defQty = defAllowed ? (stockQtyMap.get(`${defaultWhId}::${matId}`) || 0) : 0;
      const purchaseAllowed = allowedWhs.find(w => Boolean(w.isPurchaseDefault));
      const purchaseQty = purchaseAllowed ? (stockQtyMap.get(`${Number(purchaseAllowed.id)}::${matId}`) || 0) : 0;

      // Prefer a stocked warehouse: if purchase-default has stock while production-default doesn't, use purchase-default;
      // otherwise pick any stocked non-central allowed warehouse, then any stocked allowed warehouse.
      if (defAllowed && defQty > 0) return defAllowed;
      if (purchaseAllowed && purchaseQty > 0) return purchaseAllowed;
      const stockedAllowed =
        allowedWhs.find(w => w.type !== 'central' && (stockQtyMap.get(`${Number(w.id)}::${matId}`) || 0) > 0)
        || allowedWhs.find(w => (stockQtyMap.get(`${Number(w.id)}::${matId}`) || 0) > 0);
      if (stockedAllowed) return stockedAllowed;
      if (purchaseAllowed) return purchaseAllowed;
      if (defAllowed) return defAllowed;
      return allowedWhs[0];
    }

    // 3. For recipe production ingredients: use default production warehouse when allowed
    const defAllowed = allowedWhs.find(w => Number(w.id) === defaultWhId);
    if (defAllowed) {
      const defQty = matId ? (stockQtyMap.get(`${defaultWhId}::${matId}`) || 0) : 0;
      if (hasExplicitProdWh || defQty > 0) {
        return defAllowed;
      }
      if (matId) {
        const stockedWh = allowedWhs.find(w => (stockQtyMap.get(`${Number(w.id)}::${matId}`) || 0) > 0);
        if (stockedWh) return stockedWh;
      }
      return defAllowed;
    }

    // 4. Production warehouse is NOT allowed for this material -> pick stocked allowed warehouse
    if (matId) {
      const stockedAllowed =
        allowedWhs.find(w => w.type !== 'central' && (stockQtyMap.get(`${Number(w.id)}::${matId}`) || 0) > 0)
        || allowedWhs.find(w => (stockQtyMap.get(`${Number(w.id)}::${matId}`) || 0) > 0);
      if (stockedAllowed) return stockedAllowed;
    }
    return allowedWhs[0];
  };

  let totalCOGS = 0;
  let deductedCount = 0;
  let firstDeductedWhId = 0;

  const materialsMap = new Map<number, RawMaterial>();
  materialsList.forEach(m => {
    if (m.id) materialsMap.set(Number(m.id), m);
  });

  const menuItemsMap = new Map<number, MenuItem>();
  const menuItemsByName = new Map<string, MenuItem>();
  allMenuItems.forEach(mi => {
    if (mi.id) menuItemsMap.set(Number(mi.id), mi);
    if (mi.name) menuItemsByName.set(normalizePersianText(mi.name), mi);
  });

  for (const orderItem of order.items) {
    const itemQty = Number(orderItem.quantity) || 1;
    const cleanItemName = normalizePersianText(orderItem.name || '');
    const matchedMenuItem =
      (orderItem.menuItemId ? menuItemsMap.get(Number(orderItem.menuItemId)) : undefined)
      || (cleanItemName ? menuItemsByName.get(cleanItemName) : undefined);

    const resolved = resolveMenuItemStockMode({
      menuItem: matchedMenuItem,
      itemName: orderItem.name,
      itemMenuItemId: orderItem.menuItemId,
      allRecipes,
      materialsList,
      materialsMap,
    });

    if (resolved.kind === 'recipe') {
      const recipe = resolved.recipe;
      let itemSingleUnitCost = 0;

      for (const ingredient of recipe.ingredients) {
        const ingMatId = Number(ingredient.materialId);
        const liveMat = materialsMap.get(ingMatId);
        const unitPrice = liveMat ? (Number(liveMat.weightedAveragePrice) || Number(liveMat.unitPrice) || Number(ingredient.unitCost)) : Number(ingredient.unitCost);

        // Use smart ingredient cost and quantity conversion
        const { normalizedQty: singleNormQty, totalCost: singleCost } = computeIngredientCostAndQty(
          ingredient.quantity,
          ingredient.unit,
          unitPrice,
          liveMat?.unit
        );

        const totalUsedQty = roundQty4(singleNormQty * itemQty);
        const lineCost = singleCost * itemQty;

        itemSingleUnitCost += singleCost;

        const targetWh = resolveWarehouseForMaterial(liveMat);
        if (!targetWh || !targetWh.id || totalUsedQty <= 0) {
          continue;
        }
        const whId = Number(targetWh.id);
        const whName = targetWh.name;
        if (!firstDeductedWhId) firstDeductedWhId = whId;

        // Update resolved warehouse stock (consolidated across any duplicates)
        const { prevQty, newQty } = await applyDeltaToWarehouseStock(whId, ingMatId, -totalUsedQty);
        stockQtyMap.set(`${whId}::${ingMatId}`, newQty);

        // Record stock transaction (کاردکس خروج مصرف در پخت و تولید)
        await db.stockTransactions.add({
          warehouseId: whId,
          warehouseName: whName,
          materialId: ingMatId,
          materialName: liveMat?.name || ingredient.materialName,
          unit: liveMat?.unit || ingredient.unit,
          type: 'sale_production_out',
          quantityChange: -totalUsedQty,
          quantityBefore: prevQty,
          quantityAfter: newQty,
          unitCost: unitPrice,
          totalCost: Math.round(lineCost),
          referenceId: String(order.invoiceNumber || order.id || 'فروش'),
          referenceType: 'order_sale',
          orderId: order.id,
          description: `مصرف در سفارش فروش #${order.invoiceNumber || ''} (${orderItem.name} × ${itemQty})`,
          date: order.createdAt || new Date(),
          createdAt: new Date()
        });

        deductedCount++;
      }

      const overhead = (Number(recipe.overheadCost) || 0) * itemQty;
      totalCOGS += (itemSingleUnitCost * itemQty) + overhead;
    } else if (resolved.kind === 'direct') {
      const directMat = resolved.material;
      const matId = Number(directMat.id);
      const targetWh = resolveWarehouseForMaterial(directMat, {
        isDirectSale: true,
        explicitDirectWhId: resolved.preferredWarehouseId,
      });
      if (!targetWh || !targetWh.id) {
        continue;
      }
      const whId = Number(targetWh.id);
      const whName = targetWh.name;
      if (!firstDeductedWhId) firstDeductedWhId = whId;

      const unitCost = Number(directMat.weightedAveragePrice) || Number(directMat.unitPrice) || 0;
      const { normalizedQty: singleNormQty, totalCost: singleCost } = computeIngredientCostAndQty(
        resolved.quantityPerSale,
        resolved.saleUnit,
        unitCost,
        directMat.unit
      );
      const totalUsedQty = roundQty4(singleNormQty * itemQty);
      if (totalUsedQty <= 0) continue;

      const lineCost = singleCost > 0 ? singleCost * itemQty : totalUsedQty * unitCost;
      totalCOGS += lineCost;

      const { prevQty, newQty } = await applyDeltaToWarehouseStock(whId, matId, -totalUsedQty);
      stockQtyMap.set(`${whId}::${matId}`, newQty);

      await db.stockTransactions.add({
        warehouseId: whId,
        warehouseName: whName,
        materialId: matId,
        materialName: directMat.name,
        unit: directMat.unit,
        type: 'sale_production_out',
        quantityChange: -totalUsedQty,
        quantityBefore: prevQty,
        quantityAfter: newQty,
        unitCost: unitCost,
        totalCost: Math.round(lineCost),
        referenceId: String(order.invoiceNumber || order.id || 'فروش'),
        referenceType: 'order_sale',
        orderId: order.id,
        description: `کسر فروش مستقیم کالا در فاکتور #${order.invoiceNumber || ''} (${orderItem.name} × ${itemQty})`,
        date: order.createdAt || new Date(),
        createdAt: new Date()
      });

      deductedCount++;
    }
  }

  const finalCOGS = Math.round(totalCOGS);
  const resolvedOrderWhId = firstDeductedWhId || defaultWhId;

  if (order.id) {
    await db.orders.update(order.id, {
      cogsAmount: finalCOGS,
      productionWarehouseId: resolvedOrderWhId
    });
  }

  triggerServerDbSync(200);

  return {
    totalCOGS: finalCOGS,
    productionWarehouseId: resolvedOrderWhId,
    deductedCount
  };
}

/**
 * Restores raw material inventory when a sales order is deleted or updated.
 */
export async function restoreProductionStockForOrder(order: Order, reason = 'لغو/ابطال فاکتور فروش'): Promise<void> {
  if (!order) return;

  const refStr = String(order.invoiceNumber || order.id || '').trim();
  const orderTimeMs = order.createdAt ? new Date(order.createdAt).getTime() : 0;

  // 1. Primary (Source of Truth): Reverse exact un-restored stockTransactions recorded for this order.
  // This remains 100% accurate even if recipes, active flags, or default warehouses changed after the sale,
  // and is completely idempotent if called more than once.
  const allSaleTxs = await db.stockTransactions.where('referenceType').equals('order_sale').toArray();

  let sameInvoiceCount = 0;
  if (order.invoiceNumber) {
    sameInvoiceCount = await db.orders.where('invoiceNumber').equals(order.invoiceNumber).count();
  }

  const matchedTxs = allSaleTxs.filter((stx) => {
    if (stx.orderId !== undefined) {
      return order.id !== undefined && Number(stx.orderId) === Number(order.id);
    }
    if (!refStr || stx.referenceId !== refStr) return false;
    if (sameInvoiceCount > 1) {
      if (order.productionWarehouseId && Number(stx.warehouseId) !== Number(order.productionWarehouseId)) {
        return false;
      }
      if (orderTimeMs > 0) {
        const stxTimeMs = stx.date ? new Date(stx.date).getTime() : 0;
        if (stx.type === 'sale_production_out') {
          return Math.abs(stxTimeMs - orderTimeMs) <= 120_000;
        }
        return stxTimeMs >= orderTimeMs - 5_000;
      }
    }
    return true;
  });

  if (matchedTxs.length > 0) {
    const [allWh, allMats] = await Promise.all([db.warehouses.toArray(), db.rawMaterials.toArray()]);
    const whMap = new Map<number, Warehouse>();
    allWh.forEach(w => { if (w.id) whMap.set(Number(w.id), w); });
    const matMap = new Map<number, RawMaterial>();
    allMats.forEach(m => { if (m.id) matMap.set(Number(m.id), m); });

    const groups = new Map<string, {
      warehouseId: number;
      materialId: number;
      netChange: number;
      lastTx: StockTransaction;
    }>();

    for (const stx of matchedTxs) {
      const key = `${Number(stx.warehouseId)}::${Number(stx.materialId)}`;
      const existing = groups.get(key);
      if (existing) {
        existing.netChange += Number(stx.quantityChange) || 0;
        existing.lastTx = stx;
      } else {
        groups.set(key, {
          warehouseId: Number(stx.warehouseId),
          materialId: Number(stx.materialId),
          netChange: Number(stx.quantityChange) || 0,
          lastTx: stx
        });
      }
    }

    for (const grp of groups.values()) {
      // Negative netChange means net stock is still deducted for this order
      if (grp.netChange >= -0.0001) continue;
      const qtyToRestore = Math.round((-grp.netChange) * 1000) / 1000;
      if (qtyToRestore <= 0) continue;

      const { prevQty, newQty } = await applyDeltaToWarehouseStock(grp.warehouseId, grp.materialId, qtyToRestore);

      const wh = whMap.get(grp.warehouseId);
      const liveMat = matMap.get(grp.materialId);
      const unitCost = liveMat
        ? (Number(liveMat.weightedAveragePrice) || Number(liveMat.unitPrice) || Number(grp.lastTx.unitCost) || 0)
        : (Number(grp.lastTx.unitCost) || 0);

      await db.stockTransactions.add({
        warehouseId: grp.warehouseId,
        warehouseName: wh?.name || grp.lastTx.warehouseName,
        materialId: grp.materialId,
        materialName: liveMat?.name || grp.lastTx.materialName,
        unit: liveMat?.unit || grp.lastTx.unit,
        type: 'manual_adjust',
        quantityChange: qtyToRestore,
        quantityBefore: prevQty,
        quantityAfter: newQty,
        unitCost,
        totalCost: Math.round(qtyToRestore * unitCost),
        referenceId: refStr || String(order.id || ''),
        referenceType: 'order_sale',
        orderId: order.id,
        description: `بازگشت به انبار بابت ${reason} فاکتور #${order.invoiceNumber || ''} (${liveMat?.name || grp.lastTx.materialName})`,
        date: new Date(),
        createdAt: new Date()
      });
    }

    triggerServerDbSync(200);
    return;
  }

  // 2. Fallback for legacy orders with no recorded stockTransactions
  if (!order.items || order.items.length === 0) return;

  // Resolve target warehouse identically to deductProductionStockForOrder
  let productionWh: Warehouse | undefined;
  if (order.productionWarehouseId) {
    productionWh = await db.warehouses.get(Number(order.productionWarehouseId));
  }
  if (!productionWh) {
    const allWh = await db.warehouses.toArray();
    productionWh = allWh.find(w => Boolean(w.isProductionDefault) && w.isActive !== false)
      || allWh.find(w => Boolean(w.isProductionDefault))
      || allWh.find(w => w.type === 'kitchen_production' && w.isActive !== false)
      || allWh.find(w => w.type === 'kitchen_production')
      || allWh.find(w => w.isActive !== false)
      || allWh[0];
  }

  if (!productionWh || !productionWh.id) return;
  const targetWhId = Number(productionWh.id);
  const whName = productionWh.name;

  const [materialsList, allRecipes, allMenuItems] = await Promise.all([
    db.rawMaterials.toArray(),
    db.recipes.toArray(),
    db.menuItems.toArray(),
  ]);
  const materialsMap = new Map<number, RawMaterial>();
  materialsList.forEach(m => {
    if (m.id) materialsMap.set(Number(m.id), m);
  });
  const menuItemsMap = new Map<number, MenuItem>();
  const menuItemsByName = new Map<string, MenuItem>();
  allMenuItems.forEach(mi => {
    if (mi.id) menuItemsMap.set(Number(mi.id), mi);
    if (mi.name) menuItemsByName.set(normalizePersianText(mi.name), mi);
  });

  for (const orderItem of order.items) {
    const itemQty = Number(orderItem.quantity) || 1;
    const cleanItemName = normalizePersianText(orderItem.name || '');
    const matchedMenuItem =
      (orderItem.menuItemId ? menuItemsMap.get(Number(orderItem.menuItemId)) : undefined)
      || (cleanItemName ? menuItemsByName.get(cleanItemName) : undefined);

    const resolved = resolveMenuItemStockMode({
      menuItem: matchedMenuItem,
      itemName: orderItem.name,
      itemMenuItemId: orderItem.menuItemId,
      allRecipes,
      materialsList,
      materialsMap,
    });

    if (resolved.kind === 'recipe') {
      const recipe = resolved.recipe;
      for (const ingredient of recipe.ingredients) {
        const ingMatId = Number(ingredient.materialId);
        const liveMat = materialsMap.get(ingMatId);
        if (liveMat && Array.isArray(liveMat.allowedWarehouseIds) && !liveMat.allowedWarehouseIds.some(id => Number(id) === targetWhId)) {
          continue;
        }
        const unitPrice = liveMat ? (Number(liveMat.weightedAveragePrice) || Number(liveMat.unitPrice) || Number(ingredient.unitCost)) : Number(ingredient.unitCost);

        const { normalizedQty: singleNormQty, totalCost: singleCost } = computeIngredientCostAndQty(
          ingredient.quantity,
          ingredient.unit,
          unitPrice,
          liveMat?.unit
        );

        const totalUsedQty = Math.round(((singleNormQty * itemQty) + Number.EPSILON) * 10000) / 10000;
        const lineCost = singleCost * itemQty;

        const { prevQty, newQty } = await applyDeltaToWarehouseStock(targetWhId, ingMatId, totalUsedQty);

        await db.stockTransactions.add({
          warehouseId: targetWhId,
          warehouseName: whName,
          materialId: ingMatId,
          materialName: liveMat ? liveMat.name : ingredient.materialName,
          unit: liveMat ? liveMat.unit : ingredient.unit,
          type: 'manual_adjust',
          quantityChange: totalUsedQty,
          quantityBefore: prevQty,
          quantityAfter: newQty,
          unitCost: unitPrice,
          totalCost: Math.round(lineCost),
          referenceId: String(order.invoiceNumber || order.id || ''),
          referenceType: 'order_sale',
          orderId: order.id,
          description: `بازگشت به انبار بابت ${reason} فاکتور #${order.invoiceNumber || ''} (${orderItem.name} × ${itemQty})`,
          date: new Date(),
          createdAt: new Date()
        });
      }
    } else if (resolved.kind === 'direct') {
      const directMat = resolved.material;
      const effectiveWhId = (resolved.preferredWarehouseId && (!Array.isArray(directMat.allowedWarehouseIds) || directMat.allowedWarehouseIds.some(id => Number(id) === resolved.preferredWarehouseId)))
        ? resolved.preferredWarehouseId
        : targetWhId;
      if (Array.isArray(directMat.allowedWarehouseIds) && !directMat.allowedWarehouseIds.some(id => Number(id) === effectiveWhId)) {
        continue;
      }
      const effectiveWh = effectiveWhId === targetWhId ? productionWh : await db.warehouses.get(effectiveWhId);
      const matId = Number(directMat.id);
      const unitCost = Number(directMat.weightedAveragePrice) || Number(directMat.unitPrice) || 0;
      const { normalizedQty: singleNormQty, totalCost: singleCost } = computeIngredientCostAndQty(
        resolved.quantityPerSale,
        resolved.saleUnit,
        unitCost,
        directMat.unit
      );
      const totalUsedQty = Math.round(((singleNormQty * itemQty) + Number.EPSILON) * 10000) / 10000;
      const lineCost = singleCost > 0 ? singleCost * itemQty : totalUsedQty * unitCost;

      const { prevQty, newQty } = await applyDeltaToWarehouseStock(effectiveWhId, matId, totalUsedQty);

      await db.stockTransactions.add({
        warehouseId: effectiveWhId,
        warehouseName: effectiveWh?.name || whName,
        materialId: matId,
        materialName: directMat.name,
        unit: directMat.unit,
        type: 'manual_adjust',
        quantityChange: totalUsedQty,
        quantityBefore: prevQty,
        quantityAfter: newQty,
        unitCost: unitCost,
        totalCost: Math.round(lineCost),
        referenceId: String(order.invoiceNumber || order.id || ''),
        referenceType: 'order_sale',
        orderId: order.id,
        description: `بازگشت به انبار بابت ${reason} فاکتور #${order.invoiceNumber || ''} (${orderItem.name} × ${itemQty})`,
        date: new Date(),
        createdAt: new Date()
      });
    }
  }

  triggerServerDbSync(200);
}

/**
 * Completely deletes a sales order and restores consumed stock to kitchen warehouse.
 */
export async function deleteOrderAndRestoreStock(orderId: number, reason = 'ابطال فاکتور فروش'): Promise<boolean> {
  const order = await db.orders.get(orderId);
  if (!order) return false;

  if (order.status !== 'cancelled') {
    await restoreProductionStockForOrder(order, reason);
  }

  await db.orders.delete(orderId);
  triggerServerDbSync(200);
  return true;
}

/**
 * Updates a sales order, reverses previous stock deduction and re-applies deduction for updated items.
 */
export async function updateOrderAndSyncStock(orderId: number, updatedFields: Partial<Order>): Promise<Order | null> {
  const existingOrder = await db.orders.get(orderId);
  if (!existingOrder) return null;

  // Step 1: Restore stock for previous items if not cancelled
  if (existingOrder.status !== 'cancelled') {
    await restoreProductionStockForOrder(existingOrder, 'ویرایش مجدد');
  }

  // Step 2: Recalculate totals for updated order
  const mergedOrder: Order = {
    ...existingOrder,
    ...updatedFields,
    id: orderId
  };

  const subtotal = mergedOrder.items.reduce((sum, item) => sum + (Number(item.price) * Number(item.quantity)), 0);
  mergedOrder.subtotal = subtotal;

  let discountAmount = 0;
  if (mergedOrder.discountType === 'percent') {
    discountAmount = (subtotal * Number(mergedOrder.discountValue)) / 100;
  } else if (mergedOrder.discountType === 'amount') {
    discountAmount = Number(mergedOrder.discountValue);
  }

  const settings = await db.settings.toCollection().first();
  const taxPercentage = settings?.taxPercentage || 10;

  const taxableAmount = Math.max(0, subtotal - discountAmount);
  let taxAmount = 0;
  if (mergedOrder.taxEnabled) {
    taxAmount = Math.round((taxableAmount * taxPercentage) / 100);
  }

  mergedOrder.taxAmount = taxAmount;
  mergedOrder.total = Math.max(0, subtotal - discountAmount + taxAmount + (Number(mergedOrder.deliveryFee) || 0) + (Number(mergedOrder.serviceFee) || 0));

  // Step 3: Update order record in Dexie
  await db.orders.update(orderId, mergedOrder as any);

  // Step 4: Re-apply stock deduction if status is paid
  if (mergedOrder.status === 'paid') {
    const { totalCOGS, productionWarehouseId } = await deductProductionStockForOrder(mergedOrder);
    mergedOrder.cogsAmount = totalCOGS;
    if (productionWarehouseId) {
      mergedOrder.productionWarehouseId = productionWarehouseId;
    }
  }

  triggerServerDbSync(200);
  return mergedOrder;
}

/**
 * Adjusts inventory for physical stocktaking (انبارگردانی و مغایرت‌گیری)
 */
export async function adjustWarehouseStock(params: {
  warehouseId: number;
  materialId: number;
  newQuantity: number;
  reason?: string;
  referenceId?: string;
}): Promise<void> {
  const { warehouseId, materialId, newQuantity, reason, referenceId } = params;

  await db.transaction(
    'rw',
    [db.warehouses, db.rawMaterials, db.warehouseStocks, db.stockTransactions],
    async () => {
      const wh = await db.warehouses.get(warehouseId);
      const mat = await db.rawMaterials.get(materialId);

      if (!wh || !mat) return;

      const targetQty = safeRoundStockQty(newQuantity);
      const { totalQuantity: prevQty } = await getAndConsolidateWarehouseStockRow(warehouseId, materialId);
      const diff = safeRoundStockQty(targetQty - prevQty);
      if (Math.abs(diff) <= 0.0001) return;

      await upsertConsolidatedWarehouseStock(warehouseId, materialId, targetQty);

      const unitCost = mat.weightedAveragePrice || mat.unitPrice;
      const transType: StockTransactionType = diff < 0 ? 'waste_out' : 'manual_adjust';

      await db.stockTransactions.add({
        warehouseId,
        warehouseName: wh.name,
        materialId,
        materialName: mat.name,
        unit: mat.unit,
        type: transType,
        quantityChange: diff,
        quantityBefore: prevQty,
        quantityAfter: targetQty,
        unitCost,
        totalCost: Math.abs(Math.round(diff * unitCost)),
        referenceId: referenceId || 'ADJ',
        referenceType: 'adjustment',
        description: reason || (diff < 0 ? 'کسر موجودی و ثبت ضایعات انبار' : 'تعدیل مثبت انبارگردانی'),
        date: new Date(),
        createdAt: new Date()
      });
    }
  );
}

/**
 * Atomically steps warehouse stock by a relative delta (+/-), clamping at 0, inside a rw transaction
 * so rapid UI + / - clicks never lose updates due to stale React state.
 */
export async function stepWarehouseStockDelta(params: {
  warehouseId: number;
  materialId: number;
  delta: number;
  reason?: string;
  referenceId?: string;
}): Promise<void> {
  const { warehouseId, materialId, delta, reason, referenceId } = params;
  if (!Number.isFinite(delta) || Math.abs(delta) <= 0.0001) return;

  await db.transaction(
    'rw',
    [db.warehouses, db.rawMaterials, db.warehouseStocks, db.stockTransactions],
    async () => {
      const wh = await db.warehouses.get(warehouseId);
      const mat = await db.rawMaterials.get(materialId);
      if (!wh || !mat) return;

      const { totalQuantity: prevQty } = await getAndConsolidateWarehouseStockRow(warehouseId, materialId);
      const targetQty = safeRoundStockQty(Math.max(0, prevQty + delta));
      const diff = safeRoundStockQty(targetQty - prevQty);
      if (Math.abs(diff) <= 0.0001) return;

      await upsertConsolidatedWarehouseStock(warehouseId, materialId, targetQty);

      const unitCost = mat.weightedAveragePrice || mat.unitPrice;
      const transType: StockTransactionType = diff < 0 ? 'waste_out' : 'manual_adjust';

      await db.stockTransactions.add({
        warehouseId,
        warehouseName: wh.name,
        materialId,
        materialName: mat.name,
        unit: mat.unit,
        type: transType,
        quantityChange: diff,
        quantityBefore: prevQty,
        quantityAfter: targetQty,
        unitCost,
        totalCost: Math.abs(Math.round(diff * unitCost)),
        referenceId: referenceId || 'QUICK-ADJ',
        referenceType: 'adjustment',
        description: reason || (diff < 0 ? 'کاهش سریع موجودی' : 'افزایش سریع موجودی'),
        date: new Date(),
        createdAt: new Date()
      });
    }
  );
}

/**
 * Ensures default warehouses, raw materials, initial stocks, and production recipes
 * are populated for an enterprise-ready experience out of the box.
 */
export async function ensureDefaultInventoryData(force: boolean = false): Promise<void> {
  if (!force) return;
  try {
    // 1. Ensure Warehouses
    const whCount = await db.warehouses.count();
    let centralWhId: number;
    let kitchenWhId: number;
    let coldWhId: number;
    let dryWhId: number;
    let barWhId: number;

    if (whCount === 0) {
      centralWhId = await db.warehouses.add({
        code: 'WH-01',
        name: 'انبار مرکزی (تدارکات و دپو)',
        type: 'central',
        manager: 'مهندس رضایی',
        phone: '09121112233',
        location: 'ساختمان مرکزی - طبقه منفی ۱',
        isPurchaseDefault: true,
        isProductionDefault: false,
        isActive: true,
        notes: 'انبار اصلی ورود فاکتورهای عمده خرید و توزیع بین سایر انبارها',
        createdAt: new Date()
      });

      kitchenWhId = await db.warehouses.add({
        code: 'WH-02',
        name: 'انبار خط تولید و آشپزخانه',
        type: 'kitchen_production',
        manager: 'سرآشپز حسینی',
        phone: '09123334455',
        location: 'بخش آماده‌سازی و طبخ غذا',
        isPurchaseDefault: false,
        isProductionDefault: true,
        isActive: true,
        notes: 'انبار مصرف مستقیم؛ کسر اتوماتیک مواد اولیه با صدور هر سفارش فروش از این انبار انجام می‌شود',
        createdAt: new Date()
      });

      coldWhId = await db.warehouses.add({
        code: 'WH-03',
        name: 'سردخانه مواد پروتئینی و لبنی',
        type: 'cold_storage',
        manager: 'آقای کریمی',
        phone: '09124445566',
        location: 'سردخانه زیر صفر و بالای صفر',
        isPurchaseDefault: false,
        isProductionDefault: false,
        isActive: true,
        notes: 'نگهداری گوشت، مرغ، ماهی و پنیر پیتزا در دمای کنترل شده',
        createdAt: new Date()
      });

      dryWhId = await db.warehouses.add({
        code: 'WH-04',
        name: 'انبار مواد خشک و غلات',
        type: 'dry_storage',
        manager: 'آقای ناصری',
        phone: '09125556677',
        location: 'انبار خشک مجاور آشپزخانه',
        isPurchaseDefault: false,
        isProductionDefault: false,
        isActive: true,
        notes: 'نگهداری برنج، روغن، حبوبات، ادویه‌جات و بسته‌بندی‌ها',
        createdAt: new Date()
      });

      barWhId = await db.warehouses.add({
        code: 'WH-05',
        name: 'انبار بار، نوشیدنی و کافه',
        type: 'bar',
        manager: 'آقای مرادی',
        phone: '09126667788',
        location: 'بخش بار و پیشخوان',
        isPurchaseDefault: false,
        isProductionDefault: false,
        isActive: true,
        notes: 'نگهداری انواع نوشیدنی، سیروپ و ملزومات بار',
        createdAt: new Date()
      });
    } else {
      const allWh = await db.warehouses.toArray();
      centralWhId = allWh.find(w => w.type === 'central')?.id || allWh[0].id!;
      kitchenWhId = allWh.find(w => w.isProductionDefault)?.id || allWh.find(w => w.type === 'kitchen_production')?.id || allWh[0].id!;
      coldWhId = allWh.find(w => w.type === 'cold_storage')?.id || centralWhId;
      dryWhId = allWh.find(w => w.type === 'dry_storage')?.id || centralWhId;
      barWhId = allWh.find(w => w.type === 'bar')?.id || centralWhId;
    }

    // 2. Ensure Raw Materials
    const matCount = await db.rawMaterials.count();
    if (matCount === 0) {
      const defaultMaterials: Omit<RawMaterial, 'id'>[] = [
        { code: 'RM-101', name: 'گوشت چرخ‌کرده مخلوط گوساله و گوسفند', category: 'پروتئینی', unit: 'کیلوگرم', unitPrice: 680000, weightedAveragePrice: 680000, minStockAlert: 15, createdAt: new Date() },
        { code: 'RM-102', name: 'فیله سینه مرغ تازه', category: 'پروتئینی', unit: 'کیلوگرم', unitPrice: 240000, weightedAveragePrice: 240000, minStockAlert: 20, createdAt: new Date() },
        { code: 'RM-103', name: 'پنیر پیتزا موزارلا درجه یک', category: 'لبنیات', unit: 'کیلوگرم', unitPrice: 310000, weightedAveragePrice: 310000, minStockAlert: 12, createdAt: new Date() },
        { code: 'RM-104', name: 'نان برگر کنجدی تازه', category: 'نان و غلات', unit: 'عدد', unitPrice: 12000, weightedAveragePrice: 12000, minStockAlert: 50, createdAt: new Date() },
        { code: 'RM-105', name: 'برنج طارم هاشمی معطر', category: 'برنج و غلات', unit: 'کیلوگرم', unitPrice: 185000, weightedAveragePrice: 185000, minStockAlert: 40, createdAt: new Date() },
        { code: 'RM-106', name: 'روغن سرخ‌کردنی مخصوص', category: 'روغن و چاشنی', unit: 'لیتر', unitPrice: 95000, weightedAveragePrice: 95000, minStockAlert: 25, createdAt: new Date() },
        { code: 'RM-107', name: 'سیب‌زمینی خلال منجمد نیمه‌آماده', category: 'سبزیجات و منجمد', unit: 'کیلوگرم', unitPrice: 80000, weightedAveragePrice: 80000, minStockAlert: 30, createdAt: new Date() },
        { code: 'RM-108', name: 'گوجه فرنگی تازه', category: 'سبزیجات', unit: 'کیلوگرم', unitPrice: 35000, weightedAveragePrice: 35000, minStockAlert: 15, createdAt: new Date() },
        { code: 'RM-109', name: 'خیارشور ویژه قلمی', category: 'سبزیجات و ترشی', unit: 'کیلوگرم', unitPrice: 75000, weightedAveragePrice: 75000, minStockAlert: 10, createdAt: new Date() },
        { code: 'RM-110', name: 'سس مخصوص برگر و ساندویچ', category: 'سس و چاشنی', unit: 'کیلوگرم', unitPrice: 110000, weightedAveragePrice: 110000, minStockAlert: 10, createdAt: new Date() },
        { code: 'RM-111', name: 'نوشابه قوطی ۳۳۰ سی‌سی', category: 'نوشیدنی', unit: 'عدد', unitPrice: 28000, weightedAveragePrice: 28000, minStockAlert: 80, createdAt: new Date() },
        { code: 'RM-112', name: 'دوغ سنتی محلی', category: 'نوشیدنی', unit: 'بطری', unitPrice: 22000, weightedAveragePrice: 22000, minStockAlert: 40, createdAt: new Date() },
        { code: 'RM-113', name: 'جعبه و بسته‌بندی بیرون‌بر', category: 'ملزومات بسته‌بندی', unit: 'عدد', unitPrice: 14000, weightedAveragePrice: 14000, minStockAlert: 100, createdAt: new Date() },
      ];

      const insertedMatIds: number[] = [];
      for (const mat of defaultMaterials) {
        const id = await db.rawMaterials.add(mat);
        insertedMatIds.push(id);
      }

      // Seed Initial Stocks across warehouses
      // In Cold Storage: Meat (50 kg), Chicken (40 kg), Cheese (30 kg)
      await db.warehouseStocks.bulkAdd([
        { warehouseId: coldWhId, materialId: insertedMatIds[0], quantity: 50, lastUpdated: new Date() },
        { warehouseId: coldWhId, materialId: insertedMatIds[1], quantity: 40, lastUpdated: new Date() },
        { warehouseId: coldWhId, materialId: insertedMatIds[2], quantity: 30, lastUpdated: new Date() },
      ]);

      // In Central Warehouse: Rice (120 kg), Oil (80 L), Packaging (400 pcs), Soda (250 pcs)
      await db.warehouseStocks.bulkAdd([
        { warehouseId: centralWhId, materialId: insertedMatIds[4], quantity: 120, lastUpdated: new Date() },
        { warehouseId: centralWhId, materialId: insertedMatIds[5], quantity: 80, lastUpdated: new Date() },
        { warehouseId: centralWhId, materialId: insertedMatIds[10], quantity: 250, lastUpdated: new Date() },
        { warehouseId: centralWhId, materialId: insertedMatIds[12], quantity: 400, lastUpdated: new Date() },
      ]);

      // In Kitchen / Production Warehouse (Active cooking line):
      // Meat (18 kg), Chicken (15 kg), Cheese (10 kg), Buns (80 pcs), Fries (35 kg), Tomatoes (20 kg), Pickles (12 kg), Sauce (8 kg), Packaging (80 pcs)
      await db.warehouseStocks.bulkAdd([
        { warehouseId: kitchenWhId, materialId: insertedMatIds[0], quantity: 18, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[1], quantity: 15, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[2], quantity: 10, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[3], quantity: 80, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[5], quantity: 15, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[6], quantity: 35, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[7], quantity: 20, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[8], quantity: 12, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[9], quantity: 8, lastUpdated: new Date() },
        { warehouseId: kitchenWhId, materialId: insertedMatIds[12], quantity: 80, lastUpdated: new Date() },
      ]);

      // In Bar Warehouse: Soda (60 pcs), Doogh (45 pcs)
      await db.warehouseStocks.bulkAdd([
        { warehouseId: barWhId, materialId: insertedMatIds[10], quantity: 60, lastUpdated: new Date() },
        { warehouseId: barWhId, materialId: insertedMatIds[11], quantity: 45, lastUpdated: new Date() },
      ]);

      // Initial Stock Transactions for audit trial
      const centralWh = await db.warehouses.get(centralWhId);
      const kitchenWh = await db.warehouses.get(kitchenWhId);
      const coldWh = await db.warehouses.get(coldWhId);

      await db.stockTransactions.bulkAdd([
        {
          warehouseId: coldWhId,
          warehouseName: coldWh?.name || 'سردخانه',
          materialId: insertedMatIds[0],
          materialName: 'گوشت چرخ‌کرده مخلوط گوساله و گوسفند',
          unit: 'کیلوگرم',
          type: 'purchase_in',
          quantityChange: 50,
          quantityBefore: 0,
          quantityAfter: 50,
          unitCost: 680000,
          totalCost: 34000000,
          referenceId: 'INV-1001',
          referenceType: 'expense_purchase',
          description: 'موجودی اولیه و ورود از فاکتور خرید کشتارگاه',
          date: new Date(),
          createdAt: new Date()
        },
        {
          warehouseId: kitchenWhId,
          warehouseName: kitchenWh?.name || 'انبار آشپزخانه',
          materialId: insertedMatIds[3],
          materialName: 'نان برگر کنجدی تازه',
          unit: 'عدد',
          type: 'purchase_in',
          quantityChange: 80,
          quantityBefore: 0,
          quantityAfter: 80,
          unitCost: 12000,
          totalCost: 960000,
          referenceId: 'INV-1002',
          referenceType: 'expense_purchase',
          description: 'ورود از فاکتور خرید نانوایی فانتزی',
          date: new Date(),
          createdAt: new Date()
        }
      ]);
    }

    // 3. Ensure Default Categories & Menu Items if empty, and link Production Recipes
    const catCount = await db.categories.count();
    let burgerCatId: number;
    let pizzaCatId: number;
    let drinksCatId: number;

    if (catCount === 0) {
      burgerCatId = await db.categories.add({ name: 'برگرها و ساندویچ' });
      pizzaCatId = await db.categories.add({ name: 'پیتزاها' });
      drinksCatId = await db.categories.add({ name: 'نوشیدنی‌ها' });

      // Add default menu items (100% offline, no external international image URLs)
      const burgerItemId = await db.menuItems.add({
        categoryId: burgerCatId,
        name: 'برگر کلاسیک مخصوص',
        price: 320000,
        isActive: true,
        image: '',
        description: 'گوشت گوساله تازه، نان کنجدی، پنیر گودا، گوجه فرنگی، خیارشور و سس مخصوص'
      });

      const doubleBurgerId = await db.menuItems.add({
        categoryId: burgerCatId,
        name: 'دوبل برگر با پنیر',
        price: 460000,
        isActive: true,
        image: '',
        description: 'دو لایه گوشت گوساله، پنیر گودا دوبل، نان تازه، گوجه، خیارشور و سس برگر'
      });

      const pizzaItemId = await db.menuItems.add({
        categoryId: pizzaCatId,
        name: 'پیتزا مخلوط مخصوص',
        price: 390000,
        isActive: true,
        image: '',
        description: 'پنیر موزارلا، گوشت گوساله، فیله مرغ، قارچ تازه، فلفل دلمه‌ای، سس مخصوص'
      });

      const friesItemId = await db.menuItems.add({
        categoryId: burgerCatId,
        name: 'سیب‌زمینی سرخ‌کرده',
        price: 130000,
        isActive: true,
        image: '',
        description: 'سیب‌زمینی خلال تازه سرخ‌شده با ادویه مخصوص'
      });

      const sodaItemId = await db.menuItems.add({
        categoryId: drinksCatId,
        name: 'نوشابه قوطی ۳۳۰ میل',
        price: 45000,
        isActive: true,
        image: '',
        description: 'نوشابه گازدار خنک ۳۳۰ میلی‌لیتر'
      });

      // Now create Recipes (فرمول تولید)
      const allMats = await db.rawMaterials.toArray();
      const getMat = (name: string) => allMats.find(m => m.name.includes(name));

      const meat = getMat('گوشت');
      const chicken = getMat('مرغ');
      const bun = getMat('نان');
      const cheese = getMat('پنیر');
      const tomato = getMat('گوجه');
      const pickle = getMat('خیارشور');
      const sauce = getMat('سس');
      const fries = getMat('سیب‌زمینی');
      const box = getMat('جعبه');
      const soda = getMat('نوشابه');

      // 1. Recipe for 'برگر کلاسیک مخصوص'
      if (meat && bun && cheese && tomato && pickle && sauce && box) {
        const ingredients: RecipeIngredient[] = [
          { materialId: meat.id!, materialName: meat.name, quantity: 0.18, unit: 'کیلوگرم', unitCost: meat.unitPrice, itemTotalCost: Math.round(0.18 * meat.unitPrice) },
          { materialId: bun.id!, materialName: bun.name, quantity: 1, unit: 'عدد', unitCost: bun.unitPrice, itemTotalCost: bun.unitPrice },
          { materialId: cheese.id!, materialName: cheese.name, quantity: 0.04, unit: 'کیلوگرم', unitCost: cheese.unitPrice, itemTotalCost: Math.round(0.04 * cheese.unitPrice) },
          { materialId: tomato.id!, materialName: tomato.name, quantity: 0.05, unit: 'کیلوگرم', unitCost: tomato.unitPrice, itemTotalCost: Math.round(0.05 * tomato.unitPrice) },
          { materialId: pickle.id!, materialName: pickle.name, quantity: 0.04, unit: 'کیلوگرم', unitCost: pickle.unitPrice, itemTotalCost: Math.round(0.04 * pickle.unitPrice) },
          { materialId: sauce.id!, materialName: sauce.name, quantity: 0.03, unit: 'کیلوگرم', unitCost: sauce.unitPrice, itemTotalCost: Math.round(0.03 * sauce.unitPrice) },
          { materialId: box.id!, materialName: box.name, quantity: 1, unit: 'عدد', unitCost: box.unitPrice, itemTotalCost: box.unitPrice },
        ];
        const overhead = 8000;
        const totalCost = ingredients.reduce((sum, i) => sum + i.itemTotalCost, 0) + overhead;

        await db.recipes.add({
          menuItemId: burgerItemId,
          menuItemName: 'برگر کلاسیک مخصوص',
          yieldQuantity: 1,
          ingredients,
          overheadCost: overhead,
          totalCost,
          isActive: true,
          updatedAt: new Date()
        });
      }

      // 2. Recipe for 'سیب‌زمینی سرخ‌کرده'
      if (fries && box) {
        const oil = getMat('روغن');
        const ingredients: RecipeIngredient[] = [
          { materialId: fries.id!, materialName: fries.name, quantity: 0.35, unit: 'کیلوگرم', unitCost: fries.unitPrice, itemTotalCost: Math.round(0.35 * fries.unitPrice) },
          { materialId: box.id!, materialName: box.name, quantity: 1, unit: 'عدد', unitCost: box.unitPrice, itemTotalCost: box.unitPrice },
        ];
        if (oil) {
          ingredients.push({ materialId: oil.id!, materialName: oil.name, quantity: 0.05, unit: 'لیتر', unitCost: oil.unitPrice, itemTotalCost: Math.round(0.05 * oil.unitPrice) });
        }
        const overhead = 4000;
        const totalCost = ingredients.reduce((sum, i) => sum + i.itemTotalCost, 0) + overhead;

        await db.recipes.add({
          menuItemId: friesItemId,
          menuItemName: 'سیب‌زمینی سرخ‌کرده',
          yieldQuantity: 1,
          ingredients,
          overheadCost: overhead,
          totalCost,
          isActive: true,
          updatedAt: new Date()
        });
      }

      // 3. Recipe for 'نوشابه قوطی'
      if (soda) {
        const ingredients: RecipeIngredient[] = [
          { materialId: soda.id!, materialName: soda.name, quantity: 1, unit: 'عدد', unitCost: soda.unitPrice, itemTotalCost: soda.unitPrice }
        ];
        await db.recipes.add({
          menuItemId: sodaItemId,
          menuItemName: 'نوشابه قوطی ۳۳۰ میل',
          yieldQuantity: 1,
          ingredients,
          overheadCost: 0,
          totalCost: soda.unitPrice,
          isActive: true,
          updatedAt: new Date()
        });
      }

      // 4. Recipe for 'پیتزا مخلوط مخصوص'
      if (pizzaItemId && cheese && meat && chicken && box) {
        const ingredients: RecipeIngredient[] = [
          { materialId: cheese.id!, materialName: cheese.name, quantity: 0.22, unit: 'کیلوگرم', unitCost: cheese.unitPrice, itemTotalCost: Math.round(0.22 * cheese.unitPrice) },
          { materialId: meat.id!, materialName: meat.name, quantity: 0.12, unit: 'کیلوگرم', unitCost: meat.unitPrice, itemTotalCost: Math.round(0.12 * meat.unitPrice) },
          { materialId: chicken.id!, materialName: chicken.name, quantity: 0.08, unit: 'کیلوگرم', unitCost: chicken.unitPrice, itemTotalCost: Math.round(0.08 * chicken.unitPrice) },
          { materialId: box.id!, materialName: box.name, quantity: 1, unit: 'عدد', unitCost: box.unitPrice, itemTotalCost: box.unitPrice },
        ];
        if (sauce) {
          ingredients.push({ materialId: sauce.id!, materialName: sauce.name, quantity: 0.04, unit: 'کیلوگرم', unitCost: sauce.unitPrice, itemTotalCost: Math.round(0.04 * sauce.unitPrice) });
        }
        const overhead = 15000;
        const totalCost = ingredients.reduce((sum, i) => sum + i.itemTotalCost, 0) + overhead;

        await db.recipes.add({
          menuItemId: pizzaItemId,
          menuItemName: 'پیتزا مخلوط مخصوص',
          yieldQuantity: 1,
          ingredients,
          overheadCost: overhead,
          totalCost,
          isActive: true,
          updatedAt: new Date()
        });
      }
    }

    // 4. Post-check: Guarantee EVERY menu item in db (Chicken, Meat, Kebab, Pizza, Burger, Rice, Fries) has a connected Recipe
    const allMenuItems = await db.menuItems.toArray();
    const allRecipes = await db.recipes.toArray();
    const currentMaterials = await db.rawMaterials.toArray();
    const findMat = (term: string) => currentMaterials.find(m => m.name.includes(term));

    const pCheese = findMat('پنیر');
    const pMeat = findMat('گوشت');
    const pChicken = findMat('مرغ') || findMat('جوجه');
    const pRice = findMat('برنج');
    const pBun = findMat('نان');
    const pSauce = findMat('سس');
    const pBox = findMat('جعبه');
    const pFries = findMat('سیب‌زمینی');
    const pOil = findMat('روغن');

    for (const item of allMenuItems) {
      if (!item.id) continue;
      const hasRecipe = allRecipes.some(r => r.menuItemId === item.id || r.menuItemName.trim() === item.name.trim());
      if (hasRecipe) continue;

      const itemName = item.name.trim();

      // Chicken & Joojeh Dishes
      if ((itemName.includes('مرغ') || itemName.includes('جوجه') || itemName.includes('زرشک')) && pChicken) {
        const ingredients: RecipeIngredient[] = [
          { materialId: pChicken.id!, materialName: pChicken.name, quantity: 0.22, unit: 'کیلوگرم', unitCost: pChicken.unitPrice, itemTotalCost: Math.round(0.22 * pChicken.unitPrice) },
        ];
        if (pRice && (itemName.includes('چلو') || itemName.includes('زرشک') || itemName.includes('پلو'))) {
          ingredients.push({ materialId: pRice.id!, materialName: pRice.name, quantity: 0.25, unit: 'کیلوگرم', unitCost: pRice.unitPrice, itemTotalCost: Math.round(0.25 * pRice.unitPrice) });
        }
        if (pBox) {
          ingredients.push({ materialId: pBox.id!, materialName: pBox.name, quantity: 1, unit: 'عدد', unitCost: pBox.unitPrice, itemTotalCost: pBox.unitPrice });
        }
        const overhead = 12000;
        const totalCost = ingredients.reduce((sum, i) => sum + i.itemTotalCost, 0) + overhead;

        await db.recipes.add({
          menuItemId: item.id,
          menuItemName: item.name,
          yieldQuantity: 1,
          ingredients,
          overheadCost: overhead,
          totalCost,
          isActive: true,
          updatedAt: new Date()
        });
      }

      // Meat & Kebab Dishes
      else if ((itemName.includes('کباب') || itemName.includes('گوشت') || itemName.includes('کوبیده') || itemName.includes('استیک')) && pMeat) {
        const ingredients: RecipeIngredient[] = [
          { materialId: pMeat.id!, materialName: pMeat.name, quantity: 0.18, unit: 'کیلوگرم', unitCost: pMeat.unitPrice, itemTotalCost: Math.round(0.18 * pMeat.unitPrice) },
        ];
        if (pRice && (itemName.includes('چلو') || itemName.includes('پلو'))) {
          ingredients.push({ materialId: pRice.id!, materialName: pRice.name, quantity: 0.25, unit: 'کیلوگرم', unitCost: pRice.unitPrice, itemTotalCost: Math.round(0.25 * pRice.unitPrice) });
        }
        if (pBox) {
          ingredients.push({ materialId: pBox.id!, materialName: pBox.name, quantity: 1, unit: 'عدد', unitCost: pBox.unitPrice, itemTotalCost: pBox.unitPrice });
        }
        const overhead = 15000;
        const totalCost = ingredients.reduce((sum, i) => sum + i.itemTotalCost, 0) + overhead;

        await db.recipes.add({
          menuItemId: item.id,
          menuItemName: item.name,
          yieldQuantity: 1,
          ingredients,
          overheadCost: overhead,
          totalCost,
          isActive: true,
          updatedAt: new Date()
        });
      }

      // Pizza items
      else if (itemName.includes('پیتزا') && (pCheese || pMeat)) {
        const ingredients: RecipeIngredient[] = [];
        if (pCheese) ingredients.push({ materialId: pCheese.id!, materialName: pCheese.name, quantity: 0.22, unit: 'کیلوگرم', unitCost: pCheese.unitPrice, itemTotalCost: Math.round(0.22 * pCheese.unitPrice) });
        if (pMeat) ingredients.push({ materialId: pMeat.id!, materialName: pMeat.name, quantity: 0.12, unit: 'کیلوگرم', unitCost: pMeat.unitPrice, itemTotalCost: Math.round(0.12 * pMeat.unitPrice) });
        if (pChicken) ingredients.push({ materialId: pChicken.id!, materialName: pChicken.name, quantity: 0.08, unit: 'کیلوگرم', unitCost: pChicken.unitPrice, itemTotalCost: Math.round(0.08 * pChicken.unitPrice) });
        if (pBox) ingredients.push({ materialId: pBox.id!, materialName: pBox.name, quantity: 1, unit: 'عدد', unitCost: pBox.unitPrice, itemTotalCost: pBox.unitPrice });
        
        const overhead = 15000;
        const totalCost = ingredients.reduce((sum, i) => sum + i.itemTotalCost, 0) + overhead;

        await db.recipes.add({
          menuItemId: item.id,
          menuItemName: item.name,
          yieldQuantity: 1,
          ingredients,
          overheadCost: overhead,
          totalCost,
          isActive: true,
          updatedAt: new Date()
        });
      }

      // Burger items
      else if (itemName.includes('برگر') && (pMeat || pBun)) {
        const ingredients: RecipeIngredient[] = [];
        if (pMeat) ingredients.push({ materialId: pMeat.id!, materialName: pMeat.name, quantity: 0.18, unit: 'کیلوگرم', unitCost: pMeat.unitPrice, itemTotalCost: Math.round(0.18 * pMeat.unitPrice) });
        if (pBun) ingredients.push({ materialId: pBun.id!, materialName: pBun.name, quantity: 1, unit: 'عدد', unitCost: pBun.unitPrice, itemTotalCost: pBun.unitPrice });
        if (pCheese) ingredients.push({ materialId: pCheese.id!, materialName: pCheese.name, quantity: 0.04, unit: 'کیلوگرم', unitCost: pCheese.unitPrice, itemTotalCost: Math.round(0.04 * pCheese.unitPrice) });
        if (pBox) ingredients.push({ materialId: pBox.id!, materialName: pBox.name, quantity: 1, unit: 'عدد', unitCost: pBox.unitPrice, itemTotalCost: pBox.unitPrice });
        
        const overhead = 8000;
        const totalCost = ingredients.reduce((sum, i) => sum + i.itemTotalCost, 0) + overhead;

        await db.recipes.add({
          menuItemId: item.id,
          menuItemName: item.name,
          yieldQuantity: 1,
          ingredients,
          overheadCost: overhead,
          totalCost,
          isActive: true,
          updatedAt: new Date()
        });
      }

      // Fries
      else if (itemName.includes('سیب‌زمینی') && (pFries || pBox)) {
        const ingredients: RecipeIngredient[] = [];
        if (pFries) ingredients.push({ materialId: pFries.id!, materialName: pFries.name, quantity: 0.35, unit: 'کیلوگرم', unitCost: pFries.unitPrice, itemTotalCost: Math.round(0.35 * pFries.unitPrice) });
        if (pBox) ingredients.push({ materialId: pBox.id!, materialName: pBox.name, quantity: 1, unit: 'عدد', unitCost: pBox.unitPrice, itemTotalCost: pBox.unitPrice });
        if (pOil) ingredients.push({ materialId: pOil.id!, materialName: pOil.name, quantity: 0.05, unit: 'لیتر', unitCost: pOil.unitPrice, itemTotalCost: Math.round(0.05 * pOil.unitPrice) });
        
        const overhead = 4000;
        const totalCost = ingredients.reduce((sum, i) => sum + i.itemTotalCost, 0) + overhead;

        await db.recipes.add({
          menuItemId: item.id,
          menuItemName: item.name,
          yieldQuantity: 1,
          ingredients,
          overheadCost: overhead,
          totalCost,
          isActive: true,
          updatedAt: new Date()
        });
      }
    }

    // 5. Self-Healing DB Repair: Only repair raw material unit price if it was zero or equal to a multi-quantity purchase invoice total
    const materialsToFix = await db.rawMaterials.toArray();
    for (const mat of materialsToFix) {
      if (!mat.id) continue;
      const currentPrice = mat.weightedAveragePrice || mat.unitPrice || 0;
      const expenses = await db.expenses.where('materialId').equals(mat.id).toArray();
      if (expenses.length > 0) {
        const matchingTotalExp = expenses.find(
          e => e.quantity && e.quantity > 1 && e.amount > 0 && Math.abs(currentPrice - e.amount) < 1
        );
        if (matchingTotalExp && matchingTotalExp.quantity) {
          const trueUnitPrice = Math.round(matchingTotalExp.amount / matchingTotalExp.quantity);
          await db.rawMaterials.update(mat.id, {
            unitPrice: trueUnitPrice,
            weightedAveragePrice: trueUnitPrice
          });
        }
      }
    }
  } catch (err) {
    console.error('Failed to ensure default inventory data:', err);
  }
}

/**
 * Generates an automatic sequential subscription code for Customer Club members (e.g., '1001', '1002', ...)
 */
export async function generateNextSubscriptionCode(): Promise<string> {
  try {
    const allCustomers = await db.customers.toArray();
    let maxNum = 1000;
    for (const c of allCustomers) {
      if (c.subscriptionCode) {
        const numericMatch = c.subscriptionCode.replace(/\D/g, '');
        if (numericMatch) {
          const parsed = parseInt(numericMatch, 10);
          if (!isNaN(parsed) && parsed > maxNum && parsed < 9999999) {
            maxNum = parsed;
          }
        }
      }
    }
    return String(maxNum + 1);
  } catch {
    return String(1001 + Math.floor(Math.random() * 8999));
  }
}

/**
 * Atomically converts the entire database monetary values between Toman and Rial:
 * - Toman -> Rial: multiplies all monetary fields and recorded entries by 10 (یک صفر اضافه می‌شود)
 * - Rial -> Toman: divides all monetary fields and recorded entries by 10 (یک صفر کم می‌شود)
 */
let isConvertingCurrency = false;

export async function convertSystemCurrencyUnit(
  targetUnit: 'toman' | 'rial',
  targetPosUnit?: 'toman' | 'rial'
): Promise<{
  changed: boolean;
  fromUnit: 'toman' | 'rial';
  toUnit: 'toman' | 'rial';
  fromPosUnit: 'toman' | 'rial';
  toPosUnit: 'toman' | 'rial';
}> {
  const allExistingSettings = await db.settings.toArray();
  const mergedExisting = allExistingSettings.reduce((acc, s) => ({ ...acc, ...s }), {} as AppSettings);
  const cachedUnit =
    typeof window !== 'undefined' && localStorage.getItem('arka_currency_unit') === 'rial'
      ? 'rial'
      : 'toman';
  const currentUnit: 'toman' | 'rial' = mergedExisting?.currencyUnit || cachedUnit;
  const cachedPosUnit =
    typeof window !== 'undefined' &&
    (localStorage.getItem('arka_pos_currency_unit') === 'rial' ||
      localStorage.getItem('arka_pos_currency_unit') === 'toman')
      ? (localStorage.getItem('arka_pos_currency_unit') as 'toman' | 'rial')
      : currentUnit;
  const currentPosUnit: 'toman' | 'rial' = mergedExisting?.posCurrencyUnit || cachedPosUnit || currentUnit;
  const resolvedTargetPosUnit: 'toman' | 'rial' = targetPosUnit || targetUnit;

  const accFactor =
    currentUnit === targetUnit ? 1 : targetUnit === 'rial' ? 10 : 0.1;
  const posFactor =
    currentPosUnit === resolvedTargetPosUnit ? 1 : resolvedTargetPosUnit === 'rial' ? 10 : 0.1;

  if (isConvertingCurrency || (accFactor === 1 && posFactor === 1)) {
    if (typeof window !== 'undefined' && !isConvertingCurrency) {
      localStorage.setItem('arka_currency_unit', targetUnit);
      localStorage.setItem('arka_pos_currency_unit', resolvedTargetPosUnit);
    }
    if (
      !isConvertingCurrency &&
      mergedExisting?.id &&
      (mergedExisting.currencyUnit !== targetUnit || mergedExisting.posCurrencyUnit !== resolvedTargetPosUnit)
    ) {
      await db.settings.update(mergedExisting.id, {
        currencyUnit: targetUnit,
        posCurrencyUnit: resolvedTargetPosUnit
      });
    }
    return {
      changed: false,
      fromUnit: currentUnit,
      toUnit: targetUnit,
      fromPosUnit: currentPosUnit,
      toPosUnit: resolvedTargetPosUnit
    };
  }

  isConvertingCurrency = true;

  const makeScaler = (factor: number) => ({
    scale: (val: number | undefined | null): number => {
      const num = Number(val);
      if (!num || isNaN(num)) return 0;
      if (factor === 1) return Math.round(num);
      return Math.round(num * factor);
    },
    scaleOpt: (val: number | undefined | null): number | undefined => {
      if (val === undefined || val === null) return undefined;
      const num = Number(val);
      if (!num || isNaN(num)) return 0;
      if (factor === 1) return Math.round(num);
      return Math.round(num * factor);
    },
    replaceText: (text: string | undefined): string | undefined => {
      if (!text || factor === 1) return text;
      return factor > 1 ? text.replace(/تومان/g, 'ریال') : text.replace(/ریال/g, 'تومان');
    }
  });

  const acc = makeScaler(accFactor);
  const pos = makeScaler(posFactor);

  setImportingServerData(true);
  try {
    await db.transaction(
      'rw',
      [
        db.menuItems,
        db.orders,
        db.customers,
        db.customerWalletTransactions,
        db.networkOrders,
        db.expenses,
        db.rawMaterials,
        db.warehouseTransfers,
        db.stockTransactions,
        db.recipes,
        db.employees,
        db.salaryPayments,
        db.bankAccounts,
        db.cashBoxes,
        db.cheques,
        db.financialTransactions,
        db.journalEntries,
        db.settings
      ],
      async () => {
      // 1. Menu Items (POS-scoped)
      if (posFactor !== 1) {
        const menuItems = await db.menuItems.toArray();
        if (menuItems.length > 0) {
          await db.menuItems.bulkPut(
            menuItems.map(item => ({
              ...item,
              price: pos.scale(item.price)
            }))
          );
        }
      }

      // 2. Orders (POS-scoped invoice amounts; cogsAmount is Accounting-scoped from rawMaterials)
      const orders = await db.orders.toArray();
      if (orders.length > 0) {
        await db.orders.bulkPut(
          orders.map(order => ({
            ...order,
            currencyUnit: resolvedTargetPosUnit,
            subtotal: posFactor !== 1 ? pos.scale(order.subtotal) : order.subtotal,
            discountValue:
              posFactor !== 1 && order.discountType === 'amount'
                ? pos.scale(order.discountValue)
                : order.discountValue,
            taxAmount: posFactor !== 1 ? pos.scale(order.taxAmount) : order.taxAmount,
            total: posFactor !== 1 ? pos.scale(order.total) : order.total,
            cogsAmount: accFactor !== 1 ? acc.scaleOpt(order.cogsAmount) : order.cogsAmount,
            walletAmount: posFactor !== 1 ? pos.scaleOpt(order.walletAmount) : order.walletAmount,
            cardAmount: posFactor !== 1 ? pos.scaleOpt(order.cardAmount) : order.cardAmount,
            cashAmount: posFactor !== 1 ? pos.scaleOpt(order.cashAmount) : order.cashAmount,
            deliveryFee: posFactor !== 1 ? pos.scaleOpt(order.deliveryFee) : order.deliveryFee,
            serviceFee: posFactor !== 1 ? pos.scaleOpt(order.serviceFee) : order.serviceFee,
            snappfoodDeliveryFee:
              posFactor !== 1 ? pos.scaleOpt(order.snappfoodDeliveryFee) : order.snappfoodDeliveryFee,
            items:
              posFactor !== 1 && Array.isArray(order.items)
                ? order.items.map(it => ({
                    ...it,
                    price: pos.scale(it.price)
                  }))
                : order.items || []
          }))
        );
      }

      // 3. Customers (Wallet & Credit Limits are Accounting-scoped; fixed POS default discount is POS-scoped)
      const customers = await db.customers.toArray();
      if (customers.length > 0) {
        await db.customers.bulkPut(
          customers.map((c: any) => ({
            ...c,
            walletBalance: accFactor !== 1 ? (acc.scaleOpt(c.walletBalance) ?? 0) : (c.walletBalance ?? 0),
            creditLimit: accFactor !== 1 ? acc.scaleOpt(c.creditLimit) : c.creditLimit,
            ...(c.defaultDiscountType === 'amount' && posFactor !== 1
              ? { defaultDiscountValue: pos.scale(c.defaultDiscountValue) }
              : {}),
            ...(c.balance !== undefined && accFactor !== 1 ? { balance: acc.scale(c.balance) } : {}),
            ...(c.totalSpent !== undefined && accFactor !== 1 ? { totalSpent: acc.scale(c.totalSpent) } : {})
          }))
        );
      }

      // 4. Customer Wallet Transactions (Accounting-scoped)
      if (accFactor !== 1) {
        const walletTxns = await db.customerWalletTransactions.toArray();
        if (walletTxns.length > 0) {
          await db.customerWalletTransactions.bulkPut(
            walletTxns.map((tx: any) => ({
              ...tx,
              amount: acc.scale(tx.amount),
              walletBalanceAfter: acc.scale(tx.walletBalanceAfter),
              ...(tx.balanceAfter !== undefined ? { balanceAfter: acc.scale(tx.balanceAfter) } : {}),
              description: acc.replaceText(tx.description) || tx.description
            }))
          );
        }
      }

      // 5. Network Orders (menu items/totals are POS-scoped; topupAmount is Accounting-scoped)
      const netOrders = await db.networkOrders.toArray();
      if (netOrders.length > 0) {
        await db.networkOrders.bulkPut(
          netOrders.map(no => ({
            ...no,
            subtotal: posFactor !== 1 ? pos.scale(no.subtotal) : no.subtotal,
            discountValue:
              posFactor !== 1 && no.discountType === 'amount'
                ? pos.scaleOpt(no.discountValue)
                : no.discountValue,
            discountAmount: posFactor !== 1 ? pos.scaleOpt(no.discountAmount) : no.discountAmount,
            taxAmount: posFactor !== 1 ? pos.scaleOpt(no.taxAmount) : no.taxAmount,
            total: posFactor !== 1 ? pos.scaleOpt(no.total) : no.total,
            topupAmount: accFactor !== 1 ? acc.scaleOpt(no.topupAmount) : no.topupAmount,
            notes:
              no.requestType === 'wallet_topup'
                ? acc.replaceText(no.notes)
                : pos.replaceText(no.notes),
            items:
              posFactor !== 1 && Array.isArray(no.items)
                ? no.items.map(it => ({
                    ...it,
                    price: pos.scale(it.price)
                  }))
                : no.items || []
          }))
        );
      }

      // 6–17. All Accounting, Inventory, Payroll, Banking, Cheques, Transactions, Journal Entries
      if (accFactor !== 1) {
        const expenses = await db.expenses.toArray();
        if (expenses.length > 0) {
          await db.expenses.bulkPut(
            expenses.map(ex => ({
              ...ex,
              amount: acc.scale(ex.amount),
              unitPrice: acc.scaleOpt(ex.unitPrice)
            }))
          );
        }

        const rawMaterials = await db.rawMaterials.toArray();
        if (rawMaterials.length > 0) {
          await db.rawMaterials.bulkPut(
            rawMaterials.map(rm => ({
              ...rm,
              unitPrice: acc.scale(rm.unitPrice),
              weightedAveragePrice: acc.scale(rm.weightedAveragePrice)
            }))
          );
        }

        const transfers = await db.warehouseTransfers.toArray();
        if (transfers.length > 0) {
          await db.warehouseTransfers.bulkPut(
            transfers.map(tr => ({
              ...tr,
              totalValue: acc.scale(tr.totalValue),
              items: Array.isArray(tr.items)
                ? tr.items.map(it => ({
                    ...it,
                    unitPrice: acc.scale(it.unitPrice),
                    totalAmount: acc.scale(it.totalAmount)
                  }))
                : []
            }))
          );
        }

        const stockTxns = await db.stockTransactions.toArray();
        if (stockTxns.length > 0) {
          await db.stockTransactions.bulkPut(
            stockTxns.map(st => ({
              ...st,
              unitCost: acc.scale(st.unitCost),
              totalCost: acc.scale(st.totalCost),
              description: acc.replaceText(st.description) || st.description
            }))
          );
        }

        const recipes = await db.recipes.toArray();
        if (recipes.length > 0) {
          await db.recipes.bulkPut(
            recipes.map(rc => ({
              ...rc,
              overheadCost: acc.scale(rc.overheadCost),
              totalCost: acc.scale(rc.totalCost),
              ingredients: Array.isArray(rc.ingredients)
                ? rc.ingredients.map(ing => ({
                    ...ing,
                    unitCost: acc.scale(ing.unitCost),
                    itemTotalCost: acc.scale(ing.itemTotalCost)
                  }))
                : []
            }))
          );
        }

        const employees = await db.employees.toArray();
        if (employees.length > 0) {
          await db.employees.bulkPut(
            employees.map(emp => ({
              ...emp,
              baseSalary: acc.scale(emp.baseSalary)
            }))
          );
        }

        const salaries = await db.salaryPayments.toArray();
        if (salaries.length > 0) {
          await db.salaryPayments.bulkPut(
            salaries.map(sp => ({
              ...sp,
              baseAmount: acc.scale(sp.baseAmount),
              bonusAmount: acc.scale(sp.bonusAmount),
              deductionsAmount: acc.scale(sp.deductionsAmount),
              totalPaid: acc.scale(sp.totalPaid)
            }))
          );
        }

        const banks = await db.bankAccounts.toArray();
        if (banks.length > 0) {
          await db.bankAccounts.bulkPut(
            banks.map(b => ({
              ...b,
              initialBalance: acc.scale(b.initialBalance),
              balance: acc.scale(b.balance)
            }))
          );
        }

        const cashBoxes = await db.cashBoxes.toArray();
        if (cashBoxes.length > 0) {
          await db.cashBoxes.bulkPut(
            cashBoxes.map(cb => ({
              ...cb,
              initialBalance: acc.scale(cb.initialBalance),
              balance: acc.scale(cb.balance)
            }))
          );
        }

        const cheques = await db.cheques.toArray();
        if (cheques.length > 0) {
          await db.cheques.bulkPut(
            cheques.map(ch => ({
              ...ch,
              amount: acc.scale(ch.amount)
            }))
          );
        }

        const finTxns = await db.financialTransactions.toArray();
        if (finTxns.length > 0) {
          await db.financialTransactions.bulkPut(
            finTxns.map(ft => ({
              ...ft,
              amount: acc.scale(ft.amount),
              balanceAfter: acc.scaleOpt(ft.balanceAfter),
              description: acc.replaceText(ft.description) || ft.description
            }))
          );
        }

        const journals = await db.journalEntries.toArray();
        if (journals.length > 0) {
          await db.journalEntries.bulkPut(
            journals.map(je => ({
              ...je,
              totalDebit: acc.scale(je.totalDebit),
              totalCredit: acc.scale(je.totalCredit),
              description: acc.replaceText(je.description) || je.description,
              lines: Array.isArray(je.lines)
                ? je.lines.map(ln => ({
                    ...ln,
                    debit: acc.scale(ln.debit),
                    credit: acc.scale(ln.credit),
                    description: acc.replaceText(ln.description)
                  }))
                : []
            }))
          );
        }
      }

      // 18. Ensure Settings currencyUnit & posCurrencyUnit are persisted inside the atomic transaction
      const allSettings = await db.settings.toArray();
      if (allSettings.length > 0) {
        const merged = allSettings.reduce((accObj, item) => ({ ...accObj, ...item }), {} as AppSettings);
        merged.id = 1;
        merged.currencyUnit = targetUnit;
        merged.posCurrencyUnit = resolvedTargetPosUnit;
        await db.settings.clear();
        await db.settings.put(merged);
      } else {
        await db.settings.put({
          id: 1,
          restaurantName: 'فروشگاه من',
          phone: '',
          address: '',
          website: '',
          instagram: '',
          telegram: '',
          logoUrl: '',
          taxEnabled: false,
          taxPercentage: 9,
          requireCustomerPhone: false,
          currencyUnit: targetUnit,
          posCurrencyUnit: resolvedTargetPosUnit,
          localServerPort: 3000
        });
      }
    }
  );
  } finally {
    setImportingServerData(false);
    isConvertingCurrency = false;
  }

  if (typeof window !== 'undefined') {
    localStorage.setItem('arka_currency_unit', targetUnit);
    localStorage.setItem('arka_pos_currency_unit', resolvedTargetPosUnit);
    window.dispatchEvent(
      new CustomEvent('arka_currency_changed', {
        detail: {
          unit: targetUnit,
          posUnit: resolvedTargetPosUnit,
          scaleFactor: posFactor,
          accountingScaleFactor: accFactor
        }
      })
    );
  }

  try {
    await pushFullRestoreToServer();
  } catch (err) {
    triggerServerDbSync(50);
  }

  return {
    changed: true,
    fromUnit: currentUnit,
    toUnit: targetUnit,
    fromPosUnit: currentPosUnit,
    toPosUnit: resolvedTargetPosUnit
  };
}




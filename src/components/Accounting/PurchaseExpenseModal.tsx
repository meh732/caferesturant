import React, { useState, useEffect, useRef } from 'react';
import { db, Expense, ExpenseType, recordPurchaseStock, reversePurchaseStockForExpense, upsertDirectSaleMenuLink, normalizePersianText, Warehouse, RawMaterial, BankAccount, CashBox, DEFAULT_RAW_MATERIAL_CATEGORIES } from '../../lib/db';
import { processExpensePayment, reverseExpensePayment } from '../../lib/accountingServices';
import { recordExpenseJournalEntry } from '../../lib/accountingJournalService';
import { assertFiscalYearOpenForDate } from '../../lib/fiscalYearService';
import { useLiveQuery } from 'dexie-react-hooks';
import { X, Save, ShoppingBag, Receipt, AlertCircle, Calendar, Hash, User, DollarSign, Layers, Building2, Package, Wallet, FileText, FolderPlus, Edit2, Store, CheckCircle2 } from 'lucide-react';
import { formatCurrency, getCurrencyLabel, getPosCurrencyLabel, accountingToPosAmount } from '../../lib/utils';
import { isMaterialVisibleInWarehouse } from '../../lib/warehouseVisibility';
import { acquireServerSyncHold } from '../../lib/serverSync';
import DatePicker from "react-multi-date-picker";
import persian from "react-date-object/calendars/persian";
import persian_fa from "react-date-object/locales/persian_fa";
import DateObject from "react-date-object";
import RawMaterialCategoryModal from './RawMaterialCategoryModal';

interface PurchaseExpenseModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialExpense?: Expense | null;
  defaultType?: ExpenseType;
}

const MATERIAL_CATEGORIES = [
  'مواد غذایی و پروتئینی (گوشت و مرغ)',
  'برنج، حبوبات و غلات',
  'روغن، سس و چاشنی‌ها',
  'سبزیجات و صیفی‌جات',
  'لبنیات و پنیر',
  'نان و خمیر',
  'نوشیدنی‌ها و شربت‌ها',
  'ظروف یکبار مصرف و بسته‌بندی',
  'سایر اقلام مصرفی آشپزخانه',
];

const EXPENSE_CATEGORIES = [
  'اجاره بهای محل',
  'قبوض (برق، آب، گاز، تلفن و اینترنت)',
  'تبلیغات، چاپ تراکت و بازاریابی',
  'تعمیرات، سرویس دستگاه‌ها و تجهیزات',
  'لوازم بهداشتی، نظافت و مواد شوینده',
  'ایاب و ذهاب و حمل‌ونقل کالا',
  'پیک و ارسال سفارشات',
  'مالیات، عوارض و بیمه اداری',
  'سایر هزینه‌های متفرقه جاری',
];

const COMMON_UNITS = ['کیلوگرم', 'عدد', 'بسته', 'کارتن', 'لیتر', 'گرم', 'حلب', 'گونی'];

export default function PurchaseExpenseModal({
  isOpen,
  onClose,
  initialExpense,
  defaultType = 'material',
}: PurchaseExpenseModalProps) {
  const existingExpenses = useLiveQuery(() => db.expenses.toArray()) || [];
  const warehouses = useLiveQuery(() => db.warehouses.filter(w => w.isActive).toArray()) || [];
  const rawMaterials = useLiveQuery(() => db.rawMaterials.toArray()) || [];
  const bankAccounts = useLiveQuery(() => db.bankAccounts.filter(b => b.isActive).toArray()) || [];
  const cashBoxes = useLiveQuery(() => db.cashBoxes.filter(c => c.isActive).toArray()) || [];
  const menuCategories = useLiveQuery(
    () => db.categories.toArray().then(cats => cats.sort((a, b) => (a.order ?? a.id ?? 0) - (b.order ?? b.id ?? 0))),
    []
  ) || [];
  const menuItems = useLiveQuery(() => db.menuItems.toArray(), []) || [];
  const dbMaterialCategories = useLiveQuery(
    () => db.rawMaterialCategories.toArray().then(cats => cats.sort((a, b) => (a.order ?? a.id ?? 0) - (b.order ?? b.id ?? 0))),
    []
  ) || [];

  const materialCategoriesList = dbMaterialCategories.length > 0
    ? dbMaterialCategories.map(c => c.name)
    : DEFAULT_RAW_MATERIAL_CATEGORIES.map(c => c.name);

  // Unique suppliers from past records for autocomplete
  const knownSuppliers = Array.from(
    new Set(existingExpenses.map(e => e.supplierOrPerson?.trim()).filter(Boolean))
  );

  const [type, setType] = useState<ExpenseType>(defaultType);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState(materialCategoriesList[0] || MATERIAL_CATEGORIES[0]);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [amount, setAmount] = useState<number>(0);
  const [quantity, setQuantity] = useState<number | undefined>(undefined);
  const [unit, setUnit] = useState('کیلوگرم');
  const [unitPrice, setUnitPrice] = useState<number | undefined>(undefined);
  const [supplierOrPerson, setSupplierOrPerson] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'credit' | 'cheque'>('card');
  const [bankAccountId, setBankAccountId] = useState<number | undefined>(undefined);
  const [cashBoxId, setCashBoxId] = useState<number | undefined>(undefined);
  const [chequeNumber, setChequeNumber] = useState('');
  const [chequeSayad, setChequeSayad] = useState('');
  const [chequeDueDateObj, setChequeDueDateObj] = useState<DateObject>(new DateObject({ calendar: persian }).add(30, 'days'));
  const [status, setStatus] = useState<'paid' | 'pending'>('paid');
  const [dateObj, setDateObj] = useState<DateObject>(new DateObject({ calendar: persian }));
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [note, setNote] = useState('');
  const [warehouseId, setWarehouseId] = useState<number | undefined>(undefined);
  const [materialId, setMaterialId] = useState<number | undefined>(undefined);
  const [publishToDirectMenu, setPublishToDirectMenu] = useState(false);
  const [directMenuCategoryId, setDirectMenuCategoryId] = useState<number | undefined>(undefined);
  const [directMenuPrice, setDirectMenuPrice] = useState<number | undefined>(undefined);
  const [directSaleQty, setDirectSaleQty] = useState<number>(1);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const lastSessionKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    return acquireServerSyncHold('purchase_expense_modal');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      lastSessionKeyRef.current = null;
      setIsSubmitting(false);
      return;
    }
    const sessionKey = initialExpense?.id ? `edit:${initialExpense.id}` : `new:${defaultType}`;
    if (lastSessionKeyRef.current === sessionKey) {
      return;
    }
    lastSessionKeyRef.current = sessionKey;

    if (initialExpense) {
      setType(initialExpense.type);
      setTitle(initialExpense.title);
      setCategory(initialExpense.category);
      setAmount(initialExpense.amount);
      setQuantity(initialExpense.quantity);
      setUnit(initialExpense.unit || 'کیلوگرم');
      setUnitPrice(initialExpense.unitPrice);
      setSupplierOrPerson(initialExpense.supplierOrPerson || '');
      setPaymentMethod(initialExpense.paymentMethod);
      setBankAccountId(initialExpense.bankAccountId);
      setCashBoxId(initialExpense.cashBoxId);
      setChequeNumber(initialExpense.chequeNumber || '');
      setChequeSayad(initialExpense.chequeSayad || '');
      if (initialExpense.chequeDueDate) {
        setChequeDueDateObj(new DateObject({ date: new Date(initialExpense.chequeDueDate), calendar: persian }));
      }
      setStatus(initialExpense.status);
      setDateObj(new DateObject({ date: new Date(initialExpense.date), calendar: persian }));
      setInvoiceNumber(initialExpense.invoiceNumber || '');
      setNote(initialExpense.note || '');
      setWarehouseId(initialExpense.warehouseId);
      setMaterialId(initialExpense.materialId);
      setPublishToDirectMenu(false);
      setDirectMenuCategoryId(menuCategories[0]?.id);
      setDirectMenuPrice(undefined);
      setDirectSaleQty(1);
    } else {
      setType(defaultType);
      setTitle('');
      setCategory(defaultType === 'material' ? MATERIAL_CATEGORIES[0] : EXPENSE_CATEGORIES[0]);
      setAmount(0);
      setQuantity(undefined);
      setUnit('کیلوگرم');
      setUnitPrice(undefined);
      setSupplierOrPerson('');
      setPaymentMethod('card');
      setBankAccountId(bankAccounts[0]?.id);
      setCashBoxId(cashBoxes[0]?.id);
      setChequeNumber('');
      setChequeSayad('');
      setChequeDueDateObj(new DateObject({ calendar: persian }).add(30, 'days'));
      setStatus('paid');
      setDateObj(new DateObject({ calendar: persian }));
      setInvoiceNumber('');
      setNote('');
      setMaterialId(undefined);
      setPublishToDirectMenu(false);
      setDirectMenuCategoryId(menuCategories[0]?.id);
      setDirectMenuPrice(undefined);
      setDirectSaleQty(1);
      if (warehouses.length > 0) {
        const defaultWh = warehouses.find(w => w.isPurchaseDefault) || warehouses[0];
        setWarehouseId(defaultWh.id);
      }
    }
    setError(null);
  }, [initialExpense, defaultType, isOpen, warehouses.length, bankAccounts.length, cashBoxes.length, menuCategories.length]);

  // When type toggles, switch default category
  const handleTypeChange = (newType: ExpenseType) => {
    setType(newType);
    if (newType === 'material') {
      if (!materialCategoriesList.includes(category)) setCategory(materialCategoriesList[0]);
      if (!warehouseId && warehouses.length > 0) {
        const defaultWh = warehouses.find(w => w.isPurchaseDefault) || warehouses[0];
        setWarehouseId(defaultWh.id);
      }
    } else {
      if (!EXPENSE_CATEGORIES.includes(category)) setCategory(EXPENSE_CATEGORIES[0]);
    }
  };

  // Quick select an existing raw material from catalog
  const handleSelectRawMaterial = (matId: number) => {
    const mat = rawMaterials.find(m => m.id === matId);
    if (mat) {
      setMaterialId(mat.id);
      setTitle(mat.name);
      setCategory(mat.category);
      setUnit(mat.unit);
      if (mat.unitPrice && (!unitPrice || unitPrice === 0)) {
        setUnitPrice(mat.unitPrice);
        if (quantity) {
          setAmount(Math.round(quantity * mat.unitPrice));
        }
      }
    }
  };

  // Auto-calc unit price or amount
  const handleQuantityChange = (q: number | undefined) => {
    setQuantity(q);
    if (q && q > 0 && unitPrice && unitPrice > 0) {
      setAmount(Math.round(q * unitPrice));
    } else if (q && q > 0 && amount && amount > 0) {
      setUnitPrice(Math.round(amount / q));
    }
  };

  const handleUnitPriceChange = (up: number | undefined) => {
    setUnitPrice(up);
    if (quantity && quantity > 0 && up && up > 0) {
      setAmount(Math.round(quantity * up));
    }
  };

  const handleAmountChange = (amt: number) => {
    setAmount(amt);
    if (amt > 0 && quantity && quantity > 0) {
      setUnitPrice(Math.round(amt / quantity));
    }
  };

  const linkedExistingMenuItem = React.useMemo(() => {
    const cleanTitle = normalizePersianText(title);
    return (
      menuItems.find(
        m => materialId && m.saleMode === 'direct' && Number(m.linkedMaterialId) === Number(materialId)
      ) ||
      (cleanTitle
        ? menuItems.find(m => normalizePersianText(m.name) === cleanTitle)
        : undefined)
    );
  }, [menuItems, materialId, title]);

  const handleToggleDirectMenu = (checked: boolean) => {
    setPublishToDirectMenu(checked);
    if (checked) {
      if (linkedExistingMenuItem) {
        setDirectMenuCategoryId(linkedExistingMenuItem.categoryId || menuCategories[0]?.id);
        setDirectMenuPrice(linkedExistingMenuItem.price);
        setDirectSaleQty(linkedExistingMenuItem.directSaleQuantity || 1);
      } else {
        if (!directMenuCategoryId && menuCategories[0]?.id) {
          setDirectMenuCategoryId(menuCategories[0].id);
        }
        if (directMenuPrice === undefined && unitPrice && unitPrice > 0) {
          setDirectMenuPrice(accountingToPosAmount(unitPrice));
        }
      }
    }
  };

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError(null);

    if (!title.trim()) {
      setError('لطفا عنوان خرید یا هزینه را وارد کنید.');
      return;
    }

    if (!amount || amount <= 0) {
      setError('لطفا مبلغ معتبر وارد کنید.');
      return;
    }

    const numAmount = Number(amount) || 0;
    const numQty = quantity ? Number(quantity) : 0;

    if (type === 'material' && publishToDirectMenu) {
      if (menuCategories.length === 0 || !directMenuCategoryId) {
        setError('برای عرضه مستقیم کالا در منوی صندوق، ابتدا حداقل یک گروه منو در بخش مدیریت منو تعریف و انتخاب کنید.');
        return;
      }
      if (directMenuPrice === undefined || Number.isNaN(Number(directMenuPrice)) || Number(directMenuPrice) < 0) {
        setError('لطفاً قیمت فروش معتبر برای نمایش در منوی صندوق وارد کنید.');
        return;
      }
      if (!warehouseId || (numQty <= 0 && !materialId)) {
        setError('برای اتصال فروش مستقیم انبار، انبار مقصد و مقدار یا کالا را مشخص کنید.');
        return;
      }
    }

    const selectedWh = warehouses.find(w => w.id === warehouseId);

    let computedUnitPrice: number | undefined = unitPrice ? Number(unitPrice) : undefined;
    if (type === 'material' && numQty > 0 && numAmount > 0) {
      if (!computedUnitPrice || (numQty > 1 && Math.abs(computedUnitPrice - numAmount) < 1)) {
        computedUnitPrice = Math.round(numAmount / numQty);
      }
    }

    const selectedBank = bankAccounts.find(b => b.id === bankAccountId);
    const selectedCash = cashBoxes.find(c => c.id === cashBoxId);

    const expenseData: Expense = {
      title: title.trim(),
      type,
      category,
      amount: numAmount,
      quantity: numQty > 0 ? numQty : undefined,
      unit: type === 'material' ? unit : undefined,
      unitPrice: computedUnitPrice,
      supplierOrPerson: supplierOrPerson.trim() || 'فروشنده عمومی',
      paymentMethod,
      bankAccountId: paymentMethod === 'card' ? bankAccountId : undefined,
      bankAccountName: paymentMethod === 'card' ? selectedBank?.bankName : undefined,
      cashBoxId: paymentMethod === 'cash' ? cashBoxId : undefined,
      cashBoxName: paymentMethod === 'cash' ? selectedCash?.name : undefined,
      chequeNumber: paymentMethod === 'cheque' ? chequeNumber.trim() : undefined,
      chequeSayad: paymentMethod === 'cheque' ? chequeSayad.trim() : undefined,
      chequeDueDate: paymentMethod === 'cheque' && chequeDueDateObj ? chequeDueDateObj.toDate() : undefined,
      status,
      date: dateObj ? dateObj.toDate() : new Date(),
      invoiceNumber: invoiceNumber.trim() || undefined,
      note: note.trim() || undefined,
      warehouseId: type === 'material' ? warehouseId : undefined,
      warehouseName: type === 'material' ? selectedWh?.name : undefined,
      materialId: type === 'material' ? materialId : undefined,
      createdAt: initialExpense?.createdAt || new Date(),
    };

    setIsSubmitting(true);
    try {
      if (initialExpense?.date) {
        await assertFiscalYearOpenForDate(initialExpense.date, 'ویرایش فاکتور خرید/هزینه');
      }
      await assertFiscalYearOpenForDate(expenseData.date, initialExpense?.id ? 'ویرایش فاکتور خرید/هزینه' : 'ثبت فاکتور خرید/هزینه');

      let savedExpenseId: number;
      if (initialExpense?.id) {
        // Reverse previous financial and inventory impacts before updating
        await reverseExpensePayment(initialExpense.id);
        await reversePurchaseStockForExpense(initialExpense);
        await db.expenses.update(initialExpense.id, expenseData);
        savedExpenseId = initialExpense.id;
      } else {
        savedExpenseId = await db.expenses.add(expenseData);
      }

      // Record financial impact if not previously paid or if new
      if (status === 'paid' || paymentMethod === 'cheque') {
        await processExpensePayment({ ...expenseData, id: savedExpenseId });
      }

      // Record double-entry accounting journal voucher
      try {
        await recordExpenseJournalEntry({ ...expenseData, id: savedExpenseId });
      } catch (journalErr) {
        console.error('Failed to record expense journal voucher:', journalErr);
      }

      // If it's a raw material purchase and a warehouse is selected:
      let resolvedMaterialId = materialId;
      let resolvedWarehouseId = warehouseId;
      if (type === 'material' && warehouseId && numQty > 0) {
        const purchaseResult = await recordPurchaseStock({
          expenseId: savedExpenseId,
          invoiceNumber: invoiceNumber.trim(),
          warehouseId,
          materialId,
          materialName: title.trim(),
          category,
          quantity: numQty,
          unit,
          unitPrice: computedUnitPrice || Math.round(numAmount / numQty),
          totalAmount: numAmount,
          date: dateObj ? dateObj.toDate() : new Date(),
          supplierName: supplierOrPerson.trim() || 'فروشنده'
        });
        if (purchaseResult?.materialId) {
          resolvedMaterialId = purchaseResult.materialId;
          resolvedWarehouseId = purchaseResult.warehouseId;
        }
      }

      if (type === 'material' && publishToDirectMenu && resolvedMaterialId && directMenuCategoryId) {
        await upsertDirectSaleMenuLink({
          materialId: resolvedMaterialId,
          materialName: title.trim(),
          price: Number(directMenuPrice) || 0,
          categoryId: Number(directMenuCategoryId),
          unit,
          warehouseId: resolvedWarehouseId,
          directSaleQuantity: Number(directSaleQty) > 0 ? Number(directSaleQty) : 1,
          existingMenuItemId: linkedExistingMenuItem?.id,
        });
      }

      onClose();
    } catch (err: any) {
      console.error(err);
      setError(err?.message || 'خطا در ذخیره‌سازی داده‌ها.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-2.5 sm:p-6 bg-slate-900/60 backdrop-blur-xs overflow-hidden" dir="rtl">
      <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[88dvh] sm:max-h-[90dvh] flex flex-col p-5 sm:p-7 shadow-2xl border border-slate-100 relative overflow-hidden">
        <button
          onClick={onClose}
          className="absolute left-5 top-5 p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors z-10 cursor-pointer"
        >
          <X size={20} />
        </button>

        <div className="flex items-center gap-3 mb-4 shrink-0">
          <div className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
            type === 'material' ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'
          }`}>
            {type === 'material' ? <ShoppingBag size={22} /> : <Receipt size={22} />}
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-800">
              {initialExpense?.id ? 'ویرایش ثبت مالی' : 'ثبت خرید یا هزینه جدید'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              ثبت خرید مواد اولیه یا هزینه‌های جاری با اثرگذاری آنی در گزارشات و سود و زیان
            </p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto pl-1 -ml-1">
        {/* Type Selection (Tabs) */}
        <div className="flex p-1 bg-slate-100 rounded-2xl mb-3">
          <button
            type="button"
            onClick={() => handleTypeChange('material')}
            className={`flex-1 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-2 cursor-pointer ${
              type === 'material'
                ? 'bg-white text-amber-800 shadow-sm'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <ShoppingBag size={16} />
            <span>خرید مواد اولیه و ملزومات (ورود به انبار)</span>
          </button>

          <button
            type="button"
            onClick={() => handleTypeChange('general_expense')}
            className={`flex-1 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-2 cursor-pointer ${
              type === 'general_expense'
                ? 'bg-white text-rose-800 shadow-sm'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Receipt size={16} />
            <span>هزینه جاری / اداری (قبض، اجاره، پیک و...)</span>
          </button>
        </div>

        {/* Plain-Language Accounting Tip */}
        <div className={`mb-5 p-3 rounded-xl border text-xs leading-relaxed ${
          type === 'material'
            ? 'bg-amber-50/60 border-amber-200/80 text-amber-900'
            : 'bg-rose-50/60 border-rose-200/80 text-rose-900'
        }`}>
          {type === 'material' ? (
            <span>
              <strong>نکته ساده حسابداری:</strong> با انتخاب این گزینه، کالای خریداری‌شده (مثل گوشت، پنیر یا نوشابه) مستقیم به <strong>موجودی انبار</strong> شما اضافه می‌شود و سند حسابداری آن خودکار صادر می‌گردد.
            </span>
          ) : (
            <span>
              <strong>نکته ساده حسابداری:</strong> هزینه‌هایی مثل اجاره، قبض برق و گاز، پیک یا تعمیرات که وارد انبار نمی‌شوند را در این بخش ثبت کنید تا مستقیم در محاسبه <strong>سود خالص</strong> لحاظ شوند.
            </span>
          )}
        </div>

        {error && (
          <div className="mb-4 p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Warehouse Selection for Raw Materials */}
          {type === 'material' && (
            <div className="p-3.5 bg-amber-50/70 rounded-2xl border border-amber-200/80 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
                  <Building2 size={16} className="text-amber-700" />
                  <span>انبار مقصد ورودی کالا (کالا در کدام انبار دپو و ثبت شود؟) *</span>
                </label>
                <span className="text-[10px] sm:text-[11px] text-amber-800 font-bold bg-amber-200/60 px-2 py-0.5 rounded-full">
                  افزایش آنی موجودی زنده
                </span>
              </div>
              <select
                value={warehouseId || ''}
                onChange={e => setWarehouseId(Number(e.target.value))}
                className="w-full px-3 py-2.5 rounded-xl border border-amber-300 bg-white font-bold text-xs sm:text-sm text-slate-800 outline-none"
                required
              >
                {warehouses.map(w => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.code}) {w.isProductionDefault ? '★ انبار خط تولید/آشپزخانه' : w.isPurchaseDefault ? '★ انبار پیش‌فرض خرید' : ''}
                  </option>
                ))}
              </select>

              {/* Quick Select from existing catalog if any */}
              {rawMaterials.length > 0 && !initialExpense && (
                <div className="pt-1.5 flex items-center gap-2 overflow-x-auto text-xs text-amber-900">
                  <span className="text-[11px] font-bold text-amber-800 shrink-0">انتخاب سریع از کاتالوگ:</span>
                  <select
                    value={materialId || ''}
                    onChange={e => {
                      if (e.target.value) handleSelectRawMaterial(Number(e.target.value));
                    }}
                    className="px-2 py-1 rounded-lg border border-amber-200 bg-white/90 text-xs outline-none"
                  >
                    <option value="">-- انتخاب از اقلام مجاز در این انبار --</option>
                    {rawMaterials
                      .filter(m => isMaterialVisibleInWarehouse(m, warehouseId))
                      .map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.code} - {m.unit})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Row 1: Title and Category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                {type === 'material' ? 'عنوان کالا یا خرید مواد اولیه *' : 'شرح هزینه جاری *'}
              </label>
              <input
                type="text"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder={type === 'material' ? 'مثال: گوشت گوساله سردست، برنج طارم' : 'مثال: قبض برق، اجاره مغازه، تبلیغات اینستاگرام'}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-sm transition-all"
                required
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-slate-700">دسته‌بندی</label>
                {type === 'material' && (
                  <button
                    type="button"
                    onClick={() => setIsCategoryModalOpen(true)}
                    className="text-[11px] font-bold text-amber-600 hover:text-amber-700 flex items-center gap-1 hover:underline cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>مدیریت دسته‌ها</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  value={category}
                  onChange={e => setCategory(e.target.value)}
                  className="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs sm:text-sm transition-all"
                >
                  {(type === 'material' ? materialCategoriesList : EXPENSE_CATEGORIES).map(cat => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                {type === 'material' && (
                  <button
                    type="button"
                    onClick={() => setIsCategoryModalOpen(true)}
                    title="ویرایش، افزودن یا حذف دسته‌بندی‌ها"
                    className="p-2.5 rounded-xl border border-slate-200 bg-slate-100 hover:bg-amber-50 hover:text-amber-600 text-slate-600 transition-colors cursor-pointer shrink-0"
                  >
                    <Edit2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Row 2 (For Raw Materials): Quantity, Unit, Unit Price */}
          {type === 'material' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-amber-50/50 rounded-2xl border border-amber-200/60">
              <div>
                <label className="block text-[11px] font-bold text-amber-900 mb-1">مقدار یا تعداد</label>
                <input
                  type="number"
                  step="any"
                  value={quantity !== undefined ? quantity : ''}
                  onChange={e => handleQuantityChange(e.target.value ? parseFloat(e.target.value) : undefined)}
                  placeholder="مثال: 15"
                  className="w-full px-3 py-2 rounded-xl border border-amber-200 bg-white text-sm outline-none"
                  dir="ltr"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-amber-900 mb-1">واحد اندازه‌گیری</label>
                <select
                  value={unit}
                  onChange={e => setUnit(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-amber-200 bg-white text-xs outline-none"
                >
                  {COMMON_UNITS.map(u => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-amber-900 mb-1">قیمت هر واحد ({getCurrencyLabel()})</label>
                <input
                  type="number"
                  value={unitPrice !== undefined ? unitPrice : ''}
                  onChange={e => handleUnitPriceChange(e.target.value ? parseFloat(e.target.value) : undefined)}
                  placeholder="مثال: 550000"
                  className="w-full px-3 py-2 rounded-xl border border-amber-200 bg-white text-sm outline-none"
                  dir="ltr"
                />
              </div>
            </div>
          )}

          {/* Optional Direct Buy & Sell POS Menu Link */}
          {type === 'material' && (
            <div className="p-3.5 rounded-2xl border border-teal-200/80 bg-teal-50/50 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <label className="flex items-center gap-2.5 cursor-pointer select-none min-h-[36px]">
                  <input
                    type="checkbox"
                    checked={publishToDirectMenu}
                    onChange={e => handleToggleDirectMenu(e.target.checked)}
                    className="w-4 h-4 rounded border-teal-400 text-teal-600 focus:ring-teal-500 cursor-pointer shrink-0"
                  />
                  <span className="text-xs font-bold text-teal-950 flex items-center gap-1.5">
                    <Store size={15} className="text-teal-700 shrink-0" />
                    <span>فروش مستقیم همین کالا در منوی صندوق (بدون نیاز به فرمول ساخت)</span>
                  </span>
                </label>

                {linkedExistingMenuItem?.saleMode === 'direct' && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2.5 py-1 rounded-full bg-teal-100 text-teal-800 border border-teal-200 w-max">
                    <CheckCircle2 size={12} />
                    <span>متصل به «{linkedExistingMenuItem.name}» در منو</span>
                  </span>
                )}
              </div>

              {publishToDirectMenu && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-bold text-teal-900 mb-1">گروه در منوی صندوق *</label>
                    <select
                      value={directMenuCategoryId || ''}
                      onChange={e => setDirectMenuCategoryId(e.target.value ? Number(e.target.value) : undefined)}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-teal-200 bg-white text-xs font-bold text-slate-800 outline-none"
                    >
                      {menuCategories.length === 0 ? (
                        <option value="">-- ابتدا گروه منو بسازید --</option>
                      ) : (
                        menuCategories.map(cat => (
                          <option key={cat.id} value={cat.id}>
                            {cat.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-teal-900 mb-1">
                      قیمت فروش در منو ({getPosCurrencyLabel()}) *
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={directMenuPrice !== undefined ? directMenuPrice : ''}
                      onChange={e => setDirectMenuPrice(e.target.value !== '' ? parseFloat(e.target.value) : undefined)}
                      placeholder="مثلاً 45000"
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-teal-200 bg-white text-sm font-bold outline-none"
                      dir="ltr"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-teal-900 mb-1">
                      مقدار کسر در هر فروش ({unit})
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0.0001"
                      value={directSaleQty}
                      onChange={e => setDirectSaleQty(Math.max(0.0001, parseFloat(e.target.value) || 1))}
                      className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-teal-200 bg-white text-sm font-bold outline-none"
                      dir="ltr"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Row 3: Total Amount & Payment Method */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">مبلغ کل فاکتور ({getCurrencyLabel()}) *</label>
              <div className="relative">
                <input
                  type="number"
                  value={amount || ''}
                  onChange={e => handleAmountChange(parseFloat(e.target.value) || 0)}
                  placeholder={`مبلغ به ${getCurrencyLabel()}`}
                  className="w-full pl-4 pr-10 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-base font-bold text-slate-800 transition-all"
                  dir="ltr"
                  required
                />
                <DollarSign size={18} className="absolute right-3 top-3 text-slate-400" />
              </div>
              {amount > 0 && (
                <p className="text-[11px] text-teal-600 font-bold mt-1">
                  معادل: {formatCurrency(amount)}
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">روش پرداخت</label>
              <select
                value={paymentMethod}
                onChange={e => setPaymentMethod(e.target.value as any)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs sm:text-sm font-semibold"
              >
                <option value="card">💳 کارتخوان / واریز بانکی / کارت به کارت</option>
                <option value="cash">💵 نقدی (از صندوق)</option>
                <option value="cheque">📑 چک بانکی صیادی</option>
                <option value="credit">🤝 نسیه / اعتباری (بدهی به طرف‌حساب)</option>
              </select>
            </div>
          </div>

          {/* Conditional Bank / CashBox / Cheque Selector */}
          {paymentMethod === 'card' && (
            <div className="p-3 bg-blue-50/60 rounded-2xl border border-blue-100">
              <label className="block text-xs font-bold text-blue-900 mb-1">
                حساب بانکی پرداخت‌کننده *
              </label>
              <select
                value={bankAccountId || ''}
                onChange={e => setBankAccountId(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl border border-blue-200 bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs font-semibold"
                required
              >
                {bankAccounts.map(b => (
                  <option key={b.id} value={b.id}>
                    {b.bankName} ({b.accountHolder}) - موجودی: {formatCurrency(b.balance)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {paymentMethod === 'cash' && (
            <div className="p-3 bg-emerald-50/60 rounded-2xl border border-emerald-100">
              <label className="block text-xs font-bold text-emerald-900 mb-1">
                صندوق نقدی پرداخت‌کننده *
              </label>
              <select
                value={cashBoxId || ''}
                onChange={e => setCashBoxId(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-xl border border-emerald-200 bg-white focus:ring-2 focus:ring-emerald-500 outline-none text-xs font-semibold"
                required
              >
                {cashBoxes.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.cashierName}) - موجودی: {formatCurrency(c.balance)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {paymentMethod === 'cheque' && (
            <div className="p-3.5 bg-amber-50/70 rounded-2xl border border-amber-200 space-y-3">
              <div className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                <FileText size={15} />
                <span>مشخصات چک صیادی پرداختی</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-bold text-amber-800 mb-1">شماره سریال چک *</label>
                  <input
                    type="text"
                    value={chequeNumber}
                    onChange={e => setChequeNumber(e.target.value)}
                    placeholder="مثال: 490182"
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-mono font-bold"
                    dir="ltr"
                    required
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-amber-800 mb-1">شناسه صیادی (۱۶ رقم)</label>
                  <input
                    type="text"
                    value={chequeSayad}
                    onChange={e => setChequeSayad(e.target.value.replace(/\D/g, '').slice(0, 16))}
                    placeholder="شناسه ۱۶ رقمی"
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-mono"
                    dir="ltr"
                    maxLength={16}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-amber-800 mb-1">تاریخ سررسید چک *</label>
                  <DatePicker
                    value={chequeDueDateObj}
                    onChange={setChequeDueDateObj as any}
                    calendar={persian}
                    locale={persian_fa}
                    calendarPosition="bottom-right"
                    inputClass="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-bold"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-amber-800 mb-1">حساب بانکی متصل به دسته چک</label>
                <select
                  value={bankAccountId || ''}
                  onChange={e => setBankAccountId(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-medium"
                >
                  {bankAccounts.map(b => (
                    <option key={b.id} value={b.id}>
                      {b.bankName} ({b.accountHolder}) - موجودی: {formatCurrency(b.balance)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {/* Row 4: Supplier/Person & Status */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                طرف‌حساب / تامین‌کننده / شخص
              </label>
              <div className="relative">
                <input
                  type="text"
                  list="knownSuppliersList"
                  value={supplierOrPerson}
                  onChange={e => setSupplierOrPerson(e.target.value)}
                  placeholder="مثال: قصابی برادران، لبنیات میهن، اداره برق"
                  className="w-full pl-4 pr-10 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-sm transition-all"
                />
                <User size={18} className="absolute right-3 top-3 text-slate-400" />
                <datalist id="knownSuppliersList">
                  {knownSuppliers.map(s => (
                    <option key={s} value={s} />
                  ))}
                </datalist>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">وضعیت تسویه</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setStatus('paid')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    status === 'paid'
                      ? 'bg-teal-50 text-teal-700 border-teal-300 ring-2 ring-teal-500/20'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  ✓ پرداخت شده / تسویه
                </button>
                <button
                  type="button"
                  onClick={() => setStatus('pending')}
                  className={`py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    status === 'pending'
                      ? 'bg-amber-50 text-amber-700 border-amber-300 ring-2 ring-amber-500/20'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  ⏳ نسیه / در انتظار پرداخت
                </button>
              </div>
            </div>
          </div>

          {/* Row 5: Date & Invoice Number */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">تاریخ ثبت فاکتور (شمسی)</label>
              <div className="w-full">
                <DatePicker
                  value={dateObj}
                  onChange={(d: any) => setDateObj(d)}
                  calendar={persian}
                  locale={persian_fa}
                  calendarPosition="bottom-right"
                  inputClass="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-sm outline-none"
                  containerClassName="w-full"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">شماره فاکتور / پیگیری (اختیاری)</label>
              <div className="relative">
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={e => setInvoiceNumber(e.target.value)}
                  placeholder="مثال: ف-1405"
                  className="w-full pl-4 pr-10 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-sm transition-all"
                  dir="ltr"
                />
                <Hash size={18} className="absolute right-3 top-3 text-slate-400" />
              </div>
            </div>
          </div>

          {/* Note */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">یادداشت و توضیحات (اختیاری)</label>
            <textarea
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder="توضیحات تکمیلی پیرامون این خرید یا هزینه..."
              rows={2}
              className="w-full px-4 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-sm outline-none transition-all resize-none"
            />
          </div>

          {/* Actions */}
          <div className="pt-3 mt-2 flex items-center justify-end gap-3 border-t border-slate-100 sticky bottom-0 bg-white pb-1 z-10">
            <button
              type="button"
              onClick={onClose}
              className="py-2.5 px-4 rounded-xl text-slate-600 hover:bg-slate-100 font-bold text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="py-2.5 px-6 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs shadow-md shadow-blue-500/20 flex items-center gap-2 cursor-pointer"
            >
              <Save size={16} />
              <span>{isSubmitting ? 'در حال ثبت...' : (initialExpense?.id ? 'بروزرسانی اطلاعات' : 'ثبت فاکتور')}</span>
            </button>
          </div>
        </form>
        </div>
      </div>

      {/* Category Manager Modal */}
      <RawMaterialCategoryModal
        isOpen={isCategoryModalOpen}
        onClose={() => setIsCategoryModalOpen(false)}
        onSelectCategory={(catName) => setCategory(catName)}
      />
    </div>
  );
}

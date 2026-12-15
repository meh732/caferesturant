import React, { useState, useEffect, useRef } from 'react';
import { db, RawMaterial, Warehouse, adjustWarehouseStock, DEFAULT_RAW_MATERIAL_CATEGORIES, ensureDefaultRawMaterialCategories, upsertDirectSaleMenuLink, normalizePersianText } from '../../lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { X, Package, Save, AlertCircle, DollarSign, FolderPlus, Edit2, Plus, Minus, Trash2, Building2, Check, EyeOff, Store } from 'lucide-react';
import { formatCurrency, getCurrencyLabel, getPosCurrencyLabel, accountingToPosAmount, toSafeQty } from '../../lib/utils';
import { normalizeAllowedWarehouseIds } from '../../lib/warehouseVisibility';
import { acquireServerSyncHold, triggerServerDbSync } from '../../lib/serverSync';
import RawMaterialCategoryModal from './RawMaterialCategoryModal';

interface RawMaterialModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMaterial?: RawMaterial | null;
  canDelete?: boolean;
}

const COMMON_UNITS = ['کیلوگرم', 'گرم', 'عدد', 'لیتر', 'میلی‌لیتر', 'بسته', 'کارتن', 'قوطی', 'بطری', 'پرس', 'شانه', 'کیسه'];

export default function RawMaterialModal({
  isOpen,
  onClose,
  initialMaterial,
  canDelete = true,
}: RawMaterialModalProps) {
  const warehousesRaw = useLiveQuery(() => db.warehouses.filter(w => w.isActive !== false).toArray());
  const allStocksRaw = useLiveQuery(() => db.warehouseStocks.toArray(), []);
  const isStockDataReady = warehousesRaw !== undefined && allStocksRaw !== undefined;
  const warehouses = warehousesRaw || [];
  const allStocks = allStocksRaw || [];
  const dbCategories = useLiveQuery(
    () => db.rawMaterialCategories.toArray().then(cats => 
      cats.sort((a, b) => (a.order ?? a.id ?? 0) - (b.order ?? b.id ?? 0))
    ),
    []
  ) || [];
  const menuCategories = useLiveQuery(
    () => db.categories.toArray().then(cats => cats.sort((a, b) => (a.order ?? a.id ?? 0) - (b.order ?? b.id ?? 0))),
    []
  ) || [];
  const menuItems = useLiveQuery(() => db.menuItems.toArray(), []) || [];

  const categoryOptions = dbCategories.length > 0
    ? dbCategories.map(c => c.name)
    : DEFAULT_RAW_MATERIAL_CATEGORIES.map(c => c.name);

  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [category, setCategory] = useState(categoryOptions[0] || 'پروتئینی (گوشت، مرغ، ماهی)');
  const [unit, setUnit] = useState('کیلوگرم');
  const [unitPrice, setUnitPrice] = useState<number>(0);
  const [minStockAlert, setMinStockAlert] = useState<number>(10);
  const [notes, setNotes] = useState('');
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);

  // Per-warehouse stock map: warehouseId -> quantity
  const [warehouseQuantities, setWarehouseQuantities] = useState<Record<number, number>>({});
  // Warehouse visibility scope: 'all' (undefined) or 'selected' (specific warehouse IDs, unlimited multi-select)
  const [warehouseScopeMode, setWarehouseScopeMode] = useState<'all' | 'selected'>('all');
  const [selectedWarehouseIds, setSelectedWarehouseIds] = useState<number[]>([]);

  // Direct buy & sell POS link state
  const [publishToDirectMenu, setPublishToDirectMenu] = useState(false);
  const [directMenuCategoryId, setDirectMenuCategoryId] = useState<number | undefined>(undefined);
  const [directMenuPrice, setDirectMenuPrice] = useState<number | undefined>(undefined);
  const [directSaleQty, setDirectSaleQty] = useState<number>(1);
  const [linkedDirectMenuItemId, setLinkedDirectMenuItemId] = useState<number | undefined>(undefined);

  // Auto-seed default raw material categories if empty
  useEffect(() => {
    if (dbCategories.length === 0) {
      ensureDefaultRawMaterialCategories();
    }
  }, [dbCategories.length]);

  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const lastInitKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    return acquireServerSyncHold('raw_material_modal');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      lastInitKeyRef.current = null;
      setIsSubmitting(false);
      return;
    }
    if (!isStockDataReady) {
      return;
    }
    const sessionKey = initialMaterial?.id ? `edit:${initialMaterial.id}` : 'new';
    if (lastInitKeyRef.current === sessionKey) {
      return;
    }
    lastInitKeyRef.current = sessionKey;

    if (initialMaterial) {
      setName(initialMaterial.name);
      setCode(initialMaterial.code);
      setCategory(initialMaterial.category);
      setUnit(initialMaterial.unit);
      setUnitPrice(initialMaterial.unitPrice || 0);
      setMinStockAlert(initialMaterial.minStockAlert || 10);
      setNotes(initialMaterial.notes || '');

      const map: Record<number, number> = {};
      warehouses.forEach(w => {
        if (w.id) {
          const sumQty = allStocks
            .filter(s => s.warehouseId === w.id && s.materialId === initialMaterial.id)
            .reduce((sum, s) => sum + (Number(s.quantity) || 0), 0);
          map[w.id] = toSafeQty(sumQty);
        }
      });
      setWarehouseQuantities(map);

      if (Array.isArray(initialMaterial.allowedWarehouseIds)) {
        setWarehouseScopeMode('selected');
        setSelectedWarehouseIds(initialMaterial.allowedWarehouseIds.map(Number));
      } else {
        setWarehouseScopeMode('all');
        setSelectedWarehouseIds(warehouses.map(w => w.id!).filter(Boolean));
      }

      const existingDirect = menuItems.find(
        m => m.saleMode === 'direct' && Number(m.linkedMaterialId) === Number(initialMaterial.id)
      );
      if (existingDirect) {
        setPublishToDirectMenu(true);
        setLinkedDirectMenuItemId(existingDirect.id);
        setDirectMenuCategoryId(existingDirect.categoryId || menuCategories[0]?.id);
        setDirectMenuPrice(existingDirect.price);
        setDirectSaleQty(existingDirect.directSaleQuantity || 1);
      } else {
        setPublishToDirectMenu(false);
        setLinkedDirectMenuItemId(undefined);
        setDirectMenuCategoryId(menuCategories[0]?.id);
        setDirectMenuPrice(undefined);
        setDirectSaleQty(1);
      }
    } else {
      db.rawMaterials.count().then(cnt => {
        setCode(`RM-${101 + cnt}`);
      });
      setName('');
      setCategory(categoryOptions[0] || 'پروتئینی (گوشت، مرغ، ماهی)');
      setUnit('کیلوگرم');
      setUnitPrice(0);
      setMinStockAlert(10);
      setNotes('');
      const map: Record<number, number> = {};
      warehouses.forEach(w => {
        if (w.id) map[w.id] = 0;
      });
      setWarehouseQuantities(map);
      setWarehouseScopeMode('all');
      setSelectedWarehouseIds(warehouses.map(w => w.id!).filter(Boolean));
      setPublishToDirectMenu(false);
      setLinkedDirectMenuItemId(undefined);
      setDirectMenuCategoryId(menuCategories[0]?.id);
      setDirectMenuPrice(undefined);
      setDirectSaleQty(1);
    }
    setError(null);
  }, [initialMaterial, isOpen, isStockDataReady, warehouses, allStocks, menuItems.length, menuCategories.length]);

  if (!isOpen) return null;

  const handleStepWarehouseQty = (whId: number, delta: number) => {
    setWarehouseQuantities(prev => {
      const current = Number(prev[whId]) || 0;
      const next = toSafeQty(Math.max(0, current + delta));
      return { ...prev, [whId]: next };
    });
  };

  const handleSetWarehouseQty = (whId: number, val: string) => {
    const parsed = val === '' ? 0 : toSafeQty(Math.max(0, parseFloat(val) || 0));
    setWarehouseQuantities(prev => ({ ...prev, [whId]: parsed }));
  };

  const toggleAllowedWarehouse = (whId: number) => {
    setSelectedWarehouseIds(prev =>
      prev.includes(whId) ? prev.filter(id => id !== whId) : [...prev, whId]
    );
  };

  const handleDeleteMaterial = async () => {
    if (!initialMaterial?.id) return;
    if (!window.confirm(`آیا از حذف کامل کالای «${initialMaterial.name}» و موجودی‌های مرتبط با آن در انبارها اطمینان دارید؟`)) {
      return;
    }
    try {
      await db.warehouseStocks.where('materialId').equals(initialMaterial.id).delete();
      await db.rawMaterials.delete(initialMaterial.id);
      onClose();
    } catch (err) {
      console.error(err);
      setError('خطا در حذف کالا.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError(null);

    if (!name.trim()) {
      setError('لطفا نام کالا / ماده اولیه را وارد کنید.');
      return;
    }

    if (!code.trim()) {
      setError('لطفا کد کالا را وارد کنید.');
      return;
    }

    if (warehouses.length > 0 && warehouseScopeMode === 'selected' && selectedWarehouseIds.length === 0) {
      setError('در حالت «فقط انبارهای انتخاب‌شده»، حداقل یک انبار را انتخاب کنید یا گزینه «همه انبارها» را برگزینید.');
      return;
    }

    const normalizedAllowedWarehouseIds = normalizeAllowedWarehouseIds(
      warehouseScopeMode,
      selectedWarehouseIds,
      warehouses
    );

    if (publishToDirectMenu) {
      if (menuCategories.length === 0 || !directMenuCategoryId) {
        setError('برای عرضه مستقیم در منوی صندوق، ابتدا یک گروه منو تعریف و انتخاب کنید.');
        return;
      }
      if (directMenuPrice === undefined || Number.isNaN(Number(directMenuPrice)) || Number(directMenuPrice) < 0) {
        setError('لطفاً قیمت فروش معتبر برای منوی صندوق وارد کنید.');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      let savedMaterialId: number | undefined = initialMaterial?.id ? Number(initialMaterial.id) : undefined;
      await db.transaction(
        'rw',
        [db.warehouses, db.rawMaterials, db.warehouseStocks, db.stockTransactions],
        async () => {
          if (initialMaterial?.id) {
            const existingMat = await db.rawMaterials.get(initialMaterial.id);
            if (existingMat) {
              const updatedRecord: RawMaterial = {
                ...existingMat,
                name: name.trim(),
                code: code.trim().toUpperCase(),
                category,
                unit,
                unitPrice: Number(unitPrice),
                weightedAveragePrice: Number(unitPrice),
                minStockAlert: Number(minStockAlert),
                notes: notes.trim(),
              };
              if (normalizedAllowedWarehouseIds === undefined) {
                delete updatedRecord.allowedWarehouseIds;
              } else {
                updatedRecord.allowedWarehouseIds = normalizedAllowedWarehouseIds;
              }
              await db.rawMaterials.put(updatedRecord);
            }

            // Sync any modified warehouse stock quantities
            for (const wh of warehouses) {
              if (!wh.id) continue;
              const newQty = toSafeQty(warehouseQuantities[wh.id]);
              const oldQty = toSafeQty(
                allStocks
                  .filter(s => s.warehouseId === wh.id && s.materialId === initialMaterial.id)
                  .reduce((sum, s) => sum + (Number(s.quantity) || 0), 0)
              );
              if (Math.abs(newQty - oldQty) > 0.0001) {
                await adjustWarehouseStock({
                  warehouseId: wh.id,
                  materialId: initialMaterial.id,
                  newQuantity: newQty,
                  reason: `ویرایش موجودی از پنجره ویرایش کالا (${name.trim()})`,
                  referenceId: `EDIT-MAT-${initialMaterial.id}`
                });
              }
            }
          } else {
            const newRecord: Omit<RawMaterial, 'id'> = {
              name: name.trim(),
              code: code.trim().toUpperCase(),
              category,
              unit,
              unitPrice: Number(unitPrice),
              weightedAveragePrice: Number(unitPrice),
              minStockAlert: Number(minStockAlert),
              notes: notes.trim(),
              createdAt: new Date(),
            };
            if (normalizedAllowedWarehouseIds !== undefined) {
              newRecord.allowedWarehouseIds = normalizedAllowedWarehouseIds;
            }
            const newId = await db.rawMaterials.add(newRecord as RawMaterial);
            savedMaterialId = Number(newId);

            // Save initial stocks for allowed warehouses with quantity > 0
            for (const wh of warehouses) {
              if (!wh.id) continue;
              if (
                normalizedAllowedWarehouseIds !== undefined &&
                !normalizedAllowedWarehouseIds.includes(wh.id)
              ) {
                continue;
              }
              const initQty = Number(warehouseQuantities[wh.id]) || 0;
              if (initQty > 0) {
                await db.warehouseStocks.add({
                  warehouseId: wh.id,
                  materialId: newId,
                  quantity: initQty,
                  lastUpdated: new Date()
                });

                await db.stockTransactions.add({
                  warehouseId: wh.id,
                  warehouseName: wh.name,
                  materialId: newId,
                  materialName: name.trim(),
                  unit,
                  type: 'manual_adjust',
                  quantityChange: initQty,
                  quantityBefore: 0,
                  quantityAfter: initQty,
                  unitCost: Number(unitPrice),
                  totalCost: Math.round(initQty * Number(unitPrice)),
                  referenceId: 'INIT-BALANCE',
                  referenceType: 'adjustment',
                  description: 'ثبت موجودی ابتدای دوره در انبار',
                  date: new Date(),
                  createdAt: new Date()
                });
              }
            }
          }
        }
      );

      if (publishToDirectMenu && savedMaterialId && directMenuCategoryId) {
        const cleanNameNorm = normalizePersianText(name.trim());
        const fallbackExistingMenu = linkedDirectMenuItemId
          ? menuItems.find(m => Number(m.id) === Number(linkedDirectMenuItemId))
          : menuItems.find(
              m =>
                (m.saleMode === 'direct' && Number(m.linkedMaterialId) === savedMaterialId) ||
                normalizePersianText(m.name) === cleanNameNorm
            );
        await upsertDirectSaleMenuLink({
          materialId: savedMaterialId,
          materialName: name.trim(),
          price: Number(directMenuPrice) || 0,
          categoryId: Number(directMenuCategoryId),
          unit,
          warehouseId:
            normalizedAllowedWarehouseIds && normalizedAllowedWarehouseIds.length === 1
              ? normalizedAllowedWarehouseIds[0]
              : undefined,
          directSaleQuantity: Number(directSaleQty) > 0 ? Number(directSaleQty) : 1,
          existingMenuItemId: fallbackExistingMenu?.id,
        });
      } else if (!publishToDirectMenu && linkedDirectMenuItemId) {
        await db.menuItems.update(linkedDirectMenuItemId, {
          saleMode: 'recipe',
          linkedMaterialId: undefined,
          directSaleQuantity: undefined,
          directSaleUnit: undefined,
          directWarehouseId: undefined,
        });
      }

      triggerServerDbSync(50);
      onClose();
    } catch (err) {
      console.error(err);
      setError('خطا در ذخیره‌سازی اطلاعات کالا.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-2.5 sm:p-6 bg-slate-900/60 backdrop-blur-xs overflow-hidden" dir="rtl">
      <div className="bg-white rounded-3xl max-w-xl w-full max-h-[88dvh] sm:max-h-[90dvh] flex flex-col p-5 sm:p-7 shadow-2xl border border-slate-100 relative overflow-hidden">
        <button
          onClick={onClose}
          className="absolute left-5 top-5 p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors z-10 cursor-pointer"
        >
          <X size={20} />
        </button>

        <div className="flex items-center gap-3 mb-4 shrink-0">
          <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
            <Package size={22} />
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-800">
              {initialMaterial?.id ? 'ویرایش کالا / ماده اولیه و موجودی انبارها' : 'تعریف ماده اولیه و کالای انبار'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              ویرایش مشخصات، دسته‌بندی، قیمت واحد و افزایش یا کاهش موجودی در هر انبار
            </p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto pl-1 -ml-1">
        {error && (
          <div className="mb-4 p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs flex items-center gap-2">
            <AlertCircle size={16} className="shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1.5">عنوان کالا / ماده اولیه *</label>
              <input
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="مثال: فیله مرغ تازه، پنیر پیتزا مطهر"
                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">کد کالا *</label>
              <input
                type="text"
                value={code}
                onChange={e => setCode(e.target.value)}
                placeholder="RM-101"
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-sm text-center font-mono font-bold"
                dir="ltr"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-slate-700">دسته‌بندی</label>
                <button
                  type="button"
                  onClick={() => setIsCategoryModalOpen(true)}
                  className="text-[11px] font-bold text-amber-600 hover:text-amber-700 flex items-center gap-1 hover:underline cursor-pointer"
                  title="افزودن دسته جدید، ویرایش نام یا حذف دسته‌بندی‌ها"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>مدیریت دسته‌ها</span>
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  value={category}
                  onChange={e => setCategory(e.target.value)}
                  className="flex-1 px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-amber-500 outline-none text-xs font-medium"
                >
                  {categoryOptions.map(cat => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => setIsCategoryModalOpen(true)}
                  title="ویرایش، افزودن یا حذف دسته‌بندی‌ها"
                  className="p-2.5 rounded-xl border border-slate-200 bg-slate-100 hover:bg-amber-50 hover:text-amber-600 hover:border-amber-200 text-slate-600 transition-colors cursor-pointer shrink-0"
                >
                  <Edit2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">واحد سنجش</label>
              <select
                value={unit}
                onChange={e => setUnit(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs"
              >
                {COMMON_UNITS.map(u => (
                  <option key={u} value={u}>
                    {u}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                نرخ پایه / آخرین خرید هر ۱ «{unit}» ({getCurrencyLabel()})
              </label>
              <div className="relative">
                <input
                  type="number"
                  value={unitPrice || ''}
                  onChange={e => setUnitPrice(parseFloat(e.target.value) || 0)}
                  placeholder="مثال: 320000"
                  className="w-full pl-3 pr-8 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                  dir="ltr"
                />
                <DollarSign size={16} className="absolute right-2.5 top-3 text-slate-400" />
              </div>
              {unitPrice > 0 && (
                <p className="text-[11px] text-teal-600 font-bold mt-1">
                  {formatCurrency(unitPrice)} به ازای هر ۱ {unit}
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                حداقل موجودی هشدار ({unit})
              </label>
              <input
                type="number"
                step="any"
                value={minStockAlert}
                onChange={e => setMinStockAlert(parseFloat(e.target.value) || 0)}
                placeholder="مثال: 10"
                className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-sm"
                dir="ltr"
              />
              <p className="text-[10px] text-slate-400 mt-1">
                اگر موجودی از این عدد کمتر شود، هشدار کسری نمایش داده می‌شود.
              </p>
            </div>
          </div>

          {/* Warehouse Visibility Assignment (All vs Unlimited Multi-Select) */}
          {warehouses.length > 0 && (
            <div className="p-3.5 bg-indigo-50/70 rounded-2xl border border-indigo-200/80 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-bold text-indigo-950 flex items-center gap-1.5">
                    <Building2 size={15} className="text-indigo-700" />
                    <span>نمایش و تعریف این کالا در کدام انبارها باشد؟</span>
                  </span>
                  <p className="text-[11px] text-indigo-700/80 mt-0.5">
                    نام کالا در انبارهایی که انتخاب نشوند اصلاً نمایش داده نمی‌شود.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setWarehouseScopeMode('all');
                    setError(null);
                  }}
                  className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    warehouseScopeMode === 'all'
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-indigo-50'
                  }`}
                >
                  همه انبارها (بدون محدودیت)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setWarehouseScopeMode('selected');
                    if (selectedWarehouseIds.length === 0) {
                      setSelectedWarehouseIds(warehouses.map(w => w.id!).filter(Boolean));
                    }
                    setError(null);
                  }}
                  className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                    warehouseScopeMode === 'selected'
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-indigo-50'
                  }`}
                >
                  فقط انبارهای انتخاب‌شده ({selectedWarehouseIds.length})
                </button>
              </div>

              {warehouseScopeMode === 'selected' && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-indigo-900">
                      انبارهای مجاز را انتخاب کنید (محدودیتی در تعداد انتخاب نیست):
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setSelectedWarehouseIds(warehouses.map(w => w.id!).filter(Boolean))}
                        className="text-indigo-700 hover:underline font-bold cursor-pointer"
                      >
                        انتخاب همه
                      </button>
                      <span className="text-slate-300">|</span>
                      <button
                        type="button"
                        onClick={() => setSelectedWarehouseIds([])}
                        className="text-rose-600 hover:underline font-bold cursor-pointer"
                      >
                        پاک کردن
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-40 overflow-y-auto pr-0.5">
                    {warehouses.map(w => {
                      const whId = w.id!;
                      const isChecked = selectedWarehouseIds.includes(whId);
                      return (
                        <button
                          key={whId}
                          type="button"
                          onClick={() => toggleAllowedWarehouse(whId)}
                          className={`min-h-[40px] px-3 py-2 rounded-xl border text-right flex items-center justify-between gap-2 transition-all cursor-pointer ${
                            isChecked
                              ? 'bg-white border-indigo-400 ring-1 ring-indigo-300 text-indigo-950'
                              : 'bg-slate-100/80 border-slate-200 text-slate-400 hover:text-slate-600'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-bold truncate">{w.name}</div>
                            <div className="text-[10px] font-mono opacity-75">{w.code}</div>
                          </div>
                          <span
                            className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 border ${
                              isChecked
                                ? 'bg-indigo-600 border-indigo-600 text-white'
                                : 'bg-white border-slate-300 text-transparent'
                            }`}
                          >
                            <Check size={13} />
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Warehouse Stock Management (Add / Subtract / Edit for both new and existing materials) */}
          {warehouses.length > 0 && (
            <div className="p-3.5 bg-amber-50/60 rounded-2xl border border-amber-200/70 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                  <Building2 size={15} className="text-amber-700" />
                  <span>
                    {initialMaterial?.id
                      ? `موجودی این کالا در انبارها (افزایش / کاهش / ویرایش بر حسب ${unit})`
                      : `موجودی ابتدای دوره در انبارها (بر حسب ${unit})`}
                  </span>
                </span>
                <span className="text-[11px] font-bold text-amber-700">
                  جمع کل: {toSafeQty(Object.values(warehouseQuantities).reduce((s, q) => s + (Number(q) || 0), 0))} {unit}
                </span>
              </div>

              <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                {warehouses
                  .filter(w => {
                    const whId = w.id!;
                    const currentVal = warehouseQuantities[whId] ?? 0;
                    return (
                      warehouseScopeMode === 'all' ||
                      selectedWarehouseIds.includes(whId) ||
                      Math.abs(currentVal) > 0.0001
                    );
                  })
                  .map(w => {
                  const whId = w.id!;
                  const currentVal = warehouseQuantities[whId] ?? 0;
                  const isExcludedWithBalance =
                    warehouseScopeMode === 'selected' && !selectedWarehouseIds.includes(whId);
                  return (
                    <div
                      key={whId}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border shadow-2xs ${
                        isExcludedWithBalance
                          ? 'bg-rose-50/60 border-rose-200'
                          : 'bg-white border-amber-200/80'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-slate-800 truncate flex items-center gap-1.5 flex-wrap">
                          <span>{w.name}</span>
                          {isExcludedWithBalance && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-bold inline-flex items-center gap-0.5 shrink-0">
                              <EyeOff size={10} />
                              خارج از انبارهای مجاز
                            </span>
                          )}
                          {isExcludedWithBalance && Math.abs(currentVal) > 0.0001 && (
                            <button
                              type="button"
                              onClick={() => handleSetWarehouseQty(whId, '0')}
                              className="text-[10px] px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer"
                            >
                              صفر کردن
                            </button>
                          )}
                        </div>
                        <div className="text-[10px] text-slate-400 font-mono">{w.code}</div>
                      </div>

                      <div className="flex items-center gap-1.5" dir="ltr">
                        <button
                          type="button"
                          onClick={() => handleStepWarehouseQty(whId, -1)}
                          className="w-7 h-7 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 flex items-center justify-center transition-colors cursor-pointer"
                          title="کاهش ۱ واحد"
                        >
                          <Minus size={14} />
                        </button>
                        <input
                          type="number"
                          step="any"
                          value={currentVal}
                          onChange={e => handleSetWarehouseQty(whId, e.target.value)}
                          className="w-20 px-2 py-1 rounded-lg border border-slate-200 bg-slate-50 focus:bg-white text-center font-mono font-bold text-xs text-slate-800 outline-none focus:border-amber-500"
                        />
                        <button
                          type="button"
                          onClick={() => handleStepWarehouseQty(whId, 1)}
                          className="w-7 h-7 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-600 border border-emerald-200 flex items-center justify-center transition-colors cursor-pointer"
                          title="افزایش ۱ واحد"
                        >
                          <Plus size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
                {warehouseScopeMode === 'selected' && selectedWarehouseIds.length === 0 && (
                  <p className="text-[11px] text-amber-800 text-center py-2">
                    ابتدا انبارهای مجاز را در بخش بالا انتخاب کنید.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Direct Buy & Sell POS Menu Toggle */}
          <div className="p-3.5 rounded-2xl border border-teal-200/80 bg-teal-50/50 space-y-3">
            <label className="flex items-center gap-2.5 cursor-pointer select-none min-h-[36px]">
              <input
                type="checkbox"
                checked={publishToDirectMenu}
                onChange={e => {
                  const checked = e.target.checked;
                  setPublishToDirectMenu(checked);
                  if (checked) {
                    if (!directMenuCategoryId && menuCategories[0]?.id) {
                      setDirectMenuCategoryId(menuCategories[0].id);
                    }
                    if (directMenuPrice === undefined && unitPrice > 0) {
                      setDirectMenuPrice(accountingToPosAmount(unitPrice));
                    }
                  }
                }}
                className="w-4 h-4 rounded border-teal-400 text-teal-600 focus:ring-teal-500 cursor-pointer shrink-0"
              />
              <div>
                <span className="text-xs font-bold text-teal-950 flex items-center gap-1.5">
                  <Store size={15} className="text-teal-700 shrink-0" />
                  <span>عرضه و فروش مستقیم در منوی صندوق (بدون نیاز به فرمول ساخت)</span>
                </span>
                <span className="text-[10px] text-teal-700/85 block mt-0.5">
                  مناسب کالاهای آماده، نوشیدنی و اقلام خرید و فروش مستقیم؛ هنگام فروش مستقیم از انبار دارای موجودی کسر می‌شود.
                </span>
              </div>
            </label>

            {publishToDirectMenu && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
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

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">یادداشت و مشخصات فنی</label>
            <textarea
              rows={2}
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="برند، تاریخ انقضا، دمای نگهداری یا شرایط تحویل..."
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs"
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-3 mt-2 border-t border-slate-100 sticky bottom-0 bg-white pb-1 z-10">
            <div>
              {initialMaterial?.id && canDelete && (
                <button
                  type="button"
                  onClick={handleDeleteMaterial}
                  className="px-3.5 py-2.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Trash2 size={15} />
                  <span>حذف کالا</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 font-bold text-xs cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={!isStockDataReady || isSubmitting}
                className="px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white font-bold text-xs shadow-md shadow-amber-500/20 flex items-center gap-2 cursor-pointer"
              >
                <Save size={16} />
                <span>{isSubmitting ? 'در حال ذخیره...' : 'ذخیره تغییرات'}</span>
              </button>
            </div>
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


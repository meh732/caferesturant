import React, { useEffect, useMemo, useState } from 'react';
import { Warehouse } from '../../lib/db';
import {
  SalesMigrationPreview,
  SalesMigrationResult,
  migrateSalesInvoicesToWarehouse,
  previewMigrateSalesInvoicesToWarehouse,
} from '../../lib/warehouseMigrationService';
import { formatQuantityWithSubUnit } from '../../lib/utils';
import {
  AlertCircle,
  ArrowLeftRight,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  Package,
  Receipt,
  ShieldCheck,
  X,
} from 'lucide-react';

interface MigrateSalesWarehouseModalProps {
  isOpen: boolean;
  onClose: () => void;
  warehouses: Warehouse[];
  initialTargetWarehouseId?: number | null;
  onCompleted?: (result: SalesMigrationResult) => void;
}

export default function MigrateSalesWarehouseModal({
  isOpen,
  onClose,
  warehouses,
  initialTargetWarehouseId,
  onCompleted,
}: MigrateSalesWarehouseModalProps) {
  const activeWarehouses = useMemo(
    () => warehouses.filter((w) => w.id && w.isActive !== false),
    [warehouses]
  );

  const selectableWarehouses = activeWarehouses.length > 0 ? activeWarehouses : warehouses.filter((w) => Boolean(w.id));

  const [targetWarehouseId, setTargetWarehouseId] = useState<number>(0);
  const [sourceWarehouseId, setSourceWarehouseId] = useState<number | 'all'>('all');
  const [alsoSetDefault, setAlsoSetDefault] = useState<boolean>(true);
  const [preview, setPreview] = useState<SalesMigrationPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [isMigrating, setIsMigrating] = useState<boolean>(false);
  const [showMaterialDetails, setShowMaterialDetails] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Initialize selected target warehouse when modal opens
  useEffect(() => {
    if (!isOpen) return;
    const defaultProd =
      selectableWarehouses.find((w) => w.isProductionDefault) || selectableWarehouses[0];
    const resolvedTarget =
      (initialTargetWarehouseId &&
        selectableWarehouses.some((w) => Number(w.id) === Number(initialTargetWarehouseId))
        ? Number(initialTargetWarehouseId)
        : Number(defaultProd?.id || 0));

    setTargetWarehouseId(resolvedTarget);
    setSourceWarehouseId('all');
    setAlsoSetDefault(true);
    setShowMaterialDetails(false);
    setError(null);
  }, [isOpen, initialTargetWarehouseId, selectableWarehouses]);

  // Reset source filter if user picks same warehouse as destination
  useEffect(() => {
    if (sourceWarehouseId !== 'all' && Number(sourceWarehouseId) === Number(targetWarehouseId)) {
      setSourceWarehouseId('all');
    }
  }, [targetWarehouseId, sourceWarehouseId]);

  // Live dry-run preview calculation
  useEffect(() => {
    if (!isOpen || !targetWarehouseId) {
      setPreview(null);
      return;
    }

    let cancelled = false;
    setLoadingPreview(true);
    setError(null);

    previewMigrateSalesInvoicesToWarehouse(targetWarehouseId, {
      sourceWarehouseId,
    })
      .then((res) => {
        if (!cancelled) {
          setPreview(res);
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          console.error('Failed to preview sales warehouse migration:', err);
          setError(err?.message || 'خطا در محاسبه پیش‌نمایش انتقال فاکتورها.');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingPreview(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, targetWarehouseId, sourceWarehouseId]);

  if (!isOpen) return null;

  const targetWarehouse = selectableWarehouses.find((w) => Number(w.id) === Number(targetWarehouseId));
  const sourceWarehouseOptions = warehouses.filter(
    (w) => w.id && Number(w.id) !== Number(targetWarehouseId)
  );
  const hasItemsToMigrate = Boolean(
    preview && (preview.affectedTransactionCount > 0 || preview.affectedOrderCount > 0)
  );
  const needsDefaultChange = Boolean(
    alsoSetDefault && targetWarehouse && !targetWarehouse.isProductionDefault
  );
  const canSubmit = !loadingPreview && !isMigrating && Boolean(targetWarehouseId) && (hasItemsToMigrate || needsDefaultChange);

  const handleConfirmMigration = async () => {
    if (!targetWarehouseId || isMigrating) return;
    setIsMigrating(true);
    setError(null);
    try {
      const result = await migrateSalesInvoicesToWarehouse(targetWarehouseId, {
        sourceWarehouseId,
        alsoSetAsProductionDefault: alsoSetDefault,
      });
      onCompleted?.(result);
      onClose();
    } catch (err: any) {
      console.error('Sales warehouse migration failed:', err);
      setError(err?.message || 'خطا در انجام انتقال فاکتورهای فروش به انبار مقصد.');
    } finally {
      setIsMigrating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-2.5 sm:p-6 bg-slate-900/60 backdrop-blur-xs overflow-hidden"
      dir="rtl"
    >
      <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[90dvh] flex flex-col p-4 sm:p-6 shadow-2xl border border-slate-200 relative overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
              <ArrowLeftRight size={22} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-bold text-slate-900">
                انتقال فاکتورهای فروش قبلی به انبار جدید
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 mt-0.5">
                کسر مصرف فاکتورهای قبلی از انبار(های) قبلی برگردانده و دقیقاً روی انبار مقصد اعمال می‌شود.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isMigrating}
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
          >
            <X size={20} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto py-4 space-y-4 pl-1 -ml-1">
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-2xl text-xs flex items-center gap-2">
              <AlertCircle size={16} className="shrink-0 text-rose-600" />
              <span>{error}</span>
            </div>
          )}

          {/* Warehouse Selectors */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                انبار مقصد (انبار فروش / تولید و پخت‌وپز)
              </label>
              <select
                value={targetWarehouseId || ''}
                onChange={(e) => setTargetWarehouseId(Number(e.target.value))}
                disabled={isMigrating}
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-amber-300 bg-amber-50/40 focus:bg-white focus:ring-2 focus:ring-amber-500 outline-none text-xs sm:text-sm font-bold text-slate-800"
              >
                {selectableWarehouses.map((wh) => (
                  <option key={wh.id} value={wh.id}>
                    {wh.name} ({wh.code}){wh.isProductionDefault ? ' ★ فعلی' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                فاکتورهای مبدا برای انتقال
              </label>
              <select
                value={sourceWarehouseId === 'all' ? 'all' : String(sourceWarehouseId)}
                onChange={(e) =>
                  setSourceWarehouseId(e.target.value === 'all' ? 'all' : Number(e.target.value))
                }
                disabled={isMigrating}
                className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs sm:text-sm font-medium text-slate-800"
              >
                <option value="all">همه انبارهای دیگر (انتقال کامل همه فاکتورهای قبلی)</option>
                {sourceWarehouseOptions.map((wh) => (
                  <option key={wh.id} value={wh.id}>
                    فقط فاکتورهای ثبت‌شده در «{wh.name}» ({wh.code})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Also set default checkbox */}
          <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-slate-50 border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={alsoSetDefault}
              onChange={(e) => setAlsoSetDefault(e.target.checked)}
              disabled={isMigrating}
              className="w-4 h-4 mt-0.5 text-amber-600 rounded-sm shrink-0"
            />
            <div className="text-xs">
              <span className="font-bold text-slate-800">
                انبار «{targetWarehouse?.name || 'مقصد'}» را به‌عنوان انبار پیش‌فرض فروش، تولید و پخت‌وپز ثبت کن
              </span>
              <p className="text-[11px] text-slate-500 mt-0.5">
                از این پس تمام فاکتورهای فروش جدید نیز به‌صورت خودکار از همین انبار کسر خواهند شد.
              </p>
            </div>
          </label>

          {/* Live Dry-Run Preview */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                <ShieldCheck size={16} className="text-teal-600" />
                <span>پیش‌نمایش دقیق عملیات پیش از اجرا</span>
              </span>
              {loadingPreview && (
                <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                  <Loader2 size={13} className="animate-spin" />
                  در حال محاسبه...
                </span>
              )}
            </div>

            {!loadingPreview && preview && (
              <>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="bg-white rounded-xl p-3 border border-slate-200/80 text-center">
                    <div className="text-[11px] text-slate-500 flex items-center justify-center gap-1">
                      <Receipt size={13} className="text-blue-600" />
                      <span>فاکتور فروش</span>
                    </div>
                    <div className="text-lg font-extrabold text-slate-900 font-mono mt-1">
                      {preview.affectedOrderCount.toLocaleString('fa-IR')}
                    </div>
                  </div>
                  <div className="bg-white rounded-xl p-3 border border-slate-200/80 text-center">
                    <div className="text-[11px] text-slate-500 flex items-center justify-center gap-1">
                      <ArrowLeftRight size={13} className="text-amber-600" />
                      <span>ردیف کاردکس</span>
                    </div>
                    <div className="text-lg font-extrabold text-slate-900 font-mono mt-1">
                      {preview.affectedTransactionCount.toLocaleString('fa-IR')}
                    </div>
                  </div>
                  <div className="bg-white rounded-xl p-3 border border-slate-200/80 text-center">
                    <div className="text-[11px] text-slate-500 flex items-center justify-center gap-1">
                      <Package size={13} className="text-teal-600" />
                      <span>کالا / ماده اولیه</span>
                    </div>
                    <div className="text-lg font-extrabold text-slate-900 font-mono mt-1">
                      {preview.affectedMaterialCount.toLocaleString('fa-IR')}
                    </div>
                  </div>
                </div>

                {!hasItemsToMigrate ? (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
                    <CheckCircle2 size={16} className="shrink-0 text-emerald-600" />
                    <span>
                      تمامی فاکتورهای فروش در محدوده انتخاب‌شده هم‌اکنون در انبار «{preview.targetWarehouseName}» ثبت هستند و موردی برای جابه‌جایی وجود ندارد.
                    </span>
                  </div>
                ) : (
                  <>
                    {/* Source breakdown */}
                    {preview.sourceBreakdown.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-bold text-slate-600">
                          انبار(های) مبدا که مصرف فاکتورها از آن‌ها بازگردانده می‌شود:
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {preview.sourceBreakdown.map((src) => (
                            <span
                              key={src.warehouseId}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white border border-slate-200 text-[11px] text-slate-700"
                            >
                              <Building2 size={12} className="text-slate-400" />
                              <strong className="text-slate-900">{src.warehouseName}</strong>
                              <span className="text-slate-500">
                                ({src.orderCount.toLocaleString('fa-IR')} فاکتور • {src.transactionCount.toLocaleString('fa-IR')} ردیف)
                              </span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Auto scope expansion notice */}
                    {preview.materialsNeedingScopeExpansionCount > 0 && (
                      <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-[11px] flex items-start gap-2">
                        <Info size={14} className="shrink-0 mt-0.5 text-indigo-600" />
                        <span>
                          تعداد <strong>{preview.materialsNeedingScopeExpansionCount.toLocaleString('fa-IR')}</strong> کالا محدودیت انبار داشتند؛ انبار «{preview.targetWarehouseName}» به‌صورت خودکار به انبارهای مجاز این کالاها اضافه می‌شود تا مغایرت نمایشی ایجاد نشود.
                        </span>
                      </div>
                    )}

                    {/* Collapsible material delta preview */}
                    {preview.materialDeltas.length > 0 && (
                      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                        <button
                          type="button"
                          onClick={() => setShowMaterialDetails((prev) => !prev)}
                          className="w-full px-3 py-2.5 flex items-center justify-between text-xs font-bold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
                        >
                          <span>
                            مشاهده جزئیات جابه‌جایی موجودی اقلام ({preview.materialDeltas.length.toLocaleString('fa-IR')} قلم)
                          </span>
                          {showMaterialDetails ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                        </button>
                        {showMaterialDetails && (
                          <div className="border-t border-slate-100 max-h-48 overflow-y-auto divide-y divide-slate-100">
                            {preview.materialDeltas.slice(0, 60).map((m) => (
                              <div
                                key={m.materialId}
                                className="px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                              >
                                <span className="font-bold text-slate-800 truncate">{m.materialName}</span>
                                <div className="flex items-center gap-2 shrink-0 font-mono">
                                  <span
                                    className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700"
                                    title="بازگشت به انبار قبلی"
                                    dir="ltr"
                                  >
                                    {m.sourceRestoredTotal > 0 ? '+' : ''}
                                    {formatQuantityWithSubUnit(m.sourceRestoredTotal, m.unit)}
                                  </span>
                                  <span className="text-slate-400">←</span>
                                  <span
                                    className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800"
                                    title="انتقال به انبار مقصد"
                                    dir="ltr"
                                  >
                                    {m.targetWarehouseDelta > 0 ? '+' : ''}
                                    {formatQuantityWithSubUnit(m.targetWarehouseDelta, m.unit)}
                                  </span>
                                </div>
                              </div>
                            ))}
                            {preview.materialDeltas.length > 60 && (
                              <div className="px-3 py-2 text-[11px] text-center text-slate-500">
                                و {(preview.materialDeltas.length - 60).toLocaleString('fa-IR')} قلم دیگر...
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>

          {/* Safety Guarantee Box */}
          <div className="p-3 rounded-2xl bg-blue-50/70 border border-blue-200/80 text-[11px] text-blue-900 leading-relaxed space-y-1">
            <div className="font-bold flex items-center gap-1.5 text-blue-800">
              <Info size={14} className="shrink-0" />
              <span>تضمین دقت حسابداری و موجودی انبار:</span>
            </div>
            <p>
              این عملیات به‌صورت یکپارچه (اتمیک) انجام می‌شود: موجودی کل مجموعه بدون تغییر باقی می‌ماند، مقادیر کسرشده در انبار(های) قبلی بازگردانده و دقیقاً در انبار مقصد اعمال می‌شوند، مانده‌های کاردکس هر دو انبار بازمحاسبه شده و اطلاعات مالی فاکتورهای فروش بدون هیچ تغییری حفظ می‌گردد.
            </p>
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="pt-4 border-t border-slate-100 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={isMigrating}
            onClick={onClose}
            className="min-h-[42px] px-5 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 font-bold text-xs cursor-pointer"
          >
            انصراف
          </button>
          <button
            type="button"
            disabled={!canSubmit}
            onClick={handleConfirmMigration}
            className="min-h-[42px] px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs shadow-sm flex items-center justify-center gap-2 cursor-pointer transition-colors"
          >
            {isMigrating ? (
              <>
                <Loader2 size={15} className="animate-spin" />
                <span>در حال انتقال فاکتورها و بازمحاسبه کاردکس...</span>
              </>
            ) : hasItemsToMigrate ? (
              <>
                <ArrowLeftRight size={15} />
                <span>
                  تأیید و انتقال {preview?.affectedOrderCount.toLocaleString('fa-IR')} فاکتور به «{targetWarehouse?.name}»
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 size={15} />
                <span>ثبت «{targetWarehouse?.name}» به‌عنوان انبار فروش/تولید</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

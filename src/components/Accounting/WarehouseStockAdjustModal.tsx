import React, { useState, useEffect, useMemo, useRef } from 'react';
import { db, Warehouse, RawMaterial, adjustWarehouseStock } from '../../lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { X, ClipboardCheck, Save, AlertCircle, TrendingDown, TrendingUp } from 'lucide-react';
import { formatQuantityWithSubUnit, toSafeQty } from '../../lib/utils';
import { isMaterialVisibleInWarehouse } from '../../lib/warehouseVisibility';
import { acquireServerSyncHold } from '../../lib/serverSync';

interface WarehouseStockAdjustModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultWarehouseId?: number;
  defaultMaterialId?: number;
}

export default function WarehouseStockAdjustModal({
  isOpen,
  onClose,
  defaultWarehouseId,
  defaultMaterialId,
}: WarehouseStockAdjustModalProps) {
  const warehousesRaw = useLiveQuery(() => db.warehouses.filter(w => w.isActive !== false).toArray());
  const rawMaterialsRaw = useLiveQuery(() => db.rawMaterials.toArray());
  const warehouseStocks = useLiveQuery(() => db.warehouseStocks.toArray()) || [];
  const warehouses = warehousesRaw || [];
  const rawMaterials = rawMaterialsRaw || [];
  const isDataLoaded = warehousesRaw !== undefined && rawMaterialsRaw !== undefined;

  const [warehouseId, setWarehouseId] = useState<number | undefined>(defaultWarehouseId);
  const [materialId, setMaterialId] = useState<number | undefined>(defaultMaterialId);
  const [actualQuantity, setActualQuantity] = useState<number | undefined>(undefined);
  const [reason, setReason] = useState('انبارگردانی و تطبیق موجودی فیزیکی');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    return acquireServerSyncHold('warehouse_stock_adjust_modal');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      setIsSubmitting(false);
      return;
    }
    if (!isDataLoaded || wasOpenRef.current) return;
    wasOpenRef.current = true;

    if (defaultWarehouseId) setWarehouseId(defaultWarehouseId);
    else if (warehouses.length > 0) setWarehouseId(warehouses[0].id);

    if (defaultMaterialId) setMaterialId(defaultMaterialId);
    else if (rawMaterials.length > 0) setMaterialId(rawMaterials[0].id);

    setActualQuantity(undefined);
    setReason('انبارگردانی و تطبیق موجودی فیزیکی');
    setError(null);
  }, [isOpen, isDataLoaded, defaultWarehouseId, defaultMaterialId, warehouses, rawMaterials]);

  const visibleMaterials = useMemo(() => {
    return rawMaterials.filter(
      (m) => isMaterialVisibleInWarehouse(m, warehouseId) || (defaultMaterialId && m.id === defaultMaterialId)
    );
  }, [rawMaterials, warehouseId, defaultMaterialId]);

  useEffect(() => {
    if (!isOpen || !warehouseId) return;
    if (materialId && visibleMaterials.some((m) => m.id === materialId)) return;
    setMaterialId(visibleMaterials[0]?.id);
  }, [isOpen, warehouseId, visibleMaterials, materialId]);

  const currentSystemQty = useMemo(() => {
    if (!warehouseId || !materialId) return 0;
    const sumQty = warehouseStocks
      .filter(s => s.warehouseId === warehouseId && s.materialId === materialId)
      .reduce((sum, s) => sum + (Number(s.quantity) || 0), 0);
    return toSafeQty(sumQty);
  }, [warehouseStocks, warehouseId, materialId]);

  const selectedMaterial = useMemo(() => {
    return rawMaterials.find(m => m.id === materialId);
  }, [rawMaterials, materialId]);

  const diff = actualQuantity !== undefined ? toSafeQty(actualQuantity - currentSystemQty) : 0;

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setError(null);

    if (!warehouseId || !materialId) {
      setError('لطفا انبار و کالا را مشخص کنید.');
      return;
    }

    if (actualQuantity === undefined || actualQuantity < 0) {
      setError('لطفا موجودی فیزیکی معتبر وارد کنید.');
      return;
    }

    setIsSubmitting(true);
    try {
      await adjustWarehouseStock({
        warehouseId,
        materialId,
        newQuantity: Number(actualQuantity),
        reason: reason.trim()
      });
      onClose();
    } catch (err: any) {
      console.error(err);
      setError('خطا در ثبت تعدیل انبارگردانی.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-2.5 sm:p-6 bg-slate-900/60 backdrop-blur-xs overflow-hidden" dir="rtl">
      <div className="bg-white rounded-3xl max-w-md w-full max-h-[88dvh] sm:max-h-[90dvh] flex flex-col p-5 sm:p-7 shadow-2xl border border-slate-100 relative overflow-hidden">
        <button
          onClick={onClose}
          className="absolute left-5 top-5 p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors z-10 cursor-pointer"
        >
          <X size={20} />
        </button>

        <div className="flex items-center gap-3 mb-4 shrink-0">
          <div className="w-11 h-11 rounded-2xl bg-blue-100 text-blue-700 flex items-center justify-center shrink-0">
            <ClipboardCheck size={22} />
          </div>
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-800">
              انبارگردانی و مغایرت‌گیری
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              تطبیق موجودی سیستمی با موجودی فیزیکی واقعی انبار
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
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">انتخاب انبار *</label>
            <select
              value={warehouseId || ''}
              onChange={e => setWarehouseId(Number(e.target.value))}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs sm:text-sm font-bold outline-none"
              required
            >
              {warehouses.map(w => (
                <option key={w.id} value={w.id}>
                  {w.name} ({w.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">انتخاب کالا / ماده اولیه *</label>
            <select
              value={materialId || ''}
              onChange={e => setMaterialId(Number(e.target.value))}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs sm:text-sm font-bold outline-none"
              required
            >
              {visibleMaterials.map(m => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.code})
                </option>
              ))}
              {visibleMaterials.length === 0 && (
                <option value="" disabled>هیچ کالایی برای این انبار تعریف نشده است</option>
              )}
            </select>
          </div>

          {/* Current vs Actual Comparison */}
          <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200 grid grid-cols-2 gap-3 text-center">
            <div>
              <span className="text-[11px] text-slate-500 block mb-1">موجودی فعلی سیستم</span>
              <span className="text-sm font-bold text-slate-800 font-mono">
                {formatQuantityWithSubUnit(currentSystemQty, selectedMaterial?.unit)}
              </span>
            </div>

            <div>
              <span className="text-[11px] text-slate-500 block mb-1">مغایرت محاسبه‌شده</span>
              <span className={`text-sm font-bold font-mono ${
                diff > 0 ? 'text-emerald-600' : diff < 0 ? 'text-rose-600' : 'text-slate-600'
              }`}>
                {diff > 0 ? `+${diff}` : diff} {selectedMaterial?.unit}
              </span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              موجودی فیزیکی شمارش‌شده در انبار ({selectedMaterial?.unit}) *
            </label>
            <input
              type="number"
              step="any"
              min="0"
              value={actualQuantity !== undefined ? actualQuantity : ''}
              onChange={e => setActualQuantity(e.target.value ? parseFloat(e.target.value) : undefined)}
              placeholder="مثلا 28"
              className="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-white font-bold text-base text-center font-mono outline-none"
              dir="ltr"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">علت و شرح مغایرت</label>
            <input
              type="text"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="مثال: انبارگردانی دوره‌ای، ضایعات و افت ناشی از رطوبت یا ..."
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-3 pt-3 mt-2 border-t border-slate-100 sticky bottom-0 bg-white pb-1 z-10">
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 font-bold text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs shadow-md shadow-blue-500/20 flex items-center gap-2 cursor-pointer"
            >
              <Save size={16} />
              <span>{isSubmitting ? 'در حال ثبت...' : 'ثبت تعدیل انبارگردانی'}</span>
            </button>
          </div>
        </form>
        </div>
      </div>
    </div>
  );
}

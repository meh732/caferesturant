import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RawMaterial, Warehouse } from '../../lib/db';
import { acquireServerSyncHold } from '../../lib/serverSync';
import {
  applyBulkMaterialWarehouseAssignments,
  areWarehouseScopesEqual,
  formatMaterialWarehouseScopeLabel,
  getEffectiveMaterialWarehouseIds,
  isMaterialVisibleInWarehouse,
  normalizeAllowedWarehouseIds,
  toggleMaterialInSingleWarehouse,
} from '../../lib/warehouseVisibility';
import {
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Layers,
  Package,
  Save,
  Search,
  X,
} from 'lucide-react';

interface MaterialWarehouseAssignmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  warehouses: Warehouse[];
  rawMaterials: RawMaterial[];
  initialWarehouseId?: number | null;
  onSaved?: (changedCount: number) => void;
}

type AssignmentTab = 'by_warehouse' | 'bulk_items';
type StatusFilter = 'all' | 'visible' | 'hidden';

export default function MaterialWarehouseAssignmentModal({
  isOpen,
  onClose,
  warehouses,
  rawMaterials,
  initialWarehouseId,
  onSaved,
}: MaterialWarehouseAssignmentModalProps) {
  const [activeTab, setActiveTab] = useState<AssignmentTab>('by_warehouse');
  const [activeWarehouseId, setActiveWarehouseId] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Draft map for by_warehouse mode: materialId -> allowedWarehouseIds (undefined = all)
  const [draftScopes, setDraftScopes] = useState<Record<number, number[] | undefined>>({});

  // Multi-select state for bulk_items mode
  const [selectedMaterialIds, setSelectedMaterialIds] = useState<Set<number>>(() => new Set());
  const [bulkScopeMode, setBulkScopeMode] = useState<'all' | 'selected'>('selected');
  const [bulkWarehouseIds, setBulkWarehouseIds] = useState<number[]>([]);

  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  // Pause background server sync pulls while user is selecting items inside this modal
  // (outgoing saves still push to server immediately on Save).
  useEffect(() => {
    if (!isOpen) return;
    return acquireServerSyncHold('material_warehouse_assignment');
  }, [isOpen]);

  // Initialize modal state strictly on false -> true transition so ticks/drafts NEVER wipe while open
  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) {
      // Only fill activeWarehouseId if warehouses finished loading after open
      if (activeWarehouseId === 0 && warehouses.length > 0) {
        const firstValidWh =
          initialWarehouseId && warehouses.some((w) => w.id === initialWarehouseId)
            ? initialWarehouseId
            : warehouses[0]?.id || 0;
        setActiveWarehouseId(firstValidWh);
        setBulkWarehouseIds((prev) => (prev.length === 0 && firstValidWh ? [firstValidWh] : prev));
      }
      return;
    }

    wasOpenRef.current = true;

    const firstValidWh =
      initialWarehouseId && warehouses.some((w) => w.id === initialWarehouseId)
        ? initialWarehouseId
        : warehouses[0]?.id || 0;

    setActiveWarehouseId(firstValidWh);
    setBulkWarehouseIds(firstValidWh ? [firstValidWh] : []);
    setBulkScopeMode('selected');
    setSelectedMaterialIds(new Set());
    setSearchQuery('');
    setCategoryFilter('all');
    setStatusFilter('all');
    setErrorMsg(null);

    const initialDraft: Record<number, number[] | undefined> = {};
    rawMaterials.forEach((m) => {
      if (m.id) {
        initialDraft[m.id] = Array.isArray(m.allowedWarehouseIds)
          ? m.allowedWarehouseIds.map(Number)
          : undefined;
      }
    });
    setDraftScopes(initialDraft);
  }, [isOpen, initialWarehouseId, warehouses, rawMaterials, activeWarehouseId]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    rawMaterials.forEach((m) => {
      if (m.category) set.add(m.category);
    });
    return Array.from(set);
  }, [rawMaterials]);

  const dirtyMaterialIds = useMemo(() => {
    const ids: number[] = [];
    rawMaterials.forEach((m) => {
      if (!m.id) return;
      if (!(m.id in draftScopes)) return;
      const draft = draftScopes[m.id];
      if (!areWarehouseScopesEqual(m.allowedWarehouseIds, draft)) {
        ids.push(m.id);
      }
    });
    return ids;
  }, [rawMaterials, draftScopes]);

  const filteredMaterials = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rawMaterials.filter((m) => {
      if (!m.id) return false;
      if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;

      if (activeTab === 'by_warehouse' && activeWarehouseId > 0 && statusFilter !== 'all') {
        const draftScope =
          m.id in draftScopes ? draftScopes[m.id] : m.allowedWarehouseIds;
        const visible = isMaterialVisibleInWarehouse(
          { allowedWarehouseIds: draftScope },
          activeWarehouseId
        );
        if (statusFilter === 'visible' && !visible) return false;
        if (statusFilter === 'hidden' && visible) return false;
      }

      if (q) {
        return (
          m.name.toLowerCase().includes(q) ||
          m.code.toLowerCase().includes(q) ||
          m.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [
    rawMaterials,
    searchQuery,
    categoryFilter,
    activeTab,
    activeWarehouseId,
    statusFilter,
    draftScopes,
  ]);

  const warehouseStats = useMemo(() => {
    const map = new Map<number, number>();
    warehouses.forEach((w) => {
      if (!w.id) return;
      let count = 0;
      rawMaterials.forEach((m) => {
        if (!m.id) return;
        const scope = m.id in draftScopes ? draftScopes[m.id] : m.allowedWarehouseIds;
        if (isMaterialVisibleInWarehouse({ allowedWarehouseIds: scope }, w.id)) {
          count++;
        }
      });
      map.set(w.id, count);
    });
    return map;
  }, [warehouses, rawMaterials, draftScopes]);

  if (!isOpen) return null;

  const getDraftScopeForMaterial = (m: RawMaterial): number[] | undefined => {
    if (m.id && m.id in draftScopes) {
      return draftScopes[m.id];
    }
    return m.allowedWarehouseIds;
  };

  const handleToggleSingleWarehouseItem = (mat: RawMaterial) => {
    if (!mat.id || !activeWarehouseId) return;
    const curScope = getDraftScopeForMaterial(mat);
    const currentlyIncluded = isMaterialVisibleInWarehouse(
      { allowedWarehouseIds: curScope },
      activeWarehouseId
    );
    const nextScope = toggleMaterialInSingleWarehouse(
      { allowedWarehouseIds: curScope },
      activeWarehouseId,
      !currentlyIncluded,
      warehouses
    );
    setDraftScopes((prev) => ({
      ...prev,
      [mat.id!]: nextScope,
    }));
  };

  const handleBatchToggleFilteredInWarehouse = (include: boolean) => {
    if (!activeWarehouseId || filteredMaterials.length === 0) return;
    setDraftScopes((prev) => {
      const next = { ...prev };
      filteredMaterials.forEach((m) => {
        if (!m.id) return;
        const curScope = m.id in next ? next[m.id] : m.allowedWarehouseIds;
        next[m.id] = toggleMaterialInSingleWarehouse(
          { allowedWarehouseIds: curScope },
          activeWarehouseId,
          include,
          warehouses
        );
      });
      return next;
    });
  };

  const handleSetFilteredAllWarehousesMode = () => {
    if (filteredMaterials.length === 0) return;
    setDraftScopes((prev) => {
      const next = { ...prev };
      filteredMaterials.forEach((m) => {
        if (m.id) next[m.id] = undefined;
      });
      return next;
    });
  };

  const handleSaveByWarehouse = async () => {
    if (isSaving || dirtyMaterialIds.length === 0) return;
    setIsSaving(true);
    setErrorMsg(null);
    try {
      const updates = dirtyMaterialIds.map((id) => ({
        materialId: id,
        allowedWarehouseIds: draftScopes[id],
      }));
      const changed = await applyBulkMaterialWarehouseAssignments(updates, warehouses);
      if (onSaved) onSaved(changed);
      onClose();
    } catch (err: any) {
      console.error('Failed to update warehouse visibility:', err);
      setErrorMsg('خطا در ذخیره تنظیمات انبارها: ' + (err?.message || 'نامشخص'));
    } finally {
      setIsSaving(false);
    }
  };

  const toggleBulkSelectedMaterial = (id: number) => {
    setSelectedMaterialIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllFilteredSelection = () => {
    const allSelected =
      filteredMaterials.length > 0 &&
      filteredMaterials.every((m) => m.id && selectedMaterialIds.has(m.id));
    setSelectedMaterialIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        filteredMaterials.forEach((m) => m.id && next.delete(m.id));
      } else {
        filteredMaterials.forEach((m) => m.id && next.add(m.id));
      }
      return next;
    });
  };

  const toggleBulkTargetWarehouse = (whId: number) => {
    setBulkWarehouseIds((prev) =>
      prev.includes(whId) ? prev.filter((id) => id !== whId) : [...prev, whId]
    );
  };

  const handleApplyBulkItems = async () => {
    setErrorMsg(null);
    if (selectedMaterialIds.size === 0) {
      setErrorMsg('لطفاً حداقل یک کالا را از لیست انتخاب کنید.');
      return;
    }
    if (bulkScopeMode === 'selected' && bulkWarehouseIds.length === 0) {
      setErrorMsg('لطفاً حداقل یک انبار را انتخاب کنید یا گزینه «همه انبارها» را برگزینید.');
      return;
    }

    setIsSaving(true);
    try {
      const normalizedScope = normalizeAllowedWarehouseIds(
        bulkScopeMode,
        bulkWarehouseIds,
        warehouses
      );
      const updates = Array.from(selectedMaterialIds).map((materialId) => ({
        materialId,
        allowedWarehouseIds: normalizedScope,
      }));
      const changed = await applyBulkMaterialWarehouseAssignments(updates, warehouses);
      if (onSaved) onSaved(changed);
      onClose();
    } catch (err: any) {
      console.error('Failed bulk warehouse assignment:', err);
      setErrorMsg('خطا در اعمال گروهی انبارها: ' + (err?.message || 'نامشخص'));
    } finally {
      setIsSaving(false);
    }
  };

  const activeWarehouseName =
    warehouses.find((w) => w.id === activeWarehouseId)?.name || 'انبار انتخاب‌شده';

  return (
    <div
      className="fixed inset-0 z-[110] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/60 backdrop-blur-xs overflow-hidden"
      dir="rtl"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving) onClose();
      }}
    >
      <div
        className="bg-white w-full sm:max-w-5xl rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-100 max-h-[94dvh] sm:max-h-[90dvh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 bg-white">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
              <Building2 size={20} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-lg font-bold text-slate-900 truncate">
                تعیین انبارهای مجاز و محل نمایش کالاها
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-500 truncate">
                تنظیم سریع این‌که هر کالا در کدام انبارها نمایش داده شود و در کدام انبارها اسمش نیاید
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="w-9 h-9 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            <X size={20} />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="px-4 sm:px-6 pt-3 pb-2 bg-slate-50/70 border-b border-slate-200 shrink-0">
          <div className="grid grid-cols-2 gap-2 p-1 bg-slate-200/70 rounded-2xl max-w-xl">
            <button
              type="button"
              onClick={() => {
                setActiveTab('by_warehouse');
                setErrorMsg(null);
              }}
              className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                activeTab === 'by_warehouse'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Building2 size={15} />
              <span>مدیریت سریع هر انبار (تک‌کلیک)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('bulk_items');
                setErrorMsg(null);
              }}
              className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                activeTab === 'bulk_items'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers size={15} />
              <span>انتخاب گروهی کالا ← انبارها</span>
            </button>
          </div>
        </div>

        {/* Main Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {errorMsg && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs font-bold flex items-center gap-2">
              <AlertCircle size={16} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {warehouses.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-xs">
              ابتدا حداقل یک انبار در سیستم تعریف کنید.
            </div>
          ) : (
            <>
              {/* TAB 1: BY WAREHOUSE (FAST TOGGLE) */}
              {activeTab === 'by_warehouse' && (
                <div className="space-y-3">
                  {/* Warehouse Selector Pills */}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1.5">
                      ۱. انبار مورد نظر را انتخاب کنید تا کالاهای مجاز آن را مدیریت کنید:
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {warehouses.map((w) => {
                        const whId = w.id!;
                        const isCur = whId === activeWarehouseId;
                        const count = warehouseStats.get(whId) ?? 0;
                        return (
                          <button
                            key={whId}
                            type="button"
                            onClick={() => setActiveWarehouseId(whId)}
                            className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-2 transition-all cursor-pointer ${
                              isCur
                                ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                                : 'bg-white text-slate-700 border-slate-200 hover:border-indigo-300'
                            }`}
                          >
                            <span>{w.name}</span>
                            <span
                              className={`text-[10px] font-mono px-2 py-0.5 rounded-full ${
                                isCur
                                  ? 'bg-white/20 text-white'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {count} / {rawMaterials.length}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Quick Batch Actions for Currently Filtered List */}
                  <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-indigo-50/70 border border-indigo-200/80">
                    <span className="text-[11px] font-bold text-indigo-950">
                      عملیات سریع روی لیست فیلترشده ({filteredMaterials.length} قلم) در «{activeWarehouseName}»:
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleBatchToggleFilteredInWarehouse(true)}
                        disabled={filteredMaterials.length === 0}
                        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        <Eye size={13} />
                        <span>فعال‌سازی همه در این انبار</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBatchToggleFilteredInWarehouse(false)}
                        disabled={filteredMaterials.length === 0}
                        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        <EyeOff size={13} />
                        <span>حذف همه از این انبار</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleSetFilteredAllWarehousesMode}
                        disabled={filteredMaterials.length === 0}
                        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-[11px] font-bold cursor-pointer disabled:opacity-40"
                        title="بازگردانی این کالاها به حالت پیش‌فرض (همه انبارها)"
                      >
                        بازنشانی به همه انبارها
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: BULK ITEMS -> UNLIMITED WAREHOUSES */}
              {activeTab === 'bulk_items' && (
                <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-200/80 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <span className="text-xs font-bold text-indigo-950">
                      ابتدا انبارهای مقصد را انتخاب کنید (محدودیتی در تعداد انتخاب وجود ندارد)، سپس کالاهای زیر را تیک بزنید:
                    </span>
                    <span className="text-[11px] font-bold bg-indigo-600 text-white px-2.5 py-1 rounded-lg self-start sm:self-auto">
                      {selectedMaterialIds.size} کالا انتخاب شده
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-w-lg">
                    <button
                      type="button"
                      onClick={() => setBulkScopeMode('all')}
                      className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                        bulkScopeMode === 'all'
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      فعال در همه انبارها (بدون محدودیت)
                    </button>
                    <button
                      type="button"
                      onClick={() => setBulkScopeMode('selected')}
                      className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                        bulkScopeMode === 'selected'
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-700 border-slate-200'
                      }`}
                    >
                      فقط انبارهای انتخاب‌شده ({bulkWarehouseIds.length})
                    </button>
                  </div>

                  {bulkScopeMode === 'selected' && (
                    <div className="flex flex-wrap gap-2">
                      {warehouses.map((w) => {
                        const whId = w.id!;
                        const checked = bulkWarehouseIds.includes(whId);
                        return (
                          <button
                            key={whId}
                            type="button"
                            onClick={() => toggleBulkTargetWarehouse(whId)}
                            className={`min-h-[40px] px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-2 transition-all cursor-pointer ${
                              checked
                                ? 'bg-white border-indigo-500 ring-1 ring-indigo-300 text-indigo-950'
                                : 'bg-white/60 border-slate-200 text-slate-400 hover:text-slate-700'
                            }`}
                          >
                            <span
                              className={`w-4 h-4 rounded flex items-center justify-center border ${
                                checked
                                  ? 'bg-indigo-600 border-indigo-600 text-white'
                                  : 'bg-white border-slate-300 text-transparent'
                              }`}
                            >
                              <Check size={12} />
                            </span>
                            <span>{w.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Shared Filter Bar */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative flex-1">
                  <Search
                    size={15}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="جستجوی نام یا کد کالا (مثلاً خیار، BL-3)..."
                    className="w-full min-h-[42px] pr-9 pl-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-indigo-500 outline-none text-xs"
                  />
                </div>

                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold outline-none"
                >
                  <option value="all">همه دسته‌بندی‌ها</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>

                {activeTab === 'by_warehouse' ? (
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                    className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold outline-none"
                  >
                    <option value="all">همه وضعیت‌ها</option>
                    <option value="visible">فقط فعال در این انبار</option>
                    <option value="hidden">فقط مخفی در این انبار</option>
                  </select>
                ) : (
                  <button
                    type="button"
                    onClick={toggleAllFilteredSelection}
                    disabled={filteredMaterials.length === 0}
                    className="min-h-[42px] px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer shrink-0 disabled:opacity-40"
                  >
                    {filteredMaterials.length > 0 &&
                    filteredMaterials.every((m) => m.id && selectedMaterialIds.has(m.id))
                      ? 'لغو انتخاب لیست'
                      : 'انتخاب همه لیست'}
                  </button>
                )}
              </div>

              {/* Materials List (Desktop + Mobile Touch Friendly Cards/Grid) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {filteredMaterials.map((mat) => {
                  const id = mat.id!;
                  if (activeTab === 'by_warehouse') {
                    const draftScope = getDraftScopeForMaterial(mat);
                    const isVisibleHere = isMaterialVisibleInWarehouse(
                      { allowedWarehouseIds: draftScope },
                      activeWarehouseId
                    );
                    const isDirty = !areWarehouseScopesEqual(
                      mat.allowedWarehouseIds,
                      draftScope
                    );
                    const scopeLabel = formatMaterialWarehouseScopeLabel(
                      { allowedWarehouseIds: draftScope },
                      warehouses
                    );

                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => handleToggleSingleWarehouseItem(mat)}
                        className={`min-h-[58px] p-3 rounded-2xl border text-right flex items-center justify-between gap-3 transition-all cursor-pointer active:scale-[0.99] ${
                          isVisibleHere
                            ? isDirty
                              ? 'bg-emerald-50/70 border-emerald-400 ring-1 ring-emerald-200'
                              : 'bg-white border-slate-200 hover:border-indigo-300'
                            : isDirty
                            ? 'bg-rose-50/70 border-rose-300'
                            : 'bg-slate-50/90 border-slate-200/80 opacity-80 hover:opacity-100'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 border ${
                              isVisibleHere
                                ? 'bg-emerald-600 border-emerald-600 text-white'
                                : 'bg-white border-rose-300 text-rose-500'
                            }`}
                          >
                            {isVisibleHere ? <Check size={15} /> : <EyeOff size={14} />}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-bold text-slate-900 truncate">
                                {mat.name}
                              </span>
                              <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                {mat.code}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 truncate mt-0.5">
                              {mat.category} • انبارهای مجاز: {scopeLabel}
                            </div>
                          </div>
                        </div>

                        <span
                          className={`px-2.5 py-1 rounded-lg text-[10px] font-bold shrink-0 ${
                            isVisibleHere
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {isVisibleHere ? 'نمایش در انبار' : 'عدم نمایش'}
                        </span>
                      </button>
                    );
                  }

                  // TAB 2: BULK ITEMS CHECKLIST
                  const isChecked = selectedMaterialIds.has(id);
                  const currentLabel = formatMaterialWarehouseScopeLabel(mat, warehouses);
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => toggleBulkSelectedMaterial(id)}
                      className={`min-h-[58px] p-3 rounded-2xl border text-right flex items-center justify-between gap-3 transition-all cursor-pointer active:scale-[0.99] ${
                        isChecked
                          ? 'bg-indigo-50/70 border-indigo-400 ring-1 ring-indigo-200'
                          : 'bg-white border-slate-200 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 border ${
                            isChecked
                              ? 'bg-indigo-600 border-indigo-600 text-white'
                              : 'bg-white border-slate-300 text-transparent'
                          }`}
                        >
                          <Check size={14} />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-bold text-slate-900 truncate">
                              {mat.name}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400 shrink-0">
                              {mat.code}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-500 truncate mt-0.5">
                            {mat.category} • فعلی: {currentLabel}
                          </div>
                        </div>
                      </div>
                      <span className="text-[10px] font-medium text-slate-400 shrink-0">
                        {mat.unit}
                      </span>
                    </button>
                  );
                })}

                {filteredMaterials.length === 0 && (
                  <div className="col-span-full py-10 text-center text-xs text-slate-400 bg-slate-50 rounded-2xl border border-slate-200">
                    هیچ کالایی با فیلتر انتخابی یافت نشد.
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shrink-0">
          {activeTab === 'by_warehouse' ? (
            <>
              <div className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
                {dirtyMaterialIds.length > 0 ? (
                  <>
                    <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
                    <span>
                      تغییرات در صف ذخیره برای{' '}
                      <strong className="text-slate-900">{dirtyMaterialIds.length}</strong> کالا
                    </span>
                  </>
                ) : (
                  <span>روی هر کالا بزنید تا حضور یا عدم نمایش آن در «{activeWarehouseName}» تغییر کند.</span>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={onClose}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 font-bold text-xs cursor-pointer"
                >
                  بستن
                </button>
                <button
                  type="button"
                  disabled={isSaving || dirtyMaterialIds.length === 0}
                  onClick={handleSaveByWarehouse}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 cursor-pointer"
                >
                  <Save size={15} />
                  <span>
                    {isSaving
                      ? 'در حال ذخیره...'
                      : `ذخیره تغییرات (${dirtyMaterialIds.length} کالا)`}
                  </span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="text-xs font-semibold text-slate-600">
                {selectedMaterialIds.size > 0
                  ? `${selectedMaterialIds.size} کالا آماده اعمال تنظیمات انبار است.`
                  : 'حداقل یک کالا را برای تغییر دسته‌جمعی انتخاب کنید.'}
              </div>
              <div className="flex items-center justify-end gap-2 shrink-0">
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={onClose}
                  className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 font-bold text-xs cursor-pointer"
                >
                  بستن
                </button>
                <button
                  type="button"
                  disabled={isSaving || selectedMaterialIds.size === 0}
                  onClick={handleApplyBulkItems}
                  className="min-h-[42px] px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 cursor-pointer"
                >
                  <Save size={15} />
                  <span>
                    {isSaving
                      ? 'در حال اعمال...'
                      : `اعمال روی ${selectedMaterialIds.size} کالا`}
                  </span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

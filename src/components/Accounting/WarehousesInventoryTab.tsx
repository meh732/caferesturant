import React, { useState, useMemo, useEffect, useRef } from 'react';
import { db, Warehouse, RawMaterial, WarehouseStock, stepWarehouseStockDelta, zeroOutResidualWarehouseStocks } from '../../lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatCurrency, formatQuantityWithSubUnit, getCurrencyLabel, toSafeQty } from '../../lib/utils';
import { useAuth } from '../../context/AuthContext';
import { triggerServerDbSync } from '../../lib/serverSync';
import {
  formatMaterialWarehouseScopeLabel,
  getEffectiveMaterialWarehouseIds,
  isMaterialVisibleInWarehouse,
  isMaterialWarehouseRestricted,
} from '../../lib/warehouseVisibility';
import { 
  Building2, Package, ArrowLeftRight, ClipboardCheck, Plus, Minus, Search, Filter, 
  AlertTriangle, CheckCircle2, TrendingDown, Layers, DollarSign, Edit2, Trash2, 
  Eye, ShieldCheck, MapPin, Phone, User, ArrowDownRight, ArrowUpRight, SlidersHorizontal, X, FileSpreadsheet,
  ArrowUpDown, ArrowUp, ArrowDown, Flame, ShoppingCart
} from 'lucide-react';
import RawMaterialCategoryModal from './RawMaterialCategoryModal';
import MaterialWarehouseAssignmentModal from './MaterialWarehouseAssignmentModal';
import MigrateSalesWarehouseModal from './MigrateSalesWarehouseModal';
import PaginationBar, { paginateItems } from '../Common/PaginationBar';
import { setDefaultWarehouseRole, WarehouseDefaultRole } from '../../lib/warehouseMigrationService';

interface WarehousesInventoryTabProps {
  onOpenNewWarehouse: () => void;
  onEditWarehouse: (warehouse: Warehouse) => void;
  onOpenNewMaterial: () => void;
  onEditMaterial: (material: RawMaterial) => void;
  onOpenNewTransfer: () => void;
  onOpenAdjustModal: (whId?: number, matId?: number) => void;
  onSelectKardexMaterial?: (matId: number) => void;
  canEdit?: boolean;
  canDelete?: boolean;
}

type InnerView = 'live_matrix' | 'warehouses' | 'materials';
type MatrixSortKey =
  | 'code'
  | 'name'
  | 'category'
  | 'unit'
  | 'kitchenQty'
  | 'centralQty'
  | 'activeQty'
  | 'minAlert'
  | 'status'
  | 'unitCost'
  | 'totalVal';
type CatalogSortKey =
  | 'code'
  | 'name'
  | 'category'
  | 'scope'
  | 'unit'
  | 'unitPrice'
  | 'weightedAveragePrice'
  | 'minStockAlert'
  | 'totalQty';
type SortDir = 'asc' | 'desc';

const compareFaNumeric = (a: string, b: string) =>
  (a || '').localeCompare(b || '', 'fa', { numeric: true, sensitivity: 'base' });

const renderQuantityLines = (qty: number, unit: string) => {
  const formatted = formatQuantityWithSubUnit(qty, unit);
  const match = formatted.match(/^(.+?)\s*\(([^)]+)\)$/);
  if (!match) {
    return <span className="whitespace-nowrap tabular-nums">{formatted}</span>;
  }
  return (
    <span className="inline-flex flex-col items-center leading-tight">
      <span className="whitespace-nowrap tabular-nums">{match[1].trim()}</span>
      <span className="text-[10px] font-medium opacity-70 whitespace-nowrap tabular-nums mt-0.5">
        ({match[2].trim()})
      </span>
    </span>
  );
};

export default function WarehousesInventoryTab({
  onOpenNewWarehouse,
  onEditWarehouse,
  onOpenNewMaterial,
  onEditMaterial,
  onOpenNewTransfer,
  onOpenAdjustModal,
  onSelectKardexMaterial,
  canEdit = true,
  canDelete = true,
}: WarehousesInventoryTabProps) {
  const { can } = useAuth();
  const canEditMat = canEdit && can('stock_manage_materials');
  const canAdjustStock = canEdit && (can('stock_adjust') || can('stock_manage_materials'));
  const canManageWh = canEdit && can('stock_manage_warehouses');
  const [innerView, setInnerView] = useState<InnerView>('live_matrix');
  const [selectedWhFilter, setSelectedWhFilter] = useState<number | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [onlyLowStock, setOnlyLowStock] = useState(false);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [isAssignmentModalOpen, setIsAssignmentModalOpen] = useState(false);
  const [assignmentInitialWhId, setAssignmentInitialWhId] = useState<number | null>(null);
  const [assignmentNotice, setAssignmentNotice] = useState<string | null>(null);
  const [isOutOfScopeModalOpen, setIsOutOfScopeModalOpen] = useState(false);
  const [isCleaningOutOfScope, setIsCleaningOutOfScope] = useState(false);
  const [isMigrateSalesModalOpen, setIsMigrateSalesModalOpen] = useState(false);
  const [migrateTargetWhId, setMigrateTargetWhId] = useState<number | null>(null);
  const [isUpdatingDefaultRole, setIsUpdatingDefaultRole] = useState<WarehouseDefaultRole | null>(null);
  const [matrixSortKey, setMatrixSortKey] = useState<MatrixSortKey>('code');
  const [matrixSortDir, setMatrixSortDir] = useState<SortDir>('asc');
  const [matrixPage, setMatrixPage] = useState<number>(1);
  const [matrixPageSize, setMatrixPageSize] = useState<number>(25);
  const [catalogSortKey, setCatalogSortKey] = useState<CatalogSortKey>('code');
  const [catalogSortDir, setCatalogSortDir] = useState<SortDir>('asc');
  const [catalogSearchQuery, setCatalogSearchQuery] = useState<string>('');
  const [catalogPage, setCatalogPage] = useState<number>(1);
  const [catalogPageSize, setCatalogPageSize] = useState<number>(25);
  const matrixTableRef = useRef<HTMLDivElement>(null);
  const catalogTableRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMatrixPage(1);
  }, [selectedWhFilter, searchQuery, categoryFilter, onlyLowStock, matrixSortKey, matrixSortDir]);

  useEffect(() => {
    setCatalogPage(1);
  }, [catalogSearchQuery, catalogSortKey, catalogSortDir]);

  // Queries
  const warehouses = useLiveQuery(() => db.warehouses.toArray()) || [];
  const rawMaterials = useLiveQuery(() => db.rawMaterials.toArray()) || [];
  const warehouseStocks = useLiveQuery(() => db.warehouseStocks.toArray()) || [];
  const dbCategories = useLiveQuery(() => db.rawMaterialCategories.toArray().then(cats => cats.sort((a, b) => (a.order ?? a.id ?? 0) - (b.order ?? b.id ?? 0))), []) || [];

  // Map of (warehouseId + '_' + materialId) -> quantity
  const stockMap = useMemo(() => {
    const map = new Map<string, number>();
    warehouseStocks.forEach(s => {
      const key = `${s.warehouseId}_${s.materialId}`;
      map.set(key, toSafeQty((map.get(key) || 0) + (Number(s.quantity) || 0)));
    });
    return map;
  }, [warehouseStocks]);

  // Total quantity across all warehouses per materialId
  const totalStockPerMaterial = useMemo(() => {
    const map = new Map<number, number>();
    warehouseStocks.forEach(s => {
      const prev = map.get(s.materialId) || 0;
      map.set(s.materialId, toSafeQty(prev + (Number(s.quantity) || 0)));
    });
    return map;
  }, [warehouseStocks]);

  // Detect any non-zero residual balances residing in disallowed, inactive, or deleted warehouses
  const outOfScopeResidualEntries = useMemo(() => {
    const whById = new Map<number, Warehouse>();
    warehouses.forEach(w => { if (w.id) whById.set(Number(w.id), w); });
    const matById = new Map<number, RawMaterial>();
    rawMaterials.forEach(m => { if (m.id) matById.set(Number(m.id), m); });

    const list: Array<{
      warehouseId: number;
      warehouseName: string;
      materialId: number;
      materialName: string;
      unit: string;
      quantity: number;
      reasonLabel: string;
    }> = [];

    stockMap.forEach((qty, key) => {
      if (Math.abs(qty) <= 0.0001) return;
      const [whStr, matStr] = key.split('_');
      const whId = Number(whStr);
      const matId = Number(matStr);
      const wh = whById.get(whId);
      const mat = matById.get(matId);

      let reasonLabel = '';
      if (!mat) {
        reasonLabel = 'کالای حذف‌شده';
      } else if (!wh) {
        reasonLabel = 'انبار حذف‌شده';
      } else if (wh.isActive === false) {
        reasonLabel = 'انبار غیرفعال';
      } else if (!isMaterialVisibleInWarehouse(mat, whId)) {
        reasonLabel = 'خارج از انبارهای مجاز کالا';
      }

      if (reasonLabel) {
        list.push({
          warehouseId: whId,
          warehouseName: wh?.name || `انبار #${whId}`,
          materialId: matId,
          materialName: mat?.name || `کالا #${matId}`,
          unit: mat?.unit || 'واحد',
          quantity: qty,
          reasonLabel,
        });
      }
    });

    return list;
  }, [stockMap, warehouses, rawMaterials]);

  const outOfScopeByMaterialId = useMemo(() => {
    const map = new Map<number, typeof outOfScopeResidualEntries>();
    outOfScopeResidualEntries.forEach(entry => {
      const existing = map.get(entry.materialId) || [];
      existing.push(entry);
      map.set(entry.materialId, existing);
    });
    return map;
  }, [outOfScopeResidualEntries]);

  // Total inventory valuation (ریالی) across all warehouses
  const totalInventoryValuation = useMemo(() => {
    let sum = 0;
    rawMaterials.forEach(m => {
      if (!m.id) return;
      const totalQty = totalStockPerMaterial.get(m.id) || 0;
      const unitCost = m.weightedAveragePrice || m.unitPrice || 0;
      sum += (Math.max(0, totalQty) * unitCost);
    });
    return Math.round(sum);
  }, [rawMaterials, totalStockPerMaterial]);

  // Valuation per warehouse
  const valuationPerWarehouse = useMemo(() => {
    const map = new Map<number, number>();
    warehouses.forEach(w => {
      if (!w.id) return;
      let whSum = 0;
      warehouseStocks
        .filter(s => s.warehouseId === w.id)
        .forEach(s => {
          const mat = rawMaterials.find(m => m.id === s.materialId);
          const unitCost = mat ? (mat.weightedAveragePrice || mat.unitPrice || 0) : 0;
          whSum += (Math.max(0, s.quantity) * unitCost);
        });
      map.set(w.id, Math.round(whSum));
    });
    return map;
  }, [warehouses, warehouseStocks, rawMaterials]);

  // Low stock items count (only counts items assigned to >= 1 warehouse)
  const lowStockCount = useMemo(() => {
    let count = 0;
    rawMaterials.forEach(m => {
      if (!m.id) return;
      if (warehouses.length > 0 && getEffectiveMaterialWarehouseIds(m, warehouses).length === 0) {
        return;
      }
      const relevantQty = selectedWhFilter === 'all'
        ? (totalStockPerMaterial.get(m.id) || 0)
        : (isMaterialVisibleInWarehouse(m, selectedWhFilter) ? (stockMap.get(`${selectedWhFilter}_${m.id}`) || 0) : Infinity);
      if (selectedWhFilter !== 'all' && !isMaterialVisibleInWarehouse(m, selectedWhFilter)) {
        return;
      }
      if (relevantQty <= (m.minStockAlert || 10)) {
        count++;
      }
    });
    return count;
  }, [rawMaterials, totalStockPerMaterial, stockMap, selectedWhFilter, warehouses]);

  // Unique categories (combining configured categories and existing material categories)
  const categoriesList = useMemo(() => {
    const set = new Set<string>();
    dbCategories.forEach(c => { if (c.name) set.add(c.name); });
    rawMaterials.forEach(m => { if (m.category) set.add(m.category); });
    return Array.from(set);
  }, [rawMaterials, dbCategories]);

  const handleToggleMatrixSort = (key: MatrixSortKey) => {
    if (matrixSortKey === key) {
      setMatrixSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      const numericKeys: MatrixSortKey[] = ['kitchenQty', 'centralQty', 'activeQty', 'minAlert', 'unitCost', 'totalVal'];
      setMatrixSortKey(key);
      setMatrixSortDir(numericKeys.includes(key) ? 'desc' : 'asc');
    }
  };

  const handleToggleCatalogSort = (key: CatalogSortKey) => {
    if (catalogSortKey === key) {
      setCatalogSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      const numericKeys: CatalogSortKey[] = ['unitPrice', 'weightedAveragePrice', 'minStockAlert', 'totalQty'];
      setCatalogSortKey(key);
      setCatalogSortDir(numericKeys.includes(key) ? 'desc' : 'asc');
    }
  };

  const activeWarehouses = useMemo(
    () => warehouses.filter(w => w.id && w.isActive !== false),
    [warehouses]
  );
  const kitchenWh = useMemo(
    () => warehouses.find(w => w.isProductionDefault && w.isActive !== false) || warehouses.find(w => w.isProductionDefault),
    [warehouses]
  );
  const purchaseWh = useMemo(
    () => warehouses.find(w => w.isPurchaseDefault && w.isActive !== false) || warehouses.find(w => w.isPurchaseDefault),
    [warehouses]
  );
  const centralWh = useMemo(() => warehouses.find(w => w.type === 'central'), [warehouses]);

  // Filtered & sorted materials for Live Matrix table (strictly respects allowedWarehouseIds per warehouse)
  const displayedMaterials = useMemo(() => {
    const filtered = rawMaterials.filter(m => {
      if (!m.id) return false;
      const totalQty = totalStockPerMaterial.get(m.id) || 0;

      // Warehouse visibility filtering:
      // If a specific warehouse is selected, items NOT assigned to that warehouse do NOT appear at all.
      if (selectedWhFilter !== 'all') {
        if (!isMaterialVisibleInWarehouse(m, selectedWhFilter)) {
          return false;
        }
      } else if (warehouses.length > 0 && getEffectiveMaterialWarehouseIds(m, warehouses).length === 0 && totalQty === 0) {
        return false;
      }

      const specificQty = selectedWhFilter === 'all'
        ? totalQty
        : (stockMap.get(`${selectedWhFilter}_${m.id}`) || 0);

      // Low stock filter
      if (onlyLowStock && specificQty > (m.minStockAlert || 10)) {
        return false;
      }

      // Category filter
      if (categoryFilter !== 'all' && m.category !== categoryFilter) {
        return false;
      }

      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchesName = m.name.toLowerCase().includes(q);
        const matchesCode = m.code.toLowerCase().includes(q);
        const matchesCat = m.category.toLowerCase().includes(q);
        return matchesName || matchesCode || matchesCat;
      }

      return true;
    });

    const dir = matrixSortDir === 'asc' ? 1 : -1;
    const getStatusRank = (qty: number, minAlert: number) => {
      if (qty <= 0) return 0;
      if (qty <= minAlert) return 1;
      return 2;
    };

    return [...filtered].sort((a, b) => {
      const aId = a.id || 0;
      const bId = b.id || 0;
      const aTotalQty = totalStockPerMaterial.get(aId) || 0;
      const bTotalQty = totalStockPerMaterial.get(bId) || 0;
      const aActiveQty = selectedWhFilter === 'all' ? aTotalQty : (stockMap.get(`${selectedWhFilter}_${aId}`) || 0);
      const bActiveQty = selectedWhFilter === 'all' ? bTotalQty : (stockMap.get(`${selectedWhFilter}_${bId}`) || 0);
      const aUnitCost = a.weightedAveragePrice || a.unitPrice || 0;
      const bUnitCost = b.weightedAveragePrice || b.unitPrice || 0;
      const aTotalVal = Math.round(Math.max(0, aActiveQty) * aUnitCost);
      const bTotalVal = Math.round(Math.max(0, bActiveQty) * bUnitCost);

      switch (matrixSortKey) {
        case 'code':
          return dir * compareFaNumeric(a.code, b.code);
        case 'name':
          return dir * compareFaNumeric(a.name, b.name);
        case 'category':
          return dir * compareFaNumeric(a.category, b.category);
        case 'unit':
          return dir * compareFaNumeric(a.unit, b.unit);
        case 'kitchenQty': {
          const aq = kitchenWh?.id ? (stockMap.get(`${kitchenWh.id}_${aId}`) || 0) : 0;
          const bq = kitchenWh?.id ? (stockMap.get(`${kitchenWh.id}_${bId}`) || 0) : 0;
          return dir * (aq - bq);
        }
        case 'centralQty': {
          const aq = centralWh?.id ? (stockMap.get(`${centralWh.id}_${aId}`) || 0) : 0;
          const bq = centralWh?.id ? (stockMap.get(`${centralWh.id}_${bId}`) || 0) : 0;
          return dir * (aq - bq);
        }
        case 'activeQty':
          return dir * (aActiveQty - bActiveQty);
        case 'minAlert':
          return dir * ((a.minStockAlert || 10) - (b.minStockAlert || 10));
        case 'status':
          return dir * (getStatusRank(aActiveQty, a.minStockAlert || 10) - getStatusRank(bActiveQty, b.minStockAlert || 10));
        case 'unitCost':
          return dir * (aUnitCost - bUnitCost);
        case 'totalVal':
          return dir * (aTotalVal - bTotalVal);
        default:
          return 0;
      }
    });
  }, [rawMaterials, totalStockPerMaterial, stockMap, selectedWhFilter, onlyLowStock, categoryFilter, searchQuery, warehouses, matrixSortKey, matrixSortDir, kitchenWh, centralWh]);

  // Sorted & filtered materials for Materials Catalog table
  const sortedCatalogMaterials = useMemo(() => {
    const dir = catalogSortDir === 'asc' ? 1 : -1;
    const filtered = catalogSearchQuery.trim()
      ? rawMaterials.filter(m => {
          const q = catalogSearchQuery.trim().toLowerCase();
          return (
            m.name.toLowerCase().includes(q) ||
            m.code.toLowerCase().includes(q) ||
            m.category.toLowerCase().includes(q)
          );
        })
      : rawMaterials;

    return [...filtered].sort((a, b) => {
      switch (catalogSortKey) {
        case 'code':
          return dir * compareFaNumeric(a.code, b.code);
        case 'name':
          return dir * compareFaNumeric(a.name, b.name);
        case 'category':
          return dir * compareFaNumeric(a.category, b.category);
        case 'scope':
          return dir * compareFaNumeric(formatMaterialWarehouseScopeLabel(a, warehouses), formatMaterialWarehouseScopeLabel(b, warehouses));
        case 'unit':
          return dir * compareFaNumeric(a.unit, b.unit);
        case 'unitPrice':
          return dir * ((a.unitPrice || 0) - (b.unitPrice || 0));
        case 'weightedAveragePrice':
          return dir * ((a.weightedAveragePrice || a.unitPrice || 0) - (b.weightedAveragePrice || b.unitPrice || 0));
        case 'minStockAlert':
          return dir * ((a.minStockAlert || 10) - (b.minStockAlert || 10));
        case 'totalQty':
          return dir * ((totalStockPerMaterial.get(a.id || 0) || 0) - (totalStockPerMaterial.get(b.id || 0) || 0));
        default:
          return 0;
      }
    });
  }, [rawMaterials, warehouses, totalStockPerMaterial, catalogSearchQuery, catalogSortKey, catalogSortDir]);

  const { paginated: paginatedMaterials, safePage: safeMatrixPage } = useMemo(
    () => paginateItems(displayedMaterials, matrixPage, matrixPageSize),
    [displayedMaterials, matrixPage, matrixPageSize]
  );

  const { paginated: paginatedCatalogMaterials, safePage: safeCatalogPage } = useMemo(
    () => paginateItems(sortedCatalogMaterials, catalogPage, catalogPageSize),
    [sortedCatalogMaterials, catalogPage, catalogPageSize]
  );

  const handleDeleteWarehouse = async (id?: number) => {
    if (!id) return;
    const wh = warehouses.find(w => w.id === id);
    if (window.confirm(`آیا از حذف انبار "${wh?.name}" و موجودی‌های ثبت‌شده در آن اطمینان دارید؟`)) {
      await db.warehouseStocks.where('warehouseId').equals(id).delete();
      await db.warehouses.delete(id);

      // Clean deleted warehouse ID from any material's allowedWarehouseIds
      const affectedMats = rawMaterials.filter(
        m => m.id && Array.isArray(m.allowedWarehouseIds) && m.allowedWarehouseIds.includes(id)
      );
      if (affectedMats.length > 0) {
        await db.rawMaterials.bulkPut(
          affectedMats.map(m => ({
            ...m,
            allowedWarehouseIds: m.allowedWarehouseIds!.filter(wId => wId !== id),
          }))
        );
      }

      if (selectedWhFilter === id) {
        setSelectedWhFilter('all');
      }
      triggerServerDbSync(50);
    }
  };

  const handleDeleteMaterial = async (id?: number) => {
    if (!id) return;
    const mat = rawMaterials.find(m => m.id === id);
    if (window.confirm(`آیا از حذف ماده اولیه "${mat?.name}" و موجودی‌های آن اطمینان دارید؟`)) {
      await db.warehouseStocks.where('materialId').equals(id).delete();
      await db.rawMaterials.delete(id);
      triggerServerDbSync(50);
    }
  };

  const handleQuickStepStock = async (mat: RawMaterial, delta: number) => {
    if (!mat.id) return;
    const targetWh =
      selectedWhFilter !== 'all'
        ? warehouses.find(w => w.id === selectedWhFilter)
        : warehouses.find(w => w.isPurchaseDefault && isMaterialVisibleInWarehouse(mat, w.id)) ||
          warehouses.find(w => w.isProductionDefault && isMaterialVisibleInWarehouse(mat, w.id)) ||
          warehouses.find(w => isMaterialVisibleInWarehouse(mat, w.id)) ||
          warehouses[0];
    if (!targetWh?.id) return;
    await stepWarehouseStockDelta({
      warehouseId: targetWh.id,
      materialId: mat.id,
      delta,
      reason: delta > 0 ? `افزایش سریع موجودی (${mat.name})` : `کاهش سریع موجودی (${mat.name})`,
      referenceId: 'QUICK-ADJ',
    });
  };

  const handleChangeDefaultWarehouseRole = async (warehouseId: number, role: WarehouseDefaultRole) => {
    if (!warehouseId || !canManageWh || isUpdatingDefaultRole) return;
    setIsUpdatingDefaultRole(role);
    try {
      const updated = await setDefaultWarehouseRole(warehouseId, role);
      const roleLabel =
        role === 'production'
          ? 'انبار پیش‌فرض فروش، تولید و پخت‌وپز'
          : 'انبار پیش‌فرض ورود فاکتورهای خرید';
      setAssignmentNotice(`${roleLabel} با موفقیت به «${updated.name}» تغییر یافت.`);
      setTimeout(() => setAssignmentNotice(null), 6000);
    } catch (err: any) {
      console.error('Failed to change default warehouse role:', err);
      setAssignmentNotice(err?.message || 'خطا در تغییر انبار پیش‌فرض.');
      setTimeout(() => setAssignmentNotice(null), 6000);
    } finally {
      setIsUpdatingDefaultRole(null);
    }
  };

  const handleOpenMigrateSalesModal = (targetWhId?: number | null) => {
    setMigrateTargetWhId(targetWhId ?? kitchenWh?.id ?? activeWarehouses[0]?.id ?? null);
    setIsMigrateSalesModalOpen(true);
  };

  const handleZeroOutResidualEntries = async () => {
    if (outOfScopeResidualEntries.length === 0 || isCleaningOutOfScope) return;
    setIsCleaningOutOfScope(true);
    try {
      const cleaned = await zeroOutResidualWarehouseStocks(
        outOfScopeResidualEntries.map(e => ({ warehouseId: e.warehouseId, materialId: e.materialId })),
        'صفر کردن مانده باقی‌مانده در انبار غیرمجاز/حذف‌شده'
      );
      setIsOutOfScopeModalOpen(false);
      setAssignmentNotice(`${cleaned} ردیف مانده خارج از محدوده با ثبت سند تعدیل در کاردکس به صفر تنظیم شد.`);
      setTimeout(() => setAssignmentNotice(null), 6000);
    } finally {
      setIsCleaningOutOfScope(false);
    }
  };

  return (
    <div className="space-y-6">
      
      {/* KPI Cards Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-slate-500">
              {selectedWhFilter === 'all'
                ? 'ارزش کل موجودی انبارها'
                : `ارزش موجودی ${warehouses.find(w => w.id === selectedWhFilter)?.name || 'انبار انتخابی'}`}
            </span>
            <h3 className="text-xl font-bold text-slate-900 mt-1 font-mono">
              {formatCurrency(
                selectedWhFilter === 'all'
                  ? totalInventoryValuation
                  : (valuationPerWarehouse.get(selectedWhFilter) || 0)
              )}
            </h3>
            <span className="text-[11px] text-teal-600 font-bold mt-1 block">
              {selectedWhFilter === 'all'
                ? 'مجموع دارایی مواد اولیه'
                : `کل مجموعه انبارها: ${formatCurrency(totalInventoryValuation)}`}
            </span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center">
            <DollarSign size={24} />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-slate-500">تعداد انبارهای فعال</span>
            <h3 className="text-xl font-bold text-slate-900 mt-1 font-mono">
              {warehouses.length} انبار
            </h3>
            <span className="text-[11px] text-blue-600 font-bold mt-1 block">
              تعریف انبار نامحدود
            </span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
            <Building2 size={24} />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-slate-500">تنوع اقلام و مواد اولیه</span>
            <h3 className="text-xl font-bold text-slate-900 mt-1 font-mono">
              {rawMaterials.length} قلم
            </h3>
            <span className="text-[11px] text-indigo-600 font-bold mt-1 block">
              در {categoriesList.length} دسته‌بندی
            </span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Package size={24} />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-rose-600">اقلام نیازمند سفارش</span>
            <h3 className="text-xl font-bold text-rose-700 mt-1 font-mono">
              {lowStockCount} قلم
            </h3>
            <span className="text-[11px] text-rose-500 mt-1 block">
              {lowStockCount > 0 ? 'موجودی زیر حداقل هشدار' : 'موجودی تمامی اقلام کافی است'}
            </span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
            <AlertTriangle size={24} />
          </div>
        </div>
      </div>

      {/* Top Controls & Navigation Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row justify-between items-stretch md:items-center gap-4">
        
        {/* Inner View Switcher */}
        <div className="flex flex-wrap p-1 bg-slate-100 rounded-xl gap-1 shrink-0">
          <button
            onClick={() => setInnerView('live_matrix')}
            className={`py-2 px-3.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
              innerView === 'live_matrix'
                ? 'bg-white text-slate-800 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Layers size={15} />
            <span>موجودی زنده انبارها</span>
          </button>

          <button
            onClick={() => setInnerView('warehouses')}
            className={`py-2 px-3.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
              innerView === 'warehouses'
                ? 'bg-white text-slate-800 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Building2 size={15} />
            <span>مدیریت انبارها ({warehouses.length})</span>
          </button>

          <button
            onClick={() => setInnerView('materials')}
            className={`py-2 px-3.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
              innerView === 'materials'
                ? 'bg-white text-slate-800 shadow-xs'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Package size={15} />
            <span>کاتالوگ مواد اولیه ({rawMaterials.length})</span>
          </button>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2">
          {can('stock_transfer') && (
            <button
              onClick={onOpenNewTransfer}
              className="py-2 px-3.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <ArrowLeftRight size={15} />
              <span>حواله بین انبارها</span>
            </button>
          )}

          {can('stock_adjust') && (
            <button
              onClick={() => onOpenAdjustModal()}
              className="py-2 px-3.5 rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <ClipboardCheck size={15} />
              <span>انبارگردانی و مغایرت</span>
            </button>
          )}

          {can('stock_manage_materials') && (
            <>
              <button
                onClick={onOpenNewMaterial}
                className="py-2 px-3.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Plus size={15} />
                <span>تعریف ماده اولیه</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAssignmentInitialWhId(selectedWhFilter === 'all' ? null : selectedWhFilter);
                  setIsAssignmentModalOpen(true);
                }}
                className="py-2 px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <SlidersHorizontal size={15} />
                <span>تخصیص انبار کالاها</span>
              </button>
              <button
                onClick={() => setIsCategoryModalOpen(true)}
                className="py-2 px-3.5 rounded-xl bg-slate-100 hover:bg-amber-50 hover:text-amber-700 hover:border-amber-300 border border-slate-200 text-slate-700 font-bold text-xs shadow-xs flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Layers size={15} className="text-amber-600" />
                <span>دسته‌بندی کالاها</span>
              </button>
            </>
          )}

          {can('stock_manage_warehouses') && (
            <button
              onClick={onOpenNewWarehouse}
              className="py-2 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <Building2 size={15} />
              <span>تعریف انبار جدید</span>
            </button>
          )}
        </div>
      </div>

      {assignmentNotice && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
            <span>{assignmentNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setAssignmentNotice(null)}
            className="p-1 text-emerald-700 hover:bg-emerald-100 rounded-lg cursor-pointer"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* ----------------- VIEW 1: LIVE INVENTORY MATRIX ----------------- */}
      {innerView === 'live_matrix' && (
        <div className="space-y-4">

          {outOfScopeResidualEntries.length > 0 && (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200/90 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs text-amber-950">
                <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">
                    مغایرت محدوده انبار: {outOfScopeResidualEntries.length} ردیف موجودی در انبارهای غیرمجاز یا حذف‌شده شناسایی شد
                  </div>
                  <p className="text-[11px] text-amber-800 mt-0.5 leading-relaxed">
                    این مقادیر (مثلاً چند گرم مثبت یا منفی) معمولاً از تراکنش‌ها/فاکتورهای قبلی پیش از تغییر محدوده انبار در پایگاه‌داده باقی مانده‌اند و روی جمع کل تأثیر می‌گذارند.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setIsOutOfScopeModalOpen(true)}
                  className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xs cursor-pointer transition-colors"
                >
                  مشاهده جزئیات و صفر کردن مطمئن
                </button>
              </div>
            </div>
          )}
          
          {/* Filters Bar */}
          <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              
              {/* Search */}
              <div className="relative min-w-[200px] flex-1 max-w-sm">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="جستجوی نام یا کد کالا..."
                  className="w-full pl-3 pr-9 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs"
                />
                <Search size={15} className="absolute right-3 top-2.5 text-slate-400" />
              </div>

              {/* Warehouse Filter */}
              <select
                value={selectedWhFilter}
                onChange={e => setSelectedWhFilter(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 font-bold text-xs outline-none"
              >
                <option value="all">همه انبارها (مجموع کل)</option>
                {warehouses.map(w => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.code})
                  </option>
                ))}
              </select>

              {/* Category Filter */}
              <select
                value={categoryFilter}
                onChange={e => setCategoryFilter(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs outline-none"
              >
                <option value="all">همه دسته‌بندی‌ها</option>
                {categoriesList.map(cat => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {/* Mobile & Quick Sort Dropdown */}
              <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200">
                <ArrowUpDown size={13} className="text-slate-500 shrink-0" />
                <select
                  value={`${matrixSortKey}:${matrixSortDir}`}
                  onChange={e => {
                    const [k, d] = e.target.value.split(':') as [MatrixSortKey, SortDir];
                    setMatrixSortKey(k);
                    setMatrixSortDir(d);
                  }}
                  aria-label="مرتب‌سازی جدول موجودی"
                  className="bg-transparent text-[11px] font-bold text-slate-700 outline-none cursor-pointer"
                >
                  <option value="code:asc">کد کالا (کم به زیاد)</option>
                  <option value="code:desc">کد کالا (زیاد به کم)</option>
                  <option value="totalVal:desc">ارزش کل (زیاد به کم)</option>
                  <option value="totalVal:asc">ارزش کل (کم به زیاد)</option>
                  <option value="unitCost:desc">میانگین نرخ (زیاد به کم)</option>
                  <option value="unitCost:asc">میانگین نرخ (کم به زیاد)</option>
                  <option value="activeQty:desc">موجودی (زیاد به کم)</option>
                  <option value="activeQty:asc">موجودی (کم به زیاد)</option>
                  <option value="name:asc">عنوان کالا (الف به ی)</option>
                  <option value="name:desc">عنوان کالا (ی به الف)</option>
                  <option value="status:asc">وضعیت (ابتدا کسری)</option>
                </select>
              </div>

              {/* Low stock checkbox */}
              <label className="flex items-center gap-2 text-xs font-bold text-rose-700 bg-rose-50 px-3 py-2 rounded-xl border border-rose-200 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={onlyLowStock}
                  onChange={e => setOnlyLowStock(e.target.checked)}
                  className="w-3.5 h-3.5 text-rose-600 rounded-sm"
                />
                <span>فقط اقلام دارای کسری (زیر حداقل موجودی)</span>
              </label>
            </div>
          </div>

          {/* Live Inventory Table & Responsive Mobile/Android Cards */}
          <div ref={matrixTableRef} className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            {/* Mobile Web & Android Card List (< md) */}
            <div className="md:hidden divide-y divide-slate-100">
              {displayedMaterials.length === 0 ? (
                <div className="py-12 px-4 text-center text-slate-400 text-xs">
                  <p>هیچ کالایی با فیلترهای انتخابی در این بخش یافت نشد.</p>
                  {selectedWhFilter !== 'all' && canEditMat && (
                    <button
                      type="button"
                      onClick={() => {
                        setAssignmentInitialWhId(selectedWhFilter);
                        setIsAssignmentModalOpen(true);
                      }}
                      className="mt-3 px-4 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <SlidersHorizontal size={14} />
                      <span>تنظیم کالاهای مجاز برای این انبار</span>
                    </button>
                  )}
                </div>
              ) : (
                paginatedMaterials.map(mat => {
                  if (!mat.id) return null;
                  const totalQty = totalStockPerMaterial.get(mat.id) || 0;
                  const minAlert = mat.minStockAlert || 10;
                  const kitchenQty = kitchenWh?.id ? (stockMap.get(`${kitchenWh.id}_${mat.id}`) || 0) : 0;
                  const centralQty = centralWh?.id ? (stockMap.get(`${centralWh.id}_${mat.id}`) || 0) : 0;
                  const specificQty = selectedWhFilter !== 'all' ? (stockMap.get(`${selectedWhFilter}_${mat.id}`) || 0) : 0;
                  const activeQty = selectedWhFilter === 'all' ? totalQty : specificQty;
                  const isLow = activeQty <= minAlert && activeQty > 0;
                  const isZeroOrNegative = activeQty <= 0;
                  const unitCost = mat.weightedAveragePrice || mat.unitPrice || 0;
                  const totalVal = Math.round(Math.max(0, activeQty) * unitCost);
                  const isRestricted = isMaterialWarehouseRestricted(mat);

                  return (
                    <div key={`m-card-${mat.id}`} className="p-3.5 space-y-3 hover:bg-slate-50/70 transition-colors">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-[11px] font-bold text-slate-500 tabular-nums">{mat.code}</span>
                            <span className="text-sm font-bold text-slate-900">{mat.name}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                            <span>{mat.category}</span>
                            <span aria-hidden="true">·</span>
                            <span>واحد: {mat.unit}</span>
                            {selectedWhFilter === 'all' && isRestricted && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-indigo-700 font-semibold">{formatMaterialWarehouseScopeLabel(mat, warehouses)}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-full text-[10px] font-bold whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                            isZeroOrNegative
                              ? 'bg-rose-100 text-rose-700'
                              : isLow
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {isZeroOrNegative ? '✕ اتمام موجودی' : isLow ? '⚠ هشدار کسر موجودی' : '✓ موجودی کافی'}
                        </span>
                      </div>

                      {selectedWhFilter === 'all' ? (
                        <div className="grid grid-cols-3 gap-2 text-center bg-slate-50/80 rounded-xl p-2 border border-slate-100">
                          <div>
                            <div className="text-[10px] text-slate-500">آشپزخانه</div>
                            <div className="font-mono font-bold text-[11px] text-amber-900 mt-0.5">{renderQuantityLines(kitchenQty, mat.unit)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-500">مرکزی</div>
                            <div className="font-mono font-bold text-[11px] text-blue-900 mt-0.5">{renderQuantityLines(centralQty, mat.unit)}</div>
                          </div>
                          <div>
                            <div className="text-[10px] text-slate-500 font-bold">موجودی کل</div>
                            <div className="font-mono font-black text-xs text-slate-900 mt-0.5">{renderQuantityLines(totalQty, mat.unit)}</div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between bg-slate-50/80 rounded-xl px-3 py-2 border border-slate-100">
                          <span className="text-[11px] text-slate-600 font-semibold">
                            موجودی در {warehouses.find(w => w.id === selectedWhFilter)?.name || 'انبار'}:
                          </span>
                          <span className="font-mono font-black text-xs text-slate-900">{renderQuantityLines(specificQty, mat.unit)}</span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                        <span className="font-mono tabular-nums">نرخ: <strong className="text-slate-800">{formatCurrency(unitCost)}</strong></span>
                        <span className="font-mono tabular-nums">ارزش کل: <strong className="text-slate-900">{formatCurrency(totalVal)}</strong></span>
                      </div>

                      <div className="flex items-center justify-between gap-1 pt-1 border-t border-slate-100">
                        <div className="flex items-center gap-1 flex-wrap">
                          {onSelectKardexMaterial && (
                            <button
                              type="button"
                              onClick={() => onSelectKardexMaterial(mat.id!)}
                              className="min-h-[38px] px-2.5 rounded-lg bg-slate-50 hover:bg-indigo-50 text-slate-600 hover:text-indigo-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <FileSpreadsheet size={14} />
                              <span>کاردکس</span>
                            </button>
                          )}
                          {canAdjustStock && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleQuickStepStock(mat, 1)}
                                className="min-h-[38px] min-w-[38px] rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 inline-flex items-center justify-center cursor-pointer"
                                title="افزایش ۱ واحد"
                              >
                                <Plus size={15} />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleQuickStepStock(mat, -1)}
                                className="min-h-[38px] min-w-[38px] rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 inline-flex items-center justify-center cursor-pointer"
                                title="کاهش ۱ واحد"
                              >
                                <Minus size={15} />
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenAdjustModal(selectedWhFilter === 'all' ? undefined : selectedWhFilter, mat.id)}
                                className="min-h-[38px] min-w-[38px] rounded-lg bg-slate-50 hover:bg-blue-50 text-slate-600 hover:text-blue-700 inline-flex items-center justify-center cursor-pointer"
                                title="انبارگردانی دقیق"
                              >
                                <ClipboardCheck size={15} />
                              </button>
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-1">
                          {can('stock_transfer') && (
                            <button
                              type="button"
                              onClick={onOpenNewTransfer}
                              className="min-h-[38px] min-w-[38px] rounded-lg bg-slate-50 hover:bg-teal-50 text-slate-600 hover:text-teal-700 inline-flex items-center justify-center cursor-pointer"
                              title="حواله"
                            >
                              <ArrowLeftRight size={15} />
                            </button>
                          )}
                          {canEditMat && (
                            <button
                              type="button"
                              onClick={() => onEditMaterial(mat)}
                              className="min-h-[38px] min-w-[38px] rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 inline-flex items-center justify-center cursor-pointer"
                              title="ویرایش"
                            >
                              <Edit2 size={15} />
                            </button>
                          )}
                          {canDelete && can('stock_manage_materials') && (
                            <button
                              type="button"
                              onClick={() => handleDeleteMaterial(mat.id)}
                              className="min-h-[38px] min-w-[38px] rounded-lg bg-slate-50 hover:bg-rose-50 text-slate-400 hover:text-rose-600 inline-flex items-center justify-center cursor-pointer"
                              title="حذف"
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Desktop Wide Table (md+) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur-xs text-slate-600 font-bold border-b border-slate-200">
                  <tr>
                    {(
                      [
                        { key: 'code', label: 'کد کالا', align: 'center', extraClass: 'w-20 whitespace-nowrap' },
                        { key: 'name', label: 'عنوان ماده اولیه / کالا', align: 'right', extraClass: 'min-w-[160px]' },
                        { key: 'category', label: 'دسته‌بندی', align: 'right', extraClass: 'min-w-[130px]' },
                        { key: 'unit', label: 'واحد', align: 'center', extraClass: 'w-20 whitespace-nowrap' },
                      ] as Array<{ key: MatrixSortKey; label: string; align: 'right' | 'center' | 'left'; extraClass?: string }>
                    ).map(col => {
                      const active = matrixSortKey === col.key;
                      return (
                        <th key={col.key} className={`py-2.5 px-2.5 ${col.extraClass || ''}`}>
                          <button
                            type="button"
                            onClick={() => handleToggleMatrixSort(col.key)}
                            title="کلیک کنید: مرتب‌سازی صعودی/نزولی"
                            className={`min-h-[34px] w-full flex items-center gap-1 px-2 rounded-lg transition-colors cursor-pointer select-none whitespace-nowrap ${
                              col.align === 'center' ? 'justify-center' : col.align === 'left' ? 'justify-end' : 'justify-start'
                            } ${active ? 'text-blue-700 bg-blue-50/90 font-black' : 'hover:bg-slate-100 text-slate-600'}`}
                          >
                            <span>{col.label}</span>
                            {active ? (
                              matrixSortDir === 'asc' ? <ArrowUp size={13} className="shrink-0" /> : <ArrowDown size={13} className="shrink-0" />
                            ) : (
                              <ArrowUpDown size={12} className="opacity-45 shrink-0" />
                            )}
                          </button>
                        </th>
                      );
                    })}

                    {selectedWhFilter === 'all' ? (
                      <>
                        {(
                          [
                            { key: 'kitchenQty', label: 'انبار آشپزخانه/تولید', isPrimary: false },
                            { key: 'centralQty', label: 'انبار مرکزی', isPrimary: false },
                            { key: 'activeQty', label: 'موجودی کل', isPrimary: true },
                          ] as Array<{ key: MatrixSortKey; label: string; isPrimary: boolean }>
                        ).map(col => {
                          const active = matrixSortKey === col.key;
                          return (
                            <th key={col.key} className="py-2.5 px-2.5 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => handleToggleMatrixSort(col.key)}
                                title="کلیک کنید: مرتب‌سازی صعودی/نزولی"
                                className={`min-h-[34px] w-full flex items-center justify-center gap-1 px-2 rounded-lg transition-colors cursor-pointer select-none whitespace-nowrap ${
                                  active
                                    ? 'text-blue-700 bg-blue-50/90 font-black'
                                    : col.isPrimary
                                    ? 'hover:bg-slate-100 font-black text-slate-900'
                                    : 'hover:bg-slate-100 text-slate-600'
                                }`}
                              >
                                <span>{col.label}</span>
                                {active ? (
                                  matrixSortDir === 'asc' ? <ArrowUp size={13} className="shrink-0" /> : <ArrowDown size={13} className="shrink-0" />
                                ) : (
                                  <ArrowUpDown size={12} className="opacity-45 shrink-0" />
                                )}
                              </button>
                            </th>
                          );
                        })}
                      </>
                    ) : (
                      <th className="py-2.5 px-2.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleMatrixSort('activeQty')}
                          title="کلیک کنید: مرتب‌سازی صعودی/نزولی"
                          className={`min-h-[34px] w-full flex items-center justify-center gap-1 px-2 rounded-lg transition-colors cursor-pointer select-none whitespace-nowrap ${
                            matrixSortKey === 'activeQty' ? 'text-blue-700 bg-blue-50/90 font-black' : 'hover:bg-slate-100 font-black text-slate-900'
                          }`}
                        >
                          <span>موجودی در {warehouses.find(w => w.id === selectedWhFilter)?.name || 'انبار'}</span>
                          {matrixSortKey === 'activeQty' ? (
                            matrixSortDir === 'asc' ? <ArrowUp size={13} className="shrink-0" /> : <ArrowDown size={13} className="shrink-0" />
                          ) : (
                            <ArrowUpDown size={12} className="opacity-45 shrink-0" />
                          )}
                        </button>
                      </th>
                    )}

                    {(
                      [
                        { key: 'minAlert', label: 'حداقل هشدار', align: 'center' },
                        { key: 'status', label: 'وضعیت موجودی', align: 'center' },
                        { key: 'unitCost', label: 'میانگین نرخ خرید', align: 'left' },
                        { key: 'totalVal', label: 'ارزش کل موجودی', align: 'left' },
                      ] as Array<{ key: MatrixSortKey; label: string; align: 'center' | 'left' }>
                    ).map(col => {
                      const active = matrixSortKey === col.key;
                      return (
                        <th key={col.key} className="py-2.5 px-2.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleToggleMatrixSort(col.key)}
                            title="کلیک کنید: مرتب‌سازی صعودی/نزولی"
                            className={`min-h-[34px] w-full flex items-center gap-1 px-2 rounded-lg transition-colors cursor-pointer select-none whitespace-nowrap ${
                              col.align === 'center' ? 'justify-center' : 'justify-end'
                            } ${active ? 'text-blue-700 bg-blue-50/90 font-black' : 'hover:bg-slate-100 text-slate-600'}`}
                          >
                            <span>{col.label}</span>
                            {active ? (
                              matrixSortDir === 'asc' ? <ArrowUp size={13} className="shrink-0" /> : <ArrowDown size={13} className="shrink-0" />
                            ) : (
                              <ArrowUpDown size={12} className="opacity-45 shrink-0" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                    <th className="py-3 px-3 text-center whitespace-nowrap">عملیات سریع</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {displayedMaterials.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="py-12 text-center text-slate-400">
                        <p>هیچ کالایی با فیلترهای انتخابی در این بخش یافت نشد.</p>
                        {selectedWhFilter !== 'all' && canEditMat && (
                          <button
                            type="button"
                            onClick={() => {
                              setAssignmentInitialWhId(selectedWhFilter);
                              setIsAssignmentModalOpen(true);
                            }}
                            className="mt-3 px-4 py-2 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                          >
                            <SlidersHorizontal size={14} />
                            <span>تنظیم کالاهای مجاز برای این انبار</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    paginatedMaterials.map(mat => {
                      if (!mat.id) return null;
                      const totalQty = totalStockPerMaterial.get(mat.id) || 0;
                      const minAlert = mat.minStockAlert || 10;

                      // Kitchen and central quantities
                      const kitchenQty = kitchenWh?.id ? (stockMap.get(`${kitchenWh.id}_${mat.id}`) || 0) : 0;
                      const centralQty = centralWh?.id ? (stockMap.get(`${centralWh.id}_${mat.id}`) || 0) : 0;
                      const specificQty = selectedWhFilter !== 'all' ? (stockMap.get(`${selectedWhFilter}_${mat.id}`) || 0) : 0;

                      // Displayed quantity & valuation for selected warehouse filter
                      const activeQty = selectedWhFilter === 'all' ? totalQty : specificQty;
                      const isLow = activeQty <= minAlert && activeQty > 0;
                      const isZeroOrNegative = activeQty <= 0;
                      const unitCost = mat.weightedAveragePrice || mat.unitPrice || 0;
                      const totalVal = Math.round(Math.max(0, activeQty) * unitCost);
                      const isRestricted = isMaterialWarehouseRestricted(mat);

                      return (
                        <tr key={mat.id} className="even:bg-slate-50/35 hover:bg-blue-50/30 transition-colors">
                          <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-500 whitespace-nowrap tabular-nums">
                            {mat.code}
                          </td>
                          <td className="py-2.5 px-3 font-bold text-slate-800">
                            <div className="leading-snug">{mat.name}</div>
                            {selectedWhFilter === 'all' && isRestricted && (
                              <span className="inline-block mt-0.5 text-[10px] font-medium text-indigo-700">
                                انبار: {formatMaterialWarehouseScopeLabel(mat, warehouses)}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-500 max-w-[170px] truncate" title={mat.category}>
                            {mat.category}
                          </td>
                          <td className="py-2.5 px-3 text-center text-slate-600 font-medium whitespace-nowrap">
                            {mat.unit}
                          </td>

                          {selectedWhFilter === 'all' ? (
                            <>
                              <td className="py-2.5 px-3 text-center font-mono">
                                <span className={`inline-flex items-center justify-center px-2 py-1 rounded-lg font-bold text-[11px] ${
                                  kitchenQty > 0 ? 'bg-amber-50/90 text-amber-900 border border-amber-200/80' : 'bg-slate-100/80 text-slate-500'
                                }`}>
                                  {renderQuantityLines(kitchenQty, mat.unit)}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono">
                                <span className={`inline-flex items-center justify-center px-2 py-1 rounded-lg font-bold text-[11px] ${
                                  centralQty > 0 ? 'bg-blue-50/90 text-blue-900 border border-blue-200/80' : 'bg-slate-100/80 text-slate-500'
                                }`}>
                                  {renderQuantityLines(centralQty, mat.unit)}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-center font-mono font-black text-slate-900 text-[13px]">
                                <div>{renderQuantityLines(totalQty, mat.unit)}</div>
                                {outOfScopeByMaterialId.has(mat.id) && (
                                  <button
                                    type="button"
                                    onClick={() => setIsOutOfScopeModalOpen(true)}
                                    className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[10px] font-sans font-bold cursor-pointer whitespace-nowrap"
                                    title="مشاهده مانده موجود در انبار غیرمجاز و صفر کردن آن"
                                  >
                                    <AlertTriangle size={10} />
                                    <span>مانده در انبار غیرمجاز</span>
                                  </button>
                                )}
                              </td>
                            </>
                          ) : (
                            <td className="py-2.5 px-3 text-center font-mono font-black text-slate-900 text-[13px]">
                              {renderQuantityLines(specificQty, mat.unit)}
                            </td>
                          )}

                          <td className="py-2.5 px-3 text-center font-mono text-slate-500">
                            {renderQuantityLines(minAlert, mat.unit)}
                          </td>

                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            {isZeroOrNegative ? (
                              <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700 inline-flex items-center gap-1 whitespace-nowrap">
                                ✕ اتمام موجودی
                              </span>
                            ) : isLow ? (
                              <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 inline-flex items-center gap-1 whitespace-nowrap">
                                ⚠ هشدار کسر موجودی
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap">
                                ✓ موجودی کافی
                              </span>
                            )}
                          </td>

                          <td className="py-2.5 px-3 text-left font-mono text-slate-700 whitespace-nowrap tabular-nums">
                            {formatCurrency(unitCost)}
                          </td>

                          <td className="py-2.5 px-3 text-left font-mono font-bold text-slate-900 whitespace-nowrap tabular-nums">
                            {formatCurrency(totalVal)}
                          </td>

                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            <div className="inline-flex items-center justify-center gap-0.5">
                              {onSelectKardexMaterial && (
                                <button
                                  onClick={() => onSelectKardexMaterial(mat.id!)}
                                  title="مشاهده کاردکس (علت ورود/خروج و تغییرات موجودی)"
                                  className="p-1.5 min-h-[32px] min-w-[32px] inline-flex items-center justify-center text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <FileSpreadsheet size={15} />
                                </button>
                              )}
                              {canAdjustStock && (
                                <>
                                  <button
                                    onClick={() => handleQuickStepStock(mat, 1)}
                                    title="افزایش سریع ۱ واحد به موجودی"
                                    className="p-1.5 min-h-[32px] min-w-[32px] inline-flex items-center justify-center text-emerald-600 hover:bg-emerald-50 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <Plus size={14} />
                                  </button>
                                  <button
                                    onClick={() => handleQuickStepStock(mat, -1)}
                                    title="کاهش سریع ۱ واحد از موجودی"
                                    className="p-1.5 min-h-[32px] min-w-[32px] inline-flex items-center justify-center text-rose-500 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <Minus size={14} />
                                  </button>
                                  <button
                                    onClick={() => onOpenAdjustModal(selectedWhFilter === 'all' ? undefined : selectedWhFilter, mat.id)}
                                    title="تعدیل و انبارگردانی دقیق"
                                    className="p-1.5 min-h-[32px] min-w-[32px] inline-flex items-center justify-center text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <ClipboardCheck size={15} />
                                  </button>
                                </>
                              )}
                              {can('stock_transfer') && (
                                <button
                                  onClick={onOpenNewTransfer}
                                  title="حواله انتقال این کالا"
                                  className="p-1.5 min-h-[32px] min-w-[32px] inline-flex items-center justify-center text-slate-500 hover:text-teal-600 hover:bg-teal-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <ArrowLeftRight size={15} />
                                </button>
                              )}
                              {canEditMat && (
                                <button
                                  onClick={() => onEditMaterial(mat)}
                                  title="ویرایش کالا و موجودی انبارها"
                                  className="p-1.5 min-h-[32px] min-w-[32px] inline-flex items-center justify-center text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Edit2 size={15} />
                                </button>
                              )}
                              {canDelete && can('stock_manage_materials') && (
                                <button
                                  onClick={() => handleDeleteMaterial(mat.id)}
                                  title="حذف کالا"
                                  className="p-1.5 min-h-[32px] min-w-[32px] inline-flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Trash2 size={15} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <PaginationBar
              currentPage={safeMatrixPage}
              totalItems={displayedMaterials.length}
              pageSize={matrixPageSize}
              onPageChange={setMatrixPage}
              onPageSizeChange={setMatrixPageSize}
              itemLabel="کالا"
              scrollTargetRef={matrixTableRef}
            />
          </div>
        </div>
      )}

      {/* ----------------- VIEW 2: WAREHOUSES LIST ----------------- */}
      {innerView === 'warehouses' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3">
            <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
              <Building2 size={20} className="text-blue-600" />
              <span>فهرست انبارهای تعریف‌شده در سیستم</span>
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              {canManageWh && warehouses.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleOpenMigrateSalesModal(kitchenWh?.id ?? activeWarehouses[0]?.id)}
                  className="min-h-[38px] py-2 px-3.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 font-bold text-xs shadow-xs flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <ArrowLeftRight size={15} className="text-amber-600" />
                  <span>انتقال فاکتورهای فروش قبلی</span>
                </button>
              )}
              {canManageWh && (
                <button
                  onClick={onOpenNewWarehouse}
                  className="min-h-[38px] py-2 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <Plus size={15} />
                  <span>تعریف انبار جدید</span>
                </button>
              )}
            </div>
          </div>

          {/* Default Sales / Production / Purchase Warehouse Switcher & One-Click Historical Migration Panel */}
          {warehouses.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <Flame size={17} className="text-amber-600 shrink-0" />
                    <span>تنظیم انبار پیش‌فرض فروش، تولید/پخت‌وپز و خرید</span>
                  </h4>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    در این بخش می‌توانید انبار کسر خودکار فروش و پخت‌وپز و انبار پیش‌فرض خرید را مستقیماً تغییر دهید و در صورت نیاز همه فاکتورهای فروش قبلی را به انبار جدید منتقل کنید.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Sales & Production/Cooking Default Warehouse */}
                <div className="p-3.5 rounded-2xl bg-amber-50/50 border border-amber-200/80 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-bold text-amber-950 flex items-center gap-1.5">
                      <Flame size={14} className="text-amber-600 shrink-0" />
                      <span>انبار فروش، تولید و پخت‌وپز (کسر خودکار فاکتورها)</span>
                    </label>
                    {kitchenWh && (
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-amber-100 text-amber-900">
                        {kitchenWh.code}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <select
                      value={kitchenWh?.id || ''}
                      disabled={!canManageWh || isUpdatingDefaultRole !== null}
                      onChange={(e) => {
                        const nextId = Number(e.target.value);
                        if (nextId && nextId !== kitchenWh?.id) {
                          handleChangeDefaultWarehouseRole(nextId, 'production');
                        }
                      }}
                      className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-amber-300 bg-white focus:ring-2 focus:ring-amber-500 outline-none text-xs sm:text-sm font-bold text-slate-800 disabled:opacity-60"
                    >
                      {!kitchenWh && <option value="">انتخاب انبار فروش و پخت‌وپز...</option>}
                      {(activeWarehouses.length > 0 ? activeWarehouses : warehouses).map((wh) => (
                        <option key={wh.id} value={wh.id}>
                          {wh.name} ({wh.code})
                        </option>
                      ))}
                    </select>

                    {canManageWh && (
                      <button
                        type="button"
                        onClick={() => handleOpenMigrateSalesModal(kitchenWh?.id ?? activeWarehouses[0]?.id)}
                        className="min-h-[42px] px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer shrink-0"
                      >
                        <ArrowLeftRight size={14} />
                        <span>انتقال همه فاکتورهای قبلی به این انبار</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Purchase Default Warehouse */}
                <div className="p-3.5 rounded-2xl bg-blue-50/50 border border-blue-200/80 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-bold text-blue-950 flex items-center gap-1.5">
                      <ShoppingCart size={14} className="text-blue-600 shrink-0" />
                      <span>انبار پیش‌فرض ورود فاکتورهای خرید کالا</span>
                    </label>
                    {purchaseWh && (
                      <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-blue-100 text-blue-900">
                        {purchaseWh.code}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <select
                      value={purchaseWh?.id || ''}
                      disabled={!canManageWh || isUpdatingDefaultRole !== null}
                      onChange={(e) => {
                        const nextId = Number(e.target.value);
                        if (nextId && nextId !== purchaseWh?.id) {
                          handleChangeDefaultWarehouseRole(nextId, 'purchase');
                        }
                      }}
                      className="flex-1 min-h-[42px] px-3 py-2 rounded-xl border border-blue-300 bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs sm:text-sm font-bold text-slate-800 disabled:opacity-60"
                    >
                      {!purchaseWh && <option value="">انتخاب انبار پیش‌فرض خرید...</option>}
                      {(activeWarehouses.length > 0 ? activeWarehouses : warehouses).map((wh) => (
                        <option key={wh.id} value={wh.id}>
                          {wh.name} ({wh.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="text-[11px] text-blue-800/80">
                    هنگام ثبت فاکتور خرید مواد اولیه و کالا، این انبار به‌طور خودکار به‌عنوان مقصد انتخاب می‌شود.
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {warehouses.map(wh => {
              const whValuation = valuationPerWarehouse.get(wh.id!) || 0;
              const itemsCountInWh = rawMaterials.filter(
                m => m.id && (stockMap.get(`${wh.id}_${m.id}`) || 0) > 0
              ).length;

              return (
                <div
                  key={wh.id}
                  className={`bg-white p-5 rounded-2xl border shadow-xs hover:shadow-md transition-shadow flex flex-col justify-between space-y-4 ${
                    wh.isProductionDefault
                      ? 'border-amber-300 ring-1 ring-amber-200/70'
                      : 'border-slate-200'
                  }`}
                >
                  <div>
                    {/* Header tags */}
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div>
                        <span className="font-mono text-xs font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md">
                          {wh.code}
                        </span>
                        <h4 className="text-base font-bold text-slate-900 mt-1">
                          {wh.name}
                        </h4>
                      </div>

                      <div className="flex flex-col items-end gap-1">
                        {wh.isProductionDefault && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-200">
                            ★ فروش و تولید/پخت‌وپز
                          </span>
                        )}
                        {wh.isPurchaseDefault && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-900 border border-blue-200">
                            ★ پیش‌فرض خرید
                          </span>
                        )}
                        {wh.isActive === false && (
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                            غیرفعال
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Info rows */}
                    <div className="space-y-1.5 text-xs text-slate-600 pt-2 border-t border-slate-100">
                      {wh.manager && (
                        <div className="flex items-center gap-2">
                          <User size={14} className="text-slate-400" />
                          <span>مسئول انبار: <strong className="text-slate-800">{wh.manager}</strong></span>
                        </div>
                      )}
                      {wh.phone && (
                        <div className="flex items-center gap-2">
                          <Phone size={14} className="text-slate-400" />
                          <span dir="ltr">{wh.phone}</span>
                        </div>
                      )}
                      {wh.location && (
                        <div className="flex items-center gap-2">
                          <MapPin size={14} className="text-slate-400" />
                          <span>موقعیت: {wh.location}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Stats and Action Footer */}
                  <div className="pt-3 border-t border-slate-100 space-y-2.5">
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-slate-500">ارزش کل کالاهای این انبار:</span>
                      <span className="font-mono font-bold text-slate-900 text-sm">
                        {formatCurrency(whValuation)}
                      </span>
                    </div>

                    {/* Quick Role & Invoice Migration Actions */}
                    {canManageWh && wh.isActive !== false && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {!wh.isProductionDefault && (
                          <button
                            type="button"
                            disabled={isUpdatingDefaultRole !== null}
                            onClick={() => handleChangeDefaultWarehouseRole(wh.id!, 'production')}
                            className="min-h-[32px] py-1 px-2.5 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200/80 text-amber-900 text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <Flame size={12} className="text-amber-600" />
                            <span>انبار فروش/پخت شود</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleOpenMigrateSalesModal(wh.id!)}
                          className="min-h-[32px] py-1 px-2.5 rounded-lg bg-teal-50 hover:bg-teal-100 border border-teal-200/80 text-teal-800 text-[11px] font-bold inline-flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <ArrowLeftRight size={12} className="text-teal-600" />
                          <span>انتقال فاکتورهای قبلی</span>
                        </button>
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-slate-100">
                      <span className="text-[11px] text-slate-500">
                        {itemsCountInWh} قلم موجود • {rawMaterials.filter(m => isMaterialVisibleInWarehouse(m, wh.id)).length} کالای مجاز
                      </span>

                      <div className="flex items-center gap-1">
                        {canEditMat && (
                          <button
                            type="button"
                            onClick={() => {
                              setAssignmentInitialWhId(wh.id!);
                              setIsAssignmentModalOpen(true);
                            }}
                            className="py-1 px-2.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold transition-colors cursor-pointer"
                          >
                            کالاهای مجاز
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setSelectedWhFilter(wh.id!);
                            setInnerView('live_matrix');
                          }}
                          className="py-1 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
                        >
                          مشاهده موجودی
                        </button>
                        {canManageWh && (
                          <button
                            onClick={() => onEditWarehouse(wh)}
                            title="ویرایش انبار"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors cursor-pointer"
                          >
                            <Edit2 size={15} />
                          </button>
                        )}
                        {canDelete && can('stock_manage_warehouses') && (
                          <button
                            onClick={() => handleDeleteWarehouse(wh.id)}
                            title="حذف انبار"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ----------------- VIEW 3: MATERIALS CATALOG ----------------- */}
      {innerView === 'materials' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3">
            <h3 className="text-base font-bold text-slate-800 flex items-center gap-2">
              <Package size={20} className="text-amber-600" />
              <span>کاتالوگ مواد اولیه و اقلام مصرفی</span>
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              {canEditMat && (
                <button
                  type="button"
                  onClick={() => {
                    setAssignmentInitialWhId(null);
                    setIsAssignmentModalOpen(true);
                  }}
                  className="py-2 px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <SlidersHorizontal size={15} />
                  <span>تخصیص سریع به انبارها</span>
                </button>
              )}
              <button
                onClick={() => setIsCategoryModalOpen(true)}
                className="py-2 px-3.5 rounded-xl bg-slate-100 hover:bg-amber-50 hover:text-amber-700 border border-slate-200 text-slate-700 font-bold text-xs shadow-xs flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Layers size={15} className="text-amber-600" />
                <span>ویرایش دسته‌بندی‌ها</span>
              </button>
              <button
                onClick={onOpenNewMaterial}
                className="py-2 px-4 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Plus size={15} />
                <span>تعریف ماده اولیه جدید</span>
              </button>
            </div>
          </div>

          <div className="bg-white p-3.5 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
            <div className="relative flex-1 max-w-md">
              <input
                type="text"
                value={catalogSearchQuery}
                onChange={e => setCatalogSearchQuery(e.target.value)}
                placeholder="جستجو در کاتالوگ (نام، کد یا دسته‌بندی)..."
                className="w-full pl-3 pr-9 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-amber-500 outline-none text-xs"
              />
              <Search size={15} className="absolute right-3 top-2.5 text-slate-400" />
            </div>
            <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200 shrink-0">
              <ArrowUpDown size={13} className="text-slate-500 shrink-0" />
              <select
                value={`${catalogSortKey}:${catalogSortDir}`}
                onChange={e => {
                  const [k, d] = e.target.value.split(':') as [CatalogSortKey, SortDir];
                  setCatalogSortKey(k);
                  setCatalogSortDir(d);
                }}
                aria-label="مرتب‌سازی کاتالوگ مواد اولیه"
                className="bg-transparent text-[11px] font-bold text-slate-700 outline-none cursor-pointer"
              >
                <option value="code:asc">کد کالا (کم به زیاد)</option>
                <option value="code:desc">کد کالا (زیاد به کم)</option>
                <option value="name:asc">عنوان کالا (الف به ی)</option>
                <option value="totalQty:desc">موجودی کل (زیاد به کم)</option>
                <option value="totalQty:asc">موجودی کل (کم به زیاد)</option>
                <option value="unitPrice:desc">آخرین نرخ (زیاد به کم)</option>
                <option value="weightedAveragePrice:desc">میانگین موزون (زیاد به کم)</option>
              </select>
            </div>
          </div>

          <div ref={catalogTableRef} className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            {/* Mobile Web & Android Card View (< md) */}
            <div className="md:hidden divide-y divide-slate-100">
              {sortedCatalogMaterials.length === 0 ? (
                <div className="py-12 text-center text-slate-400 text-xs">
                  کالایی در کاتالوگ یافت نشد.
                </div>
              ) : (
                paginatedCatalogMaterials.map(m => {
                  const totalQty = totalStockPerMaterial.get(m.id!) || 0;
                  const scopeLabel = formatMaterialWarehouseScopeLabel(m, warehouses);
                  return (
                    <div key={`cat-card-${m.id}`} className="p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-[11px] font-bold text-slate-500">{m.code}</span>
                            <span className="text-sm font-bold text-slate-900">{m.name}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {m.category} · {scopeLabel}
                          </div>
                        </div>
                        <span className="font-mono text-xs font-black text-slate-900 whitespace-nowrap">
                          {totalQty} {m.unit}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                        <span className="font-mono tabular-nums">آخرین نرخ: <strong className="text-slate-800">{formatCurrency(m.unitPrice || 0)}</strong></span>
                        <span className="font-mono tabular-nums">میانگین: <strong className="text-teal-800">{formatCurrency(m.weightedAveragePrice || m.unitPrice || 0)}</strong></span>
                      </div>
                      <div className="flex items-center justify-end gap-1 pt-1 border-t border-slate-100">
                        {onSelectKardexMaterial && m.id && (
                          <button
                            onClick={() => onSelectKardexMaterial(m.id!)}
                            className="min-h-[38px] px-2.5 rounded-lg bg-slate-50 text-slate-600 hover:text-indigo-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <FileSpreadsheet size={14} />
                            <span>کاردکس</span>
                          </button>
                        )}
                        {canEditMat && (
                          <button
                            onClick={() => onEditMaterial(m)}
                            className="min-h-[38px] min-w-[38px] rounded-lg bg-amber-50 text-amber-700 inline-flex items-center justify-center cursor-pointer"
                            title="ویرایش"
                          >
                            <Edit2 size={15} />
                          </button>
                        )}
                        {canDelete && can('stock_manage_materials') && (
                          <button
                            onClick={() => handleDeleteMaterial(m.id)}
                            className="min-h-[38px] min-w-[38px] rounded-lg bg-slate-50 text-slate-400 hover:text-rose-600 inline-flex items-center justify-center cursor-pointer"
                            title="حذف"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Desktop Wide Table (md+) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50/95 backdrop-blur-xs text-slate-600 font-bold border-b border-slate-200">
                  <tr>
                    {(
                      [
                        { key: 'code', label: 'کد', align: 'center', extraClass: 'w-20 whitespace-nowrap' },
                        { key: 'name', label: 'عنوان کالا', align: 'right', extraClass: 'min-w-[160px]' },
                        { key: 'category', label: 'دسته‌بندی', align: 'right', extraClass: 'min-w-[130px]' },
                        { key: 'scope', label: 'انبارهای مجاز', align: 'right', extraClass: 'whitespace-nowrap' },
                        { key: 'unit', label: 'واحد سنجش', align: 'center', extraClass: 'whitespace-nowrap' },
                        { key: 'unitPrice', label: `آخرین نرخ خرید (${getCurrencyLabel()})`, align: 'left', extraClass: 'whitespace-nowrap' },
                        { key: 'weightedAveragePrice', label: `میانگین موزون نرخ (${getCurrencyLabel()})`, align: 'left', extraClass: 'whitespace-nowrap' },
                        { key: 'minStockAlert', label: 'حداقل هشدار', align: 'center', extraClass: 'whitespace-nowrap' },
                        { key: 'totalQty', label: 'موجودی کل انبارها', align: 'center', extraClass: 'whitespace-nowrap' },
                      ] as Array<{ key: CatalogSortKey; label: string; align: 'right' | 'center' | 'left'; extraClass?: string }>
                    ).map(col => {
                      const active = catalogSortKey === col.key;
                      return (
                        <th key={col.key} className={`py-2.5 px-2.5 ${col.extraClass || ''}`}>
                          <button
                            type="button"
                            onClick={() => handleToggleCatalogSort(col.key)}
                            title="کلیک کنید: مرتب‌سازی صعودی/نزولی"
                            className={`min-h-[34px] w-full flex items-center gap-1 px-2 rounded-lg transition-colors cursor-pointer select-none whitespace-nowrap ${
                              col.align === 'center' ? 'justify-center' : col.align === 'left' ? 'justify-end' : 'justify-start'
                            } ${active ? 'text-blue-700 bg-blue-50/90 font-black' : 'hover:bg-slate-100 text-slate-600'}`}
                          >
                            <span>{col.label}</span>
                            {active ? (
                              catalogSortDir === 'asc' ? <ArrowUp size={13} className="shrink-0" /> : <ArrowDown size={13} className="shrink-0" />
                            ) : (
                              <ArrowUpDown size={12} className="opacity-45 shrink-0" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                    <th className="py-3 px-3 text-center w-24 whitespace-nowrap">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedCatalogMaterials.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-12 text-center text-slate-400">
                        کالایی با عبارت جستجو شده یافت نشد.
                      </td>
                    </tr>
                  ) : (
                    paginatedCatalogMaterials.map(m => {
                      const totalQty = totalStockPerMaterial.get(m.id!) || 0;
                      const scopeLabel = formatMaterialWarehouseScopeLabel(m, warehouses);
                      const isRestricted = isMaterialWarehouseRestricted(m);
                      return (
                        <tr key={m.id} className="even:bg-slate-50/35 hover:bg-blue-50/30 transition-colors">
                          <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-500 whitespace-nowrap tabular-nums">
                            {m.code}
                          </td>
                          <td className="py-2.5 px-3 font-bold text-slate-800">
                            {m.name}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 max-w-[170px] truncate" title={m.category}>
                            {m.category}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                                isRestricted
                                  ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {scopeLabel}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-center text-slate-600 font-medium whitespace-nowrap">
                            {m.unit}
                          </td>
                          <td className="py-2.5 px-3 text-left font-mono text-slate-700 whitespace-nowrap tabular-nums">
                            {formatCurrency(m.unitPrice || 0)}
                          </td>
                          <td className="py-2.5 px-3 text-left font-mono font-bold text-teal-800 whitespace-nowrap tabular-nums">
                            {formatCurrency(m.weightedAveragePrice || m.unitPrice || 0)}
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono text-slate-500 whitespace-nowrap tabular-nums">
                            {m.minStockAlert || 10} {m.unit}
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-900 whitespace-nowrap tabular-nums">
                            {totalQty} {m.unit}
                          </td>
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            <div className="inline-flex items-center justify-center gap-1">
                              {onSelectKardexMaterial && m.id && (
                                <button
                                  onClick={() => onSelectKardexMaterial(m.id!)}
                                  title="مشاهده کاردکس کالا"
                                  className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <FileSpreadsheet size={15} />
                                </button>
                              )}
                              {canEditMat && (
                                <button
                                  onClick={() => onEditMaterial(m)}
                                  title="ویرایش کالا، انبارهای مجاز و موجودی"
                                  className="p-1.5 text-slate-400 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Edit2 size={15} />
                                </button>
                              )}
                              {canDelete && can('stock_manage_materials') && (
                                <button
                                  onClick={() => handleDeleteMaterial(m.id)}
                                  title="حذف کالا"
                                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Trash2 size={15} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <PaginationBar
              currentPage={safeCatalogPage}
              totalItems={sortedCatalogMaterials.length}
              pageSize={catalogPageSize}
              onPageChange={setCatalogPage}
              onPageSizeChange={setCatalogPageSize}
              itemLabel="کالا"
              scrollTargetRef={catalogTableRef}
            />
          </div>
        </div>
      )}

      {/* Raw Material Categories Manager Modal */}
      <RawMaterialCategoryModal
        isOpen={isCategoryModalOpen}
        onClose={() => setIsCategoryModalOpen(false)}
      />

      {/* Fast Material-Warehouse Visibility Assignment Modal */}
      <MaterialWarehouseAssignmentModal
        isOpen={isAssignmentModalOpen}
        onClose={() => setIsAssignmentModalOpen(false)}
        warehouses={warehouses}
        rawMaterials={rawMaterials}
        initialWarehouseId={assignmentInitialWhId}
        onSaved={(changedCount) => {
          if (changedCount > 0) {
            setAssignmentNotice(`تنظیمات انبار برای ${changedCount} کالا با موفقیت ذخیره شد.`);
            setTimeout(() => setAssignmentNotice(null), 5500);
          }
        }}
      />

      {/* Historical Sales Invoices Warehouse Migration Modal */}
      <MigrateSalesWarehouseModal
        isOpen={isMigrateSalesModalOpen}
        onClose={() => setIsMigrateSalesModalOpen(false)}
        warehouses={warehouses}
        initialTargetWarehouseId={migrateTargetWhId}
        onCompleted={(res) => {
          const parts: string[] = [];
          if (res.migratedTransactionCount > 0 || res.migratedOrderCount > 0) {
            parts.push(
              `${res.migratedOrderCount.toLocaleString('fa-IR')} فاکتور فروش (${res.migratedTransactionCount.toLocaleString('fa-IR')} ردیف کاردکس) به انبار «${res.targetWarehouseName}» منتقل و موجودی‌ها دقیقاً بازمحاسبه شد.`
            );
          }
          if (res.setAsProductionDefault) {
            parts.push(`انبار «${res.targetWarehouseName}» به‌عنوان انبار پیش‌فرض فروش و پخت‌وپز ثبت شد.`);
          }
          if (parts.length > 0) {
            setAssignmentNotice(parts.join(' '));
            setTimeout(() => setAssignmentNotice(null), 8000);
          }
        }}
      />

      {/* Explicit Confirmation Modal for Out-of-Scope Residual Stock Balances */}
      {isOutOfScopeModalOpen && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-xs" dir="rtl">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[86dvh] flex flex-col p-5 sm:p-6 shadow-2xl border border-slate-200">
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                  <AlertTriangle size={20} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    موجودی‌های باقی‌مانده در انبارهای غیرمجاز یا حذف‌شده
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    مقادیر زیر در انبارهایی ثبت شده‌اند که دیگر برای کالای مربوطه مجاز نیستند. با تأیید شما، سند تعدیل در کاردکس ثبت و مانده آن‌ها صفر می‌شود.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsOutOfScopeModalOpen(false)}
                className="p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto py-3 space-y-2">
              {outOfScopeResidualEntries.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  تمامی انبارها با محدوده مجاز کالاها هماهنگ هستند و مانده سرگردانی وجود ندارد.
                </div>
              ) : (
                outOfScopeResidualEntries.map((entry) => (
                  <div
                    key={`${entry.warehouseId}_${entry.materialId}`}
                    className="p-3 rounded-2xl border border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 flex items-center gap-2 flex-wrap">
                        <span>{entry.materialName}</span>
                        <span className="text-[10px] px-2 py-0.5 rounded-md bg-rose-100 text-rose-700 font-bold">
                          {entry.reasonLabel}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-1">
                        انبار: <strong className="text-slate-800">{entry.warehouseName}</strong>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`px-2.5 py-1 rounded-xl font-mono font-bold text-xs ${
                          entry.quantity < 0
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-amber-100 text-amber-900'
                        }`}
                        dir="ltr"
                      >
                        {entry.quantity > 0 ? `+${formatQuantityWithSubUnit(entry.quantity, entry.unit)}` : formatQuantityWithSubUnit(entry.quantity, entry.unit)}
                      </span>
                      {onSelectKardexMaterial && (
                        <button
                          type="button"
                          onClick={() => {
                            setIsOutOfScopeModalOpen(false);
                            onSelectKardexMaterial(entry.materialId);
                          }}
                          className="min-h-[34px] px-2.5 py-1 rounded-xl bg-white border border-slate-200 hover:bg-indigo-50 hover:text-indigo-700 text-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <FileSpreadsheet size={13} />
                          <span>کاردکس</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="pt-4 border-t border-slate-100 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsOutOfScopeModalOpen(false)}
                className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-bold cursor-pointer"
              >
                بستن
              </button>
              {canAdjustStock && outOfScopeResidualEntries.length > 0 && (
                <button
                  type="button"
                  disabled={isCleaningOutOfScope}
                  onClick={handleZeroOutResidualEntries}
                  className="min-h-[40px] px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold shadow-sm cursor-pointer"
                >
                  {isCleaningOutOfScope
                    ? 'در حال صفر کردن...'
                    : `تأیید و صفر کردن ${outOfScopeResidualEntries.length} ردیف (با ثبت سند کاردکس)`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

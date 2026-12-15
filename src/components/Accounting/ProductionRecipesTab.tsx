import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  db,
  MenuItem,
  Recipe,
  RawMaterial,
  calculateRecipeCost,
  cleanupOrphanedMenuItemsAndRecipes,
  resolveMenuItemStockMode,
  computeIngredientCostAndQty
} from '../../lib/db';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatCurrency, formatQuantityWithSubUnit, posToAccountingAmount } from '../../lib/utils';
import { isMaterialVisibleInWarehouse } from '../../lib/warehouseVisibility';
import { useAuth } from '../../context/AuthContext';
import { triggerServerDbSync } from '../../lib/serverSync';
import PaginationBar, { paginateItems } from '../Common/PaginationBar';
import { 
  Utensils, Plus, Edit2, Trash2, Search, CheckCircle2, AlertCircle, 
  TrendingUp, DollarSign, Percent, ChevronDown, ChevronUp, Layers, Sparkles, Store, X, Save, Link2
} from 'lucide-react';

interface ProductionRecipesTabProps {
  onOpenRecipeModal: (recipe?: Recipe | null, menuItemId?: number | null) => void;
}

export default function ProductionRecipesTab({
  onOpenRecipeModal,
}: ProductionRecipesTabProps) {
  const { can } = useAuth();
  const rawMenuItems = useLiveQuery(() => db.menuItems.toArray()) || [];
  const recipes = useLiveQuery(() => db.recipes.toArray()) || [];
  const rawMaterials = useLiveQuery(() => db.rawMaterials.toArray()) || [];
  const categories = useLiveQuery(() => db.categories.toArray()) || [];
  const warehouses = useLiveQuery(() => db.warehouses.filter(w => w.isActive !== false).toArray()) || [];

  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'has_recipe' | 'direct_sale' | 'no_recipe'>('all');
  const [expandedItemId, setExpandedItemId] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const tableCardRef = useRef<HTMLDivElement | null>(null);

  // Quick Direct Warehouse Link Modal state
  const [directLinkItem, setDirectLinkItem] = useState<MenuItem | null>(null);
  const [directMatId, setDirectMatId] = useState<number | undefined>(undefined);
  const [directQty, setDirectQty] = useState<number>(1);
  const [directUnit, setDirectUnit] = useState<string>('عدد');
  const [directWhId, setDirectWhId] = useState<number | undefined>(undefined);
  const [directSaving, setDirectSaving] = useState(false);

  // Materials lookup
  const materialsMap = useMemo(() => {
    const map = new Map<number, RawMaterial>();
    rawMaterials.forEach(m => {
      if (m.id) map.set(m.id, m);
    });
    return map;
  }, [rawMaterials]);

  // Recipes lookup: menuItemId -> Recipe
  const recipesMap = useMemo(() => {
    const map = new Map<number, Recipe>();
    recipes.forEach(r => map.set(r.menuItemId, r));
    return map;
  }, [recipes]);

  // Categories lookup
  const categoriesMap = useMemo(() => {
    const map = new Map<number, string>();
    categories.forEach(c => {
      if (c.id) map.set(c.id, c.name);
    });
    return map;
  }, [categories]);

  // Only show menu items whose category actually exists in categories (never show deleted/orphaned items in Production Recipes)
  const menuItems = useMemo(() => {
    if (categories.length === 0) return rawMenuItems;
    return rawMenuItems.filter(item => item.categoryId && categoriesMap.has(item.categoryId));
  }, [rawMenuItems, categories.length, categoriesMap]);

  // Orphaned menu items (automatically cleaned up)
  const orphanedMenuItems = useMemo(() => {
    if (categories.length === 0) return [];
    return rawMenuItems.filter(item => !item.categoryId || !categoriesMap.has(item.categoryId));
  }, [rawMenuItems, categories.length, categoriesMap]);

  useEffect(() => {
    if (orphanedMenuItems.length > 0) {
      cleanupOrphanedMenuItemsAndRecipes().catch(() => {});
    }
  }, [orphanedMenuItems.length]);

  // Computed data for each valid menu item
  const itemsAnalysis = useMemo(() => {
    return menuItems.map(item => {
      const resolved = resolveMenuItemStockMode({
        menuItem: item,
        allRecipes: recipes,
        materialsList: rawMaterials,
        materialsMap,
      });

      let recipe: Recipe | undefined = item.id ? recipesMap.get(item.id) : undefined;
      let cogs = 0;
      let overhead = 0;
      let breakdown: any[] = [];
      let hasRecipe = false;
      let isDirectSale = false;
      let directMaterial: RawMaterial | undefined;
      let directSaleQty = 1;
      let directSaleUnit = 'عدد';
      let isExplicitDirect = false;

      if (resolved.kind === 'recipe') {
        recipe = resolved.recipe;
        hasRecipe = true;
        const costData = calculateRecipeCost(resolved.recipe, materialsMap);
        cogs = costData.totalCost;
        overhead = costData.overheadCost;
        breakdown = costData.breakdown;
      } else if (resolved.kind === 'direct') {
        isDirectSale = true;
        directMaterial = resolved.material;
        directSaleQty = resolved.quantityPerSale;
        directSaleUnit = resolved.saleUnit;
        isExplicitDirect = resolved.isExplicitLink;
        const unitCost = Number(resolved.material.weightedAveragePrice || resolved.material.unitPrice || 0);
        const { totalCost } = computeIngredientCostAndQty(
          resolved.quantityPerSale,
          resolved.saleUnit,
          unitCost,
          resolved.material.unit || 'عدد'
        );
        cogs = Math.round(totalCost);
        breakdown = [
          {
            materialName: resolved.material.name,
            quantity: resolved.quantityPerSale,
            unit: resolved.saleUnit,
            total: cogs,
          },
        ];
      }

      const sellingPrice = posToAccountingAmount(item.price);
      const profit = Math.max(0, sellingPrice - cogs);
      const margin = sellingPrice > 0 && cogs > 0
        ? parseFloat(((profit / sellingPrice) * 100).toFixed(1))
        : 0;

      return {
        item,
        recipe,
        hasRecipe,
        isDirectSale,
        hasCostConfigured: hasRecipe || isDirectSale,
        directMaterial,
        directSaleQty,
        directSaleUnit,
        isExplicitDirect,
        cogs,
        overhead,
        breakdown,
        profit,
        margin
      };
    });
  }, [menuItems, recipes, recipesMap, rawMaterials, materialsMap]);

  // Filtered items
  const filteredAnalysis = useMemo(() => {
    return itemsAnalysis.filter(data => {
      if (filterStatus === 'has_recipe' && !data.hasRecipe) return false;
      if (filterStatus === 'direct_sale' && !data.isDirectSale) return false;
      if (filterStatus === 'no_recipe' && data.hasCostConfigured) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const matchesName = data.item.name.toLowerCase().includes(q);
        const catName = categoriesMap.get(data.item.categoryId)?.toLowerCase() || '';
        const directMatName = data.directMaterial?.name.toLowerCase() || '';
        return matchesName || catName.includes(q) || directMatName.includes(q);
      }

      return true;
    });
  }, [itemsAnalysis, filterStatus, searchQuery, categoriesMap]);

  useEffect(() => {
    setCurrentPage(1);
  }, [filterStatus, searchQuery]);

  const { paginated: paginatedAnalysis, safePage } = useMemo(
    () => paginateItems(filteredAnalysis, currentPage, pageSize),
    [filteredAnalysis, currentPage, pageSize]
  );

  // Overall Stats
  const itemsWithRecipeCount = itemsAnalysis.filter(i => i.hasRecipe).length;
  const directSaleCount = itemsAnalysis.filter(i => i.isDirectSale).length;
  const coveredCount = itemsWithRecipeCount + directSaleCount;
  const unconfiguredCount = itemsAnalysis.length - coveredCount;
  const avgMargin = useMemo(() => {
    const valid = itemsAnalysis.filter(i => i.hasCostConfigured && i.margin > 0);
    if (valid.length === 0) return 0;
    const sum = valid.reduce((acc, v) => acc + v.margin, 0);
    return (sum / valid.length).toFixed(1);
  }, [itemsAnalysis]);

  const handleDeleteRecipe = async (recipeId?: number) => {
    if (!recipeId) return;
    if (window.confirm('آیا از حذف این فرمول ساخت اطمینان دارید؟')) {
      await db.recipes.delete(recipeId);
      triggerServerDbSync(50);
    }
  };

  const handleDeleteOrphanedMenuItem = async (item: MenuItem) => {
    if (!item.id) return;
    if (window.confirm(`آیا از حذف کامل کالای بدون دسته‌بندی «${item.name}» از منو مطمئن هستید؟`)) {
      await db.menuItems.delete(item.id);
      const rec = recipesMap.get(item.id);
      if (rec?.id) {
        await db.recipes.delete(rec.id);
      }
      triggerServerDbSync(50);
    }
  };

  const handleDeleteAllOrphanedMenuItems = async () => {
    if (orphanedMenuItems.length === 0) return;
    if (window.confirm(`آیا از حذف یکجای تمام ${orphanedMenuItems.length} کالای بدون دسته‌بندی (که گروه آن‌ها قبلاً حذف شده و در جدول با «-» مشخص هستند) مطمئن هستید؟`)) {
      const ids = orphanedMenuItems.map(i => i.id!).filter(Boolean);
      await db.menuItems.bulkDelete(ids);
      const recIds = recipes.filter(r => ids.includes(r.menuItemId)).map(r => r.id!).filter(Boolean);
      if (recIds.length > 0) {
        await db.recipes.bulkDelete(recIds);
      }
      triggerServerDbSync(50);
    }
  };

  const openDirectLinkDialog = (data: (typeof itemsAnalysis)[number]) => {
    const preMatId = data.item.linkedMaterialId || data.directMaterial?.id || rawMaterials[0]?.id;
    const preMat = preMatId ? materialsMap.get(preMatId) : undefined;
    setDirectLinkItem(data.item);
    setDirectMatId(preMatId);
    setDirectQty(data.item.directSaleQuantity || data.directSaleQty || 1);
    setDirectUnit(data.item.directSaleUnit || preMat?.unit || 'عدد');
    setDirectWhId(data.item.directWarehouseId);
  };

  const handleSaveDirectLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directLinkItem?.id || !directMatId || directSaving) return;
    setDirectSaving(true);
    try {
      await db.menuItems.update(directLinkItem.id, {
        saleMode: 'direct',
        linkedMaterialId: Number(directMatId),
        directSaleQuantity: Math.max(0.0001, Number(directQty) || 1),
        directSaleUnit: directUnit || materialsMap.get(directMatId)?.unit || 'عدد',
        directWarehouseId: directWhId ? Number(directWhId) : undefined,
      });
      triggerServerDbSync(50);
      setDirectLinkItem(null);
    } finally {
      setDirectSaving(false);
    }
  };

  const handleClearDirectMode = async () => {
    if (!directLinkItem?.id || directSaving) return;
    setDirectSaving(true);
    try {
      await db.menuItems.update(directLinkItem.id, {
        saleMode: 'recipe',
        linkedMaterialId: undefined,
        directSaleQuantity: undefined,
        directSaleUnit: undefined,
        directWarehouseId: undefined,
      });
      triggerServerDbSync(50);
      setDirectLinkItem(null);
    } finally {
      setDirectSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {orphanedMenuItems.length > 0 && (
        <div className="p-4 rounded-2xl bg-red-50 border border-red-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertCircle size={18} className="text-red-600 shrink-0 mt-0.5" />
            <div>
              <h4 className="text-xs sm:text-sm font-bold text-red-900">
                تعداد {orphanedMenuItems.length} کالای قدیمی بدون دسته‌بندی شناسایی شد (مربوط به گروه‌های حذف‌شده قبلی)
              </h4>
              <p className="text-[11px] text-red-700 mt-0.5 leading-relaxed">
                این کالاها (که در ستون دسته‌بندی با خط تیره «-» مشخص هستند) مربوط به دسته‌بندی‌هایی هستند که قبلاً حذف شده‌اند. می‌توانید با یک کلیک همه آن‌ها را پاکسازی کنید.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleDeleteAllOrphanedMenuItems}
            className="shrink-0 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer active:scale-95"
          >
            <Trash2 size={14} />
            <span>حذف یکجای این {orphanedMenuItems.length} کالای بدون دسته‌بندی</span>
          </button>
        </div>
      )}
      
      {/* Top KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-slate-500">پوشش فرمول و فروش مستقیم</span>
            <h3 className="text-xl font-bold text-slate-900 mt-1 font-mono">
              {coveredCount} از {menuItems.length} کالا
            </h3>
            <span className="text-[11px] text-indigo-600 font-bold mt-1 block">
              {menuItems.length > 0
                ? `${itemsWithRecipeCount} فرمول تولید • ${directSaleCount} فروش مستقیم`
                : 'منو خالی'}
            </span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
            <Utensils size={24} />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-slate-500">میانگین حاشیه سود ناخالص</span>
            <h3 className="text-xl font-bold text-slate-900 mt-1 font-mono">
              %{avgMargin}
            </h3>
            <span className="text-[11px] text-emerald-600 font-bold mt-1 block">
              بر اساس قیمت روز خرید مواد
            </span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
            <Percent size={24} />
          </div>
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-xs font-semibold text-slate-500">کسر اتوماتیک از انبار</span>
            <h3 className="text-xl font-bold text-slate-900 mt-1 font-mono">
              فعال و هوشمند
            </h3>
            <span className="text-[11px] text-teal-600 font-bold mt-1 block">
              کسر فرمول پخت و فروش مستقیم با صدور فاکتور
            </span>
          </div>
          <div className="w-12 h-12 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center">
            <Sparkles size={24} />
          </div>
        </div>
      </div>

      {/* Control Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative min-w-[240px] flex-1 max-w-sm">
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="جستجوی نام غذا، دسته‌بندی یا کالای انبار..."
              className="w-full pl-3 pr-9 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:ring-2 focus:ring-blue-500 outline-none text-xs"
            />
            <Search size={15} className="absolute right-3 top-2.5 text-slate-400" />
          </div>

          <select
            value={filterStatus}
            onChange={e => setFilterStatus(e.target.value as any)}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 font-bold text-xs outline-none"
          >
            <option value="all">همه اقلام منو ({menuItems.length})</option>
            <option value="has_recipe">دارای فرمول ساخت ({itemsWithRecipeCount})</option>
            <option value="direct_sale">خرید و فروش مستقیم ({directSaleCount})</option>
            <option value="no_recipe">نیازمند تعریف فرمول یا اتصال ({unconfiguredCount})</option>
          </select>
        </div>

        {can('recipe_manage') && (
          <button
            onClick={() => onOpenRecipeModal(null, null)}
            className="py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-md shadow-indigo-500/20 flex items-center justify-center gap-2 transition-all cursor-pointer"
          >
            <Plus size={16} />
            <span>تعریف فرمول تولید جدید</span>
          </button>
        )}
      </div>

      {/* Table Container */}
      <div ref={tableCardRef} className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
              <tr>
                <th className="py-3.5 px-3 whitespace-nowrap">غذا / نوشیدنی منو</th>
                <th className="py-3.5 px-3 whitespace-nowrap">دسته‌بندی منو</th>
                <th className="py-3.5 px-3 text-left whitespace-nowrap">قیمت فروش منو</th>
                <th className="py-3.5 px-3 text-center whitespace-nowrap">وضعیت فرمول ساخت</th>
                <th className="py-3.5 px-3 text-left whitespace-nowrap">بهای تمام‌شده (COGS)</th>
                <th className="py-3.5 px-3 text-left whitespace-nowrap">سود ناخالص هر پرس</th>
                <th className="py-3.5 px-3 text-center whitespace-nowrap">حاشیه سود</th>
                <th className="py-3.5 px-3 text-center w-28 whitespace-nowrap">عملیات فرمول</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paginatedAnalysis.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    هیچ غذایی با شرایط انتخابی یافت نشد.
                  </td>
                </tr>
              ) : (
                paginatedAnalysis.map(data => {
                  const {
                    item,
                    recipe,
                    hasRecipe,
                    isDirectSale,
                    hasCostConfigured,
                    directMaterial,
                    directSaleQty,
                    directSaleUnit,
                    cogs,
                    profit,
                    margin,
                    breakdown,
                  } = data;
                  const isExpanded = expandedItemId === item.id;

                  return (
                    <React.Fragment key={item.id}>
                      <tr className="hover:bg-slate-50/70 transition-colors">
                        <td className="py-3 px-3 font-bold text-slate-800 flex items-center gap-3">
                          {item.image ? (
                            <img src={item.image} alt={item.name} className="w-10 h-10 rounded-xl object-cover shrink-0" />
                          ) : (
                            <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center text-slate-400 shrink-0">
                              <Utensils size={18} />
                            </div>
                          )}
                          <div>
                            <span className="block text-sm font-bold text-slate-900">{item.name}</span>
                            {hasRecipe && (
                              <button
                                onClick={() => setExpandedItemId(isExpanded ? null : item.id!)}
                                className="text-[10px] text-blue-600 font-bold flex items-center gap-0.5 mt-0.5 hover:underline cursor-pointer"
                              >
                                <span>{isExpanded ? 'بستن ریز اقلام' : `مشاهده ${recipe?.ingredients.length} قلم مواد`}</span>
                                {isExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                              </button>
                            )}
                            {isDirectSale && directMaterial && (
                              <span className="text-[10px] text-teal-700 font-bold block mt-0.5">
                                کسر مستقیم {formatQuantityWithSubUnit(directSaleQty, directSaleUnit)} از «{directMaterial.name}»
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-3 px-3 text-slate-600 font-medium whitespace-nowrap">
                          {categoriesMap.get(item.categoryId) ? (
                            categoriesMap.get(item.categoryId)
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <span className="px-2 py-0.5 rounded-lg bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold">
                                بدون دسته‌بندی (حذف‌شده)
                              </span>
                              <button
                                type="button"
                                onClick={() => handleDeleteOrphanedMenuItem(item)}
                                title="حذف این کالای بدون دسته‌بندی از منو"
                                className="px-2 py-0.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
                              >
                                <Trash2 size={11} />
                                <span>حذف کالا</span>
                              </button>
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 text-left font-mono font-bold text-slate-900 whitespace-nowrap tabular-nums">
                          {formatCurrency(posToAccountingAmount(item.price))}
                        </td>

                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          {hasRecipe ? (
                            <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 inline-flex items-center justify-center gap-1 w-max mx-auto whitespace-nowrap">
                              <CheckCircle2 size={13} />
                              <span>دارای فرمول تولید</span>
                            </span>
                          ) : isDirectSale ? (
                            <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-teal-50 text-teal-800 border border-teal-200 inline-flex items-center justify-center gap-1 w-max mx-auto whitespace-nowrap">
                              <Store size={13} />
                              <span>خرید و فروش مستقیم (بدون نیاز به فرمول)</span>
                            </span>
                          ) : (
                            <div className="flex flex-wrap items-center justify-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onOpenRecipeModal(null, item.id)}
                                className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 transition-colors inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                <Plus size={12} />
                                <span>تعریف فرمول ساخت</span>
                              </button>
                              {can('recipe_manage') && (
                                <button
                                  type="button"
                                  onClick={() => openDirectLinkDialog(data)}
                                  className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-teal-50 text-teal-800 border border-teal-200 hover:bg-teal-100 transition-colors inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                                >
                                  <Link2 size={12} />
                                  <span>اتصال فروش مستقیم انبار</span>
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 text-left font-mono font-bold whitespace-nowrap tabular-nums">
                          {hasCostConfigured ? (
                            <span className="text-amber-900">{formatCurrency(cogs)}</span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>

                        <td className="py-3 px-3 text-left font-mono font-bold whitespace-nowrap tabular-nums">
                          {hasCostConfigured ? (
                            <span className="text-emerald-900">{formatCurrency(profit)}</span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>

                        <td className="py-3 px-3 text-center whitespace-nowrap tabular-nums">
                          {hasCostConfigured ? (
                            <span className={`px-2 py-0.5 rounded-md font-mono font-black text-xs ${
                              margin >= 45 ? 'bg-emerald-100 text-emerald-800' :
                              margin >= 25 ? 'bg-blue-100 text-blue-800' :
                              'bg-amber-100 text-amber-800'
                            }`}>
                              %{margin}
                            </span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>

                        <td className="py-3 px-3 text-center">
                          <div className="flex items-center justify-center gap-1">
                            {can('recipe_manage') ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openDirectLinkDialog(data)}
                                  title="تنظیم اتصال فروش مستقیم انبار"
                                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                                    isDirectSale
                                      ? 'text-teal-700 bg-teal-50 hover:bg-teal-100'
                                      : 'text-slate-400 hover:text-teal-600 hover:bg-teal-50'
                                  }`}
                                >
                                  <Store size={16} />
                                </button>
                                <button
                                  onClick={() => onOpenRecipeModal(recipe, item.id)}
                                  title={hasRecipe ? "ویرایش فرمول تولید" : "تعریف فرمول تولید"}
                                  className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Edit2 size={16} />
                                </button>
                                {hasRecipe && recipe?.id && (
                                  <button
                                    onClick={() => handleDeleteRecipe(recipe.id)}
                                    title="حذف فرمول"
                                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                                  >
                                    <Trash2 size={16} />
                                  </button>
                                )}
                              </>
                            ) : (
                              <span className="text-[10px] text-slate-400">فقط مشاهده</span>
                            )}
                          </div>
                        </td>
                      </tr>

                      {/* Expanded Accordion: Recipe Ingredients Breakdown */}
                      {isExpanded && hasRecipe && (
                        <tr className="bg-slate-50/80">
                          <td colSpan={8} className="p-4 border-t border-slate-200">
                            <div className="bg-white p-4 rounded-xl border border-slate-200 space-y-3">
                              <div className="flex justify-between items-center text-xs font-bold text-slate-800">
                                <span>مواد اولیه مصرفی در ۱ پرس «{item.name}»:</span>
                                <span className="text-slate-500">
                                  سربار پخت و بسته‌بندی: <strong>{formatCurrency(data.overhead)}</strong>
                                </span>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                                {breakdown.map((ing, bIdx) => (
                                  <div key={bIdx} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex justify-between items-center text-xs">
                                    <div>
                                      <span className="font-bold text-slate-800 block">{ing.materialName}</span>
                                      <span className="text-[11px] text-slate-500">{formatQuantityWithSubUnit(ing.quantity, ing.unit)}</span>
                                    </div>
                                    <span className="font-mono font-bold text-slate-900">{formatCurrency(ing.total)}</span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Web & Android Card List */}
        <div className="md:hidden divide-y divide-slate-100">
          {paginatedAnalysis.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-xs">
              هیچ غذایی با شرایط انتخابی یافت نشد.
            </div>
          ) : (
            paginatedAnalysis.map(data => {
              const {
                item,
                recipe,
                hasRecipe,
                isDirectSale,
                hasCostConfigured,
                directMaterial,
                directSaleQty,
                directSaleUnit,
                cogs,
                profit,
                margin,
                breakdown,
              } = data;
              const isExpanded = expandedItemId === item.id;
              return (
                <div key={`mobile-recipe-${item.id}`} className="p-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {item.image ? (
                        <img src={item.image} alt={item.name} className="w-10 h-10 rounded-xl object-cover shrink-0" />
                      ) : (
                        <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center text-slate-400 shrink-0">
                          <Utensils size={18} />
                        </div>
                      )}
                      <div className="min-w-0">
                        <h4 className="font-bold text-sm text-slate-900 truncate">{item.name}</h4>
                        <span className="text-[11px] text-slate-500 block">
                          {categoriesMap.get(item.categoryId) || 'بدون دسته‌بندی'}
                        </span>
                        {isDirectSale && directMaterial && (
                          <span className="text-[10px] text-teal-700 font-bold block mt-0.5">
                            کسر مستقیم {formatQuantityWithSubUnit(directSaleQty, directSaleUnit)} از «{directMaterial.name}»
                          </span>
                        )}
                      </div>
                    </div>

                    {hasRecipe ? (
                      <span className="px-2 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap shrink-0">
                        دارای فرمول
                      </span>
                    ) : isDirectSale ? (
                      <span className="px-2 py-1 rounded-full text-[10px] font-bold bg-teal-50 text-teal-800 border border-teal-200 whitespace-nowrap shrink-0">
                        فروش مستقیم
                      </span>
                    ) : (
                      <span className="px-2 py-1 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200 whitespace-nowrap shrink-0">
                        بدون فرمول
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-xs bg-slate-50 p-2.5 rounded-xl border border-slate-100">
                    <div>
                      <span className="text-[10px] text-slate-400 block">قیمت فروش</span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">
                        {formatCurrency(posToAccountingAmount(item.price))}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">بهای تمام‌شده</span>
                      <span className="font-mono font-bold text-amber-900 tabular-nums">
                        {hasCostConfigured ? formatCurrency(cogs) : '-'}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-400 block">سود / حاشیه</span>
                      <span className="font-mono font-bold text-emerald-800 tabular-nums">
                        {hasCostConfigured ? `${formatCurrency(profit)} (${margin}٪)` : '-'}
                      </span>
                    </div>
                  </div>

                  {isExpanded && hasRecipe && (
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-2">
                      <div className="flex justify-between items-center text-[11px] font-bold text-slate-700">
                        <span>مواد مصرفی:</span>
                        <span>سربار: {formatCurrency(data.overhead)}</span>
                      </div>
                      <div className="space-y-1.5">
                        {breakdown.map((ing, bIdx) => (
                          <div key={bIdx} className="flex justify-between items-center text-xs bg-white p-2 rounded-lg border border-slate-100">
                            <span>
                              <strong className="text-slate-800">{ing.materialName}</strong>{' '}
                              <span className="text-slate-500 text-[11px]">({formatQuantityWithSubUnit(ing.quantity, ing.unit)})</span>
                            </span>
                            <span className="font-mono font-bold text-slate-900 tabular-nums">{formatCurrency(ing.total)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    {hasRecipe ? (
                      <button
                        type="button"
                        onClick={() => setExpandedItemId(isExpanded ? null : item.id!)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 text-xs font-bold flex items-center gap-1 cursor-pointer"
                      >
                        <span>{isExpanded ? 'بستن اقلام' : `مواد (${recipe?.ingredients.length})`}</span>
                        {isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>
                    ) : (
                      <span />
                    )}

                    {can('recipe_manage') && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openDirectLinkDialog(data)}
                          className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-teal-50 text-teal-800 text-xs font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Store size={14} />
                          <span>فروش مستقیم</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenRecipeModal(recipe, item.id)}
                          className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-bold flex items-center gap-1 cursor-pointer"
                        >
                          <Edit2 size={14} />
                          <span>{hasRecipe ? 'ویرایش فرمول' : 'تعریف فرمول'}</span>
                        </button>
                        {hasRecipe && recipe?.id && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRecipe(recipe.id)}
                            className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <PaginationBar
          currentPage={safePage}
          totalItems={filteredAnalysis.length}
          pageSize={pageSize}
          onPageChange={setCurrentPage}
          onPageSizeChange={setPageSize}
          itemLabel="محصول"
          scrollTargetRef={tableCardRef}
        />
      </div>

      {/* Quick Direct Buy & Sell Warehouse Link Modal */}
      {directLinkItem && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center p-3 sm:p-5 bg-slate-900/60 backdrop-blur-xs" dir="rtl">
          <div className="bg-white rounded-3xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-slate-100 relative">
            <button
              type="button"
              onClick={() => setDirectLinkItem(null)}
              className="absolute left-4 top-4 p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
            >
              <X size={18} />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-2xl bg-teal-100 text-teal-700 flex items-center justify-center shrink-0">
                <Store size={20} />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">اتصال فروش مستقیم انبار</h3>
                <p className="text-xs text-slate-500">کالای منو: <strong>{directLinkItem.name}</strong> (بدون نیاز به فرمول پخت)</p>
              </div>
            </div>

            <form onSubmit={handleSaveDirectLink} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">انبار کسر موجودی (اختیاری)</label>
                <select
                  value={directWhId || ''}
                  onChange={e => setDirectWhId(e.target.value ? Number(e.target.value) : undefined)}
                  className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold outline-none"
                >
                  <option value="">هوشمند / خودکار (انبار دارای موجودی این کالا)</option>
                  {warehouses.map(wh => (
                    <option key={wh.id} value={wh.id}>
                      {wh.name} ({wh.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">کالای متناظر در انبار *</label>
                <select
                  value={directMatId || ''}
                  onChange={e => {
                    const id = e.target.value ? Number(e.target.value) : undefined;
                    setDirectMatId(id);
                    const mat = id ? materialsMap.get(id) : undefined;
                    if (mat?.unit) setDirectUnit(mat.unit);
                  }}
                  className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold outline-none"
                  required
                >
                  <option value="">-- انتخاب کالای انبار --</option>
                  {rawMaterials
                    .filter(m => !directWhId || isMaterialVisibleInWarehouse(m, directWhId))
                    .map(m => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.code} - {m.unit})
                      </option>
                    ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">مقدار کسر در هر فروش *</label>
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    value={directQty}
                    onChange={e => setDirectQty(Math.max(0.0001, parseFloat(e.target.value) || 1))}
                    className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-sm font-bold outline-none"
                    dir="ltr"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">واحد کسر</label>
                  <select
                    value={directUnit}
                    onChange={e => setDirectUnit(e.target.value)}
                    className="w-full min-h-[40px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold outline-none"
                  >
                    {Array.from(new Set([directUnit, 'عدد', 'کیلوگرم', 'گرم', 'لیتر', 'میلی‌لیتر', 'بسته', 'قوطی', 'بطری', 'پرس']))
                      .filter(Boolean)
                      .map(u => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                {directLinkItem.saleMode === 'direct' ? (
                  <button
                    type="button"
                    onClick={handleClearDirectMode}
                    disabled={directSaving}
                    className="px-3 py-2 rounded-xl text-rose-600 bg-rose-50 hover:bg-rose-100 text-xs font-bold cursor-pointer"
                  >
                    تغییر به فرمولی
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDirectLinkItem(null)}
                    className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 text-xs font-bold cursor-pointer"
                  >
                    انصراف
                  </button>
                  <button
                    type="submit"
                    disabled={directSaving || !directMatId}
                    className="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save size={15} />
                    <span>ذخیره اتصال مستقیم</span>
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

import { db, Category, MenuItem, ActivityLogChange } from './db';
import { recordUserActivity } from './activityLogger';
import { triggerServerDbSync } from './serverSync';
import { syncMenuToNetwork } from './networkSync';

export type BulkPriceScope = 'all' | 'active_only' | 'category';
export type BulkPriceDirection = 'increase' | 'decrease';
export type BulkPriceMode = 'percent' | 'amount';
export type BulkPriceRounding = 'none' | '100' | '500' | '1000' | '5000' | '10000';

export interface BulkPriceParams {
  scope: BulkPriceScope;
  categoryId?: number | null;
  direction: BulkPriceDirection;
  mode: BulkPriceMode;
  value: number;
  rounding: BulkPriceRounding;
}

export interface BulkPricePreviewRow {
  id: number;
  name: string;
  categoryId: number;
  categoryName: string;
  isActive: boolean;
  oldPrice: number;
  newPrice: number;
  delta: number;
  deltaPercent: number;
  included: boolean;
}

export interface BulkPriceSummary {
  totalEligibleCount: number;
  selectedCount: number;
  changedCount: number;
  zeroedCount: number;
  totalOldSum: number;
  totalNewSum: number;
  netDeltaSum: number;
  avgDeltaPercent: number;
}

export interface BulkPriceUndoSnapshot {
  id: number;
  name: string;
  oldPrice: number;
  newPrice: number;
}

export interface BulkPriceApplyResult {
  updatedCount: number;
  netDeltaSum: number;
  snapshot: BulkPriceUndoSnapshot[];
}

export function calculateBulkItemNewPrice(
  currentPrice: number,
  params: Pick<BulkPriceParams, 'direction' | 'mode' | 'value' | 'rounding'>
): number {
  const safeCurrent = Number.isFinite(currentPrice) && currentPrice >= 0 ? currentPrice : 0;
  const numericValue = Number(params.value);

  if (!Number.isFinite(numericValue) || numericValue <= 0) {
    return Math.round(safeCurrent);
  }

  const sign = params.direction === 'increase' ? 1 : -1;
  let raw = safeCurrent;

  if (params.mode === 'percent') {
    const pct = Math.max(0, numericValue);
    raw = safeCurrent * (1 + (sign * pct) / 100);
  } else {
    raw = safeCurrent + sign * numericValue;
  }

  const clamped = Math.max(0, raw);

  if (params.rounding === 'none') {
    return Math.max(0, Math.round(clamped));
  }

  const step = Number(params.rounding);
  if (!Number.isFinite(step) || step <= 0) {
    return Math.max(0, Math.round(clamped));
  }

  return Math.max(0, Math.round(clamped / step) * step);
}

export function buildBulkPricePreview(
  menuItems: MenuItem[],
  categories: Category[],
  params: BulkPriceParams,
  excludedIds?: Set<number>
): { rows: BulkPricePreviewRow[]; summary: BulkPriceSummary } {
  const categoryNameMap = new Map<number, string>();
  const categoryOrderMap = new Map<number, number>();
  categories.forEach((c, idx) => {
    if (c.id !== undefined) {
      categoryNameMap.set(c.id, c.name);
      categoryOrderMap.set(c.id, c.order ?? idx);
    }
  });

  const eligible = (menuItems || []).filter((item) => {
    if (!item.id) return false;
    if (params.scope === 'active_only') return item.isActive !== false;
    if (params.scope === 'category') {
      return params.categoryId ? item.categoryId === params.categoryId : false;
    }
    return true;
  });

  const sorted = [...eligible].sort((a, b) => {
    const catOrderA = categoryOrderMap.get(a.categoryId) ?? 999999;
    const catOrderB = categoryOrderMap.get(b.categoryId) ?? 999999;
    if (catOrderA !== catOrderB) return catOrderA - catOrderB;
    const orderA = a.order ?? a.id ?? 0;
    const orderB = b.order ?? b.id ?? 0;
    return orderA - orderB;
  });

  let selectedCount = 0;
  let changedCount = 0;
  let zeroedCount = 0;
  let totalOldSum = 0;
  let totalNewSum = 0;

  const rows: BulkPricePreviewRow[] = sorted.map((item) => {
    const id = item.id!;
    const oldPrice = Math.max(0, Math.round(Number(item.price) || 0));
    const included = !(excludedIds && excludedIds.has(id));
    const computedPrice = calculateBulkItemNewPrice(oldPrice, params);
    const newPrice = included ? computedPrice : oldPrice;
    const delta = newPrice - oldPrice;
    const deltaPercent = oldPrice > 0 ? (delta / oldPrice) * 100 : newPrice > 0 ? 100 : 0;

    if (included) {
      selectedCount++;
      totalOldSum += oldPrice;
      totalNewSum += newPrice;
      if (delta !== 0) changedCount++;
      if (newPrice === 0 && oldPrice > 0) zeroedCount++;
    }

    return {
      id,
      name: item.name,
      categoryId: item.categoryId,
      categoryName: categoryNameMap.get(item.categoryId) || 'بدون دسته‌بندی',
      isActive: item.isActive !== false,
      oldPrice,
      newPrice,
      delta,
      deltaPercent,
      included,
    };
  });

  const netDeltaSum = totalNewSum - totalOldSum;
  const avgDeltaPercent = totalOldSum > 0 ? (netDeltaSum / totalOldSum) * 100 : 0;

  return {
    rows,
    summary: {
      totalEligibleCount: rows.length,
      selectedCount,
      changedCount,
      zeroedCount,
      totalOldSum,
      totalNewSum,
      netDeltaSum,
      avgDeltaPercent,
    },
  };
}

export async function applyBulkPriceUpdates(
  rows: BulkPricePreviewRow[],
  meta: {
    params: BulkPriceParams;
    categoryName?: string;
    currencyLabel: string;
    currencyUnit: 'toman' | 'rial';
  }
): Promise<BulkPriceApplyResult> {
  const targetRows = rows.filter((r) => r.included && r.newPrice !== r.oldPrice);
  if (targetRows.length === 0) {
    return { updatedCount: 0, netDeltaSum: 0, snapshot: [] };
  }

  const priceMap = new Map<number, number>();
  targetRows.forEach((r) => priceMap.set(r.id, r.newPrice));
  const ids = targetRows.map((r) => r.id);

  const snapshot: BulkPriceUndoSnapshot[] = [];
  let netDeltaSum = 0;

  await db.transaction('rw', db.menuItems, async () => {
    const existingItems = await db.menuItems.bulkGet(ids);
    const itemsToPut: MenuItem[] = [];

    for (const item of existingItems) {
      if (!item || !item.id) continue;
      const targetPrice = priceMap.get(item.id);
      if (targetPrice === undefined) continue;
      const oldPrice = Math.max(0, Math.round(Number(item.price) || 0));
      if (targetPrice === oldPrice) continue;

      snapshot.push({
        id: item.id,
        name: item.name,
        oldPrice,
        newPrice: targetPrice,
      });
      netDeltaSum += targetPrice - oldPrice;
      itemsToPut.push({
        ...item,
        price: targetPrice,
        updatedAt: new Date(),
      });
    }

    if (itemsToPut.length > 0) {
      await db.menuItems.bulkPut(itemsToPut);
    }
  });

  if (snapshot.length > 0) {
    const scopeLabel =
      meta.params.scope === 'all'
        ? 'کل محصولات منو'
        : meta.params.scope === 'active_only'
        ? 'فقط محصولات فعال'
        : `گروه «${meta.categoryName || ''}»`;
    const dirLabel = meta.params.direction === 'increase' ? 'افزایش' : 'کاهش';
    const valueLabel =
      meta.params.mode === 'percent'
        ? `${meta.params.value}٪`
        : `${Number(meta.params.value).toLocaleString('en-US')} ${meta.currencyLabel}`;

    const changes: ActivityLogChange[] = snapshot.slice(0, 15).map((item) => ({
      field: `menuItem_${item.id}`,
      label: item.name,
      oldValue: `${item.oldPrice.toLocaleString('en-US')} ${meta.currencyLabel}`,
      newValue: `${item.newPrice.toLocaleString('en-US')} ${meta.currencyLabel}`,
    }));

    recordUserActivity({
      action: 'update',
      module: 'menu',
      entityType: 'menu_bulk_price',
      title: `تغییر گروهی قیمت منو (${dirLabel} ${valueLabel}) برای ${snapshot.length} محصول`,
      details: `محدوده: ${scopeLabel} | تعداد تغییر یافته: ${snapshot.length} قلم | تغییر جمع قیمت‌ها: ${netDeltaSum >= 0 ? '+' : ''}${netDeltaSum.toLocaleString('en-US')} ${meta.currencyLabel}`,
      amount: Math.abs(netDeltaSum),
      currencyUnit: meta.currencyUnit,
      changes,
    });

    triggerServerDbSync(50);

    try {
      const [allCats, allItems] = await Promise.all([
        db.categories.toArray(),
        db.menuItems.toArray(),
      ]);
      void syncMenuToNetwork(allCats, allItems);
    } catch {
      // Network sync is best-effort
    }
  }

  return {
    updatedCount: snapshot.length,
    netDeltaSum,
    snapshot,
  };
}

export async function restoreBulkPriceSnapshot(
  snapshot: BulkPriceUndoSnapshot[],
  meta: {
    currencyLabel: string;
    currencyUnit: 'toman' | 'rial';
  }
): Promise<number> {
  if (!snapshot || snapshot.length === 0) return 0;

  const restoreMap = new Map<number, number>();
  snapshot.forEach((s) => restoreMap.set(s.id, s.oldPrice));
  const ids = snapshot.map((s) => s.id);
  let restoredCount = 0;

  await db.transaction('rw', db.menuItems, async () => {
    const existingItems = await db.menuItems.bulkGet(ids);
    const itemsToPut: MenuItem[] = [];

    for (const item of existingItems) {
      if (!item || !item.id) continue;
      const prevPrice = restoreMap.get(item.id);
      if (prevPrice === undefined) continue;
      itemsToPut.push({
        ...item,
        price: prevPrice,
        updatedAt: new Date(),
      });
      restoredCount++;
    }

    if (itemsToPut.length > 0) {
      await db.menuItems.bulkPut(itemsToPut);
    }
  });

  if (restoredCount > 0) {
    const changes: ActivityLogChange[] = snapshot.slice(0, 15).map((item) => ({
      field: `menuItem_${item.id}`,
      label: item.name,
      oldValue: `${item.newPrice.toLocaleString('en-US')} ${meta.currencyLabel}`,
      newValue: `${item.oldPrice.toLocaleString('en-US')} ${meta.currencyLabel}`,
    }));

    recordUserActivity({
      action: 'restore',
      module: 'menu',
      entityType: 'menu_bulk_price',
      title: `بازگردانی تغییر گروهی قیمت برای ${restoredCount} محصول`,
      details: `قیمت ${restoredCount} قلم منو به مقادیر قبل از تغییر گروهی بازگردانده شد.`,
      currencyUnit: meta.currencyUnit,
      changes,
    });

    triggerServerDbSync(50);

    try {
      const [allCats, allItems] = await Promise.all([
        db.categories.toArray(),
        db.menuItems.toArray(),
      ]);
      void syncMenuToNetwork(allCats, allItems);
    } catch {
      // Network sync is best-effort
    }
  }

  return restoredCount;
}

import {
  db,
  Order,
  RawMaterial,
  StockTransaction,
  Warehouse,
  WarehouseStock,
  applyDeltaToWarehouseStock,
} from './db';
import { recordUserActivity, setActivityLoggingSuppressed } from './activityLogger';
import { triggerServerDbSync } from './serverSync';

const roundQty4 = (value: number): number => {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round((num + Number.EPSILON) * 10000) / 10000;
  return Math.abs(rounded) < 0.00005 ? 0 : rounded;
};

const toTimeMs = (value: Date | string | number | undefined): number => {
  if (!value) return 0;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
};

export type WarehouseDefaultRole = 'production' | 'purchase';

export interface SalesMigrationOptions {
  /**
   * Optional specific source warehouse ID. When omitted or 'all',
   * all sales invoices & stock transactions from every warehouse other than targetWarehouseId are migrated.
   */
  sourceWarehouseId?: number | 'all';
  /**
   * If true, also sets targetWarehouseId as the sole isProductionDefault warehouse inside the same transaction.
   */
  alsoSetAsProductionDefault?: boolean;
}

export interface SourceWarehouseBreakdown {
  warehouseId: number;
  warehouseName: string;
  transactionCount: number;
  orderCount: number;
}

export interface MaterialDeltaPreview {
  materialId: number;
  materialName: string;
  unit: string;
  /** Net quantity delta applied to the target warehouse (negative = sales deductions moved in). */
  targetWarehouseDelta: number;
  /** Total quantity restored back across all source warehouses (exact opposite of targetWarehouseDelta). */
  sourceRestoredTotal: number;
}

export interface SalesMigrationPreview {
  targetWarehouseId: number;
  targetWarehouseName: string;
  sourceWarehouseId: number | 'all';
  affectedOrderCount: number;
  affectedTransactionCount: number;
  affectedMaterialCount: number;
  materialsNeedingScopeExpansionCount: number;
  sourceBreakdown: SourceWarehouseBreakdown[];
  materialDeltas: MaterialDeltaPreview[];
  /** Internal execution payload computed purely from input datasets */
  _plan: ComputedSalesMigrationPlan;
}

export interface StockBalanceDelta {
  warehouseId: number;
  materialId: number;
  delta: number;
}

export interface KardexBalancePatch {
  id: number;
  warehouseId: number;
  warehouseName: string;
  quantityBefore: number;
  quantityAfter: number;
}

export interface ComputedSalesMigrationPlan {
  targetWarehouseId: number;
  targetWarehouseName: string;
  migratedTransactionIds: number[];
  migratedOrderIds: number[];
  stockDeltas: StockBalanceDelta[];
  kardexPatches: KardexBalancePatch[];
  materialScopeUpdates: Array<{ materialId: number; allowedWarehouseIds: number[] }>;
  affectedOrderCount: number;
  affectedTransactionCount: number;
  affectedMaterialCount: number;
  sourceBreakdown: SourceWarehouseBreakdown[];
  materialDeltas: MaterialDeltaPreview[];
}

export interface SalesMigrationResult {
  targetWarehouseId: number;
  targetWarehouseName: string;
  migratedOrderCount: number;
  migratedTransactionCount: number;
  updatedStockPairsCount: number;
  recalculatedKardexCount: number;
  expandedMaterialScopeCount: number;
  setAsProductionDefault: boolean;
}

export function isSalesInvoiceStockTransaction(tx: Pick<StockTransaction, 'referenceType' | 'type'>): boolean {
  return tx.referenceType === 'order_sale' || tx.type === 'sale_production_out';
}

/**
 * Pure, deterministic planner for migrating historical sales invoice stock transactions and orders
 * to a target warehouse. Guarantees:
 * 1. Sum of stock across all warehouses for every material is mathematically invariant.
 * 2. Every affected (warehouseId, materialId) Kardex chain has exact backward-anchored
 *    quantityBefore / quantityAfter matching the resulting live warehouseStocks quantity.
 * 3. Running the migration a second time with the same targetWarehouseId is a complete no-op (idempotent).
 */
export function computeSalesInvoiceMigrationPlan(params: {
  targetWarehouse: Pick<Warehouse, 'id' | 'name'>;
  warehouses: Warehouse[];
  orders: Order[];
  stockTransactions: StockTransaction[];
  warehouseStocks: WarehouseStock[];
  rawMaterials: RawMaterial[];
  sourceWarehouseId?: number | 'all';
}): ComputedSalesMigrationPlan {
  const targetWhId = Number(params.targetWarehouse.id);
  const targetWhName = params.targetWarehouse.name;
  const sourceFilterId =
    params.sourceWarehouseId !== undefined && params.sourceWarehouseId !== 'all'
      ? Number(params.sourceWarehouseId)
      : null;

  const whNameById = new Map<number, string>();
  for (const w of params.warehouses) {
    if (w.id !== undefined) {
      whNameById.set(Number(w.id), w.name);
    }
  }
  whNameById.set(targetWhId, targetWhName);

  const matById = new Map<number, RawMaterial>();
  for (const m of params.rawMaterials) {
    if (m.id !== undefined) {
      matById.set(Number(m.id), m);
    }
  }

  // Current consolidated live stock per (whId::matId)
  const currentStockMap = new Map<string, number>();
  for (const s of params.warehouseStocks) {
    const key = `${Number(s.warehouseId)}::${Number(s.materialId)}`;
    currentStockMap.set(key, roundQty4((currentStockMap.get(key) || 0) + (Number(s.quantity) || 0)));
  }

  // 1. Identify sales transactions to migrate
  const migratedTxs: StockTransaction[] = [];
  const migratedTxIdSet = new Set<number>();
  const touchedOrderIdsFromTxs = new Set<number>();
  const touchedInvoiceRefsWithoutOrderId = new Set<string>();
  const touchedMaterialIds = new Set<number>();

  // Net balance deltas per (whId::matId)
  const deltaMap = new Map<string, StockBalanceDelta>();
  const addDelta = (warehouseId: number, materialId: number, delta: number) => {
    if (!delta) return;
    const key = `${warehouseId}::${materialId}`;
    const existing = deltaMap.get(key);
    if (existing) {
      existing.delta = roundQty4(existing.delta + delta);
    } else {
      deltaMap.set(key, { warehouseId, materialId, delta: roundQty4(delta) });
    }
  };

  // Breakdown tracking per source warehouse & per material
  const sourceTxCountMap = new Map<number, number>();
  const sourceOrderSetMap = new Map<number, Set<string>>();
  const sourceWhNameFallback = new Map<number, string>();
  const materialTargetDeltaMap = new Map<number, number>();
  const materialMetaFallback = new Map<number, { name: string; unit: string }>();

  // Affected (whId::matId) pairs whose Kardex running balances must be recalculated
  const affectedKardexPairs = new Set<string>();

  for (const tx of params.stockTransactions) {
    if (tx.id === undefined) continue;
    if (!isSalesInvoiceStockTransaction(tx)) continue;

    const oldWhId = Number(tx.warehouseId);
    if (oldWhId === targetWhId) continue;
    if (sourceFilterId !== null && oldWhId !== sourceFilterId) continue;

    const matId = Number(tx.materialId);
    const qtyChange = roundQty4(Number(tx.quantityChange) || 0);

    migratedTxs.push(tx);
    migratedTxIdSet.add(Number(tx.id));
    touchedMaterialIds.add(matId);

    if (tx.orderId !== undefined && tx.orderId !== null) {
      touchedOrderIdsFromTxs.add(Number(tx.orderId));
    } else if (tx.referenceId) {
      touchedInvoiceRefsWithoutOrderId.add(String(tx.referenceId).trim());
    }

    // Reverse oldWhId effect (-qtyChange) and apply to targetWhId (+qtyChange)
    // Example: sale deducted -5 from oldWhId -> oldWhId gets +5 (restored), targetWhId gets -5 (deducted).
    addDelta(oldWhId, matId, -qtyChange);
    addDelta(targetWhId, matId, qtyChange);

    affectedKardexPairs.add(`${oldWhId}::${matId}`);
    affectedKardexPairs.add(`${targetWhId}::${matId}`);

    sourceTxCountMap.set(oldWhId, (sourceTxCountMap.get(oldWhId) || 0) + 1);
    if (tx.warehouseName && !sourceWhNameFallback.has(oldWhId)) {
      sourceWhNameFallback.set(oldWhId, tx.warehouseName);
    }
    const orderKey =
      tx.orderId !== undefined && tx.orderId !== null
        ? `id:${tx.orderId}`
        : `ref:${String(tx.referenceId || tx.id)}`;
    if (!sourceOrderSetMap.has(oldWhId)) {
      sourceOrderSetMap.set(oldWhId, new Set());
    }
    sourceOrderSetMap.get(oldWhId)!.add(orderKey);

    materialTargetDeltaMap.set(matId, roundQty4((materialTargetDeltaMap.get(matId) || 0) + qtyChange));
    if (!materialMetaFallback.has(matId)) {
      materialMetaFallback.set(matId, { name: tx.materialName, unit: tx.unit });
    }
  }

  // 2. Identify orders whose productionWarehouseId must be updated to targetWhId
  const migratedOrderIds: number[] = [];
  for (const order of params.orders) {
    if (order.id === undefined) continue;
    const orderId = Number(order.id);
    const currentOrderWhId = order.productionWarehouseId ? Number(order.productionWarehouseId) : 0;
    const invoiceStr = String(order.invoiceNumber || '').trim();

    const matchedByTx =
      touchedOrderIdsFromTxs.has(orderId) ||
      (invoiceStr.length > 0 && touchedInvoiceRefsWithoutOrderId.has(invoiceStr));

    const matchedByOrderField =
      sourceFilterId !== null
        ? currentOrderWhId === sourceFilterId
        : currentOrderWhId > 0 && currentOrderWhId !== targetWhId;

    if ((matchedByTx || matchedByOrderField) && currentOrderWhId !== targetWhId) {
      migratedOrderIds.push(orderId);
      if (currentOrderWhId > 0 && !sourceOrderSetMap.has(currentOrderWhId)) {
        sourceOrderSetMap.set(currentOrderWhId, new Set([`id:${orderId}`]));
      } else if (currentOrderWhId > 0) {
        sourceOrderSetMap.get(currentOrderWhId)!.add(`id:${orderId}`);
      }
    }
  }

  // Count unique affected orders (union of updated order rows & any orphan order references in migrated txs)
  const uniqueOrderKeys = new Set<string>();
  migratedOrderIds.forEach((id) => uniqueOrderKeys.add(`id:${id}`));
  touchedOrderIdsFromTxs.forEach((id) => uniqueOrderKeys.add(`id:${id}`));
  if (migratedOrderIds.length === 0 && touchedOrderIdsFromTxs.size === 0) {
    touchedInvoiceRefsWithoutOrderId.forEach((ref) => uniqueOrderKeys.add(`ref:${ref}`));
  }

  // 3. Filter non-zero stock deltas
  const stockDeltas = Array.from(deltaMap.values()).filter((d) => Math.abs(d.delta) > 0.00005);

  // 4. Recalculate Kardex quantityBefore / quantityAfter for every affected (warehouseId, materialId) pair
  //    by backward-anchoring from the exact resulting live stock quantity.
  const postMoveTxsByPair = new Map<string, Array<{
    id: number;
    warehouseId: number;
    warehouseName: string;
    quantityChange: number;
    origBefore: number;
    origAfter: number;
    origWhId: number;
    origWhName: string;
    dateMs: number;
    createdMs: number;
  }>>();

  for (const tx of params.stockTransactions) {
    if (tx.id === undefined) continue;
    const txId = Number(tx.id);
    const isMoved = migratedTxIdSet.has(txId);
    const effectiveWhId = isMoved ? targetWhId : Number(tx.warehouseId);
    const effectiveWhName = isMoved ? targetWhName : tx.warehouseName;
    const matId = Number(tx.materialId);
    const pairKey = `${effectiveWhId}::${matId}`;

    if (!affectedKardexPairs.has(pairKey)) continue;

    if (!postMoveTxsByPair.has(pairKey)) {
      postMoveTxsByPair.set(pairKey, []);
    }
    postMoveTxsByPair.get(pairKey)!.push({
      id: txId,
      warehouseId: effectiveWhId,
      warehouseName: effectiveWhName,
      quantityChange: roundQty4(Number(tx.quantityChange) || 0),
      origBefore: roundQty4(Number(tx.quantityBefore) || 0),
      origAfter: roundQty4(Number(tx.quantityAfter) || 0),
      origWhId: Number(tx.warehouseId),
      origWhName: tx.warehouseName,
      dateMs: toTimeMs(tx.date),
      createdMs: toTimeMs(tx.createdAt),
    });
  }

  const kardexPatches: KardexBalancePatch[] = [];

  for (const [pairKey, list] of postMoveTxsByPair.entries()) {
    // Chronological ascending order: date -> createdAt -> id
    list.sort((a, b) => {
      if (a.dateMs !== b.dateMs) return a.dateMs - b.dateMs;
      if (a.createdMs !== b.createdMs) return a.createdMs - b.createdMs;
      return a.id - b.id;
    });

    const baseQty = currentStockMap.get(pairKey) || 0;
    const pairDelta = deltaMap.get(pairKey)?.delta || 0;
    let runningAfter = roundQty4(baseQty + pairDelta);

    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      const nextAfter = roundQty4(runningAfter);
      const nextBefore = roundQty4(nextAfter - item.quantityChange);
      runningAfter = nextBefore;

      const changed =
        item.warehouseId !== item.origWhId ||
        item.warehouseName !== item.origWhName ||
        Math.abs(nextBefore - item.origBefore) > 0.00005 ||
        Math.abs(nextAfter - item.origAfter) > 0.00005;

      if (changed) {
        kardexPatches.push({
          id: item.id,
          warehouseId: item.warehouseId,
          warehouseName: item.warehouseName,
          quantityBefore: nextBefore,
          quantityAfter: nextAfter,
        });
      }
    }
  }

  // 5. Auto-expand allowedWarehouseIds on restricted materials that are being migrated into targetWhId
  const materialScopeUpdates: Array<{ materialId: number; allowedWarehouseIds: number[] }> = [];
  for (const matId of touchedMaterialIds) {
    const mat = matById.get(matId);
    if (!mat || !Array.isArray(mat.allowedWarehouseIds)) continue;
    const alreadyAllowed = mat.allowedWarehouseIds.some((wId) => Number(wId) === targetWhId);
    if (!alreadyAllowed) {
      const nextAllowed = Array.from(
        new Set([...mat.allowedWarehouseIds.map(Number).filter(Number.isFinite), targetWhId])
      );
      materialScopeUpdates.push({ materialId: matId, allowedWarehouseIds: nextAllowed });
    }
  }

  // 6. Build human-readable summaries
  const sourceWhIds = Array.from(
    new Set([...sourceTxCountMap.keys(), ...sourceOrderSetMap.keys()])
  ).filter((id) => id !== targetWhId);

  const sourceBreakdown: SourceWarehouseBreakdown[] = sourceWhIds
    .map((whId) => ({
      warehouseId: whId,
      warehouseName: whNameById.get(whId) || sourceWhNameFallback.get(whId) || `انبار #${whId}`,
      transactionCount: sourceTxCountMap.get(whId) || 0,
      orderCount: sourceOrderSetMap.get(whId)?.size || 0,
    }))
    .sort((a, b) => b.transactionCount - a.transactionCount || b.orderCount - a.orderCount);

  const materialDeltas: MaterialDeltaPreview[] = Array.from(materialTargetDeltaMap.entries())
    .map(([matId, targetDelta]) => {
      const mat = matById.get(matId);
      const fallback = materialMetaFallback.get(matId);
      return {
        materialId: matId,
        materialName: mat?.name || fallback?.name || `کالا #${matId}`,
        unit: mat?.unit || fallback?.unit || 'واحد',
        targetWarehouseDelta: roundQty4(targetDelta),
        sourceRestoredTotal: roundQty4(-targetDelta),
      };
    })
    .filter((m) => Math.abs(m.targetWarehouseDelta) > 0.00005)
    .sort((a, b) => Math.abs(b.targetWarehouseDelta) - Math.abs(a.targetWarehouseDelta));

  return {
    targetWarehouseId: targetWhId,
    targetWarehouseName: targetWhName,
    migratedTransactionIds: migratedTxs.map((t) => Number(t.id)),
    migratedOrderIds,
    stockDeltas,
    kardexPatches,
    materialScopeUpdates,
    affectedOrderCount: uniqueOrderKeys.size,
    affectedTransactionCount: migratedTxs.length,
    affectedMaterialCount: touchedMaterialIds.size,
    sourceBreakdown,
    materialDeltas,
  };
}

/**
 * Atomically sets the sole default warehouse for a given role ('production' or 'purchase').
 * Uses full-table scan instead of IndexedDB boolean key queries (which silently fail on booleans).
 */
export async function setDefaultWarehouseRole(
  warehouseId: number,
  role: WarehouseDefaultRole
): Promise<Warehouse> {
  const targetId = Number(warehouseId);
  let targetWh: Warehouse | undefined;
  let previousDefaultName = '';

  await db.transaction('rw', [db.warehouses], async () => {
    const allWarehouses = await db.warehouses.toArray();
    targetWh = allWarehouses.find((w) => Number(w.id) === targetId);
    if (!targetWh || !targetWh.id) {
      throw new Error('انبار انتخاب‌شده یافت نشد.');
    }

    const field: 'isProductionDefault' | 'isPurchaseDefault' =
      role === 'production' ? 'isProductionDefault' : 'isPurchaseDefault';

    for (const w of allWarehouses) {
      if (!w.id) continue;
      if (Number(w.id) === targetId) {
        const patch: Partial<Warehouse> = { [field]: true };
        if (w.isActive === false) {
          patch.isActive = true;
        }
        if (!w[field] || w.isActive === false) {
          await db.warehouses.update(w.id, patch);
        }
      } else if (w[field]) {
        previousDefaultName = previousDefaultName || w.name;
        await db.warehouses.update(w.id, { [field]: false });
      }
    }
  });

  if (!targetWh) {
    throw new Error('انبار انتخاب‌شده یافت نشد.');
  }

  const roleTitle =
    role === 'production'
      ? 'انبار پیش‌فرض فروش، تولید و پخت‌وپز'
      : 'انبار پیش‌فرض ورود فاکتورهای خرید';

  recordUserActivity({
    action: 'update',
    module: 'warehouse',
    entityType: 'warehouse',
    entityId: targetId,
    title: `تغییر ${roleTitle} به «${targetWh.name}»`,
    details: previousDefaultName
      ? `${roleTitle} از «${previousDefaultName}» به «${targetWh.name}» تغییر یافت.`
      : `${roleTitle} روی «${targetWh.name}» تنظیم شد.`,
  });

  triggerServerDbSync(100);
  return {
    ...targetWh,
    isActive: true,
    ...(role === 'production' ? { isProductionDefault: true } : { isPurchaseDefault: true }),
  };
}

/**
 * Dry-run preview of migrating previous sales invoices to a target warehouse.
 */
export async function previewMigrateSalesInvoicesToWarehouse(
  targetWarehouseId: number,
  options: SalesMigrationOptions = {}
): Promise<SalesMigrationPreview> {
  const targetWhId = Number(targetWarehouseId);
  const [warehouses, orders, stockTransactions, warehouseStocks, rawMaterials] = await Promise.all([
    db.warehouses.toArray(),
    db.orders.toArray(),
    db.stockTransactions.toArray(),
    db.warehouseStocks.toArray(),
    db.rawMaterials.toArray(),
  ]);

  const targetWh = warehouses.find((w) => Number(w.id) === targetWhId);
  if (!targetWh || !targetWh.id) {
    throw new Error('انبار مقصد یافت نشد.');
  }

  const plan = computeSalesInvoiceMigrationPlan({
    targetWarehouse: targetWh,
    warehouses,
    orders,
    stockTransactions,
    warehouseStocks,
    rawMaterials,
    sourceWarehouseId: options.sourceWarehouseId ?? 'all',
  });

  return {
    targetWarehouseId: plan.targetWarehouseId,
    targetWarehouseName: plan.targetWarehouseName,
    sourceWarehouseId: options.sourceWarehouseId ?? 'all',
    affectedOrderCount: plan.affectedOrderCount,
    affectedTransactionCount: plan.affectedTransactionCount,
    affectedMaterialCount: plan.affectedMaterialCount,
    materialsNeedingScopeExpansionCount: plan.materialScopeUpdates.length,
    sourceBreakdown: plan.sourceBreakdown,
    materialDeltas: plan.materialDeltas,
    _plan: plan,
  };
}

/**
 * Atomically migrates historical sales invoices (orders + stockTransactions + warehouseStocks + allowedWarehouseIds)
 * to the selected target warehouse inside a single Dexie transaction.
 */
export async function migrateSalesInvoicesToWarehouse(
  targetWarehouseId: number,
  options: SalesMigrationOptions = {}
): Promise<SalesMigrationResult> {
  const targetWhId = Number(targetWarehouseId);
  const shouldSetDefault = Boolean(options.alsoSetAsProductionDefault);

  let result: SalesMigrationResult = {
    targetWarehouseId: targetWhId,
    targetWarehouseName: '',
    migratedOrderCount: 0,
    migratedTransactionCount: 0,
    updatedStockPairsCount: 0,
    recalculatedKardexCount: 0,
    expandedMaterialScopeCount: 0,
    setAsProductionDefault: false,
  };
  let sourceSummaryText = '';

  setActivityLoggingSuppressed(true);
  try {
    await db.transaction(
      'rw',
      [db.warehouses, db.orders, db.stockTransactions, db.warehouseStocks, db.rawMaterials],
      async () => {
        const [warehouses, orders, stockTransactions, warehouseStocks, rawMaterials] =
          await Promise.all([
            db.warehouses.toArray(),
            db.orders.toArray(),
            db.stockTransactions.toArray(),
            db.warehouseStocks.toArray(),
            db.rawMaterials.toArray(),
          ]);

        const targetWh = warehouses.find((w) => Number(w.id) === targetWhId);
        if (!targetWh || !targetWh.id) {
          throw new Error('انبار مقصد یافت نشد.');
        }

        // 1. Optional: make target warehouse the sole isProductionDefault warehouse
        let didSetDefault = false;
        if (shouldSetDefault) {
          for (const w of warehouses) {
            if (!w.id) continue;
            if (Number(w.id) === targetWhId) {
              if (!w.isProductionDefault || w.isActive === false) {
                await db.warehouses.update(w.id, {
                  isProductionDefault: true,
                  isActive: true,
                });
                didSetDefault = true;
              }
            } else if (w.isProductionDefault) {
              await db.warehouses.update(w.id, { isProductionDefault: false });
              didSetDefault = true;
            }
          }
        }

        // 2. Compute exact migration plan against live transactional snapshot
        const plan = computeSalesInvoiceMigrationPlan({
          targetWarehouse: targetWh,
          warehouses,
          orders,
          stockTransactions,
          warehouseStocks,
          rawMaterials,
          sourceWarehouseId: options.sourceWarehouseId ?? 'all',
        });

        sourceSummaryText = plan.sourceBreakdown
          .map((s) => `${s.warehouseName} (${s.transactionCount} ردیف)`)
          .join('، ');

        // 3. Apply exact net balance deltas to warehouseStocks (consolidating duplicates safely)
        for (const item of plan.stockDeltas) {
          await applyDeltaToWarehouseStock(item.warehouseId, item.materialId, item.delta);
        }

        // 4. Patch migrated & recalculated stockTransactions (warehouseId, warehouseName, quantityBefore, quantityAfter)
        for (const patch of plan.kardexPatches) {
          await db.stockTransactions.update(patch.id, {
            warehouseId: patch.warehouseId,
            warehouseName: patch.warehouseName,
            quantityBefore: patch.quantityBefore,
            quantityAfter: patch.quantityAfter,
          });
        }

        // 5. Update productionWarehouseId on affected sales orders
        for (const orderId of plan.migratedOrderIds) {
          await db.orders.update(orderId, {
            productionWarehouseId: targetWhId,
          });
        }

        // 6. Expand allowedWarehouseIds on restricted materials moved to target warehouse
        for (const upd of plan.materialScopeUpdates) {
          await db.rawMaterials.update(upd.materialId, {
            allowedWarehouseIds: upd.allowedWarehouseIds,
          });
        }

        result = {
          targetWarehouseId: targetWhId,
          targetWarehouseName: targetWh.name,
          migratedOrderCount: plan.affectedOrderCount,
          migratedTransactionCount: plan.affectedTransactionCount,
          updatedStockPairsCount: plan.stockDeltas.length,
          recalculatedKardexCount: plan.kardexPatches.length,
          expandedMaterialScopeCount: plan.materialScopeUpdates.length,
          setAsProductionDefault: didSetDefault,
        };
      }
    );
  } finally {
    setActivityLoggingSuppressed(false);
  }

  if (
    result.migratedTransactionCount > 0 ||
    result.migratedOrderCount > 0 ||
    result.setAsProductionDefault
  ) {
    recordUserActivity({
      action: 'update',
      module: 'warehouse',
      entityType: 'warehouse_sales_migration',
      entityId: targetWhId,
      title: `انتقال فاکتورهای فروش قبلی به انبار «${result.targetWarehouseName}»`,
      details: `${result.migratedOrderCount} فاکتور فروش و ${result.migratedTransactionCount} ردیف کاردکس مصرف به انبار «${result.targetWarehouseName}» منتقل و موجودی‌ها دقیقاً بازتوزیع شد.${sourceSummaryText ? ` مبدا: ${sourceSummaryText}` : ''}`,
    });
    triggerServerDbSync(100);
  }

  return result;
}

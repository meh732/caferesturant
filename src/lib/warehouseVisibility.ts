import { db, RawMaterial, Warehouse, ActivityLogChange } from './db';
import { recordUserActivity } from './activityLogger';
import { triggerServerDbSync } from './serverSync';

/**
 * Checks whether a material is restricted to a custom subset of warehouses
 * rather than being automatically visible in all warehouses.
 */
export function isMaterialWarehouseRestricted(
  material: Pick<RawMaterial, 'allowedWarehouseIds'>
): boolean {
  return Array.isArray(material.allowedWarehouseIds);
}

/**
 * Determines whether a raw material should appear and be active in a specific warehouse.
 * - If warehouseId is null/undefined/0 (e.g., global view), returns true unless explicitly
 *   filtered elsewhere.
 * - If material.allowedWarehouseIds is undefined/null, it is visible in ALL warehouses
 *   (full backward compatibility with existing items).
 * - Otherwise, returns true only if warehouseId is included in allowedWarehouseIds.
 */
export function isMaterialVisibleInWarehouse(
  material: Pick<RawMaterial, 'allowedWarehouseIds'>,
  warehouseId?: number | null
): boolean {
  if (!warehouseId) return true;
  if (!Array.isArray(material.allowedWarehouseIds)) return true;
  const targetId = Number(warehouseId);
  return material.allowedWarehouseIds.some((id) => Number(id) === targetId);
}

/**
 * Returns the concrete list of warehouse IDs in which this material is active,
 * expanding unrestricted materials to all provided warehouses.
 */
export function getEffectiveMaterialWarehouseIds(
  material: Pick<RawMaterial, 'allowedWarehouseIds'>,
  warehouses: Pick<Warehouse, 'id'>[]
): number[] {
  const validWhIds = warehouses
    .map((w) => Number(w.id))
    .filter((id) => Number.isFinite(id) && id > 0);

  if (!Array.isArray(material.allowedWarehouseIds)) {
    return validWhIds;
  }

  const validSet = new Set(validWhIds);
  const seen = new Set<number>();
  const result: number[] = [];
  for (const rawId of material.allowedWarehouseIds) {
    const id = Number(rawId);
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

/**
 * Computes the next `allowedWarehouseIds` array for a material when toggling
 * its presence in a single warehouse, preserving all other warehouses safely.
 */
export function toggleMaterialInSingleWarehouse(
  material: Pick<RawMaterial, 'allowedWarehouseIds'>,
  targetWarehouseId: number,
  include: boolean,
  allWarehouses: Pick<Warehouse, 'id'>[]
): number[] {
  const validWhIds = allWarehouses
    .map((w) => Number(w.id))
    .filter((id) => Number.isFinite(id) && id > 0);
  const currentIds = getEffectiveMaterialWarehouseIds(material, allWarehouses);
  const nextSet = new Set<number>(currentIds);

  if (include) {
    nextSet.add(Number(targetWarehouseId));
  } else {
    nextSet.delete(Number(targetWarehouseId));
  }

  return validWhIds.filter((id) => nextSet.has(id));
}

/**
 * Human-readable Persian summary of which warehouses a material belongs to.
 */
export function formatMaterialWarehouseScopeLabel(
  material: Pick<RawMaterial, 'allowedWarehouseIds'>,
  warehouses: Pick<Warehouse, 'id' | 'name'>[]
): string {
  if (!Array.isArray(material.allowedWarehouseIds)) {
    return 'همه انبارها';
  }
  const activeNames = warehouses
    .filter((w) => w.id && material.allowedWarehouseIds!.includes(Number(w.id)))
    .map((w) => w.name);

  if (activeNames.length === 0) {
    return 'بدون انبار (مخفی)';
  }
  if (activeNames.length <= 2) {
    return activeNames.join('، ');
  }
  return `${activeNames.length} انبار (${activeNames.slice(0, 2).join('، ')} و ...)`;
}

/**
 * Normalizes a list of warehouse IDs into a deduplicated sorted array (or undefined for all-warehouses mode).
 */
export function normalizeAllowedWarehouseIds(
  mode: 'all' | 'selected',
  selectedIds: number[],
  allWarehouses: Pick<Warehouse, 'id'>[]
): number[] | undefined {
  if (mode === 'all') return undefined;
  const validSet = new Set(
    allWarehouses.map((w) => Number(w.id)).filter((id) => Number.isFinite(id) && id > 0)
  );
  const unique = new Set<number>();
  for (const id of selectedIds) {
    const num = Number(id);
    if (validSet.has(num)) unique.add(num);
  }
  return Array.from(unique);
}

/**
 * Checks equality between two allowedWarehouseIds states (undefined vs number[]).
 */
export function areWarehouseScopesEqual(
  a?: number[],
  b?: number[]
): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  if (a.length !== b.length) return false;
  const setA = new Set(a.map(Number));
  return b.every((id) => setA.has(Number(id)));
}

/**
 * Atomically updates `allowedWarehouseIds` for multiple raw materials in Dexie,
 * writes an activity log, and triggers server sync.
 */
export async function applyBulkMaterialWarehouseAssignments(
  updates: Array<{
    materialId: number;
    allowedWarehouseIds: number[] | undefined;
  }>,
  warehouses: Pick<Warehouse, 'id' | 'name'>[]
): Promise<number> {
  if (!updates || updates.length === 0) return 0;

  const updateMap = new Map<number, number[] | undefined>();
  updates.forEach((u) => updateMap.set(Number(u.materialId), u.allowedWarehouseIds));
  const ids = Array.from(updateMap.keys());

  const changes: ActivityLogChange[] = [];
  let changedCount = 0;

  await db.transaction('rw', db.rawMaterials, async () => {
    const existing = await db.rawMaterials.bulkGet(ids);
    const toPut: RawMaterial[] = [];

    for (const mat of existing) {
      if (!mat || !mat.id) continue;
      if (!updateMap.has(mat.id)) continue;
      const nextScope = updateMap.get(mat.id);
      if (areWarehouseScopesEqual(mat.allowedWarehouseIds, nextScope)) continue;

      const oldLabel = formatMaterialWarehouseScopeLabel(mat, warehouses);
      const newLabel = formatMaterialWarehouseScopeLabel(
        { allowedWarehouseIds: nextScope },
        warehouses
      );

      changes.push({
        field: `material_${mat.id}`,
        label: mat.name,
        oldValue: oldLabel,
        newValue: newLabel,
      });

      const updatedMat: RawMaterial = { ...mat };
      if (nextScope === undefined) {
        delete updatedMat.allowedWarehouseIds;
      } else {
        updatedMat.allowedWarehouseIds = [...nextScope];
      }
      toPut.push(updatedMat);
      changedCount++;
    }

    if (toPut.length > 0) {
      await db.rawMaterials.bulkPut(toPut);
    }
  });

  if (changedCount > 0) {
    recordUserActivity({
      action: 'update',
      module: 'warehouse',
      entityType: 'material_warehouse_visibility',
      title: `تنظیم انبارهای مجاز برای ${changedCount} کالا`,
      details: `محدوده نمایش و فعالیت ${changedCount} قلم کالا در انبارها به‌روزرسانی شد.`,
      changes: changes.slice(0, 15),
    });
    triggerServerDbSync(50);
  }

  return changedCount;
}

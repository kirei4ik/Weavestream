import { z } from 'zod';
import { actScanAppendSchema } from './act-scan.js';

export const inventoryId = z.string().uuid();
export const startInventory = z.object({ locationId: inventoryId }).strict();
export const scanInventory = actScanAppendSchema
  .pick({ value: true })
  .extend({
    locationId: inventoryId,
    employeeId: inventoryId.nullable(),
  })
  .strict();
export const finishInventory = z.object({ version: z.number().int().positive() }).strict();
export type InventoryScan = z.infer<typeof scanInventory>;

const reference = z.object({ id: inventoryId, name: z.string() });
const item = reference.extend({
  number: z.string().nullable(),
  location: reference.nullable(),
  employee: reference.nullable(),
  expected: z.boolean(),
  observed: z
    .object({ location: reference, employee: reference.nullable(), at: z.string().datetime() })
    .nullable(),
});
export const inventorySnapshot = z.object({ location: reference, items: z.array(item) });
export type InventorySnapshot = z.infer<typeof inventorySnapshot>;
export type InventorySummary = {
  id: string;
  locationName: string;
  startedAt: string;
  finishedAt: string | null;
  version: number;
};
export type InventoryRound = InventorySummary & InventorySnapshot;
export type InventoryHome = {
  locations: z.infer<typeof reference>[];
  employees: z.infer<typeof reference>[];
  rounds: InventorySummary[];
};

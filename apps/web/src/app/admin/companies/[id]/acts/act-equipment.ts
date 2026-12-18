export type ActEquipmentHit = {
  id: string;
  name: string;
  layoutSlug: string;
  layoutName: string;
  inventoryNo: string | null;
  model: string | null;
  serial: string | null;
  matchedOn: 'name' | 'inventory_no' | 'model' | 'serial' | null;
};

/** Keep every new row from the next server page. A repeated id is not listed twice. */
export function appendEquipmentPage<T extends { id: string }>(current: T[], page: T[]): T[] {
  const seen = new Set(current.map((row) => row.id));
  const next = current.slice();
  for (const row of page) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    next.push(row);
  }
  return next;
}

export type EquipmentQueryKey = { q: string; type: string; senderId: string };

/** The cursor belongs to one search. A new sender, text, or type retires it. */
export function equipmentPageIsCurrent(
  page: EquipmentQueryKey & { cursor: string | null },
  current: EquipmentQueryKey,
): boolean {
  return page.cursor !== null
    && page.q === current.q
    && page.type === current.type
    && page.senderId === current.senderId;
}

export function equipmentSearchPath(
  companyId: string,
  query: { q?: string; type?: string; limit?: number; cursor?: string | null; senderId?: string | null },
): string {
  const params = new URLSearchParams();
  const q = query.q?.trim();
  if (q) params.set('q', q);
  if (query.type) params.set('type', query.type);
  // Server filters by the selected «Сдал». Absent means no employee filter.
  if (query.senderId) params.set('senderId', query.senderId);
  params.set('limit', String(query.limit ?? 50));
  if (query.cursor) params.set('cursor', query.cursor);
  return `/companies/${companyId}/acts/equipment?${params.toString()}`;
}

export function equipmentPickRefusal(lines: Array<{ assetId: string }>, assetId: string): string | null {
  if (lines.some((line) => line.assetId === assetId)) {
    return 'Это оборудование уже в акте.';
  }
  return null;
}

const MATCH_LABEL: Record<Exclude<ActEquipmentHit['matchedOn'], null>, string> = {
  name: 'имя',
  inventory_no: 'инвентарный номер',
  model: 'модель',
  serial: 'серийный номер',
};

export function equipmentMatchLabel(matchedOn: ActEquipmentHit['matchedOn']): string | null {
  return matchedOn ? `Совпадение: ${MATCH_LABEL[matchedOn]}` : null;
}

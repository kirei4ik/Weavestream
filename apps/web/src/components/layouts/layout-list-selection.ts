/**
 * Filter identity for a type list (ws-qv2).
 *
 * Sort and column layout do not hide rows, so they are not part of the key.
 * Any change that can drop a row must clear the selection: a bulk action
 * then sees only ids the operator still has on screen.
 */
export function layoutFilterKey(input: {
  layoutId: string;
  searchTerms: readonly string[];
  includeArchived: boolean;
  tagId: string | null;
  fieldFilters: Readonly<Record<string, string>>;
  presenceFilters: Readonly<Record<string, string>>;
  containsFilters?: Readonly<Record<string, string>>;
}): string {
  const entries = (record: Readonly<Record<string, string>>) =>
    Object.entries(record).sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify({
    layoutId: input.layoutId,
    searchTerms: [...input.searchTerms],
    includeArchived: input.includeArchived,
    tagId: input.tagId,
    fieldFilters: entries(input.fieldFilters),
    presenceFilters: entries(input.presenceFilters),
    containsFilters: entries(input.containsFilters ?? {}),
  });
}

/**
 * Checked ids that are still in the visible list, in that list's order.
 * An id hidden by the current filter is omitted even if it remains checked.
 */
export function confirmedVisibleIds(
  visibleIds: readonly string[],
  selectedIds: ReadonlySet<string>,
): string[] {
  return visibleIds.filter((id) => selectedIds.has(id));
}

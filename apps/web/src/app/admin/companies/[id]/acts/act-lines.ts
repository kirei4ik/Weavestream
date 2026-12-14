export type ActLineDraft = {
  assetId: string;
  label: string;
  layoutSlug: string;
  position: number;
  expectedVersion: number | null;
  /** Posted movement this line is the basis of. Absent until that post. */
  movementId?: string | null;
};

/** Move a line and renumber positions from 1. Saving does not post the act. */
export function moveActLine(lines: ActLineDraft[], index: number, direction: -1 | 1): ActLineDraft[] {
  const target = index + direction;
  if (target < 0 || target >= lines.length) return lines;
  const next = lines.slice();
  const [row] = next.splice(index, 1);
  next.splice(target, 0, row!);
  return next.map((line, i) => ({ ...line, position: i + 1 }));
}

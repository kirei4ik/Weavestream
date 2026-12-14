import { moveActLine, type ActLineDraft } from './act-lines';

const lines: ActLineDraft[] = [
  { assetId: 'a', label: 'A', layoutSlug: 'computer', position: 1, expectedVersion: 3 },
  { assetId: 'b', label: 'B', layoutSlug: 'office', position: 2, expectedVersion: 1 },
  { assetId: 'c', label: 'C', layoutSlug: 'peripheral', position: 3, expectedVersion: 2 },
];

describe('moveActLine', () => {
  it('swaps a line and keeps the captured version', () => {
    const moved = moveActLine(lines, 2, -1);
    expect(moved.map((line) => line.assetId)).toEqual(['a', 'c', 'b']);
    expect(moved.map((line) => line.position)).toEqual([1, 2, 3]);
    expect(moved[1]?.expectedVersion).toBe(2);
  });

  it('leaves the list alone at the ends', () => {
    expect(moveActLine(lines, 0, -1)).toBe(lines);
    expect(moveActLine(lines, 2, 1)).toBe(lines);
  });
});

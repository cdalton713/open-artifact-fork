export interface VisibleLayer {
  key: string;
  depth: number;
}

/** File names may contain colons. Only the suffix identifies an element. */
export function elementRow(key: string): { path: string; tid: number } | null {
  const split = key.lastIndexOf(':');
  const path = key.slice(0, split);
  const suffix = key.slice(split + 1);
  if (!path.endsWith('.dc.html') || !/^\d+$/.test(suffix)) return null;
  return { path, tid: Number(suffix) };
}

/** The next board or group takes the old row's place before an earlier one does. */
export function otherRoots(rows: readonly VisibleLayer[], key: string): string[] {
  const at = rows.findIndex(row => row.key === key);
  if (at < 0) return [];
  const neighbors = rows.slice(at + 1).concat(rows.slice(0, at).reverse());
  return neighbors.filter(row => row.depth === 1).map(row => row.key);
}

/** Return to a surviving group, then the next visible layer at that position. */
export function afterRemoval(before: readonly VisibleLayer[], after: readonly VisibleLayer[], key: string): string | undefined {
  const index = before.findIndex(row => row.key === key);
  if (index < 0) return undefined;
  const visible = new Set(after.map(row => row.key));
  let depth = before[index]!.depth;
  for (let i = index - 1; i >= 0 && depth > 1; i--) {
    const parent = before[i]!;
    if (parent.depth >= depth) continue;
    if (visible.has(parent.key)) return parent.key;
    depth = parent.depth;
  }
  return otherRoots(before, key).find(k => visible.has(k)) ?? after[Math.min(index, after.length - 1)]?.key;
}

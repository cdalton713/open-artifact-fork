/**
 * Shorter answers of `ArtifactData`, for an agent that checks what it wrote without reading it all back: a list or a
 * query with `limit: 0` answers how many documents there are and none of them, and a write with `summary` answers how
 * many writes were made in place of a row for each. The daemon and a host's server shape their answers here, so both
 * say the same.
 *
 * Platform neutral: no Node or DOM APIs.
 */

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * A list's or a query's answer as a count: `total`, the collection's or the query's, and no documents. Where the
 * type's server gives no total, `count` of the page read and its `next_cursor`. Another answer is as it came.
 */
export function countDataRead(out: Record<string, unknown>): Record<string, unknown> {
  const listed = Array.isArray(out.docs) ? out.docs : Array.isArray(out.documents) ? out.documents : null;
  if (!listed) return out;
  const { docs: _docs, documents: _documents, next_cursor: next, total, ...rest } = out;
  return typeof total === 'number' ? { ...rest, total } : { ...rest, count: listed.length, ...(typeof next === 'string' ? { next_cursor: next } : {}) };
}

/**
 * A write's answer in a line: how many writes were made and how many of each kind, without the row for each. A batch
 * is made whole or not at all, so there is no list of failures to give: a refusal names what was wrong and nothing is written.
 */
export function summarizeDataWrites(out: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(out.writes)) return out;
  const { writes, ...rest } = out;
  const ops: Record<string, number> = {};
  for (const row of writes) {
    const op = isObject(row) && typeof row.op === 'string' ? row.op : 'write';
    ops[op] = (ops[op] ?? 0) + 1;
  }
  return { ...rest, written: writes.length, ops };
}

/**
 * The shapes of a page's records, as its declaration gives them (`capabilities.db.records`), and what is wrong with
 * a record an agent writes. A type's page reads its records with its own code, and a record that does not fit shows
 * nothing, or breaks the page, long after the write that made it was answered as made: the declaration lets the write
 * itself be refused, with the field named.
 *
 * ```js
 * var capabilities = { db: { records: {
 *   chapters: { required: ['title', 'order'], fields: { title: 'string', order: 'integer', status: ['draft', 'done'] }, closed: true },
 *   'books/{id}/notes': { fields: { text: 'string', tags: 'string[]' } },
 * } } };
 * ```
 *
 * A small set of rules on purpose, not JSON Schema: a field's kind or the values it takes, the fields a record must
 * have, and whether it may have others. Only what an agent writes is checked (`ArtifactData`): the page's own writes
 * are its author's code.
 *
 * Platform neutral: no Node or DOM APIs.
 */

/** What a field may hold; `string[]` and `number[]` are lists of those. */
export const RECORD_FIELD_KINDS = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'string[]', 'number[]'] as const;
export type RecordFieldKind = (typeof RECORD_FIELD_KINDS)[number];

/** A field's rule: its kind, or the values it takes. */
export type RecordFieldRule = { kind: RecordFieldKind } | { values: readonly (string | number | boolean | null)[] };

/** One collection's shape. */
export interface RecordShape {
  /** The collection as declared (`chapters`, `books/{id}/notes`). */
  collection: string;
  /** Its path segments; null stands for any document id. */
  segments: (string | null)[];
  required: string[];
  /** By field name (a dot path for a field inside an object). */
  fields: Map<string, RecordFieldRule>;
  /** Whether a record may hold only the declared fields. */
  closed: boolean;
}

export interface RecordShapes {
  shapes: RecordShape[];
  /** What in the declaration could not be read; such a collection, or field, is not checked. */
  problems: string[];
}

const COLLECTIONS_MAX = 50;
const FIELDS_MAX = 100;
const VALUES_MAX = 100;
/** How many things wrong with one record a refusal names. */
const SHOWN_MAX = 5;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isKind = (value: unknown): value is RecordFieldKind => (RECORD_FIELD_KINDS as readonly unknown[]).includes(value);
const isPlain = (value: unknown): value is string | number | boolean | null => value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
const NAME = /^[^\s/]{1,200}$/;

/** Reads `capabilities.db` for its `records`. None declared: no shapes, and nothing is checked. */
export function compileRecordShapes(db: unknown): RecordShapes {
  const records = isObject(db) ? db.records : undefined;
  const out: RecordShapes = { shapes: [], problems: [] };
  if (records === undefined || records === null) return out;
  if (!isObject(records)) return { shapes: [], problems: ['db.records is an object: a shape for each collection, by its path.'] };
  const entries = Object.entries(records);
  if (entries.length > COLLECTIONS_MAX) return { shapes: [], problems: [`db.records holds at most ${COLLECTIONS_MAX} collections.`] };
  for (const [collection, raw] of entries) {
    const at = `db.records[${JSON.stringify(collection)}]`;
    const parts = collection.replace(/^\/+|\/+$/g, '').split('/');
    // A collection's path has an odd number of segments: chapters, books/{id}/notes.
    if (parts.length % 2 !== 1 || parts.some((part, i) => (i % 2 === 1 ? !/^(\*|\{[A-Za-z0-9_]+\})$/.test(part) : !NAME.test(part) || part === '.' || part === '..'))) {
      out.problems.push(`${at}: a collection's path, such as "chapters" or "books/{id}/notes".`);
      continue;
    }
    if (!isObject(raw)) {
      out.problems.push(`${at}: an object with fields, required or closed.`);
      continue;
    }
    const fields = new Map<string, RecordFieldRule>();
    const declared = raw.fields === undefined ? {} : raw.fields;
    if (!isObject(declared) || Object.keys(declared).length > FIELDS_MAX) {
      out.problems.push(`${at}.fields: an object of at most ${FIELDS_MAX} fields, each with its kind or the values it takes.`);
      continue;
    }
    for (const [name, rule] of Object.entries(declared)) {
      if (!NAME.test(name)) out.problems.push(`${at}.fields: ${JSON.stringify(name)} is not a field name.`);
      else if (isKind(rule)) fields.set(name, { kind: rule });
      else if (Array.isArray(rule) && rule.length > 0 && rule.length <= VALUES_MAX && rule.every(isPlain)) fields.set(name, { values: rule });
      else out.problems.push(`${at}.fields.${name}: one of ${RECORD_FIELD_KINDS.join(', ')}, or the list of the values it takes.`);
    }
    const required = raw.required === undefined ? [] : raw.required;
    if (!Array.isArray(required) || required.length > FIELDS_MAX || !required.every((name): name is string => typeof name === 'string' && NAME.test(name))) {
      out.problems.push(`${at}.required: a list of field names.`);
      continue;
    }
    if (raw.closed !== undefined && typeof raw.closed !== 'boolean') out.problems.push(`${at}.closed: true or false.`);
    out.shapes.push({ collection, segments: parts.map((part, i) => (i % 2 === 1 ? null : part)), required: [...new Set(required)], fields, closed: raw.closed === true });
  }
  return out;
}

/** The shape of the collection a document path is in, if one is declared. */
export function recordShapeOf(shapes: readonly RecordShape[], path: string): RecordShape | null {
  const collection = path.split('/').slice(0, -1);
  return shapes.find((shape) => shape.segments.length === collection.length && shape.segments.every((part, i) => part === null || part === collection[i])) ?? null;
}

const fieldOf = (data: unknown, name: string): unknown => name.split('.').reduce<unknown>((at, key) => (isObject(at) && Object.hasOwn(at, key) ? at[key] : undefined), data);
const absent = (value: unknown): boolean => value === undefined || value === null;
const shown = (value: unknown): string => {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
};

const KIND_WORDS: Record<RecordFieldKind, string> = {
  string: 'a string',
  number: 'a number',
  integer: 'a whole number',
  boolean: 'true or false',
  object: 'an object',
  array: 'a list',
  'string[]': 'a list of strings',
  'number[]': 'a list of numbers',
};

function fits(value: unknown, kind: RecordFieldKind): boolean {
  switch (kind) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return isObject(value);
    case 'array':
      return Array.isArray(value);
    case 'string[]':
      return Array.isArray(value) && value.every((item) => typeof item === 'string');
    case 'number[]':
      return Array.isArray(value) && value.every((item) => typeof item === 'number' && Number.isFinite(item));
  }
}

const takes = (rule: RecordFieldRule): string => ('kind' in rule ? KIND_WORDS[rule.kind] : `one of ${rule.values.map((value) => JSON.stringify(value)).join(', ')}`);

/** What is wrong with `data` as a record of `shape`, by field: the field's name, then the sentence about it. */
function problemsOf(shape: RecordShape, data: unknown): Map<string, string> {
  const found = new Map<string, string>();
  for (const name of shape.required) {
    const rule = shape.fields.get(name);
    if (absent(fieldOf(data, name))) found.set(name, `${name} is missing${rule ? ` (${takes(rule)})` : ''}`);
  }
  for (const [name, rule] of shape.fields) {
    const value = fieldOf(data, name);
    if (absent(value) || found.has(name)) continue;
    const ok = 'kind' in rule ? fits(value, rule.kind) : rule.values.includes(value as string | number | boolean | null);
    if (!ok) found.set(name, `${name} is ${shown(value)}; it takes ${takes(rule)}`);
  }
  if (shape.closed && isObject(data)) {
    const known = new Set([...shape.fields.keys(), ...shape.required].map((name) => name.split('.')[0]!));
    for (const name of Object.keys(data)) if (!known.has(name)) found.set(name, `${name} is not a field of ${shape.collection} (its fields: ${[...known].join(', ')})`);
  }
  return found;
}

/**
 * Why the record at `path` may not be written as `next`, or undefined. `previous` is the record as it was: a field the
 * write leaves as it found it is not held against the write, so a record the page made can still be changed elsewhere.
 * The sentence names each field (at most five), ready to follow the path.
 */
export function recordProblem(shapes: readonly RecordShape[], path: string, next: unknown, previous?: unknown): string | undefined {
  if (next === undefined || next === null) return undefined;
  const shape = recordShapeOf(shapes, path);
  if (!shape) return undefined;
  const same = (name: string): boolean => previous !== undefined && previous !== null && JSON.stringify(fieldOf(previous, name)) === JSON.stringify(fieldOf(next, name));
  const problems = [...problemsOf(shape, next)].filter(([name]) => !same(name)).map(([, sentence]) => sentence);
  if (!problems.length) return undefined;
  const more = problems.length - SHOWN_MAX;
  return `${problems.slice(0, SHOWN_MAX).join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
}

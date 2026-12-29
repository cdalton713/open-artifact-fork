/**
 * Paint documents: the heavy paint of an element kept beside its document.
 *
 * ```
 * elements/<id>          {…, paint: {<key>: true, …}}   names its paint documents
 * paint/<id>~<key>       {wet} / {brushed, recolored, brushedOff}
 * ```
 *
 * Only pictures and strokes have paint. Two kinds of field move out of the
 * element: maps merged entry by entry ({@link PAINT_ENTRY_FIELDS}) and
 * values taken whole ({@link PAINT_WHOLE_FIELDS}). Reading puts them back
 * on the element; writing sends each part back where it was last time
 * (an entry or value written in the element document stays there) and
 * puts anything new in the element's first paint document, opening one
 * when it has none. A paint document no element names is left alone by
 * edits and tidied away later ({@link strayPaintUpkeep}).
 */

import type { DocumentMap, DocumentValue } from '@openartifactsai/live-store/engine';
import { ELEMENT_ID_PATTERN, type ElementId } from './schema.ts';
import { canonicalValuesEqual, escapedJsonByteLength } from './json.ts';

/** The collection of paint documents. */
export const PAINT_COLLECTION = 'paint';
/** Most paint documents an element names. */
export const MAX_ELEMENT_PAINTS = 8;
/** How long a paint document no element names stays before it is deleted, ms. */
export const STRAY_PAINT_TTL_MS = 600_000;
/** Fields whose entries merge one by one. */
export const PAINT_ENTRY_FIELDS = ['brushed', 'recolored'] as const;
/** Fields taken whole. */
export const PAINT_WHOLE_FIELDS = ['brushedOff', 'wet'] as const;

const PAINT_KEY_PATTERN = /^[a-z\d]{1,8}$/;
const ELEMENTS_PREFIX = 'elements/';
const PAINT_PREFIX = `${PAINT_COLLECTION}/`;

type Fields = Record<string, unknown>;

function fieldsOf(value: unknown): Fields | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : undefined;
}

/** Whether elements of this type keep paint documents. */
export function typeHasPaint(type: unknown): boolean {
  return type === 'image' || type === 'stroke';
}

/** The path of an element's paint document. */
export function paintPath(id: ElementId, key: string): string {
  return `${PAINT_PREFIX}${id}~${key}`;
}

/** The element id and key of a paint document path, or `undefined` when it is not one. */
export function paintPlaceOfPath(path: string): { id: ElementId; key: string } | undefined {
  if (!path.startsWith(PAINT_PREFIX)) return undefined;
  const rest = path.slice(PAINT_PREFIX.length);
  const split = rest.lastIndexOf('~');
  if (split < 0) return undefined;
  const id = rest.slice(0, split);
  const key = rest.slice(split + 1);
  return ELEMENT_ID_PATTERN.test(id) && PAINT_KEY_PATTERN.test(key) ? { id, key } : undefined;
}

/** The keys an element document names in `paint`. */
export function namedPaintKeys(element: DocumentValue | undefined): string[] {
  const named = fieldsOf(element?.paint);
  return named === undefined ? [] : Object.keys(named).filter((key) => PAINT_KEY_PATTERN.test(key));
}

/** The keys an element's paint is read from: named ones, those whose document exists first, at most {@link MAX_ELEMENT_PAINTS}. */
export function elementPaintKeys(id: ElementId, element: DocumentValue | undefined, documents: DocumentMap, prior: readonly string[] = []): string[] {
  const names = new Set(namedPaintKeys(element));
  for (const key of prior) if (element?.paint === undefined || documents.has(paintPath(id, key))) names.add(key);
  const sorted = [...names].sort();
  const present = sorted.filter((key) => documents.has(paintPath(id, key)));
  const absent = sorted.filter((key) => !documents.has(paintPath(id, key)));
  return [...present, ...absent].slice(0, MAX_ELEMENT_PAINTS);
}

/** `element` with each paint document's parts filled in where the element has none of its own. */
export function mergePaints(element: DocumentValue, paints: readonly DocumentValue[]): DocumentValue {
  if (paints.length === 0) return element;
  const merged: Fields = { ...element };
  for (const paint of paints) {
    for (const field of PAINT_ENTRY_FIELDS) {
      const entries = fieldsOf(paint[field]);
      if (entries !== undefined) merged[field] = { ...entries, ...fieldsOf(merged[field]) };
    }
    for (const field of PAINT_WHOLE_FIELDS) {
      const own = merged[field];
      if (own !== true && fieldsOf(own) === undefined && paint[field] !== undefined) merged[field] = paint[field];
    }
  }
  return merged;
}

/** An element document with its paint documents read in. */
export function composeElementPaint(id: ElementId, element: DocumentValue, documents: DocumentMap): DocumentValue {
  if (!typeHasPaint(element.type)) return element;
  const paints = elementPaintKeys(id, element, documents).flatMap((key): DocumentValue[] => {
    const paint = documents.get(paintPath(id, key));
    return paint === undefined ? [] : [paint];
  });
  return mergePaints(element, paints);
}

/** A fresh paint key: eight base-36 characters. */
export function createPaintKey(): string {
  let key = '';
  for (let index = 0; index < 8; index++) key += Math.floor(Math.random() * 36).toString(36);
  return key;
}

/** An element document split from its paint documents. */
export interface SplitPaint {
  element: DocumentValue;
  paints: Map<string, DocumentValue>;
}

/** Where a part went last time: the element document or one of its paint documents, with what is being written there now. */
interface PaintPlace {
  before: Fields | undefined;
  after: Fields;
}

/**
 * Splits a stored element from its paint. `previous` is the element
 * document as last stored, `keys` the paint documents it names and
 * `previousPaints` those of them that exist (key → document). Every entry
 * and value goes back where it was; new ones go to the first paint
 * document, or to one under `newKey()`. A paint document left empty
 * stays, as `{}`, and so does its key.
 */
export function splitPaint(
  stored: DocumentValue,
  keys: readonly string[],
  previous: DocumentValue | undefined,
  previousPaints: ReadonlyMap<string, DocumentValue>,
  newKey: () => string = createPaintKey,
): SplitPaint {
  const allFields: readonly string[] = [...PAINT_ENTRY_FIELDS, ...PAINT_WHOLE_FIELDS];
  if (keys.length === 0 && !allFields.some((field) => stored[field] !== undefined)) return { element: stored, paints: new Map() };
  const element: Fields = { ...stored };
  for (const field of allFields) delete element[field];
  const places: PaintPlace[] = [{ before: previous, after: element }, ...[...previousPaints.values()].map((paint): PaintPlace => ({ before: paint, after: {} }))];
  const fresh: Fields = {};
  for (const field of PAINT_ENTRY_FIELDS) {
    const holders = places.filter((place) => fieldsOf(place.before?.[field]) !== undefined);
    for (const holder of holders) holder.after[field] = {};
    for (const [entry, value] of Object.entries(fieldsOf(stored[field]) ?? {})) {
      const homes = holders.filter((holder) => fieldsOf(holder.before?.[field])?.[entry] !== undefined);
      if (homes.length === 0) fresh[field] = { ...fieldsOf(fresh[field]), [entry]: value };
      for (const home of homes) home.after[field] = { ...fieldsOf(home.after[field]), [entry]: value };
    }
  }
  for (const field of PAINT_WHOLE_FIELDS) {
    if (stored[field] === undefined) continue;
    const homes = places.filter((place) => place.before?.[field] !== undefined);
    if (homes.length === 0) fresh[field] = stored[field];
    else for (const home of homes) home.after[field] = stored[field];
  }
  const paints = new Map<string, DocumentValue>();
  [...previousPaints.keys()].forEach((key, index) => paints.set(key, places[index + 1]!.after));
  if (Object.keys(fresh).length > 0) {
    const first = paints.keys().next();
    const key = first.done === true ? newKey() : first.value;
    paints.set(key, mergePaints(paints.get(key) ?? {}, [fresh]));
  }
  const named = new Set([...keys, ...paints.keys()]);
  return { element: named.size > 0 ? { ...element, paint: Object.fromEntries([...named].map((key) => [key, true])) } : element, paints };
}

/**
 * Splits an element's stored document against the documents as they are
 * now (`documents`): the paint documents its current document names are
 * where its parts go back to.
 */
export function splitElementPaint(id: ElementId, stored: DocumentValue, documents: DocumentMap | undefined, newKey?: () => string): SplitPaint {
  const previous = documents?.get(`${ELEMENTS_PREFIX}${id}`);
  const keys = previous === undefined || documents === undefined ? [] : elementPaintKeys(id, previous, documents);
  const previousPaints = new Map(keys.flatMap((key): [string, DocumentValue][] => {
    const paint = documents?.get(paintPath(id, key));
    return paint === undefined ? [] : [[key, paint]];
  }));
  return splitPaint(stored, keys, previous, previousPaints, newKey);
}

/** The paint document paths some element document in `documents` names. */
export function namedPaintPaths(documents: DocumentMap): Set<string> {
  const named = new Set<string>();
  for (const [path, value] of documents) {
    if (!path.startsWith(ELEMENTS_PREFIX)) continue;
    const id = path.slice(ELEMENTS_PREFIX.length);
    for (const key of namedPaintKeys(value)) named.add(paintPath(id, key));
  }
  return named;
}

/**
 * What tidying does to one paint document: `undefined` leaves it, `null`
 * deletes it, a patch sets or clears its `gone` time. A named document
 * loses its `gone` mark; an unnamed one is marked gone now (again, when
 * the mark is not a time or lies in the future) and deleted once marked
 * longer than {@link STRAY_PAINT_TTL_MS}.
 */
export function strayPaintUpkeep(paint: DocumentValue, named: boolean, now: number): { gone: number | null } | null | undefined {
  const { gone } = paint;
  if (named) return gone === undefined ? undefined : { gone: null };
  if (typeof gone !== 'number' || gone > now + STRAY_PAINT_TTL_MS) return { gone: now };
  return now - gone > STRAY_PAINT_TTL_MS ? null : undefined;
}

/** Each paint document tidying changes (path → patch, or `null` to delete) and whether any stray remains. */
export function strayPaintChanges(documents: DocumentMap, now: number): { changes: Map<string, { gone: number | null } | null>; strays: boolean } {
  const named = namedPaintPaths(documents);
  const changes = new Map<string, { gone: number | null } | null>();
  let strays = false;
  for (const [path, paint] of documents) {
    if (!path.startsWith(PAINT_PREFIX)) continue;
    const isNamed = named.has(path);
    if (!isNamed) strays = true;
    const change = strayPaintUpkeep(paint, isNamed, now);
    if (change !== undefined) changes.set(path, change);
  }
  return { changes, strays };
}

/** A copy can arrive before its paint records. Look up possible owners once per read. */
export function sharedPaintReader(documents: DocumentMap, perItem: number, maxBytes: number) {
  let available = maxBytes;
  const owners = new Map<ElementId, Map<string, DocumentValue>>();
  let indexed = false;
  const index = () => {
    const records: Record<string, DocumentValue> = {};
    for (const [path, record] of documents) {
      if (!path.startsWith(PAINT_PREFIX)) continue;
      records[path] = record;
      const place = paintPlaceOfPath(path);
      if (!place) continue;
      const parts = owners.get(place.id) ?? new Map<string, DocumentValue>();
      parts.set(place.key, record);
      owners.set(place.id, parts);
    }
    available -= escapedJsonByteLength(records);
    indexed = true;
  };
  return (item: DocumentValue, own: readonly DocumentValue[]): DocumentValue[] => {
    if (own.length || item.type !== 'image' || item.brushed !== undefined || !Array.isArray(item.edits)) return [];
    const keys = namedPaintKeys(item);
    if (!keys.length) return [];
    if (!indexed) index();
    if (available <= 0) return [];
    const found = new Set<string>();
    let listed: DocumentMap | undefined;
    let complete: DocumentMap | undefined;
    for (const [id, parts] of owners) {
      const have = keys.filter(key => parts.has(key));
      if (!have.length) continue;
      for (const key of have) found.add(key);
      if (!complete && have.length === keys.length) complete = parts;
      if (!listed) {
        const named = new Set(namedPaintKeys(documents.get(ELEMENTS_PREFIX + id)));
        if (keys.every(key => named.has(key))) listed = parts;
      }
      if (listed && found.size === keys.length) break;
    }
    const source = listed ?? complete;
    if (!source || found.size !== keys.length) return [];
    const loan = keys.flatMap((key): DocumentValue[] => {
      const record = source.get(key);
      return record ? [record] : [];
    });
    const cost = escapedJsonByteLength({ loan });
    if (cost > perItem || cost > available) return [];
    available -= cost;
    return loan;
  };
}

/** Bookkeeping of an open board, separate from its serializable element data. */
export interface PaintReferences {
  known: Map<ElementId, string[]>;
  borrowed: Map<ElementId, { keys: string[]; displayed: DocumentValue }>;
  firstSave: boolean;
}

export function paintForDisplay(documents: DocumentMap, refs: PaintReferences, maxRecord: number, maxTotal: number) {
  const read = sharedPaintReader(documents, maxRecord, maxTotal);
  return (id: ElementId, item: DocumentValue): DocumentValue => {
    if (!typeHasPaint(item.type)) return item;
    const keys = elementPaintKeys(id, item, documents, refs.known.get(id));
    const held = keys.flatMap((key): DocumentValue[] => {
      const part = documents.get(paintPath(id, key));
      return part ? [part] : [];
    });
    const shared = read(item, held);
    if (!shared.length) return mergePaints(item, held);
    const displayed = mergePaints(item, shared);
    refs.borrowed.set(id, { keys: namedPaintKeys(item), displayed });
    return displayed;
  };
}

const splitCache = new WeakMap<DocumentValue, {
  source: DocumentValue | undefined;
  order: string;
  records: DocumentMap;
  result: SplitPaint;
}>();

/** An edit can arrive before the first scheduled save of a shared layer. */
export function paintForSave(
  id: ElementId, body: DocumentValue, documents: DocumentMap | undefined, refs?: PaintReferences, newKey?: () => string,
): SplitPaint {
  const source = documents?.get(ELEMENTS_PREFIX + id);
  const copied = refs?.borrowed.get(id);
  if (copied && refs?.firstSave) {
    const fields = [...PAINT_ENTRY_FIELDS, ...PAINT_WHOLE_FIELDS];
    if (fields.every(name => canonicalValuesEqual(copied.displayed[name], body[name]))) {
      const element = { ...body, paint: source?.paint };
      for (const field of fields) Reflect.deleteProperty(element, field);
      return { element, paints: new Map() };
    }
  }
  const keys = documents && source ? elementPaintKeys(id, source, documents, refs?.known.get(id)).filter(key => !copied?.keys.includes(key)) : [];
  const records = new Map<string, DocumentValue>();
  for (const key of keys) {
    const value = documents?.get(paintPath(id, key));
    if (value) records.set(key, value);
  }
  const order = keys.join(',');
  const cached = splitCache.get(body);
  if (!newKey && cached && cached.source === source && cached.order === order && cached.records.size === records.size &&
      [...records].every(([key, value]) => cached.records.get(key) === value)) return cached.result;
  const result = splitPaint(body, keys, source, records, newKey);
  if (!newKey) splitCache.set(body, { source, order, records, result });
  return result;
}

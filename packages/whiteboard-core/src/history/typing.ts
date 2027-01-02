import { ridesHost, type HostRider } from '../attachments.ts';
import { canonicalValuesEqual } from '../json.ts';
import { tryNormalizeElement } from '../normalize.ts';
import type { BoardElement, StickerOn } from '../schema.ts';
import { autoSizedShape } from './gesture.ts';

const WRITING = new Set(['text', 'words', 'author', 'label', 'html', 'pasted']);
const FORMATTING = ['size', 'textAlign', 'locked', 'turn'];
const BOX = ['x', 'y', 'w', 'h'];

type Fields = Readonly<Record<string, unknown>>;

function copyFields(original: Fields, incoming: Fields, keys: Iterable<string>): Record<string, unknown> {
  const result = { ...original };
  for (const key of keys) {
    if (Object.hasOwn(incoming, key)) result[key] = incoming[key];
    else delete result[key];
  }
  return result;
}

/**
 * A remote move shifts the anchors of the typing session. A manual resize
 * replaces the whole frame. Automatic text fitting belongs to the edit.
 */
export function followTextFrame(old: BoardElement, live: BoardElement) {
  if (old === live || old.id !== live.id || live.type === 'table') return undefined;
  const previous: Fields = { ...old };
  const current: Fields = { ...live };
  const changed = new Set([...Object.keys(previous), ...Object.keys(current)]);
  for (const key of changed) {
    if (WRITING.has(key) || canonicalValuesEqual(previous[key], current[key])) changed.delete(key);
  }
  if (old.type === 'shape' && live.type === 'shape' && autoSizedShape(old, live)) {
    changed.delete('w');
    changed.delete('h');
    const dx = live.x + live.w / 2 - (old.x + old.w / 2);
    const dy = live.y + live.h / 2 - (old.y + old.h / 2);
    if (Math.hypot(dx, dy) < 0.5) {
      changed.delete('x');
      changed.delete('y');
    }
  }
  if (changed.size === 0) return undefined;
  const resized = changed.has('w') || changed.has('h');
  const moved = changed.has('x') || changed.has('y');
  if (resized) {
    for (const key of BOX) changed.add(key);
  } else {
    changed.delete('x');
    changed.delete('y');
  }
  const translate = (fields: Fields): Fields => {
    if (!moved || resized || !('x' in old) || !('x' in live)) return fields;
    const point = { ...fields };
    if (typeof fields.x === 'number') point.x = fields.x + (live.x - old.x);
    if (typeof fields.y === 'number') point.y = fields.y + (live.y - old.y);
    return point;
  };
  const attached = (item: HostRider): HostRider => {
    if (!item.on || item.on[0] !== old.id || !moved || resized || !('x' in old) || !('x' in live)) return item;
    const dx = live.x - old.x;
    const dy = live.y - old.y;
    const [host, x, y, left, top] = item.on;
    const on: StickerOn = item.on.length === 7
      ? [host, x + dx, y + dy, left + dx, top + dy, item.on[5], item.on[6]]
      : [host, x + dx, y + dy, left + dx, top + dy];
    return { ...item, x: item.x + dx, y: item.y + dy, on };
  };
  return {
    attached,
    anchor(fields: Fields): Fields {
      const applicable = [...changed].filter(key => Object.hasOwn(fields, key));
      return translate(copyFields(fields, current, applicable));
    },
    element(item: BoardElement): BoardElement {
      if (item.id !== live.id) return ridesHost(item) ? attached(item) : item;
      const local: Fields = { ...item };
      if (old.type !== live.type) {
        const custom = FORMATTING.filter(key => !canonicalValuesEqual(local[key], previous[key]));
        return tryNormalizeElement(copyFields(current, local, [...WRITING, ...custom])) ?? item;
      }
      const keys = item.type === live.type ? changed : FORMATTING.filter(key => changed.has(key));
      return tryNormalizeElement(translate(copyFields(local, current, keys))) ?? item;
    },
  };
}

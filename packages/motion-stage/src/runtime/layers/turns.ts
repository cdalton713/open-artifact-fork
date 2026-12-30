import { srect, type StageRect } from '../kit/geometry.ts';
import type { Item, Layer, Vary } from './item.ts';
import { isPen, isWords, kidsOf, laidOn, ownText } from './parts.ts';

export const SIMILAR_LINES = 4;
export function peersInLine(el: Element, classes: readonly string[]): Element[] {
  return el.parentElement
    ? kidsOf(el.parentElement).filter((other) => other.tagName === el.tagName && classes.every((name) => other.classList.contains(name)))
    : [];
}

export function sharedNames(el: Element, names: string[]): string[] {
  const common = names.filter((name) => el.classList.contains(name) && peersInLine(el, [name]).length > 1);
  return common.length ? common : names;
}

function meets(a: StageRect, b: StageRect): boolean {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return x < Math.min(a.x + a.w, b.x + b.w) && y < Math.min(a.y + a.h, b.y + b.h);
}

/** Lines can share a row if no two are prominent at once, and all occupy the same area. */
export function takeTurns(frames: readonly StageRect[][]): boolean {
  let first: StageRect | undefined;
  for (const boxes of frames) {
    if (boxes.length > 1) return false;
    const candidate = boxes[0];
    if (!candidate) continue;
    first ??= candidate;
    if (!meets(first, candidate)) return false;
  }
  return first !== undefined;
}

export function lineFamily(lines: readonly Element[], smallEdge: number): boolean {
  if (lines.length < SIMILAR_LINES || !lines.every(isWords)) return false;
  if (lines.some((line) => laidOn(line, 'each'))) return true;
  const type = lines.map((line) => {
    const { fontSize, fontFamily, fontWeight, color } = getComputedStyle(line);
    return [fontSize, fontFamily, fontWeight, color].join();
  });
  return parseFloat(type[0] ?? '') <= 0.07 * smallEdge && type.every((key) => key === type[0]);
}

export function visibleLines(lines: readonly Element[], stage: HTMLElement) {
  if (!lines.length) return [];
  const bounds = srect(stage);
  return lines.flatMap((el) => {
    const css = getComputedStyle(el);
    const opacity = parseFloat(css.opacity);
    if (css.display === 'none' || css.visibility === 'hidden' || !opacity) return [];
    const rect = srect(el);
    if (!meets(bounds, rect)) return [];
    if (!ownText(el) && !Array.from(el.children).some((child) => !isPen(child) && parseFloat(getComputedStyle(child).opacity) >= 0.02)) return [];
    return [{ el, css, opacity, rect }];
  });
}

/** Coalesce only after sampling the whole stretch. Keep the first row's identity when another line comes on. */
export function groupLines(rows: Layer[], items: Iterable<Item>, n: number, smallEdge: number, describe: (item: Item, parts: Item[]) => Layer): Layer[] {
  const grouped = new Set<Item>();
  const byNode = new Map<Element, Item>();
  for (const item of items) if (item.words && !item.art && !item.twin) byNode.set(item.el, item);
  return rows.flatMap((row) => {
    const { it } = row;
    if (grouped.has(it)) return [];
    if (!byNode.has(it.el)) return [row];
    const cls = sharedNames(it.el, it.always ?? []);
    const family = peersInLine(it.el, cls);
    if (!lineFamily(family, smallEdge)) return [row];
    const members = family.flatMap((el) => {
      const candidate = byNode.get(el);
      return candidate && candidate.up === it.up ? [candidate] : [];
    });
    const active = members.filter((item) => item.shown);
    if (active.length < 2) return [row];
    const frames = Array.from({ length: n }, (_, i) =>
      active.flatMap((item) => (item.op[i] ?? 0) > 0.5 && item.box[i] ? [item.box[i]] : []));
    if (!takeTurns(frames)) return [row];
    const varied = (Object.keys(it.vary) as Array<keyof Vary>).filter((key) => members.some((member) => member.vary[key] === true));
    for (const member of members) {
      member.always = cls;
      for (const key of varied) if (key !== 'tags') member.vary[key] = true;
      grouped.add(member);
    }
    const joint = describe(it, active);
    const last = joint.spans.at(-1);
    if (last && joint.spans[0]) joint.spans = [[joint.spans[0][0], last[1]]];
    return [{ ...joint, turns: members, name: row.name, texts: row.texts, coded: row.coded, kind: row.kind, keep: active.some((member) => member.laid) }];
  });
}

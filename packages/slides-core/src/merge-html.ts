/**
 * Three-way merge for a slide's HTML. Match elements within their parent,
 * independently merge start tags, content and child order, and splice the
 * original bytes back together. Ambiguous edits are left for the person
 * editing the slide to resolve.
 */
import { attributeValue, buildStartTag, escapeAttribute, escapeText, parseHtml, VOID_ELEMENTS, type HtmlElement, type HtmlNode } from '@openartifactsai/dc/html';
import { parseDeclarationBlock } from './css/sheet.ts';
import { mintedId } from './ids.ts';
import { isFlatSlideHtml } from './source.ts';
import { VIDEO_PROVIDERS } from './video.ts';

const disagreement = Symbol('conflicting edits');
function reject(): never { throw disagreement; }

function choose<T>(base: T, mine: T, other: T): T {
  if (mine === other || mine === base) return other;
  if (other === base) return mine;
  return reject();
}

/** One contiguous replacement per side. Adjacent insertions at a common
 * boundary are ambiguous, including two additions to the same empty run. */
function words(base: string, mine: string, other: string): string {
  if (base === mine || base === other || mine === other) return choose(base, mine, other);
  const chars = Array.from(base);
  function range(text: string) {
    const edit = Array.from(text);
    let a = 0, n = 0;
    const length = Math.min(chars.length, edit.length);
    while (a < length && chars[a] === edit[a]) a++;
    while (n + a < length && chars[chars.length - 1 - n] === edit[edit.length - 1 - n]) n++;
    return { start: a, end: chars.length - n, insert: edit.slice(a, edit.length - n).join('') };
  }
  let left = range(mine), right = range(other);
  if (left.start > right.start) [left, right] = [right, left];
  if (left.end >= right.start) reject();
  return chars.slice(0, left.start).join('') + left.insert + chars.slice(left.end, right.start).join('') + right.insert + chars.slice(right.end).join('');
}

function properties(text: string) {
  if (text.includes('/*')) reject();
  const out = new Map<string, string>();
  for (const { name, value, important } of parseDeclarationBlock(text)) {
    if (out.has(name)) reject();
    out.set(name, value + (important ? ' !important' : ''));
  }
  return out;
}

function styles(base: string, mine: string, other: string): string {
  const [old, local, remote] = [properties(base), properties(mine), properties(other)] as const;
  const result: string[] = [];
  const keys = new Set([...remote.keys(), ...local.keys(), ...old.keys()]);
  const localOnly: string[] = [], remoteOnly: string[] = [];
  for (const key of keys) {
    const initial = old.get(key);
    const a = local.get(key), b = remote.get(key);
    const value = choose(initial, a, b);
    if (value !== undefined) result.push(`${key}: ${value}`);
    if (a !== b) (a === initial ? remoteOnly : localOnly).push(key);
  }
  // Order-dependent shorthands may reset a more specific property.
  for (const a of localOnly) for (const b of remoteOnly) {
    if (a.startsWith(b + '-') || b.startsWith(a + '-') || a === 'all' || b === 'all') reject();
  }
  return result.join('; ');
}

function attrs(element: HtmlElement): Map<string, string | null> {
  const entries = new Map(element.attrs.map(attr => [attr.name, attr.value]));
  if (entries.size !== element.attrs.length) reject();
  return entries;
}

function opening(base: Part, mine: Part, other: Part): string {
  const [b, m, t] = [base.element!, mine.element!, other.element!] as const;
  const open = (value: Part) => value.source.slice(value.node.start, value.element!.openEnd);
  const before = open(base), ours = open(mine), theirs = open(other);
  if (before === ours || before === theirs || ours === theirs) return choose(before, ours, theirs);
  if (t.selfClosing !== m.selfClosing || b.selfClosing !== t.selfClosing) reject();
  const initial = attrs(b), local = attrs(m), remote = attrs(t);
  const merged = [];
  for (const name of new Set([...remote.keys(), ...local.keys(), ...initial.keys()])) {
    const a = local.get(name), c = remote.get(name), original = initial.get(name);
    const value = name === 'style' && a && c && a !== c && a !== original && c !== original
      ? styles(original ?? '', a, c)
      : choose(original, a, c);
    if (value !== undefined) merged.push({ name, value, start: -1, end: -1 });
  }
  return buildStartTag({ ...t, attrs: merged });
}

interface Part {
  source: string;
  node: HtmlNode;
  element?: HtmlElement;
  raw: string;
  space: string;
  kind: string;
  id?: string;
}

function children(source: string, nodes: HtmlNode[]) {
  const parts: Part[] = [];
  let space = '';
  for (const node of nodes) {
    const raw = source.slice(node.start, node.end);
    if (node.type === 'text' && !raw.trim()) { space += raw; continue; }
    const element = node.type === 'element' ? node : undefined;
    parts.push({ source, node, element, raw, space, kind: element?.tag ?? '#' + node.type, id: element && attributeValue(element, 'id') });
    space = '';
  }
  return { parts, space };
}

function groups(parts: Part[], key: (part: Part) => string | undefined, taken: ReadonlySet<number>): Map<string, number[]> {
  const result = new Map<string, number[]>();
  parts.forEach((part, index) => {
    if (taken.has(index)) return;
    const name = key(part);
    if (name === undefined) return;
    const indexes = result.get(name) ?? [];
    indexes.push(index);
    result.set(name, indexes);
  });
  return result;
}

/** Give each side the base sibling numbers. An unmatched child is an
 * addition. Repeated, unlabelled siblings need equal counts or other anchors. */
function match(base: Part[], side: Part[]): Map<number, number> {
  const used = new Set<number>(), assigned = new Set<number>();
  const found = new Map<number, number>();
  for (const key of [byId, byContent, byClass, byKind]) {
    const before = groups(base, key, used), after = groups(side, key, assigned);
    for (const [name, indexes] of before) {
      const candidates = after.get(name);
      if (!candidates) continue;
      if (indexes.length !== candidates.length) {
        if (key === byKind) reject();
        continue;
      }
      if (key !== byKind && indexes.length > 1) continue;
      indexes.forEach((n, i) => {
        const j = candidates[i]!;
        const a = base[n]!, b = side[j]!;
        if (a.kind !== b.kind || (a.id && b.id && a.id !== b.id)) return;
        used.add(n);
        assigned.add(j);
        found.set(j, n);
      });
    }
  }
  return found;
}

const byId = (part: Part) => part.id;
const byContent = (part: Part) => part.raw;
const byClass = (part: Part) => {
  const name = part.element && attributeValue(part.element, 'class');
  return name ? part.kind + '/' + name : undefined;
};
const byKind = (part: Part) => part.kind;

function additions(list: Part[], mapping: Map<number, number>, retained: Set<number>) {
  const slots = new Map<number, Part[]>();
  const order: number[] = [];
  let next = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    const n = mapping.get(i);
    if (n !== undefined) {
      if (retained.has(n)) { order.push(n); next = n; }
      continue;
    }
    const slot = slots.get(next) ?? [];
    slot.push(list[i]!);
    slots.set(next, slot);
  }
  for (const slot of slots.values()) slot.reverse();
  return { slots, order: order.reverse().join(',') };
}

/** Which picture or video an `<img>` shows, and the part of it that is cut out. */
const PICTURE = ['src', 'data-crop', 'data-video', 'data-video-still', 'data-video-at', ...VIDEO_PROVIDERS.map((provider) => `data-video-${provider}`)];

/** A crop is measured on one picture in one fit: two sides that each changed a part of that would make a cut nobody saw. */
function keepCrop(base: Part, mine: Part, other: Part): void {
  const written = (part: Part, name: string) => attributeValue(part.element!, name) ?? '';
  const cropped = [base, mine, other].some((part) => written(part, 'data-crop'));
  const shown = (part: Part) => [
    ...PICTURE.map((name) => written(part, name)),
    ...(cropped ? parseDeclarationBlock(written(part, 'style')) : []).flatMap(({ name, value }) => (name.startsWith('object-') ? `${name}:${value}` : [])).sort(),
  ].join('\n');
  choose(shown(base), shown(mine), shown(other));
}

/** `data-lines` and `data-space` count lines, so they only fit the text of the side that wrote them. */
function keepLines(base: Part, mine: Part, other: Part): void {
  const counted = (part: Part) => [attributeValue(part.element!, 'data-lines') ?? '', attributeValue(part.element!, 'data-space') ?? ''].join('\n');
  const breaks = (part: Part) => part.raw.match(/<(?:br|li|p|h\d)\b/gi)?.length ?? 0;
  const [before, ours, theirs] = [counted(base), counted(mine), counted(other)];
  if (ours === theirs) return;
  if ((ours !== before && breaks(other) !== breaks(base)) || (theirs !== before && breaks(mine) !== breaks(base))) reject();
}

/** Notes are one person's words: two versions of them are never joined into a third. */
function keepNotes(base: Part, mine: Part, other: Part): void {
  const said = ({ source, element }: Part) => source.slice(element!.openEnd, element!.closeStart).trim();
  choose(said(base), said(mine), said(other));
}

function combine(base: Part, mine: Part, other: Part, depth: number): string {
  if (depth > 128) reject();
  if (base.raw === mine.raw || base.raw === other.raw || mine.raw === other.raw) return choose(base.raw, mine.raw, other.raw);
  if (base.node.type === 'text' && mine.node.type === 'text' && other.node.type === 'text') {
    return escapeText(words(base.node.value, mine.node.value, other.node.value));
  }
  if (!base.element || !mine.element || !other.element || base.kind !== mine.kind || base.kind !== other.kind) reject();
  if (base.kind === 'img') keepCrop(base, mine, other);
  if (base.kind === 'aside') keepNotes(base, mine, other);
  keepLines(base, mine, other);
  const start = opening(base, mine, other);
  if (VOID_ELEMENTS.has(base.kind) || other.element.selfClosing) return start;
  if (base.kind === 'svg' || base.kind === 'style' || base.kind === 'script') reject();
  const content = (p: Part) => {
    if (p.element!.closeStart < 0) reject();
    return children(p.source, p.element!.children);
  };
  const original = content(base), ours = content(mine), theirs = content(other);
  const old = original.parts, local = ours.parts, remote = theirs.parts;
  const m = match(old, local), t = match(old, remote);
  const invert = (pairs: Map<number, number>, side: Part[]) => new Map([...pairs].map(([j, i]) => [i, side[j]!]));
  const left = invert(m, local), right = invert(t, remote);
  const kept = new Set<number>();
  old.forEach((part, index) => {
    const a = left.get(index), b = right.get(index);
    if (a && b) kept.add(index);
    else if ((a && a.raw !== part.raw) || (b && b.raw !== part.raw)) reject();
  });
  const a = additions(local, m, kept), b = additions(remote, t, kept);
  const sequence = choose([...kept].join(','), a.order, b.order);
  // The table editor can pretty-print an unchanged row. Keep the indentation of the file on disk.
  const spacing = /^(table|thead|tbody|tfoot|tr|colgroup)$/.test(base.kind)
    ? (_: string, _mine: string, remote: string) => remote
    : choose<string>;
  const out = [start];
  for (const n of [...(sequence ? sequence.split(',').map(Number) : []), -1]) {
    const here = a.slots.get(n) ?? [], there = b.slots.get(n) ?? [];
    const duplicates = new Map<string, number>();
    for (const part of there) duplicates.set(part.raw, (duplicates.get(part.raw) ?? 0) + 1);
    const extra = here.filter(part => {
      const count = duplicates.get(part.raw) ?? 0;
      if (count === 0) return true;
      duplicates.set(part.raw, count - 1);
      return false;
    });
    if (there.length && extra.length) {
      if (base.kind !== 'section' && base.kind !== 'div') reject();
      const inserts = [...there, ...extra];
      if (inserts.some(p => !p.element) || inserts.filter(p => p.kind === 'aside').length > 1) reject();
    }
    for (const part of [...there, ...extra]) out.push(part.space, part.raw);
    if (n === -1) break;
    const child = old[n]!, l = left.get(n)!, r = right.get(n)!;
    out.push(spacing(child.space, l.space, r.space), combine(child, l, r, depth + 1));
  }
  out.push(spacing(original.space, ours.space, theirs.space), other.source.slice(other.element.closeStart, other.element.end));
  return out.join('');
}

function section(html: string): Part {
  const parsed = children(html, parseHtml(html));
  const roots = parsed.parts.filter(part => part.node.type !== 'comment');
  const root = roots[0];
  if (roots.length !== 1 || root?.kind !== 'section' || !root.element) reject();
  return root;
}

function ids(root: Part): Map<string, HtmlElement> {
  const byName = new Map<string, HtmlElement>();
  const stack = [root.element!];
  while (stack.length) {
    const item = stack.pop()!;
    const id = attributeValue(item, 'id');
    if (id) {
      if (byName.has(id)) reject();
      byName.set(id, item);
    }
    if (item.tag !== 'svg') for (const child of item.children) if (child.type === 'element') stack.push(child);
  }
  return byName;
}

/** Two insertions can independently receive the same generated element id.
 * Rename the local insertion and its endpoints together before matching. */
function separateIds(base: Part, mine: Part, other: Part): Part {
  const previous = ids(base), occupied = ids(other), added = ids(mine);
  const renamed = new Map<string, string>();
  // Both editors may also have assigned the same id to a previously anonymous child.
  function existing(side: Part) {
    const old = children(base.source, base.element!.children).parts;
    const list = children(side.source, side.element!.children).parts;
    return new Map([...match(old, list)].map(([index, n]) => [list[index]!.id, n]));
  }
  let m: ReturnType<typeof existing> | undefined;
  let t: ReturnType<typeof existing> | undefined;
  let next = 0;
  for (const [id, element] of added) {
    const remote = occupied.get(id);
    if (previous.has(id) || !remote || mine.source.slice(element.start, element.end) === other.source.slice(remote.start, remote.end)) continue;
    const n = /^e(\d+)-/.exec(id)?.[1];
    if (!mine.id || !n || id !== mintedId(mine.id, Number(n))) continue;
    m ??= existing(mine);
    t ??= existing(other);
    if (m.has(id) && m.get(id) === t.get(id)) continue;
    let name: string;
    do { name = mintedId(mine.id, ++next); } while (previous.has(name) || added.has(name) || occupied.has(name));
    renamed.set(id, name);
  }
  if (!renamed.size) return mine;
  const patches: { start: number; end: number; value: string }[] = [];
  const visit = [mine.element!];
  while (visit.length) {
    const item = visit.pop()!;
    for (const attr of item.attrs) {
      if (!attr.value || !['id', 'from', 'to'].includes(attr.name)) continue;
      const id = attr.value.split(/\s+/)[0]!;
      const name = renamed.get(id);
      if (name) patches.push({ start: attr.start, end: attr.end, value: `${attr.name}="${name}${escapeAttribute(attr.value.slice(id.length))}"` });
    }
    if (item.tag !== 'svg') for (const node of item.children) if (node.type === 'element') visit.push(node);
  }
  let source = mine.source;
  for (const p of patches.sort((a, b) => b.start - a.start)) source = source.slice(0, p.start) + p.value + source.slice(p.end);
  return section(source);
}

/** Elements by id, or by their turn among those without one. */
function named(root: Part, tag: string): Map<string, HtmlElement> {
  const found = new Map<string, HtmlElement>();
  let unnamed = 0;
  const visit = (item: HtmlElement): void => {
    if (item.tag === tag) found.set(attributeValue(item, 'id') ?? `#${unnamed++}`, item);
    if (item.tag === 'svg' || item.tag === 'x-embed') return;
    for (const child of item.children) if (child.type === 'element') visit(child);
  };
  visit(root.element!);
  return found;
}

/** What a connector joins is one choice: two sides that each tied another end would make a line nobody drew. */
function keepTies(base: Part, mine: Part, other: Part): void {
  const ties = (line: HtmlElement | undefined) => line && [attributeValue(line, 'from') ?? '', attributeValue(line, 'to') ?? ''].join('\n');
  const [local, remote] = [named(mine, 'x-connector'), named(other, 'x-connector')] as const;
  for (const [key, line] of named(base, 'x-connector')) {
    const [a, b] = [ties(local.get(key)), ties(remote.get(key))];
    if (a !== undefined && b !== undefined) choose(ties(line), a, b);
  }
}

/** Unties connector ends from elements the merge left out: each side was right about its own slide. */
function untieMissing(merged: string, sources: readonly Part[]): string {
  const root = section(merged);
  const present = ids(root);
  const cuts: { start: number; end: number }[] = [];
  for (const line of named(root, 'x-connector').values()) {
    for (const attr of line.attrs) {
      if (attr.name !== 'from' && attr.name !== 'to') continue;
      const id = attr.value?.trim().split(/\s+/)[0];
      if (id && !present.has(id) && sources.some((source) => ids(source).has(id))) cuts.push(attr);
    }
  }
  return cuts.sort((a, b) => b.start - a.start).reduce((text, cut) => text.slice(0, cut.start).trimEnd() + text.slice(cut.end), merged);
}

/** Merges three versions of some text line by line; null when they disagree. */
export type LineMerge = (base: string, mine: string, other: string) => string | null;

/** Both sides changed a drawing: gives each the drawing merged by line, so that the rest can be merged by element. */
function shareDrawings(base: Part, mine: Part, other: Part, lines: LineMerge): [Part, Part] | null {
  const [local, remote] = [named(mine, 'svg'), named(other, 'svg')] as const;
  const raw = (part: Part, item: HtmlElement) => part.source.slice(item.start, item.end);
  const patches: { mine: HtmlElement; other: HtmlElement; text: string }[] = [];
  for (const [key, drawing] of named(base, 'svg')) {
    const a = local.get(key), b = remote.get(key);
    if (!a || !b) continue;
    const [before, ours, theirs] = [raw(base, drawing), raw(mine, a), raw(other, b)] as const;
    if (before === ours || before === theirs || ours === theirs) continue;
    const text = lines(before, ours, theirs);
    if (text === null || !wellFormed(text)) return null;
    patches.push({ mine: a, other: b, text });
  }
  if (!patches.length) return null;
  const patched = (part: Part, side: 'mine' | 'other') => section(
    [...patches].sort((a, b) => b[side].start - a[side].start)
      .reduce((text, patch) => text.slice(0, patch[side].start) + patch.text + text.slice(patch[side].end), part.source),
  );
  return [patched(mine, 'mine'), patched(other, 'other')];
}

/** One drawing whose tags all close and name no attribute twice. */
function wellFormed(markup: string): boolean {
  const nodes = parseHtml(markup);
  const closed = (item: HtmlElement): boolean =>
    (item.selfClosing || item.closeStart >= 0) && new Set(item.attrs.map((attr) => attr.name)).size === item.attrs.length
    && item.children.every((child) => child.type !== 'element' || closed(child));
  return nodes.length === 1 && nodes[0]!.type === 'element' && nodes[0].tag === 'svg' && closed(nodes[0]);
}

function mergeElements(base: Part, mine: Part, other: Part): string {
  const local = separateIds(base, mine, other);
  const before = (part: Part) => part.source.slice(0, part.node.start);
  const after = (part: Part) => part.source.slice(part.node.end);
  keepTies(base, local, other);
  const result = choose(before(base), before(local), before(other)) + combine(base, local, other, 0)
    + choose(after(base), after(local), after(other));
  ids(section(result));
  return untieMissing(result, [base, local, other]);
}

/** The result of `merge`, or null when its sides disagree. */
function agreed<T>(merge: () => T): T | null {
  try {
    return merge();
  } catch (error) {
    if (error === disagreement || error instanceof RangeError) return null;
    throw error;
  }
}

/**
 * Null means the result would be ambiguous. No files are changed. Drawings both sides changed are merged with `lines`
 * when it is given.
 */
export function mergeSlideFiles(base: string, mine: string, other: string, lines?: LineMerge): string | null {
  if (base === mine || base === other || mine === other) return choose(base, mine, other);
  if (isFlatSlideHtml(mine) !== isFlatSlideHtml(other)) return null;
  return agreed(() => {
    const [original, local, remote] = [section(base), section(mine), section(other)];
    const shared = lines && shareDrawings(original, local, remote, lines);
    return shared ? mergeElements(original, ...shared) : mergeElements(original, local, remote);
  });
}

/** Markup inside a line of text; any other element holds text of its own. */
const IN_LINE = new Set('a abbr b br cite code del em i ins kbd mark q s small span strong sub sup time u'.split(' '));
/** Elements that stay in one piece, and those of them that can also be taken row by row. */
const WHOLE = new Set(['table', 'ul', 'ol', 'svg', 'x-chart', 'x-embed']);
const ROWS = new Set(['table', 'ul', 'ol']);
const CELLS = new Set(['td', 'th', 'li', 'caption']);

interface Piece {
  start: number;
  end: number;
  text: string;
}

/** A slide cut into the elements its text stands in, its notes (`text` empty when it has none), and what is around them. */
interface Pieces {
  text: Piece[];
  notes: Piece;
  frame: string;
}

function pieces(html: string, cells: boolean): Pieces {
  const slide = section(html).element!;
  if (slide.closeStart < 0) reject();
  const last = slide.children.findLast((node) => html.slice(node.start, node.end).trim());
  const aside = last?.type === 'element' && last.tag === 'aside' ? last : undefined;
  const at = html.slice(0, aside?.start ?? slide.closeStart).trimEnd().length;
  const notes = { start: at, end: aside?.end ?? at, text: html.slice(at, aside?.end ?? at) };
  const text: Piece[] = [];
  let frame = '', from = 0;
  const visit = (item: HtmlElement): void => {
    if (item === aside) return;
    const inside = item.children.filter((node) => node.type === 'element' && !IN_LINE.has(node.tag));
    const entire = CELLS.has(item.tag) || (WHOLE.has(item.tag) && !(cells && ROWS.has(item.tag)));
    if (inside.length && !entire) {
      for (const node of item.children) if (node.type === 'element') visit(node);
      return;
    }
    if (IN_LINE.has(item.tag)) return;
    text.push({ start: item.start, end: item.end, text: html.slice(item.start, item.end) });
    frame += html.slice(from, item.openEnd) + '\0';
    from = item.closeStart < 0 ? item.end : item.closeStart;
  };
  for (const node of slide.children) if (node.type === 'element') visit(node);
  return { text, notes, frame: frame + html.slice(from, notes.start) + html.slice(notes.end) };
}

/** The `<aside>`s a slide has before its notes. */
function earlierAsides(html: string, notes: Piece): string[] {
  const slide = section(put(html, [{ at: notes, text: '' }])).element!;
  return slide.children.flatMap((node) => (node.type === 'element' && node.tag === 'aside' ? html.slice(node.start, node.end) : []));
}

/** Scripts written without spaces: pairs of Han characters, or runs of four of the others, count as words. */
const UNSPACED = new RegExp(['Han', 'Hiragana', 'Katakana', 'Khmer', 'Lao', 'Myanmar', 'Thai'].map((script) => `\\p{Script=${script}}`).join('|'), 'u');
const HAN_PAIR = /^\p{Script=Han}{2}$/u;
/** Between words: anything but letters, their accents and digits. */
const GAP = /[^\p{L}\p{M}\p{N}]+/u;

/** Where a link leads is said by its markup alone, so it counts as words. */
const ADDRESS = /<a\b[^>]*?\shref=["']([^"'<>]*)[^>]*>/gi;

function vocabulary(markup: string): Set<string> {
  const known = new Set<string>();
  for (const word of markup.replace(ADDRESS, ' $1 ').replace(/<[^>]*>|&#?\w+;/g, ' ').toLowerCase().split(GAP)) {
    if (!word) continue;
    known.add(word);
    if (!UNSPACED.test(word)) continue;
    const signs = Array.from(word);
    signs.forEach((_, i) => {
      const pair = signs.slice(i, i + 2).join('');
      if (HAN_PAIR.test(pair)) known.add(pair);
      else if (i + 4 <= signs.length) known.add(signs.slice(i, i + 4).join(''));
    });
  }
  return known;
}

/** Whether a word that left `from` turned up in `to`, which did not have it. */
function moved(from: { was: Set<string>; now: Set<string> }, to: { was: Set<string>; now: Set<string> }): boolean {
  return [...from.was].some((word) => !from.now.has(word) && to.now.has(word) && !to.was.has(word));
}

function put(html: string, changes: readonly { at: Piece; text: string }[]): string {
  return [...changes].sort((a, b) => b.at.start - a.at.start)
    .reduce((out, { at, text }) => out.slice(0, at.start) + text + out.slice(at.end), html);
}

/**
 * For two versions {@link mergeSlideFiles} cannot join. In the one element this page changed the text of, and in the
 * notes, this page's words stand and the other side's are given up; everything else the other side wrote is kept. Null
 * when they disagree about more than words, or when the other side carried words from one element to another: they
 * would be lost, or said twice.
 */
export function mergeSlideWords(base: string, mine: string, other: string, lines?: LineMerge): string | null {
  if (isFlatSlideHtml(mine) !== isFlatSlideHtml(other)) return null;
  const merge = (theirs: string) => mergeSlideFiles(base, mine, theirs, lines);
  return agreed(() => {
    const [before, local, remote] = [pieces(base, false), pieces(mine, false), pieces(other, false)];
    let theirs = other;
    if (before.notes.text !== remote.notes.text && merge(put(base, [{ at: before.notes, text: remote.notes.text }])) === null) {
      const slide = { was: vocabulary(put(base, [{ at: before.notes, text: '' }])), now: vocabulary(put(other, [{ at: remote.notes, text: '' }])) };
      if (moved(slide, { was: vocabulary(local.notes.text), now: vocabulary(remote.notes.text) })) reject();
      const known = earlierAsides(base, before.notes);
      if (earlierAsides(other, remote.notes).some((aside) => !known.includes(aside))) reject();
      theirs = put(other, [{ at: remote.notes, text: before.notes.text }]);
      const rest = merge(theirs);
      if (rest !== null) return rest;
    }
    const kept = new Set(local.text.map((piece) => piece.text));
    if (before.text.filter((piece) => !kept.has(piece.text)).length !== 1) reject();
    return ownWords(base, mine, theirs, true, merge) ?? ownWords(base, mine, theirs, false, merge);
  });
}

/** Whether `side` still has the element that starts at `at` in `base`. */
function survives(base: Part, side: Part, at: number): boolean {
  if (base.node.start === at) return true;
  const [old, now] = [children(base.source, base.element!.children).parts, children(side.source, side.element!.children).parts];
  const index = old.findIndex((part) => part.node.start <= at && at < part.node.end);
  const twin = [...match(old, now)].find(([, n]) => n === index)?.[0];
  return twin !== undefined && survives(old[index]!, now[twin]!, at);
}

/** Merges with the text the two sides disagree about taken back to `base` in `theirs`. */
function ownWords(base: string, mine: string, theirs: string, cells: boolean, merge: (theirs: string) => string | null): string | null {
  const [before, remote] = [pieces(base, cells), pieces(theirs, cells)];
  if (before.frame !== remote.frame) return null;
  const disputed = before.text.flatMap((at, i) => {
    const { text } = remote.text[i]!;
    return text !== at.text && merge(put(base, [{ at, text }])) === null ? [i] : [];
  });
  const [original, local] = [section(base), section(mine)];
  if (!disputed.every((i) => survives(original, local, before.text[i]!.start))) return null;
  const words = [...before.text, before.notes].map((piece, i) => ({
    was: vocabulary(piece.text),
    now: vocabulary((remote.text[i] ?? remote.notes).text),
  }));
  if (disputed.some((i) => words.some((part) => moved(words[i]!, part) || moved(part, words[i]!)))) return null;
  return merge(put(theirs, disputed.map((i) => ({ at: remote.text[i]!, text: before.text[i]!.text }))));
}

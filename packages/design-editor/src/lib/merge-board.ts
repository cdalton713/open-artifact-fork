/**
 * Three versions of one artboard file made into one: what `mine` changed
 * since `base`, written into `theirs`.
 *
 * The file is taken in parts (markup, logic script, `data-props`, the rest).
 * A part only one side changed is taken from that side. Markup both changed
 * is merged by element: attributes, style declarations and runs of words,
 * mine winning where both changed the same one. Markup where I added or
 * removed whole elements merges too (`elements`), when it is certain which
 * ones and where they belong. Anything else is refused, never guessed.
 */

import {
  VOID_ELEMENTS,
  applySplices,
  decodeEntities,
  elementChildren,
  encodePropsAttribute,
  parseDcDocument,
  parseHtml,
  parseStyle,
  removeElements,
  replaceScriptBody,
  replaceTemplate,
  serializeStyle,
  setAttribute,
  textContent,
  type DcDocument,
  type HtmlElement,
  type HtmlNode,
  type HtmlText,
  type Splice,
  type StyleDeclaration,
  type TemplateModel,
} from '@openartifactsai/dc';
import { styleHasLooseHoles } from './layout-write-back.ts';

export type BoardMerge =
  /** `contested`: mine replaced a change of theirs, or followed an element they moved. */
  | { ok: true; source: string; contested: boolean }
  /** `wholeElements`: all that stood in the way is that I added or removed elements and they did not. */
  | { ok: false; wholeElements: boolean };

/** Merges that share what they parse, for a run of versions of one file. */
export interface BoardMerger {
  /** Changes inside elements that all three versions have. */
  edits(base: string, mine: string, theirs: string): BoardMerge;
  /** When positional replay would put words on the wrong sibling. */
  relocated(base: string, mine: string, theirs: string): string | null;
  /** The same, for a `mine` that added or removed whole elements. */
  elements(base: string, mine: string, theirs: string): BoardMerge;
}

const REFUSED: BoardMerge = { ok: false, wholeElements: false };

/* -------------------------------------------------------------------------- */
/* Markup as a tree                                                            */
/* -------------------------------------------------------------------------- */

/** Markup with every element numbered depth-first (columns of a table too). */
interface Tree extends TemplateModel {
  /** Each element's parent by number, `-1` at the top level. */
  parents: number[];
}

function treeOf(text: string): Tree {
  const nodes = parseHtml(text);
  const elements: HtmlElement[] = [];
  const parents: number[] = [];
  const tidOf = new Map<HtmlElement, number>();
  const visit = (list: HtmlNode[], parent: number): void => {
    for (const element of elementChildren(list)) {
      const at = elements.length;
      elements.push(element);
      parents.push(parent);
      tidOf.set(element, at);
      visit(element.children, at);
    }
  };
  visit(nodes, -1);
  return { text, nodes, elements, tidOf, parents };
}

const sameStructure = (a: Tree, b: Tree): boolean =>
  a.elements.length === b.elements.length && a.elements.every((element, i) => element.tag === b.elements[i]!.tag && a.parents[i] === b.parents[i]);

/** The nodes inside an element, or the top level for `-1`. */
const inside = (tree: Tree, at: number): HtmlNode[] => (at < 0 ? tree.nodes : tree.elements[at]!.children);

/** The numbers of an element's children (of the top level, for `-1`). */
const childrenOf = (tree: Tree, at: number): number[] => elementChildren(inside(tree, at)).map((child) => tree.tidOf.get(child)!);

/** Where the content of an element starts and ends in the markup; `null` when it can hold none. */
function contentRange(tree: Tree, at: number): { start: number; end: number } | null {
  if (at < 0) return { start: 0, end: tree.text.length };
  const element = tree.elements[at]!;
  if (VOID_ELEMENTS.has(element.tag) || element.selfClosing || element.closeStart < 0) return null;
  return { start: element.openEnd, end: element.closeStart };
}

const spoken = (attribute: { value: string | null }): string => attribute.value ?? '';

/** Numbers that are equal exactly when what they stand for reads the same, across the trees of one merger. */
function createKeys() {
  const ids = new Map<string, number>();
  const content = new WeakMap<HtmlNode, number>();
  const shapes = new WeakMap<HtmlNode, number>();
  const counts = new WeakMap<HtmlNode, number>();
  const id = (text: string): number => {
    const known = ids.get(text);
    if (known !== undefined) return known;
    ids.set(text, ids.size);
    return ids.size - 1;
  };
  const kept = (cache: WeakMap<HtmlNode, number>, node: HtmlNode, make: () => number): number => {
    const known = cache.get(node);
    if (known !== undefined) return known;
    const made = make();
    cache.set(node, made);
    return made;
  };
  const tagKey = (element: HtmlElement): string => `<${element.tag}${element.attrs.map((attr) => ` ${attr.name}=${JSON.stringify(spoken(attr))}`).join('')}`;
  const keys = {
    /** The start tag: its name and attributes. */
    tag: tagKey,
    /** A node with all it holds. */
    content: (node: HtmlNode): number =>
      kept(content, node, () => {
        if (node.type === 'text') return id(`"${node.value}`);
        if (node.type === 'comment') return id(`!${node.raw}`);
        return id(`${tagKey(node)}>${node.children.map(keys.content).join(',')}`);
      }),
    /** Tags and nesting alone. */
    shape: (element: HtmlElement): number => kept(shapes, element, () => id(`${element.tag}(${elementChildren(element).map(keys.shape).join(',')})`)),
    /** An element's own tag and words, with only a mark for each element in it. */
    own: (element: HtmlElement | null, nodes: HtmlNode[]): string => `${element ? tagKey(element) : ''}>${nodes.map((node) => (node.type === 'element' ? '<>' : keys.content(node))).join(',')}`,
    /** How many elements an element holds. */
    count: (element: HtmlElement): number => kept(counts, element, () => elementChildren(element).reduce((sum, child) => sum + 1 + keys.count(child), 0)),
  };
  return keys;
}

type Keys = ReturnType<typeof createKeys>;

/** Whether two elements read the same with all they hold: most are written the same, and need no closer look. */
function sameContent(a: Tree, one: HtmlNode, b: Tree, other: HtmlNode): boolean {
  if (one.end - one.start === other.end - other.start && a.text.slice(one.start, one.end) === b.text.slice(other.start, other.end)) return true;
  if (one.type === 'text') return other.type === 'text' && one.value === other.value;
  if (one.type === 'comment') return other.type === 'comment' && one.raw === other.raw;
  return other.type === 'element' && one.tag === other.tag && one.attrs.length === other.attrs.length && one.children.length === other.children.length
    && one.attrs.every((attr, i) => attr.name === other.attrs[i]!.name && spoken(attr) === spoken(other.attrs[i]!))
    && one.children.every((child, i) => sameContent(a, child, b, other.children[i]!));
}

/* -------------------------------------------------------------------------- */
/* Words between the children                                                  */
/* -------------------------------------------------------------------------- */

/** The runs of words before, between and after the element children. */
function wordRuns(nodes: HtmlNode[]): HtmlText[][] {
  const runs: HtmlText[][] = [[]];
  for (const node of nodes) {
    if (node.type === 'element') runs.push([]);
    else if (node.type === 'text') runs[runs.length - 1]!.push(node);
  }
  return runs;
}

const wordsOf = (run: HtmlText[]): string => run.map((node) => node.value).join('');

/** Writes `raw` as the run of words `at` of their nodes; `null` when there is no place for it. */
function runSplices(tree: Tree, parent: number, at: number, raw: string): Splice[] | null {
  const nodes = inside(tree, parent);
  const run = wordRuns(nodes)[at]!;
  if (run.length) return run.map((node, i) => ({ start: node.start, end: node.end, text: i === 0 ? raw : '' }));
  if (!raw) return [];
  const next = elementChildren(nodes)[at];
  const place = next ? next.start : contentRange(tree, parent)?.end;
  return place === undefined ? null : [{ start: place, end: place, text: raw }];
}

/** Insertions at one place become one, in the order they were made. */
function joinInsertions(splices: readonly Splice[]): Splice[] {
  const out: Splice[] = [];
  const inserted = new Map<number, Splice>();
  for (const splice of splices) {
    const earlier = splice.start === splice.end ? inserted.get(splice.start) : undefined;
    if (earlier) {
      earlier.text += splice.text;
      continue;
    }
    const own = { ...splice };
    if (own.start === own.end) inserted.set(own.start, own);
    out.push(own);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Changes inside elements                                                     */
/* -------------------------------------------------------------------------- */

/** Elements whose content is not markup: two rewrites of it can't be told apart. */
const RAW_CONTENT: ReadonlySet<string> = new Set(['script', 'style', 'textarea', 'title']);

/**
 * Where the elements directly in `parent` went when they put them in another
 * order: pairs of numbers, from the base to their version, with everything
 * inside them. Empty when they did not, or when I reordered there too.
 */
function theirMoves(base: Tree, mine: Tree, theirs: Tree, parent: number, keys: Keys): [number, number][] {
  const changedIn = (other: Tree, at: number): number[] => childrenOf(base, at).filter((child) => !sameContent(base, base.elements[child]!, other, other.elements[child]!));
  const changed = changedIn(theirs, parent);
  // A row's cells hold their place: the column says what they are.
  if (changed.length < 2 || (parent >= 0 && base.elements[parent]!.tag === 'tr')) return [];
  const before = changed.map((at) => textContent(base.elements[at]!));
  const after = changed.map((at) => textContent(theirs.elements[at]!));
  if (!before.every((words, i) => words !== after[i] && after.includes(words))) return [];
  const nowAt = new Map(changed.map((at) => [keys.content(theirs.elements[at]!), at]));
  const went = changed.flatMap((at) => nowAt.get(keys.content(base.elements[at]!)) ?? []);
  if (new Set(went).size !== changed.length) return [];
  const iReordered = (at: number): boolean => {
    const own = changedIn(mine, at);
    if (own.length > 1) {
      const were = new Set(own.map((child) => keys.content(base.elements[child]!)));
      if (own.some((child) => were.has(keys.content(mine.elements[child]!)))) return true;
    }
    return at >= 0 && iReordered(base.parents[at]!);
  };
  if (iReordered(parent)) return [];
  return changed.flatMap((at, i) => Array.from({ length: keys.count(base.elements[at]!) + 1 }, (_, inner): [number, number] => [at + inner, went[i]! + inner]));
}

const attributesOf = (element: HtmlElement): Map<string, { name: string; value: string | null }> => {
  const map = new Map<string, { name: string; value: string | null }>();
  for (const attr of element.attrs) {
    const key = attr.name.toLowerCase();
    if (key !== 'style' && !map.has(key)) map.set(key, attr);
  }
  return map;
};

const styleOf = (element: HtmlElement): string | null => {
  const attr = element.attrs.find((entry) => entry.name.toLowerCase() === 'style');
  return attr ? spoken(attr) : null;
};

const declared = (style: string | null): Map<string, StyleDeclaration> => new Map(parseStyle(style ?? '').map((declaration) => [declaration.property, declaration]));

const sameDeclaration = (a: StyleDeclaration | undefined, b: StyleDeclaration | undefined): boolean => a?.value === b?.value && a?.important === b?.important;

/** Their style with my changes to it; `null` when a style is not a list of declarations. */
function mergeStyle(base: string | null, mine: string | null, theirs: string | null): { style: string | null; contested: boolean } | null {
  if (mine === base || mine === theirs) return { style: theirs, contested: false };
  if (theirs === base) return { style: mine, contested: false };
  if ([base, mine, theirs].some((style) => style !== null && styleHasLooseHoles(style))) return null;
  const [was, own, other] = [declared(base), declared(mine), declared(theirs)];
  let list = parseStyle(theirs ?? '');
  let changed = false;
  let contested = false;
  for (const property of new Set([...was.keys(), ...own.keys()])) {
    const [from, to, now] = [was.get(property), own.get(property), other.get(property)];
    if (sameDeclaration(from, to) || sameDeclaration(to, now)) continue;
    if (!sameDeclaration(now, from)) contested = true;
    changed = true;
    const at = list.findLastIndex((entry) => entry.property === property);
    if (!to) list = list.filter((entry) => entry.property !== property);
    else if (at < 0) list.push(to);
    else list = list.flatMap((entry, i) => (i === at ? [to] : entry.property === property ? [] : [entry]));
  }
  return { style: changed ? serializeStyle(list) || null : theirs, contested };
}

/** My changes to elements all three have, as splices of their markup. */
function applyEdits(base: Tree, mine: Tree, theirs: Tree, keys: Keys) {
  const splices: Splice[] = [];
  let contested = false;
  let movedEdit = false;
  let wordConflict = false;

  const mergeWords = (parent: number, at: number): boolean => {
    const [was, own, other] = [wordRuns(inside(base, parent)), wordRuns(inside(mine, parent)), wordRuns(inside(theirs, at))];
    if (was.length !== own.length || was.length !== other.length) return false;
    for (const [i, run] of own.entries()) {
      const [from, to, now] = [wordsOf(was[i]!), wordsOf(run), wordsOf(other[i]!)];
      if (from === to || to === now) continue;
      if (now !== from) {
        if (parent >= 0 && RAW_CONTENT.has(base.elements[parent]!.tag)) return false;
        contested = true;
        wordConflict = true;
      }
      const written = runSplices(theirs, at, i, run.map((node) => mine.text.slice(node.start, node.end)).join(''));
      if (!written) return false;
      splices.push(...written);
    }
    return true;
  };

  const rootWords = (tree: Tree): string => wordRuns(tree.nodes).map(wordsOf).join('');
  const [rootWas, rootMine, rootTheirs] = [rootWords(base), rootWords(mine), rootWords(theirs)];
  if (rootWas !== rootMine && rootWas !== rootTheirs && rootMine !== rootTheirs) return null;
  if (rootWas !== rootMine && rootMine !== rootTheirs && !mergeWords(-1, -1)) return null;

  const moved = new Map(theirMoves(base, mine, theirs, -1, keys));
  for (let at = 0; at < base.elements.length; at++) {
    const [was, own] = [base.elements[at]!, mine.elements[at]!];
    if (sameContent(base, was, mine, own)) {
      at += keys.count(was);
      continue;
    }
    if (!moved.has(at)) for (const [from, to] of theirMoves(base, mine, theirs, at, keys)) moved.set(from, to);
    const place = moved.get(at) ?? at;
    const other = theirs.elements[place]!;
    const before = splices.length;

    const [from, to, now] = [attributesOf(was), attributesOf(own), attributesOf(other)];
    for (const name of new Set([...from.keys(), ...to.keys()])) {
      const [old, next, current] = [from.get(name), to.get(name), now.get(name)];
      const reads = (attr: { value: string | null } | undefined): string | null => (attr ? spoken(attr) : null);
      if (reads(old) === reads(next) || reads(next) === reads(current)) continue;
      if (reads(current) !== reads(old)) contested = true;
      splices.push(...setAttribute(theirs, other, next?.name ?? name, next ? (next.value ?? { bare: true }) : null));
    }

    const style = mergeStyle(styleOf(was), styleOf(own), styleOf(other));
    if (!style) return null;
    if (style.contested) contested = true;
    if (style.style !== styleOf(other)) splices.push(...setAttribute(theirs, other, 'style', style.style));

    if (!mergeWords(at, place)) return null;
    if (moved.has(at) && splices.length > before) movedEdit = true;
  }
  const text = splices.length ? applySplices(theirs.text, joinInsertions(splices)) : theirs.text;
  if (splices.length && !sameStructure(treeOf(text), theirs)) return null;
  return { text, contested, movedEdit, wordConflict };
}

/** If I reordered the list, apply their edit to my version. Undoing the
 * reorder must recover their version, including the original whitespace. */
function mergeEdits(base: Tree, mine: Tree, theirs: Tree, keys: Keys) {
  const forward = applyEdits(base, mine, theirs, keys);
  if (!forward?.wordConflict) return forward;
  let one = false;
  for (let parent = -1; parent < base.elements.length; parent++) {
    if (parent >= 0 && sameContent(base, base.elements[parent]!, mine, mine.elements[parent]!)) {
      parent += keys.count(base.elements[parent]!);
      continue;
    }
    if (!theirMoves(base, theirs, mine, parent, keys).length) continue;
    const edited = childrenOf(base, parent).filter(id => !sameContent(base, base.elements[id]!, theirs, theirs.elements[id]!));
    if (edited.length > 1) return forward;
    if (edited.length) one = true;
  }
  if (!one) return forward;
  const candidate = applyEdits(base, theirs, mine, keys);
  if (!candidate?.movedEdit || candidate.contested) return forward;
  const replay = applyEdits(mine, treeOf(candidate.text), base, keys);
  return replay?.text === theirs.text ? candidate : forward;
}

/* -------------------------------------------------------------------------- */
/* Whole elements added or removed                                             */
/* -------------------------------------------------------------------------- */

const WHITE_SPACE = /\s+/g;

/** Two pieces of markup that read the same but for the white space around their elements. */
function readsAlike(a: HtmlNode[], b: HtmlNode[]): boolean {
  const reading = (nodes: HtmlNode[]): string => {
    const parts: string[] = [];
    let words = '';
    const flush = (): void => {
      const text = words.replace(WHITE_SPACE, ' ').trim();
      if (text) parts.push(JSON.stringify(text));
      words = '';
    };
    for (const node of nodes) {
      if (node.type === 'text') {
        words += node.value;
        continue;
      }
      flush();
      if (node.type === 'comment') parts.push(node.raw);
      else parts.push(`<${node.tag}${node.attrs.map((attr) => ` ${attr.name}=${JSON.stringify(spoken(attr))}`).join('')}>${reading(node.children)}</>`);
    }
    flush();
    return parts.join('');
  };
  return reading(a) === reading(b);
}

const without = (tree: Tree, taken: readonly number[]): string => applySplices(tree.text, removeElements(tree, taken.map((at) => tree.elements[at]!)));

/**
 * The whole elements `larger` has and `smaller` lacks, by number; `null` when
 * the two differ in any other way, or when more than one answer fits.
 * `twins`: between identical neighbours either one will do.
 */
function extraElements(larger: Tree, smaller: Tree, twins: boolean, keys: Keys): number[] | null {
  const pair = (inLarger: number, inSmaller: number, forward: boolean, extra: number[]): boolean => {
    const [big, small] = [childrenOf(larger, inLarger), childrenOf(smaller, inSmaller)];
    if (!forward) {
      big.reverse();
      small.reverse();
    }
    let paired = 0;
    for (const at of big) {
      if (paired < small.length && same(at, small[paired]!, forward, extra)) paired++;
      else extra.push(at);
    }
    return paired === small.length;
  };
  const same = (at: number, other: number, forward: boolean, extra: number[]): boolean => {
    const [big, small] = [larger.elements[at]!, smaller.elements[other]!];
    if (big.tag !== small.tag) return false;
    if (keys.content(big) === keys.content(small)) return true;
    if (keys.tag(big) !== keys.tag(small) || keys.count(big) <= keys.count(small)) return false;
    const mark = extra.length;
    if (pair(at, other, forward, extra)) return true;
    extra.length = mark;
    return false;
  };
  const [fromStart, fromEnd]: [number[], number[]] = [[], []];
  if (!pair(-1, -1, true, fromStart) || !pair(-1, -1, false, fromEnd)) return null;
  fromStart.sort((a, b) => a - b);
  fromEnd.sort((a, b) => a - b);
  if (!fromStart.length || fromStart.length !== fromEnd.length) return null;
  const sameOrTwin = (a: number, b: number): boolean => {
    if (a === b) return true;
    if (!twins || larger.parents[a] !== larger.parents[b]) return false;
    const siblings = childrenOf(larger, larger.parents[a]!);
    const between = siblings.slice(siblings.indexOf(Math.min(a, b)), siblings.indexOf(Math.max(a, b)) + 1);
    return between.every((at) => keys.content(larger.elements[at]!) === keys.content(larger.elements[a]!));
  };
  if (!fromStart.every((at, i) => sameOrTwin(at, fromEnd[i]!))) return null;
  return readsAlike(parseHtml(without(larger, fromStart)), smaller.nodes) ? fromStart : null;
}

const repeated = (tree: Tree, at: number): boolean => at >= 0 && (tree.elements[at]!.tag === 'sc-for' || repeated(tree, tree.parents[at]!));

/** The elements I added put into their markup, or those I removed taken out of it. */
function mergeElements(base: Tree, mine: Tree, theirs: Tree, keys: Keys): string | null {
  if (!sameStructure(base, theirs) || sameStructure(base, mine)) return null;
  const added = mine.elements.length > base.elements.length;
  const larger = added ? mine : base;
  const changed = extraElements(larger, added ? base : mine, !added, keys);
  if (!changed) return null;

  // The number in the base of an element of the larger version.
  const inBase = new Map<number, number>([[-1, -1]]);
  if (added) {
    const fresh = new Set(changed.flatMap((at) => Array.from({ length: keys.count(mine.elements[at]!) + 1 }, (_, i) => at + i)));
    let next = 0;
    for (let at = 0; at < mine.elements.length; at++) if (!fresh.has(at)) inBase.set(at, next++);
  }
  const baseOf = (at: number): number => (added ? inBase.get(at)! : at);
  const theyChanged = (at: number): boolean => keys.content(theirs.elements[at]!) !== keys.content(base.elements[at]!);

  const alike = new Map<number, number>();
  for (const element of base.elements) alike.set(keys.shape(element), (alike.get(keys.shape(element)) ?? 0) + 1);

  const splices: Splice[] = [];
  const gone: number[] = [];
  for (const parent of new Set(changed.map((at) => larger.parents[at]!))) {
    const holder = baseOf(parent);
    // A top level with nothing in it gives no place to go by.
    if (holder < 0 && [larger, base, theirs].some((tree) => !tree.elements.length)) return null;
    const own = changed.filter((at) => larger.parents[at] === parent);
    if (own.some((at) => repeated(larger, at))) return null;
    const ownKey = (tree: Tree): string => keys.own(holder < 0 ? null : tree.elements[holder]!, inside(tree, holder));
    if (ownKey(theirs) !== ownKey(base)) return null;
    // They changed a card with a look-alike: it may be another card now.
    for (let at = holder; at >= 0; at = base.parents[at]!) if ((alike.get(keys.shape(base.elements[at]!)) ?? 0) > 1 && theyChanged(at)) return null;

    const siblings = childrenOf(larger, parent);
    for (let first = 0; first < siblings.length; first++) {
      if (!own.includes(siblings[first]!)) continue;
      let last = first;
      while (last + 1 < siblings.length && own.includes(siblings[last + 1]!)) last++;
      const [before, after] = [siblings[first - 1], siblings[last + 1]];
      if ([before, after].some((at) => at !== undefined && theyChanged(baseOf(at)))) return null;
      if (added) {
        const [there, here] = [contentRange(theirs, holder), contentRange(mine, parent)];
        if (!there || !here) return null;
        splices.push({
          start: before === undefined ? there.start : theirs.elements[baseOf(before)]!.end,
          end: after === undefined ? there.end : theirs.elements[baseOf(after)]!.start,
          text: mine.text.slice(before === undefined ? here.start : mine.elements[before]!.end, after === undefined ? here.end : mine.elements[after]!.start),
        });
      } else {
        const run = siblings.slice(first, last + 1);
        if (run.some(theyChanged)) return null;
        gone.push(...run);
      }
      first = last;
    }
  }

  const text = added ? applySplices(theirs.text, splices) : without(theirs, gone);
  const merged = treeOf(text);
  if (!sameStructure(merged, mine)) return null;
  if (added && changed.some((at) => keys.content(merged.elements[at]!) !== keys.content(mine.elements[at]!))) return null;
  if (added && !readsAlike(parseHtml(without(merged, changed)), theirs.nodes)) return null;
  return text;
}

/* -------------------------------------------------------------------------- */
/* The file                                                                    */
/* -------------------------------------------------------------------------- */

/** A file in the parts that are merged on their own. */
interface Parts {
  doc: DcDocument;
  template: string;
  script: string | null;
  /** `data-props` as JSON text. */
  props: string | null;
  /** The file with those parts emptied. */
  shell: string;
}

const propsJson = (doc: DcDocument): string | null => {
  const raw = doc.script?.propsAttr?.raw;
  return raw === undefined ? null : decodeEntities(raw.slice(raw.indexOf('=') + 1).trim().slice(1, -1));
};

function withProps(source: string, attribute: string): string | null {
  const range = parseDcDocument(source).script?.propsAttr;
  return range ? source.slice(0, range.start) + attribute + source.slice(range.end) : null;
}

function withScript(source: string, body: string): string | null {
  const doc = parseDcDocument(source);
  return doc.script ? replaceScriptBody(doc, body) : null;
}

function partsOf(source: string): Parts | null {
  const doc = parseDcDocument(source);
  if (!doc.template) return null;
  let shell = replaceTemplate(doc, '');
  if (doc.script) shell = withScript(shell, '') ?? shell;
  if (doc.script?.propsAttr) shell = withProps(shell, encodePropsAttribute('{}')) ?? shell;
  return { doc, template: doc.template.text, script: doc.script?.body.text ?? null, props: propsJson(doc), shell };
}

type Side = 'mine' | 'theirs' | 'both';

/** Whose version of a part to take; `both` when each changed it in its own way. */
const sideOf = (base: string | null, mine: string | null, theirs: string | null): Side => (mine === theirs || mine === base ? 'theirs' : theirs === base ? 'mine' : 'both');

const recordOf = (json: string | null): Record<string, unknown> | null => {
  if (json === null) return {};
  try {
    const value: unknown = JSON.parse(json);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null;
  } catch {
    return null;
  }
};

const isSetting = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const definition = ['editor', 'tsType', 'options', 'min', 'max', 'step', 'unit'];

/** A value can follow a new label or help text, but not a different control. */
export function compatibleControl(before: unknown, after: unknown): boolean {
  if (!isSetting(before) || !isSetting(after)) return false;
  return definition.every(name => JSON.stringify(before[name] ?? null) === JSON.stringify(after[name] ?? null));
}

function withoutDefault(setting: Record<string, unknown>): string {
  const fields = { ...setting };
  delete fields.default;
  return JSON.stringify(fields);
}

/** Tweak settings both changed, key by key; `null` when one side's are not an object. */
function mergeProps(base: string | null, mine: string | null, theirs: string | null): { json: string; contested: boolean } | null {
  const [was, own, other] = [recordOf(base), recordOf(mine), recordOf(theirs)];
  if (!was || !own || !other) return null;
  let contested = false;
  for (const key of new Set([...Object.keys(was), ...Object.keys(own)])) {
    const reads = (record: Record<string, unknown>): string | undefined => (Object.hasOwn(record, key) ? JSON.stringify(record[key]) : undefined);
    const [from, to, now] = [reads(was), reads(own), reads(other)];
    if (from === to || to === now) continue;
    const before = was[key];
    const edit = own[key];
    const incoming = other[key];
    if (isSetting(before) && isSetting(edit) && withoutDefault(before) === withoutDefault(edit)) {
      if (!isSetting(incoming) || !compatibleControl(before, incoming)) return null;
      if (JSON.stringify(incoming.default) !== JSON.stringify(before.default) &&
          JSON.stringify(incoming.default) !== JSON.stringify(edit.default)) contested = true;
      other[key] = { ...incoming, default: edit.default };
    } else {
      if (now !== from) contested = true;
      if (to === undefined) delete other[key];
      else Object.defineProperty(other, key, { value: edit, writable: true, enumerable: true, configurable: true });
    }
  }
  return { json: JSON.stringify(other), contested };
}

/** Detect a step the person took back while a write was still in flight.
 * Checks the affected fields individually, so typing a third value counts
 * as a later edit, while undoing that field does not. */
function containsChanges(base: Map<string, string>, sent: Map<string, string>, live: Map<string, string>): boolean {
  for (const field of new Set([...base.keys(), ...sent.keys()])) {
    if (base.get(field) !== sent.get(field) && live.get(field) === base.get(field)) return false;
  }
  return true;
}

function settings(part: Parts): Map<string, string> {
  const props = recordOf(part.props);
  if (!props) throw Error('Invalid controls');
  const fields = new Map(Object.entries(props).map(([name, value]) => [name, JSON.stringify(value)]));
  fields.set(' script', JSON.stringify([part.shell, part.script]));
  return fields;
}

function nodeFields(tree: Tree, index: number): Map<string, string> {
  const fields = new Map<string, string>();
  for (const attr of tree.elements[index]?.attrs ?? []) {
    if (attr.name === 'style') {
      for (const declaration of declared(spoken(attr)).values()) {
        fields.set('css ' + declaration.property, JSON.stringify([declaration.value, declaration.important]));
      }
    } else fields.set(attr.name, spoken(attr));
  }
  fields.set(' words', JSON.stringify(wordRuns(inside(tree, index)).map(wordsOf)));
  return fields;
}

function floating(tree: Tree, index: number): boolean {
  const inline = tree.elements[index]?.attrs.find(attr => attr.name === 'style');
  return !!inline && declared(inline.value).get('position')?.value === 'absolute';
}

function geometry(tree: Tree, drawings: boolean): string {
  if (drawings) return JSON.stringify(tree.elements.flatMap((element, i) => element.tag === 'svg'
    ? [[tree.text.slice(element.start, element.end), floating(tree, i) ? tree.parents[i] : null]] : []));
  const affectsBox = new Set(['width', 'height', 'position', 'transform', 'left', 'top', 'right', 'bottom', 'inset']);
  return JSON.stringify(tree.elements.map((element, i) => [
    element.tag, tree.parents[i],
    floating(tree, i) && [...nodeFields(tree, i)].filter(([field]) => affectsBox.has(field.slice(4))),
  ]));
}

export function coversWrite(base: string, sent: string, live: string, remote: string): boolean {
  try {
    const from = partsOf(base), write = partsOf(sent), local = partsOf(live), latest = partsOf(remote);
    if (!from || !write || !local || !latest) return false;
    const surround = (part: Parts) => JSON.stringify([part.shell, part.script, part.props]);
    if (surround(write) !== surround(from)) {
      if (surround(local) === surround(from)) return false;
      if (surround(latest) !== surround(from) && surround(latest) !== surround(local) &&
          !containsChanges(settings(from), settings(write), settings(local))) return false;
    }
    if (from.template === write.template) return true;
    const old = treeOf(from.template);
    const other = treeOf(latest.template);
    const keys = createKeys();
    let sameArtwork: boolean | undefined;
    let sameLayout: boolean | undefined;
    // A new drawing need not match an old element as long as the artwork
    // around it stayed in place. Use the layout for floating text or media.
    const comparable = (part: Parts) => {
      const next = treeOf(part.template);
      if (next.elements.length <= old.elements.length) return next;
      const added = extraElements(next, old, false, keys);
      if (!added) return next;
      const ignorable = added.filter(i => {
        if (!floating(next, i)) return false;
        if (next.elements[i]!.tag === 'svg') return sameArtwork ??= geometry(old, true) === geometry(other, true);
        return sameLayout ??= geometry(old, false) === geometry(other, false);
      });
      return ignorable.length ? treeOf(without(next, ignorable)) : next;
    };
    const written = comparable(write);
    const current = comparable(local);
    if (!sameStructure(old, written)) {
      if (written.elements.length >= old.elements.length) return false;
      return sameStructure(written, current) && !!extraElements(old, written, true, keys);
    }
    for (let i = -1; i < old.elements.length; i++) {
      if (i >= 0 && old.elements[i]?.tag !== current.elements[i]?.tag) continue;
      const before = nodeFields(old, i);
      const after = nodeFields(written, i);
      if (!containsChanges(before, after, nodeFields(current, i))) return false;
      if (before.get(' words') !== after.get(' words') && childrenOf(written, i).length !== childrenOf(current, i).length) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** `make` for the texts asked for last: a run of versions goes back to a few of them again and again. */
function recent<T>(make: (text: string) => T): (text: string) => T {
  const kept = new Map<string, { made: T }>();
  return (text) => {
    const entry = kept.get(text) ?? { made: make(text) };
    kept.delete(text);
    kept.set(text, entry);
    if (kept.size > 6) kept.delete(kept.keys().next().value!);
    return entry.made;
  };
}

export function createBoardMerger(): BoardMerger {
  const keys = createKeys();
  const tree = recent(treeOf);
  const parts = recent(partsOf);

  const merge = (baseText: string, mineText: string, theirsText: string, whole: boolean): BoardMerge => {
    if (mineText === baseText) return { ok: true, source: theirsText, contested: false };
    if (theirsText === baseText || theirsText === mineText) return { ok: true, source: mineText, contested: false };
    const [base, mine, theirs] = [parts(baseText), parts(mineText), parts(theirsText)];
    if (!base || !mine || !theirs) return REFUSED;

    const script = sideOf(base.script, mine.script, theirs.script);
    const shell = sideOf(base.shell, mine.shell, theirs.shell);
    if (script === 'both' || shell === 'both') return REFUSED;
    let contested = false;

    const propsSide = sideOf(base.props, mine.props, theirs.props);
    let props = (propsSide === 'mine' ? mine : theirs).props;
    if (propsSide === 'both') {
      const merged = mergeProps(base.props, mine.props, theirs.props);
      if (!merged) return REFUSED;
      props = merged.json;
      contested = merged.contested;
    }

    const templateSide = sideOf(base.template, mine.template, theirs.template);
    let template = (templateSide === 'mine' ? mine : theirs).template;
    if (templateSide === 'both') {
      const [was, own, other] = [tree(base.template), tree(mine.template), tree(theirs.template)];
      if (!sameStructure(was, other)) return REFUSED;
      if (sameStructure(was, own)) {
        const merged = mergeEdits(was, own, other, keys);
        if (!merged) return REFUSED;
        template = merged.text;
        contested ||= merged.contested || merged.movedEdit;
      } else {
        const merged = whole ? mergeElements(was, own, other, keys) : null;
        if (merged === null) return { ok: false, wholeElements: !whole };
        template = merged;
      }
    }

    const host = shell === 'mine' ? mine : theirs;
    let source: string | null = template === host.template ? host.doc.source : replaceTemplate(host.doc, template);
    const body = (script === 'mine' ? mine : theirs).script;
    if (source !== null && body !== null && body !== host.script) source = withScript(source, body);
    if (source !== null && props !== null && props !== host.props) source = withProps(source, encodePropsAttribute(props));
    if (source === null) return REFUSED;
    const check = parseDcDocument(source);
    if (check.template?.text !== template || (check.script?.body.text ?? null) !== body || propsJson(check) !== props) return REFUSED;
    return { ok: true, source, contested };
  };

  const safely = (base: string, mine: string, theirs: string, whole: boolean): BoardMerge => {
    try {
      return merge(base, mine, theirs, whole);
    } catch {
      return REFUSED;
    }
  };
  return {
    edits: (base, mine, theirs) => safely(base, mine, theirs, false),
    relocated(base, mine, theirs) {
      try {
        const before = parts(base), ours = parts(mine), latest = parts(theirs);
        if (!before || !ours || !latest || before.shell !== ours.shell ||
            before.props !== ours.props || before.script !== ours.script) return null;
        const original = tree(before.template);
        const changed = tree(ours.template);
        const incoming = tree(latest.template);
        if (!sameStructure(original, changed) || !sameStructure(original, incoming)) return null;
        const result = mergeEdits(original, changed, incoming, keys);
        return result?.movedEdit && !result.contested ? replaceTemplate(latest.doc, result.text) : null;
      } catch {
        return null;
      }
    },
    elements: (base, mine, theirs) => safely(base, mine, theirs, true),
  };
}

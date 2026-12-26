/**
 * Joins two versions of an HTML file (a slide, a board, a page) element by element, against the version both started
 * from. Elements have no ids of their own, so this only makes joins that are certain: `null` means a person chooses.
 *
 * 1. {@link read} makes a tree that keeps the place of every part in its source, so a part nobody changed is copied
 *    byte for byte. It takes the part of HTML that a browser and the editors read alike; anything else is `null`.
 * 2. {@link pairUp} finds each side's element for every element of the base.
 * 3. {@link Joiner} joins the paired elements: attributes, style properties, words, lists of children, rules of a style
 *    sheet, lines of a board's script.
 * 4. {@link mergeHtml} reads the result again, counts that nothing is lost or doubled ({@link nothingLost}), looks for
 *    names that lost what they name ({@link namesHold}), and joins it with each side once more: it must stay the same.
 */

import { Script } from 'node:vm';

/** Thrown where the two sides cannot be joined for certain. */
const ASK = Symbol('ask');
function ask(): never {
  throw ASK;
}

/** Longest source, in characters. */
const MAX_SOURCE = 8 << 20;
/** Most words counted for elements in elements with text beside them. */
const MAX_COUNTED = 3_000_000;
/** Deepest nesting: a browser itself stops at 512. */
const MAX_DEPTH = 400;

// ---- reading -------------------------------------------------------------------------------------------------------

interface Declaration {
  /** Lower case, but for a `--variable`. */
  name: string;
  /** Its value, spelled one way. */
  value: string;
  /** As written, without the space around it. */
  raw: string;
}

interface Attribute {
  /** Lower case. */
  key: string;
  name: string;
  /** The space before it. */
  lead: string;
  /** `name="value"` as written. */
  raw: string;
  /** As written between the quotes; null for a bare name. */
  value: string | null;
  quote: string;
  /** The same for two spellings of one attribute. */
  canon: string;
  /** The declarations of a `style`; null when it is no plain list of them. */
  style?: Declaration[] | null;
  /** The words of a `class`; null when it holds a `{{hole}}`. */
  words?: string[] | null;
}

/** A start tag. One for all tags written alike. */
interface Open {
  raw: string;
  name: string;
  tag: string;
  attrs: Attribute[];
  /** The space before `>` or `/>`. */
  space: string;
  closed: boolean;
  /** An attribute is there twice. */
  twice: boolean;
  same: number;
  canon: number;
}

interface Node {
  /** The element's name in lower case, `#text`, `#note` (a comment, a doctype), or `#root`. */
  tag: string;
  doc: Doc;
  /** Its place in {@link Doc.nodes}, and among its parent's children. */
  index: number;
  at: number;
  parent: Node | null;
  children: Node[];
  open: Open | null;
  /** The white space before it, and before its end tag. */
  lead: string;
  tail: string;
  start: number;
  openEnd: number;
  closeStart: number;
  end: number;
  depth: number;
  /** Its content is one piece of text that holds no elements (`<style>`, `<script>`). */
  opaque: boolean;
  /** White space counts in it. */
  pre: boolean;
  /** Its content is SVG or MathML. */
  foreign: boolean;
  /** `<x/>` closes any element in it, as the editors read slides and boards. */
  loose: boolean;
  /** One number for equal source; one for equal source but for spelling; the same two for its content alone. */
  same: number;
  canon: number;
  content: number;
  inner: number;
  bag?: Bag;
  /** Its words, for a text. */
  run?: Run;
}

interface Doc {
  source: string;
  root: Node;
  nodes: Node[];
  /** `board`: has an `<x-dc>`. `slide`: one `<section>` and nothing around it. */
  kind: 'board' | 'slide' | 'page';
}

/** Numbers equal texts alike, for all versions of one merge: comparing two parts is comparing two numbers. */
class Pool {
  readonly opens = new Map<string, Open>();
  private readonly ids = new Map<string, Map<string, number>>();
  private last = 0;
  /** A table of pairs, three numbers each: the first, the second and the pair's own (0: free). */
  private pairs = new Int32Array(3 << 12);
  private held = 0;

  /** `kind` keeps texts apart that mean different things. */
  id(kind: string, text: string): number {
    let ids = this.ids.get(kind);
    if (!ids) this.ids.set(kind, (ids = new Map()));
    let id = ids.get(text);
    if (id === undefined) ids.set(text, (id = ++this.last));
    return id;
  }

  /** The number of two numbers in this order. A list is its first items' number with the last item. */
  pair(first: number, second: number): number {
    if (this.held * 6 >= this.pairs.length) this.grow();
    const at = this.slot(first, second);
    if (!this.pairs[at + 2]) {
      this.pairs.set([first, second, ++this.last], at);
      this.held++;
    }
    return this.pairs[at + 2]!;
  }

  private slot(first: number, second: number): number {
    const { pairs } = this;
    const mask = pairs.length / 3 - 1;
    let hash = Math.imul(first, 0x9e3779b1) ^ Math.imul(second, 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
    for (let i = (hash ^ (hash >>> 13)) & mask; ; i = (i + 1) & mask) {
      const at = i * 3;
      if (!pairs[at + 2] || (pairs[at] === first && pairs[at + 1] === second)) return at;
    }
  }

  private grow(): void {
    const old = this.pairs;
    this.pairs = new Int32Array(old.length * 2);
    for (let at = 0; at < old.length; at += 3) if (old[at + 2]) this.pairs.set(old.subarray(at, at + 3), this.slot(old[at]!, old[at + 1]!));
  }
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** Content that is text up to the end tag. */
const OPAQUE = new Set(['script', 'style', 'textarea', 'iframe', 'noembed', 'noframes', 'noscript', 'xmp']);
/** Elements a browser takes out of an `<svg>`, and those that only mean something outside one. */
const NOT_IN_SVG = new Set(('area b base big blockquote body br center code col dd div dl dt em embed font h1 h2 h3 h4 h5 h6 head hr html i iframe img ' +
  'input li link listing menu meta nobr noembed noframes noscript ol p pre ruby s small source span strike strong sub sup table textarea track tt u ul var wbr xmp').split(' '));

const SPACE = '\\t\\n\\f\\r ';
const SOLID = new RegExp(`[^${SPACE}]`);
const TAG_NAME = /<([A-Za-z][A-Za-z0-9:._-]*)/y;
const ATTRIBUTE = new RegExp(`([${SPACE}]+)([!#-&(-.0-;?-~]+)(?:[${SPACE}]*=[${SPACE}]*(?:"([^"]*)"|'([^']*)'|([^${SPACE}"'=<>\`]+)))?`, 'y');
const TAG_END = new RegExp(`([${SPACE}]*)(/?)>$`, 'y');
const END_TAG = new RegExp(`</([A-Za-z][A-Za-z0-9:._-]*)[${SPACE}]*>`, 'y');

function read(source: string, pool: Pool): Doc {
  if (source.length > MAX_SOURCE || source.includes('\0')) ask();
  const nodes: Node[] = [];
  const doc = { source, nodes, kind: 'page' } as unknown as Doc;
  const add = (tag: string, parent: Node | null, start: number, end: number): Node => {
    const node: Node = {
      tag, doc, index: nodes.length, at: parent ? parent.children.length : 0, parent, children: [], open: null,
      lead: parent ? parent.tail : '', tail: '', start, openEnd: end, closeStart: end, end,
      depth: parent ? parent.depth + 1 : 0, opaque: false, pre: parent?.pre ?? false, foreign: parent?.foreign ?? false,
      loose: parent?.loose ?? false, same: 0, canon: 0, content: 0, inner: 0,
    };
    nodes.push(node);
    if (parent) {
      parent.tail = '';
      parent.children.push(node);
      if (node.depth > MAX_DEPTH) ask();
    }
    return node;
  };
  const root = add('#root', null, 0, source.length);
  root.openEnd = 0;
  doc.root = root;
  let top = root;

  const text = (from: number, to: number): void => {
    if (to <= from) return;
    const raw = source.slice(from, to);
    if (!SOLID.test(raw)) {
      top.tail = raw;
      return;
    }
    const node = add('#text', top, from, to);
    node.same = pool.id('t', raw);
    node.canon = node.inner = top.pre ? node.same : pool.id('T', collapse(raw));
  };

  /** A comment, a doctype, an XML line or a CDATA section, whose end both readers see at one place. */
  const note = (from: number): number => {
    let end: number;
    if (source.startsWith('<!--', from)) {
      const close = source.indexOf('-->', from + 4);
      if (close < 0 || /^-?>|--!>/.test(source.slice(from + 4, close + 3))) ask();
      end = close + 3;
    } else {
      end = source.indexOf('>', from) + 1;
      const raw = source.slice(from, end);
      const cdata = raw.startsWith('<![CDATA[') && raw.endsWith(']]>');
      if (!end || !(cdata || /^<!doctype[\t\n\f\r ]/i.test(raw) || /^<\?xml[^>]*\?>$/.test(raw))) ask();
    }
    const node = add('#note', top, from, end);
    node.same = node.canon = node.inner = pool.id('n', source.slice(from, end));
    return end;
  };

  const startTag = (from: number): number => {
    let end = from;
    for (;;) {
      TAG_STOP.lastIndex = end + 1;
      const stop = TAG_STOP.exec(source);
      if (!stop) ask();
      end = stop.index;
      if (stop[0] === '>') break;
      end = source.indexOf(stop[0], end + 1);
      if (end < 0) ask();
    }
    end++;
    const raw = source.slice(from, end);
    let open = pool.opens.get(raw);
    if (!open) pool.opens.set(raw, (open = readOpen(raw, pool)));
    const { tag } = open;
    if (top.foreign ? NOT_IN_SVG.has(tag) : tag === 'plaintext' || tag === 'param' || tag === 'frameset') ask();
    if (top === root && tag === 'section' && !root.children.some((child) => child.tag !== '#note')) root.loose = true;
    const node = add(tag, top, from, end);
    node.open = open;
    if (tag === 'svg' || tag === 'math') node.foreign = true;
    else if (node.foreign && /^(?:foreignobject|desc|title)$/.test(tag)) node.foreign = false;
    if (tag === 'pre') node.pre = true;
    if (tag === 'x-dc') {
      node.loose = true;
      doc.kind = 'board';
    }
    if (VOID.has(tag) || open.closed) {
      if (!VOID.has(tag) && !top.foreign && !node.loose) ask();
      seal(node, pool);
      return end;
    }
    if (!OPAQUE.has(tag) && tag !== 'title') {
      top = node;
      return end;
    }
    const closing = new RegExp(`</${tag}(?=[${SPACE}/>])`, 'gi');
    closing.lastIndex = end;
    const close = closing.exec(source);
    if (!close) ask();
    const content = source.slice(end, close.index);
    // In an <svg> a browser reads tags here too, and a script that opens another one in a comment ends elsewhere.
    if ((top.foreign && content.replace(/^\s*<!\[CDATA\[(?:(?!\]\]>)[^>])*\]\]>\s*$/, '').includes('<')) || (tag === 'title' && content.includes('<'))) ask();
    if (tag === 'script' && content.includes('<!--') && /<script/i.test(content)) ask();
    if (tag === 'title') {
      top = node;
      text(end, close.index);
      top = node.parent!;
    } else node.opaque = true;
    return endTag(node, close.index);
  };

  const endTag = (node: Node, from: number): number => {
    END_TAG.lastIndex = from;
    const match = END_TAG.exec(source);
    if (!match || match[1]!.toLowerCase() !== node.tag) ask();
    node.closeStart = from;
    node.end = from + match[0].length;
    seal(node, pool);
    return node.end;
  };

  let from = 0;
  for (let i = 0; ; ) {
    const at = source.indexOf('<', i);
    if (at < 0) break;
    const next = source.charCodeAt(at + 1);
    const letter = (next | 32) >= 97 && (next | 32) <= 122;
    if (!letter && next !== 33 && next !== 47 && next !== 63) {
      i = at + 1; // `a < b`
      continue;
    }
    text(from, at);
    if (letter) i = startTag(at);
    else if (next === 47) {
      const node = top;
      if (node === root) ask();
      i = endTag(node, at);
      top = node.parent!;
    } else i = note(at);
    from = i;
  }
  text(from, source.length);
  if (top !== root) ask();
  seal(root, pool);
  if (doc.kind === 'page' && root.children.filter((child) => child.tag !== '#note').map((child) => child.tag).join() === 'section') doc.kind = 'slide';
  return doc;
}

const TAG_STOP = /["'>]/g;

/** Gives an element its numbers, once its content is read. */
function seal(node: Node, pool: Pool): void {
  const { source } = node.doc;
  /** Any white space: in {@link Node.canon} it is all the same. */
  const space = pool.id('_', '');
  let [same, canon] = [0, 0];
  const put = (lead: string): void => {
    if (!lead) return;
    same = pool.pair(same, pool.id('s', lead));
    canon = pool.pair(canon, space);
  };
  if (node.opaque) same = canon = pool.id('r', contentOf(node));
  for (const child of node.children) {
    put(child.lead);
    same = pool.pair(same, child.same);
    canon = pool.pair(canon, child.canon);
  }
  put(node.tail);
  node.content = same;
  node.inner = canon;
  const open = node.open;
  node.same = pool.pair(pool.pair(open?.same ?? 0, same), pool.id('e', source.slice(node.closeStart, node.end)));
  node.canon = pool.pair(open?.canon ?? 0, canon);
}

const sourceOf = (node: Node): string => node.doc.source.slice(node.start, node.end);
const contentOf = (node: Node): string => node.doc.source.slice(node.openEnd, node.closeStart);
const collapse = (text: string): string => text.replace(/[\t\n\f\r ]+/g, ' ');

function readOpen(raw: string, pool: Pool): Open {
  TAG_NAME.lastIndex = 0;
  const name = TAG_NAME.exec(raw)?.[1];
  if (!name) ask();
  const attrs: Attribute[] = [];
  let at = name.length + 1;
  for (;;) {
    ATTRIBUTE.lastIndex = at;
    const match = ATTRIBUTE.exec(raw);
    if (!match) break;
    at = ATTRIBUTE.lastIndex;
    attrs.push(readAttribute(match[2]!, match[1]!, match[0].slice(match[1]!.length), match[3] ?? match[4] ?? match[5] ?? null, match[3] !== undefined ? '"' : match[4] !== undefined ? "'" : ''));
  }
  TAG_END.lastIndex = at;
  const end = TAG_END.exec(raw);
  if (!end) ask();
  const tag = name.toLowerCase();
  return {
    raw, name, tag, attrs, space: end[1]!, closed: end[2] === '/',
    twice: new Set(attrs.map((attr) => attr.key)).size !== attrs.length,
    same: pool.id('o', raw),
    canon: pool.id('O', `${tag}\n${attrs.map((attr) => attr.canon).sort().join('\n')}`),
  };
}

const STYLE = /^style(?:-hover|-focus|-focus-visible|-active)?$/;

function readAttribute(name: string, lead: string, raw: string, value: string | null, quote: string): Attribute {
  const key = name.toLowerCase();
  const attr: Attribute = { key, name, lead, raw, value, quote, canon: '' };
  let canon = value === null ? '' : `=${plainQuotes(value)}`;
  if (value !== null && STYLE.test(key)) {
    attr.style = readDeclarations(value);
    if (attr.style) canon = `=${attr.style.map((one) => `${one.name}:${one.value}`).join(';')}`;
  } else if (value !== null && key === 'class') {
    attr.words = value.includes('{{') ? null : value.split(/[\t\n\f\r ]+/).filter(Boolean);
    if (attr.words) canon = `=${[...new Set(attr.words)].sort().join(' ')}`;
  }
  attr.canon = `${name}${canon}`;
  return attr;
}

const QUOTE_NAMES: Record<string, string> = { quot: '"', '#34': '"', '#x22': '"', apos: "'", '#39': "'", '#x27': "'" };
const ENTITY = /&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/iy;

/** `&quot;` and `'` written as such: two spellings of one value. */
function plainQuotes(value: string): string {
  return value.includes('&') ? value.replace(/&(quot|#34|#x22|apos|#39|#x27);/gi, (_, name: string) => QUOTE_NAMES[name.toLowerCase()]!) : value;
}

/** The declarations of a `style` attribute, as written between its quotes. Null when they cannot be told apart for certain. */
function readDeclarations(value: string): Declaration[] | null {
  const out: Declaration[] = [];
  let quote = '';
  let depth = 0;
  let from = 0;
  const cut = (to: number): boolean => {
    const raw = value.slice(from, to).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
    from = to + 1;
    if (!raw) return true;
    const match = /^(-{0,2}[A-Za-z_][\w-]*)[\t\n\f\r ]*:([^]*)$/.exec(raw);
    if (!match) return false;
    const name = match[1]!.startsWith('--') ? match[1]! : match[1]!.toLowerCase();
    out.push({ name, value: collapse(plainQuotes(match[2]!)).trim(), raw });
    return true;
  };
  for (let i = 0; i < value.length; i++) {
    let char = value[i]!;
    const start = i;
    if (char === '&') {
      ENTITY.lastIndex = i;
      const entity = ENTITY.exec(value);
      if (entity) {
        i += entity[0].length - 1;
        char = QUOTE_NAMES[entity[1]!.toLowerCase()] ?? 'x';
      }
    }
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (char === '\\' || (char === '/' && value[i + 1] === '*')) return null;
    else if (char === '{' && value[i + 1] === '{') {
      i = value.indexOf('}}', i) + 1;
      if (!i) return null;
    } else if (char === '{' || char === '}') return null;
    else if (char === ';' && depth === 0 && !cut(start)) return null;
    if (depth < 0) return null;
  }
  if (quote || depth || !cut(value.length)) return null;
  return out;
}

// ---- pairing -------------------------------------------------------------------------------------------------------

/** What an element holds, for telling how alike two are: its attributes, properties, words, and those of what is in it. */
interface Bag {
  parts: Map<number, number>;
  weight: number;
  /** Its words alone. */
  words: Map<number, number>;
}

/** So much of a large element is looked at. */
const BAG_SIZE = 300;
/** Work one pairing may spend on comparing changed elements with each other. */
const PAIR_BUDGET = 10_000_000;

function bagOf(node: Node, pool: Pool): Bag {
  if (node.bag) return node.bag;
  const bag: Bag = { parts: new Map(), weight: 0, words: new Map() };
  let left = BAG_SIZE;
  const put = (text: string, weight: number): void => {
    const id = pool.id('b', text);
    bag.parts.set(id, (bag.parts.get(id) ?? 0) + weight);
    bag.weight += weight;
    left--;
  };
  const words = (text: string): void => {
    for (const { raw, weight } of wordsOf(text.slice(0, 4000))) {
      if (!weight) continue;
      put(raw, weight);
      const id = pool.id('b', raw);
      bag.words.set(id, (bag.words.get(id) ?? 0) + weight);
      if (left <= 0) return;
    }
  };
  const stack = [node];
  while (stack.length && left > 0) {
    const item = stack.pop()!;
    if (item.tag === '#text') words(sourceOf(item));
    if (!item.open) continue;
    if (item !== node) put(`<${item.tag}`, 1);
    for (const attr of item.open.attrs) {
      if (attr.style) for (const one of attr.style) put(`${one.name}:${one.value}`, 1);
      else if (attr.words) for (const word of attr.words) put(`.${word}`, 1);
      else put(attr.canon, attr.key === 'id' ? 2 : 1);
    }
    if (item.opaque) words(contentOf(item));
    for (let i = item.children.length - 1; i >= 0; i--) stack.push(item.children[i]!);
  }
  return (node.bag = bag);
}

const total = (bag: Map<number, number>): number => [...bag.values()].reduce((sum, weight) => sum + weight, 0);
function shared(a: Map<number, number>, b: Map<number, number>): number {
  const [small, large] = a.size > b.size ? [b, a] : [a, b];
  let sum = 0;
  for (const [part, weight] of small) sum += Math.min(weight, large.get(part) ?? 0);
  return sum;
}
/** 0: nothing in common, 1: all. */
const likeness = (a: Bag, b: Bag): number => (a.weight && b.weight ? (2 * shared(a.parts, b.parts)) / (a.weight + b.weight) : 0);

const attributeOf = (node: Node, key: string): string | undefined => node.open?.attrs.find((attr) => attr.key === key)?.value ?? undefined;
/** Names people and editors give elements. */
const LABELS = ['data-label', 'data-name', 'data-key'];

/** Which element of a side is which of the base's. */
interface Pairing {
  /** By {@link Node.index}. */
  ofBase: (Node | undefined)[];
  toBase: (Node | undefined)[];
  /** The side's elements that hold one the side took from another parent. */
  readonly taken: Uint8Array;
  /** Elements that only the place says are the same: nothing they said is left, in words or tag. Not paired yet. */
  maybe: [Node, Node][];
  /** Pairs one of those, and what is in it; false when it is paired already. */
  add(base: Node, side: Node): boolean;
}

/** The side's twin of a base element is at its place: in the twin of its parent. */
const isHere = (pairing: Pairing, base: Node): boolean => {
  const twin = pairing.ofBase[base.index];
  return twin !== undefined && pairing.toBase[twin.parent!.index] === base.parent;
};

/**
 * Pairs the elements of two versions. Equal subtrees come first, wherever they went; then the children of paired
 * parents, by id, by name and by likeness. A pair is made only when nothing else fits as well; an element left alone
 * counts as deleted on one side and new on the other, which is a question when the other side changed it.
 */
function pairUp(base: Doc, side: Doc, pool: Pool): Pairing {
  const ofBase = new Array<Node | undefined>(base.nodes.length).fill(undefined);
  const toBase = new Array<Node | undefined>(side.nodes.length).fill(undefined);
  let budget = PAIR_BUDGET;
  /** Those that only have the same place: see {@link Pairing.maybe}. */
  const maybe: [Node, Node][] = [];
  /** Elements of the base with two that may be them. */
  const doubtful = new Set<Node>();

  /** Elements whose subtree is there once, and large enough to be known again elsewhere. */
  const once = (doc: Doc): Map<number, Node | null> => {
    const found = new Map<number, Node | null>();
    for (const node of doc.nodes) if (node.open && node.end - node.start >= 20) found.set(node.canon, found.has(node.canon) ? null : node);
    return found;
  };
  const [onceBase, onceSide] = [once(base), once(side)];
  const twin = (node: Node, here: Map<number, Node | null>, there: Map<number, Node | null>): Node | null => (here.get(node.canon) === node && there.get(node.canon)) || null;

  /** Pairs two equal subtrees through. */
  const lock = (from: Node, to: Node): void => {
    const stack: [Node, Node][] = [[from, to]];
    for (let pair = stack.pop(); pair; pair = stack.pop()) {
      const [b, x] = pair;
      ofBase[b.index] = x;
      toBase[x.index] = b;
      for (let i = 0; i < b.children.length; i++) stack.push([b.children[i]!, x.children[i]!]);
    }
  };

  const pictures = new Set(base.nodes.filter((node) => PICTURE.tags.test(node.tag)).map((node) => attributeOf(node, 'src')));
  /** Another one for certain: it has another id, or none of the words and not its name, or another mark (`data-text`). */
  const isOther = (b: Node, x: Node): boolean => {
    if (differ(b, x)) return true;
    // Another picture of the base, or one with another description: not the same one with a new file.
    const [file, other] = [attributeOf(b, 'src'), attributeOf(x, 'src')];
    if (PICTURE.tags.test(b.tag) && file !== undefined && file !== other && ((other !== undefined && pictures.has(other)) || (attributeOf(b, 'alt') ?? '') !== (attributeOf(x, 'alt') ?? ''))) return true;
    const isNamed = LABELS.some((key) => attributeOf(b, key) !== undefined && attributeOf(b, key) !== attributeOf(x, key));
    if (!isNamed && marksOf(b) === marksOf(x)) return false;
    const [old, now] = [bagOf(b, pool).words, bagOf(x, pool).words];
    return total(old) > 0 && total(now) > 0 && shared(old, now) === 0;
  };

  const like = (a: Node, b: Node): number => {
    if (isOther(a, b)) return 0;
    const [one, other] = [bagOf(a, pool), bagOf(b, pool)];
    budget -= Math.min(one.parts.size, other.parts.size);
    return likeness(one, other);
  };

  /** One was wrapped in the other: what is inside fits better than the box. */
  const isWrapped = (b: Node, x: Node, score: number): boolean =>
    x.children.slice(0, 40).some((child) => child.tag === b.tag && like(b, child) > score)
    || b.children.slice(0, 40).some((child) => child.tag === x.tag && like(child, x) > score);

  visit(base.root, side.root);
  function visit(from: Node, to: Node): void {
    const queue: [Node, Node][] = [[from, to]];
    for (let pair = queue.pop(); pair; pair = queue.pop()) {
      const [b, x] = pair;
      if (b.canon === x.canon) {
        lock(b, x);
        continue;
      }
      ofBase[b.index] = x;
      toBase[x.index] = b;
      if (b.open && b.opaque) continue;
      let whole = true;
      for (const child of b.children) {
        const there = ofBase[child.index] ? null : twin(child, onceBase, onceSide);
        if (there && there.parent !== x && !toBase[there.index]) lock(child, there);
        if (ofBase[child.index]) whole = false;
      }
      for (const child of x.children) {
        const there = toBase[child.index] ? null : twin(child, onceSide, onceBase);
        if (there && there.parent !== b && !ofBase[there.index]) lock(there, child);
        if (toBase[child.index]) whole = false;
      }
      for (const found of (whole && byPlace(b.children, x.children)) || byLikeness(b.children, x.children)) queue.push(found);
    }
  }
  // What a deleted parent held may still be there as it was, or changed but with most of its words.
  for (const node of base.nodes) {
    if (node.parent && doubtful.has(node.parent)) doubtful.add(node);
    if (ofBase[node.index] || !node.open || doubtful.has(node)) continue;
    const there = twin(node, onceBase, onceSide);
    if (there && !toBase[there.index]) lock(node, there);
  }
  const lost = base.nodes.filter((node) => node.open && !ofBase[node.index] && !doubtful.has(node) && known(node));
  const fresh = side.nodes.filter((node) => node.open && !toBase[node.index] && known(node));
  if (lost.length * fresh.length <= 10_000) {
    for (const [b, x] of closest(lost, fresh, 0.6, 0.2)) if (sameWords(b, x) && !ofBase[b.index] && !toBase[x.index]) visit(b, x);
  }

  // A copy anywhere that fits as well as the one found: either may be the one that was there.
  const copies = new Map<string, Node[]>();
  const equal = new Set<number>();
  for (const node of side.nodes) {
    if (!node.open || toBase[node.index]) continue;
    equal.add(node.canon);
    const list = copies.get(node.tag);
    if (list) list.push(node);
    else copies.set(node.tag, [node]);
  }
  for (const b of base.nodes) {
    const x = ofBase[b.index];
    if (!x || !b.open || !copies.has(b.tag) || (attributeOf(b, 'id') !== undefined && attributeOf(b, 'id') === attributeOf(x, 'id'))) continue;
    if (equal.has(b.canon)) {
      release(b);
      continue;
    }
    if (b.canon === x.canon) continue;
    const fit = Math.max(like(b, x), holds(b, x));
    /** In the one found, with the start tag it had, and the one found has another: a group around it holds the same words. */
    const isAsWas = (y: Node): boolean => {
      if (!b.open!.attrs.length || y.open!.canon !== b.open!.canon || x.open!.canon === b.open!.canon) return false;
      let up = y.parent;
      while (up && up !== x) up = up.parent;
      return up === x;
    };
    /** The one found has none of the words, only the look: any other in that look may be it as well. */
    const isByLook = b.open.attrs.length > 0 && total(bagOf(b, pool).words) > 0 && shared(bagOf(b, pool).words, bagOf(x, pool).words) === 0;
    if (copies.get(b.tag)!.some((y) => budget <= 0 || (isByLook && y.open!.canon === b.open!.canon) || (like(b, y) >= 0.3 && (isAsWas(y) || Math.max(like(b, y), holds(b, y)) > fit - 0.15)))) release(b);
  }
  // The same the other way: of two equal ones of the base one is lost, and there is another one new beside the one left.
  const missing = new Set<number>();
  for (const node of base.nodes) if (node.open && !ofBase[node.index]) missing.add(node.canon);
  if (missing.size) {
    const added = new Set<string>();
    for (const node of side.nodes) if (node.open && !toBase[node.index]) added.add(`${node.parent!.index} ${node.tag}`);
    for (const b of base.nodes) {
      const x = ofBase[b.index];
      if (x && b.open && missing.has(b.canon) && added.has(`${x.parent!.index} ${b.tag}`)) release(b);
    }
  }
  /** Takes back what was found for an element and all in it. */
  function release(node: Node): void {
    const x = ofBase[node.index];
    if (x) {
      ofBase[node.index] = undefined;
      toBase[x.index] = undefined;
    }
    node.children.forEach(release);
  }

  /**
   * Those at least as alike as `least`, when no other is within `margin`: of one that has more in it than before, it
   * counts what it still holds. A copy beside its original fits as well as the original, whichever was changed more.
   */
  function closest(some: Node[], others: Node[], least: number, margin: number): [Node, Node][] {
    const [old, now] = [some.filter((node) => node.open), others.filter((node) => node.open)];
    if (old.length * now.length > 40_000) return [];
    const alike = old.map((b) => now.map((x) => (b.tag === x.tag && budget > 0 ? like(b, x) : 0)));
    if (budget <= 0) return [];
    const fits = old.map((b, i) => now.map((x, j) => (alike[i]![j]! < 0.3 ? alike[i]![j]! : Math.max(alike[i]![j]!, holds(b, x)))));
    return old.flatMap((b, i) => {
      const j = alike[i]!.indexOf(Math.max(...alike[i]!));
      const [score, fit] = [alike[i]?.[j] ?? 0, fits[i]?.[j] ?? 0];
      if (score < least || isWrapped(b, now[j]!, score)) return [];
      const alone = (list: number[], at: number, value: number): boolean => list.every((other, k) => k === at || other <= value - margin);
      return alone(alike[i]!, j, score) && alone(alike.map((row) => row[j]!), i, score) && alone(fits[i]!, j, fit) && alone(fits.map((row) => row[j]!), i, fit)
        ? [[b, now[j]!] as [Node, Node]] : [];
    });
  }

  /** Has enough words to be known by them. */
  function known(node: Node): boolean {
    return total(bagOf(node, pool).words) >= 6;
  }
  /** How much of an old element a new one still has. */
  function holds(b: Node, x: Node): number {
    const [old, now] = [bagOf(b, pool), bagOf(x, pool)];
    return old.weight ? shared(old.parts, now.parts) / old.weight : 0;
  }
  function sameWords(a: Node, b: Node): boolean {
    const [one, other] = [bagOf(a, pool).words, bagOf(b, pool).words];
    return 2 * shared(one, other) >= 0.6 * (total(one) + total(other));
  }

  /** Pairs children whose number and order did not change; null when something says they did. */
  function byPlace(old: Node[], now: Node[]): [Node, Node][] | null {
    if (old.length !== now.length || old.some((node, i) => node.tag !== now[i]!.tag)) return null;
    const pairs: [Node, Node][] = [];
    const changed: number[] = [];
    old.forEach((node, i) => (node.canon === now[i]!.canon ? pairs.push([node, now[i]!]) : changed.push(i)));
    if (!changed.length) return pairs;
    const cells = old[0]!.parent!.tag === 'tr';
    const before = new Set(old.map((node) => node.canon));
    const after = new Set(changed.map((i) => now[i]!.canon));
    if (changed.some((i) => old[i]!.open && (after.has(old[i]!.canon) || (!cells && before.has(now[i]!.canon))))) return null;
    if (changed.some((i) => old[i]!.tag === '#text' && after.has(old[i]!.canon))) return null;
    /** So changed that nothing but the place says it is the same one: at most three in a row, and not the whole list. */
    const weak = new Set<number>();
    const refused = new Set<number>();
    const tags = new Map<string, number>();
    for (const { tag } of old) tags.set(tag, (tags.get(tag) ?? 0) + 1);
    const reach = changed.length > 400 ? 4 : 20;
    changed.forEach((i, n) => {
      const [b, x] = [old[i]!, now[i]!];
      if (!b.open || cells) return;
      const score = like(b, x);
      let rival = 0;
      for (const j of changed.slice(Math.max(0, n - reach), n + reach + 1)) {
        if (j !== i && budget > 0 && old[j]!.tag === b.tag) rival = Math.max(rival, like(b, now[j]!), like(old[j]!, x));
      }
      if (rival > score + 0.1) refused.add(-1);
      const alone = tags.get(b.tag) === 1;
      if (score < (alone ? 0.1 : 0.25)) weak.add(i);
      if (isWrapped(b, x, score) || isOther(b, x)) {
        refused.add(i);
        return;
      }
      const isLong = score < 0.1 && Math.min(bagOf(b, pool).weight, bagOf(x, pool).weight) >= 16;
      if ((isLong && !(alone && b.open.attrs.length)) || (weak.has(i) && looksAlike(b, x) < 0.5)) {
        refused.add(i);
        maybe.push([b, x]);
      }
    });
    if (refused.has(-1) || budget < 0) return null;
    for (const from of weak) {
      if (weak.has(from - 1)) continue;
      let to = from + 1;
      while (weak.has(to)) to++;
      if (to - from > 3 || (to - from > 1 && to - from === old.length)) for (let i = from; i < to; i++) refused.add(i);
    }
    for (const i of changed) if (!refused.has(i)) pairs.push([old[i]!, now[i]!]);
    return pairs;
  }

  function byLikeness(old: Node[], now: Node[]): [Node, Node][] {
    const to = new Map<Node, Node>();
    const from = new Map<Node, Node>();
    const pair = (b: Node, x: Node): void => void (to.set(b, x), from.set(x, b));
    const left = (list: Node[], done: Map<Node, Node>, all: (Node | undefined)[]): Node[] => list.filter((node) => !done.has(node) && !all[node.index]);
    const groups = (key: (node: Node) => string | number | undefined): [Node[], Node[]][] => {
      const found = new Map<string | number, [Node[], Node[]]>();
      [left(old, to, ofBase), left(now, from, toBase)].forEach((list, i) => {
        for (const node of list) {
          const name = key(node);
          if (name === undefined) continue;
          const group = found.get(name) ?? [[], []];
          group[i as 0 | 1].push(node);
          found.set(name, group);
        }
      });
      return [...found.values()];
    };

    const equal = groups((node) => node.canon);
    for (const [b, x] of equal) if (b.length === 1 && x.length === 1) pair(b[0]!, x[0]!);
    for (const key of ['id', ...LABELS]) {
      for (const [b, x] of groups((node) => attributeOf(node, key) && `${node.tag} ${attributeOf(node, key)}`)) {
        if (b.length === 1 && x.length === 1 && like(b[0]!, x[0]!) >= 0.2) pair(b[0]!, x[0]!);
      }
    }

    // Equal ones, as many as before, that kept their place among the others.
    const [aroundOld, aroundNow] = [around(old, to), around(now, from)];
    /** One of several equal ones, and those of them that were paired by their turn alone. */
    const several = new Set<Node>();
    const byTurn = new Set<Node>();
    for (const [b, x] of equal) {
      if (b.length < 2) continue;
      for (const node of b) several.add(node);
      if (b.length !== x.length) continue;
      if (b.every((node, i) => sameNeighbors(aroundOld[node.at]!, aroundNow[x[i]!.at]!, to))) {
        b.forEach((node, i) => pair(node, x[i]!));
        for (const node of b) byTurn.add(node);
      }
    }

    // Those that are more alike than any other two.
    for (const [b, x] of closest(left(old, to, ofBase), left(now, from, toBase), 0.5, 0.15)) pair(b, x);

    // One of its kind left on each side between the same two neighbors.
    const [gapsOld, gapsNow] = [around(old, to), around(now, from)];
    const gap = (list: Node[], done: Map<Node, Node>, all: (Node | undefined)[], sides: Around[], base: boolean): Map<string, Node[]> => {
      const found = new Map<string, Node[]>();
      for (const node of left(list, done, all)) {
        const [before, after] = sides[node.at]!.map((other) => (other ? (base ? other : from.get(other)!).at : '-'));
        const name = `${before} ${after} ${node.tag}`;
        const list = found.get(name);
        if (list) list.push(node);
        else found.set(name, [node]);
      }
      return found;
    };
    const count = (list: Node[]): Map<string, number> => {
      const found = new Map<string, number>();
      for (const { tag } of list) found.set(tag, (found.get(tag) ?? 0) + 1);
      return found;
    };
    const [tagsOld, tagsNow] = [count(old), count(now)];
    const isOnly = (b: Node, x: Node): boolean => tagsOld.get(b.tag) === 1 && tagsNow.get(x.tag) === 1;
    const there = gap(now, from, toBase, gapsNow, false);
    for (const [name, list] of gap(old, to, ofBase, gapsOld, true)) {
      const other = there.get(name);
      if (list.length !== 1 || other?.length !== 1) continue;
      const [b, x] = [list[0]!, other[0]!];
      // One of several equal ones, between others of that sort: any of them may have moved instead.
      const sides = gapsOld[b.at]!.filter((one) => one !== undefined);
      if (several.has(b) && sides.length && sides.every((one) => byTurn.has(one))) continue;
      if (b.open) {
        const score = like(b, x);
        const look = b.open.attrs.length > 0 && b.open.canon === x.open!.canon;
        if (isWrapped(b, x, score) || isOther(b, x)) continue;
        if (score < 0.3 && !look) {
          if (isOnly(b, x)) maybe.push([b, x]);
          continue;
        }
      }
      pair(b, x);
    }

    // A changed copy right before an equal one: either may be the one that was there.
    for (const [b, x] of [...to]) {
      const before = now[x.at - 1];
      if (b.open && b.canon === x.canon && before && before.tag === b.tag && !from.has(before) && !toBase[before.index] && like(b, before) >= 0.6) {
        to.delete(b);
        from.delete(x);
        doubtful.add(b);
      }
    }
    return [...to];
  }

  let taken: Uint8Array | undefined;
  return {
    ofBase,
    toBase,
    maybe,
    get taken() {
      return (taken ??= takenFrom(base, side, ofBase));
    },
    add(b, x) {
      if (ofBase[b.index] || toBase[x.index] || ofBase[b.parent!.index] !== x.parent) return false;
      visit(b, x);
      taken = undefined;
      return true;
    },
  };
}

/** Elements of a side with one of the base in them that was in another one. */
function takenFrom(base: Doc, side: Doc, ofBase: (Node | undefined)[]): Uint8Array {
  const taken = new Uint8Array(side.nodes.length);
  for (const node of base.nodes) {
    if (!ofBase[node.index] || !node.parent || ofBase[node.parent.index] === ofBase[node.index]!.parent) continue;
    for (let up = ofBase[node.index]!.parent; up && !taken[up.index]; up = up.parent) taken[up.index] = 1;
  }
  return taken;
}

/**
 * Pairs those that only have the same place, when the other side's version of the element is like them: a joined file has
 * one side's words in the other side's look, and may have nothing left of the base. Says whether it paired any.
 */
function pairByOther(side: Pairing, others: Pairing[], pool: Pool): boolean {
  let any = false;
  for (const [b, x] of side.maybe) {
    const isLike = (y: Node | undefined): boolean => {
      if (!y) return false;
      const [one, other] = [bagOf(y, pool).words, bagOf(x, pool).words];
      if (y.content !== b.content && total(one) && 2 * shared(one, other) >= 0.8 * (total(one) + total(other))) return true;
      return y.open!.canon !== b.open!.canon && y.open!.attrs.length > 0 && looksAlike(y, x) >= 0.8;
    };
    if (others.every((other) => isLike(other.ofBase[b.index])) && side.add(b, x)) any = true;
  }
  return any;
}

/** The `data-` attributes without a value: they say what kind of thing an element is. */
function marksOf(node: Node): string {
  return (node.open?.attrs ?? []).filter((attr) => attr.key.startsWith('data-') && !attr.value).map((attr) => attr.key).sort().join(' ');
}

/** The old one has an id, and the new one has another or none: a copy loses its id, an element keeps it. */
function differ(old: Node, now: Node): boolean {
  const id = attributeOf(old, 'id');
  return id !== undefined && attributeOf(now, 'id') !== id;
}

type Around = [Node | undefined, Node | undefined];

/** The nearest paired sibling before and after each child. */
function around(list: Node[], paired: Map<Node, Node>): Around[] {
  const out: Around[] = list.map(() => [undefined, undefined]);
  let near: Node | undefined;
  for (let i = 0; i < list.length; i++) {
    out[i]![0] = near;
    if (paired.has(list[i]!)) near = list[i];
  }
  near = undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    out[i]![1] = near;
    if (paired.has(list[i]!)) near = list[i];
  }
  return out;
}

const sameNeighbors = (base: Around, side: Around, to: Map<Node, Node>): boolean =>
  base.every((node, i) => (node ? to.get(node) : undefined) === side[i]);

// ---- words and lines -----------------------------------------------------------------------------------------------

interface Word {
  raw: string;
  /** 2 for a word, 1 for a sign of a script written without spaces, 0 for space and marks. */
  weight: number;
}

const UNSPACED = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
const WORDS = new RegExp(`[${SPACE}]+|(?:\\{\\{[^{}]*\\}\\}|[^${SPACE}${UNSPACED}])+|[${UNSPACED}]`, 'gu');
const ONE_SIGN = new RegExp(`^[${UNSPACED}]$`, 'u');
const HAS_WORD = /[\p{L}\p{N}]/u;

function wordsOf(text: string): Word[] {
  return Array.from(text.matchAll(WORDS), ([raw]) => ({ raw, weight: ONE_SIGN.test(raw) ? 1 : HAS_WORD.test(raw) ? 2 : 0 }));
}

/** A text cut into parts that change one by one. */
interface Run {
  ids: number[];
  raw: string[];
  weight: number[];
}

/** `[from, to)` of the base became `[at, end)` of a side. */
interface Hunk {
  from: number;
  to: number;
  at: number;
  end: number;
}

/** The changes from one list to another (Myers). Too many of them, and they are one. */
function diff(a: number[], b: number[]): Hunk[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const [n, m] = [a.length - head - tail, b.length - head - tail];
  if (!n && !m) return [];
  const whole: Hunk[] = [{ from: head, to: head + n, at: head, end: head + m }];
  if (!n || !m) return whole;
  const most = Math.min(n + m, 1200);
  const reach = new Int32Array(2 * most + 3);
  const steps: Int32Array[] = [];
  let work = 3_000_000;
  for (let d = 0; d <= most; d++) {
    steps.push(reach.slice(most + 1 - d - 1, most + 1 + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && reach[most + 1 + k - 1]! < reach[most + 1 + k + 1]!);
      let x = down ? reach[most + 1 + k + 1]! : reach[most + 1 + k - 1]! + 1;
      while (x < n && x - k < m && a[head + x] === b[head + x - k]) {
        x++;
        work--;
      }
      reach[most + 1 + k] = x;
      if (x < n || x - k < m) continue;
      // Back from the end, one step at a time.
      const kept: [number, number, number][] = [];
      let [px, py] = [n, m];
      for (let e = d; e > 0; e--) {
        const row = steps[e]!;
        const at = (key: number): number => row[key + e + 1]!;
        const line = px - py;
        const fell = line === -e || (line !== e && at(line - 1) < at(line + 1));
        const before = fell ? line + 1 : line - 1;
        const [sx, sy] = [at(before), at(before) - before];
        const turn = fell ? sx : sx + 1;
        if (px > turn) kept.push([turn, turn - line, px - turn]);
        [px, py] = [sx, sy];
      }
      if (px > 0) kept.push([0, 0, px]);
      const out: Hunk[] = [];
      let [i, j] = [0, 0];
      for (const [ka, kb, length] of [...kept.reverse(), [n, m, 0] as const]) {
        if (ka > i || kb > j) out.push({ from: head + i, to: head + ka, at: head + j, end: head + kb });
        [i, j] = [ka + length, kb + length];
      }
      return out;
    }
    work -= d + 1;
    if (work < 0) break;
  }
  return whole;
}

/** A part of a joined run: `[0, i]` of the base, `[1, i]` of mine, `[2, i]` of the site's. */
type Part = [0 | 1 | 2, number];

interface JoinedRun {
  parts: { part: Part; raw: string }[];
  /** The base's parts in mine and in the site's; -1 for one that changed. */
  mine: Int32Array;
  site: Int32Array;
}

const smaller = (a: string, b: string): string => (a.length !== b.length ? (a.length < b.length ? a : b) : a < b ? a : b);

/** The value of the side that changed it; `both` when each changed it to another one. */
function choose<T>(base: T, mine: T, site: T, both: (mine: T, site: T) => T = ask): T {
  if (mine === base || mine === site) return site;
  return site === base ? mine : both(mine, site);
}

/**
 * Puts both sides' changes of a text into it. One side's changes with less than `near` between them are one change;
 * at least `apart` that nobody changed must lie between one side's change and the other's.
 */
function joinRuns(base: Run, mine: Run, site: Run, near: number, apart: number): JoinedRun {
  const [ofMine, ofSite] = [diff(base.ids, mine.ids), diff(base.ids, site.ids)];
  const name = (hunk: Hunk, side: Run): string => `${hunk.from} ${hunk.to} ${side.ids.slice(hunk.at, hunk.end).join()}`;
  const names = new Map(ofSite.map((hunk) => [name(hunk, site), hunk]));
  const agreed = ofMine.filter((hunk) => names.has(name(hunk, mine)));
  const shared = new Set(agreed.map((hunk) => name(hunk, mine)));
  /** What all parts before one count. */
  const totals = (run: Run): Float64Array => {
    const out = new Float64Array(run.weight.length + 1);
    run.weight.forEach((weight, i) => (out[i + 1] = out[i]! + weight));
    return out;
  };
  const upToIn = new Map([base, mine, site].map((run) => [run, totals(run)]));
  const sum = (run: Run, from: number, to: number): number => (to > from ? upToIn.get(run)![to]! - upToIn.get(run)![from]! : 0);
  const widen = (hunks: Hunk[], side: Run): Hunk[] => {
    const out: Hunk[] = [];
    for (const hunk of hunks) {
      const last = out[out.length - 1];
      if (last && sum(base, last.to, hunk.from) < near) [last.to, last.end] = [hunk.to, hunk.end];
      else out.push({ ...hunk });
    }
    const total = sum(base, 0, base.ids.length);
    const kept = total - out.reduce((gone, hunk) => gone + sum(base, hunk.from, hunk.to), 0);
    const rewritten = out.length > 0 && kept * 3 < Math.max(total, sum(side, 0, side.ids.length));
    return rewritten ? [{ from: 0, to: base.ids.length, at: 0, end: side.ids.length }] : out;
  };
  const own = (hunks: Hunk[], side: Run): Hunk[] => hunks.filter((hunk) => !shared.has(name(hunk, side)));
  let [left, right] = [own(ofMine, mine), own(ofSite, site)];
  // A word both took out from its place, and one put back with only tags between, went into an element or out of it.
  for (const gone of agreed) {
    const words = base.raw.slice(gone.from, gone.to).filter((raw) => SOLID.test(raw) && !raw.startsWith('<'));
    if (!words.length) continue;
    for (const [hunks, side] of [[left, mine], [right, site]] as const) {
      const isBack = (hunk: Hunk): boolean => side.raw.slice(hunk.at, hunk.end).some((raw) => SOLID.test(raw) && words.some((word) => word.includes(raw) || raw.includes(word)));
      // Only the changes next to it can have nothing between.
      let next = 0;
      for (let high = hunks.length; next < high; ) {
        const middle = (next + high) >> 1;
        if (hunks[middle]!.from < gone.to) next = middle + 1;
        else high = middle;
      }
      for (let i = next; i < hunks.length && sum(base, gone.to, hunks[i]!.from) === 0; i++) if (isBack(hunks[i]!)) ask();
      for (let i = next - 1; i >= 0 && sum(base, hunks[i]!.to, gone.from) === 0; i--) if (isBack(hunks[i]!)) ask();
    }
  }
  if (left.length && right.length) [left, right] = [widen(left, mine), widen(right, site)];
  const inside = (hunk: Hunk, wide: Hunk[]): boolean => wide.some((one) => one.at <= hunk.at && hunk.end <= one.end && one.from <= hunk.from && hunk.to <= one.to);
  const all: (Hunk & { by: 0 | 1 | 2 })[] = [
    ...left.map((hunk) => ({ ...hunk, by: 1 as const })),
    ...right.map((hunk) => ({ ...hunk, by: 2 as const })),
    ...agreed.filter((hunk) => !inside(hunk, left) && !inside(names.get(name(hunk, mine))!, right)).map((hunk) => ({ ...hunk, by: 0 as const })),
  ].sort((x, y) => x.from - y.from || x.to - y.to);
  let last: (typeof all)[number] | undefined;
  for (const hunk of all) {
    if (last && hunk.from < last.to) ask();
    if (!hunk.by) continue;
    if (last && last.by !== hunk.by && sum(base, last.to, hunk.from) < apart) ask();
    last = hunk;
  }

  /** The place each part of the base has in a side. */
  const kept = (hunks: Hunk[]): Int32Array => {
    const out = new Int32Array(base.ids.length).fill(-1);
    let [i, j] = [0, 0];
    for (const hunk of [...hunks, { from: base.ids.length, to: 0, at: 0, end: 0 }]) {
      while (i < hunk.from) out[i++] = j++;
      [i, j] = [hunk.to, hunk.end];
    }
    return out;
  };
  const [inMine, inSite] = [kept(ofMine), kept(ofSite)];
  const parts: JoinedRun['parts'] = [];
  let at = 0;
  const upTo = (to: number): void => {
    for (; at < to; at++) parts.push({ part: [0, at], raw: choose(base.raw[at]!, mine.raw[inMine[at]!]!, site.raw[inSite[at]!]!, smaller) });
  };
  for (const hunk of all) {
    upTo(hunk.from);
    const twin = hunk.by ? null : names.get(name(hunk, mine))!;
    for (let i = hunk.at; i < hunk.end; i++) {
      parts.push(hunk.by === 2 ? { part: [2, i], raw: site.raw[i]! } : { part: [1, i], raw: twin ? smaller(mine.raw[i]!, site.raw[twin.at + i - hunk.at]!) : mine.raw[i]! });
    }
    at = hunk.to;
  }
  upTo(base.ids.length);
  return { parts, mine: inMine, site: inSite };
}

function wordRun(text: string, pre: boolean, pool: Pool): Run {
  const run: Run = { ids: [], raw: [], weight: [] };
  for (const { raw, weight } of wordsOf(text)) {
    run.ids.push(pool.id('w', SOLID.test(raw) || pre ? raw : ' '));
    run.raw.push(raw);
    run.weight.push(weight);
  }
  return run;
}

const runOf = (text: Node, pool: Pool): Run => (text.run ??= wordRun(sourceOf(text), text.pre, pool));

/** Two words of one side's changes are one; one word nobody changed keeps the sides apart. */
const NEAR_WORDS = 4;
const APART_WORDS = 2;

function joinLines(base: string, mine: string, site: string, pool: Pool): { text: string; mine: string[]; site: string[] } {
  const run = (text: string): Run => {
    const raw = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    return { raw, ids: raw.map((line) => pool.id('l', line)), weight: raw.map((line) => (SOLID.test(line) ? 1 : 0)) };
  };
  const [b, m, s] = [run(base), run(mine), run(site)];
  const joined = joinRuns(b, m, s, 2, 3);
  const added = (from: 1 | 2): string[] => joined.parts.filter(({ part }) => part[0] === from).map(({ raw }) => raw);
  return { text: joined.parts.map(({ raw }) => raw).join(''), mine: added(1), site: added(2) };
}

// ---- lists ---------------------------------------------------------------------------------------------------------

/** An item of a joined list: one of the base's and the side that placed it, or a side's new one. */
type Item = { base: number; by: 'both' | 'mine' | 'site' } | { mine: number; site?: number } | { site: number; mine?: undefined };

interface ListRules {
  /** Whether mine's new item and the site's are the same one. */
  same(mine: number, site: number): boolean;
  /** Two new things at one place cannot stand side by side: words. */
  tight: boolean;
  /** A new item that goes last among those at one place. */
  last(side: 'mine' | 'site', at: number): boolean;
  /** Called when both sides put something at one place: swapping the sides gives another order. */
  beside?(): void;
}

/**
 * Joins two changed orders of a list of `count` items. A side's list names the base's items by number, and its own new
 * ones by `~number`. An item one side moved goes where it moved it; new ones stay between the neighbors they were put
 * between, the site's first when both sides put some at one place.
 */
function joinOrder(count: number, mine: number[], site: number[], rules: ListRules): Item[] {
  const present = (list: number[]): Uint8Array => {
    const out = new Uint8Array(count);
    for (const item of list) if (item >= 0) out[item] = 1;
    return out;
  };
  const [inMine, inSite] = [present(mine), present(site)];
  const [movedMine, movedSite] = [moved(mine, count), moved(site, count)];
  const [mayMine, maySite] = [mayBeMoved(mine, count), mayBeMoved(site, count)];
  for (let i = 0; i < count; i++) if ((inMine[i] && !inSite[i] && mayMine[i]) || (inSite[i] && !inMine[i] && maySite[i])) ask();
  const isFixed = (i: number): boolean => Boolean(inMine[i] && inSite[i] && !movedMine[i] && !movedSite[i]);

  /** What a side has between two items that stayed. `gone`: one the other side deleted or moved away. */
  interface Entry { item: number; gone: boolean }
  const [atMine, atSite] = [placesIn(mine, count), placesIn(site, count)];
  const turned = (x: number, y: number): boolean => atMine[x]! < atMine[y]! !== x < y || atSite[x]! < atSite[y]! !== x < y;
  const gaps = (list: number[], own: Uint8Array, other: Uint8Array): Entry[][] => {
    const out: Entry[][] = [[]];
    for (const item of list) {
      if (item >= 0 && isFixed(item)) out.push([]);
      else out[out.length - 1]!.push({ item, gone: item >= 0 && !(own[item] && other[item]) });
    }
    return out;
  };
  const [gapsMine, gapsSite] = [gaps(mine, movedMine, inSite), gaps(site, movedSite, inMine)];
  const fixed = mine.filter((item) => item >= 0 && isFixed(item));
  // A new one whose neighbors are both gone from there has no place.
  for (const [list, own, other] of [[mine, movedMine, inSite], [site, movedSite, inMine]] as const) {
    const isGone = (item: number | undefined): boolean => item !== undefined && item >= 0 && !(own[item] && other[item]) && !isFixed(item);
    for (let i = 0; i < list.length; i++) {
      if (list[i]! >= 0) continue;
      const before = list[i - 1];
      while (i + 1 < list.length && list[i + 1]! < 0) i++;
      if (isGone(before) && isGone(list[i + 1])) ask();
    }
  }

  const out: Item[] = [];
  const placed = new Uint8Array(count);
  const put = (item: Item): void => {
    if ('base' in item && placed[item.base]++) ask();
    out.push(item);
  };
  const one = (item: number, by: 'mine' | 'site'): Item => (item >= 0 ? { base: item, by } : by === 'mine' ? { mine: ~item } : { site: ~item });
  const where = (gap: Entry[]): 'none' | 'before' | 'after' | 'mixed' => {
    const marks = gap.map((entry) => entry.gone);
    if (!marks.includes(true)) return 'none';
    const [first, last] = [marks.indexOf(true), marks.lastIndexOf(true)];
    const real = gap.flatMap((entry, i) => (entry.gone ? [] : [i]));
    return real.every((i) => i < first) ? 'before' : real.every((i) => i > last) ? 'after' : 'mixed';
  };
  for (let g = 0; g < gapsMine.length; g++) {
    const [allMine, allSite] = [gapsMine[g]!, gapsSite[g]!];
    const [a, b] = [allMine, allSite].map((gap) => gap.filter((entry) => !entry.gone).map((entry) => entry.item)) as [number[], number[]];
    const equal = (i: number, j: number): boolean => (a[i]! >= 0 || b[j]! >= 0 ? a[i] === b[j] : rules.same(~a[i]!, ~b[j]!));
    const both = common(a.length, b.length, equal);
    let siteFirst = true;
    if (a.length && b.length && both.length < Math.min(a.length, b.length)) {
      const [byMine, bySite] = [where(allMine), where(allSite)];
      if (rules.tight || byMine === 'mixed' || bySite === 'mixed') ask();
      const votes = new Set([bySite === 'before' ? true : bySite === 'after' ? false : undefined, byMine === 'after' ? true : byMine === 'before' ? false : undefined]);
      // Two that both sides still have, one moved by each: the side that turned them round says which is first.
      for (const x of a) for (const y of b) if (x >= 0 && y >= 0 && x !== y) votes.add(turned(x, y) ? x < y : y < x);
      if (votes.has(true) && votes.has(false)) ask();
      siteFirst = !votes.has(false);
    }
    let [i, j] = [0, 0];
    for (const [x, y] of [...both, [a.length, b.length] as const]) {
      const fromMine = a.slice(i, x).map((item) => ({ item, by: 'mine' as const }));
      const fromSite = b.slice(j, y).map((item) => ({ item, by: 'site' as const }));
      const rest = siteFirst ? [...fromSite, ...fromMine] : [...fromMine, ...fromSite];
      const late = ({ item, by }: { item: number; by: 'mine' | 'site' }): boolean => item < 0 && rules.last(by, ~item);
      const mixed = fromMine.length > 0 && fromSite.length > 0;
      if (mixed) rules.beside?.();
      for (const { item, by } of mixed ? [...rest.filter((entry) => !late(entry)), ...rest.filter(late)] : rest) put(one(item, by));
      if (x < a.length && y < b.length) put(a[x]! >= 0 ? { base: a[x]!, by: 'both' } : { mine: ~a[x]!, site: ~b[y]! });
      [i, j] = [x + 1, y + 1];
    }
    if (g < fixed.length) put({ base: fixed[g]!, by: 'both' });
  }
  for (let i = 0; i < count; i++) if ((inMine[i] && inSite[i] ? 1 : 0) !== placed[i]) ask();
  keepsOrder(count, mine, site, out.flatMap((item) => ('base' in item ? [item.base] : [])), (i) => Boolean(movedMine[i] || movedSite[i]));
  return out;
}

/** Where each of the base's items is in a list. */
function placesIn(list: number[], count: number): Int32Array {
  const out = new Int32Array(count);
  list.forEach((item, i) => item >= 0 && (out[item] = i));
  return out;
}

/** Asks unless any two items are as the side has them that turned them round, for moves of both sides that cross. */
function keepsOrder(count: number, mine: number[], site: number[], joined: number[], isMoved: (item: number) => boolean): void {
  const crossed = joined.filter(isMoved);
  if (crossed.length * joined.length > 4_000_000) ask();
  const [x, y, now] = [placesIn(mine, count), placesIn(site, count), placesIn(joined, count)];
  for (const one of crossed) {
    for (const other of joined) {
      const was = one < other;
      const turned = x[one]! < x[other]! !== was || y[one]! < y[other]! !== was;
      if (one !== other && now[one]! < now[other]! !== (was !== turned)) ask();
    }
  }
}

/** The base's items a side moved: those outside the longest part of the list still in the base's order. */
function moved(list: number[], count: number): Uint8Array {
  const out = new Uint8Array(count);
  const items = list.filter((item) => item >= 0);
  if (items.every((item, i) => i === 0 || item > items[i - 1]!)) return out;
  const ends: number[] = [];
  const before = new Int32Array(items.length).fill(-1);
  items.forEach((item, i) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (items[ends[middle]!]! < item) low = middle + 1;
      else high = middle;
    }
    if (low > 0) before[i] = ends[low - 1]!;
    ends[low] = i;
  });
  for (const item of items) out[item] = 1;
  for (let i = ends[ends.length - 1]!; i >= 0; i = before[i]!) out[items[i]!] = 0;
  return out;
}

/** The base's items that a side moved when its moves are told in one way or another: of two that changed places, both. */
function mayBeMoved(list: number[], count: number): Uint8Array {
  const out = new Uint8Array(count);
  const items = list.filter((item) => item >= 0);
  if (items.every((item, i) => i === 0 || item > items[i - 1]!)) return out;
  /** How long the longest part in order is that ends with each one. */
  const lengths = (some: number[]): number[] => {
    const ends: number[] = [];
    return some.map((item) => {
      let [low, high] = [0, ends.length];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (ends[middle]! < item) low = middle + 1;
        else high = middle;
      }
      ends[low] = item;
      return low + 1;
    });
  };
  const up = lengths(items);
  const down = lengths(items.map((item) => -item).reverse()).reverse();
  const longest = up.reduce((most, one) => Math.max(most, one), 0);
  const at = new Map<number, number>();
  items.forEach((_, i) => up[i]! + down[i]! - 1 === longest && at.set(up[i]!, (at.get(up[i]!) ?? 0) + 1));
  items.forEach((item, i) => (out[item] = up[i]! + down[i]! - 1 === longest && at.get(up[i]!) === 1 ? 0 : 1));
  return out;
}

/** The longest list of equal items in both, as places in each. */
function common(n: number, m: number, equal: (i: number, j: number) => boolean): [number, number][] {
  if (!n || !m) return [];
  if (n * m > 40_000) ask();
  const best = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) best[i]![j] = equal(i, j) ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  }
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (equal(i, j) && best[i]![j] === best[i + 1]![j + 1]! + 1) out.push([i++, j++]);
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/** The order of a joined set of names: the base's, as the side that reordered it has it, then the new ones. */
function joinNames(base: string[], mine: string[], site: string[], kept: Set<string>): string[] {
  // One a side took out and that is still there, with what the other side put in it, is new as well.
  const known = new Set(base.filter((name) => mine.includes(name) && site.includes(name)));
  const old = (list: string[]): string[] => list.filter((name) => known.has(name) && kept.has(name));
  const fresh = (list: string[]): string[] => list.filter((name) => !known.has(name) && kept.has(name));
  const order = choose(old(base).join('\n'), old(mine).join('\n'), old(site).join('\n'), () => old(base).join('\n'));
  const [a, b] = [fresh(mine), fresh(site)];
  const inside = (small: string[], large: string[]): boolean => {
    let i = 0;
    for (const name of large) if (name === small[i]) i++;
    return i === small.length;
  };
  const [first, second] = inside(a, b) ? [b, a] : inside(b, a) ? [a, b] : a.join('\n') < b.join('\n') ? [a, b] : [b, a];
  return [...(order ? order.split('\n') : []), ...first, ...second.filter((name) => !first.includes(name))];
}

// ---- style ---------------------------------------------------------------------------------------------------------

const SIDES = ['top', 'right', 'bottom', 'left'];
/** Shorthands whose name does not begin the names of what they set. */
const SETS: Record<string, string[]> = {
  gap: ['row-gap', 'column-gap'], 'grid-gap': ['row-gap', 'column-gap'], 'grid-row-gap': ['row-gap'], 'grid-column-gap': ['column-gap'],
  'flex-flow': ['flex-direction', 'flex-wrap'], columns: ['column-width', 'column-count'], font: ['font', 'line-height'],
  'place-items': ['align-items', 'justify-items'], 'place-content': ['align-content', 'justify-content'], 'place-self': ['align-self', 'justify-self'],
  'grid-area': ['grid-row', 'grid-column', 'grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end'],
  // One side that set `left` and one that set `right` would stretch the element.
  left: ['left', 'x'], right: ['right', 'x'], top: ['top', 'y'], bottom: ['bottom', 'y'],
};
/** Names that begin with another property's name and are not set by it. */
const APART = /^(?:flex-(?:direction|wrap)|border-(?:radius|collapse|spacing|(?:top|bottom|start|end)-(?:left|right|start|end)-radius)|overflow-(?:wrap|anchor)|transform-(?:origin|box|style))$/;

function setBy(name: string): string[] {
  if (/^inset(?:-|$)/.test(name)) return [...SIDES, 'x', 'y'];
  const box = /^(margin|padding|scroll-margin|scroll-padding)(?:-(top|right|bottom|left))?/.exec(name);
  if (box) return (box[2] ? [box[2]] : SIDES).map((side) => `${box[1]}-${side}`);
  if (/^border(?:-|$)/.test(name) && !/radius|collapse|spacing/.test(name)) {
    const side = SIDES.filter((one) => name.includes(`-${one}`));
    const what = ['color', 'width', 'style', 'image'].filter((one) => name.includes(`-${one}`));
    return (side.length ? side : SIDES).flatMap((one) => (what.length ? what : ['color', 'width', 'style', 'image']).map((two) => `border ${one} ${two}`));
  }
  if (/^border-.*radius$/.test(name)) return /^border-(?:top|bottom)-(?:left|right)-radius$/.test(name) ? [name] : ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map((one) => `border-${one}-radius`);
  return SETS[name] ?? [name];
}

/** Whether one property changes what the other says. */
function touch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.startsWith('--') || b.startsWith('--')) return false;
  const [one, other] = [a, b].map((name) => name.replace(/^-(?:webkit|moz|ms|o)-/, '')) as [string, string];
  if (one === other || one === 'all' || other === 'all') return true;
  const set = new Set(setBy(one));
  if (setBy(other).some((name) => set.has(name))) return true;
  if (/^border/.test(one) && /^border/.test(other)) return false;
  return (one.startsWith(`${other}-`) && !APART.test(one)) || (other.startsWith(`${one}-`) && !APART.test(other));
}

/** Joins two changed lists of declarations; the text between them is taken from the side that wrote it anew. */
function joinDeclarations(base: Attribute | undefined, mine: Attribute | undefined, site: Attribute | undefined): string {
  const lists = [base, mine, site].map((attr) => (attr ? attr.style : [])) as (Declaration[] | null)[];
  if (lists.some((list) => !list || new Set(list.map((one) => one.name)).size !== list.length || list.length > 150)) ask();
  const [b, m, s] = lists as [Declaration[], Declaration[], Declaration[]];
  const [ofBase, ofMine, ofSite] = [b, m, s].map((list) => new Map(list.map((one) => [one.name, one]))) as [Map<string, Declaration>, Map<string, Declaration>, Map<string, Declaration>];
  const kept = new Map<string, string>();
  const [byMine, bySite]: [string[], string[]] = [[], []];
  for (const name of new Set([...ofBase.keys(), ...ofMine.keys(), ...ofSite.keys()])) {
    const [was, a, c] = [ofBase.get(name), ofMine.get(name), ofSite.get(name)];
    const value = choose(was?.value, a?.value, c?.value);
    if (a?.value !== c?.value) (a?.value === was?.value ? bySite : byMine).push(name);
    if (value === undefined) continue;
    const spelled = [was, a, c].filter((one) => one?.value === value).map((one) => one!.raw);
    kept.set(name, was?.value === value && a && c ? choose(was.raw, a.raw, c.raw, smaller) : [a, c].filter((one) => one?.value === value).map((one) => one!.raw).reduce(smaller, spelled.at(-1)!));
  }
  if (byMine.some((name) => bySite.some((other) => touch(name, other)))) ask();
  const names = joinNames(b.map((one) => one.name), m.map((one) => one.name), s.map((one) => one.name), new Set(kept.keys()));
  // A property and a shorthand of it: the later one counts, so they stay in the order each side has them.
  for (const list of [m, s]) {
    const at = new Map(list.map((one, i) => [one.name, i]));
    names.forEach((name, i) => {
      for (const later of names.slice(i + 1)) if (at.has(name) && at.has(later) && at.get(name)! > at.get(later)! && touch(name, later)) ask();
    });
  }
  if (!names.length) return '';
  const between = (attr: Attribute | undefined, list: Declaration[]): string => {
    if (!attr || list.length < 2) return '';
    const second = attr.value!.indexOf(list[1]!.raw, attr.value!.indexOf(list[0]!.raw) + list[0]!.raw.length);
    const text = attr.value!.slice(attr.value!.indexOf(list[0]!.raw) + list[0]!.raw.length, second);
    return /^[\t\n\f\r ]*;[\t\n\f\r ]*$/.test(text) ? text : '';
  };
  const ends = (attr: Attribute | undefined): string => (/;[\t\n\f\r ]*$/.test(attr?.value ?? '') ? ';' : '');
  const [x, y, z] = [between(base, b), between(mine, m), between(site, s)];
  const joint = choose(x, y || x, z || x, smaller) || ';';
  return names.map((name) => kept.get(name)!).join(joint) + choose(ends(base), ends(mine), ends(site), smaller);
}

/** Joins two changed sets of class names. */
function joinClasses(base: Attribute | undefined, mine: Attribute | undefined, site: Attribute | undefined): string {
  const lists = [base, mine, site].map((attr) => (attr ? attr.words : [])) as (string[] | null | undefined)[];
  if (lists.some((list) => !list)) ask();
  const [b, m, s] = lists.map((list) => [...new Set(list)]) as [string[], string[], string[]];
  const added = (list: string[]): string => list.filter((word) => !b.includes(word)).sort().join(' ');
  // Both put another name in the place of one: it can only have one.
  if (b.some((word) => !m.includes(word) && !s.includes(word)) && added(m) && added(s) && added(m) !== added(s)) ask();
  const kept = new Set([...b, ...m, ...s].filter((word) => (b.includes(word) ? m.includes(word) && s.includes(word) : true)));
  return joinNames(b, m, s, kept).join(' ');
}

interface Rule {
  lead: string;
  raw: string;
  /** What it is for: its selector, or its whole text. */
  key: string;
  selectors: string[];
  /** The rules inside an `@media` and its like. */
  inside: { head: string; body: string; foot: string } | null;
}

/** Cuts a style sheet into its rules; null when it is not certain where one ends. */
function readRules(css: string): { rules: Rule[]; tail: string } | null {
  const rules: Rule[] = [];
  let at = 0;
  /** From `from` to the first of `stops` outside strings, comments and brackets. */
  const until = (from: number, stops: string): number => {
    let depth = 0;
    for (let i = from; i < css.length; i++) {
      const char = css[i]!;
      if (char === '\\') i++;
      else if (char === '"' || char === "'") {
        for (i++; css[i] !== char; i++) {
          if (i >= css.length || css[i] === '\n') return -1;
          if (css[i] === '\\') i++;
        }
      } else if (char === '/' && css[i + 1] === '*') {
        i = css.indexOf('*/', i + 2) + 1;
        if (!i) return -1;
      } else if (depth === 0 && stops.includes(char)) return i;
      else if (char === '(' || char === '[' || char === '{') depth++;
      else if (char === ')' || char === ']' || char === '}') if (--depth < 0) return -1;
    }
    return -1;
  };
  for (;;) {
    const start = at;
    while (at < css.length && !SOLID.test(css[at]!)) at++;
    const lead = css.slice(start, at);
    if (at === css.length) return { rules, tail: lead };
    const from = at;
    let key: string;
    let inside: Rule['inside'] = null;
    if (css.startsWith('/*', at)) {
      at = css.indexOf('*/', at + 2) + 2;
      if (at < 2) return null;
      key = css.slice(from, at);
    } else {
      if (css.startsWith('<!--', at) || css.startsWith('-->', at)) return null;
      const stop = until(at, '{;');
      if (stop < 0) return null;
      if (css[stop] === ';') {
        if (css[from] !== '@') return null;
        at = stop + 1;
        key = collapse(css.slice(from, at));
      } else {
        const end = until(stop + 1, '}');
        if (end < 0) return null;
        at = end + 1;
        key = collapse(css.slice(from, stop)).trim();
        if (/^@(?:media|supports|layer|container|scope)\b/i.test(key)) inside = { head: css.slice(from, stop + 1), body: css.slice(stop + 1, end), foot: '}' };
      }
    }
    rules.push({ lead, raw: css.slice(from, at), key, selectors: key.startsWith('/*') ? [] : key.split(',').map((one) => one.trim()), inside });
  }
}

/** Joins a style sheet rule by rule. */
function joinSheet(base: string, mine: string, site: string): string {
  if (mine === base || site === base || mine === site) return choose(base, mine, site);
  const [b, m, s] = [readRules(base), readRules(mine), readRules(site)];
  if (!b || !m || !s) ask();
  /** The base's rule for each of a side's: by its selector, by its turn when there are as many with it as before. */
  const pairs = (side: Rule[]): number[] => {
    const places = (list: Rule[]): Map<string, number[]> => {
      const out = new Map<string, number[]>();
      list.forEach((rule, i) => (out.get(rule.key)?.push(i) ?? out.set(rule.key, [i])));
      return out;
    };
    const old = places(b.rules);
    const out = side.map((_, i) => ~i);
    for (const [key, now] of places(side)) if (old.get(key)?.length === now.length) now.forEach((i, n) => (out[i] = old.get(key)![n]!));
    return out;
  };
  const [ofMine, ofSite] = [pairs(m.rules), pairs(s.rules)];
  const ruleOf = (list: number[], side: Rule[]): Map<number, Rule> => new Map(side.map((rule, i) => [list[i]!, rule]));
  const [inMine, inSite] = [ruleOf(ofMine, m.rules), ruleOf(ofSite, s.rules)];
  /** The selectors of what a side added, changed or removed. */
  const changed = (rules: Map<number, Rule>): Set<string> => new Set([
    ...[...rules].flatMap(([i, rule]) => (i < 0 || (b.rules[i]!.raw !== rule.raw && collapse(b.rules[i]!.raw) !== collapse(rule.raw)) ? rule.selectors : [])),
    ...b.rules.flatMap((rule, i) => (rules.has(i) ? [] : rule.selectors)),
  ]);
  const fresh = (list: number[], side: Rule[]): Rule[] => side.filter((_, i) => list[i]! < 0);
  const [freshMine, freshSite] = [fresh(ofMine, m.rules), fresh(ofSite, s.rules)];
  const [rawMine, rawSite] = [freshMine, freshSite].map((list) => new Set(list.map((rule) => rule.raw))) as [Set<string>, Set<string>];
  const [byMine, bySite] = [changed(inMine), changed(inSite)];
  if (freshMine.some((rule) => !rawSite.has(rule.raw) && rule.selectors.some((one) => bySite.has(one)))) ask();
  if (freshSite.some((rule) => !rawMine.has(rule.raw) && rule.selectors.some((one) => byMine.has(one)))) ask();
  const order = joinOrder(b.rules.length, ofMine, ofSite, { same: (i, j) => m.rules[i]!.raw === s.rules[j]!.raw, tight: false, last: () => false });
  b.rules.forEach((rule, i) => {
    const [x, y] = [inMine.get(i), inSite.get(i)];
    if (Boolean(x) !== Boolean(y) && collapse((x ?? y)!.raw) !== collapse(rule.raw)) ask();
  });
  return order.map((item) => {
    if (!('base' in item)) return item.mine !== undefined ? m.rules[item.mine]!.lead + m.rules[item.mine]!.raw : s.rules[item.site!]!.lead + s.rules[item.site!]!.raw;
    const [was, x, y] = [b.rules[item.base]!, inMine.get(item.base)!, inSite.get(item.base)!];
    const lead = item.by === 'mine' ? x.lead : item.by === 'site' ? y.lead : choose(was.lead, x.lead, y.lead, smaller);
    if (was.inside && x.inside && y.inside && x.raw !== was.raw && y.raw !== was.raw && x.raw !== y.raw) {
      return lead + choose(was.inside.head, x.inside.head, y.inside.head) + joinSheet(was.inside.body, x.inside.body, y.inside.body) + was.inside.foot;
    }
    return lead + choose(was.raw, x.raw, y.raw);
  }).join('') + choose(b.tail, m.tail, s.tail, smaller);
}

// ---- joining -------------------------------------------------------------------------------------------------------

/** Markup inside a line of text. */
const IN_LINE = new Set('a abbr b bdi bdo br cite code data del dfn em font i ins kbd label mark q s samp small span strike strong sub sup time tt u var wbr'.split(' '));
/** There is one of these in its parent. */
const SINGLE = new Set(['html', 'head', 'body', 'title', 'main', 'x-dc', 'helmet', 'aside', 'thead', 'tfoot', 'caption', 'colgroup', 'figcaption', 'legend', 'summary']);

/** Attributes that say one thing together: two sides that each changed some of them would say what neither did. */
const PICTURE = { tags: /^(?:img|image|video|audio|source|picture)$/, keys: /^(?:src|srcset|sizes|poster|alt|href|xlink:href|data-(?:alt|crop|video).*)$/ };
const TOGETHER: { tags: RegExp; keys: RegExp }[] = [
  PICTURE,
  { tags: /^(?:x-connector|line)$/, keys: /^(?:from|to|bend|x1|y1|x2|y2)$/ },
  { tags: /^input$/, keys: /^(?:type|value|min|max|step|checked)$/ },
  { tags: /./, keys: /^data-transition/ },
];
/** Which click plays an element's build: numbers shared by the whole slide. */
const STEPS = /^data-(?:build-in|build-out|timing|fragment-index)$/;
/** Lists with an entry for each line of the element's text. */
const PER_LINE = /^data-(?:lines|space)$/;

class Joiner {
  /** Both sides put something at one place: the result depends on which side is which. */
  isEitherWay = false;
  private counted = 0;
  private readonly pool: Pool;
  private readonly base: Doc;
  private readonly mine: Doc;
  private readonly site: Doc;
  private readonly ofMine: Pairing;
  private readonly ofSite: Pairing;

  constructor(pool: Pool, base: Doc, mine: Doc, site: Doc, ofMine: Pairing, ofSite: Pairing) {
    this.pool = pool;
    this.base = base;
    this.mine = mine;
    this.site = site;
    this.ofMine = ofMine;
    this.ofSite = ofSite;
  }

  run(): string {
    const { base, mine, site } = this;
    if (mine.kind !== site.kind) ask();
    if (mine.kind !== 'board') {
      const scripts = (doc: Doc): string => doc.nodes.filter((node) => node.tag === 'script').map((node) => node.same).join();
      choose(scripts(base), scripts(mine), scripts(site));
    }
    // A slide saved flat follows no class: what the other side wrote with classes would lose its look.
    const flat = (doc: Doc): boolean => doc.root.children.some((node) => node.open?.attrs.some((attr) => attr.key === 'data-flat'));
    if (flat(mine) !== flat(site)) ask();
    // Each click plays what has its number: two sides that both changed that would make an order nobody chose.
    const [stepsMine, stepsSite] = [steps(mine, this.ofMine), steps(site, this.ofSite)];
    if ([...stepsMine].some((one) => !stepsSite.has(one)) && [...stepsSite].some((one) => !stepsMine.has(one))) ask();
    const text = this.join(base.root, mine.root, site.root);
    this.goneTwice();
    return text;
  }

  /** The two sides' versions of one element, joined. */
  private join(b: Node, m: Node, s: Node): string {
    if (m.same === s.same) return sourceOf(m);
    if (m.same === b.same && !this.ofSite.taken[s.index]) return sourceOf(s);
    if (s.same === b.same && !this.ofMine.taken[m.index]) return sourceOf(m);
    if (b.tag === '#text') return this.joinText(b, m, s);
    if (b.tag === '#note') return choose(sourceOf(b), sourceOf(m), sourceOf(s));
    this.belongs(b, m, s);
    const open = b.open ? this.joinOpen(b, m, s) : '';
    const close = choose(...([b, m, s].map((node) => node.doc.source.slice(node.closeStart, node.end)) as [string, string, string]), smaller);
    if (!b.opaque) return open + this.joinContent(b, m, s) + close;
    const [was, x, y] = [contentOf(b), contentOf(m), contentOf(s)];
    if (x === was || y === was || x === y) return open + choose(was, x, y) + close;
    if (b.tag === 'style') return open + joinSheet(was, x, y) + close;
    return open + (isLogic(b) && isLogic(m) && isLogic(s) ? this.joinScript(was, x, y) : ask()) + close;
  }

  private joinText(b: Node, m: Node, s: Node): string {
    return joinRuns(runOf(b, this.pool), runOf(m, this.pool), runOf(s, this.pool), NEAR_WORDS, APART_WORDS).parts.map(({ raw }) => raw).join('');
  }

  private joinScript(base: string, mine: string, site: string): string {
    const { text, mine: byMine, site: bySite } = joinLines(base, mine, site, this.pool);
    // The same name written by both at two places, or a script that no longer reads.
    const names = (lines: string[]): Set<string> => new Set(lines.flatMap((line) => {
      const name = /^\s*(?:(?:static|async|get|set|const|let|var|function|class)\s+)*([A-Za-z_$][\w$]*)\s*(?:[(=:,]|$)/.exec(line)?.[1];
      return name && !/^(?:if|for|while|switch|return|else|this|catch|super|case|default|new|await)$/.test(name) ? [name] : [];
    }));
    const other = names(bySite);
    if ([...names(byMine)].some((name) => other.has(name))) ask();
    if (![mine, site, text].every(compiles)) ask();
    return text;
  }

  /** Changes that are each fine but not together. */
  private belongs(b: Node, m: Node, s: Node): void {
    const [byMine, bySite] = [changedKeys(b, m), changedKeys(b, s)];
    const [insideMine, insideSite] = [m.inner !== b.inner, s.inner !== b.inner];
    const against = (keys: RegExp): boolean => (insideSite && byMine.some((key) => keys.test(key))) || (insideMine && bySite.some((key) => keys.test(key)));
    if (against(PER_LINE) && m.inner !== s.inner) ask();
    // A drawing on another scale.
    if (b.tag === 'svg' && against(/^viewbox$/)) ask();
    if (b.tag === 'table' && ((insideSite && this.columnsChanged(b, m, this.ofMine)) || (insideMine && this.columnsChanged(b, s, this.ofSite))) && m.inner !== s.inner) ask();
  }

  /** Whether a side changed what the columns of a table are: the other side's rows and cells would stand in the wrong ones. */
  private columnsChanged(table: Node, now: Node, side: Pairing): boolean {
    const shape = (row: Node): string => row.children.map((cell) => `${cell.tag[0]}${attributeOf(cell, 'colspan') ?? 1}x${attributeOf(cell, 'rowspan') ?? 1}`).join().replace(/h/g, 'd');
    const known = new Set(rowsOf(table).map(shape));
    if (rowsOf(now).some((row) => !known.has(shape(row)))) return true;
    return rowsOf(table).some((row) => row.children.some((cell) => {
      const twin = side.ofBase[cell.index];
      return twin && twin.at !== cell.at;
    }));
  }

  private joinOpen(b: Node, m: Node, s: Node): string {
    const [was, x, y] = [b.open!, m.open!, s.open!];
    if (x.same === was.same || y.same === was.same || x.same === y.same) return choose(was.raw, x.raw, y.raw);
    if (was.twice || x.twice || y.twice || x.closed !== y.closed) ask();
    const [byMine, bySite] = [changedKeys(b, m), changedKeys(b, s)];
    const find = (open: Open, key: string): Attribute | undefined => open.attrs.find((attr) => attr.key === key);
    for (const { tags, keys } of TOGETHER) {
      if (!tags.test(b.tag)) continue;
      const said = (open: Open): string => open.attrs.filter((attr) => keys.test(attr.key)).map((attr) => attr.canon).sort().join('\n');
      choose(said(was), said(x), said(y));
    }
    if (PICTURE.tags.test(b.tag)) {
      // The part of a picture its box shows goes with the picture.
      const { keys } = PICTURE;
      const fit = (open: Open): string => find(open, 'style')?.style?.filter((one) => one.name.startsWith('object-')).map((one) => `${one.name}:${one.value}`).sort().join() ?? '';
      if ((byMine.some((key) => keys.test(key)) && fit(y) !== fit(was) && fit(x) !== fit(y)) || (bySite.some((key) => keys.test(key)) && fit(x) !== fit(was) && fit(x) !== fit(y))) ask();
    }
    const kept = new Map<string, { lead: string; raw: string }>();
    for (const key of new Set([...was.attrs, ...x.attrs, ...y.attrs].map((attr) => attr.key))) {
      const [o, a, c] = [find(was, key), find(x, key), find(y, key)];
      if (!a && !c) continue;
      const lead = o && a && c ? choose(o.lead, a.lead, c.lead, smaller) : a && c ? smaller(a.lead, c.lead) : (a ?? c)!.lead;
      if (a?.canon === o?.canon || c?.canon === o?.canon || a?.canon === c?.canon) {
        const canon = choose(o?.canon, a?.canon, c?.canon);
        if (canon === undefined) continue;
        const raw = o?.canon === canon && a && c ? choose(o.raw, a.raw, c.raw, smaller) : [a, c].flatMap((attr) => (attr?.canon === canon ? [attr.raw] : [])).reduce(smaller);
        kept.set(key, { lead, raw });
        continue;
      }
      const text = STYLE.test(key) ? joinDeclarations(o, a, c) : key === 'class' ? joinClasses(o, a, c) : ask();
      if (!text) continue;
      const quote = choose(o?.quote || '"', a?.quote || '"', c?.quote || '"', smaller);
      kept.set(key, { lead, raw: `${(a ?? c)!.name}=${quote}${text.replaceAll(quote, quote === '"' ? '&quot;' : '&#39;')}${quote}` });
    }
    const keys = (open: Open): string[] => open.attrs.map((attr) => attr.key);
    const names = joinNames(keys(was), keys(x), keys(y), new Set(kept.keys()));
    return `<${choose(was.name, x.name, y.name, smaller)}${names.map((key) => kept.get(key)!.lead + kept.get(key)!.raw).join('')}${choose(was.space, x.space, y.space, smaller)}${x.closed ? '/' : ''}>`;
  }

  private joinContent(b: Node, m: Node, s: Node): string {
    if (m.content === b.content && !this.ofSite.taken[s.index]) return contentOf(s);
    if (s.content === b.content && !this.ofMine.taken[m.index]) return contentOf(m);
    try {
      return this.joinList(b, m, s);
    } catch (error) {
      if (error !== ASK || !this.isPhrase(b, m, s)) throw error;
      return this.joinPhrase(b, m, s);
    }
  }

  private joinList(b: Node, m: Node, s: Node): string {
    const { ofMine, ofSite } = this;
    if (this.isMixed(b, m, s)) ask();
    const list = (side: Pairing, parent: Node): number[] => parent.children.map((child, i) => {
      const twin = side.toBase[child.index];
      return twin?.parent === b ? twin.at : ~i;
    });
    const [mine, site] = [list(ofMine, m), list(ofSite, s)];
    for (const child of b.children) {
      const [x, y] = [ofMine.ofBase[child.index], ofSite.ofBase[child.index]];
      const [hereMine, hereSite] = [x?.parent === m, y?.parent === s];
      if (hereSite && !hereMine && !x && !untouched(child, y!, ofSite, ofMine)) ask();
      if (hereMine && !hereSite && !y && !untouched(child, x!, ofMine, ofSite)) ask();
    }
    const order = joinOrder(b.children.length, mine, site, {
      same: (i, j) => this.isSameNew(m.children[i]!, s.children[j]!),
      tight: [b, m, s].some((node) => node.children.some((child) => child.tag === '#text')),
      last: (side, i) => (side === 'mine' ? m : s).children[i]!.tag === 'aside',
      beside: () => (this.isEitherWay = true),
    });
    const space = (was: string, x: string, y: string): string => choose(was, x, y, (one, other) => (b.pre || !one !== !other ? ask() : smaller(one, other)));
    const singles = new Map<string, number>();
    let out = '';
    for (const item of order) {
      let node: Node;
      if ('base' in item) {
        const child = b.children[item.base]!;
        const [x, y] = [ofMine.ofBase[child.index]!, ofSite.ofBase[child.index]!];
        node = x;
        out += (item.by === 'mine' ? x.lead : item.by === 'site' ? y.lead : space(child.lead, x.lead, y.lead)) + this.join(child, x, y);
      } else if (item.mine !== undefined && item.site !== undefined) {
        node = m.children[item.mine]!;
        out += space('', node.lead, s.children[item.site]!.lead) + this.joinNew(node, s.children[item.site]!);
      } else {
        const own = item.mine !== undefined;
        node = own ? m.children[item.mine!]! : s.children[item.site!]!;
        out += node.lead + this.place(node, own);
      }
      if (SINGLE.has(node.tag)) singles.set(node.tag, (singles.get(node.tag) ?? 0) + 1);
    }
    for (const [tag, count] of singles) {
      if (count > Math.max(1, ...[m, s].map((parent) => parent.children.filter((child) => child.tag === tag).length))) ask();
    }
    return out + space(b.tail, m.tail, s.tail);
  }

  /**
   * Whether one side moved words between the bare text of an element and the elements in it, as bold does, and the other
   * side changed words there too. A list of children does not tell that a word one side made bold is the word the other
   * side deleted.
   */
  private isMixed(b: Node, m: Node, s: Node): boolean {
    const children = [b, m, s].flatMap((node) => node.children);
    if (!children.some((child) => child.tag === '#text') || !children.some((child) => child.tag !== '#text')) return false;
    const [was, mine, site] = [b, m, s].map((node) => this.wordsIn(node)) as [Words, Words, Words];
    const all = new Set([was, mine, site].flatMap(({ bare, inside }) => [...bare.keys(), ...inside.keys()]));
    const more = (now: Map<number, number>, old: Map<number, number>, word: number): number => (now.get(word) ?? 0) - (old.get(word) ?? 0);
    const isChanged = (side: Words): boolean => [...all].some((word) => more(side.bare, was.bare, word) || more(side.inside, was.inside, word));
    const raw = new Map([was, mine, site].flatMap((side) => [...side.raw]));
    // A part of a word counts too: the full stop at the end of one, put into a tag.
    const isMoved = (side: Words): boolean => {
      const [bare, inside] = (['bare', 'inside'] as const).map((where) => [...all].filter((word) => more(side[where], was[where], word))) as [number[], number[]];
      if (bare.length * inside.length > 1_000_000) return true;
      return bare.some((one) => inside.some((other) => more(side.bare, was.bare, one) * more(side.inside, was.inside, other) < 0
        && (raw.get(one)!.includes(raw.get(other)!) || raw.get(other)!.includes(raw.get(one)!))));
    };
    return (isMoved(mine) && isChanged(site)) || (isMoved(site) && isChanged(mine));
  }

  /** How often each word is in the bare text of an element, and in the elements in it. */
  private wordsIn(node: Node): Words {
    const out: Words = { bare: new Map(), inside: new Map(), raw: new Map() };
    const count = (text: Node, to: Map<number, number>): void => {
      const run = runOf(text, this.pool);
      run.ids.forEach((id, i) => {
        if (!SOLID.test(run.raw[i]!)) return;
        to.set(id, (to.get(id) ?? 0) + 1);
        out.raw.set(id, run.raw[i]!);
      });
      if ((this.counted += run.ids.length) > MAX_COUNTED) ask();
    };
    const stack = node.children.map((child) => ({ child, to: child.tag === '#text' ? out.bare : out.inside }));
    for (let next = stack.pop(); next; next = stack.pop()) {
      const { child, to } = next;
      if (child.tag === '#text') count(child, to);
      else if (!child.opaque) for (const one of child.children) stack.push({ child: one, to: out.inside });
    }
    return out;
  }

  /** What a side put at a new place, with the other side's changes of what it took there. */
  private place(node: Node, own: boolean): string {
    const [side, other] = own ? [this.ofMine, this.ofSite] : [this.ofSite, this.ofMine];
    const was = side.toBase[node.index];
    if (was) {
      const twin = other.ofBase[was.index];
      if (!twin || !isHere(other, was)) ask();
      return own ? this.join(was, node, twin) : this.join(was, twin, node);
    }
    if (!side.taken[node.index]) return sourceOf(node);
    const { source } = node.doc;
    return source.slice(node.start, node.openEnd) + node.children.map((child) => child.lead + this.place(child, own)).join('') + node.tail + source.slice(node.closeStart, node.end);
  }

  /** Whether both sides put the same thing there: equal, or an equal box around the same elements of the base. */
  private isSameNew(m: Node, s: Node): boolean {
    if (m.same === s.same) return true;
    const was = this.ofMine.toBase[m.index];
    if (was || this.ofSite.toBase[s.index]) return was === this.ofSite.toBase[s.index];
    return Boolean(m.open) && !m.opaque && m.open!.same === s.open?.same && m.tail === s.tail && m.children.length === s.children.length
      && m.children.every((child, i) => child.lead === s.children[i]!.lead && this.isSameNew(child, s.children[i]!));
  }

  private joinNew(m: Node, s: Node): string {
    if (m.same === s.same) return sourceOf(m);
    const was = this.ofMine.toBase[m.index];
    if (was) return this.join(was, m, s);
    const { source } = m.doc;
    return source.slice(m.start, m.openEnd) + m.children.map((child, i) => child.lead + this.joinNew(child, s.children[i]!)).join('') + m.tail + source.slice(m.closeStart, m.end);
  }

  /** Whether an element holds a line of text and markup inside it, on every side. */
  private isPhrase(b: Node, m: Node, s: Node): boolean {
    const inLine = (node: Node): boolean => node.children.every((child) => child.tag === '#text' || (IN_LINE.has(child.tag) && inLine(child)));
    return [b, m, s].every((node) => node.open && inLine(node)) && !this.ofMine.taken[m.index] && !this.ofSite.taken[s.index]
      && [b, m, s].some((node) => node.children.some((child) => child.tag === '#text'));
  }

  /** Joins a line of text as words and tags: one side made some of them bold, the other changed others. */
  private joinPhrase(b: Node, m: Node, s: Node): string {
    const [was, x, y] = [b, m, s].map((node) => this.phrase(node)) as [Phrase, Phrase, Phrase];
    const joined = joinRuns(was, x, y, NEAR_WORDS, APART_WORDS);
    /** The base's element a side's tag belongs to, when either of its tags is still the base's. */
    const known = (side: Phrase, kept: Int32Array): Map<Node, Node> => {
      const out = new Map<Node, Node>();
      kept.forEach((at, i) => {
        const [old, now] = [was.tags[i], at < 0 ? null : side.tags[at]];
        if (!old || !now) return;
        if ((out.get(now.node) ?? old.node) !== old.node) ask();
        out.set(now.node, old.node);
      });
      return out;
    };
    const twins = [null, known(x, joined.mine), known(y, joined.site)] as const;
    // Each end tag must still close the element it closed.
    const open: Node[] = [];
    for (const { part: [from, at] } of joined.parts) {
      const tag = [was, x, y][from]!.tags[at];
      if (!tag) continue;
      const node = twins[from]?.get(tag.node) ?? tag.node;
      if (tag.end) {
        if (open.pop() !== node) ask();
      } else open.push(node);
    }
    if (open.length) ask();
    return joined.parts.map(({ raw }) => raw).join('');
  }

  private phrase(node: Node): Phrase {
    const out: Phrase = { ids: [], raw: [], weight: [], tags: [] };
    const { source } = node.doc;
    const words = (run: Run): void => {
      for (let i = 0; i < run.ids.length; i++) {
        out.ids.push(run.ids[i]!);
        out.raw.push(run.raw[i]!);
        out.weight.push(run.weight[i]!);
        out.tags.push(null);
      }
    };
    const tag = (id: string, raw: string, mark: { node: Node; end: boolean } | null): void => {
      out.ids.push(this.pool.id('g', id));
      out.raw.push(raw);
      out.weight.push(0);
      out.tags.push(mark);
    };
    const inside = (parent: Node): void => {
      for (const child of parent.children) {
        words(wordRun(child.lead, node.pre, this.pool));
        if (!child.open) {
          words(runOf(child, this.pool));
          continue;
        }
        const single = child.end === child.openEnd;
        tag(`o${child.open.canon}`, source.slice(child.start, child.openEnd), single ? null : { node: child, end: false });
        if (single) continue;
        inside(child);
        tag(`c${child.tag}`, source.slice(child.closeStart, child.end), { node: child, end: true });
      }
      words(wordRun(parent.tail, node.pre, this.pool));
    };
    inside(node);
    return out;
  }

  /**
   * An element neither side has any more: when one of them wrote something like it, that may be the same element,
   * changed or moved so far that it was not known again, and the other side deleted or changed it too. The same when both
   * wrote another one of its kind there: that would be two for one.
   */
  private goneTwice(): void {
    const { ofMine, ofSite, pool } = this;
    const gone = this.base.nodes.filter((node) => node.open && !ofMine.ofBase[node.index] && !ofSite.ofBase[node.index]
      && (ofMine.ofBase[node.parent!.index] || ofSite.ofBase[node.parent!.index]));
    if (!gone.length) return;
    const fresh = (doc: Doc, side: Pairing): Node[] => doc.nodes.filter((node) => node.open && !side.toBase[node.index]);
    const [byMine, bySite] = [fresh(this.mine, ofMine), fresh(this.site, ofSite)];
    if (gone.length * (byMine.length + bySite.length) > 20_000) ask();
    // Of equal ones nobody can tell which is which when there are more or fewer of them than before. When one side has
    // fewer, and the other another number, lining up those that are left would forget that one was deleted.
    const counts = new Map<number, [number, number, number]>();
    for (const node of this.base.nodes) {
      if (!node.open || ofMine.ofBase[node.index] || ofSite.ofBase[node.index]) continue;
      const count = counts.get(node.canon);
      if (count) count[0]++;
      else counts.set(node.canon, [1, 0, 0]);
    }
    for (const node of byMine) if (counts.has(node.canon)) counts.get(node.canon)![1]++;
    for (const node of bySite) if (counts.has(node.canon)) counts.get(node.canon)![2]++;
    for (const [before, one, two] of counts.values()) if (one !== two && Math.min(one, two) < before) ask();
    const [same, other] = [new Set(byMine.map((node) => node.same)), new Set(bySite.map((node) => node.same))];
    /** Those a side may have written in place of a deleted one. */
    const instead = (list: Node[], side: Pairing, both: Set<number>): Set<Node> => {
      const out = new Set<Node>();
      for (const node of list) {
        if (both.has(node.same)) continue;
        let top = node;
        while (top.parent && !side.toBase[top.parent.index]) top = top.parent;
        const place = top.parent && side.toBase[top.parent.index];
        for (const old of gone) {
          if (old.tag !== node.tag) continue;
          if (likeness(bagOf(old, pool), bagOf(node, pool)) >= 0.35) ask();
          if (old.parent !== place) continue;
          out.add(old);
          // Beside what the old one was beside, and it looks the same.
          const stayed = (step: -1 | 1): Node | undefined => beside(old, step, (b) => (side.ofBase[b.index]?.parent === top.parent ? b : undefined));
          const near = (step: -1 | 1): Node | undefined => beside(top, step, (x) => (side.toBase[x.index]?.parent === place ? side.toBase[x.index] : undefined));
          if (looksAlike(old, node) >= 0.5 && (stayed(-1) === near(-1) || stayed(1) === near(1))) ask();
        }
      }
      return out;
    };
    const [forMine, forSite] = [instead(byMine, ofMine, other), instead(bySite, ofSite, same)];
    if ([...forMine].some((old) => forSite.has(old))) ask();
  }
}

/** Words with how often each is there. */
interface Words {
  bare: Map<number, number>;
  inside: Map<number, number>;
  raw: Map<number, string>;
}

interface Phrase extends Run {
  /** The element whose start or end tag a part is. */
  tags: ({ node: Node; end: boolean } | null)[];
}

/** The nearest element before (-1) or after (1) another that both versions have, as the base's. */
function beside(node: Node, step: -1 | 1, inBase: (sibling: Node) => Node | undefined): Node | undefined {
  const list = node.parent!.children;
  for (let i = node.at + step; list[i]; i += step) {
    const found = list[i]!.open && inBase(list[i]!);
    if (found) return found;
  }
  return undefined;
}

/** What a start tag says, one by one: its attributes, the properties of its style, the words of its class. */
function saidBy(open: Open): Set<string> {
  return new Set(open.attrs.flatMap((attr) =>
    attr.style ? attr.style.map(({ name, value }) => `${attr.key} ${name}:${value}`) : attr.words ? attr.words.map((word) => `.${word}`) : [attr.canon]));
}

/** How much of what an old start tag says a new one says too, 0 to 1. */
function looksAlike(a: Node, b: Node): number {
  const [one, other] = [saidBy(a.open!), saidBy(b.open!)];
  return one.size ? [...one].filter((said) => other.has(said)).length / one.size : 1;
}

/** The steps of the builds a side added or changed, each with the element of the base it is on. */
function steps(side: Doc, pairing: Pairing): Set<string> {
  const said = (node: Node | undefined): string => (node?.open?.attrs ?? []).filter((attr) => STEPS.test(attr.key)).map((attr) => attr.canon).sort().join('\n');
  const out = new Set<string>();
  for (const node of side.nodes) {
    const was = pairing.toBase[node.index];
    const now = said(node);
    if (now !== said(was)) out.add(`${was ? was.index : `new ${node.same}`} ${now}`);
  }
  return out;
}

/** The logic of a board: `<script type="text/x-dc" data-dc-script>`. */
const isLogic = (node: Node): boolean => attributeOf(node, 'type') === 'text/x-dc';

function compiles(script: string): boolean {
  try {
    return Boolean(new Script(script));
  } catch {
    return false;
  }
}

/** The names of the attributes a side changed. */
function changedKeys(b: Node, x: Node): string[] {
  if (!b.open || b.open.canon === x.open!.canon) return [];
  const [was, now] = [b.open, x.open!].map((open) => new Map(open.attrs.map((attr) => [attr.key, attr.canon]))) as [Map<string, string>, Map<string, string>];
  return [...new Set([...was.keys(), ...now.keys()])].filter((key) => was.get(key) !== now.get(key));
}

function rowsOf(table: Node): Node[] {
  return table.children.flatMap((child) => (child.tag === 'tr' ? [child] : /^t(?:head|body|foot)$/.test(child.tag) ? rowsOf(child) : []));
}

/** Whether a side left an element as it was, but for what the other side took out of it. */
function untouched(b: Node, x: Node, side: Pairing, other: Pairing): boolean {
  if (b.canon === x.canon) return true;
  if (!b.open || b.opaque || b.open.canon !== x.open!.canon || b.children.length !== x.children.length) return false;
  return b.children.every((child, i) => side.ofBase[child.index] === x.children[i]
    && ((other.ofBase[child.index] && !isHere(other, child)) || untouched(child, x.children[i]!, side, other)));
}

// ---- checking ------------------------------------------------------------------------------------------------------

/** Whether the tag of every element all versions have says what each side added, and nothing that one took out. */
function tagsHold(base: Doc, ofMine: Pairing, ofSite: Pairing, ofResult: Pairing): boolean {
  for (const node of base.nodes) {
    const [x, y, now] = [ofMine, ofSite, ofResult].map((side) => side.ofBase[node.index]?.open);
    if (!node.open || !x || !y || !now || (x.same === y.same && y.same === now.same)) continue;
    const [was, mine, site, said] = [node.open, x, y, now].map(saidBy) as [Set<string>, Set<string>, Set<string>, Set<string>];
    for (const one of new Set([...was, ...mine, ...site, ...said])) {
      const wanted = mine.has(one) === was.has(one) ? site.has(one) : mine.has(one);
      if (said.has(one) !== wanted) return false;
    }
  }
  return true;
}

/** What each side added and took away, part by part: tags, attributes, style properties, class names, words. */
function changes(base: Doc, side: Doc, pairing: Pairing, pool: Pool): Map<number, number> {
  const out = new Map<number, number>();
  const add = (id: number, by: number): void => void out.set(id, (out.get(id) ?? 0) + by);
  const count = (text: string, by: number): void => add(pool.id('p', text), by);
  const walk = (node: Node, by: number, twins: (Node | undefined)[]): void => {
    if (twins[node.index]?.same === node.same) return;
    if (node.open) {
      count(`<${node.tag}`, by);
      for (const attr of node.open.attrs) {
        if (attr.style) for (const one of attr.style) count(`${attr.key} ${one.name}:${one.value}`, by);
        else if (attr.words) for (const word of new Set(attr.words)) count(`.${word}`, by);
        else count(attr.canon, by);
      }
    }
    if (node.tag === '#note') count(sourceOf(node), by);
    if (node.tag === '#text' || node.opaque) {
      const run = node.opaque ? wordRun(contentOf(node), false, pool) : runOf(node, pool);
      run.ids.forEach((id, i) => (run.weight[i] || SOLID.test(run.raw[i]!)) && add(id, by));
    }
    for (const child of node.children) walk(child, by, twins);
  };
  walk(base.root, -1, pairing.ofBase);
  walk(side.root, 1, pairing.toBase);
  return out;
}

/**
 * Counts every part again: what one side added is in the result once more than in the base, what one side took away once
 * less. Where both sides added or both took away the same, it may be one change or two.
 */
function nothingLost(mine: Map<number, number>, site: Map<number, number>, result: Map<number, number>): boolean {
  for (const part of new Set([...mine.keys(), ...site.keys(), ...result.keys()])) {
    const [a, b, now] = [mine.get(part) ?? 0, site.get(part) ?? 0, result.get(part) ?? 0];
    const both = a + b;
    const one = a > 0 && b > 0 ? Math.max(a, b) : a < 0 && b < 0 ? Math.min(a, b) : both;
    if (now < Math.min(one, both) || now > Math.max(one, both)) return false;
  }
  return true;
}

/** The names a version gives and the names it uses: ids, classes of its style sheets, CSS variables, a board's values. */
interface Names {
  given: Set<string>;
  used: Set<string>;
}

const POINTS = /^(?:for|list|form|headers|aria-(?:labelledby|describedby|controls|owns|details|flowto|activedescendant))$/;

function namesOf(doc: Doc): Names {
  const [given, used] = [new Set<string>(), new Set<string>()];
  let script = '';
  const css = (text: string): void => {
    for (const [, name] of text.matchAll(/(--[\w-]+)\s*:/g)) given.add(name!);
    for (const [, name] of text.matchAll(/var\(\s*(--[\w-]+)/g)) used.add(name!);
    for (const [, name] of text.matchAll(/url\(\s*["']?#([^"')\s]+)/g)) used.add(`#${name}`);
  };
  const holes = (text: string): void => {
    if (text.includes('{{')) for (const [, inside] of text.matchAll(/\{\{([^{}]*)\}\}/g)) for (const [name] of inside!.replace(/'[^']*'|"[^"]*"|\.\s*[\w$]+/g, ' ').matchAll(/[A-Za-z_$][\w$]*/g)) used.add(`{${name}`);
  };
  for (const node of doc.nodes) {
    for (const { key, value, words, style } of node.open?.attrs ?? []) {
      if (value === null) continue;
      if (key === 'id') given.add(`#${value}`);
      else if (key === 'data-props') for (const [name] of value.matchAll(/[A-Za-z_$][\w$]*/g)) given.add(`{${name}`);
      else if (key === 'as') given.add(`{${value}`);
      else if (words) for (const word of words) used.add(`.${word}`);
      else if (key === 'from' || key === 'to') used.add(`#${value.trim().split(/\s+/)[0]}`);
      else if (POINTS.test(key)) for (const name of value.trim().split(/\s+/)) used.add(`#${name}`);
      else if (value.startsWith('#') && /href$/.test(key)) used.add(value);
      else if (STEPS.test(key)) for (const [, name] of value.matchAll(/\bon:([\w-]+)/g)) used.add(`#${name}`);
      if (style !== undefined || value.includes('url(')) css(plainQuotes(value));
      holes(value);
    }
    if (node.tag === '#text') holes(sourceOf(node));
    if (node.tag === 'style') {
      css(contentOf(node));
      for (const [, name] of contentOf(node).matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) given.add(`.${name}`);
    }
    if (node.tag === 'script') script += `${contentOf(node)}\n`;
  }
  for (const [name] of script.matchAll(/[A-Za-z_$][\w$-]*/g)) {
    used.add(`#${name}`);
    for (const part of name.split('-')) given.add(`{${part}`);
  }
  return { given, used };
}

/** Whether every name the result uses still has what it names, unless a side already used it without. */
function namesHold(mine: Names, site: Names, result: Names): boolean {
  for (const name of result.used) {
    if (result.given.has(name)) continue;
    if ((mine.used.has(name) && mine.given.has(name) && !site.used.has(name)) || (site.used.has(name) && site.given.has(name) && !mine.used.has(name))) return false;
    if (mine.given.has(name) && site.given.has(name)) return false;
  }
  return true;
}

function idsOf(doc: Doc): Map<string, number> {
  const out = new Map<string, number>();
  for (const node of doc.nodes) {
    const id = attributeOf(node, 'id');
    if (id) out.set(id, (out.get(id) ?? 0) + 1);
  }
  return out;
}

function joinDocs(base: string, mine: string, site: string, tried: 'nothing' | 'swapped' | 'again' = 'nothing'): string {
  if (mine === site) return mine;
  const pool = new Pool();
  const [b, m, s] = [read(base, pool), read(mine, pool), read(site, pool)];
  const [ofMine, ofSite] = [pairUp(b, m, pool), pairUp(b, s, pool)];
  // A pair of one side can make one of the other side clear: until there is no other, so that the order of the sides tells nothing.
  let byOther = false;
  while (pairByOther(ofMine, [ofSite], pool) || pairByOther(ofSite, [ofMine], pool)) byOther = true;
  const joiner = new Joiner(pool, b, m, s, ofMine, ofSite);
  const text = joiner.run();

  const result = read(text, pool);
  if (result.kind !== m.kind) ask();
  const ofResult = pairUp(b, result, pool);
  if (pairByOther(ofResult, [ofMine, ofSite], pool)) byOther = true;
  const [idsMine, idsSite] = [idsOf(m), idsOf(s)];
  for (const [id, count] of idsOf(result)) if (count > 1 && count > Math.max(idsMine.get(id) ?? 0, idsSite.get(id) ?? 0)) ask();
  if (!tagsHold(b, ofMine, ofSite, ofResult)) ask();
  // Counting tells nothing when one side already has all of the other's changes: then the result is that side.
  if (text !== mine && text !== site && !nothingLost(changes(b, m, ofMine, pool), changes(b, s, ofSite, pool), changes(b, result, ofResult, pool))) ask();
  if (!namesHold(namesOf(m), namesOf(s), namesOf(result))) ask();
  // A sync cut off half way joins the result with one side again: it must come out the same. What is paired by the other
  // side can be paired otherwise then, so that is tried from the start.
  if (byOther) {
    if (tried !== 'again' && (joinDocs(base, mine, text, 'again') !== text || joinDocs(base, text, site, 'again') !== text)) ask();
  } else if (new Joiner(pool, b, m, result, ofMine, ofResult).run() !== text || new Joiner(pool, b, result, s, ofResult, ofSite).run() !== text) ask();
  // The other order must hold as well, or it would depend on the side who is asked.
  if (tried === 'nothing' && joiner.isEitherWay) joinDocs(base, site, mine, 'swapped');
  return text;
}

/** How a file ends its lines: `null` when it uses more than one way. */
function lineEnd(text: string): '\n' | '\r\n' | '' | null {
  if (!text.includes('\r')) return text.includes('\n') ? '\n' : '';
  return /(?:^|[^\r])\n|\r(?!\n)/.test(text) ? null : '\r\n';
}

/**
 * Joins `mine` and `site`, two changed versions of `base`. `null`: they cannot be joined for certain, a person must
 * choose. Pure; the same but for the order of two things put at one place when the sides are swapped (the site's come
 * first), and joining the result with either side gives the result again.
 */
export function mergeHtml(base: string, mine: string, site: string): string | null {
  if (mine === site || site === base) return mine;
  if (mine === base) return site;
  try {
    // A byte order mark and the line ends are each one change of the whole file.
    const mark = choose(...([base, mine, site].map((text) => text.startsWith('\uFEFF')) as [boolean, boolean, boolean]));
    let texts = [base, mine, site].map((text) => text.replace(/^\uFEFF/, '')) as [string, string, string];
    const ends = texts.map(lineEnd);
    let end = '\n';
    if (ends.includes('\r\n') && !ends.includes(null)) {
      const usual = ends[0] || ends[1] || ends[2];
      end = choose(usual, ends[1] || usual, ends[2] || usual)!;
      texts = texts.map((text) => text.replaceAll('\r\n', '\n')) as [string, string, string];
    }
    const [b, m, s] = texts;
    const joined = m === s || s === b ? m : m === b ? s : joinDocs(b, m, s);
    return (mark ? '\uFEFF' : '') + (end === '\r\n' ? joined.replaceAll('\n', '\r\n') : joined);
  } catch (error) {
    if (error === ASK || error instanceof RangeError) return null;
    throw error;
  }
}

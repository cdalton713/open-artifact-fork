/**
 * Where a diagram's source says what a part of its drawing shows: the words of the part's label or, where they are
 * written another way, what stands for the part. The renderer keeps no places, so the source is read here by rules of
 * its own: what is a comment, a quoted text, a label on a link or in a shape, and which words are left as names.
 */

export interface Span {
  from: number;
  to: number;
}

/** `exact`: the source has the label's words there letter for letter. */
export interface LabelPlace extends Span {
  exact: boolean;
}

/** All that is written for a part, and the words of its label in it when they are there letter for letter. */
export interface PartPlace extends Span {
  label: Span | null;
}

type Sort = 'flow' | 'state' | 'sequence' | 'class' | 'entity' | 'other';

/** What the characters of a source belong to; `name` is what is left: names, links and words of the language. */
type Ground = 'name' | 'comment' | 'quoted' | 'piped' | 'shape' | 'data';

const LETTER = String.raw`[\p{L}\p{N}_]`;
const isLetter = (char: string | undefined): boolean => char !== undefined && new RegExp(LETTER, 'u').test(char);
const literal = (text: string): string => text.replace(/[$()*+./?[\\\]^{|}]/g, String.raw`\$&`);
const blank = (text: string): string => text.replace(/[^\n]/g, ' ');

const FRONT_MATTER = /^(?:[ \t]*\n)*---[ \t]*\n[^]*?\n---[ \t]*(?:\n|$)/;

const SORTS: ReadonlyArray<readonly [RegExp, Sort]> = [
  [/^(?:flowchart|graph)$/, 'flow'],
  [/^stateDiagram/, 'state'],
  [/^sequenceDiagram$/, 'sequence'],
  [/^classDiagram/, 'class'],
  [/^erDiagram$/, 'entity'],
];

function sortOf(source: string): Sort {
  const first = source
    .replace(FRONT_MATTER, '')
    .split('\n')
    .map(line => line.trim())
    .find(line => line && !line.startsWith('%%'));
  const word = first?.split(/[\s;]/, 1)[0] ?? '';
  return SORTS.find(([pattern]) => pattern.test(word))?.[1] ?? 'other';
}

/** A text in quotes among a shape's data, where a value starts; anything else goes by one character at a time. */
const DATA_TOKEN = /(?<=[:,{[-][ \t]*)(?:"(?:\\[^]|[^"\\])*"?|'(?:''|[^'])*'?)|[^]/y;

/** Where the data that starts at `from`, after its brace, is closed; -1 when it never is. */
function dataEnd(source: string, from: number): number {
  DATA_TOKEN.lastIndex = from;
  for (let token = DATA_TOKEN.exec(source); token; token = DATA_TOKEN.exec(source)) if (token[0] === '}') return token.index;
  return -1;
}

const lineEnd = (source: string, at: number): number => {
  const end = source.indexOf('\n', at);
  return end < 0 ? source.length : end;
};

/** After the bracket that closes the shape opened at `from`, or the end of its line. */
function shapeEnd(source: string, from: number, opens: (at: number, inside: boolean) => boolean): number {
  let depth = 0;
  for (let at = from; at < source.length; at++) {
    const char = source[at]!;
    if (char === '\n') return at;
    if (char === '"') at = quotedEnd(source, at) - 1;
    else if (opens(at, depth > 0)) depth++;
    else if (/[\])}]/.test(char) && --depth === 0) return at + 1;
  }
  return source.length;
}

const QUOTED = /"`[^]*?(?:`"|$)|"[^"\n]*"?/y;

function quotedEnd(source: string, at: number): number {
  QUOTED.lastIndex = at;
  return at + (QUOTED.exec(source)?.[0].length ?? 1);
}

const COMMENT = /%%(?!\{)[^\n]*/y;
const PIPED = /\|(?:"[^"\n]*"|[^|"\n])*\|/y;

/** Statements that name parts only to dress them. */
const dressing = (sort: Sort): RegExp => new RegExp(String.raw`(?<=^|;)[ \t]*(?:classDef|${sort === 'class' ? '' : 'class|'}style|linkStyle|click)\b[^\n;]*`, 'gm');
const DESCRIPTIONS = [/(?<=^|;)[ \t]*acc(?:Title|Descr)[ \t]*:[^\n]*/gm, /(?<=^|;)[ \t]*accDescr[ \t]*\{[^}]*\}/gm];
const BODY = /(?<=\{[ \t]*)\n[^{}]*\n(?=[ \t]*\})/g;
/** A character by its name or number, as in `#quot;`. */
const ENTITY = /#([a-z]+|\d+);/gi;
const CLASS_NAME = /(?<=:::)[\p{L}\p{N}_-]+/gu;
const AFTER_COLON = /(?<!:):(?!::)[^\n;]*/g;

/** One label written in a shape after a name, as in `name[label]`. */
interface ShapeLabel extends Span {
  /** Where the shape starts and ends, brackets and all. */
  shape: Span;
}

/** Up to four brackets or slants, a text in quotes or up to the first closing bracket, and what closes the shape. */
const SHAPE = /([[({>/\\]{1,4})([ \t]*"[^"]*"[ \t]*|(?![ \t]*")[^\])}]{0,399}(?=[\])}]))([\])}/\\]{0,5})/y;

const LINK = /[xo<]?(?:-{2,}[-xo>]|={2,}[=xo>]|-?\.+-[xo>]?|--|==|-\.)/g;
/** What the first half of a link ends with, when its label is written between its halves. */
const HALVES: readonly string[] = ['--', '==', '-.'];
const LINK_AHEAD = /^[xo<]?(?:-{2,}[-xo>]|={2,}[=xo>]|-?\.+-[xo>]?)/;

/** Words that start a statement in which no part is drawn. */
const PARTLESS = 'flowchart graph sequenceDiagram classDiagram stateDiagram erDiagram direction class classDef style linkStyle click note end';
const NO_PART = new RegExp(String.raw`^\s*(?:%%|(?:${PARTLESS.replaceAll(' ', '|')})\b)`);
const BEFORE_NAME = /(?:^|[&|>=.({;-]|-[xo)]|~~|(?:^|[\s;])(?:participant|actor|class|state|subgraph))$/;
const AFTER_NAME = /^(?:$|[;&=.~<:|}{@-]|[xo](?:--|==|-\.))/;

const NAMED: Readonly<Record<string, string>> = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: '\u00a0', semi: ';', num: '#' };

/** A text with its `#quot;` and `#59;` read. */
function decoded(text: string): string {
  return text.replace(ENTITY, (whole, name: string) => {
    if (!/^\d/.test(name)) return NAMED[name] ?? whole;
    return Number(name) <= 0x10ffff ? String.fromCodePoint(Number(name)) : whole;
  });
}

/** Whether a stretch of the source is drawn as `label`: its marks and line breaks are not in the drawing's text. */
function reads(text: string, label: string): boolean {
  const words = label.trim();
  if (!words) return false;
  const plain = (each: string) =>
    each
      .replace(/<br\s*\/?>/gi, '')
      .replace(/[*_`]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const written = decoded(text).trim();
  return written === words || plain(written) === plain(words);
}

const within = (inner: Span, outer: Span): boolean => inner.from >= outer.from && inner.to <= outer.to;

class DiagramSource {
  private readonly source: string;
  private readonly sort: Sort;
  /** The source with all that names no part blanked out, place for place. */
  private readonly names: string;
  private readonly grounds: Ground[] = [];
  private readonly shapes = new Map<string, ShapeLabel[]>();

  constructor(source: string) {
    this.source = source;
    this.sort = sortOf(source);
    this.names = this.outline();
  }

  /** Whether a shape is opened at `at`. A relation between entities ends in a brace that opens none. */
  private opens(at: number, inside: boolean): boolean {
    const char = this.source[at];
    if (char === '{') return this.sort !== 'entity' || /[ \t]/.test(this.source[at - 1] ?? '');
    return char === '[' || char === '(' || (char === '>' && !inside && isLetter(this.source[at - 1]));
  }

  private outline(): string {
    const { source } = this;
    let names = '';
    const take = (end: number, ground: Ground, shown: string): void => {
      // A mark that opens something still stands among names itself.
      for (let at = names.length; at < end; at++) this.grounds.push(at === names.length ? 'name' : ground);
      names += shown;
    };
    const tokenEnd = (token: RegExp, at: number): number => {
      token.lastIndex = at;
      return at + (token.exec(source)?.[0].length ?? 0);
    };
    while (names.length < source.length) {
      const at = names.length;
      const char = source[at]!;
      const hide = (end: number, ground: Ground) => take(end, ground, blank(source.slice(at, end)));
      const comment = char === '%' ? tokenEnd(COMMENT, at) : at;
      const piped = char === '|' ? tokenEnd(PIPED, at) : at;
      if (comment > at) hide(comment, 'comment');
      else if (char === '"') hide(quotedEnd(source, at), 'quoted');
      else if (piped > at) hide(piped, 'piped');
      else if (char === '@' && source[at + 1] === '{' && isLetter(source[at - 1])) {
        const close = dataEnd(source, at + 2);
        const end = close < 0 ? lineEnd(source, at) : close;
        take(close < 0 ? end : close + 1, 'data', `@{${blank(source.slice(at + 2, end))}${close < 0 ? '' : '}'}`);
      } else if (this.opens(at, false) && /[\])}]/.test(source.slice(at + 1, lineEnd(source, at)))) {
        const end = shapeEnd(source, at, (each, inside) => this.opens(each, inside));
        const closed = end > at + 1 && /[\])}]/.test(source[end - 1]!);
        take(end, 'shape', char + blank(source.slice(at + 1, closed ? end - 1 : end)) + (closed ? source[end - 1]! : ''));
      } else take(at + 1, 'name', char);
    }
    const front = FRONT_MATTER.exec(source)?.[0].length ?? 0;
    names = blank(names.slice(0, front)) + names.slice(front);
    names = names.replace(dressing(this.sort), blank);
    for (const pattern of DESCRIPTIONS) names = names.replace(pattern, blank);
    if (this.sort === 'class' || this.sort === 'entity') names = names.replace(BODY, blank);
    names = names.replace(ENTITY, blank).replace(CLASS_NAME, blank);
    return this.sort === 'flow' ? names : names.replace(AFTER_COLON, blank);
  }

  private lineStart(at: number): number {
    return at > 0 ? this.source.lastIndexOf('\n', at - 1) + 1 : 0;
  }

  /** What its statement says before `at`, on the same line. */
  private statementBefore(at: number): string {
    const line = this.source.slice(this.lineStart(at), at);
    return line.slice(line.lastIndexOf(';') + 1);
  }

  /** Whether the words at `at` are the label of a link that is still open there. */
  private inOpenLink(at: number): boolean {
    const last = this.names.slice(this.lineStart(at), at).match(LINK)?.at(-1);
    return last !== undefined && HALVES.includes(last.replace(/^[xo<]/, ''));
  }

  /** Where `name` stands as a word of its own, names with a dash or a dot in them taken whole. */
  private *mentions(name: string): Generator<number> {
    if (!name) return;
    // In a sequence, `a-xb` is a message that a sends.
    const dash = this.sort === 'sequence' ? '-(?!x)' : '-';
    const alone = new RegExp(String.raw`(?<!${LETTER}[-.]?)${literal(name)}(?!${LETTER}|(?:\.|${dash})${LETTER})`, 'gu');
    for (const { index } of this.source.matchAll(alone)) if (this.names[index] === this.source[index]) yield index;
  }

  /** The labels written in shapes after `name`, in order. */
  private shapesOf(name: string): ShapeLabel[] {
    const known = this.shapes.get(name);
    if (known) return known;
    const { source } = this;
    const found: ShapeLabel[] = [];
    for (const at of this.mentions(name)) {
      const end = at + name.length;
      let from = end;
      if (/^[ \t]*subgraph[ \t]+$/.test(this.statementBefore(at))) while (/[ \t]/.test(source[from] ?? '')) from++;
      SHAPE.lastIndex = from;
      const shape = SHAPE.exec(source);
      if (!shape || this.inOpenLink(at)) continue;
      const [whole, open, words, close] = shape as unknown as [string, string, string, string];
      const start = from + open.length;
      const slants = /[/\\]*$/.exec(words)![0].length;
      const inside = words.slice(0, words.length - Math.min(slants, 5 - close.length));
      const quoted = /^[ \t]*"[^]*"[ \t]*$/.test(inside) && inside.trim().length > 1;
      const span = quoted ? { from: start + inside.indexOf('"') + 1, to: start + inside.lastIndexOf('"') } : { from: start, to: start + inside.length };
      found.push({ ...span, shape: { from: end, to: from + whole.length } });
    }
    this.shapes.set(name, found);
    return found;
  }

  /** `label: "words"` among the data of `name@{…}`. */
  private dataLabel(name: string): Span | null {
    const { source } = this;
    for (const at of this.mentions(name)) {
      const from = at + name.length + 2;
      if (!source.startsWith('@{', from - 2)) continue;
      const end = dataEnd(source, from);
      if (end < 0) continue;
      let keys = '';
      DATA_TOKEN.lastIndex = from;
      while (keys.length < end - from) {
        const token = DATA_TOKEN.exec(source)![0];
        keys += token.length > 1 ? blank(token) : token;
      }
      const key = /(?:^|[,{\s])label[ \t]*:/.exec(keys);
      if (!key) continue;
      let start = from + key.index + key[0].length;
      while (/[ \t]/.test(source[start]!)) start++;
      const quote = source[start];
      if (quote === '"' || quote === "'") {
        const close = source.indexOf(quote, start + 1);
        if (close < 0 || close > end) continue;
        return source[quote === '"' ? close - 1 : close + 1] === (quote === '"' ? '\\' : "'") ? null : { from: start + 1, to: close };
      }
      const value = /^[^,\n]*/.exec(source.slice(start, end))![0].trimEnd();
      return value ? { from: start, to: start + value.length } : null;
    }
    return null;
  }

  /** What `name : words` says of a state, each time it is said. */
  private descriptionsOf(name: string): Array<{ all: Span; words: Span }> {
    if (this.sort !== 'state') return [];
    const said = new RegExp(String.raw`(?<=^|;)([ \t]*)(${literal(name)}[ \t]*:[ \t]*)(?!:)([^\n;]*[^\s;])`, 'gmu');
    return [...this.source.matchAll(said)].flatMap(({ index, 1: indent, 2: head, 3: words }) => {
      const from = index + indent!.length;
      const start = from + head!.length;
      const to = start + words!.length;
      return this.names[from] === this.source[from] ? [{ all: { from, to }, words: { from: start, to } }] : [];
    });
  }

  /** How a state is given its words: `state "words" as name`, or the one line that describes it. */
  private stateOf(name: string): { all: Span; words: Span; named: boolean } | null {
    if (!name) return null;
    const as = new RegExp(String.raw`^([ \t]*)(state[ \t]+")([^"\n]*)("[ \t]+as[ \t]+${literal(name)})[ \t]*(?:;[ \t]*)?$`, 'mu').exec(this.source);
    if (as) {
      const [, indent, head, words, tail] = as as unknown as [string, string, string, string, string];
      const from = as.index + indent.length;
      const start = from + head.length;
      const to = start + words.length;
      return { all: { from, to: to + tail.length }, words: { from: start, to }, named: true };
    }
    const said = this.descriptionsOf(name);
    return said.length === 1 ? { ...said[0]!, named: false } : null;
  }

  /** `participant name as words`. */
  private participant(name: string): Span | null {
    const as = new RegExp(String.raw`^([ \t]*(?:participant|actor)[ \t]+${literal(name)}[ \t]+as[ \t]+)([^\n]*\S)`, 'm').exec(this.source);
    if (!as) return null;
    const from = as.index + as[1]!.length;
    return { from, to: from + as[2]!.length };
  }

  /** Whether the words from `from` to `to` are the label of a link. */
  onLink(from: number, to: number): boolean {
    let before = this.source.slice(this.lineStart(from), from).trimEnd();
    let after = this.source.slice(to).replace(/^[ \t]+/, '');
    if (before.endsWith('"') && after.startsWith('"')) {
      before = before.slice(0, -1).trimEnd();
      after = after.slice(1).replace(/^[ \t]+/, '');
    }
    if (before.endsWith('|') && after.startsWith('|')) return true;
    if (HALVES.some(half => before.endsWith(half)) && LINK_AHEAD.test(after)) return true;
    // `a --> b: words`, to the end of the statement
    const [, relation] = /([^:]*):$/.exec(before) ?? [];
    return relation !== undefined && /--|==|\.\./.test(relation) && (!after || after[0] === ';' || after[0] === '\n');
  }

  /** The first place where `words` are written on their own, on a link before any other. */
  private written(words: string): Span | null {
    const { source } = this;
    let other: Span | null = null;
    for (let from = source.indexOf(words); from >= 0; from = source.indexOf(words, from + 1)) {
      const to = from + words.length;
      if ((isLetter(words[0]) && isLetter(source[from - 1])) || (isLetter(words.at(-1)) && isLetter(source[to]))) continue;
      const ground = this.grounds[from];
      const opensQuote = ground === 'quoted' && /"[ \t]*$/.test(source.slice(0, from));
      if (ground !== 'name' && ground !== 'piped' && !opensQuote) continue;
      if (this.onLink(from, to)) return { from, to };
      other ??= { from, to };
    }
    return other;
  }

  /** Where `name` stands for its part in a statement, without a label. */
  namesOf(name: string, first = false): Span[] {
    const { source, names } = this;
    const found: Span[] = [];
    for (const at of this.mentions(name)) {
      const start = Math.max(names.lastIndexOf('\n', at - 1), names.lastIndexOf(';', at - 1)) + 1;
      const statement = /^[^\n;]*/.exec(names.slice(start))![0];
      if (NO_PART.test(statement) && !(this.sort === 'class' && /^\s*class\b/.test(statement))) continue;
      const end = at + name.length;
      if (!BEFORE_NAME.test(names.slice(start, at).trimEnd()) || !AFTER_NAME.test(names.slice(end, start + statement.length).trimStart())) continue;
      const beside = source[at - 1] ?? '';
      if (/[[({"']/.test(beside) || (beside === '>' && isLetter(source[at - 2])) || this.grounds[at] !== 'name' || this.inOpenLink(at)) continue;
      found.push({ from: at, to: end });
      if (first) break;
    }
    return found;
  }

  labelPlace(name: string | null, label: string | null): LabelPlace | null {
    const { source } = this;
    const words = label?.trim() ?? '';
    const escaped = words.replaceAll('"', '#quot;');
    const place = (span: Span, exact: boolean): LabelPlace => ({ from: span.from, to: span.to, exact });
    if (name === null) {
      const exact = words && this.written(words);
      if (exact) return place(exact, true);
      const semi = words.replaceAll(';', '#59;').replaceAll('"', '#quot;');
      for (const other of new Set([escaped, semi, semi.replace(/^:/, '#58;')])) {
        const span = other !== words && this.written(other);
        if (span) return place(span, false);
      }
      return null;
    }
    if (words) {
      const plain = escaped === words;
      for (const shape of plain ? this.shapesOf(name) : []) {
        const text = source.slice(shape.from, shape.to);
        const bare = text.trim().replace(/^"([^]*)"$/, '$1').trim().replace(/^`([^]*)`$/, '$1').trim();
        if (bare === words) return place({ from: shape.from + text.indexOf(words), to: shape.from + text.indexOf(words) + words.length }, true);
      }
      const state = this.stateOf(name)?.words;
      if (state && source.slice(state.from, state.to) === words) return place(state, true);
      if (state && decoded(source.slice(state.from, state.to)) === words) return place(state, false);
      const data = this.dataLabel(name);
      if (data && source.slice(data.from, data.to).trim() === escaped) {
        const from = data.from + source.slice(data.from, data.to).indexOf(escaped);
        return place({ from, to: from + escaped.length }, plain);
      }
      const participant = plain ? this.participant(name) : null;
      if (participant && source.slice(participant.from, participant.to) === words) return place(participant, true);
      const [named] = words === name ? this.namesOf(name, true) : [];
      if (named) return place(named, true);
    }
    for (const at of this.mentions(name)) if (!this.inOpenLink(at)) return place({ from: at, to: at + name.length }, false);
    return null;
  }

  partPlace(name: string | null, label: string | null): PartPlace | null {
    const { source } = this;
    const found = this.labelPlace(name, label);
    if (!found) return null;
    const words: Span = { from: found.from, to: found.to };
    if (name === null) return { ...words, label: found.exact ? words : null };
    const shapes = this.shapesOf(name);
    const wholeOf = ({ shape }: ShapeLabel): Span => ({ from: shape.from - name.length, to: shape.to });
    const state = this.stateOf(name);
    if (found.exact) {
      const shape = shapes.find(each => within(words, each) && !/[ \t]/.test(source[each.shape.from]!));
      if (shape) return { ...wholeOf(shape), label: words };
      return state && within(words, state.words) ? { ...state.all, label: words } : { ...words, label: words };
    }
    const states = !state ? 0 : state.named && this.descriptionsOf(name).length ? 2 : 1;
    const data = [...this.mentions(name)].some(at => source.startsWith('@{', at + name.length));
    const sites = shapes.length + states + (data ? 1 : 0);
    const shows = (span: Span) => reads(source.slice(span.from, span.to), label ?? '');
    const shape = sites === 1 ? shapes[0] : shapes.findLast(shows);
    if (shape) return { ...wholeOf(shape), label: null };
    if (state && (sites <= 1 || shows(state.words))) return { ...state.all, label: null };
    return { ...words, label: null };
  }

  labelsOf(name: string): Span[] {
    return this.shapesOf(name).map(({ from, to }) => ({ from, to }));
  }

  labelOf(name: string): Span | null {
    const span = this.shapesOf(name)[0] ?? this.stateOf(name)?.words ?? this.dataLabel(name);
    return span ? { from: span.from, to: span.to } : null;
  }
}

let last: { source: string; read: DiagramSource } | null = null;

const read = (source: string): DiagramSource => (last?.source === source ? last : (last = { source, read: new DiagramSource(source) })).read;

/** Where the source has the words of a part's label. `name` is what the source calls the part, null for one it has no name for. */
export const placeOfLabel = (source: string, name: string | null, label: string | null): LabelPlace | null => read(source).labelPlace(name, label);

export const placeOfPart = (source: string, name: string | null, label: string | null): PartPlace | null => read(source).partPlace(name, label);

export const placesOfName = (source: string, name: string): Span[] => read(source).namesOf(name);

/** The labels written in shapes for a part, one for each time it is given one. */
export const shapeLabelsOf = (source: string, name: string): Span[] => read(source).labelsOf(name);

export const isLinkLabel = (source: string, { from, to }: Span): boolean => read(source).onLink(from, to);

/** All that is written as a part's label, whatever it says. */
export const labelWrittenFor = (source: string, name: string): Span | null => read(source).labelOf(name);

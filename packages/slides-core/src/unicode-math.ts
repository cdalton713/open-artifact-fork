/**
 * Reads the linear form of an equation (`<span data-words="math">`) and draws it as MathML.
 *
 * The line is cut into pieces, the pieces between two brackets are put together, and what is left is read from the
 * left: scripts bind first, then what stands side by side is one operand of a fraction, then the row. Text that
 * cannot be read as an equation stays as the signs it is written with.
 */

import type { Run } from './model.ts';

/** A part of an equation. */
export type MathNode =
  | { kind: 'row'; items: MathNode[] }
  /** A letter, or the name of a function (`sin`, `lim`). */
  | { kind: 'id'; text: string }
  | { kind: 'num'; text: string }
  | { kind: 'op'; text: string }
  /** Words in quotes. */
  | { kind: 'text'; text: string }
  | { kind: 'space'; text: string }
  /** `bare` leaves out the line between the two (`n¦k`). */
  | { kind: 'frac'; num: MathNode; den: MathNode; bare?: true }
  /** `stacked` puts the scripts under and over the base instead of beside it. */
  | { kind: 'script'; base: MathNode; sub?: MathNode; sup?: MathNode; stacked?: true }
  | { kind: 'sqrt'; body: MathNode; degree?: MathNode }
  /** A hat, bar or brace over the body, or `below` it. */
  | { kind: 'accent'; mark: string; body: MathNode; below?: true }
  /** A large operator with its limits and what it works on. */
  | { kind: 'nary'; op: string; sub?: MathNode; sup?: MathNode; stacked?: true; body: MathNode }
  /** Brackets around a body. An empty `open` or `close` is a side without a bracket. */
  | { kind: 'fence'; open: string; close: string; body: MathNode }
  /** `cases` keeps the cells to the left. */
  | { kind: 'matrix'; rows: MathNode[][]; cases?: true };

/** A longer equation is shown as it is written. */
export const LONGEST_EQUATION = 1000;

const DEEPEST = 16;
const LARGE = /^[\u220f-\u2211\u222b-\u2230\u22c0-\u22c3]$/;
const FUNCTIONS = 'arcsin arccos arctan sinh cosh tanh sin cos tan cot sec csc log ln exp lim max min sup inf det gcd mod'.split(' ');
/** What carries its scripts under and over itself. */
const STACKS = /^(?:[\u220f-\u2211\u22c0-\u22c3]|lim|max|min|sup|inf)$/;
const LETTER = /[\p{L}\p{N}\u221e\u2202\u2207\u2205\u2032\u2033!%\u00b0]/u;
const WRITTEN_AS: ReadonlyMap<string, string> = new Map([['-', '\u2212'], ['*', '\u2217'], ["'", '\u2032']]);
const ROOTS: ReadonlyMap<string, string> = new Map([['\u221a', ''], ['\u221b', '3'], ['\u221c', '4']]);
const BARS: ReadonlyMap<string, { below?: true }> = new Map([['\u00af', {}], ['\u2581', { below: true }], ['\u23de', {}], ['\u23df', { below: true }]]);
const OPENS = '([{\u27e8\u230a\u2308\u3016\u251c';
const CLOSES = ')]}\u27e9\u230b\u2309\u3017\u2524';
const UPRIGHT = '|\u2016';
/** Brackets that group without being drawn. */
const UNSEEN = '\u3016\u3017\u251c\u2524';
const JOINER = '\u2592';
const MATRICES = '\u25a0\u2588';

/** One piece of the line. */
type Piece =
  /** What stands beside another of its kind as one operand; `runs` when a script takes several of them (`x^12n`). */
  | { is: 'value'; node: MathNode; runs: boolean }
  /** A sign. After a backslash (`plain`) any character is one, and builds nothing. */
  | { is: 'sign'; node: MathNode; plain?: true }
  /** A character that may build something out of its neighbors. */
  | { is: 'builder'; char: string }
  | { is: 'group'; open: string; close: string; inside: Piece[] };

const BUILDERS = new Set(['/', '\u00a6', '_', '^', '\u252c', '\u2534', '&', '@', ' ', '\u00a0', JOINER, ...MATRICES, ...ROOTS.keys(), ...BARS.keys()]);

const symbol = (char: string): MathNode => {
  const text = WRITTEN_AS.get(char) ?? char;
  return { kind: /\s/.test(text) ? 'space' : LETTER.test(text) ? 'id' : 'op', text };
};

/** Cuts the line into pieces, brackets still loose. */
function cut(line: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  const take = (length: number, piece: Piece): void => {
    pieces.push(piece);
    at += length;
  };
  while (at < line.length) {
    const rest = line.slice(at);
    const char = String.fromCodePoint(line.codePointAt(at)!);
    const before = line.slice(0, at);
    const quoted = /^"([^"]*)"/.exec(rest);
    const escaped = /^\\(.)/su.exec(rest);
    const number = /^\p{Nd}(?:[.,]?\p{Nd})*/u.exec(rest)?.[0];
    if (escaped) take(escaped[0].length, { is: 'sign', node: { kind: LETTER.test(escaped[1]!) ? 'id' : 'op', text: escaped[1]! }, plain: true });
    else if (quoted) take(quoted[0].length, { is: 'value', node: { kind: 'text', text: quoted[1]! }, runs: false });
    else if (number) {
      // In `1/2,3/4` the comma parts two fractions.
      const text = (before.endsWith('/') && /^\p{Nd}+(?:[.,]\p{Nd}+)*?(?=,\p{Nd}+\/)/u.exec(rest)?.[0]) || number;
      take(text.length, { is: 'value', node: { kind: 'num', text }, runs: true });
    } else {
      const name = /\p{L}$/u.test(before) ? undefined : FUNCTIONS.find((word) => rest.startsWith(word) && !/[A-Za-z]/.test(rest.charAt(word.length)));
      if (name) take(name.length, { is: 'value', node: { kind: 'id', text: name }, runs: true });
      else if (BUILDERS.has(char)) take(1, { is: 'builder', char });
      else if (LETTER.test(char) || char === "'") take(char.length, { is: 'value', node: symbol(char), runs: char !== "'" });
      else take(char.length, { is: 'sign', node: symbol(char) });
    }
  }
  return pieces;
}

const signText = (piece: Piece | undefined): string => (piece?.is === 'sign' && !piece.plain && piece.node.kind === 'op' ? piece.node.text : '');

/**
 * Puts what stands between two brackets into one group. Any bracket closes any other, as in `[0, 1)`; a bar closes
 * the bar before it. A bracket without a partner stays a sign.
 */
function group(line: string): Piece[] {
  const levels: { open: Piece; inside: Piece[] }[] = [];
  const done: Piece[] = [];
  const add = (...pieces: Piece[]): void => void (levels.at(-1)?.inside ?? done).push(...pieces);
  const loosen = (count: number): void => {
    for (const { open, inside } of levels.splice(levels.length - count)) add(open, ...inside);
  };
  const close = (index: number, by: string): void => {
    // The levels above the partner never closed: their pieces belong to it as they are.
    const above = levels.splice(index + 1);
    const { open, inside } = levels.pop()!;
    const all = [...inside, ...above.flatMap((level) => [level.open, ...level.inside])];
    if (levels.length < DEEPEST) add({ is: 'group', open: signText(open), close: by, inside: all });
    else add(open, ...all, { is: 'sign', node: symbol(by) });
  };
  for (const piece of cut(line)) {
    const char = signText(piece);
    const inner = signText(levels.at(-1)?.open);
    const partner = levels.findLastIndex(({ open }) => OPENS.includes(signText(open)));
    if (!char) add(piece);
    else if (UPRIGHT.includes(char) && inner === char) close(levels.length - 1, char);
    else if (OPENS.includes(char) || UPRIGHT.includes(char)) levels.push({ open: piece, inside: [] });
    else if (char === '\u27e9' && inner === '|' && signText(levels[partner]?.open) !== '\u27e8') close(levels.length - 1, char);
    else if (CLOSES.includes(char) && partner >= 0) close(partner, char);
    else add(piece);
  }
  loosen(levels.length);
  return done;
}

const drawnBracket = (char: string): string => (UNSEEN.includes(char) ? '' : char);

/** The large operator an item is, alone or with limits. */
const largeSign = (item: MathNode | undefined): string | undefined => {
  const base = item?.kind === 'script' ? item.base : item;
  return base?.kind === 'op' && LARGE.test(base.text) ? base.text : undefined;
};

/** Gives each large operator what it works on: the next item, or the whole rest when that starts with another one. */
function withBodies(items: readonly MathNode[]): MathNode[] {
  const at = items.findIndex((item) => largeSign(item) !== undefined);
  if (at < 0) return [...items];
  const item = items[at]!;
  const end = largeSign(items[at + 1]) === undefined ? at + 2 : items.length;
  const { sub, sup, stacked } = item.kind === 'script' ? item : {};
  return [
    ...items.slice(0, at),
    { kind: 'nary', op: largeSign(item)!, ...(sub && { sub }), ...(sup && { sup }), ...(stacked && { stacked }), body: rowOf(items.slice(at + 1, end)) },
    ...withBodies(items.slice(end)),
  ];
}

function rowOf(parts: readonly MathNode[]): MathNode {
  const items = withBodies(parts);
  return items.length === 1 ? items[0]! : { kind: 'row', items };
}

/** An operand without the round brackets that only held it together. */
function operand(parts: readonly MathNode[]): MathNode {
  const only = parts.length === 1 ? parts[0]! : undefined;
  return only?.kind === 'fence' && only.open === '(' && only.close === ')' ? only.body : rowOf(parts);
}

/** Whether a fraction that starts after this item leaves it out. */
const partsOperands = (item: MathNode): boolean => item.kind === 'op' || item.kind === 'space' || (item.kind === 'script' && item.base.kind === 'op');

/** Whether an item is a word or number, or a function with scripts: a space after it is one a reader sees. */
const isWorded = (item: MathNode | undefined): boolean =>
  item?.kind === 'script' ? item.base.kind === 'id' && FUNCTIONS.includes(item.base.text) : item?.kind === 'id' || item?.kind === 'num' || item?.kind === 'text';

/** Reads pieces from the left. */
class Reading {
  private at = 0;
  private readonly pieces: readonly Piece[];
  private readonly depth: number;

  constructor(pieces: readonly Piece[], depth: number) {
    this.pieces = pieces;
    this.depth = depth;
  }

  private builder(chars: string, offset = 0): string | undefined {
    const piece = this.pieces[this.at + offset];
    return piece?.is === 'builder' && chars.includes(piece.char) ? piece.char : undefined;
  }

  private within(pieces: readonly Piece[]): MathNode {
    return rowOf(new Reading(pieces, this.depth + 1).row());
  }

  /** The next group when round brackets open it. */
  private bracketed(): (Piece & { is: 'group' }) | undefined {
    const piece = this.pieces[this.at];
    return piece?.is === 'group' && piece.open === '(' ? piece : undefined;
  }

  /** The cells of a group: `&` parts the columns, `@` the rows. */
  private cells(inside: readonly Piece[]): MathNode[][] {
    const rows: Piece[][][] = [[[]]];
    for (const piece of inside) {
      const parts = piece.is === 'builder' ? piece.char : '';
      if (parts === '@') rows.push([[]]);
      else if (parts === '&') rows.at(-1)!.push([]);
      else rows.at(-1)!.at(-1)!.push(piece);
    }
    return rows.map((row) => row.map((cell) => this.within(cell)));
  }

  /** Whether the next piece can stand beside an operand without a sign between. */
  private get operandNext(): boolean {
    const piece = this.pieces[this.at];
    return piece?.is === 'value' || piece?.is === 'group' || (piece?.is === 'builder' && (ROOTS.has(piece.char) || BARS.has(piece.char)));
  }

  private root(degree: string): MathNode {
    const group = this.bracketed();
    if (group) this.at++;
    const [first, second] = group ? this.cells(group.inside).flat() : [rowOf(this.product())];
    if (second) return { kind: 'sqrt', degree: first!, body: second };
    return { kind: 'sqrt', body: first!, ...(degree && { degree: { kind: 'num', text: degree } as const }) };
  }

  private single(): MathNode {
    const piece = this.pieces[this.at++]!;
    if (piece.is === 'value' || piece.is === 'sign') return piece.node;
    if (piece.is === 'group') return { kind: 'fence', open: drawnBracket(piece.open), close: drawnBracket(piece.close), body: this.within(piece.inside) };
    const { char } = piece;
    const degree = ROOTS.get(char);
    if (degree !== undefined) return this.root(degree);
    const bar = BARS.get(char);
    if (bar && this.operandNext) return { kind: 'accent', mark: char, body: operand([this.single()]), ...bar };
    const group = MATRICES.includes(char) ? this.bracketed() : undefined;
    if (group) {
      this.at++;
      return { kind: 'matrix', rows: this.cells(group.inside), ...(char === '\u2588' && { cases: true as const }) };
    }
    return symbol(char);
  }

  /** One item with the accents typed after it. */
  private marked(): MathNode {
    let node = this.single();
    for (let mark = this.pieces[this.at]; mark?.is === 'sign' && /^\p{Mn}$/u.test(signText(mark)); mark = this.pieces[++this.at]) {
      node = { kind: 'accent', mark: signText(mark), body: operand([node]) };
    }
    return node;
  }

  private sign(): MathNode[] {
    return /^[-+\u2212\u00b1]$/.test(signText(this.pieces[this.at])) ? [this.single()] : [];
  }

  /** What a script takes: a sign, then a run of letters and digits or one other item. */
  private script(): MathNode {
    const items = this.sign();
    const runs = (): boolean => {
      const piece = this.pieces[this.at];
      return piece?.is === 'value' && piece.runs;
    };
    if (this.at >= this.pieces.length || (items.length > 0 && !this.operandNext)) return rowOf(items);
    if (!runs()) return operand([...items, this.marked()]);
    while (runs()) items.push(this.marked());
    return rowOf(items);
  }

  private scripted(): MathNode {
    let node: MathNode = this.builder('_^') ? { kind: 'row', items: [] } : this.marked();
    for (let char = this.builder('_^\u252c\u2534'); char; char = this.builder('_^\u252c\u2534')) {
      this.at++;
      const where = char === '_' || char === '\u252c' ? 'sub' : 'sup';
      const part = this.script();
      if (node.kind === 'script') {
        const had: MathNode | undefined = node[where];
        node = { ...node, [where]: had ? { kind: 'script', base: had, [where]: part } : part };
        continue;
      }
      const brace = node.kind === 'accent' && /[\u23de\u23df]/.test(node.mark);
      const stacked = char === '\u252c' || char === '\u2534' || brace || ((node.kind === 'op' || node.kind === 'id' || node.kind === 'text') && STACKS.test(node.text));
      node = { kind: 'script', base: node, [where]: part, ...(stacked && { stacked }) };
    }
    return node;
  }

  /** What stands side by side without a sign: one side of a fraction. */
  private product(): MathNode[] {
    const items: MathNode[] = [];
    while (LARGE.test(signText(this.pieces[this.at]))) {
      items.push(this.scripted());
      if (this.builder(` ${JOINER}`)) this.at++;
    }
    while (this.operandNext) items.push(this.scripted());
    return items;
  }

  /** Whether a space between two items is seen: around words and names, not around signs and brackets. */
  private seenSpace(before: MathNode | undefined, started: boolean): boolean {
    const next = this.pieces[this.at];
    if (next?.is === 'sign') return !next.plain && next.node.kind === 'op' && next.node.text === '"' && isWorded(before);
    if (next?.is !== 'value') return false;
    if (isWorded(before)) return next.node.kind !== 'op' && !/^[^\p{L}\p{N}]/u.test(next.node.kind === 'text' ? 'a' : 'text' in next.node ? next.node.text : '');
    return started && next.node.kind === 'id' && FUNCTIONS.includes(next.node.text);
  }

  row(): MathNode[] {
    const items: MathNode[] = [];
    let operandStart = 0;
    while (this.at < this.pieces.length) {
      const space = this.builder(` \u00a0${JOINER}`);
      const line = this.builder('/\u00a6');
      if (space) {
        this.at++;
        if (this.builder('/')) continue;
        if (space !== JOINER && this.seenSpace(items.at(-1), operandStart < items.length)) items.push({ kind: 'space', text: '\u2005' });
        operandStart = items.length;
      } else if (line && operandStart < items.length) {
        this.at += this.builder(' ', 1) ? 2 : 1;
        const num = operand(items.splice(operandStart));
        items.push({ kind: 'frac', num, den: operand([...this.sign(), ...this.product()]), ...(line === '\u00a6' && { bare: true as const }) });
      } else {
        const item = this.scripted();
        items.push(item);
        if (partsOperands(item)) operandStart = items.length;
      }
    }
    return items;
  }
}

/** Reads the linear form of an equation. */
export function parseUnicodeMath(source: string): MathNode {
  return rowOf(new Reading(group(source), 0).row());
}

/* -------------------------------------------------------------------------- */
/* MathML                                                                      */
/* -------------------------------------------------------------------------- */

const OPENING = /^\p{Ps}$/u;
const CLOSING = /^\p{Pe}$/u;
/** What a line may be broken after. */
const BREAKS = /^[=<>+\u2212\u00b1\u00d7\u2217\u2248\u2260-\u2265\u2192\u21d2\u2227\u2228\u2000-\u200a]$/;
const ACCENTS: ReadonlyMap<string, string> = new Map([
  ['\u0302', '\u02c6'], ['\u0303', '\u02dc'], ['\u0304', '\u00af'], ['\u0305', '\u00af'], ['\u0307', '\u02d9'], ['\u0308', '\u00a8'], ['\u20d7', '\u2192'],
]);
const ENTITIES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };

const markup = (tag: string, content: string, attributes: Readonly<Record<string, string>> = {}): string => {
  const written = Object.entries(attributes).map(([name, value]) => ` ${name}="${value}"`);
  return `<${tag}${written.join('')}>${content}</${tag}>`;
};
const words = (text: string): string => text.replace(/[&<>"]/g, (char) => ENTITIES[char]!);

/** The items of a node side by side, a large operator before what it works on. */
export function equationItems(node: MathNode): MathNode[] {
  if (node.kind === 'row') return node.items.flatMap(equationItems);
  if (node.kind !== 'nary') return [node];
  const { op, sub, sup, stacked, body } = node;
  const sign: MathNode = { kind: 'op', text: op };
  const scripts = { ...(sub && { sub }), ...(sup && { sup }), ...(stacked && { stacked }) };
  return [sub || sup ? { kind: 'script', base: sign, ...scripts } : sign, ...equationItems(body)];
}

/** Whether brackets around it grow with it. */
function isTall(node: MathNode): boolean {
  const items = equationItems(node);
  if (items.length !== 1) return items.some(isTall);
  const item = items[0]!;
  if (item.kind === 'script') return item.stacked === true || isTall(item.base);
  if (item.kind === 'fence') return isTall(item.body);
  return item.kind === 'frac' || item.kind === 'sqrt' || item.kind === 'matrix';
}

/** Where a sign stands to the terms around it, which sets the space the browser leaves beside it. */
export function signForm(sign: string, before: MathNode | undefined): 'prefix' | 'infix' | 'postfix' {
  if (CLOSING.test(sign)) return 'postfix';
  const starts = !before || (before.kind === 'op' && !CLOSING.test(before.text));
  return starts || OPENING.test(sign) || LARGE.test(sign) ? 'prefix' : 'infix';
}

function drawRow(items: readonly MathNode[], before?: MathNode): string {
  return items.map((item, at) => draw(item, at ? items[at - 1] : before)).join('');
}

/** A node as the one element MathML takes in a place such as the base of a script. */
function drawOne(node: MathNode, before?: MathNode): string {
  const items = equationItems(node);
  return items.length === 1 ? draw(items[0]!, before) : markup('mrow', drawRow(items));
}

function drawAccent({ mark, body, below }: MathNode & { kind: 'accent' }): string {
  if (mark === '\u00af' || mark === '\u2581') {
    return markup('mrow', drawOne(body), { style: `border-${below ? 'bottom' : 'top'}:0.06em solid;padding-block:0.1em` });
  }
  const fixed = mark !== '\u20d7';
  const sign = markup('mo', ACCENTS.get(mark) ?? mark, { stretchy: String(body.kind !== 'id') });
  return below ? markup('munder', drawOne(body) + sign, { accentunder: String(fixed) }) : markup('mover', drawOne(body) + sign, { accent: String(fixed) });
}

function draw(node: MathNode, before?: MathNode): string {
  switch (node.kind) {
    case 'row':
    case 'nary':
      return drawOne(node, before);
    case 'id':
      return markup('mi', words(node.text), /^[^\p{L}\u2202]|^[\u0391-\u03a9]/u.test(node.text) ? { mathvariant: 'normal' } : {});
    case 'num':
      return markup('mn', node.text);
    case 'op':
      return markup('mo', words(node.text), { stretchy: 'false', form: signForm(node.text, before) });
    case 'text':
      return markup('mtext', words(node.text.replaceAll(' ', '\u00a0')));
    case 'space':
      return markup('mtext', node.text);
    case 'frac':
      return markup('mfrac', drawOne(node.num) + drawOne(node.den), node.bare && { linethickness: '0' });
    case 'sqrt':
      return node.degree ? markup('mroot', drawOne(node.body) + drawOne(node.degree)) : markup('msqrt', drawOne(node.body));
    case 'accent':
      return drawAccent(node);
    case 'fence': {
      const stretchy = String(isTall(node.body));
      const bracket = (sign: string, form: string): string => (sign ? markup('mo', words(sign), { form, stretchy }) : '');
      return markup('mrow', bracket(node.open, 'prefix') + drawRow(equationItems(node.body)) + bracket(node.close, 'postfix'));
    }
    case 'script': {
      const places = [node.sub && (node.stacked ? 'under' : 'sub'), node.sup && (node.stacked ? 'over' : 'sup')];
      const scripts = [node.sub, node.sup].map((script) => (script ? drawOne(script) : ''));
      return markup(`m${places.join('')}`, drawOne(node.base, before) + scripts.join(''));
    }
    case 'matrix': {
      const style = `padding:0.5ex 0.4em${node.cases ? ';text-align:start' : ''}`;
      return markup('mtable', node.rows.map((row) => markup('mtr', row.map((cell) => markup('mtd', drawOne(cell), { style })).join(''))).join(''));
    }
  }
}

/** An equation in the pieces a line may be broken between: each ends with a sign such as `=` or a space. */
export function equationPieces(source: string): MathNode[] {
  const pieces: MathNode[][] = [[]];
  for (const item of equationItems(parseUnicodeMath(source))) {
    const piece = pieces.at(-1)!;
    piece.push(item);
    if (piece.length > 1 && (item.kind === 'op' || item.kind === 'space') && BREAKS.test(item.text)) pieces.push([]);
  }
  return pieces.filter((items) => items.length > 0).map((items) => ({ kind: 'row', items }));
}

/** An equation as MathML, one `<math>` for each of its pieces. `alone` draws it at the size of one that has its line to itself. */
export function unicodeMathToMathMl(source: string, alone = false): string {
  let before: MathNode | undefined;
  return equationPieces(source)
    .map((piece) => {
      const items = equationItems(piece);
      const drawn = drawRow(items, before);
      before = items.at(-1);
      return markup('math', drawn, { displaystyle: String(alone) });
    })
    .join('');
}

/* -------------------------------------------------------------------------- */
/* Equations in a text                                                         */
/* -------------------------------------------------------------------------- */

const sameHref = (a: Run, b: Run): boolean => a.marks?.href === b.marks?.href;

/** Puts the runs of one equation together, and the spaces at its ends outside it. */
export function joinEquations(runs: readonly Run[]): Run[] {
  if (!runs.some((run) => run.marks?.math)) return [...runs];
  const joined: Run[] = [];
  for (const run of runs) {
    const last = joined.at(-1);
    if (last?.marks?.math && run.marks?.math && sameHref(last, run)) joined[joined.length - 1] = { ...last, text: last.text + run.text };
    else joined.push(run);
  }
  return joined.flatMap((run) => {
    if (!run.marks?.math) return [run];
    const { math: _, ...marks } = run.marks;
    const text = run.text.replace(/^[ \u00a0]+|[ \u00a0]+$/g, '');
    if (text === run.text) return [run];
    const start = text ? run.text.indexOf(text) : run.text.length;
    return [
      { text: run.text.slice(0, start), marks },
      { ...run, text },
      { text: run.text.slice(start + text.length), marks },
    ].filter((part) => part.text !== '');
  });
}

/** The lines of the equation at `index`, and which of them have a line of the text to themselves. `listed`: a list marker stands on the first line. */
export function equationLines(runs: readonly Run[], index: number, listed = false): { text: string; alone: boolean }[] {
  const textOf = (part: readonly Run[]): string => part.map((run) => run.text).join('');
  const above = textOf(runs.slice(0, index)).split('\n');
  const before = above.at(-1)!.trim() !== '' || (listed && above.length === 1);
  const after = textOf(runs.slice(index + 1)).split('\n')[0]!.trim() !== '';
  const lines = runs[index]!.text.split('\n');
  return lines.map((text, at) => ({ text, alone: !(at === 0 && before) && !(at === lines.length - 1 && after) }));
}

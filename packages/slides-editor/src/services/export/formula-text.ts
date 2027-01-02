/**
 * An equation written on one line, the way a person would type it: `(a + b)/c`, `x_1`, `10^-3`. It stands in a
 * PDF's text layer for the pieces the equation is drawn from, whose own order says little.
 */

import { equationItems, equationPieces, signForm, type MathNode } from '@openartifactsai/slides-core';

const LOWERED = [...'\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089'];
const RAISED = [...'\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079'];
const ROOT_SIGNS: ReadonlyMap<string, string> = new Map([['3', '\u221b'], ['4', '\u221c']]);
/** Signs written without a space on either side. */
const CLOSE_SIGNS = new Set('.:/!\u2032');
const RELATIONS = new Set('=<>\u2248\u2260\u2261\u2262\u2263\u2264\u2265');
const TERM_OPENERS = new Set('([{\u27e8\u230a\u2308|\u2016');
/** Signs a fraction may follow without a space: `2 1/2` is not `21/2`, but `(1/2` and `-1/2` are clear. */
const JOINS_FRACTION = /(?:\p{Ps}|[+\u2212\u00b1\u2213])$/u;
const LETTER = /^\p{L}(?:\p{M})*$/u;
const WORD = /^(?:\p{L}|\p{M})+$/u;
/** One factor, such as `x\u00b2` or `10\u207b\u00b3`. */
const FACTOR = /^(?:\p{Nd}+|\p{L})(?:\p{No}|\p{M}|[!\u207f])*$/u;
const endsInPause = (text: string): boolean => text.endsWith(',') || text.endsWith(';');
const isBar = (mark: string): boolean => mark === '\u00af' || mark === '\u2581';

/** A whole number, or an `n` above, in small digits; undefined for anything else. */
function smallDigits(node: MathNode, digits: readonly string[], minus: string): string | undefined {
  if (node.kind === 'id') return node.text === 'n' && digits === RAISED ? '\u207f' : undefined;
  const items = equationItems(node);
  if (!items.every(({ kind }) => kind === 'num' || kind === 'op')) return undefined;
  const text = items.map((item) => ('text' in item ? item.text : '')).join('');
  return /^\u2212?\d+$/.test(text) ? text.replace('\u2212', minus).replace(/\d/g, (digit) => digits[Number(digit)]!) : undefined;
}

const lowered = (node: MathNode | undefined): string | undefined => (node ? smallDigits(node, LOWERED, '\u208b') : '');
const raised = (node: MathNode | undefined): string | undefined => (node ? smallDigits(node, RAISED, '\u207b') : '');

/** Whether a node comes with its own pair of brackets, and just the one. */
function isBracketed(node: MathNode): boolean {
  const closes = (item: MathNode): boolean => item.kind === 'op' && signForm(item.text, undefined) === 'postfix';
  if (node.kind === 'fence') return TERM_OPENERS.has(node.open) && node.close !== '' && !equationItems(node.body).some(closes);
  const items = equationItems(node);
  const first = items[0];
  return items.length > 1 && first?.kind === 'op' && TERM_OPENERS.has(first.text) && items.filter(closes).length === 1 && closes(items.at(-1)!);
}

/** What stands on one side of a line, under a root or beside a script, in brackets unless it reads as one thing. */
function operand(node: MathNode, close: boolean, place?: 'fraction' | 'root'): string {
  const text = write(node, close);
  const items = equationItems(node);
  const item = items.length === 1 ? items[0]! : node;
  const whole =
    ['id', 'num', 'op'].includes(item.kind) ||
    (item.kind === 'accent' && !isBar(item.mark)) ||
    (item.kind === 'sqrt' && place === 'fraction') ||
    (item.kind === 'text' && WORD.test(text)) ||
    (place ? FACTOR : LETTER).test(text) ||
    isBracketed(item);
  return whole ? text : `(${text})`;
}

/** Whether a node has no letters of its own: nothing, or a root or a line over nothing. */
function isBlank(node: MathNode): boolean {
  const [item, more] = equationItems(node);
  if (!item || more) return !item;
  return (item.kind === 'sqrt' && !item.degree && isBlank(item.body)) || (item.kind === 'accent' && isBar(item.mark) && isBlank(item.body));
}

function withScripts({ base, sub, sup }: MathNode & { kind: 'script' }, close: boolean): string {
  const items = equationItems(base);
  const said = isBlank(base) ? ' ' : operand(base, close);
  const low = lowered(sub);
  const high = raised(sup);
  if (low !== undefined && high !== undefined) return said + low + high + (items[0]?.kind === 'op' && items.length === 1 ? ' ' : '');
  return `${said}${sub ? `_${operand(sub, true)}` : ''}${sup ? `^${operand(sup, true)}` : ''} `;
}

/** The label of a brace is the script on the side the brace is on. */
function labelOf({ base, sub, sup, stacked }: MathNode & { kind: 'script' }): MathNode | undefined {
  if (!stacked || base.kind !== 'accent' || isBar(base.mark) || (sub && sup)) return undefined;
  return base.below ? sub : sup;
}

function withMark({ mark, body }: MathNode & { kind: 'accent' }, close: boolean): string {
  const drawn = mark === '\u00af' ? '\u0305' : mark === '\u2581' ? '\u0332' : mark === '\u0305' ? '\u0304' : /^\p{M}$/u.test(mark) ? mark : '';
  return body.kind === 'num' ? body.text.replace(/./gu, `$&${drawn}`) : operand(body, close) + drawn;
}

/** The cells of a matrix row, apart by commas; the sides of an equation set in cells keep only its sign between them. */
const writeCells = (cells: readonly MathNode[]): string =>
  cells.map((cell) => write(cell, false)).reduce((row, cell) => `${row}${endsInPause(row) || RELATIONS.has(cell.charAt(0)) ? ' ' : ', '}${cell}`);

/** One item of a row, with the spaces that keep it from the next. `close` leaves them out around signs, as in a script. */
function writeItem(node: MathNode, close: boolean, before?: MathNode): string {
  switch (node.kind) {
    case 'row':
    case 'nary':
      return write(node, close);
    case 'id':
    case 'num':
      return node.text;
    case 'text':
      return node.text.replace(/\s/g, ' ');
    case 'space':
      return ' ';
    case 'op': {
      if (close || CLOSE_SIGNS.has(node.text) || signForm(node.text, before) !== 'infix') return node.text;
      return `${endsInPause(node.text) ? '' : ' '}${node.text} `;
    }
    case 'fence':
      return writeRow(equationItems(node.body), close, undefined, node.open) + node.close;
    case 'frac':
      return `${operand(node.num, close, 'fraction')}${node.bare ? '\u00a6' : '/'}${operand(node.den, close, 'fraction')} `;
    case 'sqrt': {
      const { body, degree } = node;
      if (!degree) return `\u221a${operand(body, close, 'root')} `;
      const index = raised(degree);
      if (index === undefined) return `\u221a(${write(degree, close)}&${write(body, close)}) `;
      return `${ROOT_SIGNS.get(write(degree, true)) ?? ` ${index}\u221a`}${operand(body, close, 'root')} `;
    }
    case 'accent':
      return withMark(node, close);
    case 'script': {
      const label = labelOf(node);
      return label ? `${operand(node.base, close)} [${write(label, close)}] ` : withScripts(node, close);
    }
    case 'matrix':
      return node.rows.map(writeCells).join('; ');
  }
}

const startsWithFraction = (node: MathNode): boolean =>
  node.kind === 'frac' || (node.kind === 'accent' && isBar(node.mark) && equationItems(node.body)[0]?.kind === 'frac');

function writeRow(items: readonly MathNode[], close: boolean, before?: MathNode, start = ''): string {
  let text = start;
  for (const [at, item] of items.entries()) {
    if (startsWithFraction(item) && text && !JOINS_FRACTION.test(text)) text += ' ';
    text += writeItem(item, close, at ? items[at - 1] : before);
  }
  return text.replace(/ +/g, ' ').replace(/ (?=[\p{Pe},;])/gu, '').replace(/(?<=\p{Ps}) /gu, '');
}

function write(node: MathNode, close: boolean): string {
  return writeRow(equationItems(node), close).trim();
}

/** The text of each piece an equation on a slide is drawn in. Its lines each have pieces of their own. */
export function equationTexts(source: string): string[] {
  return source.split('\n').flatMap((line) => {
    const pieces = equationPieces(line).map(equationItems);
    return pieces.map((items, at) => writeRow(items, false, pieces[at - 1]?.at(-1)).trim());
  });
}

/** A linear equation (the source of one on a slide) as a line of text to read, search and copy. */
export const formulaText = (source: string): string => equationTexts(source).join(' ');

/** The text of a `<math>` on a slide, which draws one piece of its equation. */
export function drawnFormulaText(math: Element): string {
  const equation = math.closest('[data-math-source]');
  const at = equation ? [...equation.querySelectorAll('math')].indexOf(math as MathMLElement) : -1;
  return equationTexts(equation?.getAttribute('data-math-source') ?? '')[at] ?? '';
}

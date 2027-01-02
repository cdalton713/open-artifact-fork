/** Numbers as people write them in table cells: currencies, grouped digits, `K`/`M`/`B`, percents. */

export interface Amount {
  value: number;
  /** What stands before and after the digits, with the space that sets it apart (`USD `, ` kg`). */
  prefix: string;
  suffix: string;
  /** Digits after the decimal point, at most 6. */
  places: number;
}

/** The largest number a chart holds, either side of zero. */
export const CHART_VALUE_LIMIT = 1e15;

const LONGEST_CELL = 40;
const LONGEST_SUFFIX = 8;
const MINUS_SIGNS = '-\u2212\u2013';

/** Currencies that put a dot between thousands. */
const DOT_CURRENCIES = new Set([
  '\u20ac', 'R$', 'BRL', 'Rp', 'IDR', '\u20ab', '\u0111', 'VND', 'VN\u0110', '\u20ba', 'TRY', 'kr', 'kr.', 'DKK',
]);

const THOUSANDS: Readonly<Record<string, number>> = { K: 1, M: 2, B: 3, BN: 3, T: 4 };

/** A cell taken apart, before its dots and commas are given a meaning. */
interface Written {
  prefix: string;
  suffix: string;
  negative: boolean;
  /** Digits with their dots and commas. */
  figure: string;
  exponent: string;
  /** `1.234`: the mark may group thousands or be the decimal point. */
  open: boolean;
}

function isRaised(char: string | undefined): boolean {
  return char !== undefined && ('\u00b9\u00b2\u00b3'.includes(char) || (char >= '\u2070' && char <= '\u207b'));
}

/** `10³` names a power; a raised digit after any other number marks a footnote. */
function hasPowerOfTen(text: string): boolean {
  for (let at = text.indexOf('10'); at >= 0; at = text.indexOf('10', at + 1)) {
    if (isRaised(text[at + 2]) && !/[\d.,\p{Sc}]/u.test(text[at - 1] ?? '')) return true;
  }
  return false;
}

function plainText(raw: string): string {
  let kept = '';
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i]!;
    const unitPower = (char === '\u00b2' || char === '\u00b3') && /[a-z]/i.test(raw[i - 1] ?? '');
    if (unitPower || !isRaised(char) || char > '\u2079') kept += char;
  }
  let out = '';
  for (const char of kept.normalize('NFKC')) {
    const code = char.charCodeAt(0);
    if (code >= 0x660 && code <= 0x669) out += code - 0x660;
    else if (code >= 0x6f0 && code <= 0x6f9) out += code - 0x6f0;
    else out += char === '\u2019' ? "'" : char;
  }
  const line = out.split(/\s+/).filter(Boolean).join(' ');
  return line.startsWith("'") ? line.slice(1) : line;
}

const CURRENCY_CODES = new Set(Intl.supportedValuesOf('currency'));

/** Reads what stands before the digits: a sign, a currency, a second sign. Null when it is anything else. */
function readHead(head: string): { prefix: string; negative: boolean; bracketed: boolean } | null {
  let rest = head;
  let negative = false;
  if (rest !== '' && `${MINUS_SIGNS}+(`.includes(rest[0]!)) {
    negative = rest[0] !== '+';
    rest = rest.slice(1);
  }
  const closing = rest.at(-1);
  const bracketed = closing === '(';
  if (closing !== undefined && `${MINUS_SIGNS}(`.includes(closing)) {
    negative = true;
    rest = rest.slice(0, -1);
  }
  const word = rest.trim();
  if (word === '' || word === 'Rp' || /^[a-z]{0,2}\p{Sc}$/iu.test(word)) {
    return /^rp./i.test(word) ? null : { prefix: word, negative, bracketed };
  }
  return CURRENCY_CODES.has(word) && rest.endsWith(' ') ? { prefix: `${word} `, negative, bracketed } : null;
}

function takeApart(raw: string): Written | null {
  if (raw.length > LONGEST_CELL || hasPowerOfTen(raw)) return null;
  const text = plainText(raw).replace(/^(\D{0,3}rp)\./i, '$1');
  const digits = /\d[\d., ']*|[.,]\d+/.exec(text);
  if (!digits) return null;
  const head = readHead(text.slice(0, digits.index));
  if (!head) return null;
  const rest = text.slice(digits.index + digits[0].length);
  const exponent = /^e[-+]?\d+/i.exec(rest)?.[0] ?? '';
  const tail = rest.slice(exponent.length).replace(/\)$/, '');
  if ([...tail].length > LONGEST_SUFFIX || /[\d()]/.test(tail)) return null;
  const suffix = (digits[0].endsWith(' ') ? ' ' : '') + tail.trim();
  if (head.prefix === 'Rp' && suffix !== '') return null;
  // `USD (2020)` and `$(00123)` are notes, not amounts below zero.
  if (head.bracketed && (head.prefix.endsWith(' ') || tail === 's' || /^(?:00|(?:19|20)\d\d ?$)/.test(digits[0]))) return null;
  const figure = digits[0].replaceAll(' ', '').replaceAll("'", '');
  const [whole = '', group, ...more] = figure.split(/[.,]/);
  const open = exponent === '' && more.length === 0 && group?.length === 3 && whole.length >= 1 && whole.length <= 3 && whole[0] !== '0';
  return { prefix: head.prefix, suffix, negative: head.negative, figure, exponent, open };
}

const symbolsOf = (cell: Written): string => (cell.prefix + cell.suffix).trim();
const markOf = (cell: Written): string => /[.,](?=\d*$)/.exec(cell.figure)?.[0] ?? '';

/** Gives a cell its value; `pointIsDecimal` settles what the one mark of an open cell means. */
function settle(cell: Written, pointIsDecimal: boolean): Amount | null {
  const { figure, exponent } = cell;
  const mark = markOf(cell);
  const pieces = figure.split(/[.,]/);
  const oneKind = !(figure.includes('.') && figure.includes(','));
  const grouped = mark === '' || (oneKind && (pieces.length > 2 || (cell.open && !pointIsDecimal)));
  const fraction = grouped ? '' : pieces.pop()!;
  const size = Number(`${pieces.join('') || '0'}.${fraction || '0'}${exponent}`);
  if (!Number.isFinite(size)) return null;
  return {
    value: cell.negative && size !== 0 ? -size : size,
    prefix: cell.prefix,
    suffix: cell.suffix,
    places: Math.min(fraction.length, 6),
  };
}

/** How a language writes the marks inside a number. */
function numberMarks(locale: string): { group?: string; decimal?: string } {
  const options = { numberingSystem: 'latn' };
  let format: Intl.NumberFormat;
  try {
    format = new Intl.NumberFormat(locale, options);
  } catch {
    format = new Intl.NumberFormat('en-US', options);
  }
  const parts = format.formatToParts(1234567.5);
  const part = (type: string): string | undefined => parts.find((p) => p.type === type)?.value;
  return { group: part('group'), decimal: part('decimal') };
}

/**
 * Reads the columns of a table. `1.234` alone says little, so the cells around
 * it decide: a real decimal in its column, a price in a currency that groups
 * with dots, then the language of the slide. Null where a cell holds no number.
 */
export function readAmountColumns(columns: readonly (readonly string[])[], locale = 'en-US'): (Amount | null)[][] {
  const written = columns.map((cells) => cells.map(takeApart));
  const legible = written.flat().filter((cell) => cell !== null && settle(cell, false) !== null);
  const marks = numberMarks(locale);

  const showsPoint = (cell: Written | null): boolean =>
    cell !== null && cell.exponent === '' && markOf(cell) === '.' && (settle(cell, false)?.places ?? 0) > 0;
  const languageGroups =
    marks.group === '.' &&
    !legible.some(showsPoint) &&
    !columns.some((cells) => cells.some((text) => /,\d{3},/.test(text)));
  const commaIsPoint = legible.length === 1 && marks.decimal === ',';

  return written.map((cells) => {
    const peers = cells.filter((cell): cell is Written => {
      if (cell === null) return false;
      const symbols = symbolsOf(cell);
      return symbols === '' || DOT_CURRENCIES.has(symbols);
    });
    const columnHasPoint = peers.some(showsPoint);
    const columnHasPrice = peers.some((cell) => symbolsOf(cell) !== '');
    return cells.map((cell) => {
      if (cell === null) return null;
      const symbols = symbolsOf(cell);
      if (markOf(cell) === ',') {
        const priced = /\p{Sc}|(?<!\w)[A-Z]{3}(?!\w)/u.test(symbols) || DOT_CURRENCIES.has(symbols);
        return settle(cell, commaIsPoint && !priced);
      }
      const dotCurrency = symbols.includes('\u20ac') || DOT_CURRENCIES.has(symbols);
      const groups = languageGroups || dotCurrency || (symbols === '' && columnHasPrice);
      return settle(cell, columnHasPoint || !groups);
    });
  });
}

/** How many times a thousand the suffix stands for: `K` 1, `M` 2, `B` or `BN` 3, `T` 4, else 0. */
export function thousandsIn(suffix: string): number {
  return THOUSANDS[suffix.trim().toUpperCase()] ?? 0;
}

/** The number a chart keeps for each cell of its value columns: `1.2M` is 1200000, `12%` is 0.12. */
export function readChartColumns(columns: readonly (readonly string[])[], locale?: string): (number | null)[][] {
  return readAmountColumns(columns, locale).map((cells) =>
    cells.map((cell) => {
      if (cell === null) return null;
      const scaled = cell.suffix.trim() === '%' ? cell.value / 100 : cell.value * 1000 ** thousandsIn(cell.suffix);
      const value = scaled === cell.value ? scaled : Number(scaled.toPrecision(12));
      return Math.abs(value) > CHART_VALUE_LIMIT ? null : value;
    }),
  );
}

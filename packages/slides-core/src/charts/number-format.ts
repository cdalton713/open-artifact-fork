/**
 * Prints chart numbers through spreadsheet format codes, such as `"$"#,##0.0,,"M"`,
 * `0%;(0%)`, `0.0E+00` and `d mmm yyyy`.
 */

/** A stretch of a format code: words printed as they stand, symbols that stand for digits or dates, or `[h]`. */
interface Stretch {
  kind: 'words' | 'symbols' | 'hours';
  text: string;
}

/** Takes a code apart into its `;` sections, for positive, negative and zero. */
function readCode(code: string): Stretch[][] {
  const sections: Stretch[][] = [[]];
  const add = (kind: Stretch['kind'], text: string): void => {
    const section = sections.at(-1)!;
    const last = section.at(-1);
    if (last?.kind === kind) last.text += text;
    else section.push({ kind, text });
  };
  for (let at = 0; at < code.length; at++) {
    const char = code[at]!;
    if (char === ';') sections.push([]);
    else if (char === '\\') add('words', code[++at] ?? '');
    else if (char === '_' || char === '*') at++;
    else if (char === '"' || char === '[') {
      const close = code.indexOf(char === '"' ? '"' : ']', at + 1);
      const end = close < 0 ? code.length : close;
      const inside = code.slice(at + 1, end);
      at = end;
      if (char === '"') add('words', inside);
      else if (inside.startsWith('$')) add('words', inside.slice(1).split('-')[0]!);
      else if (/^h+$/i.test(inside)) add('hours', inside);
    } else add('symbols', char);
  }
  return sections;
}

const formatters = new Map<string, Intl.NumberFormat>();

/** A number in the digits 0–9 with a language's own decimal point and grouping. */
export function localeNumber(value: number, options: Intl.NumberFormatOptions, locale = 'en-US'): string {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    const settings = { ...options, numberingSystem: 'latn' };
    try {
      formatter = new Intl.NumberFormat([locale, 'en-US'], settings);
    } catch {
      formatter = new Intl.NumberFormat('en-US', settings);
    }
    formatters.set(key, formatter);
  }
  return formatter.format(value);
}

/** The digits of `value` as a run of placeholders asks for them, such as `#,##0.0#`. */
function printDigits(value: number, run: string, locale: string): string {
  const [whole = '', decimals = ''] = run.split('.');
  const least = whole.split('0').length - 1;
  const text = localeNumber(
    value,
    {
      minimumIntegerDigits: Math.min(21, Math.max(1, least)),
      minimumFractionDigits: Math.min(20, decimals.split('0').length - 1),
      maximumFractionDigits: Math.min(20, decimals.length),
      useGrouping: whole.includes(','),
    },
    locale,
  );
  const bare = least === 0 && value < 1 && /^0\D\d/.test(text);
  return bare ? text.slice(1) : text;
}

/** `1.23E+04`: `run` shapes the digits, `power` is the code from its `E` on. */
function printPower(value: number, run: string, power: string): string {
  const decimals = run.split('.')[1] ?? '';
  const [digits = '0', exponent = '0'] = value.toExponential(Math.min(20, decimals.length)).split('e');
  const size = Number(exponent);
  const sign = size < 0 ? '-' : power[1] === '+' ? '+' : '';
  const shown = printDigits(Number(digits), run.replaceAll(',', ''), 'en-US');
  return `${shown}E${sign}${String(Math.abs(size)).padStart(power.length - 2, '0')}`;
}

/** One section of a number format with `value`, zero or more, written into it. */
function printSection(section: readonly Stretch[], value: number, locale: string): string {
  const symbols = section.filter((one) => one.kind === 'symbols').map((one) => one.text).join('');
  let amount = symbols.includes('%') ? value * 100 : value;
  let printed = false;
  const print = (text: string): string => {
    if (printed) return text;
    const general = /general/i.exec(text);
    const run = /[#0?.][#0?.,]*(E[+-]0+)?/i.exec(text);
    const slot = general ?? run;
    if (!slot) return text;
    printed = true;
    let digits: string;
    if (general) digits = localeNumber(amount, { maximumSignificantDigits: 10, useGrouping: false }, locale);
    else {
      const power = run![1];
      const shape = power ? slot[0].slice(0, -power.length) : slot[0];
      const placeholders = shape.replace(/,+$/, '');
      amount /= 1000 ** (shape.length - placeholders.length);
      digits = power ? printPower(amount, placeholders, power) : printDigits(amount, placeholders, locale);
    }
    return text.slice(0, slot.index) + digits + text.slice(slot.index + slot[0].length);
  };
  return section.map((one) => (one.kind === 'symbols' ? print(one.text) : one.kind === 'words' ? one.text : '')).join('');
}

const CLOCK_HALF = /am\/pm/gi;

/** Whether a section spells out a date or a time rather than a number. */
function isDateSection(section: readonly Stretch[]): boolean {
  const symbols = section.filter((one) => one.kind === 'symbols').map((one) => one.text).join('');
  const rest = symbols.replace(CLOCK_HALF, '');
  return /^[ymdhs\-/:., ]*$/i.test(rest) && (/[ymdhs]/i.test(rest) || section.some((one) => one.kind === 'hours'));
}

export const DAY_MS = 86_400_000;
/** Days from the start of the spreadsheet calendar to 1 January 1970. */
export const FIRST_DAY = 25_569;

function printDate(section: readonly Stretch[], serial: number, locale: string): string {
  const seconds = Math.round((serial - FIRST_DAY) * (DAY_MS / 1000));
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return '';
  const named = (options: Intl.DateTimeFormatOptions): string => {
    const settings: Intl.DateTimeFormatOptions = { ...options, timeZone: 'UTC' };
    try {
      return new Intl.DateTimeFormat([locale, 'en-US'], settings).format(date);
    } catch {
      return new Intl.DateTimeFormat('en-US', settings).format(date);
    }
  };
  const padded = (value: number, code: string): string => String(value).padStart(Math.min(2, code.length), '0');
  const halves = section.some((one) => one.kind === 'symbols' && one.text.search(CLOCK_HALF) >= 0);
  const hour = date.getUTCHours();
  let afterHour = false;

  const part = (code: string, rest: string): string => {
    const letter = code[0]!.toLowerCase();
    const minutes = letter === 'm' && code.length < 3 && (afterHour || /^[^a-z]*s/i.test(rest));
    if (/[a-z]/i.test(letter)) afterHour = letter === 'h';
    if (minutes) return padded(date.getUTCMinutes(), code);
    if (/^am\/pm$/i.test(code)) return hour < 12 ? 'AM' : 'PM';
    switch (letter) {
      case 'y': return code.length > 2 ? String(date.getUTCFullYear()) : String(date.getUTCFullYear()).slice(-2);
      case 'm': return code.length > 2 ? named({ month: code.length > 3 ? 'long' : 'short' }) : padded(date.getUTCMonth() + 1, code);
      case 'd': return code.length > 2 ? named({ weekday: code.length > 3 ? 'long' : 'short' }) : padded(date.getUTCDate(), code);
      case 'h': return padded(halves ? hour % 12 || 12 : hour, code);
      case 's': return padded(date.getUTCSeconds(), code);
      default: return code;
    }
  };

  return section
    .map((one, index) => {
      if (one.kind === 'words') return one.text;
      if (one.kind === 'hours') {
        afterHour = true;
        return padded(Math.floor((seconds + FIRST_DAY * (DAY_MS / 1000)) / 3600), one.text);
      }
      const next = section.slice(index + 1).map((other) => (other.kind === 'symbols' ? other.text : '')).join('');
      return one.text.replace(/am\/pm|y+|m+|d+|h+|s+/gi, (code: string, at: number) => part(code, one.text.slice(at + code.length) + next));
    })
    .join('');
}

/** A chart value as its format code writes it; without one, two decimals at most, or six below 1. */
export function formatChartValue(value: number | null | undefined, format?: string, locale = 'en-US'): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  if (!format?.trim()) return localeNumber(value, { maximumFractionDigits: Math.abs(value) >= 1 ? 2 : 6 }, locale);

  const sections = readCode(format);
  if (isDateSection(sections[0]!)) return printDate(sections[0]!, value, locale);
  const own = value < 0 && sections.length > 1 ? sections[1] : value === 0 && sections.length > 2 ? sections[2] : undefined;
  if (own) return printSection(own, Math.abs(value), locale);
  const text = printSection(sections[0]!, Math.abs(value), locale);
  const vanished = text === printSection(sections[0]!, 0, locale);
  return value < 0 && !vanished ? `-${text}` : text;
}

/**
 * Writing values into the holes of a style sheet. A hole inside a string is escaped; a bare one takes a value
 * only if the value cannot end the declaration or the rule. Whatever cannot be written stays a hole.
 */

import { parseHole } from '@openartifactsai/dc';

const CLOSERS: Record<string, string> = { '(': ')', '[': ']' };
const ENDS_A_SHEET = ['</style', '<script data-dc-script'];

/** A value standing by itself, on one line, or null when it could reach past the place it is written. */
function bare(value: string): string | null {
  const line = [...value].map((ch) => (ch === '\n' || ch === '\r' || ch === '\f' ? ' ' : ch)).join('');
  if (['\\', '{', '}', '<', '/*', '*/'].some((part) => line.includes(part))) return null;
  const open: string[] = [];
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (line.slice(i, i + 4).toLowerCase() === 'url(' && line[i + 4] !== '"' && line[i + 4] !== "'") {
      // An unquoted address runs to the first bracket, so it cannot hold quotes or brackets of its own.
      const end = line.indexOf(')', i + 4);
      if (end < 0 || ['"', "'", '('].some((part) => line.slice(i + 4, end).includes(part))) return null;
      i = end;
    } else if (CLOSERS[ch]) open.push(CLOSERS[ch]!);
    else if (ch === ')' || ch === ']') {
      if (open.pop() !== ch) return null;
    } else if (ch === ';' && !open.length) return null;
  }
  return quote || open.length ? null : line;
}

/** A value as the inside of a string. */
function quoted(value: string): string {
  return [...value]
    .map((ch) => {
      if (ch === '\n' || ch === '\r' || ch === '\f') return `\\${ch.codePointAt(0)!.toString(16)} `;
      return '"\'()\\{}'.includes(ch) ? `\\${ch}` : ch;
    })
    .join('');
}

/** The hole that starts at `at`, when it is one property name whose value is text or a number. */
function holeAt(css: string, at: number, values: Record<string, unknown>): { end: number; value: string } | null {
  if (!css.startsWith('{{', at)) return null;
  const close = css.indexOf('}}', at + 2);
  if (close < 0) return null;
  const hole = parseHole(css.slice(at + 2, close));
  if (hole.kind !== 'path' || hole.segments.length !== 1 || !Object.hasOwn(values, hole.segments[0]!)) return null;
  const value = values[hole.segments[0]!];
  return typeof value === 'string' || typeof value === 'number' ? { end: close + 2, value: String(value) } : null;
}

export function fillStyleHoles(css: string, values: Record<string, unknown>): string {
  if (!css.includes('{{')) return css;
  let out = '';
  let quote = '';
  let i = 0;
  while (i < css.length) {
    const hole = holeAt(css, i, values);
    const written = hole ? (quote ? quoted(hole.value) : bare(hole.value)) : null;
    if (hole && written !== null) {
      out += written;
      i = hole.end;
      continue;
    }
    let step = 1;
    if (css[i] === '\\') step = 2;
    else if (quote) {
      if (css[i] === quote || css[i] === '\n') quote = '';
    } else if (css[i] === '"' || css[i] === "'") quote = css[i]!;
    else if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2);
      step = (end < 0 ? css.length : end + 2) - i;
    }
    out += css.slice(i, i + step);
    i += step;
  }
  const lower = out.toLowerCase();
  return ENDS_A_SHEET.some((mark) => lower.includes(mark)) ? css : out;
}

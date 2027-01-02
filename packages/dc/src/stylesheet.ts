/**
 * `{{ name }}` in a template's `<style>`: filled with the render's values,
 * kept inside the place it is written so a value can't add rules.
 */

/** A placeholder; an escape is matched too so an escaped brace is left alone. */
const PLACEHOLDER = /\\[\s\S]|\{\{([^{}]+)\}\}/g;
/** A `url(` whose address is not quoted. */
const BARE_URL = /url\((?!\s*["'])/iy;

const LINE_BREAKS = ['\n', '\r', '\f'];
/** What could end a string or a url(). */
const UNSAFE = new Set(['"', "'", '(', ')', '\\', '{', '}', ...LINE_BREAKS]);
/** What an address may not hold unless it is quoted. */
const NEEDS_QUOTES = ['"', "'", '(', '['];

/** Writes the unsafe characters as CSS escapes. */
const escaped = (value: string): string => Array.from(value, (char) => (UNSAFE.has(char) ? `\\${char.charCodeAt(0).toString(16)} ` : char)).join('');

/** Whether the text of a url() begins with a quote, after any spaces or tabs. */
function quoted(address: string): boolean {
  let at = 0;
  while (address[at] === ' ' || address[at] === '\t') at++;
  return address[at] === '"' || address[at] === "'";
}

/** An unquoted url() holding a quote or an opening bracket. */
function brokenAddress(value: string): boolean {
  return Array.from(value.matchAll(/url\(/gi)).some((found) => {
    const address = value.slice(found.index + found[0].length).split(')', 1)[0]!;
    return !quoted(address) && NEEDS_QUOTES.some((char) => address.includes(char));
  });
}

/** Whether a value holds something that reaches past the place it is written. */
function escapes(value: string): boolean {
  if (value.includes('\\') || value.includes('{') || value.includes('}')) return true;
  // A comment opened here, or one the text around the value would finish.
  if (value.includes('/*') || value.startsWith('*') || value.endsWith('/')) return true;
  return brokenAddress(value);
}

/** Quotes and brackets close, and nothing ends the declaration early. */
function selfContained(value: string): boolean {
  const open: string[] = [];
  let quote = '';
  for (const char of value) {
    if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (char === ';' || char === '{' || char === '}') return false;
    else if (char === '(') open.push(')');
    else if (char === '[') open.push(']');
    else if ((char === ')' || char === ']') && open.pop() !== char) return false;
  }
  return !quote && !open.length;
}

/** A value usable as CSS on its own, or null when it could reach past its declaration. */
function plainValue(value: string): string | null {
  const line = LINE_BREAKS.reduce((text, lineBreak) => text.replaceAll(lineBreak, ' '), value);
  if (escapes(line)) return null;
  // An unquoted address may hold a ";", so it is left out of the check.
  const rest = line.replace(/url\(([^)]*)\)/gi, (whole, address: string) => (quoted(address) ? whole : ''));
  return selfContained(rest) ? line : null;
}

/** The index after the `end` character, skipping escapes; a string also stops at a line break. */
function closing(css: string, from: number, end: string): number {
  for (let at = from; at < css.length; at++) {
    if (css[at] === '\\') at++;
    else if (css[at] === end) return at + 1;
    else if (end !== ')' && css[at] === '\n') return at;
  }
  return css.length;
}

/** Fills the placeholders of a stylesheet. Only text and numbers fill one; anything else leaves it as written. */
export function fillStylesheet(css: string, resolve: (name: string) => unknown): string {
  if (!css.includes('{{')) return css;
  const fill = (text: string, write: (value: string) => string | null): string =>
    text.replace(PLACEHOLDER, (match, name: string | undefined) => {
      const value = name === undefined ? undefined : resolve(name.trim());
      return (typeof value === 'string' || typeof value === 'number' ? write(String(value)) : null) ?? match;
    });
  let out = '';
  let at = 0;
  const take = (end: number, write?: (value: string) => string | null): void => {
    const text = css.slice(at, end);
    out += write ? fill(text, write) : text;
    at = end;
  };
  while (at < css.length) {
    const char = css[at]!;
    BARE_URL.lastIndex = at;
    if (css.startsWith('/*', at)) {
      const end = css.indexOf('*/', at + 2);
      take(end < 0 ? css.length : end + 2);
    } else if (char === '"' || char === "'") take(closing(css, at + 1, char), escaped);
    else if (BARE_URL.test(css)) take(closing(css, BARE_URL.lastIndex, ')'), escaped);
    else if (char === '\\') take(at + 2);
    else if (css.startsWith('{{', at)) {
      const found = /^\{\{[^{}]+\}\}/.exec(css.slice(at));
      // Followed by a background declaration, a bare placeholder reads as a selector.
      if (!found) take(at + 1);
      else take(at + found[0].length, /^ background(-color)?: /i.test(css.slice(at + found[0].length)) ? undefined : plainValue);
    } else take(at + 1);
  }
  return out;
}

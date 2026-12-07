/**
 * Text typed into a number field that takes numbers only, in its own unit:
 * anything else (`3em`, `10pt`, `abc`) changes nothing, and the field says so.
 */

import { readTypedNumber } from '@openartifactsai/ui/number-entry';

/** Letters or spaces: text the number field itself would not take in. */
const FOREIGN = /[\p{L}\s]/u;

/** True when typed text holds letters or spaces, so the field's own number handling cannot read it. */
export function hasForeignText(text: string): boolean {
  return FOREIGN.test(text);
}

/** True for a key that types a letter or a space. */
export function isForeignKey(key: string): boolean {
  return [...key].length === 1 && FOREIGN.test(key);
}

/**
 * The number part of `text`: the text without a trailing `unit` (any case,
 * a space before it allowed). Null when what is left is no number.
 */
export function strictNumberText(text: string, unit: string | undefined, decimal = '.'): string | null {
  let body = text.trim();
  if (unit) {
    const end = body.length - unit.length;
    if (end > 0 && body.slice(end).toLowerCase() === unit.toLowerCase()) body = body.slice(0, end).trimEnd();
  }
  return readTypedNumber(body, decimal) === null ? null : body;
}

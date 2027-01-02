/** How large a slide's file is, and when that is too large to read. */
import { LIMITS } from './limits.ts';

const BASE64_MARK = ';base64,';

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

function base64End(text: string, from: number): number {
  let at = from;
  for (; at < text.length; at++) {
    const code = text.charCodeAt(at);
    const letter = code | 32;
    if (!((letter >= 97 && letter <= 122) || (code >= 47 && code <= 57) || code === 43 || code === 61)) break;
  }
  return at;
}

/** Bytes of a slide's markup, leaving out the bitmaps written into it as base64. */
export function markupBytes(html: string): number {
  let pictures = 0;
  for (let mark = html.indexOf(BASE64_MARK); mark >= 0; ) {
    const start = mark + BASE64_MARK.length;
    const end = base64End(html, start);
    const type = /\bdata:([^"'(),<>]*)$/i.exec(html.slice(Math.max(0, mark - 100), mark))?.[1];
    if (type !== undefined && !/^\s*image\/svg/i.test(type)) pictures += end - start;
    mark = html.indexOf(BASE64_MARK, end);
  }
  return bytesOf(html) - pictures;
}

export interface TooLarge {
  kb: number;
  maxKb: number;
}

/** The size of a slide's file when it is over what the format reads. */
export function slideTooLarge(html: string): TooLarge | undefined {
  if (html.length * 3 <= LIMITS.slideFileBytes) return undefined;
  const over = (bytes: number, max: number): TooLarge | undefined =>
    bytes > max ? { kb: Math.round(bytes / 1024), maxKb: max / 1024 } : undefined;
  return over(bytesOf(html), LIMITS.slideWithPicturesBytes) ?? over(markupBytes(html), LIMITS.slideFileBytes);
}

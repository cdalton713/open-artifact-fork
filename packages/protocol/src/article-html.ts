/**
 * The HTML of an article, read as the tags it is made of: what a page's own article part is (`data-oa-article`), which
 * pictures an article names, and how many animated SVG elements it has. Pure, so the page's server, the daemon and the
 * services it sends to read a text the same way. It reads HTML as a browser writes it (`innerHTML`) and the source of a
 * page a person or an agent wrote; it is no HTML parser: nothing here closes, moves or repairs a tag.
 */
import { ARTICLE_PICTURE_SCHEME } from './send.ts';

/** The attribute of the one element of a page whose content is sent as an article. */
export const ARTICLE_MARK = 'data-oa-article';

export interface HtmlAttribute {
  /** As it is written. */
  name: string;
  /** As it is written, without its quotes: character references are still in it. Null for an attribute without a value. */
  raw: string | null;
}

/** A tag, a comment (or a doctype), or what is inside an element whose content is no HTML (a script). */
export interface HtmlToken {
  kind: 'open' | 'close' | 'comment' | 'raw';
  start: number;
  end: number;
  /** In lower case; empty for a comment. */
  name: string;
  attributes: HtmlAttribute[];
}

/** Elements whose content is text to a browser that runs scripts. `title` is not among them: an SVG's holds HTML. */
const RAW = new Set(['script', 'style', 'textarea', 'noscript', 'iframe', 'xmp', 'noembed', 'noframes']);
const ATTRIBUTE = /[\s/]*([^\s/>=][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/y;

/** Every tag, comment and raw text of `html`, in order; what lies between them is the text. */
export function* htmlTokens(html: string): Generator<HtmlToken> {
  let at = 0;
  while ((at = html.indexOf('<', at)) >= 0) {
    const start = at;
    const next = html[start + 1] ?? '';
    if (next === '!' || next === '?') {
      const close = html.startsWith('<!--', start) ? html.indexOf('-->', start + 4) : html.indexOf('>', start);
      at = close < 0 ? html.length : close + (html.startsWith('<!--', start) ? 3 : 1);
      yield { kind: 'comment', start, end: at, name: '', attributes: [] };
      continue;
    }
    const name = /^<\/?([A-Za-z][^\s/>]*)/.exec(html.slice(start, start + 120))?.[1];
    if (!name) {
      at = start + 1;
      continue;
    }
    const close = next === '/';
    at = start + name.length + (close ? 2 : 1);
    const attributes: HtmlAttribute[] = [];
    for (;;) {
      ATTRIBUTE.lastIndex = at;
      const found = ATTRIBUTE.exec(html);
      if (!found) break;
      attributes.push({ name: found[1]!, raw: found[2] ?? found[3] ?? found[4] ?? null });
      at = ATTRIBUTE.lastIndex;
    }
    const end = html.indexOf('>', at);
    at = end < 0 ? html.length : end + 1;
    const lower = name.toLowerCase();
    yield { kind: close ? 'close' : 'open', start, end: at, name: lower, attributes };
    if (close || !RAW.has(lower) || html[at - 2] === '/') continue;
    const over = new RegExp(`</${lower}(?=[\\s/>])`, 'gi');
    over.lastIndex = at;
    const until = over.exec(html)?.index ?? html.length;
    if (until > at) yield { kind: 'raw', start: at, end: until, name: lower, attributes: [] };
    at = until;
  }
}

const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/** Text with its character references read: the ones a browser writes, and numbered ones. */
export const htmlText = (raw: string): string =>
  raw.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (whole, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });

/** Text as the value of an attribute in double quotes. `<` and `>` too: a reader that looks for the next `>` finds the tag's. */
export const htmlAttribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An attribute's value, read; undefined when it is not there or has none. */
export function attributeOf(token: HtmlToken, name: string): string | undefined {
  const raw = token.attributes.find((attribute) => attribute.name.toLowerCase() === name)?.raw;
  return raw === undefined || raw === null ? undefined : htmlText(raw);
}

/** How many elements of a page's source are marked as its article. What a `<template>` holds is not on the page. */
export function articleMarks(source: string): number {
  let marks = 0;
  let templates = 0;
  for (const token of htmlTokens(source)) {
    if (token.name === 'template') templates = Math.max(0, templates + (token.kind === 'open' ? 1 : -1));
    if (token.kind === 'open' && !templates && token.attributes.some(({ name }) => name.toLowerCase() === ARTICLE_MARK)) marks++;
  }
  return marks;
}

/** The elements of an animated SVG that a service may take out, as they are written. */
export const SVG_COUNTED = ['svg', 'animate', 'animateTransform', 'animateMotion', 'set', 'image'] as const;
export type SvgCounts = Record<(typeof SVG_COUNTED)[number], number>;

/** How many of each there are, whatever the case they are written in. */
export function svgCounts(html: string): SvgCounts {
  const counts: SvgCounts = { svg: 0, animate: 0, animateTransform: 0, animateMotion: 0, set: 0, image: 0 };
  const names = new Map(SVG_COUNTED.map((name) => [name.toLowerCase(), name]));
  for (const { kind, name } of htmlTokens(html)) {
    const counted = kind === 'open' ? names.get(name) : undefined;
    if (counted) counts[counted]++;
  }
  return counts;
}

/**
 * An article's text with an address for each of its pictures ({@link ARTICLE_PICTURE_SCHEME}): in an `<img>`, in an
 * SVG's `<image>`, and in a style's `url(…)`. An `<img>` or `<image>` whose picture has no address leaves the text, and
 * a style's picture becomes `none`. `addressOf` is asked with the tag's name too: a service may treat the ones it does
 * not read itself otherwise. Answers the names without an address, and in how many places they were.
 */
export function withPictureAddresses(html: string, addressOf: (name: string, tag: string) => string | undefined): { html: string; missing: Set<string>; places: number } {
  const missing = new Set<string>();
  let places = 0;
  let out = '';
  let from = 0;
  // The end of an SVG picture that left: what animates it is inside it.
  let dropping = 0;
  for (const token of htmlTokens(html)) {
    if (dropping) {
      if (token.name === 'image' && token.kind !== 'raw') dropping += token.kind === 'open' ? 1 : -1;
      if (!dropping) from = token.end;
      continue;
    }
    if (token.kind !== 'open') continue;
    const tag = html.slice(token.start, token.end);
    if (!tag.includes(ARTICLE_PICTURE_SCHEME)) continue;
    const isPicture = token.name === 'img' || token.name === 'image';
    let gone = false;
    const filled = tag
      .replace(new RegExp(`url\\((?:&quot;|'|&#39;)?${ARTICLE_PICTURE_SCHEME}([A-Za-z0-9_-]+)(?:&quot;|'|&#39;)?\\)`, 'g'), (whole, name: string) => {
        if (addressOf(name, token.name)) return whole;
        missing.add(name);
        places++;
        return 'none';
      })
      .replace(new RegExp(`${ARTICLE_PICTURE_SCHEME}([A-Za-z0-9_-]+)`, 'g'), (_, name: string) => {
        const address = addressOf(name, token.name);
        if (!address) {
          missing.add(name);
          gone = true;
        }
        return htmlAttribute(address ?? '');
      });
    if (gone) places++;
    out += html.slice(from, token.start);
    from = token.end;
    if (!gone || !isPicture) out += filled;
    else if (token.name === 'image' && !tag.endsWith('/>')) dropping = 1;
  }
  return { html: dropping ? out : out + html.slice(from), missing, places };
}

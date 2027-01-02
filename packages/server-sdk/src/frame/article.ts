/**
 * The article part of a page (`data-oa-article`) as text: what WeChat would do to it, and the HTML that is sent. Pure:
 * frame/article-action.ts reads the part in Chrome and hands it here with what it knows of each picture.
 *
 * What WeChat keeps and removes was found by the xiaoer-wx-svg project by Jane-xiaoer
 * (https://github.com/Jane-xiaoer/xiaoer-wx-svg, docs/wechat-svg-rules.md), which tested it on a real account.
 */
import { attributeOf, htmlAttribute, htmlText, htmlTokens, svgCounts, type HtmlToken, type SvgCounts } from '@openartifactsai/protocol';

/** WeChat takes less than this of text, and at most this much of a picture in it. */
export const ARTICLE_MAX_BYTES = 1_000_000;
export const ARTICLE_PICTURE_MAX_BYTES = 1_000_000;
const ARTICLE_MAX_CHARACTERS = 50_000;
/** About how long a picture's address at WeChat is, in the text. */
const ADDRESS_BYTES = 160;
export const ARTICLE_DIGEST_CHARACTERS = 120;

/** What an address in the article leads to. */
export type PictureFact =
  /** A file of the folder or an upload; `mime` is null for one that is no picture made of pixels. */
  | { kind: 'file'; name: string; bytes: number; mime: string | null }
  | { kind: 'missing'; name: string }
  /** A picture that is at WeChat already. */
  | { kind: 'there' }
  | { kind: 'remote' }
  | { kind: 'data' };

export interface ArticleProblem {
  code: string;
  /** `error`: WeChat removes it, refuses it, or it shows broken. `warning`: it goes without harm. */
  severity: 'error' | 'warning';
  message: string;
  count: number;
  /** The first of them, as it is in the page. */
  sample: string;
}

export interface ArticleReport {
  bytes: number;
  characters: number;
  /** How many different ones. */
  pictures: number;
  counts: SvgCounts;
  problems: ArticleProblem[];
}

// ---- pictures -------------------------------------------------------------------------------------------------------

const STYLE_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*?))\s*\)/gi;
const isReference = (value: string): boolean => value.trim().startsWith('#');

/** The attribute of a tag that is a picture's address. */
function pictureAttribute(tag: HtmlToken, name: string): boolean {
  return (tag.name === 'img' && name === 'src') || (tag.name === 'image' && (name === 'href' || name === 'xlink:href'));
}

/** The addresses in an inline style, without references to an element of the page. */
const styleAddresses = (style: string): string[] => [...style.matchAll(STYLE_URL)].map((m) => (m[1] ?? m[2] ?? m[3] ?? '').trim()).filter((address) => address && !isReference(address));

/** Every picture address a tag has. */
function addressesIn(tag: HtmlToken): string[] {
  return tag.attributes.flatMap(({ name, raw }) => {
    if (!raw) return [];
    const lower = name.toLowerCase();
    if (lower === 'style') return styleAddresses(htmlText(raw));
    return pictureAttribute(tag, lower) && !isReference(htmlText(raw)) ? [htmlText(raw).trim()] : [];
  });
}

/** Every picture address of the article, each once, in order. */
export function articleAddresses(html: string): string[] {
  const found = new Set<string>();
  for (const token of htmlTokens(html)) if (token.kind === 'open') for (const address of addressesIn(token)) found.add(address);
  return [...found];
}

// ---- text -----------------------------------------------------------------------------------------------------------

const UNREAD = new Set(['script', 'style', 'title', 'desc', 'template', 'noscript']);
const INLINE = new Set(['a', 'abbr', 'b', 'code', 'del', 'em', 'font', 'i', 'ins', 'kbd', 'mark', 's', 'small', 'span', 'strong', 'sub', 'sup', 'tspan', 'u', 'wbr']);
/** Between two SVG texts: nothing where a line is set a character at a time, else a space. */
const PIECE = '\u0001';
const WIDE = '[\\u2e80-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff\\uff00-\\uffef]';

/** What a reader sees of the article, in one line. */
export function articleWords(html: string): string {
  let words = '';
  let from = 0;
  const closed: string[] = [];
  for (const token of htmlTokens(html)) {
    if (!closed.length) words += htmlText(html.slice(from, token.start));
    from = token.end;
    if (token.kind === 'raw' || token.kind === 'comment') continue;
    if (UNREAD.has(token.name)) {
      if (token.kind === 'open') closed.push(token.name);
      else if (closed.at(-1) === token.name) closed.pop();
    } else if (token.name === 'text') words += PIECE;
    else if (!INLINE.has(token.name) && !closed.length) words += ' ';
  }
  words += htmlText(html.slice(from));
  return words
    .replace(new RegExp(`\\s*${PIECE}[\\s${PIECE}]*`, 'g'), PIECE)
    .replace(new RegExp(`(?<=${WIDE})${PIECE}|${PIECE}(?=${WIDE})`, 'g'), '')
    .replace(new RegExp(PIECE, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether there is nothing to send: no element at all, or none that shows words, a picture or an SVG. */
export function isEmptyArticle(html: string): boolean {
  if (![...htmlTokens(html)].some(({ kind }) => kind === 'open')) return true;
  return !articleWords(html) && !articleAddresses(html).length && !svgCounts(html).svg;
}

// ---- the rules ------------------------------------------------------------------------------------------------------

const REMOVED = new Map(
  ['filter', 'linearGradient', 'radialGradient', 'mask', 'clipPath', 'pattern', 'foreignObject', 'use'].map((name) => [name.toLowerCase(), name]),
);
const MEDIA = new Set(['audio', 'mpvoice', 'iframe', 'video', 'canvas', 'embed', 'object']);
const ANIMATION = new Set(['animate', 'set', 'animatetransform', 'animatemotion', 'animatecolor']);
/** `name.end`, `name.begin+1s`, `name.click`: an animation timed by another element. */
const SYNCBASE = /^[A-Za-z_][\w-]*\.[A-Za-z]/;

/** Whether an attribute points at another element by its id. */
function refersToId(name: string, value: string): boolean {
  if (/url\(\s*["']?#/i.test(value)) return true;
  if (name === 'href' || name === 'xlink:href') return isReference(value);
  return (name === 'begin' || name === 'end') && value.split(';').some((time) => SYNCBASE.test(time.trim()));
}

const short = (text: string): string => {
  const line = [...text.replace(/\s+/g, ' ').trim()];
  return line.length > 120 ? `${line.slice(0, 119).join('')}…` : line.join('');
};
const MB = (bytes: number): string => `${(bytes / 1_000_000).toFixed(2)} MB`;

/**
 * What the article holds and what WeChat would do to it. `factOf` says what an address leads to; `cover` is what
 * `data-cover` names, when it names something.
 */
export function inspectArticle(html: string, factOf: (address: string) => PictureFact, cover?: PictureFact): ArticleReport {
  const problems = new Map<string, ArticleProblem>();
  const say = (code: string, severity: ArticleProblem['severity'], sample: string, message: string, key = code): void => {
    const known = problems.get(key);
    if (known) known.count++;
    else problems.set(key, { code, severity, message, count: 1, sample: short(sample) });
  };
  const sayPicture = (address: string): void => {
    const fact = factOf(address);
    if (fact.kind === 'missing') say('picture_missing', 'error', address, 'A picture is neither a file of the folder nor an upload of the artifact.');
    else if (fact.kind === 'remote') say('remote_picture', 'error', address, 'WeChat shows no picture from another site. Put the file in the folder and name it by its relative path.');
    else if (fact.kind === 'data') say('data_picture', 'error', address, 'WeChat shows no picture written into the page (data: or blob:). Save it as a file of the folder.');
    else if (fact.kind === 'file' && fact.mime !== 'image/png' && fact.mime !== 'image/jpeg') say('picture_type', 'error', fact.name, 'WeChat takes only PNG and JPEG pictures in an article.');
    else if (fact.kind === 'file' && fact.bytes > ARTICLE_PICTURE_MAX_BYTES) say('picture_size', 'error', `${fact.name} (${MB(fact.bytes)})`, 'A picture is over 1 MB. Make it smaller, or save it as a JPEG.');
  };

  for (const token of htmlTokens(html)) {
    if (token.kind !== 'open') continue;
    const tag = html.slice(token.start, token.end);
    const removed = REMOVED.get(token.name);
    if (token.name === 'style') say('style_element', 'error', tag, 'WeChat removes <style>. Write styles in style attributes.');
    else if (token.name === 'script') say('script_element', 'error', tag, 'WeChat removes <script>. Move with SMIL (animate, animateTransform, set).');
    else if (removed) say('svg_element', 'error', tag, `WeChat removes <${removed}>, or what it does.`, `svg_element ${removed}`);
    else if (MEDIA.has(token.name)) say('media_element', 'error', tag, token.name === 'mpvoice' ? 'WeChat refuses the whole article for an <mpvoice>. Add sound in its own editor.' : `<${token.name}> does not work in a WeChat article.`, `media_element ${token.name}`);

    for (const { name, raw } of token.attributes) {
      const lower = name.toLowerCase();
      const value = htmlText(raw ?? '');
      const sample = raw === null ? name : `${name}="${value}"`;
      if (/^on[a-z]/.test(lower)) say('event_attribute', 'error', sample, 'WeChat removes event attributes. An animation can begin on click or touchstart.');
      else if (lower === 'id') say('id', 'warning', sample, 'WeChat removes every id. Nothing may depend on one.');
      else if (lower === 'class') say('class', 'warning', sample, 'A class does nothing in an article, where no stylesheet goes along.');
      if (lower === 'xlink:href') say('xlink_href', 'error', sample, 'WeChat removes xlink:href. Write href.');
      if (refersToId(lower, value)) say('id_reference', 'error', sample, 'It refers to an id, and WeChat removes every id. Write the thing in place, and time an animation in seconds or on click.');
    }
    if (ANIMATION.has(token.name)) {
      const animated = attributeOf(token, 'attributename')?.trim().toLowerCase();
      if (animated === 'fill-opacity') say('fill_opacity_animation', 'error', tag, 'WeChat removes an animation of fill-opacity. Animate opacity.');
      if (animated === 'href' || animated === 'xlink:href') say('picture_animation', 'error', tag, 'An animation of a picture address is not sent: its pictures do not go along. Lay the pictures over each other and animate opacity.');
    }
    addressesIn(token).forEach(sayPicture);
  }

  const pictures = articleAddresses(html).length;
  const words = articleWords(html);
  const characters = [...words].length;
  const sent = articleHtml(html, { nameOf: (address) => (factOf(address).kind === 'file' ? 'x'.repeat(ADDRESS_BYTES) : undefined) });
  const bytes = Buffer.byteLength(sent);
  if (isEmptyArticle(html)) say('empty', 'error', '', 'The article part is empty: nothing of it can be sent.');
  if (bytes >= ARTICLE_MAX_BYTES) say('too_large', 'error', MB(bytes), 'WeChat takes less than 1 MB of text, its markup and picture addresses included.');
  if (characters > ARTICLE_MAX_CHARACTERS) say('too_long', 'error', `${characters}`, 'WeChat takes at most 50,000 characters.');
  if (cover && (cover.kind !== 'file' || (cover.mime !== 'image/png' && cover.mime !== 'image/jpeg'))) {
    say('cover', 'error', 'name' in cover ? cover.name : '', 'data-cover names no PNG or JPEG file of the folder.');
  } else if (!cover && !pictures) say('no_cover', 'warning', '', 'WeChat wants a cover, and the article has no picture to use. Name one in data-cover, or choose one when sending.');
  return { bytes, characters, pictures, counts: svgCounts(html), problems: [...problems.values()].sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning')) };
}

// ---- what is sent ---------------------------------------------------------------------------------------------------

/** Attributes that mean nothing outside the page: its own marks, handlers, and other sizes of a picture. */
const LEFT_BEHIND = /^(?:on[a-z].*|class|srcset|sizes|nonce|contenteditable|data-oa-.*|data-open-artifacts?-.*)$/;
/** What a WeChat reader can open from an article. */
const opensInWeChat = (href: string): boolean => /^https?:\/\/mp\.weixin\.qq\.com\/(?:s[/?]|mp\/appmsgalbum\?)/i.test(href);
const bare = (text: string): string => text.trim().toLowerCase().replace(/^(https?:\/\/|mailto:)/, '').replace(/\/$/, '');
const LINKS_TITLE: Readonly<Record<string, string>> = { en: 'Links', zh: '参考链接', ja: '参考リンク', ko: '참고 링크' };

/**
 * The article as it is sent: without comments, scripts, stylesheets, and attributes that mean nothing outside the page,
 * each picture that has a name under that name (`nameOf`), the SVG otherwise as it is. An id goes unless something
 * refers to it. With `links: 'notes'` a link's words stay, and its address goes in a numbered list at the end.
 */
export function articleHtml(html: string, options: { nameOf: (address: string) => string | undefined; links?: 'keep' | 'notes'; language?: string }): string {
  const referred = new Set<string>();
  for (const token of htmlTokens(html)) {
    for (const { name, raw } of token.attributes) {
      const lower = name.toLowerCase();
      const value = htmlText(raw ?? '');
      for (const m of value.matchAll(/url\(\s*["']?#([^"')\s]+)/gi)) referred.add(m[1]!);
      if ((lower === 'href' || lower === 'xlink:href') && isReference(value)) referred.add(value.trim().slice(1));
      if (lower === 'begin' || lower === 'end') for (const time of value.split(';')) if (SYNCBASE.test(time.trim())) referred.add(time.trim().split('.')[0]!);
    }
  }
  const listed = new Map<string, { number: number; words: string }>();
  /** The links that are open, and what becomes of each. */
  const links: { href?: string; kept: boolean; at: number }[] = [];
  let svg = 0;
  let out = '';
  let from = 0;
  let skipping = '';
  for (const token of htmlTokens(html)) {
    if (!skipping) out += html.slice(from, token.start);
    from = token.end;
    if (skipping) {
      if (token.kind === 'close' && token.name === skipping) skipping = '';
      continue;
    }
    if (token.kind === 'comment') continue;
    if (token.kind === 'raw') {
      out += html.slice(token.start, token.end);
      continue;
    }
    if (token.name === 'script' || token.name === 'style') {
      if (token.kind === 'open' && !html.slice(token.start, token.end).endsWith('/>')) skipping = token.name;
      continue;
    }
    if (token.name === 'svg') svg = Math.max(0, svg + (token.kind === 'open' ? 1 : -1));
    if (token.name === 'a' && options.links === 'notes') {
      if (token.kind === 'open') {
        const href = (attributeOf(token, 'href') ?? attributeOf(token, 'xlink:href'))?.trim();
        const kept = !!href && opensInWeChat(href);
        links.push({ ...(href ? { href } : {}), kept, at: out.length });
        if (!kept) continue;
      } else {
        const link = links.pop();
        if (link && !link.kept) {
          const words = articleWords(out.slice(link.at));
          if (link.href && /^(?:https?|mailto):/i.test(link.href) && bare(words) !== bare(link.href)) {
            let entry = listed.get(link.href);
            if (!entry) listed.set(link.href, (entry = { number: listed.size + 1, words }));
            if (!svg) out += `<sup>[${entry.number}]</sup>`;
          }
          continue;
        }
      }
    }
    if (token.kind === 'close') {
      out += html.slice(token.start, token.end);
      continue;
    }
    const attributes = token.attributes.flatMap(({ name, raw }) => {
      const lower = name.toLowerCase();
      if (LEFT_BEHIND.test(lower) || (lower === 'id' && !referred.has(htmlText(raw ?? '')))) return [];
      if (raw === null) return [name];
      let value = raw;
      if (pictureAttribute(token, lower)) {
        const named = options.nameOf(htmlText(raw).trim());
        if (named) value = htmlAttribute(named);
      } else if (lower === 'style' && /url\(/i.test(raw)) {
        value = htmlAttribute(htmlText(raw).replace(STYLE_URL, (whole, double?: string, single?: string, plain?: string) => {
          const named = options.nameOf((double ?? single ?? plain ?? '').trim());
          return named ? `url(${named})` : whole;
        }));
      }
      // As the page wrote it, but safe between double quotes and for a reader that looks for the tag's next `>`.
      return [`${name}="${value.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`];
    });
    const end = html.slice(token.start, token.end).endsWith('/>') ? '/>' : '>';
    out += `<${[html.slice(token.start + 1, token.start + 1 + token.name.length), ...attributes].join(' ')}${end}`;
  }
  if (!skipping) out += html.slice(from);
  const lines = [...listed].map(([href, { number, words }]) => `[${number}] ${words ? `${short(words)}: ` : ''}${href.replace(/^mailto:/i, '')}`);
  const title = LINKS_TITLE[(options.language ?? 'en').slice(0, 2)] ?? LINKS_TITLE.en;
  const list = lines.length ? [`<strong>${title}</strong>`, ...lines.map(htmlAttribute)].map((line) => `<p>${line}</p>`).join('') : '';
  return (out + list).trim();
}

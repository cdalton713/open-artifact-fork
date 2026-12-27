/**
 * A doc, or one tab of it, as an article: HTML for a service or an editor that takes the text into one of its own (a
 * WeChat draft, a blog's editor). Those throw away a page's stylesheet, so every style is inline and short, there is no
 * `<style>`, `class`, `id`, `position` or script. A link inside the doc is left as words, as they can't go to a place in a
 * text, and a table of contents is left out. It stands on a white page whatever the doc's own page is, so the theme's colours are made
 * readable there.
 *
 * A picture is `<img src="oa-picture:p1">` and an entry of {@link Article.pictures}: whoever makes the article gives it
 * a file or an address. Charts, diagrams and SVG uploads come as SVG text and a cropped picture with its crop: those
 * have to be made into a bitmap first ({@link needsMaking}), as no such service takes an SVG. So does a code block that
 * shows a Mermaid diagram or a formula, and a formula in a line of text: it comes as its source, which a browser draws ({@link articleDrawingPage}), and
 * the article is then written again with what was drawn ({@link ArticleRequest.drawn}).
 *
 * It runs in the type server and in the browser: no Node or DOM APIs.
 */
import { sha256Hex } from '@openartifactsai/live-store';
import { ARTICLE_PICTURE_SCHEME, type SendNote } from '@openartifactsai/protocol/send';
import { imageInfo, isVideoMime, type PictureCrop, validPictureSize } from './blobs.ts';
import { mediaLabel } from './chip-text.ts';
import { isContents } from './contents.ts';
import { type DrawnCode, drawnCodeAlt, type DrawnKind, FORMULA_CSS, isDrawn, isPreview, isSourceNote, lineToDraw, type LineLook, liveKind, noteSource, PICTURED_TEXT, previewBlocks, toDrawHtml } from './drawn-code.ts';
import {
  columnWidths,
  type DocLanguage,
  embedOf,
  escapeAttr,
  escapeXml,
  exportMarkColors,
  ExportNotes,
  type ExportNote,
  type ExportSource,
  headingNumbersOf,
  headingOf,
  hexColor,
  imageAlignOf,
  imageOf,
  isLineFormula,
  linkOf,
  noteEmbed,
  notePending,
  opensWithName,
  pictureOnlyAlign,
  plainText,
  type Segment,
  segmentsOf,
  SIZE_SHARE,
  spanOf,
  xmlSafe,
} from './export-source.ts';
import { footnotesForPrint, noteKeyOf } from './footnotes.ts';
import { hostedVideoOf, UNTITLED_VIDEO } from './hosted-video.ts';
import { type Atom, type Block, type Inline, isAtom, type Marks, walk } from './model.ts';
import { DEVICE_FONTS, type DocFont, fontKindOf, isDeviceFont, isDocFont, isFontSize, lightTextOn, luminanceOf, storedBlockStyle } from './styles.ts';
import { mixHex, resolveDocTheme, type ResolvedTheme, type ThemeStyleKey } from './theme.ts';
import { pageFont, standaloneSvg } from './visual-svg.ts';

export interface ArticlePicture {
  /** `p1`, `p2`, …, as the HTML names it. The same picture used twice is one entry. */
  name: string;
  /** A fingerprint of what it shows, 32 hex digits: the same picture has the same one every time. */
  key: string;
  /** `video`: the still picture of a YouTube video, by its id. `code`: a diagram or formula, by its source. */
  source: { kind: 'blob'; ref: string } | { kind: 'svg'; svg: string } | { kind: 'video'; id: string } | { kind: 'code'; draw: DrawnKind; text: string } | { kind: 'code'; draw: 'latex-inline'; text: string; look: LineLook };
  /** The part of it to show. */
  crop?: PictureCrop;
  /** The type of the source; what is made of it has its own. */
  mime: string;
  alt: string;
  /** Its own size in CSS pixels, the crop's when it has one; 0 when it is not known. */
  w: number;
  h: number;
}

export interface Article {
  title: string;
  /** The first words of the text, up to {@link DIGEST_MAX} characters. */
  digest: string;
  language: DocLanguage;
  html: string;
  /** How many characters a reader sees. */
  characters: number;
  pictures: ArticlePicture[];
  notes: SendNote[];
}

export interface ArticleRequest {
  /** `notes`: links leave the text for a numbered list at the end; `keep`: they stay. */
  links: 'notes' | 'keep';
  /** What the first heading may say besides the title to be the title over again: the doc's name, the tab's. */
  names?: readonly string[];
  /** Pictures that could not be made, by key: left out and counted. */
  without?: ReadonlySet<string>;
  /**
   * What became of the diagrams and formulas, by key: `broken` for a source that says nothing to draw. One that is not
   * here was not drawn, and its source is in the text and counted. Left out, all of them are still to be drawn.
   */
  drawn?: ReadonlyMap<string, DrawnCode | 'broken'>;
  /** Whether a YouTube video's still picture can be had; default: whether `source.still` has it. */
  hasStill?: (id: string) => boolean;
  /** Where a video kept in the doc can be watched; without it, its name alone is left. */
  videoAddress?: (ref: string) => string | undefined;
}

export const DIGEST_MAX = 120;

/** Whether a picture is a bitmap only once someone draws it: an SVG, a diagram or formula, or part of a picture. */
export const needsMaking = (picture: Pick<ArticlePicture, 'source' | 'crop'>): boolean => picture.source.kind === 'svg' || isCodePicture(picture) || !!picture.crop;

type CodeSource = Extract<ArticlePicture['source'], { kind: 'code' }>;

/** Whether a picture is a diagram or a formula, which only a browser can draw. */
export const isCodePicture = <T extends Pick<ArticlePicture, 'source'>>(picture: T): picture is T & { source: CodeSource } => picture.source.kind === 'code';

/** The longest side of an uploaded picture made again for an article, in pixels. */
export const MADE_PICTURE_MAX = 2560;

/** WeChat shows a picture at most this wide, and makes a wider one smaller itself. */
const SHOWN_WIDTH = 1080;
/** The longest side a drawing is made with. */
const DRAWN_MAX = 8192;

/**
 * How many pixels a drawing `w` by `h` is made with, for each of its own: three, as the screen of a phone has. One
 * that would then be wider than {@link SHOWN_WIDTH} is made exactly twice that. WeChat halves it, which keeps small
 * words sharp where an uneven share such as 1520 to 1080 blurs them, and opened large it still has every pixel.
 */
export function drawnScale(w: number, h: number): number {
  const wide = w * 3 <= SHOWN_WIDTH ? w * 3 : SHOWN_WIDTH * 2;
  return Math.min(wide / w, DRAWN_MAX / Math.max(w, h));
}

/** `html` with each picture's address in place of its name. */
export const placeArticlePictures = (html: string, addressOf: (name: string) => string): string =>
  html.replace(/<img src="oa-picture:(p\d+)"/g, (_, name: string) => `<img src="${escapeAttr(addressOf(name))}"`);

const utf8 = new TextEncoder();
const keyOf = (text: string): string => sha256Hex(utf8.encode(text)).slice(0, 32);

/** The key of an upload shown whole is its id, which is its bytes' own hash. */
function pictureKey(source: Exclude<ArticlePicture['source'], CodeSource>, ref: string | undefined, crop: PictureCrop | undefined): string {
  if (crop) return keyOf(`${(ref ?? '').replace(/^blob\//, '')} ${crop.x} ${crop.y} ${crop.w} ${crop.h}`);
  if (source.kind === 'svg') return keyOf(source.svg);
  const id = source.kind === 'video' ? `youtube ${source.id}` : source.ref.replace(/^blob\//, '');
  return /^[0-9a-f]{32}$/.test(id) ? id : keyOf(id);
}

// ---- colours --------------------------------------------------------------------------------------------------------

const PAPER = '#ffffff';
/** The contrast body text needs to be read comfortably (WCAG AA). */
const READABLE = 4.5;

function contrast(one: string, other: string): number {
  const [a, b] = [luminanceOf(one) ?? 0, luminanceOf(other) ?? 0];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** `ink`, moved toward black (white on a dark fill) until it can be read on `fill`. */
function readable(ink: string, fill: string): string {
  const end = lightTextOn(fill) ? '#ffffff' : '#000000';
  for (let step = 0; step < 10; step++) {
    const color = mixHex(ink, end, step / 10);
    if (contrast(color, fill) >= READABLE) return color;
  }
  return end;
}

/** `fill`, made pale enough for `ink` to be read on it. */
function pale(fill: string, ink: string): string {
  for (let step = 0; step < 10; step++) {
    const color = mixHex(fill, PAPER, step / 10);
    if (contrast(ink, color) >= READABLE) return color;
  }
  return PAPER;
}

interface Look {
  text: string;
  muted: string;
  link: string;
  line: string;
  /** A table's header cells. */
  head: string;
  /** Behind code. */
  surface: string;
  styles: ResolvedTheme['styles'];
}

function lookOf(source: ExportSource): Look {
  const { colors, styles } = resolveDocTheme(source.theme, false);
  const text = readable(colors.text, PAPER);
  return {
    text,
    muted: readable(colors.muted, PAPER),
    link: readable(colors.accent, PAPER),
    line: contrast(colors.lines, PAPER) < 1.15 ? '#dddddd' : colors.lines,
    head: pale(colors.header, text),
    surface: pale(colors.surface, text),
    styles,
  };
}

// ---- diagrams and formulas -----------------------------------------------------------------------------------------

/**
 * How long the lines are that a formula is drawn on, in CSS pixels: a wider one is made smaller, or broken. Most read an
 * article on a phone, where a picture of a longer line, its number at the far end, would leave the formula tiny.
 */
const FORMULA_LINE = 480;

/** The type of the text around a drawing. */
function typeOf(source: ExportSource, look = lookOf(source)): { font: string; size: number; ink: string } {
  return { font: pageFont(source.fonts.text), size: look.styles.body?.size ?? BODY_SIZE, ink: look.text };
}

/** Two drawings with one key look alike: a diagram has colours of its own, a formula the text's. */
function codeKey(source: CodeSource, { font, size, ink }: ReturnType<typeof typeOf>): string {
  const { draw, text } = source;
  if (draw === 'latex-inline') return keyOf(JSON.stringify([draw, text, font, source.look]));
  return keyOf(JSON.stringify([draw, text, font, size, ...(draw === 'latex' ? [ink] : [])]));
}

/** A page with the diagrams and formulas among `pictures` on it, for a browser to draw (`leftToDraw`) and take a picture of each. */
export function articleDrawingPage(source: ExportSource, pictures: readonly ArticlePicture[]): string {
  const { font, size, ink } = typeOf(source);
  const code = pictures.filter(isCodePicture).map(({ source: code }) => (code.draw === 'latex-inline' ? lineToDraw(code.text, code.look) : toDrawHtml(code.draw, code.text)));
  return `<!doctype html>
<html lang="${source.language}">
<head>
<style>
body { margin: 0; background: ${PAPER}; color: ${ink}; font: ${size}px/1.6 ${font}; }
main { width: ${FORMULA_LINE}px; }
figure { margin: 0; }
${FORMULA_CSS}
</style>
</head>
<body><main>${code.join('')}</main></body>
</html>
`;
}

// ---- words ----------------------------------------------------------------------------------------------------------

const LINKS_TITLE: Record<DocLanguage, string> = { en: 'Links', zh: '参考链接', ja: '参考リンク', ko: '참고 링크' };

const styleAttr = (css: readonly (string | false | undefined)[]): string => {
  const kept = css.filter(Boolean);
  return kept.length ? ` style="${escapeAttr(kept.join(';'))}"` : '';
};

/** Only what a reader follows from an article: the web and mail. */
function outsideLink(href: string | undefined, source: ExportSource): string | undefined {
  const to = linkOf(href, source);
  return to && 'href' in to && /^(https?|mailto):/i.test(to.href) ? to.href : undefined;
}

/**
 * What a WeChat reader can open from an article: another article, or an album of them. WeChat takes a link to another
 * site out of the text, and refuses the whole text for one to any other page of its own.
 */
const opensInWeChat = (href: string): boolean => /^https?:\/\/mp\.weixin\.qq\.com\/(?:s[/?]|mp\/appmsgalbum\?)/i.test(href);

/** Whether a link's words already are its address, so a list at the end has nothing to add. */
function saysAddress(words: string, href: string): boolean {
  const bare = (text: string) => text.trim().toLowerCase().replace(/^(https?:\/\/|mailto:)/, '').replace(/\/$/, '');
  return bare(words) === bare(href);
}

/** Code keeps its line breaks and indentation where an editor drops `white-space` too. */
const codeHtml = (text: string): string =>
  escapeXml(text.replaceAll('\t', '    '))
    .replace(/^ +| {2,}/gm, spaces => '\u00a0'.repeat(spaces.length))
    .replaceAll('\n', '<br>');

/** The characters a reader sees in `html` this file wrote: every `<` and `>` in it is a tag's. */
const charactersIn = (html: string): number => Array.from(html.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot);/g, '.')).length;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** The first `max` UTF-16 units of `text`, cut between words or sentences where there is a place near the end. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let head = text.slice(0, max - 1);
  if (/[\ud800-\udbff]$/.test(head)) head = head.slice(0, -1);
  const word = head.lastIndexOf(' ');
  if (word > max * 0.8 && /[A-Za-z0-9]$/.test(head) && /^[A-Za-z0-9]/.test(text.slice(head.length))) head = head.slice(0, word);
  return `${head.trimEnd()}…`;
}

/** The words of a block as its line reads, chips included, without pictures. */
function wordsOf(block: Block, source: ExportSource): string {
  const words = (block.inline ?? []).filter(item => !isAtom(item) || (item.atom !== 'media' && item.atom !== 'footnote'));
  return segmentsOf(words, source, new ExportNotes()).map(segment => segment.text).join('');
}

/** How each language writes a date; a doc in English keeps the one its other files have. */
const DATES: Record<DocLanguage, string> = { en: 'en-US', zh: 'zh-CN', ja: 'ja-JP', ko: 'ko-KR' };

/** What stands between the parts of a line such as "Oct 31, 2026 · Ann · Draft". */
const BETWEEN = /[·•|｜]/;

/** Someone named only `You`: the doc's owner, on a computer that was told no name. */
const isNameless = (item: Inline, source: ExportSource): boolean =>
  isAtom(item) && item.atom === 'mention' && !item.attrs?.ref && item.attrs?.principal === 'owner' && String(item.attrs?.name ?? source.names.owner ?? '') === 'You';

/** A line without a nameless owner who is a part of it by themselves: `You` is nobody to those who read the article. */
function withoutNameless(line: Inline[], source: ExportSource): Inline[] {
  let out = line;
  for (let at = out.findIndex(item => isNameless(item, source)); at >= 0; at = out.findIndex((item, index) => index > at && isNameless(item, source))) {
    const space = (item: Inline | undefined) => !!item && !isAtom(item) && !item.ch.trim();
    const between = (item: Inline | undefined) => !!item && !isAtom(item) && BETWEEN.test(item.ch);
    let from = at;
    let to = at + 1;
    while (space(out[from - 1])) from--;
    while (space(out[to])) to++;
    const opens = from === 0;
    const closes = to === out.length;
    if (!(opens || between(out[from - 1])) || !(closes || between(out[to]))) continue;
    // One separator goes with the name: the one after it, or the one before the last part.
    if (!closes) for (to++; space(out[to]); to++);
    else if (!opens) for (from--; space(out[from - 1]); from--);
    // The space before what follows is the one that stood before the name.
    if (!closes && !opens) from = at;
    out = [...out.slice(0, from), ...out.slice(to)];
    at = from - 1;
  }
  return out;
}

/** The doc as someone reads it who has never seen the page: its dates in its own language, and nobody called `You`. */
function forReaders(source: ExportSource): ExportSource {
  const read = (blocks: Block[]): Block[] =>
    blocks.flatMap(block => {
      const inline = block.inline?.some(item => isNameless(item, source)) ? withoutNameless(block.inline, source) : block.inline;
      if (inline !== block.inline && !inline!.length) return [];
      return [inline !== block.inline || block.children ? { ...block, ...(inline ? { inline } : {}), ...(block.children ? { children: read(block.children) } : {}) } : block];
    });
  return { ...source, dates: DATES[source.language], tabs: source.tabs.map(tab => ({ ...tab, blocks: read(tab.blocks) })) };
}

/** A line of who and when, such as "Oct 31, 2026 · Ann · Draft": chips by themselves, or among parts. */
function isByline(block: Block): boolean {
  const items = (block.inline ?? []).filter(item => isAtom(item) || item.ch.trim());
  const chips = items.filter(item => isAtom(item) && (item.atom === 'date' || (item.atom === 'mention' && !item.attrs?.ref)));
  return chips.length > 0 && (items.every(isAtom) || items.some(item => !isAtom(item) && BETWEEN.test(item.ch)));
}

/** The doc without a first heading that is its title over again (`names`: what else that may say). */
function withoutTitle(source: ExportSource, names: readonly string[]): ExportSource {
  const [first, ...rest] = source.tabs;
  const blocks = trimmed(first?.blocks ?? []);
  return first && repeatsTitle(blocks[0], source, names) ? { ...source, tabs: [{ ...first, blocks: blocks.slice(1) }, ...rest] } : source;
}

/** The words of the heading the blocks open with; '' when they open with something else. */
export function openingHeading(blocks: Block[]): string {
  const [first] = trimmed(blocks);
  return first && headingOf(first) ? oneLine(plainText(first)) : '';
}

/** Whether a block is a heading that says the title, which a service shows above the text itself. */
function repeatsTitle(block: Block | undefined, source: ExportSource, names: readonly string[]): boolean {
  if (!block || !headingOf(block)) return false;
  const words = oneLine(plainText(block));
  return !!words && [source.title, ...names].some(name => oneLine(name) === words);
}

/**
 * What the text opens with, up to {@link DIGEST_MAX} characters: its paragraphs, lists and quotes, or its headings when
 * it has nothing else. The title over again (`names`: what else that may say) is not part of it, nor is a line of who
 * and when, unless that is all there is.
 */
export function articleDigest(given: ExportSource, names: readonly string[] = []): string {
  const source = withoutTitle(forReaders(given), names);
  const read = (headings: boolean, bylines = false): string => {
    let out = '';
    const visit = (blocks: Block[]): void => {
      for (const block of blocks) {
        if (out.length > DIGEST_MAX) return;
        if (block.type === 'table' || block.type === 'figure' || noteKeyOf(block) !== null) continue;
        if (block.type === 'paragraph' && !!headingOf(block) === headings && (bylines || !isByline(block))) out = oneLine(`${out} ${wordsOf(block, source)}`);
        if (block.children) visit(block.children);
      }
    };
    for (const tab of source.tabs) visit(tab.blocks);
    return out;
  };
  return cut(xmlSafe(read(false) || read(true) || read(false, true)), DIGEST_MAX);
}

/** An exporter's note in the words of a send. */
function sendNote(note: ExportNote): SendNote {
  if (isSourceNote(note.what)) return note;
  const what = /^embed\b/.test(note.what) ? 'chart' : /^pending\b/.test(note.what) ? 'section' : (/^\w+/.exec(note.what)?.[0] ?? note.what);
  return { code: note.code, what, count: note.count };
}

// ---- the article ----------------------------------------------------------------------------------------------------

/** What is around a block: the fill its words stand on. */
interface Place {
  fill: string;
  /** The colour of its words, where it is another than the text's. */
  ink?: string | undefined;
}

/**
 * A service may set a text to both edges, as WeChat does. That pulls apart the short lines of a heading and a list of
 * addresses, and the spaces code is laid out with.
 */
const LEFT = 'text-align:left';

const BODY_SIZE = 16;

const HEADING_LOOK: Record<number, { size: number; margin: string }> = {
  1: { size: 26, margin: '1.2em 0 .5em' },
  2: { size: 22, margin: '1.3em 0 .5em' },
  3: { size: 18, margin: '1.2em 0 .4em' },
  4: { size: 16, margin: '1em 0 .4em' },
  5: { size: 15, margin: '1em 0 .4em' },
  6: { size: 15, margin: '1em 0 .4em' },
};

/** An upload's size in pixels: what the doc keeps, else what the file says. */
function ownSize(attrs: Readonly<Record<string, unknown>>, bytes: Uint8Array): { w: number; h: number } {
  if (validPictureSize(attrs.dims)) return attrs.dims;
  const info = imageInfo(bytes);
  return { w: Math.round(info?.width ?? 0), h: Math.round(info?.height ?? 0) };
}

class ArticleWriter {
  readonly notes = new ExportNotes();
  readonly pictures = new Map<string, ArticlePicture>();
  /** Addresses that left the text, each with its number and the words it stood under. */
  readonly links = new Map<string, { number: number; words: string }>();
  private readonly look: Look;
  private readonly type: ReturnType<typeof typeOf>;
  private readonly source: ExportSource;
  private readonly request: ArticleRequest;
  private numbers: Map<string, string> = new Map();

  constructor(source: ExportSource, request: ArticleRequest) {
    this.source = source;
    this.request = request;
    this.look = lookOf(source);
    this.type = typeOf(source, this.look);
  }

  body(): string {
    const { source } = this;
    const names = this.request.names ?? [];
    const isTitle = (words: string) => [source.title, ...names].some(name => oneLine(name) === oneLine(words));
    const several = source.tabs.length > 1;
    const parts = source.tabs.map((tab, index) => {
      this.numbers = headingNumbersOf(tab.blocks);
      const noteIds = new Set(tab.blocks.filter(block => noteKeyOf(block) !== null).map(block => block.id));
      const drawn = footnotesForPrint(tab.blocks);
      const blocks = trimmed(drawn.filter(block => !noteIds.has(block.id)));
      const repeats = index === 0 && repeatsTitle(blocks[0], source, names);
      const name = several && !opensWithName({ name: tab.name, blocks }) && !(index === 0 && (repeats || isTitle(tab.name)));
      const head = name ? this.heading(1, escapeXml(tab.name), [], { fill: PAPER }) : '';
      return head + this.blocks(repeats ? blocks.slice(1) : blocks, { fill: PAPER }) + this.footnotes(drawn.filter(block => noteIds.has(block.id)));
    });
    return parts.join('') + this.linkList();
  }

  private ink(color: string, place: Place): string {
    return place.fill === PAPER ? color : readable(color, place.fill);
  }

  /** A style of the theme beyond its colour and size, which each block sets itself. */
  private themed(key: ThemeStyleKey): string[] {
    const spec = this.look.styles[key];
    if (!spec) return [];
    return [
      ...(spec.italic ? ['font-style:italic'] : []),
      ...(spec.caps ? ['text-transform:uppercase'] : []),
      ...(spec.letterSpacing ? [`letter-spacing:${spec.letterSpacing}em`] : []),
    ];
  }

  root(html: string): string {
    const { text, styles } = this.look;
    return `<section${styleAttr([`color:${text}`, `font-size:${styles.body?.size ?? BODY_SIZE}px`, `line-height:${Math.max(styles.body?.line ?? 1.5, 1.6)}`])}>${html}</section>`;
  }

  // ---- inline ----

  private inline(items: Inline[], place: Place): string {
    let html = '';
    const words: Inline[] = [];
    const flush = () => {
      if (words.length) html += this.runs(segmentsOf(words.splice(0), this.source, this.notes), place);
    };
    for (const item of items) {
      if (!isAtom(item) || item.atom !== 'media') {
        words.push(item);
        continue;
      }
      flush();
      html += this.media(item, place);
    }
    flush();
    return html;
  }

  /** Runs of text; the ones a link holds together are inside it together. */
  private runs(segments: Segment[], place: Place): string {
    let html = '';
    for (let at = 0; at < segments.length; ) {
      const href = outsideLink(segments[at]!.marks?.link, this.source);
      let end = at + 1;
      while (href !== undefined && end < segments.length && outsideLink(segments[end]!.marks?.link, this.source) === href) end++;
      const run = segments.slice(at, end);
      const inside = run.map(segment => this.run(segment, href !== undefined, place)).join('');
      html += href === undefined ? inside : this.link(inside, run.map(segment => segment.text).join(''), href, place);
      at = end;
    }
    return html;
  }

  /** Words that go to `href`: a link, or its number in the list at the end. */
  private link(html: string, words: string, href: string, place: Place): string {
    if (this.request.links === 'keep' || opensInWeChat(href)) return `<a href="${escapeAttr(href)}"${styleAttr([`color:${this.ink(this.look.link, place)}`])}>${html}</a>`;
    if (saysAddress(words, href)) return html;
    let entry = this.links.get(href);
    if (!entry) this.links.set(href, (entry = { number: this.links.size + 1, words: oneLine(words) }));
    return `${html}<sup style="font-size:.75em;line-height:0">[${entry.number}]</sup>`;
  }

  private run(segment: Segment, linked: boolean, place: Place): string {
    const marks = segment.marks ?? {};
    const formula = isLineFormula(segment) && this.lineFormula(segment.text, marks, linked, place);
    let html = formula || escapeXml(segment.text).replaceAll('\n', '<br>');
    if (marks.code && !formula) html = `<code${styleAttr(['padding:.1em .3em', 'border-radius:3px', `background:${this.look.surface}`, place.fill !== PAPER && `color:${this.look.text}`, 'font-family:Menlo,Consolas,monospace', 'font-size:.9em'])}>${html}</code>`;
    if (marks.baseline === 'super' || marks.baseline === 'sub') {
      const tag = marks.baseline === 'super' ? 'sup' : 'sub';
      html = `<${tag} style="font-size:.75em;line-height:0">${html}</${tag}>`;
    }
    if (marks.underline) html = `<u>${html}</u>`;
    if (marks.strike) html = `<s>${html}</s>`;
    if (marks.italic) html = `<em>${html}</em>`;
    if (marks.bold) html = `<strong>${html}</strong>`;
    const css = this.runStyle(marks, linked, place);
    return css.length ? `<span${styleAttr(css)}>${html}</span>` : html;
  }

  /** The colours a run has of its own. */
  private runColors(marks: Marks, linked: boolean, place: Place): { color?: string; fill?: string } {
    const { color, highlight } = exportMarkColors(marks, linked, this.source.theme);
    const fill = highlight && pale(`#${highlight}`, this.look.text);
    const ink = color ? readable(`#${color}`, fill || place.fill) : fill && place.fill !== PAPER && !linked ? this.look.text : undefined;
    return { ...(ink ? { color: ink } : {}), ...(fill ? { fill } : {}) };
  }

  /** The picture of a formula, as large as the words around it and on their line; empty when there is none to show. */
  private lineFormula(tex: string, marks: Marks, linked: boolean, place: Place): string {
    const { color = linked ? this.ink(this.look.link, place) : place.ink ?? this.look.text, fill = place.fill } = this.runColors(marks, linked, place);
    const em = (pixels: number) => `${Math.round((pixels / PICTURED_TEXT) * 1000) / 1000}em`;
    return this.drawing({ kind: 'code', draw: 'latex-inline', text: tex, look: { color, fill, struck: !!marks.strike } }, ({ width, below = 0 }) => [`width:${em(width)}`, `vertical-align:${em(-below)}`]);
  }

  private runStyle(marks: Marks, linked: boolean, place: Place): string[] {
    const { color, fill } = this.runColors(marks, linked, place);
    const css: string[] = [];
    if (color) css.push(`color:${color}`);
    if (fill) css.push(`background-color:${fill}`);
    if (isDocFont(marks.fontFamily)) css.push(`font-family:${fontOf(marks.fontFamily)}`);
    if (isFontSize(marks.fontSize)) css.push(`font-size:${marks.fontSize}pt`);
    return css;
  }

  // ---- pictures ----

  private media(item: Atom, place: Place): string {
    const attrs = item.attrs ?? {};
    const video = hostedVideoOf(attrs);
    if (video) {
      this.notes.add('kept_as_text', 'video');
      const still = (this.request.hasStill ?? (id => !!this.source.still?.(id)))(video.id);
      const share = SIZE_SHARE[String(attrs.width)] ?? 1;
      const picture = still
        ? this.picture({ kind: 'video', id: video.id }, { mime: 'image/jpeg', alt: video.title || UNTITLED_VIDEO, w: 480, h: 360 }, [`width:${share * 100}%`, ...placed(imageAlignOf(attrs.align))])
        : '';
      const line = `▶ ${video.title || UNTITLED_VIDEO}`;
      const shown = picture && this.request.links === 'keep' ? `<a href="${escapeAttr(video.url)}">${picture}</a>` : picture;
      return `${shown}${shown ? '<br>' : ''}${this.link(escapeXml(line), line, video.url, place)}`;
    }
    if (isVideoMime(attrs.mime)) {
      this.notes.add('kept_as_text', 'video');
      const line = `▶ ${mediaLabel(attrs)}`;
      const address = typeof attrs.blob === 'string' ? this.request.videoAddress?.(attrs.blob) : undefined;
      return address ? this.link(escapeXml(line), line, address, place) : escapeXml(line);
    }
    const image = imageOf(item, this.source);
    if (!image?.ref) {
      this.notes.add('dropped', 'image');
      return '';
    }
    const { crop } = image;
    const svg = image.mime === 'image/svg+xml';
    const whole = ownSize(attrs, image.bytes);
    const size = { w: Math.round(whole.w * (crop?.w ?? 1)), h: Math.round(whole.h * (crop?.h ?? 1)) };
    const html = this.picture(
      svg ? { kind: 'svg', svg: new TextDecoder().decode(image.bytes) } : { kind: 'blob', ref: image.ref },
      { mime: image.mime, alt: image.alt, ...size, ...(crop ? { crop } : {}) },
      [image.share ? `width:${image.share * 100}%` : image.width ? `width:${Math.round(image.width)}px` : '', ...placed(image.align)],
      image.ref,
    );
    if (!html) {
      this.notes.add('dropped', 'image');
      return '';
    }
    const href = outsideLink(item.marks?.link, this.source);
    return href === undefined ? html : this.link(html, image.alt, href, place);
  }

  /** The `<img>` of a picture; empty when it could not be made. */
  private picture(source: ArticlePicture['source'], facts: Pick<ArticlePicture, 'mime' | 'alt' | 'w' | 'h' | 'crop'>, css: string[], ref?: string): string {
    const key = source.kind === 'code' ? codeKey(source, this.type) : pictureKey(source, ref, facts.crop);
    if (this.request.without?.has(key)) return '';
    let picture = this.pictures.get(key);
    if (!picture) this.pictures.set(key, (picture = { name: `p${this.pictures.size + 1}`, key, source, ...facts, alt: xmlSafe(facts.alt) }));
    return `<img src="${ARTICLE_PICTURE_SCHEME}${picture.name}" alt="${escapeAttr(oneLine(facts.alt))}"${styleAttr(['max-width:100%', 'height:auto', ...css])}>`;
  }

  private embed(block: Block, place: Place): string {
    const { drawing, caption, align, pixels, ratio, frameHeight } = embedOf(block, this.source);
    let picture = '';
    if (drawing) {
      // A chart given a height keeps its shape inside it.
      const widest = frameHeight ? Math.round((frameHeight * drawing.width) / drawing.height) : Infinity;
      const width = pixels ? `width:${Math.round(Math.min(pixels, widest))}px` : `width:${ratio === 1 / 3 ? 33.3 : ratio * 100}%`;
      picture = this.picture({ kind: 'svg', svg: standaloneSvg(drawing.svg, this.source.fonts.text) }, { mime: 'image/svg+xml', alt: drawing.title, w: drawing.width, h: drawing.height }, [
        width,
        !pixels && Number.isFinite(widest) ? `max-width:${widest}px` : '',
      ]);
      if (!picture) this.notes.add('dropped', 'chart');
    } else noteEmbed(this.notes);
    if (!picture && !caption) return '';
    const words = caption ? `<figcaption${styleAttr(this.captionStyle('.4em 0 0', place))}>${escapeXml(caption)}</figcaption>` : '';
    return `<figure${styleAttr(['margin:0 0 1em', align !== 'left' && `text-align:${align}`])}>${picture}${words}</figure>`;
  }

  private captionStyle(margin: string, place: Place): string[] {
    return [`margin:${margin}`, `color:${this.ink(this.look.muted, place)}`, 'font-size:.875em', ...this.themed('caption')];
  }

  // ---- blocks ----

  /** A table of contents stays behind, with a heading that only names it: nothing outside the doc can go to its lines. */
  blocks(blocks: Block[], place: Place): string {
    const namesContents = (block: Block, index: number) => {
      const next = blocks.slice(index + 1).find(other => !blank(other));
      return !!next && isContents(next) && !!headingOf(block) && CONTENTS_NAME.test(oneLine(plainText(block)));
    };
    return blocks.filter((block, index) => !isContents(block) && !namesContents(block, index)).map(block => this.block(block, place)).join('');
  }

  private block(block: Block, place: Place): string {
    switch (block.type) {
      case 'paragraph':
        return this.paragraph(block, place);
      case 'codeBlock':
        return this.codeBlock(block, place);
      case 'horizontalRule':
        return `<hr${styleAttr(['margin:1.5em 0', 'border:0', `border-top:1px solid ${this.look.line}`])}>`;
      case 'pending':
        notePending(this.notes);
        return '';
      case 'embed':
        return this.embed(block, place);
      case 'blockquote':
        return `<blockquote${styleAttr(['margin:0 0 1em', 'padding:0 0 0 1em', `border-left:3px solid ${this.look.line}`, `color:${this.ink(this.look.muted, place)}`, ...this.themed('quote')])}>${this.blocks(block.children ?? [], { ...place, ink: this.ink(this.look.muted, place) })}</blockquote>`;
      case 'figure':
        return this.figure(block, place);
      case 'list':
        return this.list(block, place, 0);
      case 'table':
        return this.table(block);
      default:
        return this.blocks(block.children ?? [], place);
    }
  }

  /** The colour of a heading, where it is not its place's. */
  private headingInk(level: number, place: Place): string | undefined {
    const color = this.look.styles[`h${level}` as ThemeStyleKey]?.color ?? (level === 6 ? this.look.muted : undefined);
    return color && readable(color, place.fill);
  }

  private heading(level: number, html: string, css: string[], place: Place): string {
    const key = `h${level}` as ThemeStyleKey;
    const spec = this.look.styles[key];
    const { size, margin } = HEADING_LOOK[level]!;
    const color = this.headingInk(level, place);
    const own = [
      `margin:${margin}`,
      `font-size:${spec?.size ?? size}px`,
      // The doc's own fonts do not go along, and weight is what tells a heading in any other.
      `font-weight:${Math.max(spec?.weight ?? 600, 600)}`,
      `line-height:${spec?.line ?? 1.35}`,
      color && `color:${color}`,
      ...this.themed(key),
      !css.some(style => style.startsWith('text-align:')) && LEFT,
    ];
    return `<h${level}${styleAttr([...own, ...css])}>${html}</h${level}>`;
  }

  /** `margin`: the space around it, when the block it is in sets it. */
  private paragraph(block: Block, place: Place, margin = '0 0 1em'): string {
    const level = headingOf(block);
    const html = this.inline(block.inline ?? [], level ? { ...place, ink: this.headingInk(level, place) ?? place.ink } : place);
    const number = this.numbers.get(block.id);
    if (level) return html ? this.heading(level, `${number ? `${escapeXml(number)} ` : ''}${html}`, paragraphStyle(block), place) : '';
    // A picture that could not come along leaves no empty line behind.
    if (!html && (block.inline ?? []).some(item => isAtom(item) && item.atom === 'media')) return '';
    return `<p${styleAttr([`margin:${margin}`, ...lineStyle(block)])}>${html || '<br>'}</p>`;
  }

  /** What the block shows on the page: a table, formatted text, a picture of a diagram or formula, or its code. */
  private codeBlock(block: Block, place: Place): string {
    const text = segmentsOf(block.inline ?? [], this.source, this.notes).map(segment => segment.text).join('');
    const kind = text.trim() ? liveKind(block.attrs?.language) : null;
    if (isPreview(kind)) return this.blocks(previewBlocks(kind, text, block.id), place);
    const picture = isDrawn(kind) && this.drawing({ kind: 'code', draw: kind, text }, ({ width }) => [`width:${Math.ceil(width)}px`]);
    return picture ? `<figure${styleAttr(['margin:0 0 1em', kind === 'latex' && 'text-align:center'])}>${picture}</figure>` : this.code(text);
  }

  /** The picture of a diagram or formula, styled for its size once that is known; empty when there is none to show. */
  private drawing(source: CodeSource, styleFor: (made: DrawnCode) => string[]): string {
    const { draw, text } = source;
    const { drawn } = this.request;
    const made = drawn?.get(codeKey(source, this.type));
    if (made === 'broken') return '';
    const picture =
      drawn && !made
        ? ''
        : this.picture(source, { mime: 'image/png', alt: drawnCodeAlt(draw, text, made?.title ?? ''), w: made?.width ?? 0, h: made?.height ?? 0 }, made ? styleFor(made) : []);
    if (!picture) noteSource(draw, this.notes);
    return picture;
  }

  /** Its lines stay whole, and it scrolls sideways where they are longer than the page is wide. */
  private code(text: string): string {
    return `<pre${styleAttr(['margin:0 0 1em', 'padding:12px 14px', 'border-radius:4px', `background:${this.look.surface}`, `color:${this.look.text}`, 'font-family:Menlo,Consolas,monospace', 'font-size:13px', 'line-height:1.6', LEFT, 'white-space:pre', 'word-break:normal', 'overflow-x:auto'])}><code>${codeHtml(text)}</code></pre>`;
  }

  private figure(block: Block, place: Place): string {
    const children = block.children ?? [];
    const align = children[0]?.inline ? pictureOnlyAlign(children[0].inline) : undefined;
    const html = children
      .map((child, index) => {
        if (index === 0 && child.type === 'paragraph') return this.paragraph(child, place, '0');
        if (child.type !== 'paragraph') return this.block(child, place);
        const words = this.inline(child.inline ?? [], { ...place, ink: this.ink(this.look.muted, place) });
        return words ? `<figcaption${styleAttr([...this.captionStyle('.4em 0 0', place), align && `text-align:${align}`, ...paragraphStyle(child)])}>${words}</figcaption>` : '';
      })
      .join('');
    return html ? `<figure style="margin:0 0 1em">${html}</figure>` : '';
  }

  private list(block: Block, place: Place, depth: number): string {
    const { kind, numbering, start } = block.attrs ?? {};
    const items = (block.children ?? []).map(item => this.item(item, kind === 'check' ? (item.attrs?.checked === true ? '☑ ' : '☐ ') : '', place, depth));
    if (!items.length) return '';
    const margin = `margin:${depth ? '.3em 0 0' : '0 0 1em'}`;
    if (kind === 'check') return `<ul${styleAttr([margin, `padding-left:${depth ? '1.2em' : '0'}`, 'list-style:none'])}>${items.join('')}</ul>`;
    if (kind !== 'ordered') return `<ul${styleAttr([margin, 'padding-left:1.5em'])}>${items.join('')}</ul>`;
    const given = typeof numbering === 'string' && Object.hasOwn(NUMBERINGS, numbering) ? NUMBERINGS[numbering] : undefined;
    // A list inside a list takes the next kind of number, as the page draws it.
    const type = given ?? ['decimal', 'lower-alpha', 'lower-roman'][Math.min(depth, 2)]!;
    const from = Number(start);
    const first = start !== undefined && Number.isInteger(from) && from !== 1 ? ` start="${from}"` : '';
    return `<ol${first}${styleAttr([margin, 'padding-left:1.6em', type !== 'decimal' && `list-style-type:${type}`])}>${items.join('')}</ol>`;
  }

  /** An item's first paragraph is the item's own line; what follows stands under it. */
  private item(item: Block, box: string, place: Place, depth: number): string {
    const [first, ...rest] = item.children ?? [];
    const line = first?.type === 'paragraph' && !headingOf(first) ? first : null;
    const under = (blocks: Block[]) => blocks.map(child => (child.type === 'list' ? this.list(child, place, depth + 1) : child.type === 'paragraph' ? this.paragraph(child, place, '.3em 0 0') : this.block(child, place))).join('');
    const html = line ? `${box}${this.inline(line.inline ?? [], place)}${under(rest)}` : `${box}${under(item.children ?? [])}`;
    return `<li${styleAttr(['margin:0 0 .3em', ...(line ? lineStyle(line) : [])])}>${html}</li>`;
  }

  /** A table too wide for a phone keeps its columns wide enough to read and scrolls sideways there. */
  private table(block: Block): string {
    const rows = block.children ?? [];
    if (!rows.length) return '';
    const widths = (rows[0]!.children ?? []).map(cell => columnWidths(cell.attrs?.colwidth).reduce((sum, width) => sum + width, 0));
    const total = widths.reduce((sum, width) => sum + width, 0);
    const sized = widths.length > 0 && widths.every(width => width > 0);
    const needs = columnNeeds(rows, cell => wordsIn(cell, this.source));
    const need = needs.reduce((sum, width) => sum + width, 0);
    const scrolls = need > PHONE_TABLE;
    // The share of each column: as it was drawn, else as its words ask.
    const shareOf = (column: number, across: number): number | undefined => {
      if (sized) return widths[column]! / total;
      return scrolls ? needs.slice(across, across + spanOf(rows[0]!.children![column]!.attrs?.colspan)).reduce((sum, width) => sum + width, 0) / need : undefined;
    };
    const borders = storedBlockStyle('table', 'borders', block.attrs?.borders);
    const line = `1px solid ${this.look.line}`;
    const edge = borders === 'none' ? ['border:0'] : borders === 'horizontal' ? ['border:0', `border-top:${line}`, `border-bottom:${line}`] : [`border:${line}`];
    const cellHtml = (cell: Block, width: number | undefined): string => {
      const header = cell.attrs?.header === true;
      const tag = header ? 'th' : 'td';
      const own = hexColor(cell.attrs?.background);
      const fill = own ? `#${own}` : header ? this.look.head : PAPER;
      const { align, colspan, rowspan } = cell.attrs ?? {};
      const ink = own && lightTextOn(fill) ? '#ffffff' : undefined;
      const css = [
        ...edge,
        'padding:6px 10px',
        width !== undefined && `width:${width}%`,
        'vertical-align:top',
        // A word is cut only when it is longer than a column is ever made.
        'word-break:break-word',
        `text-align:${align === 'center' || align === 'right' ? align : 'left'}`,
        header && 'font-weight:600',
        fill !== PAPER && `background:${fill}`,
        ink && `color:${ink}`,
      ];
      const span = `${spanOf(colspan) > 1 ? ` colspan="${spanOf(colspan)}"` : ''}${spanOf(rowspan) > 1 ? ` rowspan="${spanOf(rowspan)}"` : ''}`;
      return `<${tag}${span}${styleAttr(css)}>${this.cell(cell.children ?? [], { fill, ink })}</${tag}>`;
    };
    const rowHtml = (row: Block, index: number) => {
      let across = 0;
      const cells = (row.children ?? []).map((cell, column) => {
        const share = index === 0 ? shareOf(column, across) : undefined;
        across += spanOf(cell.attrs?.colspan);
        return cellHtml(cell, share === undefined ? undefined : Math.round(share * 1000) / 10);
      });
      return `<tr>${cells.join('')}</tr>`;
    };
    const stored = storedBlockStyle('table', 'align', block.attrs?.align);
    // An aligned table is as wide as its columns ask, not the whole line.
    const width = stored === undefined || stored === 'full' ? 'width:100%' : sized ? `width:${total}px` : '';
    const side = stored === 'center' ? 'margin:0 auto 1em' : stored === 'right' ? 'margin:0 0 1em auto' : 'margin:0 0 1em';
    const least = scrolls ? `min-width:${Math.round(need)}px` : 'max-width:100%';
    const html = `<table${styleAttr([scrolls ? side.replace('1em', '0') : side, width, least, 'border-collapse:collapse', `font-size:${TABLE_FONT}px`, 'line-height:1.5'])}><tbody>${rows.map(rowHtml).join('')}</tbody></table>`;
    return scrolls ? `<section style="margin:0 0 1em;overflow-x:auto">${html}</section>` : html;
  }

  /** What a cell holds: one paragraph is the cell's own text. */
  private cell(blocks: Block[], place: Place): string {
    const [only] = blocks;
    if (blocks.length === 1 && only!.type === 'paragraph' && !headingOf(only!) && !paragraphStyle(only!).length) return this.inline(only!.inline ?? [], place) || '<br>';
    return blocks.map((block, index) => (block.type === 'paragraph' ? this.paragraph(block, place, index ? '.4em 0 0' : '0') : this.block(block, place))).join('');
  }

  // ---- the end ----

  private smallPrint(html: string[]): string {
    const css = styleAttr(['margin:0 0 .4em', `color:${this.look.muted}`, 'font-size:.875em', LEFT, 'word-break:break-word']);
    return html.map(line => `<p${css}>${line}</p>`).join('');
  }

  /** The tab's notes, each opening with its number, under a line. */
  private footnotes(notes: Block[]): string {
    if (!notes.length) return '';
    const rule = `<hr${styleAttr(['margin:2em 0 1em', 'border:0', `border-top:1px solid ${this.look.line}`])}>`;
    return rule + this.smallPrint(notes.map(note => this.inline(note.inline ?? [], { fill: PAPER, ink: this.look.muted })));
  }

  private linkList(): string {
    if (!this.links.size) return '';
    const title = `<p${styleAttr(['margin:2em 0 .6em', 'font-weight:600'])}>${LINKS_TITLE[this.source.language]}</p>`;
    return title + this.smallPrint([...this.links].map(([href, { number, words }]) => `[${number}] ${words ? `${escapeXml(cut(words, 80))}: ` : ''}${escapeXml(href.replace(/^mailto:/i, ''))}`));
  }
}

/** The size of a table's words, and how wide a table a phone shows whole, in pixels (one may stand in a list). */
const TABLE_FONT = 14;
const PHONE_TABLE = 300;

/** The words of a cell, a line for each of its paragraphs. */
const wordsIn = (cell: Block, source: ExportSource): string[] => {
  const lines: string[] = [];
  for (const { block } of walk(cell.children ?? [])) if (block.inline) lines.push(wordsOf(block, source));
  return lines;
};

/** About how wide words are, in ems: a letter is a bit over half as wide as a Chinese character. */
const emsOf = (words: string): number => Array.from(words).reduce((sum, char) => sum + (/[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\ufe30-\uffef]|[^\0-\uffff]/u.test(char) ? 1 : 0.6), 0);

/** A word with the marks no line may part from it: one that opens before it, those that close after it. */
const UNBROKEN = /[（《〈「『【“‘]*[!-~\u00a1-\u024f]+[）》〉」』】”’，。、；：！？]*/g;

/**
 * How wide each column has to be to be read, in pixels: its longest word whole, and its longest cell in about four
 * lines of six characters or more, with a little over for a service that sets letters apart. A cell over several columns
 * asks for nothing.
 */
function columnNeeds(rows: Block[], linesOf: (cell: Block) => string[]): number[] {
  const needs: number[] = [];
  const below: number[] = [];
  for (const row of rows) {
    let column = 0;
    const skip = () => {
      while (below[column]! > 0) below[column++]!--;
    };
    for (const cell of row.children ?? []) {
      skip();
      const [across, down] = [spanOf(cell.attrs?.colspan), spanOf(cell.attrs?.rowspan)];
      const lines = linesOf(cell);
      const word = Math.max(0, ...lines.flatMap(line => line.match(UNBROKEN) ?? []).map(emsOf));
      const longest = Math.max(0, ...lines.map(emsOf));
      const ems = across > 1 ? 0 : Math.max(Math.min(word, 16), Math.min(longest, 6), Math.min(longest / 4, 14));
      for (let i = 0; i < across; i++, column++) {
        needs[column] = Math.max(needs[column] ?? 0, Math.ceil(ems * TABLE_FONT * 1.05) + 22);
        if (down > 1) below[column] = down - 1;
      }
    }
    skip();
  }
  return needs;
}

const NUMBERINGS: Record<string, string> = { a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman' };

/** A picture set to the middle or the right stands on a line of its own there, as on the page. */
const placed = (align: 'center' | 'right' | undefined): string[] => (align ? ['display:block', `margin:0 ${align === 'center' ? 'auto' : '0 0 auto'}`] : []);

/** A web font is not there to load, so its kind stands in. */
function fontOf(font: DocFont): string {
  if (isDeviceFont(font)) return DEVICE_FONTS[font].stack;
  return { sans: 'sans-serif', serif: 'serif', mono: 'monospace' }[fontKindOf(font)];
}

/** A paragraph's own indent, spacing and alignment. */
function paragraphStyle(block: Block): string[] {
  const value = (key: 'indent' | 'lineSpacing' | 'spaceBefore' | 'spaceAfter' | 'align') => storedBlockStyle('paragraph', key, block.attrs?.[key]);
  const [indent, line, before, after, align] = [value('indent'), value('lineSpacing'), value('spaceBefore'), value('spaceAfter'), value('align')];
  return [
    ...(indent !== undefined ? [`padding-left:${indent}pt`] : []),
    ...(line !== undefined ? [`line-height:${Number(line) / 100}`] : []),
    ...(before !== undefined ? [`margin-top:${before}pt`] : []),
    ...(after !== undefined ? [`margin-bottom:${after}pt`] : []),
    ...(align !== undefined ? [`text-align:${align}`] : []),
  ];
}

/** What a heading over a table of contents says. */
const CONTENTS_NAME = /^(?:(?:table of )?contents|目录|目錄|目次|もくじ|목차|차례)[:：]?$/i;

/** Code in a line that is longer than this is laid out as code is: set to both edges, its spaces would be pulled apart. */
const LONG_CODE = 20;

/** The styles of a paragraph's own line. */
function lineStyle(block: Block): string[] {
  const style = paragraphStyle(block);
  if (style.some(each => each.startsWith('text-align:'))) return style;
  let run = 0;
  const long = (block.inline ?? []).some(item => (run = !isAtom(item) && item.marks?.code ? run + 1 : 0) > LONG_CODE);
  return long ? [...style, LEFT] : style;
}

const blank = (block: Block): boolean => block.type === 'paragraph' && (block.inline ?? []).every(item => (isAtom(item) ? item.atom === 'hardBreak' : !item.ch.trim()));

/** The blocks without the empty lines before the first words and after the last. */
function trimmed(blocks: Block[]): Block[] {
  let from = 0;
  let to = blocks.length;
  while (from < to && blank(blocks[from]!)) from++;
  while (to > from && blank(blocks[to - 1]!)) to--;
  return blocks.slice(from, to);
}

/**
 * The article of `source`, whose tabs hold the doc's own blocks: links inside the doc looked up (`linkAnchors`), open
 * suggestions out (`committed`), footnotes not yet drawn for print.
 */
export function renderArticle(source: ExportSource, request: ArticleRequest): Article {
  const title = oneLine(xmlSafe(source.title)) || 'Untitled';
  const writer = new ArticleWriter(forReaders(source), request);
  const html = writer.root(writer.body());
  return {
    title,
    digest: articleDigest(source, request.names),
    language: source.language,
    html,
    characters: charactersIn(html),
    pictures: [...writer.pictures.values()],
    notes: mergeNotes(writer.notes.list().map(sendNote)),
  };
}

function mergeNotes(notes: SendNote[]): SendNote[] {
  const merged: SendNote[] = [];
  for (const note of notes) {
    const same = merged.find(other => other.code === note.code && other.what === note.what);
    if (same) same.count += note.count;
    else merged.push({ ...note });
  }
  return merged;
}

/** The uploaded pictures in the text, in order, each once: what a cover can be picked from (an SVG can't be one). */
export function articleUploads(source: ExportSource): { ref: string; alt: string; w: number; h: number }[] {
  const found = new Map<string, { ref: string; alt: string; w: number; h: number }>();
  for (const tab of source.tabs)
    for (const { block } of walk(tab.blocks))
      for (const item of block.inline ?? []) {
        if (!isAtom(item) || item.atom !== 'media' || hostedVideoOf(item.attrs) || isVideoMime(item.attrs?.mime)) continue;
        const image = imageOf(item, source);
        if (!image?.ref || image.mime === 'image/svg+xml' || found.has(image.ref)) continue;
        const { w, h } = ownSize(item.attrs ?? {}, image.bytes);
        found.set(image.ref, { ref: image.ref, alt: image.alt, w, h });
      }
  return [...found.values()];
}

import { uiLocale } from '@openartifactsai/ui/language';
import { uiFormat, uiText } from '../../i18n/locale.ts';

/**
 * Export notes: the things an export could not carry over, told to the
 * person once per kind with the slides they concern ("Embedded pages became
 * placeholder pictures (slides 3 and 7)."). Also the text wrapping used to
 * lay out speaker notes on PDF pages.
 */

/** What a kind of note says: a message the slides or names are added to, or a sentence made with them. */
type Said<T> = string | ((about: readonly T[]) => string);

/** Every kind of note about slides (or the whole deck), with its message. */
export const NOTE_MESSAGES = {
  picturesReduced: uiText('Pictures were made smaller so the file fits the 200 MB download limit'),
  hidden: (slides: readonly number[]) => {
    const n = new Set(slides).size;
    return n === 1 ? uiText('1 skipped slide was left out of this file.') : uiFormat`${n} skipped slides were left out of this file.`;
  },
  held: uiText('Slides with errors were left out'),
  embed: uiText('Embedded pages became still pictures'),
  embedPdf: (slides: readonly number[]) => (new Set(slides).size === 1
    ? uiFormat`The web embed on slide ${slides[0]} was left out, but exporting again may include it.`
    : uiFormat`The web embeds on slides ${slideList(slides, 3)} were left out, but exporting again may include them.`),
  sound: uiText('Sound isn\u2019t included'),
  animation: uiText('Some animations aren\u2019t included'),
  /** Each video counts, also several on one slide. */
  video: ({ length: n }: readonly number[]) => (n === 1 ? uiText('1 video is saved as a picture.') : uiFormat`${n} videos are saved as pictures.`),
  videoMissing: uiText('Videos without a poster picture became placeholders'),
  videoOnline: uiText('Videos too large to include play from the deck online'),
  hostedVideo: uiText('Hosted videos need an internet connection to play'),
  picture: uiText('Some pictures could not be read and were left out'),
  pictureOnline: uiText('Pictures too large to include load from the deck online'),
  notesCut: uiText('Speaker notes run past 25 notes pages, so the last one may be set smaller and not show them all'),
  magic: uiText('Magic Move transitions became fades'),
  builds: uiText('Build animations were left out: everything shows from the start'),
  rotatedTable: uiText('Rotated tables were placed upright'),
  tableOffSlide: uiText('Tables that start above or left of the slide were moved to its edge'),
  markerText: uiText('Some list markers are editable text. They will keep their appearance when the list changes'),
  backgroundPicture: uiText('Backgrounds PowerPoint cannot draw (pictures, patterns, radial or see-through gradients) became pictures'),
  polygonPicture: uiText('Some clipped elements became pictures because their clipping could not be exported as editable geometry'),
  textPicture: uiText('PowerPoint uses the text color in place of a picture fill'),
  missingTextPicture: uiText('The picture filling the letters could not be read. The text keeps its plain color'),
  wrongTextPicture: uiText('The picture format cannot fill letters in this file. The text keeps its plain color'),
  textGradient: uiText('Gradient-filled text took the gradient\u2019s first color (PowerPoint text here takes one color)'),
  shadowInset: uiText('Inner shadows were left out (PowerPoint shapes carry outer shadows only)'),
  shadowLayers: uiText('Only the largest of several shadows on a shape was kept'),
  shadowSpread: uiText('Shadow spread was left out (PowerPoint shadows do not grow)'),
  borderDouble: uiText('Double borders became single lines'),
  borderSides: uiText('Borders that differ from side to side became separate lines'),
  blend: uiText('Blend modes were left out (PowerPoint has no equivalent)'),
  filter: uiText('A color or blur effect couldn\u2019t be exported, so part of the slide looks different'),
  fontsMissing: uiText('Some fonts could not be included, so a fallback font shows instead'),
  fontsNotEmbedded: uiText('Fonts are not embedded: PowerPoint uses installed fonts or substitutes'),
  rasterFallback: uiText('Some slides were drawn with a simpler renderer, so effects may differ'),
  pageLimit: uiText('The PDF reached its page limit, so the last slides were left out'),
} satisfies Record<string, Said<number>>;

export type NoteKind = keyof typeof NOTE_MESSAGES;

/** Kinds of note about font families, with their message. */
export const FAMILY_NOTE_MESSAGES = {
  fontLicence: uiText('Not embedded because their licenses do not allow it, so a substitute shows where they are not installed'),
  fontVariable: uiText('Not embedded because they are only published as variable fonts, which PowerPoint cannot embed'),
  fontFormat: uiText('Not embedded because their files are not TrueType, the only kind PowerPoint embeds'),
  fontDecoder: uiText('The font decoder could not start. Try exporting again to include these fonts'),
  fontCorrupt: uiText('The font files could not be decoded. Check the files and try again'),
  fontBudget: uiText('Not embedded because they would make the file too large'),
  fontBudgetAfter: uiText('Not embedded because there was no room left after the fonts used by more of the text'),
  fontFetch: uiText('Not embedded because their files could not be downloaded'),
  fontSlow: uiText('Not embedded because their files took too long to download; exporting again may carry them'),
  fontPartial: uiText('Embedded for one script only: characters of other scripts show in a substitute font'),
  fontStyles: uiText('Embedded without some of their bold or italic styles'),
  fontOnline: (names: readonly string[]) => (names.length === 1
    ? uiFormat`The font ${names[0]} could not be fully included in the file, so it may show only when the file is opened online; to retry, export again in a moment.`
    : uiFormat`The fonts ${nameList(names)} could not be fully included in the file, so they may show only when the file is opened online; to retry, export again in a moment.`),
  fontLate: uiText('Had not finished loading when the slides were drawn, so some of their text may show in a fallback font; exporting again may help'),
} satisfies Record<string, Said<string>>;

export type FamilyNoteKind = keyof typeof FAMILY_NOTE_MESSAGES;

/** Notes about slides that are about their fonts. */
const FONT_KINDS: ReadonlySet<NoteKind> = new Set<NoteKind>(['fontsMissing', 'fontsNotEmbedded']);

/** "A", "A and B", "A, B and C", the way the interface language lists things. */
function listed(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  const page = uiLocale();
  // English without the comma before "and".
  const language = /^en\b/i.test(page) ? 'en-GB' : page;
  if (Intl.ListFormat.supportedLocalesOf(language).length) return new Intl.ListFormat(language, { type: 'conjunction' }).format(items);
  return uiFormat`${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "3", "3 and 7", "3, 5 and 7"; past `most` numbers "3, 5, 7 and 2 more". */
export function slideList(numbers: readonly number[], most = Infinity): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const rest = sorted.length - most;
  return listed([...sorted.slice(0, most).map(String), ...(rest > 0 ? [uiFormat`${rest} more`] : [])]);
}

/** "Inter", "Inter and Lora", "Inter, Lora and Mono". */
export function nameList(names: readonly string[]): string {
  return listed([...new Set(names)]);
}

/** The first note, and how many more there are (`fonts` of them about fonts). */
export function notesSummary(notes: readonly string[], fonts: number): string {
  const [first = '', ...rest] = notes;
  const more = rest.length;
  if (more === 0) return first;
  if (fonts === 0) return uiFormat`${first} (+${more} more)`;
  return more === 1 ? uiFormat`${first} (+1 more, about fonts)` : uiFormat`${first} (+${more} more, ${fonts} about fonts)`;
}

/** Collects notes during one export. */
export class ExportNotes {
  private readonly kinds = new Map<NoteKind, number[]>();
  private readonly families = new Map<FamilyNoteKind, string[]>();
  private readonly extra: string[] = [];

  /** Records a note of a kind, for a slide (by its number in the deck) or the whole deck. */
  add(kind: NoteKind, slide?: number): void {
    const list = this.kinds.get(kind) ?? [];
    if (slide !== undefined) list.push(slide);
    this.kinds.set(kind, list);
  }

  /** Records a note about a font family. */
  family(kind: FamilyNoteKind, family: string): void {
    const list = this.families.get(kind) ?? [];
    if (!list.includes(family)) list.push(family);
    this.families.set(kind, list);
  }

  /** Records a free-form note (shown once). */
  text(message: string): void {
    if (!this.extra.includes(message)) this.extra.push(message);
  }

  has(kind: NoteKind): boolean {
    return this.kinds.has(kind);
  }

  /**
   * The notes as sentences: slide notes in the order of {@link NOTE_MESSAGES},
   * then font notes, then the rest. A family already named by another font
   * note is left out of `fontLate`: that note says more.
   */
  list(): string[] {
    return this.entries().map((entry) => entry.text);
  }

  /** How many of the notes after the first are about fonts; none when the first one is, for it says so itself. */
  fontsAfterFirst(): number {
    const [first, ...rest] = this.entries();
    return first?.font ? 0 : rest.filter((entry) => entry.font).length;
  }

  private entries(): { text: string; font: boolean }[] {
    const out: { text: string; font: boolean }[] = [];
    for (const kind of Object.keys(NOTE_MESSAGES) as NoteKind[]) {
      const slides = this.kinds.get(kind);
      if (!slides) continue;
      const said: Said<number> = NOTE_MESSAGES[kind];
      out.push({ text: typeof said === 'string' ? `${onSlides(said, slides)}.` : said(slides), font: FONT_KINDS.has(kind) });
    }
    const named = new Set([...this.families].flatMap(([kind, names]) => (kind === 'fontLate' ? [] : names)));
    for (const kind of Object.keys(FAMILY_NOTE_MESSAGES) as FamilyNoteKind[]) {
      const names = kind === 'fontLate' ? this.families.get(kind)?.filter((name) => !named.has(name)) : this.families.get(kind);
      if (!names?.length) continue;
      const said: Said<string> = FAMILY_NOTE_MESSAGES[kind];
      out.push({ text: typeof said === 'string' ? `${nameList(names)}: ${said.charAt(0).toLowerCase()}${said.slice(1)}.` : said(names), font: true });
    }
    return [...out, ...this.extra.map((text) => ({ text, font: false }))];
  }
}

function onSlides(message: string, slides: readonly number[]): string {
  const list = slideList(slides);
  if (!list) return message;
  return new Set(slides).size === 1 ? uiFormat`${message} (slide ${list})` : uiFormat`${message} (slides ${list})`;
}

/** True for characters a line may break before or after (CJK and similar). */
function breaksAnywhere(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0x20000 && code <= 0x3ffff)
  );
}

/**
 * Wraps text into lines no wider than `width` as measured by `measure`.
 * Explicit line breaks are kept (an empty line stays empty); words longer
 * than a line are broken between characters; CJK text breaks anywhere.
 */
export function wrapLines(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, '\n').split('\n')) {
    // Tokens: runs of non-space (split further where CJK allows) with their trailing spaces.
    const tokens: string[] = [];
    for (const match of paragraph.matchAll(/\s*\S+\s*|\s+/g)) {
      let word = '';
      for (const char of match[0]) {
        if (breaksAnywhere(char)) {
          if (word) tokens.push(word);
          tokens.push(char);
          word = '';
        } else word += char;
      }
      if (word) tokens.push(word);
    }
    let line = '';
    const push = (): void => {
      lines.push(line.trimEnd());
      line = '';
    };
    for (const token of tokens) {
      const candidate = line + token;
      if (measure(candidate.trimEnd()) <= width) {
        line = candidate;
        continue;
      }
      // Start a new line (a line of only spaces is dropped).
      if (line.trim()) push();
      line = '';
      const rest = token.trimStart();
      if (measure(rest.trimEnd()) <= width) {
        line = rest;
        continue;
      }
      // A token longer than a whole line: break it between characters.
      for (const char of rest) {
        if (line && measure((line + char).trimEnd()) > width) push();
        line += char;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** Lines split into pages, and whether some were left over. */
export interface NotePages {
  pages: string[][];
  /** More lines than `maxPages` could hold. */
  cut: boolean;
}

/**
 * Splits wrapped lines into pages: `firstLines` fit on the first page,
 * `perPage` on each later one, at most `maxPages` pages. Trailing empty
 * lines are dropped.
 */
export function paginate(lines: readonly string[], firstLines: number, perPage: number, maxPages: number): NotePages {
  let end = lines.length;
  while (end > 0 && !lines[end - 1]!.trim()) end--;
  const pages: string[][] = [];
  let at = 0;
  while (at < end && pages.length < maxPages) {
    const take = pages.length === 0 ? firstLines : perPage;
    pages.push(lines.slice(at, Math.min(end, at + take)));
    at += take;
  }
  return { pages, cut: at < end };
}

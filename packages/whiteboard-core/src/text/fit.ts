/**
 * Fitting boxes to their text: laying text out into words (with CJK and
 * Southeast Asian line breaking), growing notes and shapes until their text
 * fits, the smallest size a box may be resized to, and widening a text
 * element's wrap when a font makes its longest word slightly too wide.
 *
 * Widths come from `measure.ts`, so results follow whichever measurer is
 * installed.
 */

import { normalizeElementOrKeep, persistedElementByDerived } from '../derived.ts';
import { MAX_ELEMENT_SIZE, MIN_ELEMENT_SIZE, TEXT_LINE_HEIGHT, TEXT_SIZE_STYLES,
  textStyleForSize, type BoardContent, type BoardElement, type BoxGeometry, type NoteElement, type ShapeElement, type ShapeKind, type TextAlign, type TextElement, type BoardTextSize } from '../schema.ts';
import { elementLayoutBox, type ElementMeasures } from '../geometry.ts';
import { boxKeepsRatio, keepsRatio, type RatioBox } from '../keep-ratio.ts';
import { hasAlignedPadding, shapeTextInsets } from '../shape-paths.ts';
import { createFormFit } from './fit-forms.ts';
import { growthMeetsNeighbor, grownSizeMeetsNeighbor } from './grow-room.ts';
import { hasBlankText, lineSpanStyles, lineSpanText, textLinesWithHang, type HungTextLine, type TextLine, type TextRunStyle } from './markup.ts';
import { DEFAULT_TEXT_STYLE, measureRunsWidth, measureTextBlock, textWidthWithListMarker } from './measure.ts';

// ---------------------------------------------------------------------------
// Line breaking
// ---------------------------------------------------------------------------

/** `\p{sc=…}` classes for some scripts. */
function scriptPropertyClasses(...scripts: string[]): string {
  return scripts.map((script) => '\\p{sc=' + script + '}').join('');
}

const CJK_SCRIPT_CLASSES = scriptPropertyClasses('Han', 'Hiragana', 'Katakana', 'Hangul');
const SOUTHEAST_ASIAN_SCRIPT_CLASSES = scriptPropertyClasses('Thai', 'Lao', 'Khmer', 'Myanmar');

/**
 * Break opportunities around CJK: each CJK character (with its opening
 * punctuation before and closing punctuation after) is its own piece; runs
 * of anything else stay whole.
 */
export const CJK_BREAK_PATTERN = new RegExp('[\\p{Ps}\\p{Pi}]*[' + CJK_SCRIPT_CLASSES + ']\\p{M}*[\\p{Pe}\\p{Pf}\\p{Po}]*|[^' + CJK_SCRIPT_CLASSES + ']+', 'gu');

/** Scripts written without spaces that need a dictionary to break. */
export const SOUTHEAST_ASIAN_SCRIPT_PATTERN = new RegExp('[' + SOUTHEAST_ASIAN_SCRIPT_CLASSES + ']', 'u');

const WORD_SEGMENTER = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : undefined;

/** Splits a space-free word where lines may break inside it. */
export function splitBreakableWords(word: string): string[] {
  return WORD_SEGMENTER !== undefined && SOUTHEAST_ASIAN_SCRIPT_PATTERN.test(word) ? Array.from(WORD_SEGMENTER.segment(word), (segment) => segment.segment) : (word.match(CJK_BREAK_PATTERN) ?? []);
}


export interface WordPiece {
  runs: TextRunStyle[];
  spaced?: TextRunStyle;
}

/** Preserve span boundaries across word breaks, including padding only where code begins or ends. */
export function splitWordPieces(line: Pick<TextLine, 'spans'>, split: (word: string) => string[] = word => [word]): WordPiece[] {
  const text = lineSpanText(line);
  const pieces: WordPiece[] = [];
  let cursor = 0;
  const ranges = lineSpanStyles(line).map(run => {
    const start = cursor;
    cursor += run.text.length;
    return { start, end: cursor, run };
  });
  let index = 0;
  for (const word of text.matchAll(/\S+/g)) {
    let left = word.index;
    for (const part of split(word[0])) {
      const right = left + part.length;
      const runs: TextRunStyle[] = [];
      while (ranges[index] && ranges[index].end <= left - 1) index++;
      const space = left > 0 && left === word.index ? ranges[index]?.run : undefined;
      while (ranges[index] && ranges[index].end <= left) index++;
      for (let j = index; ranges[j] && ranges[j].start < right; j++) {
        const { start, end, run } = ranges[j];
        const piece: TextRunStyle = { ...run, text: text.slice(Math.max(start, left), Math.min(end, right)) };
        if (run.code) piece.ends = Number(start >= left) + Number(end <= right);
        runs.push(piece);
      }
      pieces.push({ runs, spaced: space });
      left = right;
    }
  }
  return pieces;
}

// ---------------------------------------------------------------------------
// Text layout
// ---------------------------------------------------------------------------

/** The px and weight of a text size (the default style when it has none). */
function textStyleOf(size: BoardTextSize | undefined): { px: number; weight: number } {
  return size === undefined ? DEFAULT_TEXT_STYLE : textStyleForSize(size);
}

/** The lines of a text with their spans and hanging indents at a size. */
export function layoutTextLines(text: string, size?: BoardTextSize): HungTextLine[] {
  const { px, weight } = textStyleOf(size);
  return textLinesWithHang(text, px, (sample) => textWidthWithListMarker(sample, px, weight));
}

/** The natural (unwrapped) size of rich text. */
export function measureRichTextBlock(text: string, size?: BoardTextSize): { w: number; h: number } {
  const lines = layoutTextLines(text, size);
  return {
    w: Math.max(...lines.map((line) => Math.ceil(line.hang) + (measureRunsWidth(lineSpanStyles(line), size) || textStyleOf(size).px))),
    h: measureTextBlock(lines.map(lineSpanText).join('\n'), size).h,
  };
}

/** Text whose layout can be measured. */
export interface MeasurableText {
  text: string;
  size?: BoardTextSize;
}

/** The width of the widest word (with its line's hang), the narrowest a wrap can go. */
export function longestWordWidth(element: MeasurableText): number {
  return Math.ceil(Math.max(0, ...layoutTextLines(element.text, element.size).flatMap((line) => splitWordPieces(line).map((piece) => line.hang + measureRunsWidth(piece.runs, element.size, true)))));
}

/** How far list text hangs beyond its first level of indentation (0 without lists). */
export function textHangIndent(element: MeasurableText): number {
  const hangs = layoutTextLines(element.text, element.size).flatMap((line) => (line.hang > 0 ? [line.hang] : []));
  return hangs.length === 0 ? 0 : Math.max(0, Math.min(...hangs) - 1.5 * textStyleOf(element.size).px);
}

/**
 * A text element resized to `width` within `box`: unwrapped when it fits,
 * otherwise wrapped (never narrower than its longest word). Left-aligned
 * text keeps its right edge (it was resized from the left).
 */
export function fitTextToWidth(element: TextElement, box: Pick<BoxGeometry, 'x' | 'w'>, align: TextAlign, width: number): TextElement {
  const naturalWidth = measureRichTextBlock(element.text, element.size).w;
  const { wrap: _wrap, ...rest } = element;
  const nextWrap = width >= naturalWidth && element.placeholder === undefined ? undefined : Math.max(longestWordWidth(element), width);
  return normalizeElementOrKeep<TextElement>({ ...rest, ...(nextWrap !== undefined ? { wrap: nextWrap } : {}), x: align === 'left' ? box.x + box.w - (nextWrap ?? naturalWidth) : box.x });
}

// ---------------------------------------------------------------------------
// Box fitting
// ---------------------------------------------------------------------------

/** The largest box auto-fitting grows to. */
export const MAX_AUTO_FIT_BOX = { w: 640, h: 4000 } as const;

/** Horizontal padding around note text. */
export const NOTE_TEXT_PADDING = 32;

/** Room left beside the widest word when fitting loosely. */
export const FIT_WORD_SLACK = 16;

/**
 * How tightly to fit: `word` is the slack beside the widest word (undefined
 * to keep the width), `line` the slack per line, `tall` the extra height,
 * and `exact` skips rounding up.
 */
export interface FitMode {
  word: number | undefined;
  line: number;
  tall: number;
  exact: boolean;
}

/** Fit with room to spare. */
export const FIT_LOOSE: FitMode = { word: FIT_WORD_SLACK, line: 4, tall: 12, exact: false };

/** Fit with room to spare, keeping the width. */
export const FIT_LOOSE_NO_WORD: FitMode = { ...FIT_LOOSE, word: undefined };

/** Fit exactly, keeping the width. */
export const FIT_EXACT: FitMode = { word: undefined, line: 0, tall: 0, exact: true };

/** Whether an element is a shape or a note. */
export function isShapeOrNote(element: BoardElement | undefined): element is ShapeElement | NoteElement {
  return element?.type === 'shape' || element?.type === 'note';
}

/** A box whose text can be fitted. */
export interface FittableText extends MeasurableText {
  /** The shape's kind (insets follow it); a plain rectangle when absent. */
  kind?: ShapeKind;
  textAlign?: TextAlign;
}

/** A measured piece of a laid-out line. */
interface MeasuredPiece {
  runs: TextRunStyle[];
  ww: number;
  gap: number;
}

/** A laid-out line: its hang and measured pieces. */
interface MeasuredLine {
  hang: number;
  pieces: MeasuredPiece[];
}

function measurePieces(element: MeasurableText, exact: boolean) {
  const measure = (runs: readonly TextRunStyle[]): number => measureRunsWidth(runs, element.size, exact);
  const spaceCache = new Map<TextRunStyle, number>();
  const spaceWidth = (run: TextRunStyle): number => {
    const part = (text: string) => measure([{ ...run, text, ends: 0 }]);
    if (!spaceCache.has(run)) spaceCache.set(run, part('a a') - part('aa'));
    return spaceCache.get(run) ?? 0;
  };
  const lines: MeasuredLine[] = layoutTextLines(element.text, element.size).map((line) => ({
    hang: line.hang,
    pieces: splitWordPieces(line, splitBreakableWords).map(({ runs, spaced }) => ({ runs, ww: measure(runs), gap: spaced === undefined ? 0 : spaceWidth(spaced) })),
  }));
  return { lines, measure };
}

function wrappedLines(lines: readonly MeasuredLine[], measure: (runs: readonly TextRunStyle[]) => number, available: number): number {
  let lineCount = 0;
  for (const line of lines) {
    const room = available - line.hang;
    let cursor = 0;
    lineCount += 1;
    for (const { runs, ww: pieceWidth, gap } of line.pieces) {
      if (cursor > 0 && cursor + gap + pieceWidth > room) {
        lineCount += 1;
        cursor = 0;
      }
      // A piece wider than the line breaks between graphemes.
      const steps = pieceWidth > room ? runs.flatMap((run) => (run.text.match(/\P{M}\p{M}*|\p{M}+/gu) ?? []).map((grapheme) => measure([{ ...run, text: grapheme }]))) : [(cursor > 0 ? gap : 0) + pieceWidth];
      for (const step of steps) {
        if (cursor > 0 && cursor + step > room) {
          lineCount += 1;
          cursor = 0;
        }
        cursor += step;
      }
    }
  }
  return lineCount;
}

/** Visual lines, including hard breaks, list indentation and long words. */
export function wrappedTextLines(text: Pick<TextElement, 'text' | 'size' | 'wrap'>): number {
  const { lines, measure } = measurePieces(text, true);
  return wrappedLines(lines, measure, text.wrap ?? Infinity);
}

/**
 * The size a box needs for its text, starting from `w`×`h` and only
 * growing: wider for its widest word (per `fit.word`), taller for its
 * wrapped lines. Repeats until the size settles, since insets depend on it.
 */
export function fitBoxToText(element: FittableText, w: number, h: number, fit: FitMode): { w: number; h: number } {
  if (hasBlankText(element)) return { w, h };
  const { px } = textStyleOf(element.size);
  const { lines, measure } = measurePieces(element, fit.exact);
  for (let pass = 0; pass < 8; pass++) {
    const next = fitBoxToTextOnce(element, w, h, fit, px, lines, measure);
    if (next.w === w && next.h === h) break;
    [w, h] = [next.w, next.h];
  }
  return { w, h };
}

function textWidthLimit(px: number): number {
  return Math.round(MAX_AUTO_FIT_BOX.w * Math.max(1, px / TEXT_SIZE_STYLES.huge.px));
}

/** One pass of {@link fitBoxToText} at the current size. */
function fitBoxToTextOnce(element: FittableText, w: number, h: number, fit: FitMode, px: number, lines: readonly MeasuredLine[], measure: (runs: readonly TextRunStyle[]) => number): { w: number; h: number } {
  const { kind = 'rect', textAlign } = element;
  const insets = shapeTextInsets(kind, w, h, textAlign);
  const [innerX, innerY] = [1 - insets.left - insets.right, 1 - insets.top - insets.bottom];
  const round = fit.exact ? (value: number): number => value : Math.ceil;
  const variable = hasAlignedPadding(kind, textAlign);
  const space = (width: number) => {
    if (!variable || width === w) return width * innerX;
    const margins = shapeTextInsets(kind, width, h, textAlign);
    return width * (1 - margins.left - margins.right);
  };
  let width = w;
  if (fit.word !== undefined) {
    const need = Math.max(...lines.flatMap(line => line.pieces.map(piece => line.hang + piece.ww))) + fit.word;
    let outer = need / innerX;
    if (variable && Number.isFinite(need)) {
      // The padding changes as the box grows. Correct the estimate for the new padding.
      outer = need;
      for (let i = 0; i < 6; i++) outer = need + outer - space(outer);
    }
    width = Math.max(w, Math.min(textWidthLimit(px), round(outer)));
  }
  const lineCount = wrappedLines(lines, measure, space(width) - fit.line);
  return { w: width, h: Math.max(h, Math.min(MAX_AUTO_FIT_BOX.h, round((lineCount * px * TEXT_LINE_HEIGHT + fit.tall) / innerY))) };
}

/** The smallest factor from `low` (too small) to `high` (large enough) that `works`, to within a 256th of the way. */
function smallestFactor(low: number, high: number, works: (factor: number) => boolean): number {
  for (let step = 0; step < 8; step += 1) {
    const middle = (low + high) / 2;
    if (works(middle)) high = middle;
    else low = middle;
  }
  return high;
}

/** The size a box needs for its text when its sides grow together. */
function proportionalFit(element: FittableText & RatioBox): { w: number; h: number } {
  const { w, h } = element;
  const grown = (factor: number): { w: number; h: number } => (factor === 1 ? { w, h } : { w: Math.ceil(w * factor), h: Math.ceil(h * factor) });
  const shortBy = (size: { w: number; h: number }): number => {
    const needed = fitBoxToText(element, size.w, size.h, FIT_LOOSE);
    return Math.max(needed.w / size.w, needed.h / size.h);
  };
  const most = Math.min(shortBy(element), MAX_ELEMENT_SIZE / Math.max(w, h));
  return grown(Math.max(1, smallestFactor(1, most, (factor) => shortBy(grown(factor)) <= 1)));
}

/** The size a box needs for its text with room to spare, in proportion when it keeps its ratio. */
function looseFit(element: FittableText & RatioBox): { w: number; h: number } {
  return boxKeepsRatio(element) ? proportionalFit(element) : fitBoxToText(element, element.w, element.h, FIT_LOOSE);
}

/**
 * How a note or shape grows to fit its text (undefined when it already
 * fits). Notes only widen, up to their widest word; shapes grow around
 * their center, in proportion when they keep their ratio.
 */
export function fittedBoxPatch(element: NoteElement | ShapeElement): Partial<BoxGeometry> | undefined {
  if (element.type === 'note') {
    const size = element.size;
    if (size === undefined) return undefined;
    const widest = Math.max(0, ...layoutTextLines(element.text, size).flatMap((line) => splitWordPieces(line, splitBreakableWords).map((piece) => line.hang + measureRunsWidth(piece.runs, size))));
    const width = Math.min(textWidthLimit(textStyleOf(size).px), Math.ceil(widest + FIT_WORD_SLACK + NOTE_TEXT_PADDING));
    return width > element.w ? { w: width } : undefined;
  }
  const { w, h } = element.size === undefined ? element : looseFit(element);
  return w === element.w && h === element.h ? undefined : { x: element.x - (w - element.w) / 2, y: element.y - (h - element.h) / 2, w, h };
}

/** The size a shape needs when its text overflows (undefined when it fits exactly). */
export function overflowFitSize(element: FittableText & RatioBox): { w: number; h: number } | undefined {
  return fitBoxToText(element, element.w, element.h, FIT_EXACT).h === element.h ? undefined : looseFit(element);
}

/**
 * How many lines of text a shape shows: as many as fit in its text area
 * (a hair of rounding allowed), at least one. Text beyond them is cut on
 * the board and in exports alike.
 */
export function shapeTextLineCount(shape: Pick<ShapeElement, 'kind' | 'w' | 'h' | 'size'>): number {
  const { top, bottom } = shapeTextInsets(shape.kind, shape.w, shape.h);
  const lineHeight = textStyleOf(shape.size).px * TEXT_LINE_HEIGHT;
  return Math.max(1, Math.floor((shape.h * (1 - top - bottom)) / lineHeight + 0.01));
}

/** How a note or shape grows after its text changed (shapes only when their text overflows). */
export function autoFitPatch(element: NoteElement | ShapeElement): Partial<BoxGeometry> | undefined {
  return element.type === 'shape' && overflowFitSize(element) === undefined ? undefined : fittedBoxPatch(element);
}

/** The ways a box may grow to its text, best first: a box that keeps its ratio may stretch where growing in proportion has no room. */
function growthChoices<T extends NoteElement | ShapeElement>(element: T): readonly T[] {
  return keepsRatio(element) ? [element, { ...element, keepRatio: false }] : [element];
}

/**
 * {@link autoFitPatch} among the board's `elements`: `undefined` also when
 * any growth would run into an item the box was clear of (it then keeps
 * its size, and its text overflows).
 */
export function autoFitPatchWithRoom(element: NoteElement | ShapeElement, elements: readonly BoardElement[], measures?: ElementMeasures): Partial<BoxGeometry> | undefined {
  for (const choice of growthChoices(element)) {
    const patch = autoFitPatch(choice);
    const before = patch && elementLayoutBox(element, measures);
    if (before === undefined || !growthMeetsNeighbor(elements, element.id, before, { ...before, ...patch }, measures)) return patch;
  }
  return undefined;
}

/**
 * The smallest size a note or shape may be resized to without hiding text,
 * within `box` and at least `minW`×`minH`. Text that already overflows may
 * keep overflowing by as much.
 */
export function minResizeSizeForText(element: NoteElement | ShapeElement, box: { w: number; h: number }, minW: number, minH: number): { w: number; h: number } {
  if (element.type === 'note') return { w: Math.max(minW, Math.min(box.w, fittedBoxPatch({ ...element, w: 0 })?.w ?? 0)), h: minH };
  const variable = hasAlignedPadding(element.kind, element.textAlign);
  const narrowest = (h: number) => fitBoxToText(element, MIN_ELEMENT_SIZE, h, FIT_LOOSE).w;
  const width = narrowest(variable ? minH : MIN_ELEMENT_SIZE);
  const extra = variable ? Math.max(0, width - narrowest(box.h)) : 0;
  const w = Math.max(minW, Math.min(box.w + extra, width));
  const overflow = Math.max(0, fitBoxToText(element, box.w, MIN_ELEMENT_SIZE, FIT_LOOSE_NO_WORD).h - box.h);
  return { w, h: fitBoxToText(element, w, Math.max(minH, fitBoxToText(element, w, MIN_ELEMENT_SIZE, FIT_LOOSE_NO_WORD).h - overflow), FIT_EXACT).h };
}

/** The smallest part of its size (0 to 1) a shape shrunk in proportion keeps its text inside at. */
export function smallestTextScale(element: ShapeElement, box: { w: number; h: number }): number {
  if (hasBlankText(element)) return 0;
  return smallestFactor(0, 1, (scale) => {
    const [w, h] = [box.w * scale, box.h * scale];
    const needed = minResizeSizeForText(element, box, w, h);
    return needed.w <= w && needed.h <= h;
  });
}

// ---------------------------------------------------------------------------
// Fitting a whole board to the loaded fonts
// ---------------------------------------------------------------------------

const textWrapFitCache = new WeakMap<TextElement, TextElement>();

/**
 * A text element whose wrap is widened to its longest word when the word
 * is only slightly too wide (within 5% plus its hang), as happens when the
 * page's font is wider than the one the wrap was chosen with.
 */
export function widenTextWrapToFit(text: TextElement): TextElement {
  let fitted = textWrapFitCache.get(text);
  if (fitted === undefined) {
    const width = text.wrap === undefined ? 0 : longestWordWidth(text);
    fitted = text.wrap !== undefined && width > text.wrap && width <= text.wrap * 1.05 + 1 + textHangIndent(text) ? normalizeElementOrKeep<TextElement>({ ...text, wrap: width }) : text;
    textWrapFitCache.set(text, fitted);
  }
  return fitted;
}

/**
 * A memoized fitter of board content to the loaded fonts: text wraps are
 * widened ({@link widenTextWrapToFit}) and shapes whose text overflows grow
 * ({@link overflowFitSize}) unless that runs them into a neighbor
 * ({@link grownSizeMeetsNeighbor}; such a shape is tried again on the next
 * call). A shape whose text and box did not change since the previous call
 * is not refitted, so a person can still shrink it; derived elements are
 * left alone. Returns the same content when nothing changed.
 *
 * The page calls it only once its fonts have loaded (and resets metrics
 * then); before that, raw content should be shown as is.
 */
export function createFontFitContent(): (raw: BoardContent, userEdit?: boolean) => BoardContent {
  const spaceForms = createFormFit(wrappedTextLines);
  const fitCache = new WeakMap<ShapeElement, ShapeElement>();
  let unchangedById = new Map<string, ShapeElement>();
  let lastRaw: BoardContent | undefined;
  let lastFitted: BoardContent | undefined;
  return (raw, userEdit = false) => {
    if (raw === lastRaw && lastFitted !== undefined) return lastFitted;
    const previousById = unchangedById;
    unchangedById = new Map();
    const sized = raw.elements.map((element): BoardElement => {
      if (element.type === 'text') return widenTextWrapToFit(element);
      if (element.type !== 'shape' || persistedElementByDerived.has(element) || (raw.meeting && Object.hasOwn(raw.meeting.managed, element.id))) return element;
      const prior = previousById.get(element.id);
      const sameLayout =
        prior !== undefined &&
        prior.text === element.text &&
        prior.size === element.size &&
        prior.textAlign === element.textAlign &&
        prior.kind === element.kind &&
        prior.w === element.w &&
        prior.h === element.h;
      let fitted = fitCache.get(element);
      let blocked = false;
      if (fitted === undefined) {
        const sizes = sameLayout ? [] : growthChoices(element).flatMap((choice) => overflowFitSize(choice) ?? []);
        const grow = sizes.find((size) => !grownSizeMeetsNeighbor(raw.elements, element, size));
        blocked = sizes.length > 0 && grow === undefined;
        fitted = grow === undefined ? element : normalizeElementOrKeep<ShapeElement>({ ...element, ...grow });
      }
      if (fitted !== element) fitCache.set(element, fitted);
      else if (!blocked) unchangedById.set(element.id, element);
      return fitted;
    });
    const elements = spaceForms(raw, sized, userEdit);
    lastRaw = raw;
    lastFitted = elements.some((element, index) => element !== raw.elements[index]) ? { ...raw, elements } : raw;
    return lastFitted;
  };
}

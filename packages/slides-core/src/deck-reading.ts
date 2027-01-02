/**
 * Which way each slide file of a deck is read.
 *
 * A `format` key in the index says it for the whole deck: source slides, or a
 * format this editor does not know. Without the key each slide is read the way
 * it is written. When `project/deck.css` is there and some slide is written
 * for it, the slides with inline styles are read as they are and the others
 * against the sheet. Otherwise a slide that inline reading would lose a part
 * of, or could not open, is read as a source slide that shares nothing.
 *
 * The editor, the previews and the checks all ask here, so that a slide is
 * reported as it opens.
 */

import { compileSlide, type CompileResult } from './compile.ts';
import type { DeckIndex } from './deck.ts';
import { slideNotShownParts } from './kept-markup.ts';
import {
  createSourceDeck, deckFormatKind, isFlatSlideHtml, readSourceSlide, slideMarkupMadeFor, type SourceDeck, type SourceReadOptions,
} from './source.ts';

/** How the slide files of a deck are read. Made by {@link deckReading}. */
export interface DeckReading {
  /** What decides: the index for every slide (`inline`, `source`), or each slide's own markup. */
  by: 'inline' | 'source' | 'slide';
  /** What the deck's source slides are read against. Absent when no slide is read as one. */
  source?: SourceDeck;
  /** Source slides share `project/deck.css`. */
  shared: boolean;
}

/** A slide file as read, and whether it was read as a source slide. */
export interface DeckSlideRead extends CompileResult {
  asSource: boolean;
}

/**
 * How a deck's slides are read, from its index, the text of `project/deck.css` (null or undefined: no such file) and
 * the text of its slide files, or of those known so far.
 */
export function deckReading(index: Pick<DeckIndex, 'format' | 'size'>, css: string | null | undefined, slides: Iterable<string>): DeckReading {
  const kind = deckFormatKind(index);
  if (kind === 'unknown') return { by: 'inline', shared: false };
  if (kind === 'source') return { by: 'source', source: createSourceDeck(css ?? undefined, index.size), shared: true };
  const shared = typeof css === 'string' && [...slides].some((html) => slideMarkupMadeFor(html) === 'sheet');
  return { by: 'slide', source: createSourceDeck(shared ? css : '', index.size), shared };
}

/** True when nothing of the slide was refused or left off the stage. */
function readWhole(read: CompileResult): boolean {
  return !read.held && slideNotShownParts(read.slide).length === 0;
}

/** Reads one slide file of a deck. */
export function readDeckSlide(html: string, reading: DeckReading, options: SourceReadOptions = {}): DeckSlideRead {
  const { source, by, shared } = reading;
  const { index: _place, ...compileOptions } = options;
  if (!source || isFlatSlideHtml(html)) return { ...compileSlide(html, compileOptions), asSource: false };
  if (by === 'source' || (shared && slideMarkupMadeFor(html) !== 'inline')) return { ...readSourceSlide(html, source, options), asSource: true };
  const inline = compileSlide(html, compileOptions);
  if (shared || readWhole(inline)) return { ...inline, asSource: false };
  const written = readSourceSlide(html, source, options);
  // Neither reading opens it: it is held, for what the inline one says.
  return written.held ? { ...inline, asSource: false } : { ...written, asSource: true };
}

/** True when a slide file holding `html` is read as a source slide. */
export function readsAsSource(html: string, reading: DeckReading): boolean {
  if (!reading.source || isFlatSlideHtml(html)) return false;
  if (reading.by === 'source') return true;
  return reading.shared ? slideMarkupMadeFor(html) !== 'inline' : readDeckSlide(html, reading, { lints: false }).asSource;
}

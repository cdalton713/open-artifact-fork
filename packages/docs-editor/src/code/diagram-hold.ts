/**
 * A label pressed in a closed diagram is held: its words in the source are what is selected, though the source stays
 * closed. These are the rules for which words those are, and for finding them again after the source changed.
 */
import { type LabelPlace, type Span, isLinkLabel, labelWrittenFor, placeOfLabel, shapeLabelsOf } from './diagram-source.ts';
import type { DrawnSource } from './source-text.ts';

export interface HeldLabel extends LabelPlace {
  /** What the source calls the part, where it has a name. */
  name: string | null;
  label: string | null;
}

/** Where the whole source has a part's label. */
export function labelInWhole(source: DrawnSource, name: string | null, label: string | null): LabelPlace | null {
  const found = placeOfLabel(source.text, name, label);
  if (!found) return null;
  const span = source.inWhole(found);
  return { ...span, exact: found.exact && span.to - span.from === found.to - found.from };
}

const holds = (outer: Span, inner: Span): boolean => inner.from < inner.to && inner.from >= outer.from && inner.to <= outer.to;
const touches = (a: Span, b: Span): boolean => a.from < b.to && a.to > b.from;

/** Whether a label is drawn with the very characters it is written with. */
const drawnAsWritten = (text: string): boolean => ![/#\w+;/, /<br\s*\/?>/, /[*_`]/].some(mark => mark.test(text));

function rewritten(source: string, span: Span, before: string | null): Pick<HeldLabel, 'exact' | 'label'> {
  const text = source.slice(span.from, span.to);
  const words = text.replaceAll('#quot;', '"');
  return { exact: drawnAsWritten(text), label: drawnAsWritten(words) ? words : before };
}

const unquoted = (source: string, { from, to }: Span): Span => (to - from >= 2 && source[from] === '"' && source[to - 1] === '"' ? { from: from + 1, to: to - 1 } : { from, to });

/** The held label around what is selected now, by its name or by where it was; null when it is not there any more. */
export function heldAgain(source: DrawnSource, held: HeldLabel, selected: Span): HeldLabel | null {
  const same = labelInWhole(source, held.name, held.label);
  if (same && (same.exact || !held.exact) && holds(same, selected) && (held.name !== null || touches(same, held))) return { ...held, ...same };
  const { whole } = source;
  if (held.name === null) {
    for (const each of [held, selected]) {
      const span = unquoted(whole, each);
      if (span.from >= span.to || !touches(span, held) || !holds(span, selected) || !isLinkLabel(whole, span)) continue;
      const text = whole.slice(span.from, span.to);
      if (text.trim() === text) return { ...held, ...span, ...rewritten(whole, span, held.label) };
    }
    return null;
  }
  const span = shapeLabelsOf(whole, held.name).find(each => holds(each, selected)) ?? labelWrittenFor(whole, held.name);
  return span && holds(span, selected) ? { ...held, ...span, ...rewritten(whole, span, held.label) } : null;
}

/** What to select once the held words themselves are gone: the label the part has now. */
export function labelInstead(source: DrawnSource, held: HeldLabel): Span | null {
  const span =
    held.name === null ? labelInWhole(source, null, held.label) : (shapeLabelsOf(source.whole, held.name).find(each => touches({ from: each.from - 1, to: each.to + 1 }, held)) ?? labelWrittenFor(source.whole, held.name));
  return span && span.to > span.from && (held.name !== null || touches(span, held)) ? { from: span.from, to: span.to } : null;
}

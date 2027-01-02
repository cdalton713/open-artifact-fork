import {
  TABLE_LIMITS,
  columnWidth,
  elementLayoutBox,
  fittedBoxPatch,
  growthMeetsNeighbor,
  keepsRatio,
  isSvgBase64DataUrl,
  lineSpanText,
  measureRichTextBlock,
  normalizeElementOrKeep,
  tableAxisIds,
  tableContentBytes,
  textLinesWithSpans,
  truncateAuthorName,
  type BoardElement,
  type ElementMeasures,
  type ImageElement,
  type NoteElement,
  type ShapeElement,
  type TableElement,
  type TextElement,
} from '@openartifactsai/whiteboard-core';
import { inheritTextStyle } from '../elements/replacement.ts';
import { replacedImage } from './image-replace.ts';
import { isAutomaticPictureName } from './picture-names.ts';

type Caption = TextElement | ShapeElement | NoteElement;

export function acceptsWords(item: BoardElement): item is Caption {
  return item.type === 'shape' || item.type === 'text' || item.type === 'note';
}

export function acceptsPhoto(item: BoardElement): item is ImageElement {
  return item.type === 'image' && !item.sketch && !isSvgBase64DataUrl(item.src);
}

function updatedCredit(note: NoteElement, text: string, by: string | null): string | undefined {
  if (by === null || text === note.text) return note.author;
  const visible = (value: string) => textLinesWithSpans(value).map(lineSpanText).join('\n');
  if (visible(text) === visible(note.text)) return note.author;
  const name = truncateAuthorName(by);
  const first = note.text.trim() && note.author?.split(',\u00a0', 1)[0];
  if (!first) return name;
  if (first.split(', ').includes(name)) return note.author;
  return truncateAuthorName(`${first},\u00a0${name}`);
}

function newCaption(item: Caption, copy: TextElement, board: BoardElement[], by: string | null, sizes: ElementMeasures): Caption {
  const text = inheritTextStyle(copy.text, item.text);
  if (item.type === 'text') {
    const wrap = item.wrap ?? (copy.wrap && copy.wrap < measureRichTextBlock(text, item.size).w ? copy.wrap : undefined);
    return { ...item, text, wrap };
  }
  const label = item.type === 'note' ? { ...item, text, author: updatedCredit(item, text, by) } : { ...item, text };
  const box = elementLayoutBox(item, sizes);
  const room = (fit: Partial<typeof box>) => !box || !fit || !growthMeetsNeighbor(board, item.id, box, { ...box, ...fit }, sizes);
  const growth = fittedBoxPatch(label);
  if (room(growth)) return { ...label, ...growth };
  if (label.type === 'shape' && keepsRatio(label)) {
    const free = fittedBoxPatch({ ...label, keepRatio: false });
    if (room(free)) return { ...label, ...free };
  }
  return label;
}

export function pastedDetail(
  source: BoardElement, slot: readonly BoardElement[], board: BoardElement[], by: string | null, sizes: ElementMeasures,
): BoardElement | undefined {
  if (source.type === 'text' && source.text.trim()) {
    const fields = slot.filter(acceptsWords);
    if (fields.length === 1) return normalizeElementOrKeep(newCaption(fields[0], source, board, by, sizes));
  }
  if (!acceptsPhoto(source)) return;
  const images = slot.filter(acceptsPhoto);
  if (images.length !== 1) return;
  const changed = replacedImage(images[0], { size: source, src: source.src, video: source.video }, 0);
  return normalizeElementOrKeep({
    ...changed,
    crop: source.crop,
    alt: source.alt && !isAutomaticPictureName(source.alt) ? source.alt : changed.alt,
    href: source.href || changed.href,
  });
}

/** Maps the keys of an old axis to the new ids in the same display order. */
function axisKeys(before: TableElement, after: TableElement, axis: 'rows' | 'cols'): Map<string, string> {
  const ids = tableAxisIds(after, axis);
  const previous = tableAxisIds(before, axis).slice(0, ids.length);
  return new Map(previous.map((key, i) => [key, ids[i]]));
}

function rekey<T>(keys: Map<string, string>, fields?: Record<string, T>): Record<string, T> | undefined {
  if (!fields) return;
  const entries: [string, T][] = [];
  for (const [old, id] of keys) {
    if (fields[old]) entries.push([id, fields[old]]);
  }
  if (entries.length) return Object.fromEntries(entries);
}

export function matchTableStyle(copy: TableElement, frame: TableElement): TableElement {
  const rows = axisKeys(frame, copy, 'rows');
  const columns = axisKeys(frame, copy, 'cols');
  const cols = { ...copy.cols };
  for (const [before, after] of columns) cols[after] = { ...cols[after], w: columnWidth(frame, before) };
  const fills = rekey(rows, frame.fills);
  if (fills) {
    for (const [id, cells] of Object.entries(fills)) {
      const remapped = rekey(columns, cells);
      if (remapped) fills[id] = remapped;
      else delete fills[id];
    }
  }
  const table = normalizeElementOrKeep<TableElement>({
    ...copy, cols, fills, aligns: rekey(columns, frame.aligns),
    heat: { cols: rekey(columns, frame.heat?.cols), rows: rekey(rows, frame.heat?.rows) },
    head: frame.head, color: frame.color, ink: frame.ink, size: frame.size, textAlign: frame.textAlign,
    rowH: frame.rowH,
  });
  return tableContentBytes(table) <= TABLE_LIMITS.bytes ? table : copy;
}

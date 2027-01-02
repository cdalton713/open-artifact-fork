import {
  LIMITS,
  layoutPath,
  slidePath,
  type DeckIndex,
  type Slide,
} from '@openartifactsai/slides-core';
import { cleanLinkedTitle } from '@openartifactsai/editor-kit';
import { DeckImportError, pageNames, type ImportedDeck, type PageNames } from './import-model.ts';

export interface ImportPage {
  path: string;
  slide: Slide;
  layout: boolean;
}

export interface ImportPlan {
  index: DeckIndex;
  pages: ImportPage[];
  count: number;
  layoutsOmitted: boolean;
}

export async function fileMark(bytes: ArrayBuffer): Promise<string> {
  if (!crypto.subtle) {
    const { sha256Hex } = await import('@openartifactsai/live-store/doc-hash');
    return sha256Hex(new Uint8Array(bytes));
  }
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

/** The title after an import: the file's for a deck nobody has named yet. */
export function importedTitle(current: string, fromFile: string): string {
  if (current && !/^untitled\b/i.test(current)) return current;
  // Asked only whether anything shows: the kit cuts a title to the width of a card.
  if (!cleanLinkedTitle(fromFile)) return current;
  return fromFile.replace(/(?![\u200c\u200d\s])[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
}

/** Stable ids let a resumed import keep edits and the person's current slide order. */
export function planImport(
  deck: DeckIndex,
  parsed: ImportedDeck,
  mark: string,
  existing: ReadonlySet<string>,
  resume: boolean,
  nameOf: PageNames = pageNames(mark, deck.order),
): ImportPlan {
  const checkpoint = deck.importing;
  if (resume && checkpoint?.mark !== mark) throw new DeckImportError('other-file');
  if (!resume && deck.order.length) throw new Error('The deck is no longer empty.');
  const prefix = mark.slice(0, 16);
  const order = parsed.slides.map((_, i) => nameOf(i + 1));
  const layouts = parsed.layouts?.map(({ name }, i) => ({ id: `layout-${prefix}-${i + 1}`, name }));
  if (resume && checkpoint?.last !== order.at(-1)) throw new DeckImportError('other-file');
  const index = { ...deck };
  if (!resume) {
    index.title = importedTitle(index.title, parsed.title);
    index.order = order;
    if (layouts?.length) {
      const saved = index.layouts ?? [];
      const added = layouts.filter(item => !saved.some(other => other.id === item.id));
      index.layouts = [...saved, ...added].slice(0, LIMITS.layouts);
    }
    if (parsed.size === '16:9') delete index.size;
    else index.size = parsed.size;
  }
  const pages: ImportPage[] = [];
  const add = (id: string, slide: Slide, layout: boolean): void => {
    const path = layout ? layoutPath(id) : slidePath(id);
    if (existing.has(path)) {
      // A layout is named by the file it came from, so one that is there is the same.
      if (!resume && !layout) throw new Error('Import destination already exists.');
      return;
    }
    pages.push({ path, slide: { ...slide, id }, layout });
  };
  const listed = new Set(index.order);
  order.forEach((id, i) => {
    if (listed.has(id)) add(id, parsed.slides[i]!, false);
  });
  const count = pages.length;
  // The last slide and the removal of the checkpoint must be one atomic write.
  const last = pages.pop();
  layouts?.forEach(({ id }, i) => {
    if (index.layouts?.some(layout => layout.id === id)) add(id, parsed.layouts![i]!.slide, true);
  });
  if (last) pages.push(last);
  const layoutsOmitted = layouts?.some(item => !index.layouts?.some(other => other.id === item.id)) ?? false;
  return { index, pages, count, layoutsOmitted };
}

/** Keep requests bounded by both page count and serialized bytes. */
export function importBatches<T extends { bytes: number }>(files: readonly T[]): T[][] {
  const batches: T[][] = [];
  let size = 0;
  for (const file of files) {
    const batch = batches.at(-1);
    if (!batch || batch.length >= 8 || size + file.bytes > 2 * 1024 * 1024) {
      batches.push([file]);
      size = 0;
    } else {
      batch.push(file);
    }
    size += file.bytes;
  }
  return batches;
}

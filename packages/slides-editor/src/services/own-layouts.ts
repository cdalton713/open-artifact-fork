/**
 * The files of the deck's own layouts (deck.json `layouts`), read with the
 * deck and again each time the "New slide" dialog opens.
 */

import { create } from 'zustand';
import { layoutPath } from '@openartifactsai/slides-core';
import { uiText } from '../i18n/locale.ts';
import { layoutsAsUsed, type OwnLayout } from '../lib/own-layouts.ts';
import { deckFaces, deckOrder, readSlide, useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { session } from './session.ts';

export interface LayoutFile {
  id: string;
  name: string;
  text: string;
}

export const useLayoutFiles = create<{ files: readonly LayoutFile[] }>(() => ({ files: [] }));

let latest = 0;

/** Reads the layout files. When none can be read just now, the ones read before stay. */
export async function readLayoutFiles(): Promise<void> {
  const run = ++latest;
  const { layouts = [] } = useDeck.getState().index;
  const { artifact } = session();
  const read = await Promise.all(
    layouts.map(async ({ id, name, file }) => {
      const path = file && /^project\/layouts\/[\w-]+\.html$/.test(file) ? file : layoutPath(id);
      try {
        return [{ id, name: name ?? id, text: await artifact.readText(path) }];
      } catch {
        // A layout can still be arriving while the first slides are editable.
        return [];
      }
    }),
  );
  const files = read.flat();
  if (run === latest && files.length > 0) useLayoutFiles.setState({ files });
}

/** The layouts that can be read, as they would be after the current slide. */
export function ownLayouts(files: readonly LayoutFile[]): OwnLayout[] {
  const deck = useDeck.getState();
  const order = deckOrder(deck);
  const { current } = useView.getState();
  const place = current ? order.indexOf(current) + 1 : order.length;
  const faces = deckFaces(deck.index);
  const layouts = files.flatMap(({ id, name, text }) => {
    if (!deck.index.layouts?.some((layout) => layout.id === id)) return [];
    const read = readSlide(id, text, faces, place);
    return read.held ? [] : [{ name, slide: read.slide }];
  });
  const slides = order.flatMap((id) => {
    const entry = deck.slides[id];
    return entry && !entry.held ? [entry.slide] : [];
  });
  return layoutsAsUsed(layouts, slides, uiText);
}

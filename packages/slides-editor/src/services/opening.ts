/** A static first look while the rest of a large deck is still loading. */
import { create } from 'zustand';
import {
  DECK_PATH, deckFormatKind, DECK_STYLESHEET_PATH, parseDeckIndex, resolveOrder, slideIdFromPath, slidePath, type Slide,
} from '@openartifactsai/slides-core';
import type { FileListing } from '@openartifactsai/runtime';
import { configureDeck, deckFaces, readSlide } from '../state/deck.ts';
import { sheetWithDesignColors, usesDesignColors, type ReadText } from './design-colors.ts';
import { initialSlide } from './location.ts';

export const useOpening = create<{ preview: Slide | null }>(() => ({ preview: null }));

/** Only files confirmed by the ordinary host listing may appear, never an unverified preload. */
export function openingPreview(read?: ReadText) {
  let files: FileListing = {};
  let ids: string[] = [];
  let stopped = false;
  let closed = false;
  const text = new Map<string, string>();
  const stop = () => {
    stopped = true;
    text.clear();
  };
  function update() {
    const raw = text.get(DECK_PATH);
    if (!raw || (files[DECK_STYLESHEET_PATH] && !text.has(DECK_STYLESHEET_PATH))) return;
    const { index, error } = parseDeckIndex(raw);
    if (error || deckFormatKind(index) === 'unknown') return stop();
    const id = initialSlide(resolveOrder(index.order, ids));
    if (!id) return stop();
    const content = text.get(slidePath(id));
    if (content === undefined) return;
    const css = text.get(DECK_STYLESHEET_PATH);
    stop();
    const paint = (sheet: string | undefined): void => {
      if (closed) return;
      configureDeck(index, sheet, ids, [content]);
      const entry = readSlide(id, content, deckFaces(index));
      if (!entry.held) useOpening.setState({ preview: entry.slide });
    };
    if (read && usesDesignColors(css, index)) void sheetWithDesignColors(css, index, read).then(paint).catch(() => undefined);
    else paint(css);
  }
  return {
    listing(next: FileListing) {
      if (stopped) return;
      files = next;
      ids = Object.keys(files).map(slideIdFromPath).filter((v): v is string => !!v);
      if (!files[DECK_PATH] || ids.length === 0) stop();
    },
    file(path: string, value: string) {
      if (stopped) return;
      text.set(path, value);
      try { update(); } catch { stop(); }
    },
    close() {
      closed = true;
      stop();
      useOpening.setState({ preview: null });
    },
  };
}

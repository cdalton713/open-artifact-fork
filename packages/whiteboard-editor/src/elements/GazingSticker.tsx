/**
 * An emoji sticker whose eyes look at the pointer (`services/sticker-gaze.ts`).
 *
 * It shows the emoji's still art, as every sticker does, until the art has
 * been taken apart (`lib/sticker-eyes.ts`); then the face without its eyes
 * with the eyes over it, outside the face's rim so they can move without the
 * rim being drawn again. While the sticker plays its animation, that shows
 * alone.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StickerElement } from '@openartifactsai/whiteboard-core';
import { loadEyeParts, type EyeParts, type StickerEyes } from '../lib/sticker-eyes.ts';
import { createGazer, gazeStill, watchGaze, type Gazer } from '../services/sticker-gaze.ts';
import { StickerGlyph } from '../ui/StickerGlyph.tsx';

/** Props of {@link GazingSticker}. */
export interface GazingStickerProps {
  element: StickerElement;
  /** The emoji it shows. */
  emoji: string;
  eyes: StickerEyes;
  /** Size of the art in board units. */
  size: number;
  /** A one-shot animation to show in place of the still art. */
  play: string | undefined;
}

/** Draws an emoji sticker that looks around. */
export function GazingSticker({ element, emoji, eyes, size, play }: GazingStickerProps) {
  const [loaded, setLoaded] = useState<{ emoji: string; parts: EyeParts }>();
  const parts = loaded?.emoji === emoji ? loaded.parts : undefined;
  const gazer = useRef<Gazer | null>(null);
  const node = useRef<HTMLSpanElement>(null);
  const shown = parts !== undefined && play === undefined;

  useEffect(() => {
    // A picture of the board, and a viewer who asked for less motion, get the still art.
    if (document.documentElement.hasAttribute('data-frame-capture') || gazeStill()) return undefined;
    let live = true;
    void loadEyeParts(emoji).then((next) => {
      if (live && next !== undefined) setLoaded({ emoji, parts: next });
    });
    return () => {
      live = false;
    };
  }, [emoji]);

  useLayoutEffect(() => {
    if (gazer.current?.eyes !== eyes) gazer.current = createGazer(element, eyes);
    else gazer.current.place = element;
  }, [element, eyes]);

  useLayoutEffect(() => {
    if (!shown || gazer.current === null || node.current === null) return undefined;
    return watchGaze(gazer.current, node.current);
  }, [shown, eyes]);

  return (
    <span className="wb-sticker-gaze" style={{ width: size, height: size }} aria-hidden="true">
      <StickerGlyph glyph={emoji} still={parts?.face} size={size} play={play} />
      {shown ? (
        <span ref={node} className="wb-sticker-eyes">
          <img src={parts.open} alt="" draggable={false} decoding="sync" />
          <img src={parts.shut} alt="" draggable={false} decoding="sync" />
        </span>
      ) : null}
    </span>
  );
}

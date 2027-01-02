/**
 * The pictures of the slide that comes next, drawn where nobody sees them
 * once the slide on screen has rested a moment: turning to it shows them at
 * once instead of an empty frame first. Give it the slide on screen as its
 * key, so each turn starts over.
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SLIDE_WIDTH, type Slide } from '@openartifactsai/slides-core';
import { SlideView, type RenderOptions } from '../render/SlideView.tsx';
import { pictureParts } from '../lib/slide-pictures.ts';
import { resolveSrc } from '../services/session.ts';

/** How long the slide on screen rests first. */
const REST_MS = 300;

const OPTIONS: RenderOptions = { mode: 'thumb', resolveSrc, picturesAsWritten: true };

interface PicturesAheadProps {
  /** The next slide, if there is one. */
  slide: Slide | undefined;
  /** How large the slide shows, as a factor of its own size. */
  scale: number;
  /** The page the slide on screen is in. */
  page?: Document;
}

export function PicturesAhead({ slide, scale, page = document }: PicturesAheadProps): ReactNode {
  const [rested, setRested] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setRested(true), REST_MS);
    return () => clearTimeout(timer);
  }, []);
  const parts = useMemo(() => (rested && slide ? pictureParts(slide) : null), [rested, slide]);
  if (!parts) return null;
  // Almost clear rather than hidden: a browser decodes only what it paints.
  return createPortal(
    <div
      data-open-artifacts-pictures-ahead=""
      aria-hidden
      inert
      style={{ position: 'absolute', inset: 0, overflow: 'hidden', opacity: 0.01, zIndex: -1, pointerEvents: 'none' }}
    >
      <style>{'[data-open-artifacts-pictures-ahead] *{visibility:hidden}[data-open-artifacts-pictures-ahead] img{visibility:visible}'}</style>
      <div style={{ width: SLIDE_WIDTH, transform: `scale(${scale})`, transformOrigin: '0 0' }}>
        <SlideView slide={parts} options={OPTIONS} />
      </div>
    </div>,
    page.body,
  );
}

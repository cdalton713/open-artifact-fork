/** Measures the words of one step of a diagram, drawn off screen. */

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { nodeAt, SLIDE_HEIGHT, SLIDE_WIDTH, type BoxNode, type NodePath, type RoomLeft, type Slide, type SlideNode } from '@openartifactsai/slides-core';
import { naturalHeight } from '../render/fit.ts';
import { SlideView } from '../render/SlideView.tsx';
import { resolveSrc } from './session.ts';

/** The slide with nothing on it but `step`, in the diagram at `path`. */
function withStep(slide: Slide, path: NodePath, step: SlideNode): Slide {
  const around = path.map((_, i) => nodeAt(slide, path.slice(0, i + 1)) as BoxNode);
  return { ...slide, children: [around.reduceRight<SlideNode>((inside, box) => ({ ...box, children: [inside] }), step)] };
}

/** Runs `use` with a way to measure steps as they stand in the diagram at `path`. */
export function measuringSteps<T>(slide: Slide, path: NodePath, use: (roomLeft: RoomLeft) => T): T {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  Object.assign(host.style, { position: 'fixed', left: '-100000px', top: '0', width: `${SLIDE_WIDTH}px`, height: `${SLIDE_HEIGHT}px`, overflow: 'hidden', pointerEvents: 'none', zIndex: '-1' });
  document.body.append(host);
  const root = createRoot(host);
  const stepPath = [...path, 0].map(() => '0').join('.');
  try {
    return use((step) => {
      flushSync(() => root.render(createElement(SlideView, { slide: withStep(slide, path, step), options: { mode: 'thumb', resolveSrc } })));
      const drawn = host.querySelector<HTMLElement>(`[data-open-artifacts-path="${stepPath}"]`);
      const inShape = drawn?.querySelector<HTMLElement>('[data-shape-label]');
      const words = inShape?.querySelector<HTMLElement>('.open-artifacts-text,.open-artifacts-list') ?? drawn;
      if (!drawn || !words || getComputedStyle(words).writingMode !== 'horizontal-tb') return 0;
      return (inShape ?? drawn).clientHeight - naturalHeight(words, 1);
    });
  } finally {
    root.unmount();
    host.remove();
  }
}

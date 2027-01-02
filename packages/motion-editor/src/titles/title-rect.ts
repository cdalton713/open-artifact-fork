import { keepTitleInFrame, titleEdge, type HandTitle } from '@openartifactsai/motion-core';
import type { FilmRect, TitleBox } from '@openartifactsai/motion-stage';

/** Where a title stands on the picture, in film pixels. */
export function titleRect(title: HandTitle, box: TitleBox, frame: { width: number; height: number }): FilmRect {
  const at = keepTitleInFrame(title, box, frame);
  return { x: at.x * frame.width - box.w / 2, y: at.y * frame.height - box.h / 2, w: box.w, h: box.h };
}

type Frame = { width: number; height: number };

export function titleWidth(title: HandTitle, frame: Frame): number | undefined {
  if (title.wide === undefined) return undefined;
  const available = frame.width - 2 * titleEdge(frame.width, frame.height);
  return Math.min(available, title.wide * title.size * Math.min(frame.width, frame.height));
}

export function titleWidthInEms(pixels: number, title: HandTitle, frame: Frame): number {
  const em = title.size * Math.min(frame.width, frame.height);
  return Math.min(200, Math.max(1, pixels / em));
}

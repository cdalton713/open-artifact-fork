import { ARTIFACT_FRAME, isElementLocked, moveElements, planPushBelow, type BoardContent, type CardMeasurement, type ElementMeasures, type LinkElement } from '@openartifactsai/whiteboard-core';

export const FIT_WINDOW_MS = 30_000;
export const FIT_SAMPLE_MS = 250;

export function freshSize(item: LinkElement): boolean {
  const preview = item.preview;
  return preview?.w === ARTIFACT_FRAME.w && preview.h === ARTIFACT_FRAME.h && !isElementLocked(item);
}

export function localCardHost(url: URL): boolean {
  return (url.protocol === 'http:' || url.protocol === 'https:') && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
}

interface FrameSize { w: number; h: number }

/** Convert an editor's CSS pixels to board units before allowing for the card header. */
export function sizeForCard({ height, tall }: CardMeasurement, card: FrameSize, slotHeight: number, scale: number): FrameSize | undefined {
  if (!(card.w > 0 && card.h > 0 && slotHeight > 0 && scale > 0 && Number.isFinite(scale))) return;
  const shown = height * scale;
  const ratio = height === 0 ? Infinity : Math.max(140, card.h + shown + 2 - slotHeight) / card.h;
  if (!tall && shown <= slotHeight && ratio >= 0.98 && ratio <= 1.4) return;
  const growth = Math.min(ratio, 1.4);
  let width = card.w;
  if (tall) {
    // Both margins and available height use the original width as their unit.
    const extra = (growth - 1) * card.h / card.w;
    const fraction = (tall.room + extra) / tall.shape + tall.across;
    if (fraction < 1) width = Math.min(card.w, Math.max(200, card.w * fraction));
  }
  return { w: Math.round(width), h: Math.round(card.h * growth) };
}

/** Count matching intervals. A live frame starts with a reported height of zero. */
export function waitForCardSize(): (height: number, held: boolean) => 'wait' | 'apply' | 'stop' {
  let attempts = 0;
  let equal = 0;
  let last = 0;
  return (height, held) => {
    if (++attempts > 32) return 'stop';
    equal = height === last ? equal + 1 : 0;
    last = height;
    const needed = height === 0 ? 12 : 3;
    return !held && equal >= needed ? 'apply' : 'wait';
  };
}

export function fitCard(content: BoardContent, id: string, href: string, size: FrameSize, measures?: ElementMeasures): BoardContent {
  const item = content.elements.find(element => element.id === id);
  if (item?.type !== 'link' || !item.preview || !freshSize(item) || item.href !== href) return content;
  const delta = size.h - item.preview.h;
  if (delta === 0 && size.w === item.preview.w) return content;
  const footprint = { ...item, preview: { ...item.preview, w: size.w } };
  const push = planPushBelow(content.elements, footprint, delta, measures);
  const adjusted = push ? moveElements(content, push.ids, 0, delta, push.frames) : content;
  const replacement = { ...item, preview: { ...item.preview, ...size } };
  return { ...adjusted, elements: adjusted.elements.map(element => element.id === id ? replacement : element) };
}

/**
 * What a frame's place on the slide is read from, as drawn on the stage: the objects around it when it is put on, and
 * the height its artifact asks for soon after (`lib/card-place.ts` and `lib/card-height.ts` have the rules).
 */

import { countSlideEmbeds, isLocked, nodeAt, pinNode, pinnedRectOf, samePath, updateNodeAt, type NodePath, type Slide } from '@openartifactsai/slides-core';
import { watchOperating } from '@openartifactsai/editor-kit/part-report';
import { elementOf, measure } from '../components/stage/geometry.ts';
import { fitFrame, heightStands, HEIGHT_WAIT_MS, isFreshFrame } from '../lib/card-height.ts';
import type { SlideObject } from '../lib/card-place.ts';
import { useDeck, type HistoryStep } from '../state/deck.ts';
import { changeSlide, editableEntry } from './commands.ts';

const BUSY_AGAIN_MS = 250;

/** The slide's root on the stage; null when it is not the one there. */
const stageRoot = (slideId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-open-artifacts-stage] [data-open-artifacts-slide="${CSS.escape(slideId)}"]`);

/** The slide's objects as drawn; off the stage, the pinned ones by their own numbers. */
export function slideObjects(slide: Slide): SlideObject[] {
  const root = stageRoot(slide.id);
  const scale = root && root.offsetWidth ? root.getBoundingClientRect().width / root.offsetWidth : 1;
  return slide.children.flatMap((node, i): SlideObject[] => {
    const path = [i];
    const drawn = root && elementOf(root, path);
    const rect = drawn ? measure(root, drawn, scale) : pinnedRectOf(node);
    if (!rect) return [];
    const artifact = node.kind === 'box' && node.artifact?.live;
    const live = artifact ? 'artifact' as const : countSlideEmbeds({ ...slide, children: [node] }) ? 'embed' as const : undefined;
    const grows = (node.kind === 'text' || node.kind === 'list' || node.kind === 'textbox') && !node.style.height;
    return [{ path, rect, ...(live ? { live } : {}), ...(isLocked(slide, path) ? { locked: true } : {}), ...(grows ? { grows } : {}) }];
  });
}

/**
 * Fits the frames at `paths`, just put on or moved by the last undo step, once their artifacts say how high they are.
 * The new height joins that step; when anything else was done since, the frames stay as they are.
 */
export function fitWhenTold(slideId: string, paths: readonly NodePath[]): void {
  let step: HistoryStep | undefined = useDeck.getState().undo.at(-1);
  const operating = watchOperating(window);
  const stops = new Set<() => void>();
  const finish = (stop: () => void): void => {
    stop();
    stops.delete(stop);
    if (stops.size === 0) {
      clearTimeout(end);
      operating.stop();
    }
  };

  const watch = (path: NodePath): void => {
    const put = useDeck.getState().slides[slideId]?.slide;
    const frame = put && nodeAt(put, path);
    const rect = frame && pinnedRectOf(frame);
    if (!rect || !isFreshFrame(rect)) return;
    let settling: ReturnType<typeof setTimeout> | undefined;
    let height: number | null = null;

    const page = (): HTMLIFrameElement | null => {
      const root = stageRoot(slideId);
      return root && (elementOf(root, path)?.querySelector<HTMLIFrameElement>(':scope > iframe[data-open-artifacts-card]') ?? null);
    };
    const settle = (): void => {
      if (operating.busy()) {
        settling = setTimeout(settle, BUSY_AGAIN_MS);
        return;
      }
      finish(stop);
      const { undo, redo } = useDeck.getState();
      const slide = editableEntry(slideId)?.slide;
      const shown = page()?.clientHeight;
      if (!slide || !shown || !step || undo.at(-1) !== step || redo.length || nodeAt(slide, path) !== frame) return;
      const next = fitFrame(rect, { height, shown }, slideObjects(slide).filter((object) => !samePath(object.path, path)));
      if (next && changeSlide(slideId, step.label, (now) => updateNodeAt(now, path, (node) => pinNode(node, next, false)), { into: step })) {
        step = useDeck.getState().undo.at(-1);
      }
    };
    const onMessage = (event: MessageEvent): void => {
      const said = event.data as { openArtifacts?: unknown; height?: unknown } | null;
      if (said?.openArtifacts !== 'embed_size' || (said.height !== null && typeof said.height !== 'number')) return;
      const from = page();
      if (!from || event.source !== from.contentWindow || event.origin !== new URL(from.src).origin) return;
      if (settling !== undefined && said.height === height) return;
      height = said.height;
      clearTimeout(settling);
      settling = setTimeout(settle, heightStands(height));
    };
    const stop = (): void => {
      clearTimeout(settling);
      window.removeEventListener('message', onMessage);
    };
    window.addEventListener('message', onMessage);
    stops.add(stop);
  };

  paths.forEach(watch);
  const end = setTimeout(() => [...stops].forEach(finish), HEIGHT_WAIT_MS);
  if (stops.size === 0) {
    clearTimeout(end);
    operating.stop();
  }
}

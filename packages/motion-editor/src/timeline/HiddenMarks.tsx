import type { ReactElement } from 'react';
import { EyeOff } from 'lucide-react';
import { goneScenes, parseRecutRecord, RECUT_MODULE } from '@openartifactsai/motion-core';
import { showScene } from '../recut/actions.ts';
import * as recutWords from '../recut/words.ts';
import { readRecord } from '../tweaks/record-documents.ts';
import { useFilm } from '../stores/film.ts';
import { useWorking } from '../stores/working.ts';
import type { LaneContext } from './lanes.ts';
import { cardsEndingOnMarks } from './timeline-math.ts';

const MARK_PX = 16;

/**
 * The cards with a hidden scene's button on their end: the one before each mark (the last card for a mark at the end).
 * Such a card keeps its menu only once it is wide enough for both, so the name keeps some room beside the button.
 */
export function useCardsEndingOnMark(spans: readonly { key: string | null }[]): ReadonlySet<number> {
  useFilm((s) => s.records.recut);
  const listed = useFilm((s) => s.scenes?.scenes ?? null);
  if (listed === null) return new Set();
  return cardsEndingOnMarks(goneScenes(readRecord(RECUT_MODULE, parseRecutRecord), listed).map((scene) => scene.before), spans);
}

/**
 * Where a hidden scene would play: a small button on the cut before the next shown scene (or at the end), which
 * shows the scene again. Several hidden scenes in a row each get their own, side by side.
 */
export function HiddenMarks({ context }: { context: LaneContext }): ReactElement | null {
  useFilm((s) => s.records.recut);
  const listed = useFilm((s) => s.scenes?.scenes ?? null);
  const writable = useWorking((s) => s.readOnlyReason === null);
  const hidden = listed === null ? [] : goneScenes(readRecord(RECUT_MODULE, parseRecutRecord), listed);
  if (hidden.length === 0 || context.spans.length === 0) return null;
  const last = context.spans[context.spans.length - 1];
  const edge = (before: string | null): number => {
    const span = before === null ? undefined : context.spans.find((each) => each.key === before);
    return span === undefined ? (last?.left ?? 0) + (last?.width ?? 0) : span.left;
  };
  const seen = new Map<number, number>();
  return (
    <>
      {hidden.map((scene) => {
        const x = edge(scene.before);
        const nth = seen.get(x) ?? 0;
        seen.set(x, nth + 1);
        const left = Math.max(0, Math.min(context.width - MARK_PX, x - MARK_PX / 2 + nth * MARK_PX));
        return (
          <button
            key={scene.id}
            type="button"
            aria-label={recutWords.showNamed(scene.name)}
            title={recutWords.showNamed(scene.name)}
            disabled={!writable}
            data-hidden-mark={scene.id}
            className="absolute top-0 z-10 flex items-center justify-center rounded-sm border border-chrome-line bg-chrome text-chrome-muted hover:text-chrome-fg disabled:opacity-50"
            style={{ left, width: MARK_PX, height: MARK_PX }}
            onClick={() => showScene(scene.id)}
          >
            <EyeOff aria-hidden="true" size={11} />
          </button>
        );
      })}
    </>
  );
}

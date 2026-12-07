import type { ReactElement } from 'react';
import { ChromeButton } from '@openartifactsai/editor-kit/react';
import { goneScenes, parseRecutRecord, RECUT_MODULE } from '@openartifactsai/motion-core';
import { showScene } from '../recut/actions.ts';
import * as recutWords from '../recut/words.ts';
import { useFilm } from '../stores/film.ts';
import { useWorking } from '../stores/working.ts';
import { readRecord } from './record-documents.ts';

/** The scenes hidden by hand, each with a way to show it again. Nothing while none is hidden. */
export function HiddenScenes(): ReactElement | null {
  useFilm((s) => s.records.recut);
  const listed = useFilm((s) => s.scenes?.scenes ?? null);
  const writable = useWorking((s) => s.readOnlyReason === null);
  const hidden = listed === null ? [] : goneScenes(readRecord(RECUT_MODULE, parseRecutRecord), listed);
  if (hidden.length === 0) return null;
  return (
    <section aria-label={recutWords.HIDDEN_SCENES} data-hidden-scenes="" className="max-h-32 shrink-0 overflow-y-auto border-y border-chrome-line px-4 py-2 text-xs">
      <div aria-hidden="true" className="text-chrome-muted">
        {recutWords.HIDDEN_SCENES}
      </div>
      {hidden.map((scene) => (
        <div key={scene.id} className="flex items-center justify-between gap-2 pt-1">
          <span className="min-w-0 break-words">{scene.name}</span>
          <ChromeButton aria-label={recutWords.showNamed(scene.name)} disabled={!writable} onClick={() => showScene(scene.id)}>
            {recutWords.SHOW}
          </ChromeButton>
        </div>
      ))}
    </section>
  );
}

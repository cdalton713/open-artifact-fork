import { useEffect, useState, type ReactElement } from 'react';
import { announce } from '@openartifactsai/editor-kit';
import { isComposingKey } from '@openartifactsai/ui';
import { PHOTO_DESC_MAX, SCENES_MODULE, cleanPhotoDesc, photoSceneDesc, withPhotoSceneDesc } from '@openartifactsai/motion-core';
import { filmSource } from '../host/live-film.ts';
import { PanelRow } from '../tweaks/PanelSection.tsx';
import { moduleDocuments, writeStep } from './edits.ts';
import { moduleText, useFilmDocuments } from './scene-clip.ts';
import * as words from './words.ts';

/** Keeps a photo scene's new description as one undoable step; `false` when it could not be written. */
export function savePhotoDesc(sceneId: string, desc: string): boolean {
  const documents = filmSource.documents();
  const scenes = moduleText(documents, SCENES_MODULE);
  const next = scenes === null ? null : withPhotoSceneDesc(scenes, sceneId, desc);
  if (next === null || next === scenes) return false;
  if (!writeStep(moduleDocuments(new Map([[SCENES_MODULE, next]]), documents), words.DESCRIPTION, words.DESCRIPTION_STALE, words.DESCRIPTION_STEP_SAYS)) return false;
  announce(words.DESCRIPTION_SAVED);
  return true;
}

/** What a photo scene shows, for screen readers: kept on Enter or when the field is left, put back on Escape. */
export function PhotoDescRow({ sceneId, off }: { sceneId: string; off: boolean }): ReactElement | null {
  const documents = useFilmDocuments();
  const scenes = moduleText(documents, SCENES_MODULE);
  const stored = scenes === null ? null : photoSceneDesc(scenes, sceneId);
  const [draft, setDraft] = useState(stored ?? '');
  useEffect(() => setDraft(stored ?? ''), [stored]);
  if (stored === null) return null;
  const keep = (): void => {
    if (cleanPhotoDesc(draft) !== stored) savePhotoDesc(sceneId, draft);
  };
  return (
    <PanelRow label={words.DESCRIPTION}>
      <input
        type="text"
        data-photo-desc
        aria-label={words.DESCRIPTION}
        className="h-7 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-[13px] outline-none focus-visible:border-accent"
        value={draft}
        maxLength={PHOTO_DESC_MAX}
        placeholder={words.DESCRIPTION_PLACEHOLDER}
        disabled={off}
        onChange={(event) => {
          const value = event.target.value;
          if (value.length >= PHOTO_DESC_MAX && draft.length < PHOTO_DESC_MAX) announce(words.DESCRIPTION_FULL);
          setDraft(value);
        }}
        onKeyDown={(event) => {
          if (isComposingKey(event.nativeEvent)) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            keep();
          } else if (event.key === 'Escape' && draft !== stored) {
            event.preventDefault();
            event.stopPropagation();
            setDraft(stored);
          }
        }}
        onBlur={keep}
      />
    </PanelRow>
  );
}

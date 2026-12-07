import type { ReactElement } from 'react';
import { Captions } from 'lucide-react';
import { MenuItem } from '@openartifactsai/ui';
import { pause, seekTo } from '../engine/actions.ts';
import { useFilm } from '../stores/film.ts';
import { usePlayback } from '../stores/playback.ts';
import { useUi } from '../stores/ui.ts';
import type { SceneMenuContext } from '../timeline/scene-menu.ts';
import { TWEAKS_PANEL } from '../tweaks/panel-id.ts';
import { useSceneCaptions } from './scene-captions.ts';
import { onTimeline } from './timing.ts';
import { visibleCaptionIndices } from '@openartifactsai/motion-core';
import * as words from './words.ts';

/** Puts the caret in the scene's first caption, or its words field, once the panel shows it: tries for two seconds. */
function focusCaptions(sceneId: string, tries = 40): void {
  const list = document.querySelector(`[data-captions-of="${CSS.escape(sceneId)}"]`);
  const field = list?.querySelector<HTMLTextAreaElement>('textarea') ?? null;
  if (field !== null) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollIntoView?.({ block: 'nearest' });
    return;
  }
  if (tries > 0) setTimeout(() => focusCaptions(sceneId, tries - 1), 50);
}

/** In a video scene's menu: go to its captions in Tweaks ("Add captions" while it has none). */
export function CaptionsMenuItem({ span }: SceneMenuContext): ReactElement | null {
  const scene = useSceneCaptions(span.key);
  if (scene === null || span.key === null) return null;
  const sceneId = span.key;
  const shown = visibleCaptionIndices(scene.lines, scene.clock.span);
  return (
    <MenuItem
      icon={<Captions className="size-4" />}
      onSelect={() => {
        pause();
        const time = usePlayback.getState().time;
        const part = useFilm.getState().clock?.parts.find((candidate) => candidate.key === sceneId);
        const first = scene.lines[shown[0] ?? -1];
        if (part !== undefined && !(time >= part.playStart && time < part.playStart + part.playDur))
          seekTo(first === undefined ? part.playStart : Math.max(part.playStart, onTimeline(scene.clock, first.at)) + 0.02);
        useUi.getState().openPanel(TWEAKS_PANEL);
        focusCaptions(sceneId);
      }}
    >
      {shown.length > 0 ? words.EDIT_CAPTIONS : words.ADD_CAPTIONS}
    </MenuItem>
  );
}

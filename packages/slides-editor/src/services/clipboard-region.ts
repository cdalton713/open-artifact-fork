/** Where the keyboard's copy, paste and Delete act. */

import { focusStage } from '../lib/focus-landing.ts';
import { useView } from '../state/view.ts';

/** Where keyboard copy / paste acts: the slide list or the slide on stage. */
export type ClipboardRegion = 'slides' | 'stage';

let region: ClipboardRegion = 'stage';

/** Sets where copy / paste acts (the rail and grid set `slides`, the stage `stage`). */
export function setClipboardRegion(next: ClipboardRegion): void {
  region = next;
}

/** The current copy / paste region. */
export function clipboardRegion(): ClipboardRegion {
  return useView.getState().mode === 'edit' ? region : 'slides';
}

/** Something is about to go onto the slide: the keyboard follows it there from the slide list, so that Delete next removes that and not the slide. */
export function leaveSlideList(): void {
  if (region !== 'slides' || useView.getState().mode !== 'edit') return;
  region = 'stage';
  focusStage();
}

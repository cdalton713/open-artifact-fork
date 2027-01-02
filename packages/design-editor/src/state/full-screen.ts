/** Whether a screen plays full screen (services/full-screen.ts moves it). */

import { create } from 'zustand';
import { editorHidden, type FullScreenState } from '../lib/full-screen.ts';

export interface FullScreen {
  state: FullScreenState;
  /** Started on a still artboard: keys and clicks turn to the next one. */
  stepping: boolean;
  /** The editor stays until the browser answers. */
  held: boolean;
}

export const FULL_SCREEN_OFF: FullScreen = { state: 'off', stepping: false, held: false };

export const useFullScreen = create<FullScreen>()(() => FULL_SCREEN_OFF);

export const editorIsHidden = (): boolean => editorHidden(useFullScreen.getState());

export const useEditorHidden = (): boolean => useFullScreen(editorHidden);

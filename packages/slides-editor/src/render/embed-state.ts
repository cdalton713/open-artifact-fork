import type { EmbedNode, Slide } from '@openartifactsai/slides-core';
import { playOrder } from '../services/click-triggers.ts';

/** The data of the `message` event an embedded page gets: numbers only. */
export interface EmbedState {
  /** Builds of the slide played so far. */
  step?: number;
  /** The embed's `data-scene`. */
  scene?: number;
}

/** The step a slide rests at outside a show: all its builds played. */
export function restingStep(slide: Slide): number | undefined {
  return slide.children.some((node) => node.kind === 'embed' && node.sceneNumber !== undefined) ? playOrder(slide).steps.length : undefined;
}

/**
 * What a slide tells an embedded page. Only a page of a source slide hears of steps: in a show the step it is at
 * (`playing`), elsewhere the `resting` one when the page is numbered.
 */
export function embedState(node: EmbedNode, playing: number | undefined, resting: number | undefined): EmbedState | undefined {
  const step = node.origin === undefined ? undefined : (playing ?? (node.sceneNumber === undefined ? undefined : resting));
  if (step === undefined && node.sceneNumber === undefined) return undefined;
  return { ...(step !== undefined ? { step } : {}), ...(node.sceneNumber !== undefined ? { scene: node.sceneNumber } : {}) };
}

/** What an exported file marks an embedded page with, for its player to know what to tell it. */
export function embedMarks(node: EmbedNode): Record<string, string> {
  return {
    ...(node.origin !== undefined ? { openArtifactsSteps: '' } : {}),
    ...(node.sceneNumber !== undefined ? { openArtifactsScene: String(node.sceneNumber) } : {}),
  };
}

/** What the player of an exported file tells a page with these marks. This function travels inside the file. */
export function pageState(marks: Readonly<Partial<Record<string, string>>>, step: number): EmbedState | null {
  const state: EmbedState = {};
  if (marks.openArtifactsSteps !== undefined) state.step = step;
  if (marks.openArtifactsScene !== undefined) state.scene = Number(marks.openArtifactsScene);
  return Object.keys(state).length ? state : null;
}

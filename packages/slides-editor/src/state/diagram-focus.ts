/** What the panel's list of steps was asked for. It ends with the selection. */

import { create } from 'zustand';
import { pathKey } from '@openartifactsai/slides-core';
import { useView } from './view.ts';

interface DiagramFocus {
  /** The first step takes the focus as soon as the steps show. */
  stepsAsked: boolean;
}

export const useDiagramFocus = create<DiagramFocus>()(() => ({ stepsAsked: false }));

const place = ({ current, selection }: ReturnType<typeof useView.getState>): string => JSON.stringify([current, selection.map(pathKey)]);

useView.subscribe((now, before) => {
  if (useDiagramFocus.getState().stepsAsked && place(now) !== place(before)) useDiagramFocus.setState({ stepsAsked: false });
});

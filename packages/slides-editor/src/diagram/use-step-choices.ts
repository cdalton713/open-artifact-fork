import { useLayoutEffect, useState } from 'react';
import { pathKey, type Slide } from '@openartifactsai/slides-core';
import { stepChoices, type DiagramSpot, type StepChoices } from '../lib/diagram-steps.ts';
import { deckAccent } from '../services/commands.ts';
import { shownSetting } from '../services/diagram-setting.ts';

/** What can be done to the steps of the diagram, which goes by how the stage draws it: null until it has. */
export function useStepChoices(slide: Slide | null, spot: DiagramSpot | null): StepChoices | null {
  const [choices, setChoices] = useState<StepChoices | null>(null);
  const at = spot && pathKey(spot.path);
  useLayoutEffect(() => {
    setChoices(slide && spot && stepChoices(spot.diagram, shownSetting(slide, spot, deckAccent())));
    // `spot` is made anew each time; the slide and the path say which diagram it is.
  }, [slide, at]);
  return spot && choices;
}

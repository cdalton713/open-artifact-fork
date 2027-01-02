/** The tools of a diagram in the strip beside it, or beside the part of it that is selected. */

import type { ReactNode } from 'react';
import { ChevronDown, ListTree, Plus, Workflow } from 'lucide-react';
import { ChromeButton, ChromeMenu, FoldGroup } from '@openartifactsai/editor-kit/react';
import { ToolCard } from '../charts/ChartToolGroup.tsx';
import { uiText } from '../i18n/locale.ts';
import type { DiagramSpot, StepChoices } from '../lib/diagram-steps.ts';
import { changeDiagram, openDiagramSteps } from '../services/diagram.ts';
import { DiagramKindGrid } from './DiagramKindGrid.tsx';
import { STEP_OPTIONS, StepMenuItems } from './StepMenuItems.tsx';

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;

interface DiagramToolGroupProps {
  spot: DiagramSpot;
  choices: StepChoices | null;
  /** The diagram cannot be changed. */
  locked: boolean;
  /** The Properties panel is open beside it, with the rest of the tools. */
  panelOpen: boolean;
}

export function DiagramToolGroup({ spot: { path, diagram, step }, choices, locked, panelOpen }: DiagramToolGroupProps): ReactNode {
  const after = step ?? choices?.last ?? [0];
  return (
    <FoldGroup>
      <ChromeButton data-fold-keep="" disabled={locked || !choices?.can({ do: 'add', step: after })} onClick={() => changeDiagram(path, { do: 'add', step: after })}>
        <Plus {...ICON} />
        {uiText('Add step')}
      </ChromeButton>
      {step ? (
        <ChromeMenu
          tip={{ label: uiText('Step options') }}
          trigger={
            <ChromeButton data-fold-keep="" aria-label={uiText('Step options')} disabled={locked} className="gap-0 pl-1.5 pr-0.5">
              <ListTree {...ICON} />
              <ChevronDown className="size-3.5 not-in-disabled:text-chrome-muted" strokeWidth={1.5} />
            </ChromeButton>
          }
        >
          <StepMenuItems moves={STEP_OPTIONS} step={step} choices={choices} onMove={(move) => changeDiagram(path, { do: move, step })} />
        </ChromeMenu>
      ) : null}
      {step || panelOpen ? null : (
        <ToolCard name={uiText('Diagram type')} icon={Workflow} disabled={locked} className="w-44">
          {() => <DiagramKindGrid path={path} kind={choices?.grows === false ? null : (diagram.diagram ?? null)} disabled={locked} />}
        </ToolCard>
      )}
      {step || panelOpen ? null : (
        <ChromeButton disabled={locked} onClick={openDiagramSteps}>
          <ListTree {...ICON} />
          {uiText('Edit steps')}
        </ChromeButton>
      )}
    </FoldGroup>
  );
}

/** Whether anything the tools offer beside the open panel can be done. */
export function offersSteps({ step }: DiagramSpot, choices: StepChoices | null): boolean {
  return choices !== null && (choices.can({ do: 'add', step: step ?? choices.last }) || (step !== null && STEP_OPTIONS.some((move) => choices.can({ do: move, step }))));
}

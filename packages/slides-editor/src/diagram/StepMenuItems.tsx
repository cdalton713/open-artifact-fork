import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, CornerDownRight, IndentDecrease, IndentIncrease, Plus, Trash2, type LucideIcon } from 'lucide-react';
import type { StepMove, StepPlace } from '@openartifactsai/slides-core';
import { ChromeMenuItem } from '@openartifactsai/editor-kit/react';
import type { StepChoices } from '../lib/diagram-steps.ts';
import { STEP_EDIT_NAMES } from '../services/diagram.ts';

const ICONS: Record<StepMove, LucideIcon> = {
  add: Plus,
  'add-under': CornerDownRight,
  earlier: ArrowUp,
  later: ArrowDown,
  indent: IndentIncrease,
  outdent: IndentDecrease,
  remove: Trash2,
};

/** What a menu offers to do with one step that is there already. */
export const STEP_OPTIONS: readonly StepMove[] = ['add-under', 'earlier', 'later', 'indent', 'outdent'];

interface StepMenuItemsProps {
  moves: readonly StepMove[];
  step: StepPlace;
  choices: StepChoices | null;
  onMove: (move: StepMove) => void;
}

export function StepMenuItems({ moves, step, choices, onMove }: StepMenuItemsProps): ReactNode {
  return moves.map((move) => {
    const Icon = ICONS[move];
    return (
      <ChromeMenuItem key={move} icon={<Icon className="size-4" />} disabled={!choices?.can({ do: move, step })} onSelect={() => onMove(move)}>
        {STEP_EDIT_NAMES[move]}
      </ChromeMenuItem>
    );
  });
}

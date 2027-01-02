/** The Properties section of a diagram, and of what is in it: its type, and a field for each of its steps. */

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { MoreHorizontal, Plus } from 'lucide-react';
import { isLocked, pathKey, readSteps, samePath, type ReadStep, type Slide, type StepMove, type StepPlace } from '@openartifactsai/slides-core';
import { Button, cn } from '@openartifactsai/ui';
import { ChromeMenu } from '@openartifactsai/editor-kit/react';
import { Note, Row, Section, TextInput } from '../components/properties/kit.tsx';
import type { Target } from '../components/properties/shared.tsx';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { diagramAt, type DiagramSpot } from '../lib/diagram-steps.ts';
import { SCRUBBED } from '../lib/number-scrub.ts';
import { isWorkKey, stepKeyAct } from '../lib/step-keys.ts';
import { changeDiagram } from '../services/diagram.ts';
import { STEP_STARTER } from '../services/diagram-setting.ts';
import { isCoarsePointer } from '../services/pointer.ts';
import { useDiagramFocus } from '../state/diagram-focus.ts';
import { DiagramKindGrid } from './DiagramKindGrid.tsx';
import { STEP_OPTIONS, StepMenuItems } from './StepMenuItems.tsx';
import { useStepChoices } from './use-step-choices.ts';

export function DiagramSection({ target: { slide, paths, nodes } }: { target: Target }): ReactNode {
  const spot = nodes.length === 1 ? diagramAt(slide, paths[0]!) : null;
  return spot && <Steps key={`${slide.id} ${pathKey(spot.path)}`} slide={slide} spot={spot} />;
}

const ROW_MOVES: readonly StepMove[] = ['add', ...STEP_OPTIONS, 'remove'];
const STEP_INDENT = 14;
/** Undo in a field nobody has typed in goes to the deck. */
const NOTHING_TYPED = { [SCRUBBED]: '' } as const;

const shownWords = ({ untouched, words }: ReadStep): string => (untouched ? '' : words.replaceAll('\n', ' '));

function Steps({ slide, spot }: { slide: Slide; spot: DiagramSpot }): ReactNode {
  const { path, diagram } = spot;
  const list = useRef<HTMLOListElement>(null);
  const choices = useStepChoices(slide, spot);
  const locked = isLocked(slide, path);
  const steps = readSteps(diagram, STEP_STARTER);
  const grows = choices?.grows !== false;
  const after = spot.step ?? choices?.last ?? [0];
  /** What is being typed, until the field is left. */
  const [draft, setDraft] = useState<{ step: StepPlace; words: string } | null>(null);
  const [visited, setVisited] = useState<string | null>(null);
  const [landing, setLanding] = useState<{ step: StepPlace } | null>(null);
  /** The person is at work in the field, not passing it with Tab. */
  const entered = useRef(false);
  /** Where the step whose menu was used is now. */
  const moved = useRef<StepPlace | null>(null);

  const field = (step: StepPlace): HTMLInputElement | null => list.current?.querySelector<HTMLInputElement>(`[data-step="${pathKey(step)}"]`) ?? null;
  const land = (step: StepPlace): void => {
    const input = field(step);
    input?.focus();
    input?.select();
  };
  const workIn = (step: StepPlace): void => {
    land(step);
    entered.current = true;
  };

  useLayoutEffect(() => {
    if (landing) workIn(landing.step);
  }, [landing]);

  const chosen = spot.step && pathKey(spot.step);
  useEffect(() => setVisited(null), [chosen]);

  const asked = useDiagramFocus((focus) => focus.stepsAsked);
  useEffect(() => {
    if (!asked) return;
    useDiagramFocus.setState({ stepsAsked: false });
    // On a touch screen the field would bring up the keyboard over the diagram.
    if (isCoarsePointer()) list.current?.scrollIntoView({ block: 'nearest' });
    else land([0]);
  }, [asked]);

  const write = (): void => {
    if (!draft) return;
    setDraft(null);
    const { step, words } = draft;
    const row = steps.find(({ place }) => samePath(place, step));
    if (row && shownWords(row) !== words) changeDiagram(path, { do: 'say', step, words });
  };

  const move = (step: StepPlace, by: StepMove): StepPlace => {
    write();
    return changeDiagram(path, { do: by, step }) ?? step;
  };

  /** A choice of a row's menu, which may go with the last row. */
  const pick = (step: StepPlace, by: StepMove): void => {
    moved.current = move(step, by);
    if (by === 'remove' && !isCoarsePointer()) setLanding({ step: moved.current });
  };

  const press = (event: KeyboardEvent<HTMLInputElement>, row: ReadStep): void => {
    const input = event.currentTarget;
    const act = stepKeyAct(event.nativeEvent, { words: input.value, typed: draft !== null, under: row.under, entered: entered.current && grows });
    if (act?.does === 'save') {
      write();
      requestAnimationFrame(() => input.select());
      return;
    }
    if (isWorkKey(event.key)) entered.current = true;
    if (!act) return;
    event.preventDefault();
    event.stopPropagation();
    if (act.does === 'drop') {
      entered.current = false;
      setDraft(null);
      requestAnimationFrame(() => input.select());
    } else if (act.does === 'go') {
      const next = steps[steps.indexOf(row) + act.by];
      if (next) workIn(next.place);
    } else setLanding({ step: move(row.place, act.move) });
  };

  const typedIn = (row: ReadStep): string | null => (draft && samePath(draft.step, row.place) ? draft.words : null);
  const keys = steps.map(({ place }) => pathKey(place));
  const tabStop = [visited, chosen].find((key) => key !== null && keys.includes(key)) ?? keys[0];

  return (
    <Section title={uiText('Diagram')}>
      <Row label={uiText('Type')}>
        <DiagramKindGrid path={path} kind={grows ? (diagram.diagram ?? null) : null} disabled={locked} />
      </Row>
      <div className="flex flex-col gap-1.5 px-4 py-1">
        <div className="flex items-center justify-between text-[12px] text-chrome-muted">
          <span>{uiText('Edit steps')}</span>
          <Button size="sm" variant="ghost" disabled={locked || !choices?.can({ do: 'add', step: after })} icon={<Plus className="size-3" />} onClick={() => setLanding({ step: move(after, 'add') })}>
            {uiText('Add step')}
          </Button>
        </div>
        <ol ref={list} aria-label={uiText('Edit steps')} className="-mx-1.5 flex max-h-[40vh] flex-col gap-0.5 overflow-y-auto">
          {steps.map((row, index) => (
            <li
              key={keys[index]}
              className={cn('flex items-center gap-1.5 rounded-[8px] px-1.5 py-0.5', keys[index] === chosen && 'bg-chrome-hover')}
              style={{ paddingInlineStart: 6 + (row.place.length - 1) * STEP_INDENT }}
            >
              <span aria-hidden className="size-1 shrink-0 rounded-full bg-chrome-muted" />
              <TextInput
                data-step={keys[index]}
                aria-label={uiFormat`Step ${index + 1}`}
                placeholder={STEP_STARTER}
                tabIndex={keys[index] === tabStop ? 0 : -1}
                disabled={locked}
                {...(typedIn(row) === null ? NOTHING_TYPED : {})}
                value={typedIn(row) ?? shownWords(row)}
                onChange={(event) => setDraft({ step: row.place, words: event.target.value })}
                onPointerDown={() => {
                  entered.current = true;
                }}
                onFocus={(event) => {
                  setVisited(keys[index]!);
                  if (event.currentTarget.value === STEP_STARTER) event.currentTarget.select();
                }}
                onBlur={() => {
                  entered.current = false;
                  write();
                }}
                onKeyDown={(event) => press(event, row)}
                className="min-w-0 flex-1"
              />
              {locked ? null : (
                <ChromeMenu
                  align="end"
                  tip={{ label: uiText('Step options') }}
                  onOpenChange={(open) => {
                    if (open) moved.current = null;
                  }}
                  // On a touch screen the field would bring up the keyboard over the diagram.
                  finalFocus={() => (moved.current && !isCoarsePointer() ? field(moved.current) : null) ?? true}
                  trigger={
                    <button
                      type="button"
                      aria-label={uiText('Step options')}
                      tabIndex={keys[index] === tabStop ? 0 : -1}
                      className="flex size-6 shrink-0 items-center justify-center rounded text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg"
                    >
                      <MoreHorizontal className="size-3.5" />
                    </button>
                  }
                >
                  <StepMenuItems moves={ROW_MOVES} step={row.place} choices={choices} onMove={(by) => pick(row.place, by)} />
                </ChromeMenu>
              )}
            </li>
          ))}
        </ol>
        <Note className="px-0 pt-1">
          {!grows
            ? uiText('Pick a type to add or remove steps.')
            : isCoarsePointer()
              ? uiText('Enter adds a step.')
              : uiText('Enter adds a step. Tab indents it. Esc, then Tab, moves on.')}
        </Note>
      </div>
    </Section>
  );
}

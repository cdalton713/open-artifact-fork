/**
 * The shared draft's controls: Publish (with the draft menu) while the draft
 * shows, "Published" while nothing waits, "See draft" / "See published", the
 * Undo / Redo of this viewer's steps in the draft, and the questions they
 * ask.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Eye, History, Trash2 } from 'lucide-react';
import { Button, Dialog, Menu, MenuItem, MenuLabel, MenuSeparator, cn } from '@openartifactsai/ui';
import type { DashboardData } from '../app/data-view.ts';
import { useShareNotice } from '../app/share-notice.ts';
import { openPanel } from '../app/panels.ts';
import { useVersionHistory } from '../history/store.ts';
import { EditHistoryButtons } from './EditBar.tsx';
import { discardFromEdit, savePageEdits, useEditFlow } from './edit-flow.ts';
import { useEditKeys } from './keys.ts';
import { useEditorNames } from './people.ts';
import {
  answerReplace,
  answerShared,
  discardShared,
  publishShared,
  redoShared,
  seeShared,
  undoShared,
  useSharedDraft,
} from './shared-flow.ts';
import { AutoPublishDialog, AutoPublishItem } from './AutoPublish.tsx';
import {
  DISCARD_DRAFT_LABEL,
  DISCARD_LABEL,
  DRAFT_OPTIONS_LABEL,
  DRAFT_SEEN_BY_ALL_LABEL,
  KEEP_DRAFT_LABEL,
  KEEP_NEWER_LABEL,
  PUBLISHED_LABEL,
  PUBLISHING_LABEL,
  PUBLISH_LABEL,
  REPLACE_NEWER_DESCRIPTION,
  REPLACE_NEWER_TITLE,
  RESTORE_DRAFT_LABEL,
  SEE_DRAFT_LABEL,
  SEE_HISTORY_LABEL,
  SEE_PUBLISHED_LABEL,
  draftQuestionTitle,
  sharedQuestionDescription,
} from './words.ts';

/** A second press within this long is the rest of a double click, ms. */
const PRESS_GAP_MS = 500;
/** How long the control takes to fade to a new state, ms. */
const FADE_MS = 300;

function useLast<T>(value: T | null, initial: T): T {
  const last = useRef(initial);
  if (value !== null) last.current = value;
  return last.current;
}

function seeHistory(): void {
  if (useVersionHistory.getState().available) openPanel('history');
}

/** The draft's Publish and its menu, "Published", or See draft / See published. Null when none shows. */
export function PublishControl({ data }: { data: DashboardData }): ReactNode {
  const flow = useSharedDraft();
  const editing = useEditFlow((state) => state.joint && state.phase !== 'off');
  const pending = useEditFlow((state) => state.joint && state.pending);
  const historyAvailable = useVersionHistory((state) => state.available);
  const { view } = flow;
  const seat = useRef<HTMLSpanElement>(null);
  const pressed = useRef(-Infinity);
  const flipped = useRef(-Infinity);
  const [menu, setMenu] = useState<'none' | 'draft' | null>(null);
  const on = flow.on;

  // While hand edits are under way, the draft shows and can be published once they hold a change.
  const shows = editing ? (view.ready || pending ? 'draft' : 'none') : view.shows;
  const [last, setLast] = useState(shows === 'held' ? 'none' : shows);
  if (shows !== 'held' && shows !== last) setLast(shows);
  const [faded, setFaded] = useState(shows);
  useEffect(() => {
    const timer = setTimeout(() => setFaded(shows), FADE_MS);
    return () => clearTimeout(timer);
  }, [shows]);
  const held = shows === 'held';
  const none = last === 'none';
  if (menu !== null && menu !== shows) setMenu(null);
  const lastButton = (): HTMLElement | null => [...(seat.current?.querySelectorAll('button') ?? [])].at(-1) ?? null;
  const spaced = (since = pressed): boolean => performance.now() - since.current > PRESS_GAP_MS;
  const publish = (): void => {
    if (flow.publishing !== null || !spaced()) return;
    pressed.current = performance.now();
    if (editing) void savePageEdits();
    else publishShared();
  };
  const discard = (): void => (editing ? discardFromEdit() : discardShared());
  useShareNotice(data, view.drawn && (on || view.ready) && shows === 'draft', publish);
  if (!view.drawn || (!on && !view.ready)) return null;

  return (
    <>
      <span ref={seat} className={cn('dash-draft-seat inline-flex items-center gap-0.5', faded !== shows && 'opacity-60 transition-opacity')} data-fades={faded === shows ? undefined : ''}>
        {none && on && historyAvailable ? (
          <span className="inline-flex items-center gap-1 px-2 text-[13px] text-chrome-muted" data-dash-published="">
            <Check className="size-3.5" aria-hidden="true" />
            {PUBLISHED_LABEL}
          </span>
        ) : null}
        {/* Without version history, this menu is the one place left to turn auto-publish off. */}
        {none && on && !historyAvailable ? (
          <Menu
            align="end"
            open={menu === 'none'}
            onOpenChange={(open) => setMenu(open ? 'none' : null)}
            trigger={
              <Button variant="secondary" disabled={held} aria-busy={flow.publishing === 'auto' || undefined} aria-haspopup="menu">
                {PUBLISHED_LABEL}
                <ChevronDown className="size-3.5" aria-hidden="true" />
              </Button>
            }
          >
            <AutoPublishItem returnTo={lastButton} close={() => setMenu(null)} />
          </Menu>
        ) : null}
        {last === 'draft' ? (
          <span role="group" aria-label={DRAFT_OPTIONS_LABEL} className="inline-flex">
            <Button
              variant="primary"
              className="rounded-e-none"
              disabled={held}
              aria-busy={flow.publishing !== null || undefined}
              aria-label={flow.publishing !== null ? PUBLISHING_LABEL : PUBLISH_LABEL}
              onClick={() => (flow.publishing === null ? publish() : undefined)}
            >
              {flow.publishing !== null ? PUBLISHING_LABEL : PUBLISH_LABEL}
            </Button>
            <Menu
              align="end"
              open={menu === 'draft'}
              onOpenChange={(open) => setMenu(open ? 'draft' : null)}
              trigger={
                <Button variant="primary" className="rounded-s-none border-s border-white/20 px-1.5" disabled={held} aria-label={DRAFT_OPTIONS_LABEL}>
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                </Button>
              }
            >
              <MenuLabel>{DRAFT_SEEN_BY_ALL_LABEL}</MenuLabel>
              {view.canSee && !editing ? (
                <MenuItem icon={<Eye className="size-3.5" />} onSelect={() => seeShared(false)}>
                  {SEE_PUBLISHED_LABEL}
                </MenuItem>
              ) : null}
              <MenuItem icon={<History className="size-3.5" />} onSelect={seeHistory}>
                {SEE_HISTORY_LABEL}
              </MenuItem>
              <MenuSeparator />
              <AutoPublishItem returnTo={lastButton} close={() => setMenu(null)} />
              <MenuItem icon={<Trash2 className="size-3.5" />} danger disabled={flow.publishing !== null} onSelect={discard}>
                {DISCARD_DRAFT_LABEL}
              </MenuItem>
            </Menu>
          </span>
        ) : null}
        {last === 'viewing' ? (
          <Button
            variant="secondary"
            disabled={held}
            onClick={() => {
              if (!spaced()) return;
              flipped.current = performance.now();
              seeShared(false);
            }}
          >
            {SEE_PUBLISHED_LABEL}
          </Button>
        ) : null}
        {last === 'published' ? (
          <Button
            variant="ghost"
            className="bg-chrome-accent/10 text-chrome-accent"
            disabled={held}
            onClick={() => {
              if (!spaced(flipped)) return;
              pressed.current = performance.now();
              seeShared(true);
            }}
          >
            {SEE_DRAFT_LABEL}
          </Button>
        ) : null}
      </span>
    </>
  );
}

/** The publish / discard question and "Replace newer changes in the draft?"; mount once beside the page. */
export function SharedDraftDialogs(): ReactNode {
  const asking = useSharedDraft((state) => state.asking);
  const replacing = useSharedDraft((state) => state.replacing);
  const others = useSharedDraft((state) => state.view.others);
  const names = useEditorNames(asking !== null, others);
  const confirmed = useRef(false);
  useEffect(() => {
    if (asking !== null) confirmed.current = false;
  }, [asking]);
  const last = useLast(asking === null ? null : { what: asking, names }, { what: 'discard' as const, names: null as string | null });
  const save = last.what === 'save';
  return (
    <>
      <Dialog
        open={asking !== null}
        onOpenChange={(open) => {
          if (!open) answerShared(false);
        }}
        finalFocus={() => confirmed.current && document.hasFocus()
          ? document.querySelector<HTMLElement>('[data-dash-panel-button][aria-pressed="true"]:enabled')
            ?? document.querySelector<HTMLElement>('[data-dash-sources] button:enabled, [data-dash-content]')
          : true}
        title={draftQuestionTitle(last.what, null)}
        description={sharedQuestionDescription(last.what, last.names)}
        footer={
          <>
            <Button autoFocus onClick={() => answerShared(false)}>
              {KEEP_DRAFT_LABEL}
            </Button>
            <Button variant={save ? 'primary' : 'danger'} onClick={() => {
              confirmed.current = true;
              answerShared(true);
            }}>
              {save ? PUBLISH_LABEL : DISCARD_LABEL}
            </Button>
          </>
        }
      />
      <Dialog
        open={replacing !== null}
        onOpenChange={(open) => {
          if (!open) answerReplace(false);
        }}
        title={REPLACE_NEWER_TITLE}
        description={REPLACE_NEWER_DESCRIPTION}
        footer={
          <>
            <Button autoFocus onClick={() => answerReplace(false)}>
              {KEEP_NEWER_LABEL}
            </Button>
            <Button variant="danger" onClick={() => answerReplace(true)}>
              {RESTORE_DRAFT_LABEL}
            </Button>
          </>
        }
      />
      <AutoPublishDialog />
    </>
  );
}

/**
 * Undo / Redo on their own: this viewer's steps in the shared draft, or the page editor's while editing by hand. Null
 * when there is nothing to step.
 */
export function SharedUndoBar({ tipSide = 'bottom' }: { tipSide?: 'top' | 'bottom' }): ReactNode {
  const steps = useSharedDraft((state) => state.steps);
  const moving = useSharedDraft((state) => state.moving);
  const on = useSharedDraft((state) => state.on);
  const passing = useSharedDraft((state) => state.publishing !== null);
  const asking = useSharedDraft((state) => state.asking !== null);
  const editing = useEditFlow((state) => state.phase !== 'off');
  const shown = useRef(false);
  const canUndo = steps.undo.length > 0;
  const canRedo = steps.redo.length > 0;
  shown.current = on && !editing && !passing && (canUndo || canRedo || (shown.current && moving));
  // The usual keys step through this viewer's changes to the draft while no edit takes them.
  useEditKeys(on && !editing && !asking && (canUndo || canRedo), (key) => {
    if (key === 'save' || moving || passing) return false;
    if (key === 'undo' ? !canUndo : !canRedo) return false;
    if (key === 'undo') undoShared();
    else redoShared();
    return true;
  });
  if (!shown.current) return null;
  return (
    <EditHistoryButtons
      alone
      tipSide={tipSide}
      edit={{ phase: 'editing', canUndo: canUndo && !moving, canRedo: canRedo && !moving, undo: undoShared, redo: redoShared }}
    />
  );
}

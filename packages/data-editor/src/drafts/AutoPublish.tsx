/** The Auto-publish menu row and the question turning it on may ask. */

import { useEffect, useRef, type ReactNode } from 'react';
import { Zap } from 'lucide-react';
import { ConfirmDialog, MenuSwitchItem } from '@openartifactsai/ui';
import { useDocument } from '../state/document.ts';
import { askAutoPublish, autoPublishChoice, dropAutoPublishQuestion, useAutoPublishQuestion, type AutoPublishState } from './auto-publish.ts';
import { savePageEdits, useEditFlow } from './edit-flow.ts';
import { publishShared, setAutoPublish, useSharedDraft } from './shared-flow.ts';
import { AUTO_PUBLISH_DESCRIPTION, AUTO_PUBLISH_LABEL, AUTO_PUBLISH_TITLE, SEE_DRAFT_FIRST_LABEL, TURN_ON_LABEL } from './words.ts';

/** Whether there is auto-publish to choose (`on`), and what choosing it would meet. */
export function useAutoPublish(): AutoPublishState & { on: boolean } {
  const on = useSharedDraft((state) => state.on);
  const autoSet = useSharedDraft((state) => state.autoSet);
  const turn = useSharedDraft((state) => state.turn);
  const view = useSharedDraft((state) => state.view);
  const editing = useEditFlow((state) => state.joint && state.phase !== 'off');
  const pending = useEditFlow((state) => state.joint && state.pending);
  const stored = useDocument((state) => state.content.autoPublish !== false);
  const shown = editing ? view.ready || pending : view.shows === 'draft';
  return {
    on,
    auto: autoSet ?? stored,
    draft: shown ? 'shown' : view.ready ? 'hidden' : 'none',
    publishesNow: !turn && view.others.length === 0,
  };
}

/** The row; `returnTo` is where the focus goes after the question, `close` shuts the menu it sits in. */
export function AutoPublishItem({ returnTo, close }: { returnTo: () => HTMLElement | null; close: () => void }): ReactNode {
  const state = useAutoPublish();
  if (!state.on) return null;
  const choice = autoPublishChoice(state);
  return (
    <MenuSwitchItem
      icon={<Zap className="size-3.5" />}
      checked={state.auto}
      disabled={choice === 'see-draft'}
      description={choice === 'see-draft' ? SEE_DRAFT_FIRST_LABEL : undefined}
      closeOnClick={choice === 'ask'}
      onCheckedChange={(next) => {
        if (choice !== 'ask') return void setAutoPublish(next);
        close();
        askAutoPublish(returnTo);
      }}
    >
      {AUTO_PUBLISH_LABEL}
    </MenuSwitchItem>
  );
}

/** "Turn on auto-publish?"; mount once. */
export function AutoPublishDialog(): ReactNode {
  const asking = useAutoPublishQuestion((state) => state.asking);
  const state = useAutoPublish();
  const returnTo = useRef<() => HTMLElement | null>(() => null);
  if (asking !== null) returnTo.current = asking.returnTo;
  // The draft went, or turning it on no longer publishes anything: the question goes away unanswered.
  const stale = asking !== null && autoPublishChoice(state) !== 'ask';
  useEffect(() => {
    if (stale) dropAutoPublishQuestion();
  }, [stale]);
  return (
    <ConfirmDialog
      open={asking !== null && !stale}
      onOpenChange={(open) => {
        if (!open) dropAutoPublishQuestion();
      }}
      title={AUTO_PUBLISH_TITLE}
      description={AUTO_PUBLISH_DESCRIPTION}
      confirmLabel={TURN_ON_LABEL}
      initialFocus="cancel"
      finalFocus={() => returnTo.current()}
      onConfirm={() => {
        void setAutoPublish(true);
        const { joint, phase } = useEditFlow.getState();
        if (joint && phase !== 'off') void savePageEdits();
        else publishShared();
      }}
    />
  );
}

/** "Ask Agent" at the end of the toolbar at the foot of the page: the same ask as the @ menu's, at the caret. */
import { toast } from '@openartifactsai/ui';
import { ChromeDivider } from '@openartifactsai/editor-kit/react';
import type { ReactNode } from 'react';
import { useCommentUi } from '../comments/store.ts';
import { currentView, useEditor } from '../editor/format.ts';
import { bodyIsEmpty } from '../layouts/layouts.ts';
import { useHeldReason } from '../offline/held.ts';
import { OnlineButton } from '../offline/OnlineButton.tsx';
import { buttonSpot } from './ask.ts';
import { closeAsk, openAsk } from './actions.ts';
import { useAskOffered } from './AskCard.tsx';
import { useAsk } from './store.ts';
import { uiText, uiFormat } from '@openartifactsai/ui/language';

/** An empty doc has its own ask box at the foot of the page: the button gives it the keyboard. */
function focusEmptyDocAsk(): boolean {
  const field = document.querySelector<HTMLInputElement>('[data-testid="ask-dock"] input');
  field?.focus();
  return !!field;
}

function ask(): void {
  if (useAsk.getState().prompt) {
    closeAsk();
    return;
  }
  const view = currentView();
  if (!view) return;
  if (bodyIsEmpty(view.state.doc) && focusEmptyDocAsk()) return;
  const spot = buttonSpot(view.state);
  if (spot === null) {
    toast.add({ title: uiText('The agent can’t be asked from here'), description: uiText('Put the caret in a paragraph, heading or list item.') });
    return;
  }
  openAsk(view, spot);
}

export function AskFootButton(): ReactNode {
  const offered = useAskOffered();
  const name = useCommentUi(state => state.agent?.name || 'Agent');
  const busy = useCommentUi(state => state.agent?.busy ?? false);
  const open = useAsk(state => !!state.prompt);
  const ready = useEditor(state => !!state.view);
  const held = useHeldReason();
  if (!offered) return null;
  const label = uiFormat`Ask ${name}`;
  return (
    <>
      <ChromeDivider />
      <OnlineButton
        held={held}
        tip={busy ? uiFormat`${name} is working on the doc` : uiFormat`Ask ${name} to write or edit here`}
        side="top"
        // Named only while the tip is the reason it is off, which is read after the name.
        aria-label={held ? label : undefined}
        pressed={open}
        disabled={!ready}
        className="gap-1.5 bg-chrome-hover px-3 hover:bg-chrome-line"
        data-testid="doc-foot-ask"
        // The text keeps its selection: the prompt opens where it is.
        onMouseDown={event => event.preventDefault()}
        onClick={ask}
      >
        {busy ? <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-warning" /> : null}
        {label}
      </OnlineButton>
    </>
  );
}

import { announce } from '@openartifactsai/editor-kit';
import { ChromeButton, ChromeMenu, ChromeMenuItem, ChromeMenuLabel, ChromeMenuSeparator, ChromeSubmenu } from '@openartifactsai/editor-kit/react';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { BookOpenCheck, Sparkles } from 'lucide-react';
import { TextSelection } from 'prosemirror-state';
import { type ReactNode } from 'react';
import { PHONE_QUERY, useMedia } from '../app/media.ts';
import { maybeSession } from '../app/session.ts';
import { useDocs } from '../app/store.ts';
import { currentView, useEditor } from '../editor/format.ts';
import { useHeldReason } from '../offline/held.ts';
import type { MenuHold } from '../selbar/FormatControls.tsx';
import { checkSpelling } from '../spelling/review.ts';
import { useProposedEdits } from '../suggest/mode.ts';
import { fillAllBlanks, findBlanks } from './blanks.ts';
import { setEndingsEnabled, useEndings } from './endings.ts';
import { LABELS, type Tool } from './requests.ts';
import { openWork } from './store.ts';

function EndingsMenuItem(): ReactNode {
  const enabled = useEndings(state => state.enabled);
  if (!maybeSession()?.sample) return null;
  return (
    <ChromeMenuItem
      checked={enabled}
      closeOnClick={false}
      icon={<Sparkles className="size-4" strokeWidth={1.5} />}
      onSelect={() => {
        const next = !enabled;
        setEndingsEnabled(next);
        announce(next ? uiText('Sentence endings on') : uiText('Sentence endings off'));
      }}
    >
      {uiText('Suggest sentence endings')}
    </ChromeMenuItem>
  );
}

function item(tool: Tool, reason?: string): ReactNode {
  return (
    <ChromeMenuItem key={tool} disabled={!!reason} reason={reason} onSelect={() => openWork(tool)}>
      {LABELS[tool]}
    </ChromeMenuItem>
  );
}

function SelectionItems(): ReactNode {
  const held = useHeldReason();
  return (
    <>
      {item('clear', held)}
      {item('spell', held)}
      {item('short', held)}
      {item('versions', held)}
      {item('steel', held)}
      <ChromeMenuSeparator />
      {item('tasks', held)}
      {item('table', held)}
      {item('bullets', held)}
      {item('paragraph', held)}
      <ChromeMenuSeparator />
      {item('change', held)}
    </>
  );
}

/** Phones have no foot toolbar, so keep the writing commands beside the selection there. */
export function PhoneWritingMenu({ hold }: { hold: MenuHold }): ReactNode {
  const phone = useMedia(PHONE_QUERY);
  const suggesting = useProposedEdits();
  if (!phone || !maybeSession()?.sample || suggesting) return null;
  const label = uiText('Ask Agent about the selection');
  return (
    <ChromeMenu
      side={hold.side}
      tip={{ label }}
      onOpenChange={open => hold.onMenu('writing', open)}
      trigger={
        <ChromeButton square aria-label={label}>
          <Sparkles className="size-4 text-chrome-accent" />
        </ChromeButton>
      }
    >
      <SelectionItems />
    </ChromeMenu>
  );
}

export function OverviewMenuItem(): ReactNode {
  const ready = useEditor(state => !!state.view);
  if (!ready) return null;
  return (
    <ChromeMenuItem icon={<Sparkles className="size-4" strokeWidth={1.5} />} onSelect={() => openWork('overview')}>
      {uiText('Overview')}
    </ChromeMenuItem>
  );
}

export function ReviewSubmenu(): ReactNode {
  const ready = useEditor(state => !!state.view);
  const state = useEditor(hold => hold.state);
  const selection = state?.selection;
  const writable = useDocs(hold => hold.writable);
  const suggesting = useProposedEdits();
  const held = useHeldReason();
  if (!ready || !maybeSession()?.sample) return null;
  const passage =
    writable &&
    !suggesting &&
    selection instanceof TextSelection &&
    !selection.empty &&
    !selection.$from.parent.type.spec.code &&
    !selection.$to.parent.type.spec.code;
  const blankCount = state ? findBlanks(state.doc).length : 0;
  const draftReason = held ?? (suggesting
    ? uiText('Switch to Editing to draft with Agent')
    : writable && selection?.empty
      ? undefined
      : uiText('Put the cursor in an editable paragraph'));
  return (
    <ChromeSubmenu label={uiText('Review')} icon={<BookOpenCheck className="size-4" strokeWidth={1.5} />}>
      {passage && (
        <>
          <ChromeMenuLabel>{uiText('Selection')}</ChromeMenuLabel>
          <SelectionItems />
          <ChromeMenuSeparator />
        </>
      )}
      <ChromeMenuLabel>{uiText('This tab')}</ChromeMenuLabel>
      {item('review', held)}
      {writable ? (
        <ChromeMenuItem
          disabled={suggesting || !!held}
          reason={held ?? (suggesting ? uiText('Switch to Editing to change the text.') : undefined)}
          onSelect={() => void checkSpelling()}
        >
          {uiText('Fix spelling and grammar')}
        </ChromeMenuItem>
      ) : null}
      {item('facts', held)}
      {item('second', held)}
      {item('summary', held)}
      <ChromeMenuSeparator />
      {item('overview')}
      {item('catchUp')}
      {item('turn')}
      <ChromeMenuSeparator />
      {item('continue', held ?? (suggesting ? uiText('Switch to Editing to continue writing') : writable && selection?.empty ? undefined : uiText('Put the cursor in an editable paragraph')))}
      {item('plan', draftReason)}
      {item('brainstorm', draftReason)}
      {writable && !suggesting && blankCount > 0 ? (
        <ChromeMenuItem
          disabled={!!held}
          reason={held}
          onSelect={() => {
            const view = currentView();
            if (view) void fillAllBlanks(view);
          }}
        >
          {uiFormat`Fill all blanks (${blankCount})`}
        </ChromeMenuItem>
      ) : null}
      <ChromeMenuSeparator />
      <EndingsMenuItem />
    </ChromeSubmenu>
  );
}

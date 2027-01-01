/**
 * The doc's menu, opened from its name in the top bar (a page opened on its own): the comments list and margin, version
 * history, rename, locking the doc (owners) and the keyboard shortcuts. Also the open tab's word count, which the
 * toolbar's More shows.
 */
import { announce } from '@openartifactsai/editor-kit';
import { ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, ALT, MOD } from '@openartifactsai/editor-kit/react';
import { Check, History, Keyboard, Lock, LockOpen, MessageSquareOff, MessagesSquare, Pencil } from 'lucide-react';
import { type ReactElement, type ReactNode, useEffect, useState } from 'react';
import { otherTabsWordsNow } from '../app/doc-words.ts';
import { maybeSession } from '../app/session.ts';
import { setDocs, useDocs } from '../app/store.ts';
import { toggleCommentList } from '../comments/list-view.ts';
import { useEditor } from '../editor/format.ts';
import { chipWordsOnPage } from '../find/controller.ts';
import { mayLock, setLocked } from '../saving/lock.ts';
import { LOCK_MENU_WORDS } from '../saving/words.ts';
import { useHeldReason } from '../offline/held.ts';
import { toggleShortcuts } from './ShortcutsDialog.tsx';
import { setTopBar } from './store.ts';
import { byCharacterLine, countEditor, countLines, documentLine } from './word-count.ts';
import { uiText, uiFormat } from '@openartifactsai/ui/language';

const ICON = 'size-4 text-chrome-muted';

/**
 * A row that is on or off: its icon, or a check in its place while on. A check column of its own (the menu item's
 * `checked`) would push these rows' icons out of line with the others.
 */
const toggleIcon = (on: boolean, icon: ReactNode): ReactNode => (on ? <Check className="size-4 text-chrome-accent" strokeWidth={2.25} /> : icon);

/**
 * The open tab’s words and characters (or the selection’s), counted as the menu opens; nothing while it can’t be edited.
 * Under them, apart: the tab by the character when it holds Chinese or Japanese, and the whole doc when it has more
 * tabs than this one (the others as the server counts them, so that line comes a moment later).
 */
export function WordCount(): ReactNode {
  const [count] = useState(() => {
    const { view } = useEditor.getState();
    return view?.editable ? countEditor(view.state, chipWordsOnPage) : null;
  });
  const lines = count ? countLines(count) : null;
  const [others, setOthers] = useState<number | null>(null);
  useEffect(() => {
    if (lines) announce(uiFormat`${lines[0]}, ${lines[1]}`);
    // Said once, as the menu opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const { project, activeTab } = useDocs.getState();
    if (!count || (project?.files.length ?? 0) < 2) return;
    let shown = true;
    void otherTabsWordsNow(() => useDocs.getState().project?.files ?? [], activeTab).then(words => {
      if (shown) setOthers(words);
    });
    return () => {
      shown = false;
    };
  }, [count]);
  if (!count || !lines) return null;
  const byCharacter = byCharacterLine(count);
  return (
    <>
      <div className="flex flex-col gap-0.5 px-2.5 py-1 text-[13px] text-chrome-muted tabular-nums" data-doc-word-count="">
        <div>{lines[0]}</div>
        <div>{lines[1]}</div>
      </div>
      {byCharacter !== null || others !== null ? (
        <div className="flex flex-col gap-0.5 px-2.5 pb-1 text-[13px] text-chrome-muted tabular-nums" data-doc-word-count-more="">
          {byCharacter !== null ? <div data-doc-words-by-character="">{byCharacter}</div> : null}
          {others !== null ? <div data-doc-words-document="">{documentLine(others + count.tab.words)}</div> : null}
        </div>
      ) : null}
      <ChromeMenuSeparator />
    </>
  );
}

/** The doc's menu under `trigger`, the doc's name. */
export function DocMenu({ trigger }: { trigger: ReactElement<Record<string, unknown>> }): ReactNode {
  const writable = useDocs(state => state.writable);
  const comments = useDocs(state => state.comments);
  const history = useDocs(state => state.history);
  const locked = useDocs(state => !!state.project?.locked);
  const hasComments = !!maybeSession()?.comments;
  const lockable = mayLock();
  const held = useHeldReason();
  return (
    <ChromeMenu align="start" trigger={trigger}>
      {hasComments ? (
        <ChromeMenuItem
          icon={toggleIcon(comments === 'all', <MessagesSquare className={ICON} strokeWidth={1.5} />)}
          onSelect={toggleCommentList}
        >
          {uiText('Show all comments')}
        </ChromeMenuItem>
      ) : null}
      {hasComments ? (
        <ChromeMenuItem
          icon={<MessageSquareOff className={ICON} strokeWidth={1.5} />}
          shortcut={`${ALT}⇧C`}
          onSelect={() => setDocs({ comments: comments === 'hidden' ? 'margin' : 'hidden' })}
        >
          {comments === 'hidden' ? uiText('Show comments') : uiText('Hide comments')}
        </ChromeMenuItem>
      ) : null}
      <ChromeMenuItem icon={toggleIcon(history, <History className={ICON} strokeWidth={1.5} />)} onSelect={() => setDocs({ history: !history })}>
        {uiText('Version history')}
      </ChromeMenuItem>
      {writable || lockable ? <ChromeMenuSeparator /> : null}
      {writable ? (
        <ChromeMenuItem icon={<Pencil className={ICON} strokeWidth={1.5} />} disabled={!!held} reason={held} onSelect={() => setTopBar({ renaming: true })}>
          {uiText('Rename')}
        </ChromeMenuItem>
      ) : null}
      {lockable ? (
        <ChromeMenuItem
          icon={locked ? <LockOpen className={ICON} strokeWidth={1.5} /> : <Lock className={ICON} strokeWidth={1.5} />}
          disabled={!!held}
          reason={held}
          onSelect={() => void setLocked(!locked)}
        >
          {locked ? LOCK_MENU_WORDS.unlock : LOCK_MENU_WORDS.lock}
        </ChromeMenuItem>
      ) : null}
      <ChromeMenuSeparator />
      <ChromeMenuItem icon={<Keyboard className={ICON} strokeWidth={1.5} />} shortcut={`${MOD}/`} onSelect={() => toggleShortcuts()}>
        {uiText('Keyboard shortcuts')}
      </ChromeMenuItem>
    </ChromeMenu>
  );
}

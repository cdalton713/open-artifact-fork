/** The bar on a code block: its language, Show / Hide source on a live block, View larger on a diagram, Copy code, and More actions (delete it). */
import { announce } from '@openartifactsai/editor-kit';
import { ChromeButton, ChromeMenu, ChromeMenuItem, Tip } from '@openartifactsai/editor-kit/react';
import { toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { Check, Copy, Ellipsis, Expand, Trash2 } from 'lucide-react';
import type { EditorView } from 'prosemirror-view';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { FROM_BLOCK_MENU } from '../suggest/whole-blocks.ts';
import { LanguagePicker } from './LanguagePicker.tsx';
import { type LiveKind, findLanguage, languageLabel } from './languages.ts';

/** A code block's More actions menu is asked for with this event on its bar (by the dots beside the block). */
export const CODE_MENU_EVENT = 'doc-code-menu';

/** How long the copy button shows its check. */
const COPIED_MS = 1200;

export interface CodeBarProps {
  view: EditorView;
  getPos(): number | undefined;
  language: string | null;
  detected: string | null;
  live: LiveKind | null;
  /** Whether the source shows (always, for a block that isn't live). */
  sourceShown: boolean;
  /** The source can't be hidden (it is empty, or being edited). */
  sourceLocked: boolean;
  onToggleSource(): void;
  /** Opens the diagram on its own; null for a block that shows none. `from`: the button, which gets the focus back. */
  onViewLarger: ((from: HTMLElement) => void) | null;
  text(): string;
}

function setLanguage(view: EditorView, getPos: () => number | undefined, language: string | null): void {
  const pos = getPos();
  if (pos === undefined) return;
  const node = view.state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'codeBlock') return;
  if ((node.attrs.language ?? null) !== language) view.dispatch(view.state.tr.setNodeAttribute(pos, 'language', language));
  announce(uiFormat`Language set to ${language ? (findLanguage(language)?.label ?? language) : uiText('auto')}`);
}

/** What a code block's menu deletes it as, and what is said once it is gone: a diagram, a drawn block, or code. */
const DELETE_WORDS: Record<'diagram' | 'live' | 'code', { row: string; done: string }> = {
  diagram: { row: uiText('Delete diagram'), done: uiText('Diagram deleted') },
  live: { row: uiText('Delete block'), done: uiText('Block deleted') },
  code: { row: uiText('Delete code block'), done: uiText('Code block deleted') },
};

function deleteBlock(view: EditorView, getPos: () => number | undefined, done: string): void {
  const pos = getPos();
  const node = pos === undefined ? null : view.state.doc.nodeAt(pos);
  if (pos === undefined || node?.type.name !== 'codeBlock') return;
  const before = view.state.doc;
  view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize).setMeta(FROM_BLOCK_MENU, true).scrollIntoView());
  view.focus();
  if (!view.state.doc.eq(before)) announce(done);
}

export function CodeBar({ view, getPos, language, detected, live, sourceShown, sourceLocked, onToggleSource, onViewLarger, text }: CodeBarProps): ReactNode {
  const [copied, setCopied] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const timer = useRef(0);
  const spot = useRef<HTMLSpanElement>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const bar = spot.current?.closest('.code-block-bar');
    if (!bar) return undefined;
    const open = () => setMoreOpen(true);
    bar.addEventListener(CODE_MENU_EVENT, open);
    return () => bar.removeEventListener(CODE_MENU_EVENT, open);
  }, []);
  const writable = view.editable;
  const deleteWords = DELETE_WORDS[live === 'mermaid' ? 'diagram' : live ? 'live' : 'code'];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      announce(uiText('Code copied'));
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    } catch {
      const title = live && !sourceShown ? uiText('Couldn’t copy — open Source, then select the text and press ⌘C (Ctrl+C)') : uiText('Couldn’t copy — select the code and press ⌘C (Ctrl+C)');
      toast.add({ title, type: 'error' });
    }
  };

  return (
    <>
      <LanguagePicker
        shown={languageLabel(language, detected)}
        language={language}
        disabled={!writable}
        onPick={next => setLanguage(view, getPos, next)}
        onClose={() => {
          if (writable) requestAnimationFrame(() => !view.isDestroyed && view.focus());
        }}
      />
      <span ref={spot} className="flex-1" />
      {live ? (
        <ChromeButton className="h-6 px-1.5 text-[12px] text-chrome-muted" aria-pressed={sourceShown} disabled={sourceLocked} onClick={onToggleSource}>
          {sourceShown ? uiText('Hide source') : uiText('Show source')}
        </ChromeButton>
      ) : null}
      {onViewLarger ? (
        <Tip label={uiText('View larger')} side="top">
          <ChromeButton square aria-label={uiText('View larger')} className="size-6 text-chrome-muted" onClick={event => onViewLarger(event.currentTarget)}>
            <Expand className="size-3.5" strokeWidth={1.75} />
          </ChromeButton>
        </Tip>
      ) : null}
      <Tip label={copied ? uiText('Code copied') : uiText('Copy code')} side="top">
        <ChromeButton square aria-label={uiText('Copy code')} className="size-6 text-chrome-muted" onClick={() => void copy()}>
          {copied ? <Check className="size-3.5" strokeWidth={2.25} /> : <Copy className="size-3.5" strokeWidth={1.75} />}
        </ChromeButton>
      </Tip>
      {writable ? (
        <ChromeMenu
          align="end"
          open={moreOpen}
          onOpenChange={setMoreOpen}
          tip={{ label: uiText('More actions') }}
          trigger={
            <ChromeButton square aria-label={uiText('More actions')} className="size-6 text-chrome-muted">
              <Ellipsis className="size-3.5" strokeWidth={1.75} />
            </ChromeButton>
          }
        >
          <ChromeMenuItem danger icon={<Trash2 className="size-4" />} onSelect={() => deleteBlock(view, getPos, deleteWords.done)}>
            {deleteWords.row}
          </ChromeMenuItem>
        </ChromeMenu>
      ) : null}
    </>
  );
}

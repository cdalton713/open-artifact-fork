/** The typos of the open tab, at the head of the comments list: accept or reject each or all, and take either back. */
import { ChromeButton, TipButton, TipGroup } from '@openartifactsai/editor-kit/react';
import { uiText } from '@openartifactsai/ui/language';
import { Check, ChevronRight, EyeOff, Undo2, X } from 'lucide-react';
import { TextSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';
import { useDocs } from '../app/store.ts';
import { unfoldTo } from '../editor/fold.ts';
import { useEditor } from '../editor/format.ts';
import { useProposedEdits } from '../suggest/mode.ts';
import { ProgressRow } from '../writing/ProgressRow.tsx';
import { PROGRESS_LABELS } from '../writing/requests.ts';
import type { KeptFix } from './kept.ts';
import { fixesMade } from './plugin.ts';
import { acceptTypos, rejectTypos, stopChecking, type Typos, typosIn, undoTypos, useReview } from './review.ts';
import type { SpellingIssue } from './rules.ts';

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;
/** How much of the line around the words a row shows. */
const AROUND = 24;

/** What the list has to show of the typos; null while they weren't asked for or can't be changed here. */
export function useTypos(): Typos | null {
  const shown = useReview(state => state.shown);
  const writable = useDocs(state => state.writable);
  const suggesting = useProposedEdits();
  const state = useEditor(editor => (shown && writable && !suggesting ? editor.state : null));
  return state ? typosIn(state) : null;
}

export const hasTypoRows = (typos: Typos | null, { checking, said }: { checking: boolean; said: string | null }): boolean =>
  !!typos && (checking || !!said || typos.open.length + typos.decided.length > 0);

function show(view: EditorView, { from, to }: { from: number; to: number }): void {
  unfoldTo(view, from);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)).setMeta('addToHistory', false).scrollIntoView());
  view.focus();
}

function around(view: EditorView, { from, to }: { from: number; to: number }): [string, string] {
  const { doc } = view.state;
  const $from = doc.resolve(from);
  return [
    doc.textBetween(Math.max($from.start(), from - AROUND), from, '', ' ').trimStart(),
    doc.textBetween(to, Math.min($from.end(), to + AROUND), '', ' ').trimEnd(),
  ];
}

/** Spaces alone would leave nothing to see. */
const visible = (words: string): string => (words.trim() ? words : words.replace(/ /g, '\u00b7'));

function OpenRow({ view, issue }: { view: EditorView; issue: SpellingIssue }): ReactNode {
  const words = useId();
  const [before, after] = around(view, issue);
  const now = issue.suggestions[0] ?? '';
  return (
    <li className="flex items-start gap-1 py-2 pr-2 pl-4 hover:bg-chrome-hover" data-typo={issue.word}>
      <button type="button" className="min-w-0 flex-1 rounded-sm text-start outline-none focus-visible:outline-2 focus-visible:outline-chrome-focus" onClick={() => show(view, issue)}>
        <span className="block text-[11px] text-chrome-muted">{issue.label}</span>
        <span id={words} className="line-clamp-3 break-words text-[13px]">
          <span className="text-chrome-muted">{before}</span>
          <del className="text-chrome-muted">{visible(issue.word)}</del> <ins className="font-medium no-underline">{visible(now)}</ins>
          <span className="text-chrome-muted">{after}</span>
        </span>
      </button>
      <TipButton square tip={uiText('Accept')} aria-label={uiText('Accept')} aria-describedby={words} data-typo-do="accept" onClick={() => acceptTypos(view, [issue])}>
        <Check {...ICON} />
      </TipButton>
      <TipButton square tip={uiText('Reject')} aria-label={uiText('Reject')} aria-describedby={words} data-typo-do="reject" onClick={() => rejectTypos(view, [issue])}>
        <X {...ICON} />
      </TipButton>
    </li>
  );
}

function DecidedRow({ view, fix }: { view: EditorView; fix: KeptFix }): ReactNode {
  const words = useId();
  const made = fix.verdict === 'made';
  return (
    <li className="flex items-center gap-2 py-1 pr-2 pl-4 text-[13px] text-chrome-muted" data-typo-decided={fix.verdict}>
      {made ? <Check aria-hidden className="size-3.5 flex-none" strokeWidth={1.75} /> : <EyeOff aria-hidden className="size-3.5 flex-none" strokeWidth={1.75} />}
      <button type="button" id={words} className="min-w-0 flex-1 truncate rounded-sm text-start outline-none focus-visible:outline-2 focus-visible:outline-chrome-focus" onClick={() => show(view, fix)}>
        {made ? (
          <>
            <del>{visible(fix.was)}</del> <ins className="text-chrome-fg no-underline">{visible(fix.now)}</ins>
          </>
        ) : (
          <>
            <span className="text-chrome-fg">{visible(fix.was)}</span> {uiText('Ignored')}
          </>
        )}
      </button>
      <TipButton square tip={uiText('Undo')} aria-label={uiText('Undo')} aria-describedby={words} data-typo-do="undo" onClick={() => undoTypos(view, [fix])}>
        <Undo2 {...ICON} />
      </TipButton>
    </li>
  );
}

function Decided({ view, fixes }: { view: EditorView; fixes: KeptFix[] }): ReactNode {
  const folded = useReview(state => state.folded);
  const made = fixes.filter(fix => fix.verdict === 'made').length;
  return (
    <>
      <div className="flex items-center gap-1 py-1 pr-2 pl-2.5">
        <button
          type="button"
          aria-expanded={!folded}
          data-typos-decided=""
          className="flex min-w-0 flex-1 items-center gap-1 rounded-sm py-1 text-start text-[12px] text-chrome-muted outline-none hover:text-chrome-fg focus-visible:outline-2 focus-visible:outline-chrome-focus"
          onClick={() => useReview.setState({ folded: !folded })}
        >
          <ChevronRight aria-hidden className={`size-3.5 flex-none transition-transform ${folded ? '' : 'rotate-90'}`} strokeWidth={1.75} />
          <span className="truncate">{made ? fixesMade(made) : uiText('Ignored in this Doc')}</span>
        </button>
        <ChromeButton className="text-[12px]!" data-typos-undo="" onClick={() => undoTypos(view, fixes)}>
          {fixes.length > 1 ? uiText('Undo all') : uiText('Undo')}
        </ChromeButton>
      </div>
      {folded ? null : (
        <ul>
          {fixes.map(fix => (
            <DecidedRow key={fix.id} view={view} fix={fix} />
          ))}
        </ul>
      )}
    </>
  );
}

export function TyposSection({ typos }: { typos: Typos }): ReactNode {
  const view = useEditor(state => state.view);
  const { checking, said } = useReview();
  const section = useRef<HTMLElement>(null);
  // A row leaves with its button: the keyboard goes on to the row that takes its place, or to what was decided.
  const left = useRef<{ act: string; row: number } | null>(null);
  useLayoutEffect(() => {
    const from = left.current;
    left.current = null;
    if (!from || !section.current || section.current.contains(document.activeElement)) return;
    const same = section.current.querySelectorAll<HTMLElement>(`[data-typo-do="${from.act}"]`);
    (same[Math.min(from.row, same.length - 1)] ?? section.current.querySelector<HTMLElement>('[data-typos-decided]') ?? section.current).focus();
  });
  if (!view) return null;
  const { open, decided } = typos;
  return (
    <TipGroup>
      <section
        ref={section}
        tabIndex={-1}
        aria-label={uiText('Spelling fixes')}
        data-typos=""
        className="flex flex-col outline-none"
        onClickCapture={event => {
          const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-typo-do]') : null;
          const act = button?.dataset.typoDo;
          if (!button || !act) return;
          left.current = { act, row: [...event.currentTarget.querySelectorAll(`[data-typo-do="${act}"]`)].indexOf(button) };
        }}
      >
        <div className="flex min-h-9 items-center gap-1 pt-1.5 pr-2 pl-4">
          <h3 className="min-w-0 flex-1 truncate text-[12px] font-medium">
            {uiText('Spelling fixes')}
            {open.length ? <span className="ml-1.5 font-normal text-chrome-muted">{open.length}</span> : null}
          </h3>
          {open.length > 1 ? (
            <>
              <ChromeButton className="text-[12px]!" data-typos-all="reject" onClick={() => rejectTypos(view, open)}>
                {uiText('Reject all')}
              </ChromeButton>
              <ChromeButton className="text-[12px]!" data-typos-all="accept" onClick={() => acceptTypos(view, open)}>
                {uiText('Accept all')}
              </ChromeButton>
            </>
          ) : null}
        </div>
        {checking ? (
          <div className="flex flex-col gap-1 px-4 pt-1 pb-2 text-[12px]">
            <ProgressRow words={PROGRESS_LABELS.spell} onStop={stopChecking} />
            <p className="text-chrome-muted">{uiText('Your model receives the text of this tab. Other readers only see changes you keep.')}</p>
          </div>
        ) : null}
        {said ? (
          <p className="px-4 pt-0.5 pb-2 text-[12px] text-chrome-muted" data-typos-said="">
            {said}
          </p>
        ) : null}
        {open.length ? (
          <ul>
            {open.map(issue => (
              <OpenRow key={`${issue.from}:${issue.word}`} view={view} issue={issue} />
            ))}
          </ul>
        ) : null}
        {decided.length ? <Decided view={view} fixes={decided} /> : null}
      </section>
    </TipGroup>
  );
}

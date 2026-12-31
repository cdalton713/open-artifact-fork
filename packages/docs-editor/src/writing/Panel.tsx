import { committed } from '@openartifactsai/docs-core';
import { announce } from '@openartifactsai/editor-kit';
import { ChromeButton } from '@openartifactsai/editor-kit/react';
import { Button, isComposingKey } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { Sparkles, X } from 'lucide-react';
import { closeHistory } from 'prosemirror-history';
import { TextSelection } from 'prosemirror-state';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { docClient } from '../app/doc-client.ts';
import { serverGone } from '../app/online.ts';
import { maybeSession } from '../app/session.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { commentOnSelection } from '../comments/actions.ts';
import { canComment, setCommentUi } from '../comments/store.ts';
import { pmDocOf } from '../editor/binding.ts';
import { currentView, useEditor } from '../editor/format.ts';
import { isCutOff } from '../offline/connection.ts';
import { heldOffline, useHeldReason } from '../offline/held.ts';
import { NEEDS_CONNECTION } from '../offline/words.ts';
import { suggestingNow, useProposedEdits } from '../suggest/mode.ts';
import { Activity } from './Activity.tsx';
import { OverviewPanel } from './OverviewPanel.tsx';
import { applyStructured, applyWording, uniqueQuote } from './passage.ts';
import {
  ask,
  requestFailure,
  type Answer,
  CATEGORIES,
  CATEGORY_LABELS,
  HELPLINES,
  isEditTask,
  isStructuralTask,
  LABELS,
  type Material,
  NOTHING_TO_FIX,
  PROGRESS_LABELS,
  READER_LABELS,
  READERS,
  REVIEW_PRESETS,
  type Task,
  UNFINISHED,
} from './requests.ts';
import { ProgressRow } from './ProgressRow.tsx';
import { closeWork, type Work, useWork } from './store.ts';

const CHANGED = uiText('These words have changed since you asked. Select them again.');
const FIELD = 'w-full rounded-lg border border-chrome-line bg-chrome px-2.5 py-2 focus-visible:outline-chrome-focus';

export function WritingPanel(): ReactNode {
  const work = useWork(state => state.current);
  const tab = useDocs(state => state.activeTab);
  if (!work || work.tab !== tab) return null;
  return <Panel key={work.id} work={work} />;
}

function Panel({ work }: { work: Work }): ReactNode {
  const { tool, tab } = work;
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const target = panel.current?.querySelector<HTMLElement>('textarea') ?? panel.current;
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <aside
      ref={panel}
      data-writing-panel={tool}
      aria-label={LABELS[tool]}
      tabIndex={-1}
      onKeyDown={event => {
        if (event.key !== 'Escape' || isComposingKey(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        closeWork();
      }}
      className="z-40 flex w-[340px] max-w-full flex-none flex-col border-l border-chrome-line bg-chrome text-[13px] text-chrome-fg outline-none max-lg:absolute max-lg:inset-y-0 max-lg:right-0 max-lg:shadow-chrome-popup"
    >
      <div className="flex min-h-12 flex-none items-center gap-2 border-b border-chrome-line px-4">
        <Sparkles className="size-4 shrink-0 text-chrome-accent" />
        <h2 className="flex-1 font-semibold">{LABELS[tool]}</h2>
        <ChromeButton square aria-label={uiText('Close')} onClick={() => closeWork()}>
          <X className="size-4" />
        </ChromeButton>
      </div>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 leading-5 [overflow-wrap:anywhere]">
        {tool === 'overview' ? (
          <OverviewPanel tab={tab} />
        ) : tool === 'catchUp' || tool === 'turn' ? (
          <Activity tab={tab} catchUp={tool === 'catchUp'} />
        ) : (
          <Request work={work} task={tool} />
        )}
      </div>
    </aside>
  );
}

function Request({ work, task }: { work: Work; task: Task }): ReactNode {
  const { passage, tab, doc } = work;
  const [preset, setPreset] = useState<'facts' | 'gaps' | 'newcomer' | 'custom'>('custom');
  const [reader, setReader] = useState(READERS[0]!);
  const [categories, setCategories] = useState(CATEGORIES);
  const [request, setRequest] = useState('');
  const [asked, setAsked] = useState('');
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [selectedVariant, setSelectedVariant] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const call = useRef<AbortController | null>(null);
  const changed = useEditor(state => state.state?.doc !== doc || state.tab !== tab);
  const suggesting = useProposedEdits();
  const writable = useDocs(state => state.writable && !state.outdated && state.saving[tab] !== 'stopped');
  const held = useHeldReason();
  const edit = isEditTask(task);
  const blocked = edit && (!writable || suggesting);
  useEffect(() => {
    if (changed || blocked) call.current?.abort();
    return () => call.current?.abort();
  }, [changed, blocked]);
  if (changed) return <p role="alert">{CHANGED}</p>;
  if (blocked) return <p role="alert">{suggesting ? uiText('Switch to Editing to change the text.') : uiText('You can\u2019t edit this document right now.')}</p>;
  if (edit && !passage) return <p role="alert">{uiText('Choose plain text without chips, mixed formatting or open suggestions.')}</p>;

  const run = async () => {
    if (heldOffline()) return;
    const sample = maybeSession()?.sample;
    const sync = docClient().openTabOf(tab)?.sync;
    if (!sample || !sync || call.current || currentView()?.state.doc !== doc || getDocs().activeTab !== tab) return;
    let source: Material;
    if (passage) source = { passage: passage.lines.map(line => line.text), before: passage.before, after: passage.after };
    else {
      const page = pmDocOf(committed(sync.shadow));
      source = { tab: page.textBetween(0, page.content.size, '\n', ' ') };
    }
    if (source.tab !== undefined && !source.tab.trim()) return setError(uiText('Write something first'));
    if (isCutOff()) return setError(NEEDS_CONNECTION);
    if (task === 'review') Object.assign(source, { reader, categories });
    if (request.trim() || asked) {
      source.request = request.trim() || asked;
      if (answer && 'versions' in answer && request.trim()) source.previous = answer.versions.map(item => item.lines);
    }
    const controller = new AbortController();
    call.current = controller;
    setError('');
    setBusy(true);
    try {
      const result = await ask(sample, task, source, controller.signal);
      if (currentView()?.state.doc !== doc || call.current !== controller) return;
      setAnswer(result);
      setSelectedVariant(0);
      setAsked(source.request ?? '');
      setRequest('');
      announce('say' in result ? result.say || uiText('Support') : uiText('Agent finished'));
    } catch (failure) {
      if (!controller.signal.aborted) setError(serverGone() ? NEEDS_CONNECTION : requestFailure(failure));
    } finally {
      if (call.current === controller) {
        call.current = null;
        setBusy(false);
      }
    }
  };

  const apply = (lines: string[]) => {
    const view = currentView();
    if (!view?.editable || !passage || view.composing || !getDocs().writable || suggestingNow() || getDocs().activeTab !== tab)
      return setError(UNFINISHED);
    const tr = isStructuralTask(task) ? applyStructured(view.state, passage, task, lines) : applyWording(view.state, passage, lines);
    if (!tr) return setError(CHANGED);
    view.dispatch(tr);
    if (!view.state.doc.eq(tr.doc)) return setError(UNFINISHED);
    view.dispatch(closeHistory(view.state.tr));
    closeWork();
    announce(uiText('Agent edited the selection'));
  };

  const pointTo = async (from: number, to: number, note?: string) => {
    const view = currentView();
    if (view?.state.doc !== doc) return;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, from, to)).scrollIntoView());
    if (note && (await commentOnSelection())) {
      setCommentUi(state => (state.composer && !state.composer.text ? { composer: { ...state.composer, text: note, send: false } } : {}));
      closeWork(false);
    } else view.focus();
  };

  const writing = task === 'continue' || task === 'plan' || task === 'brainstorm';
  const prompt =
    task === 'versions' && answer
      ? uiText('Change the variants')
      : writing
        ? uiText('Describe what to write')
        : edit
          ? uiText('Ask Agent to change this')
          : uiText('What should Agent look for? (optional)');
  const action = answer
    ? request.trim()
      ? task === 'versions'
        ? uiText('Change the variants')
        : uiText('Ask for changes')
      : task === 'review'
        ? uiText('Review again')
        : uiText('Try again')
    : task === 'change'
      ? uiText('Ask Agent')
      : LABELS[task];

  const multipleVersions = answer && !busy && 'versions' in answer && answer.versions.length > 1 ? answer.versions : null;

  return (
    <>
      {passage && !writing && (
        <blockquote className="max-h-32 overflow-auto whitespace-pre-wrap border-l-2 border-chrome-line pl-3 text-chrome-muted">
          {passage.lines.map(line => line.text).join('\n')}
        </blockquote>
      )}
      {task === 'review' && (
        <>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={uiText('Review presets')}>
            {REVIEW_PRESETS.map(item => (
              <button
                key={item.id}
                type="button"
                disabled={busy}
                aria-pressed={preset === item.id}
                className={`rounded-full border px-2.5 py-1 text-xs transition ${
                  preset === item.id
                    ? 'border-chrome-accent bg-chrome-accent/10 font-medium text-chrome-accent'
                    : 'border-chrome-line text-chrome-muted hover:border-chrome-fg/40 hover:text-chrome-fg'
                }`}
                onClick={() => {
                  setPreset(item.id);
                  setReader(item.reader);
                  setCategories([...item.categories]);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-1.5">
            {uiText('Read as')}
            <select
              className={FIELD}
              disabled={busy}
              value={reader}
              onChange={event => {
                setReader(event.target.value);
                setPreset('custom');
              }}
            >
              {READERS.map(name => (
                <option key={name} value={name}>
                  {READER_LABELS[name] ?? name}
                </option>
              ))}
            </select>
          </label>
          <fieldset disabled={busy}>
            <legend className="mb-1 font-medium">{uiText('Check for')}</legend>
            {CATEGORIES.map(label => (
              <label key={label} className="flex items-center gap-2 py-1">
                <input
                  type="checkbox"
                  checked={categories.includes(label)}
                  onChange={event => {
                    setCategories(event.target.checked ? [...categories, label] : categories.filter(name => name !== label));
                    setPreset('custom');
                  }}
                />
                {CATEGORY_LABELS[label] ?? label}
              </label>
            ))}
          </fieldset>
        </>
      )}
      {task === 'facts' && <p>{uiText('Checks claims against the text of this tab. Open external sources yourself to verify them.')}</p>}
      {asked && <p className="text-chrome-muted">{uiFormat`You asked for \u201c${asked}\u201d`}</p>}
      {answer && !busy && 'versions' in answer && (
        <div
          className="space-y-3 outline-none"
          tabIndex={multipleVersions ? 0 : undefined}
          aria-label={multipleVersions ? uiText('Press Up or Down to hear the versions, then Enter to use one') : undefined}
          onKeyDown={event => {
            if (!multipleVersions || isComposingKey(event.nativeEvent)) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              const delta = event.key === 'ArrowDown' ? 1 : -1;
              const next = (selectedVariant + delta + multipleVersions.length) % multipleVersions.length;
              setSelectedVariant(next);
              const chosen = multipleVersions[next]!;
              const said = chosen.lines.join(' ');
              announce(chosen.title ? uiFormat`${chosen.title}: ${said}` : said);
            } else if (event.key === 'Enter' && event.target === event.currentTarget) {
              event.preventDefault();
              const chosen = multipleVersions[selectedVariant];
              if (chosen) apply(chosen.lines);
            }
          }}
        >
          {multipleVersions ? (
            <p className="text-xs text-chrome-muted">{uiText('Press Up or Down to hear the versions, then Enter to use one.')}</p>
          ) : null}
          {answer.versions.map(({ title, lines }, index) => {
            const same = !isStructuralTask(task) && passage?.lines.every((line, i) => line.text.trim() === lines[i]);
            const highlighted = !!multipleVersions && index === selectedVariant;
            return (
              <section
                key={index}
                className={`space-y-2 rounded-lg border p-3 ${highlighted ? 'border-chrome-accent bg-chrome-hover/40' : 'border-chrome-line'}`}
                onClick={() => setSelectedVariant(index)}
              >
                {title && <h3 className="font-semibold">{title}</h3>}
                {lines.map((line, at) =>
                  line ? (
                    <p key={at} dir="auto">
                      {line}
                    </p>
                  ) : (
                    <p key={at} dir="auto" className="text-chrome-muted">
                      <del>{passage?.lines[at]?.text}</del>
                    </p>
                  ),
                )}
                {same ? (
                  <p className="text-chrome-muted">{task === 'spell' ? NOTHING_TO_FIX : uiText('No change')}</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="primary" onClick={() => apply(lines)}>
                      {writing ? uiText('Keep as text') : isStructuralTask(task) ? uiText('Insert') : uiText('Use this wording')}
                    </Button>
                    {task === 'steel' && passage && canComment() && (
                      <Button onClick={() => void pointTo(passage.lines[0]!.from, passage.lines.at(-1)!.to, lines.join('\n'))}>{uiText('Keep as a comment')}</Button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
      {answer && !busy && 'say' in answer && (
        <section className="space-y-2 rounded-lg border border-chrome-line p-3" data-writing-said={answer.care ? 'care' : 'say'}>
          {answer.care && <h3 className="font-semibold">{uiText('Support')}</h3>}
          {answer.say && <p dir="auto">{answer.say}</p>}
          {answer.care ? (
            <a href={`https://${HELPLINES}`} target="_blank" rel="noopener noreferrer" className="text-chrome-accent underline underline-offset-2">
              {HELPLINES}
            </a>
          ) : (
            <p className="text-chrome-muted">{uiText('Nothing was changed.')}</p>
          )}
        </section>
      )}
      {answer && !busy && 'notes' in answer && (
        <>
          {!answer.notes.length ? (
            <p>{uiText('No issues found.')}</p>
          ) : (
            <div className="flex items-center justify-between text-xs text-chrome-muted">
              <span>{answer.notes.length === 1 ? uiText('1 note') : uiFormat`${answer.notes.length} notes`}</span>
              <button
                type="button"
                className="rounded px-1.5 py-0.5 text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg"
                onClick={() => {
                  setAnswer(null);
                  announce(uiText('Review notes cleared'));
                }}
              >
                {uiText('Remove all')}
              </button>
            </div>
          )}
          {answer.notes.map((note, index) => {
            const range = uniqueQuote(doc, note.quote);
            return (
              <section key={index} className="space-y-2 rounded-lg border border-chrome-line p-3">
                {note.title && <h3 className="font-semibold">{note.title}</h3>}
                {range && (
                  <button
                    className="block border-l-2 border-chrome-line pl-2 text-left text-chrome-muted hover:underline"
                    onClick={() => void pointTo(range.from, range.to)}
                  >
                    {note.quote}
                  </button>
                )}
                <p dir="auto">{note.text}</p>
                {range && canComment() && <Button onClick={() => void pointTo(range.from, range.to, note.text)}>{uiText('Keep as a comment')}</Button>}
              </section>
            );
          })}
        </>
      )}
      {held && !busy ? <p role="status">{held}</p> : error && <p role="alert">{error}</p>}
      {busy ? (
        <ProgressRow
          words={PROGRESS_LABELS[task]}
          onStop={() => {
            call.current?.abort();
            setError(UNFINISHED);
          }}
        />
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={event => {
            event.preventDefault();
            void run();
          }}
        >
          <textarea
            value={request}
            aria-label={prompt}
            placeholder={prompt}
            rows={2}
            maxLength={2000}
            onChange={event => setRequest(event.target.value)}
            className={FIELD}
          />
          <p className="text-xs text-chrome-muted">
            {edit
              ? uiText('Your model receives the selected text and nearby words. Other readers only see changes you keep.')
              : uiText('Your model receives the text of this tab. Other readers only see changes you keep.')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" type="submit" disabled={!!held || (!categories.length && task === 'review') || (task === 'change' && !request.trim() && !answer)}>
              {action}
            </Button>
            <Button variant="ghost" onClick={() => closeWork()}>
              {uiText('Discard')}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}

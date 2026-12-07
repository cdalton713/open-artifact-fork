/**
 * The consent dialog: a page of this artifact asks to use an AI model (`grant/ask`). The person picks the source
 * (or adds one in place) and allows this page, its type, or every page; or does not allow it. Another tab's answer
 * (`grant/answered`) closes it. Asks waiting behind the shown one never stack a second dialog (`grant.ts`). Under the
 * sources, the selected one's model and effort (`SourceModelChoice`): a change is kept on the source as the person
 * allows the page (as in Settings → Models), and "Don't allow" keeps nothing.
 */

import type { GrantAskEvent, GrantScope, ModelsListResponse } from '@openartifactsai/protocol';
import { Button, Dialog, Menu, MenuItem, cn, isComposingKey } from '@openartifactsai/ui';
import { ChevronDown, Info, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ModelSourceForm, type SavedSourceInfo } from '../../components/ModelSourceForm.tsx';
import { errorText } from '../../lib/api.ts';
import { models as modelRoutes } from '../../lib/models-backend.ts';
import { choiceRequest, choiceSourceName, choiceStart, sourceChoiceOf, type ChoiceDraft } from '../../lib/source-choice.ts';
import { typeNameOf } from '../../lib/usage.ts';
import { t } from '../../lib/i18n.ts';
import { answerGrant } from '../actions.ts';
import { ADD_SOURCE, SCOPE_LABELS, allowScopes, bodyKey, canAllow, choiceRows, keptChoice, shownAsk, type AddedSource } from '../grant.ts';
import { useDialogFocus } from '../page-inert.ts';
import { useBoot, useShell } from '../store.ts';
import { SourceModelChoice } from './SourceModelChoice.tsx';

/** What the dialog keeps for the ask it shows (a new ask starts afresh). */
interface AskState {
  ask: string;
  selected: string | null;
  busy: boolean;
  error: string;
  /** The model and effort chosen for each source, until the person allows. */
  drafts?: Record<string, ChoiceDraft>;
}

/** The dialog, mounted once in the Shell; it shows while an ask waits. */
export function GrantDialog() {
  const boot = useBoot();
  const current = useShell((state) => shownAsk(state.grantAsks));
  // The ask stays drawn while the dialog closes, so its words do not vanish before it has faded.
  const [drawn, setDrawn] = useState<GrantAskEvent | null>(current);
  if (current && current !== drawn) setDrawn(current);
  const ask = current ?? drawn;
  const [added, setAdded] = useState<AddedSource[]>([]);
  const [state, setState] = useState<AskState | null>(null);
  const [taken, setTaken] = useState<string[]>([]);
  // The sources' settings, for the selected one's model and effort; read again for each ask and after a change.
  const [sources, setSources] = useState<ModelsListResponse | null>(null);
  const [readAgain, setReadAgain] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);
  // "Don't allow" takes the focus as the dialog opens, so a stray Enter never allows the page (nor closes the dialog
  // without an answer); the person moves to the sources with Tab or a click, and Enter there allows this page.
  const denyRef = useRef<HTMLButtonElement | null>(null);
  const name = useId();

  const rows = ask ? choiceRows(ask, added, t) : [];
  const own = ask && state?.ask === ask.ask ? state : null;
  const selected = ask ? keptChoice(rows, own ? own.selected : null, ask.preselect) : null;
  const busy = own?.busy ?? false;
  const formOpen = selected === ADD_SOURCE;
  const selectedRow = rows.find((row) => row.provider === selected) ?? null;

  // The sources as they are (and, for the add-a-source form, the names taken, so a new one does not take one).
  const askId = current?.ask ?? null;
  useEffect(() => {
    if (!askId) return;
    let stale = false;
    modelRoutes.modelsList().then((list) => {
      if (stale) return;
      setSources(list);
      setTaken(list.providers.map((provider) => provider.name));
    }, () => undefined);
    return () => {
      stale = true;
    };
  }, [askId, readAgain]);

  // The page behind cannot hold the focus while the person answers.
  useDialogFocus(!!current);

  const choice = selectedRow && !selectedRow.disabled ? sourceChoiceOf(selectedRow.provider, sources) : null;
  const draft = choice ? (own?.drafts?.[choice.provider] ?? choiceStart(choice)) : null;

  if (!ask) return null;
  const update = (patch: Partial<AskState>): void =>
    setState((before) => ({ ask: ask.ask, selected, busy: false, error: '', ...(before?.ask === ask.ask ? before : {}), ...patch }));

  /** `false` is "Don't allow"; `'dismissed'` is the dialog closed without an answer. */
  const answer = async (allow: GrantScope | false | 'dismissed'): Promise<void> => {
    if (busy || !current) return;
    if (allow !== false && allow !== 'dismissed' && (!selected || !canAllow(rows, selected))) return;
    update({ busy: true, error: '' });
    // The model and effort first: if they cannot be kept, the page is not allowed yet.
    const keep = allow !== false && allow !== 'dismissed' && choice && draft ? choiceRequest(choice, draft) : null;
    if (keep) {
      try {
        await modelRoutes.modelsSet(keep);
      } catch (failure) {
        update({ busy: false, error: errorText(failure) });
        return;
      }
      setReadAgain((n) => n + 1);
    }
    const error = await answerGrant(
      current,
      allow === false ? { allow: false } : allow === 'dismissed' ? { allow: false, dismissed: true } : { allow: true, provider: selected as string, scope: allow },
    );
    update({ busy: false, error: error ?? '' });
  };

  const saved = (source: SavedSourceInfo): void => {
    setAdded((list) => [...list.filter((s) => s.provider !== source.key), { provider: source.key, kind: source.kind, label: source.label, host: source.host, keyText: source.keyText }]);
    setTaken((list) => (list.includes(source.key) ? list : [...list, source.key]));
    setReadAgain((n) => n + 1);
    update({ selected: source.key });
    // The new row takes the focus the form had.
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLInputElement>(`input[value="${CSS.escape(source.key)}"]`)?.focus());
  };

  // Enter answers "Allow this page" from the list (not from the form, a button or the menu, which take it themselves).
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' || isComposingKey(event.nativeEvent) || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (target.closest('form, button, a, select, [role="menu"], [role="listbox"], [role="combobox"], textarea, [data-model-picker-list]')) return;
    event.preventDefault();
    void answer('artifact');
  };

  const allowed = canAllow(rows, selected) && !busy;
  // The wider tiers: none for a source allowed for one artifact only, nor where the ask offers only this page.
  const wider = allowScopes(ask, selectedRow).filter((scope) => scope !== 'artifact');
  const takenKeys = [...new Set([...taken, ...ask.choices.filter((c) => c.kind !== 'harness').map((c) => c.provider)])];
  return (
    <Dialog
      open={!!current}
      // Escape, the close button and a press outside close it without an answer: refused for now, asked again later.
      onOpenChange={(open) => {
        if (!open) void answer('dismissed');
      }}
      onOpenChangeComplete={(open) => {
        if (!open && !useShell.getState().grantAsks.length) {
          setDrawn(null);
          setState(null);
        }
      }}
      initialFocus={denyRef}
      // A form opened in it can outgrow the window: the list scrolls, the title and the answer buttons stay in view.
      className="flex max-h-[calc(100dvh-2rem)] flex-col"
      title={t('grantTitle', { title: ask.title || boot.title })}
      description={t(bodyKey(ask))}
      footer={
        <>
          <Button ref={denyRef} size="lg" disabled={busy} data-grant-deny="" onClick={() => void answer(false)}>
            {t('grantDeny')}
          </Button>
          <div className="inline-flex">
            <Button size="lg" variant="primary" disabled={!allowed} data-grant-allow="" className={cn(wider.length && 'rounded-r-none!')} onClick={() => void answer('artifact')}>
              {t('grantAllowPage')}
            </Button>
            {wider.length ? (
              <Menu
                align="end"
                trigger={
                  <Button size="lg" variant="primary" disabled={!allowed} aria-label={t('grantMoreWays')} data-grant-more="" className="rounded-l-none! border-l border-accent-fg/30 px-2">
                    <ChevronDown className="size-4" />
                  </Button>
                }
              >
                {wider.map((scope) => (
                  <MenuItem key={scope} onSelect={() => void answer(scope)}>
                    {t(SCOPE_LABELS[scope], { type: typeNameOf(boot.typeTitle, boot.type) })}
                  </MenuItem>
                ))}
              </Menu>
            ) : null}
          </div>
        </>
      }
    >
      <div onKeyDown={onKeyDown} data-grant-ask={ask.ask} className="-m-1 min-h-0 flex-1 overflow-y-auto p-1">
        <div ref={listRef} role="radiogroup" aria-labelledby={`${name}-legend`}>
          <div id={`${name}-legend`} className="mb-1.5 text-xs font-medium text-fg-muted">
            {t('grantChoices')}
          </div>
          {rows.map((row) => (
            <label
              key={row.provider}
              className={cn(
                'flex min-h-9 items-start gap-2.5 rounded-lg px-2 py-1.5',
                row.disabled ? 'cursor-default opacity-55' : 'cursor-pointer hover:bg-hover',
                selected === row.provider && 'bg-accent-soft',
              )}
            >
              <input
                type="radio"
                name={name}
                value={row.provider}
                checked={selected === row.provider}
                disabled={row.disabled || busy}
                className="mt-[3px] size-3.5 shrink-0 accent-accent"
                onChange={() => update({ selected: row.provider, error: '' })}
              />
              <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="min-w-0 break-words text-[13px]">{row.label}</span>
                <span
                  data-grant-warning={row.warning && !row.disabled ? '' : undefined}
                  className={cn('min-w-0 break-words text-xs', row.warning && !row.disabled ? 'text-warning' : 'text-fg-muted')}
                >
                  {row.warning && !row.disabled ? <TriangleAlert className="mr-1 inline size-3.5 align-[-2px]" /> : null}
                  {row.disabled ? row.reason : row.detail}
                </span>
              </span>
            </label>
          ))}
          <label className={cn('flex min-h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-hover', formOpen && 'bg-accent-soft')}>
            <input
              type="radio"
              name={name}
              value={ADD_SOURCE}
              checked={formOpen}
              disabled={busy}
              className="size-3.5 shrink-0 accent-accent"
              onChange={() => update({ selected: ADD_SOURCE, error: '' })}
            />
            <span className="text-[13px]">{t('grantAddSource')}</span>
          </label>
        </div>
        {choice && draft ? (
          <SourceModelChoice
            key={choice.provider}
            choice={choice}
            draft={draft}
            note={t('grantChoiceNote', { source: choiceSourceName(choice) })}
            disabled={busy}
            className="mt-3"
            onChange={(next) => update({ drafts: { ...own?.drafts, [choice.provider]: next } })}
          />
        ) : null}
        {formOpen ? (
          <ModelSourceForm taken={takenKeys} onSaved={saved} onCancel={() => update({ selected: keptChoice(rows, null, ask.preselect) })} />
        ) : null}
        {selectedRow?.artifactOnly && !selectedRow.disabled ? (
          <p data-grant-page-only="" className="mt-3 flex items-start gap-1.5 text-xs text-fg-muted">
            <Info className="mt-px size-3.5 shrink-0" />
            <span>{t('grantOnlyThisPage')}</span>
          </p>
        ) : null}
        {ask.typeNotice ? (
          <p className="mt-3 flex items-start gap-1.5 text-xs text-fg-muted">
            <Info className="mt-px size-3.5 shrink-0" />
            <span>{ask.typeNotice}</span>
          </p>
        ) : null}
        {own?.error ? (
          <p role="alert" className="mt-3 text-xs text-danger">
            {own.error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/**
 * Add a template marketplace, in two steps (add-market.ts has the parts without a DOM):
 *
 * 1. **Read**: the address (`owner/repo`, a repository's or a folder's address as the browser shows it, an https address
 *    of a marketplace.json, a folder on this computer) is read by the daemon (`marketplaces.add { source, preview:
 *    true }`), which writes nothing. The dialog shows the marketplace as read: its name (Third-party), who it says it is
 *    by, its repository, branch and the commit it was read at, its description, its entries (each one's name, what it is
 *    based on, the sites it reaches), the name it gets on this computer and that Open Artifacts has not reviewed it. Or
 *    why it could not be read: no marketplace.json there, no such repository (or a private one), this computer's
 *    settings do not allow it, it is added already (Show it), or another failure in plain words.
 * 2. **Add marketplace**: `marketplaces.add { source, as }` with the name shown. The dialog closes, and Templates shows
 *    that marketplace's chip with its entries.
 *
 * Editing the address puts away what was read until it is read again. The name is checked as it is typed against the
 * marketplaces listed here (and the daemon refuses a taken one anyway, which says so the same way). Everything the
 * publisher wrote is text. Adding stays the person's: the page's button, never an agent's.
 */
import type { MarketplaceView } from '@openartifactsai/protocol';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { PanelBar, useNarrow } from '../components/Panel.tsx';
import type { Translate } from '../i18n.ts';
import { Icon, ICON } from '../look.tsx';
import { SettingsNote } from '../settings/primitives.tsx';
import { errorText, useSettings } from '../settings/shared.tsx';
import { usePage } from '../store.ts';
import { addStateOf, failureView, initialName, installKeyOf, nameProblemOf, previewView, readAgain, sourceWhere, type AddPreview, type AddRead, type NameProblem } from './add-market.ts';
import { addAnswerOf, addFailureOf, addPreviewOf } from './logic.ts';
import { basedOnText, OfficialMark, templatesText } from './TemplateCard.tsx';
import { hole, Rich } from './TemplateUse.tsx';
import { useSlow } from './useGallery.ts';

/** The line under the marketplace's name: who it says it is by, where it is, its branch and the commit read. */
function fromLine(view: ReturnType<typeof previewView>, t: Translate): string {
  const parts = [view.publisher ? t('market.publisher', { name: view.publisher }) : '', view.place];
  if (view.at) parts.push(view.github ? (view.ref ? t('market.branch', { ref: view.ref, at: view.at }) : t('market.defaultBranch', { at: view.at })) : t('market.digest', { at: view.at }));
  return parts.filter(Boolean).join(' · ');
}

/** What is wrong with the name, or the note that a free one was filled in for a taken one. */
function NameNote({ problem, preview, name, t, onPick }: { problem: NameProblem | null; preview: AddPreview; name: string; t: Translate; onPick(name: string): void }) {
  if (problem?.kind === 'taken') {
    const key = problem.by ? 'market.nameTaken' : 'market.nameTakenPlain';
    return (
      <p className="oa-gadd-note" data-tone="danger" role="alert" data-testid="market-add-state" data-state="name-taken">
        <Rich
          text={t(key, { name: problem.name, by: problem.by, suggestion: hole(0) })}
          nodes={[
            <button key="pick" type="button" className="oa-glink" data-testid="market-add-suggestion" onClick={() => onPick(problem.suggestion)}>
              {problem.suggestion}
            </button>,
          ]}
        />
      </p>
    );
  }
  if (problem?.kind === 'invalid') {
    return (
      <p className="oa-gadd-note" data-tone="danger" role="alert" data-testid="market-add-state" data-state="name-invalid">
        {t('market.nameInvalid')}
      </p>
    );
  }
  if (problem?.kind === 'empty') {
    return (
      <p className="oa-gadd-note" data-testid="market-add-state" data-state="name-empty">
        {t('market.nameEmpty')}
      </p>
    );
  }
  if (preview.nameTaken && name.trim() === preview.nameTaken.suggestion) {
    return (
      <p className="oa-gadd-note" data-tone="warning" data-testid="market-add-state" data-state="name-suggested">
        {t('market.nameSuggested', { name: preview.name, by: preview.nameTaken.by, suggestion: preview.nameTaken.suggestion })}
      </p>
    );
  }
  return null;
}

/** The marketplace as read: the card the person adds or not. */
function PreviewCard({ preview, name, nameId, problem, t, lang, onName, onSubmit }: {
  preview: AddPreview;
  name: string;
  nameId: string;
  problem: NameProblem | null;
  t: Translate;
  lang: string;
  onName(name: string): void;
  onSubmit(): void;
}) {
  const view = useMemo(() => previewView(preview, lang), [preview, lang]);
  const key = installKeyOf(preview, name);
  return (
    <section className="oa-gadd-card" aria-label={t('market.card')} data-testid="market-add-preview" data-name={preview.name}>
      <div className="oa-gadd-head">
        <span className="oa-gadd-icon" aria-hidden="true">
          <Icon d={ICON.store} size={20} />
        </span>
        <div className="oa-gadd-titles">
          <span className="oa-gadd-title">
            <span className="oa-gadd-name" dir="auto" data-testid="market-add-title">
              {view.title}
            </span>
            {view.official ? <OfficialMark t={t} /> : <span className="oa-gthird">{t('gallery.thirdParty')}</span>}
          </span>
          <span className="oa-gadd-from" dir="auto" data-testid="market-add-from">
            {fromLine(view, t)}
          </span>
        </div>
      </div>
      {view.description && (
        <p className="oa-gadd-about" dir="auto" data-testid="market-add-about">
          “{view.description}”
        </p>
      )}
      {view.entries.length ? (
        <ul className="oa-gadd-entries" data-testid="market-add-entries">
          {view.entries.map((entry) => (
            <li key={entry.key} data-entry={entry.key}>
              <span className="oa-gadd-entry-name" dir="auto">
                {entry.name}
              </span>
              <span className="oa-gadd-entry-meta">
                {basedOnText(entry.base, t)} · {entry.network.length ? t('market.online', { list: entry.network.join(', ') }) : t('template.offline')}
              </span>
            </li>
          ))}
          {view.more > 0 && <li className="oa-gadd-more">{t('market.more', { count: String(view.more) })}</li>}
        </ul>
      ) : (
        <p className="oa-gadd-hint">{t('market.noEntries')}</p>
      )}
      <form
        className="oa-gadd-naming"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <label htmlFor={nameId}>{t('market.name')}</label>
        <input
          id={nameId}
          name="as"
          data-testid="market-add-name"
          value={name}
          spellCheck={false}
          autoComplete="off"
          maxLength={40}
          aria-invalid={problem?.kind === 'taken' || problem?.kind === 'invalid' ? true : undefined}
          onChange={(event) => onName(event.target.value.toLowerCase())}
        />
      </form>
      <NameNote problem={problem} preview={preview} name={name} t={t} onPick={onName} />
      <p className="oa-gadd-hint" data-testid="market-add-key">
        {t('market.key', { key: `${key.slug ?? t('market.keySlug')}@${key.name || preview.name}` })}
      </p>
      {preview.notes.length > 0 && (
        <details className="oa-gsource-notes" data-testid="market-add-notes">
          <summary>{t('market.notes')}</summary>
          <ul>
            {preview.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** The dialog. `markets`: the marketplaces listed here (the name is checked against them). */
export function AddMarketplaceDialog({ markets, onClose, onAdded, onShow, onStale }: {
  markets: readonly MarketplaceView[];
  onClose(): void;
  /** Added under `name`, listing `count` entries (`title`: its title): the page lists it again and shows its chip. */
  onAdded(name: string, count: number, title: string | null): void;
  /** Added already, as `name`: its chip. */
  onShow(name: string): void;
  /** The daemon refused a name the list did not have: the page reads the list again. */
  onStale(): void;
}) {
  const { api, t, lang } = useSettings();
  const openSettings = usePage((s) => s.openSettings);
  // A narrow page (a side panel): the dialog takes the whole page, back closes it.
  const narrow = useNarrow();
  const [address, setAddress] = useState('');
  const [read, setRead] = useState<AddRead>({ status: 'idle' });
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState('');
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Each read, numbered: an answer that a newer read (or Stop reading) overtook is dropped.
  const run = useRef(0);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const ids = useId();
  const state = addStateOf(read, address);
  const slow = useSlow(state === 'reading');
  const preview = read.status === 'read' && state === 'preview' ? read.preview : null;
  const problem = preview ? nameProblemOf(name, preview, markets, refused) : null;
  const failure = read.status === 'failed' && state !== 'idle' ? failureView(read.failure, read.source, read.message) : null;
  const where = sourceWhere(address);

  const startRead = () => {
    const source = address.trim();
    if (!source || state === 'reading' || adding) return;
    const mine = ++run.current;
    setRead({ status: 'reading', source });
    setAddError('');
    api.call<unknown>('marketplaces.add', { body: { source, preview: true } }).then(
      (value) => {
        if (!live.current || run.current !== mine) return;
        const got = addPreviewOf(value);
        if (!got) return setRead({ status: 'failed', source, failure: 'error', message: '' });
        setRead({ status: 'read', source, preview: got });
        setName(initialName(got));
      },
      (error: unknown) => {
        if (!live.current || run.current !== mine) return;
        setRead({ status: 'failed', source, failure: addFailureOf(error), message: errorText(error) });
      },
    );
  };
  const stopReading = () => {
    run.current++;
    setRead({ status: 'idle' });
  };

  const add = async () => {
    if (!preview || problem || adding || read.status !== 'read') return;
    const as = name.trim();
    setAdding(true);
    setAddError('');
    try {
      const answer = addAnswerOf(await api.call('marketplaces.add', { body: { source: read.source, as } }));
      if (!live.current) return;
      onAdded(answer.marketplace?.name ?? as, answer.entries, answer.marketplace?.title ?? null);
    } catch (error) {
      if (!live.current) return;
      setAdding(false);
      if (addFailureOf(error) === 'conflict') {
        // Taken meanwhile (or by one the list did not have): said as a taken name, and the list read again.
        setRefused((was) => new Map(was).set(as, markets.find((m) => m.name === as)?.sourceText ?? ''));
        onStale();
      } else setAddError(t('market.addFailed', { error: errorText(error) }));
    }
  };

  const settingsLink = (
    <button
      key="settings"
      type="button"
      className="oa-glink"
      data-testid="market-add-settings"
      onClick={() => {
        onClose();
        openSettings('types');
      }}
    >
      {`${t('settings')} → ${t('settingsTypes')}`}
    </button>
  );

  return (
    <Dialog label={t('market.title')} onClose={onClose} wide panel={narrow} className="oa-gadd-dialog" testId="gallery-add-dialog">
      {narrow ? (
        <PanelBar title={t('market.title')} onBack={onClose} t={t} />
      ) : (
        <header className="oa-gadd-top">
          <h2>{t('market.title')}</h2>
          <p>{t('market.about')}</p>
          <button type="button" className="oa-gdetail-close" aria-label={t('gallery.close')} onClick={onClose}>
            <Icon d={ICON.clear} size={16} />
          </button>
        </header>
      )}
      <div className="oa-gadd-body" data-testid="market-add" data-state={state}>
        {narrow && <p className="oa-gadd-about">{t('market.about')}</p>}
        <div className="oa-gadd-field">
          <label htmlFor={`${ids}-source`} className="oa-gadd-label">
            {t('market.address')}
          </label>
          <form
            className="oa-gadd-row"
            onSubmit={(event) => {
              event.preventDefault();
              startRead();
            }}
          >
            <input
              id={`${ids}-source`}
              name="source"
              data-testid="market-add-source"
              autoFocus
              value={address}
              placeholder="https://github.com/owner/repo"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="off"
              inputMode="url"
              maxLength={2000}
              aria-describedby={`${ids}-hint`}
              aria-invalid={failure?.badAddress ? true : undefined}
              onChange={(event) => {
                const next = event.target.value;
                setAddress(next);
                // Another address: what was read (or is being read) is put away until it is read again.
                if (read.status !== 'idle' && read.source !== next.trim()) {
                  run.current++;
                  setRead({ status: 'idle' });
                  setAddError('');
                }
              }}
            />
            <button type="submit" className="oa-btn" data-testid="market-add-read" disabled={!address.trim() || state === 'reading' || adding}>
              {readAgain(read, address) ? t('market.readAgain') : t('market.read')}
            </button>
          </form>
          <p id={`${ids}-hint`} className="oa-gadd-hint">
            {t('market.addressHint')}
          </p>
        </div>

        {state === 'reading' && (
          <div className="oa-gadd-reading" role="status" data-testid="market-add-state" data-state={slow ? 'slow' : 'reading'}>
            <p className="oa-set-loading">
              <span className="oa-spinner" aria-hidden="true" />
              {where?.kind === 'github'
                ? t('market.readingGitHub', { repo: `${where.repo}${where.path ? `/${where.path}` : ''}${where.ref ? `#${where.ref}` : ''}` })
                : t('market.reading', { source: address.trim() })}
            </p>
            {slow && (
              <p className="oa-gadd-slow">
                {t('market.slow', { where: where?.kind === 'github' ? 'GitHub' : where?.kind === 'url' ? where.host : address.trim() })}
                <button type="button" className="oa-glink" data-testid="market-add-stop" onClick={stopReading}>
                  {t('market.stop')}
                </button>
              </p>
            )}
          </div>
        )}

        {failure && (
          <div className="oa-gadd-alert" data-tone={failure.tone} role="alert" data-testid="market-add-state" data-state={failure.state}>
            <Icon d={failure.tone === 'neutral' ? ICON.lock : ICON.info} size={16} />
            <span className="oa-gadd-alert-text">
              <span>
                <Rich
                  text={t(failure.key, { ...failure.vars, ...(failure.vars.example !== undefined ? { example: hole(0) } : {}), ...(failure.key === 'market.noSourceRepo' ? { settings: hole(1) } : {}) })}
                  nodes={[<b key="example">{failure.vars.example}</b>, settingsLink]}
                />
              </span>
              {failure.detail && (
                <span className="oa-gadd-detail" data-testid="market-add-detail">
                  {failure.detail}
                </span>
              )}
            </span>
          </div>
        )}

        {state === 'added' && read.status === 'read' && read.preview.added && (
          <div className="oa-gadd-alert" data-tone="info" data-testid="market-add-state" data-state="added">
            <span className="oa-gadd-alert-text">
              {t('market.added', { name: read.preview.added, templates: templatesText(t, read.preview.entries.length) })}
            </span>
            <button type="button" className="oa-glink" data-testid="market-add-show" onClick={() => onShow(read.preview.added!)}>
              {t('market.show')}
            </button>
          </div>
        )}

        {preview && (
          <>
            <PreviewCard preview={preview} name={name} nameId={`${ids}-name`} problem={problem} t={t} lang={lang} onName={setName} onSubmit={() => void add()} />
            {!preview.marketplace.official && (
              <div className="oa-gadd-warn" data-testid="market-add-unreviewed">
                <Icon d={ICON.warning} size={16} />
                <span>{t('market.unreviewed')}</span>
              </div>
            )}
          </>
        )}

        {addError && (
          <SettingsNote tone="danger" data-testid="market-add-error">
            {addError}
          </SettingsNote>
        )}
      </div>
      <footer className="oa-gadd-foot">
        {/* Back cancels on a narrow page. */}
        {!narrow && (
          <button type="button" className="oa-btn" data-testid="market-add-cancel" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
        )}
        <button type="button" className="oa-btn" data-primary="true" data-testid="market-add-submit" disabled={!preview || !!problem || adding} onClick={() => void add()}>
          {adding ? t('market.adding') : t('market.add')}
        </button>
      </footer>
    </Dialog>
  );
}

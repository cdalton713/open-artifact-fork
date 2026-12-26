/**
 * What a template's Use opens when it is not on this computer yet (the store's `startTemplate`, `templateFlow` in
 * logic.ts):
 *
 * - An official template: its start form as its marketplace lists it (`entryTile`), in the same frame as an installed
 *   type's (components/StartFrame.tsx), with a line at the foot on what installs first (its name and version, what it
 *   reaches and uses, and that it adds one to the template's public count). Start reads the package (`types.preview
 *   {entry}`), installs those bytes (`types.install {sha256}`) and starts: with the values filled in, handed to who was
 *   picked, or, when the installed type asks otherwise, its own form with the values and the choice that still apply
 *   (the store's `startInstalled`). A failure stays in the dialog with what was typed. A host that only makes the
 *   artifact has a second button, Install and copy: it installs it the same way and copies the form's prompt.
 * - A third party's (another marketplace's entry, a connected site's type), from its card: what it would install, all
 *   of it read from its files (`types.preview`): where it comes from, what it makes, the sites it reaches, the
 *   capabilities it uses, its files (whether they are the ones its marketplace lists) and its SKILL.md, since nothing of
 *   it has been shown yet. Install only, or Install and use, which then starts as above; each acts at that click. Its
 *   details (GalleryDetail.tsx) show all of this already: their Use this template and Install act at once.
 *
 * Installs stay the person's: these dialogs are the page's, never an agent's. On a narrow page (a side panel) each
 * takes the whole page: a bar with back and the name, what scrolls, and a footer with the button that goes on.
 */
import type { TypePackagePreview } from '@openartifactsai/protocol';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SettingsApi } from '../api.ts';
import { Dialog } from '../components/Dialog.tsx';
import { PanelBar, useNarrow } from '../components/Panel.tsx';
import { lastStartFrom } from '../last-start.ts';
import { sentences } from '../narrow.ts';
import { useStartForm } from '../components/StartFields.tsx';
import { StartFrame } from '../components/StartFrame.tsx';
import { useStartTarget } from '../components/StartTarget.tsx';
import { isKey, type Translate } from '../i18n.ts';
import { errorCode } from '../library/routes.ts';
import { Icon, ICON } from '../look.tsx';
import { SettingsNote } from '../settings/primitives.tsx';
import { errorText, useSettings } from '../settings/shared.tsx';
import { fileSizeText, startFormView } from '../start-form.ts';
import { InstallCounted, useInstallCounted } from '../statistics.tsx';
import { usePage } from '../store.ts';
import { confirmFacts, entryTile, previewBody, type ConfirmFacts, type GalleryCard } from './logic.ts';
import { basedOnText, builtinName, CardArt, filesText, OfficialMark } from './TemplateCard.tsx';
import { cardTypeUrl, tileTypeUrl } from './template-prompt.ts';

/** A stand-in for a value in a sentence of the page's words, where a node (bold text, a button) goes in its place. */
export const hole = (i: number): string => `\u0001${i}\u0001`;

/** A sentence of the page's words with nodes in it: `text` names them with {@link hole}. */
export function Rich({ text, nodes }: { text: string; nodes: ReactNode[] }) {
  return (
    <>
      {text.split(/\u0001(\d+)\u0001/).map((part, i) => (i % 2 ? <Fragment key={i}>{nodes[Number(part)]}</Fragment> : part))}
    </>
  );
}

/** What a template built on `base` makes ("a design canvas"), or null for a type with a page of its own. */
export function makesText(base: readonly string[] | null, t: Translate): string | null {
  const first = base?.[0];
  if (!first) return null;
  const key = `template.makes.${first}`;
  return isKey(key) ? t(key) : t('template.makes.other', { type: builtinName(t, first) });
}

/**
 * Installs a card's package: the one read already (`ready`, staged by its preview), else read now; a staged one that is
 * gone meanwhile (an hour old, or installed since) is read again, and installed only when it is the same bytes. Answers
 * the preview of what was installed. `counted`: the person was shown that this adds one to the template's public count
 * (statistics.tsx).
 */
export async function installCard(api: SettingsApi, card: Pick<GalleryCard, 'entry' | 'site'>, ready?: TypePackagePreview | null, counted = false): Promise<TypePackagePreview> {
  const body = previewBody(card);
  if (!body) throw new Error('Nothing to install.');
  const preview = ready ?? (await api.call<TypePackagePreview>('types.preview', { body }));
  try {
    await api.call('types.install', { body: { sha256: preview.sha256, ...(counted ? { counted } : {}) } });
    return preview;
  } catch (failure) {
    if (!ready || errorCode(failure) !== 'not_found') throw failure;
    const again = await api.call<TypePackagePreview>('types.preview', { body });
    if (again.sha256 !== preview.sha256) throw failure;
    await api.call('types.install', { body: { sha256: again.sha256, ...(counted ? { counted } : {}) } });
    return again;
  }
}

/** One official template's install-and-start dialog. */
function InstallStart({ card, onClose }: { card: GalleryCard; onClose(): void }) {
  const { api, t, lang } = useSettings();
  const startInstalled = usePage((s) => s.startInstalled);
  const templatesChanged = usePage((s) => s.templatesChanged);
  const openGallery = usePage((s) => s.openGallery);
  const copyPrompt = usePage((s) => s.copyPrompt);
  const rememberStart = usePage((s) => s.rememberStart);
  const tile = useMemo(() => entryTile(card.entry!), [card]);
  const view = useMemo(() => startFormView(tile, lang), [tile, lang]);
  const form = useStartForm(view, cardTypeUrl(card) ?? tileTypeUrl(tile), t);
  const to = useStartTarget();
  const root = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState<'' | 'install' | 'start'>('');
  const [error, setError] = useState('');
  const counted = useInstallCounted(card.source.kind === 'marketplace' && card.source.official, card.standing);
  // Installed already by an earlier try: a retry only starts.
  const [installed, setInstalled] = useState<string | null>(null);

  /** Installs it unless an earlier try did; null once that has failed, with the reason on screen. */
  const install = async (): Promise<string | null> => {
    if (installed) return installed;
    setBusy('install');
    try {
      const { id } = await installCard(api, card, null, counted);
      setInstalled(id);
      templatesChanged();
      return id;
    } catch (failure) {
      setError(t('couldNotInstall', { error: errorText(failure) }));
      return null;
    }
  };

  const submit = async () => {
    if (busy || !form.send(root.current)) return;
    setError('');
    to?.keep();
    const id = await install();
    if (id) {
      rememberStart(id, lastStartFrom(view, form.state, to?.target));
      setBusy('start');
      const problem = await startInstalled(id, { view, state: form.state, request: form.prompt, to: to?.to() ?? undefined, choice: to?.choice() }, card);
      if (!problem) return onClose();
      setError(t('start.failed', { error: problem }));
    }
    setBusy('');
  };

  /** Install and copy, on a host with no one to pick: installs it, then copies the form's prompt for the person's agent. */
  const installAndCopy = async (text: string): Promise<boolean> => {
    if (busy) return false;
    setError('');
    const done = (await install()) !== null && (await copyPrompt(text));
    if (done) onClose();
    else setBusy('');
    return done;
  };

  const what = [card.name, card.version].filter(Boolean).join(' ');
  const reaches = card.network.length ? t('template.bannerReaches', { list: card.network.join(', ') }) : '';
  const uses = card.capabilities.length ? t('template.bannerCaps', { list: card.capabilities.join(', ') }) : '';

  return (
    <StartFrame
      form={form}
      to={to}
      t={t}
      label={t('template.startTitle', { name: card.name })}
      testId="template-start-install"
      submitId="template-start-submit"
      root={root}
      cardKey={card.key}
      name={card.name}
      line={[t('gallery.official'), card.base ? basedOnText(card.base, t) : ''].filter(Boolean).join(' · ')}
      panelLine={sentences([card.summary, t('template.lineNotInstalled', { based: basedOnText(card.base, t) })])}
      mark={<OfficialMark t={t} />}
      picture={(size) => <CardArt card={card} size={size} />}
      onDetails={() => openGallery(card.key)}
      foot={
        !installed && (
          <div className="oa-start-install">
            <p data-testid="template-start-banner">{sentences([t('template.firstUse', { what }), reaches, uses])}</p>
            {counted && <InstallCounted t={t} />}
          </div>
        )
      }
      busy={busy === 'install' ? t('template.installing') : busy ? t('start.starting') : ''}
      error={
        error && (
          <SettingsNote tone="danger" data-testid="template-start-error">
            {error}
          </SettingsNote>
        )
      }
      only={{ copy: t('template.installAndCopy'), submit: t('template.installAndStart'), hint: t('start.promptHintInstall'), onCopy: installAndCopy }}
      onSubmit={() => void submit()}
      onClose={onClose}
    />
  );
}

/** Where a confirmation's package comes from, in one line (its marketplace or site in bold), then its version and license. */
function FromLine({ facts, t }: { facts: ConfirmFacts; t: Translate }) {
  const from = facts.from;
  const where =
    from.kind === 'marketplace' ? (
      <Rich text={t(from.official ? 'template.fromOfficial' : 'template.fromMarket', { title: hole(0), source: from.source, at: from.at })} nodes={[<b key="title" dir="auto">{from.title}</b>]} />
    ) : from.kind === 'site' ? (
      <>
        <Rich text={t('template.fromSite', { origin: hole(0) })} nodes={[<b key="origin">{from.origin}</b>]} />
        {from.publisher && <> · {t('template.byPublisher', { name: from.publisher })}</>}
      </>
    ) : (
      t('template.fromPackage', { source: from.source })
    );
  return (
    <p className="oa-gconfirm-from" data-testid="template-confirm-source">
      {where}
      {[facts.version, facts.license].filter(Boolean).map((part) => ` · ${part}`)}
    </p>
  );
}

/** The preview a confirmation shows, read when it opens. */
type Read = { status: 'loading' } | { status: 'ready'; preview: TypePackagePreview } | { status: 'error'; error: string };

/**
 * What a third party's template would install, for the person to confirm: everything read from its files now
 * (`types.preview`; `initial`, one read already). Cancel, Install only, and Install and use (`canUse`).
 */
export function TemplateConfirm({ card, marketTitle, initial, canUse, onDetails, onCancel, onInstalled }: {
  card: GalleryCard;
  marketTitle: string | null;
  initial?: TypePackagePreview | null;
  canUse: boolean;
  /** Opens its details; left out where they are on screen already. */
  onDetails?(): void;
  onCancel(): void;
  /** It is installed (`use`: the person also asked to start from it now). */
  onInstalled(preview: TypePackagePreview, use: boolean): void;
}) {
  const { api, t } = useSettings();
  const narrow = useNarrow();
  const [read, setRead] = useState<Read>(() => (initial ? { status: 'ready', preview: initial } : { status: 'loading' }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const live = useRef(true);

  const load = () => {
    const body = previewBody(card);
    if (!body) return setRead({ status: 'error', error: t('gallery.noSkillHere') });
    setRead({ status: 'loading' });
    api.call<TypePackagePreview>('types.preview', { body }).then(
      (preview) => live.current && setRead({ status: 'ready', preview }),
      (failure: unknown) => live.current && setRead({ status: 'error', error: errorText(failure) }),
    );
  };
  useEffect(() => {
    live.current = true;
    if (!initial) load();
    return () => {
      live.current = false;
    };
  }, []);

  const install = async (use: boolean) => {
    if (busy || read.status !== 'ready') return;
    setBusy(true);
    setError('');
    try {
      const installed = await installCard(api, card, read.preview);
      if (!live.current) return;
      setBusy(false);
      onInstalled(installed, use);
    } catch (failure) {
      if (!live.current) return;
      setBusy(false);
      setError(t('couldNotInstall', { error: errorText(failure) }));
    }
  };

  const facts = read.status === 'ready' ? confirmFacts(read.preview, card, marketTitle) : null;
  const official = facts?.from.kind === 'marketplace' && facts.from.official;
  const makes = facts ? makesText(facts.base, t) : null;
  const title = t('template.confirmTitle', { name: facts?.name ?? card.name });
  const content = (
    <>
      {facts && <FromLine facts={facts} t={t} />}
      {onDetails && (
        <button type="button" className="oa-glink oa-start-details" data-no-autofocus="" data-testid="template-confirm-details" onClick={onDetails}>
          {t('start.details')}
        </button>
      )}
      {!official && (
        <div className="oa-gconfirm-warn" data-testid="template-confirm-unreviewed">
          <Icon d={ICON.shield} size={14} />
          <span>{t('template.unreviewed')}</span>
        </div>
      )}
      {read.status === 'loading' && (
        <p className="oa-set-loading" role="status" data-testid="template-confirm-loading">
          <span className="oa-spinner" aria-hidden="true" />
          {t('template.reading')}
        </p>
      )}
      {read.status === 'error' && (
        <SettingsNote tone="danger" data-testid="template-confirm-read-error">
          {t('template.readFailed', { error: read.error })}
        </SettingsNote>
      )}
      {facts && (
        <>
          <dl className="oa-gconfirm-facts">
            <dt>{t('template.makes')}</dt>
            <dd data-testid="template-confirm-makes">
              {makes && facts.base ? t('template.makesOn', { makes, base: facts.base.map((id) => builtinName(t, id)).join(', ') }) : t('template.makesOwn')}
            </dd>
            <dt>{t('template.network')}</dt>
            <dd data-testid="template-confirm-network">
              {facts.network.length ? (
                <span className="oa-gconfirm-list">
                  {facts.network.map((origin) => (
                    <b key={origin}>{origin}</b>
                  ))}
                </span>
              ) : (
                t('template.noNetwork')
              )}
            </dd>
            <dt>{t('template.capabilities')}</dt>
            <dd data-testid="template-confirm-capabilities">{facts.capabilities.length ? facts.capabilities.join(', ') : t('template.none')}</dd>
            <dt>{t('template.files')}</dt>
            <dd data-testid="template-confirm-files" className="oa-gconfirm-files">
              <span>{t('template.filesCount', { files: filesText(t, facts.files.count), size: fileSizeText(facts.files.bytes) })}</span>
              {facts.verified === true && (
                <span className="oa-gconfirm-verified" data-testid="template-confirm-verified">
                  <Icon d={ICON.tick} size={12} />
                  {t('template.verified')}
                </span>
              )}
              {facts.verified === false && (
                <span className="oa-gconfirm-unverified" data-testid="template-confirm-unverified">
                  {t('template.unverified')}
                </span>
              )}
            </dd>
          </dl>
          {facts.warnings.map((warning) => (
            <SettingsNote key={warning} tone="warning">
              {warning}
            </SettingsNote>
          ))}
          <details className="oa-gconfirm-skill" open>
            <summary>{t('template.skillFrom')}</summary>
            {facts.skill ? (
              <pre className="oa-set-pre" data-testid="template-confirm-skill">
                {facts.skill}
              </pre>
            ) : (
              <p className="oa-set-hint">{t('packageNoSkill')}</p>
            )}
          </details>
        </>
      )}
      {error && (
        <SettingsNote tone="danger" data-testid="template-confirm-error">
          {error}
        </SettingsNote>
      )}
    </>
  );
  const installButton = (
    <button type="button" className="oa-btn" data-testid="template-confirm-install" disabled={busy || read.status !== 'ready'} onClick={() => void install(false)}>
      {t('template.installOnly')}
    </button>
  );
  const useButton = canUse && (
    <button type="button" className="oa-btn" data-primary="true" data-testid="template-confirm-use" disabled={busy || read.status !== 'ready'} onClick={() => void install(true)}>
      {busy ? t('template.installing') : t('template.installAndUse')}
    </button>
  );
  if (narrow) {
    // The whole panel: back cancels; the footer has the two ways on.
    return (
      <div className="oa-gconfirm" data-testid="template-confirm" data-state={read.status}>
        <PanelBar title={title} onBack={onCancel} t={t} />
        <div className="oa-pbody">{content}</div>
        <footer className="oa-pfoot" data-buttons="row">
          {installButton}
          {useButton}
        </footer>
      </div>
    );
  }
  return (
    <div className="oa-gconfirm" data-testid="template-confirm" data-state={read.status}>
      <h2 dir="auto">{title}</h2>
      {content}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" data-testid="template-confirm-cancel" onClick={onCancel}>
          {t('dialog.cancel')}
        </button>
        {installButton}
        {useButton}
      </div>
    </div>
  );
}

/** The template dialog the store has open (`templateUse`), over whatever is on screen. */
export function TemplateUseDialog({ canCreate }: { canCreate: boolean }) {
  const { t } = useSettings();
  const use = usePage((s) => s.templateUse);
  const end = usePage((s) => s.endTemplate);
  const startInstalled = usePage((s) => s.startInstalled);
  const templatesChanged = usePage((s) => s.templatesChanged);
  const showToast = usePage((s) => s.showToast);
  const openGallery = usePage((s) => s.openGallery);
  const narrow = useNarrow();
  if (!use) return null;
  if (use.step === 'start' && use.card.entry) return <InstallStart key={use.card.key} card={use.card} onClose={end} />;
  return (
    <Dialog key={use.card.key} label={t('template.confirmTitle', { name: use.card.name })} onClose={end} wide panel={narrow} testId="template-confirm-dialog">
      <TemplateConfirm
        card={use.card}
        marketTitle={use.marketTitle}
        canUse={canCreate}
        onDetails={() => openGallery(use.card.key)}
        onCancel={end}
        onInstalled={(preview, start) => {
          templatesChanged();
          end();
          if (start) void startInstalled(preview.id, undefined, use.card);
          else showToast(t('typeInstalled', { type: preview.name, version: preview.version }));
        }}
      />
    </Dialog>
  );
}

/**
 * A template's start form: what the type asks for at its start (`inputs`), its ready-made start requests (`templates`)
 * and, for a template on several bases, which one to make. All of it goes into one prompt (start-prompt.ts). Start
 * makes the artifact with that prompt as its first request, and hands it to who was picked: a conversation that is
 * open, a new one in an app, or, with Copy, the person themself (StartFrame.tsx, StartTarget.tsx).
 *
 * A required input keeps Start back, never a Copy: the text copied then has the agent ask for it.
 *
 * A type in New or a gallery card that needs one (`needsStartForm`, start-form.ts) opens this through the store's
 * `begin` instead of making the artifact at once. An official template that is not installed yet starts from the same
 * form in the same frame, drawn from the marketplace's listing (gallery/TemplateUse.tsx).
 *
 * A template with a newer version has a link that updates it (`updateLink`): an official one in place, the form then its
 * new version's with what was typed; one that asks for more, was changed here, or is a third party's, in its details,
 * which say what changes first.
 *
 * What went wrong before the artifact was made stays here, with what was typed. Once it is made, its own page says how
 * the hand-over went.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { TypePackagePreview } from '@openartifactsai/protocol';
import { lastStartFrom } from '../last-start.ts';
import type { StartChoice, StartTo } from '../start-target.ts';
import type { StartRequest } from '../store.ts';
import type { TypeTile } from '../library/routes.ts';
import { usePageEnv } from '../env.tsx';
import { Doodle, TypeIcon, typeStyle } from '../look.tsx';
import { usePage } from '../store.ts';
import { plainUpdate, previewBody, updateLink } from '../gallery/logic.ts';
import { OfficialMark, TemplateCover, TemplateTags } from '../gallery/TemplateCard.tsx';
import { cardTypeUrl, tileTypeUrl } from '../gallery/template-prompt.ts';
import { errorText } from '../settings/shared.tsx';
import { startFormView, startRequestOf, type StartFormState } from '../start-form.ts';
import { useStartForm } from './StartFields.tsx';
import { StartFrame } from './StartFrame.tsx';
import { useStartTarget } from './StartTarget.tsx';

export interface StartDialogProps {
  tile: TypeTile;
  /** What the form opens with (something filled in already); the form's own defaults without it. */
  initial?: StartFormState | null;
  /** Who was picked to take it, when a form before this one had it picked. */
  choice?: StartChoice | null;
  /** The page has the Templates view, which shows its details. */
  details?: boolean;
  /** Makes the artifact with what was filled in and hands it over (the store's `start`): '' once made, else what went wrong. */
  onStart: (start: StartRequest, to?: StartTo) => Promise<string>;
  onClose: () => void;
}

/** The form itself. */
export function StartDialog({ tile, initial, choice, details, onStart, onClose }: StartDialogProps) {
  const { t, settings } = usePageEnv();
  const lang = t('time.locale');
  const view = useMemo(() => startFormView(tile, lang), [tile, lang]);
  const card = usePage((s) => (s.startCard?.local?.id === tile.id || s.startCard?.id === tile.id ? s.startCard : null));
  const openGallery = usePage((s) => s.openGallery);
  const copyPrompt = usePage((s) => s.copyPrompt);
  const rememberStart = usePage((s) => s.rememberStart);
  const form = useStartForm(view, (card && cardTypeUrl(card)) ?? tileTypeUrl(tile), t, initial);
  const to = useStartTarget(choice);
  const root = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const showToast = usePage((s) => s.showToast);
  const templateUpdated = usePage((s) => s.templateUpdated);
  const [updating, setUpdating] = useState(false);
  // What is filled in when the update is done, not when it was asked for; and whether the form is still open by then.
  const filled = useRef({ view, state: form.state, choice: to?.choice() });
  filled.current = { view, state: form.state, choice: to?.choice() };
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  const link = card && details ? updateLink(card) : null;
  const official = card?.source.kind === 'marketplace' && card.source.official;
  const art = tile.base?.find((id) => id) ?? tile.id;

  const update = async () => {
    if (!card?.local || busy || updating) return;
    const body = previewBody(card, card.local.id);
    if (link === 'details' || !settings || !body) return openGallery(card.key);
    const { id } = card.local;
    setUpdating(true);
    setError('');
    let step: 'couldNotReadPackage' | 'couldNotInstall' = 'couldNotReadPackage';
    try {
      const preview = await settings.call<TypePackagePreview>('types.preview', { body });
      if (!open.current) return;
      if (!plainUpdate(preview.changes)) return openGallery(card.key);
      step = 'couldNotInstall';
      await settings.call('types.update', { body: { id, sha256: preview.sha256 } });
      showToast(t('typeUpdated', { type: preview.name, version: preview.version }));
      await templateUpdated({ ...card, version: preview.version, standing: 'installed', local: { ...card.local, version: preview.version } }, () => filled.current);
    } catch (failure) {
      setError(t(step, { error: errorText(failure) }));
    }
    setUpdating(false);
  };

  const start = async () => {
    if (busy || updating || !form.send(root.current)) return;
    setBusy(true);
    setError('');
    to?.keep();
    rememberStart(tile.id, lastStartFrom(view, form.state, to?.target));
    const problem = await onStart(startRequestOf(view, form.state, form.prompt), to?.to() ?? undefined);
    if (!problem) return onClose();
    setError(t('start.failed', { error: problem }));
    setBusy(false);
  };

  return (
    <StartFrame
      form={form}
      to={to}
      t={t}
      label={t('start.title', { name: view.name })}
      testId="start-dialog"
      submitId="start-submit"
      root={root}
      name={view.name}
      tags={(marked) => <TemplateTags card={card} base={tile.base ?? null} marked={marked} onUpdate={link ? () => void update() : undefined} updating={updating} t={t} />}
      mark={official ? <OfficialMark t={t} /> : null}
      picture={(size) =>
        card && card.images.length > 0 ? (
          <TemplateCover card={card} size={size} />
        ) : (
          <span className="oa-ppic-art" style={typeStyle(art)}>
            <Doodle type={art} />
            <TypeIcon type={art} size={size} />
          </span>
        )
      }
      onDetails={card || details ? () => openGallery(card?.key ?? `local:${tile.id}`) : undefined}
      busy={busy ? t('start.starting') : updating ? t('gallery.updating') : ''}
      error={
        error && (
          <p className="oa-field-error" role="alert" data-testid="start-error">
            {error}
          </p>
        )
      }
      only={{ copy: t('start.copy'), submit: t('start.submit'), hint: t('start.promptHint'), onCopy: (text) => copyPrompt(text) }}
      onSubmit={() => void start()}
      onClose={onClose}
    />
  );
}

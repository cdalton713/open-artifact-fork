/**
 * One site's card in the Share tab. Collapsed: the site, a short state and Share. Expanded: the same blocks on every
 * site, each drawn only as far as the site offers it (`blocksOf`):
 *
 * 1. the way of sharing, where the site has both (a snapshot or live);
 * 2. signing in, or Share… and its confirmation;
 * 3. people with access, general access and the links (changed here, read-only, or managed on the site);
 * 4. the content (a snapshot's revision, a live share's sync);
 * 5. the footer (Stop sharing, the account, Sign out).
 */

import { type GeneralAccess, type ShareRole, type ShareSiteView, type SyncMode, type WebShareEnded } from '@openartifactsai/protocol';
import { ChevronDown, ChevronRight, Globe, LoaderCircle, Lock, Network, TriangleAlert } from 'lucide-react';
import { useContext, useState } from 'react';
import { Button, cn } from '@openartifactsai/ui';
import { accessRequest } from '../../../lib/cloud.ts';
import { t } from '../../../lib/i18n.ts';
import { hostLabel } from '../../../lib/publish.ts';
import {
  accessChoices,
  blocksOf,
  cardSummary,
  currentAccess,
  editableView,
  isLocal,
  linkLines,
  siteName,
  switchAsks,
  syncOptions,
  type SyncOption,
} from '../../../lib/share-targets.ts';
import { endedText } from '../../../lib/web-share.ts';
import { shellLink } from '../../actions.ts';
import { useTitle } from '../../hooks.ts';
import {
  cancelSignIn,
  changeSharing,
  closeShareConfirm,
  copyNetworkLink,
  copySiteLink,
  openShareConfirm,
  pickSync,
  setCardOpen,
  shareOnNetwork,
  signInSite,
  startShare,
} from '../../share-actions.ts';
import { useBoot, useShell } from '../../store.ts';
import { AccessBlock, NetworkAccess, SiteAccess } from './blocks/Access.tsx';
import { LiveContent, SnapshotContent } from './blocks/Content.tsx';
import { CardFooter } from './blocks/Footer.tsx';
import { LinkLineRow, LinkRow, LinksBlock } from './blocks/Links.tsx';
import { PeopleBlock, type ShareChange } from './blocks/People.tsx';
import { ShareConfirmBox } from './Confirm.tsx';
import { Circle, CopyButton, LayersContext, OutLink, PILL, ROW, said } from './parts.tsx';
import { SignInBox, SignInCode } from './SignIn.tsx';

/** The site's picture: this network's, the site's icon, or a globe. */
function SiteIcon({ card }: { card: ShareSiteView }) {
  if (isLocal(card)) return <Network className="size-4" />;
  if (card.site.icon) return <img src={card.site.icon} alt="" className="size-5 rounded" />;
  return <Globe className="size-4" />;
}

/** The choice between a snapshot and live, on a site that has both (or names the other as coming or paid). */
function SyncChoice({ card, options, current }: { card: ShareSiteView; options: SyncOption[]; current: SyncMode | null }) {
  const layers = useContext(LayersContext);
  const busy = useShell((state) => state.sharing.busy);
  const site = card.site.id;
  const name = siteName(card.site);
  const pick = (sync: SyncMode): void => {
    if (sync === current) return;
    if (!card.target) return pickSync(site, sync);
    // Shared already: the other way is a new share there, after its own confirmation.
    if (switchAsks(card.target.sync, sync)) {
      layers.ask({ title: t('syncSwitchTitle'), body: t('syncSwitchBody', { site: name }), ok: t('syncSwitchOk'), plain: true, run: () => void openShareConfirm(site, sync) });
    } else void openShareConfirm(site, sync);
  };
  return (
    <div role="radiogroup" aria-label={t('syncChoiceLabel')} data-share-sync-choice={site} className="mt-3 grid grid-cols-2 gap-2">
      {options.map((option) => {
        const on = option.sync === current;
        return (
          <div
            key={option.sync}
            role="radio"
            aria-checked={on}
            aria-disabled={!option.usable || !!busy}
            tabIndex={option.usable ? 0 : -1}
            data-share-sync-option={option.sync}
            data-share-standing={option.standing}
            className={cn(
              'rounded-xl border p-2.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-accent',
              on ? 'border-accent bg-surface-2' : 'border-line',
              option.usable ? 'cursor-default hover:bg-surface-2' : 'opacity-60',
            )}
            onClick={() => option.usable && !busy && pick(option.sync)}
            onKeyDown={(event) => {
              if ((event.key === 'Enter' || event.key === ' ') && option.usable && !busy) {
                event.preventDefault();
                pick(option.sync);
              }
            }}
          >
            <div className="font-medium">{t(option.sync === 'snapshot' ? 'syncSnapshot' : 'syncLive')}</div>
            <div className="text-xs text-fg-muted">
              {option.usable ? t(option.sync === 'snapshot' ? 'syncSnapshotSub' : 'syncLiveSub') : option.reason ? t(option.reason) : null}
              {option.upgradeUrl ? (
                <>
                  {' · '}
                  <OutLink href={option.upgradeUrl} data-share-upgrade={option.sync}>
                    {t('shareUpgrade')}
                  </OutLink>
                </>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** This network's card when the type cannot be shared on it: only this computer, and its link here. */
function LocalCannot() {
  const boot = useBoot();
  return (
    <AccessBlock>
      <div className={ROW}>
        <Circle>
          <Lock className="size-4" />
        </Circle>
        <div className="min-w-0 flex-1">
          <div>{t('onlyThisComputer')}</div>
          <div className="text-xs text-fg-muted">{t('cannotShare', { type: boot.typeTitle })}</div>
        </div>
        <CopyButton which="page" url={shellLink()} />
      </div>
    </AccessBlock>
  );
}

/** The card's people, general access and links, for the way it shares. */
function SharingBlocks({ card, sync, picked, onPick }: { card: ShareSiteView; sync: SyncMode | null; picked: GeneralAccess | null; onPick: (access: GeneralAccess) => void }) {
  const site = card.site.id;
  const blocks = blocksOf(card, sync);
  const change: ShareChange = (request) => changeSharing(site, request);
  const editable = editableView(card);
  if (isLocal(card)) {
    if (card.refusal) return <LocalCannot />;
    if (!editable) return <div className="py-2 text-xs text-fg-muted">{t('loading')}</div>;
    return (
      <>
        <PeopleBlock view={editable} change={change} />
        <AccessBlock>
          <NetworkAccess view={editable} change={change} />
        </AccessBlock>
        <LinksBlock>
          {(['editor', 'commenter', 'viewer'] as const).map((role) => (
            <LinkRow key={role} role={role} view={editable} change={change} copy={(r, url) => void copyNetworkLink(r, url)} />
          ))}
        </LinksBlock>
      </>
    );
  }
  const choices = accessChoices(card, sync);
  const lines = linkLines(card, sync);
  const offeredRoles = lines.filter((line) => line.usable).map((line) => line.role) as ShareRole[];
  const shown = card.target ? currentAccess(card) : (picked && choices.includes(picked) ? picked : choices.includes('link') ? 'link' : (choices[0] ?? 'link'));
  const copy = (which: string, url: string): void => void copySiteLink(which, url);
  return (
    <>
      {blocks.people && editable ? <PeopleBlock view={editable} change={change} roles={offeredRoles} /> : null}
      {blocks.access && choices.length ? (
        <AccessBlock>
          <SiteAccess
            current={shown}
            choices={choices}
            onPick={blocks.editable ? (access) => void change(accessRequest(access)) : card.target ? undefined : onPick}
          />
        </AccessBlock>
      ) : null}
      {blocks.access && (card.target ? shown !== 'restricted' : true) ? (
        <LinksBlock>
          {lines.map((line) =>
            line.toggle && editable ? (
              <LinkRow key={line.role} role={line.role} view={editable} change={change} copy={(role, url) => copy(`${site}:${role}`, url)} />
            ) : (
              <LinkLineRow key={line.role} line={line} which={`${site}:${line.role}`} copy={copy} />
            ),
          )}
        </LinksBlock>
      ) : null}
      {blocks.reconnect ? (
        <div data-share-reconnect={site} className="mt-3 flex items-start gap-2 text-xs text-fg-muted">
          <span className="min-w-0 flex-1">{t('reconnectLine', { site: siteName(card.site) })}</span>
          <Button size="sm" variant="ghost" className={PILL} onClick={() => void signInSite(site, 'live')}>
            {t('pubReconnect')}
          </Button>
        </div>
      ) : null}
      {blocks.manageOnSite && (card.live?.view_url ?? card.target?.url ?? card.site.url) ? (
        <p data-share-manage-site={site} className="mb-0 mt-3 text-xs text-fg-muted">
          {t('manageOnSiteNote', { site: siteName(card.site) })}{' '}
          <OutLink href={(card.live?.view_url ?? card.target?.url ?? card.site.url)!}>{t('manageOnSite')}</OutLink>
        </p>
      ) : null}
    </>
  );
}

/** The start of a first share: Share…, or its confirmation (loading, then what goes). */
function StartBlock({ card, sync, access, role }: { card: ShareSiteView; sync: SyncMode; access: GeneralAccess | null; role: ShareRole | null }) {
  const title = useTitle();
  const confirm = useShell((state) => (state.sharing.confirm?.site === card.site.id ? state.sharing.confirm : null));
  const busy = useShell((state) => state.sharing.busy);
  const site = card.site.id;
  if (confirm?.step === 'open') {
    return (
      <ShareConfirmBox
        facts={confirm.facts}
        title={title}
        terms={card.site.terms_url}
        privacy={card.site.privacy_url}
        choice={{ ...(access ? { access } : {}), ...(role ? { role } : {}) }}
        onShare={(request) => void startShare(site, request)}
        onCancel={() => closeShareConfirm()}
      />
    );
  }
  const loading = confirm?.step === 'loading' || busy === `${site}:start`;
  return (
    <div className={cn(ROW, 'items-start')}>
      <div className="min-w-0 flex-1 pt-0.5 text-xs text-fg-muted">{t(sync === 'snapshot' ? 'wsIntro' : 'syncLiveSub')}</div>
      <Button
        size="lg"
        variant="primary"
        data-share-start={site}
        disabled={loading || !!busy}
        icon={loading ? <LoaderCircle className="size-3.5 animate-spin" /> : undefined}
        onClick={() => void openShareConfirm(site, sync)}
      >
        {loading ? t('wsChecking') : t('wsShareButton')}
      </Button>
    </div>
  );
}

export function TargetCard({ card, enabled, ended }: { card: ShareSiteView; enabled: boolean; ended?: WebShareEnded | undefined }) {
  const site = card.site.id;
  const local = isLocal(card);
  const open = useShell((state) => state.sharing.open?.[site] ?? false);
  const picked = useShell((state) => state.sharing.picked[site] ?? null);
  const signIn = useShell((state) => state.sharing.signIns[site]);
  const confirming = useShell((state) => state.sharing.confirm?.site === site);
  const error = useShell((state) => state.sharing.errors[site] ?? '');
  const busy = useShell((state) => state.sharing.busy);
  const [access, setAccess] = useState<GeneralAccess | null>(null);
  const blocks = blocksOf(card, picked);
  const name = local ? t('siteLocal') : siteName(card.site);
  const host = card.site.url ? hostLabel(card.site.url) : name;
  const summary = cardSummary(card);
  const options = local ? null : syncOptions(card);
  const shared = !!card.target;
  const endedSaid = !shared && ended ? endedText(ended) : null;

  /** The collapsed row's Share: opens the card and takes the first step. */
  const begin = (): void => {
    setCardOpen(site, true);
    if (local) return void shareOnNetwork();
    if (blocks.signIn) return void signInSite(site, blocks.sync ?? undefined);
    if (blocks.start && blocks.sync) void openShareConfirm(site, blocks.sync);
  };
  const canBegin = !shared && (local ? !card.refusal && !!card.local : blocks.signIn || blocks.start);

  return (
    <section
      data-share-card={site}
      data-open={open ? 'true' : 'false'}
      data-shared={shared ? (card.target!.sync) : 'no'}
      aria-label={name}
      className={cn('mt-2 rounded-2xl border border-line', open ? 'px-3.5 pb-3.5' : 'px-3.5')}
    >
      <div className="flex min-h-12 items-center gap-3">
        <button
          type="button"
          aria-expanded={open}
          aria-label={t(open ? 'shareCardClose' : 'shareCardOpen', { site: name })}
          data-share-card-toggle={site}
          className="-ml-1.5 flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-1.5 pl-1.5 text-left outline-none focus-visible:outline-2 focus-visible:outline-accent"
          onClick={() => setCardOpen(site, !open)}
        >
          {open ? <ChevronDown className="size-4 shrink-0 text-fg-muted" /> : <ChevronRight className="size-4 shrink-0 text-fg-muted" />}
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-2">
            <SiteIcon card={card} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate font-medium">{name}</span>
              {card.site.isDefault && !local ? (
                <span data-share-default="" className="shrink-0 rounded bg-surface-2 px-1 text-[11px] text-fg-muted">
                  {t('siteDefault')}
                </span>
              ) : null}
            </span>
            <span data-share-summary="" className={cn('block truncate text-xs', shared ? 'text-success' : 'text-fg-muted')}>
              {said(summary)}
              {!local && card.site.url ? <span className="text-fg-muted"> · {host}</span> : null}
            </span>
          </span>
        </button>
        {!open && canBegin ? (
          <Button size="lg" variant="ghost" className={PILL} data-share-begin={site} disabled={!!busy} onClick={begin}>
            {t('share')}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div data-share-card-body={site}>
          {card.site.problem ? (
            <div role="status" className="mt-1 flex items-start gap-1.5 text-xs text-warning">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{card.site.problem}</span>
            </div>
          ) : null}
          {card.site.insecure ? <div className="mt-1 text-xs text-warning">{t('pubInsecureWarning')}</div> : null}
          {endedSaid ? (
            <div role="status" data-share-ended={ended?.status} className="mt-1 flex items-start gap-1.5 text-xs text-warning">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">
                {said(endedSaid)} {t(ended?.status === 'removed' ? 'wsShareAgainRemoved' : 'wsShareAgain')}
              </span>
            </div>
          ) : null}
          {options ? <SyncChoice card={card} options={options} current={blocks.sync} /> : null}
          {blocks.refusal && !local ? (
            <div role="status" data-share-refusal={blocks.refusal.code} className="mt-2 text-xs text-fg-muted">
              {blocks.refusal.message}
            </div>
          ) : null}
          {!signIn && card.site.signIn && card.site.url ? (
            // A site set up on this computer, waiting for the person to approve it there (nothing opened by itself).
            <SignInCode start={{ url: card.site.url, ...card.site.signIn }} which={site} />
          ) : (blocks.signIn || signIn) && !shared ? (
            <SignInBox
              flow={signIn}
              host={host}
              which={site}
              intro={blocks.sync === 'live' ? t('syncLiveSub') : t('wsIntro')}
              onStart={() => void signInSite(site, blocks.sync ?? undefined)}
              onCancel={() => cancelSignIn(site)}
            />
          ) : blocks.start && blocks.sync ? (
            <StartBlock card={card} sync={blocks.sync} access={access} role={null} />
          ) : null}
          {shared && confirming ? <StartBlock card={card} sync={blocks.sync ?? 'snapshot'} access={null} role={null} /> : null}
          {shared && signIn ? (
            <SignInBox flow={signIn} host={host} which={site} onStart={() => void signInSite(site, 'live')} onCancel={() => cancelSignIn(site)} />
          ) : null}
          <SharingBlocks card={card} sync={blocks.sync} picked={access} onPick={setAccess} />
          {blocks.content === 'snapshot' ? <SnapshotContent card={card} enabled={enabled} /> : blocks.content === 'live' ? <LiveContent card={card} /> : null}
          {shared && card.target!.sync === 'snapshot' && !card.site.signedIn.includes('snapshot') && enabled && !signIn ? (
            <SignInBox flow={undefined} host={host} which={site} compact onStart={() => void signInSite(site, 'snapshot')} onCancel={() => cancelSignIn(site)} />
          ) : null}
          {error ? (
            <div role="alert" data-share-error={site} className="mt-2 text-xs text-danger">
              {error}
            </div>
          ) : null}
          <CardFooter card={card} />
        </div>
      ) : null}
    </section>
  );
}

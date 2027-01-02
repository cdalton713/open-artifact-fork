/**
 * The Share button and its dialog, on one of a few pages. The pages behind the first have Back in their title row.
 *
 * - **The first page**: who the artifact is shared with. The title row has the artifact's title, Copy link on this
 *   computer (`panelLink`), and a gear for those who may change something on the next page.
 *   Below it, on this computer, one card per site the artifact can be shared to (./share/ShareTargets.tsx): this
 *   network first, then the official site, then the sites added here, each with the same blocks. On a site's own
 *   Shell, that site's sharing (./share/CloudShareTab.tsx). On a type server's own Shell, this network's sharing. A
 *   daemon from before sites gets its older sections (./share/legacy.tsx).
 *   The dialog's foot opens Export and Turn into.
 * - **Settings**: the artifact's card, with its thumbnail and its title (./ShareDetails.tsx), then on a site's own
 *   Shell the sharing settings of the owner and a site admin (./share/CloudShareTab.tsx's `CloudSettings`). The page
 *   that makes the thumbnail is behind it; the title menu opens that one by itself.
 * - **Export** and the page behind it with the rest (./share/ExportPages.tsx): the page's formats (`formats`, run with
 *   `export_format`) or a v1 page's downloads (`chrome_exports`), last the whole folder as a zip (`artifact.archive`),
 *   and on this computer the places a doc can be sent to, each with a page of its own (./share/SendTo.tsx).
 * - **Turn into** (./share/TurnInto.tsx), on this computer: asks the agent for the same content as another type. Hidden
 *   for now (`TURN_INTO_SHOWN`).
 *
 * On this computer, an open site card has a gear of its own in its row: that card's settings
 * (./share/CardSettings.tsx), on such a page too.
 *
 * The Share button carries one mark: how many places the artifact is shared in, listed in its tooltip.
 *
 * Escape closes the confirm box (or a share's confirmation), then an open menu, then ends an edit of the title, then
 * closes the dialog, whatever page it is on. A title typed and not saved is there when it opens again.
 */

import { LOCAL_SITE } from '@openartifactsai/protocol';
import { ArrowDownToLine, Files, Link, Lock, Settings, Share2, TriangleAlert } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button, DialogPanel, IconButton, cn, type DialogCloseReason } from '@openartifactsai/ui';
import { copyPlan } from '../../lib/share-link.ts';
import { t } from '../../lib/i18n.ts';
import { cardSettingsOffered, panelLink, sharePlaces, siteName, type SharePlace } from '../../lib/share-targets.ts';
import { command, requestExports } from '../bridge.ts';
import {
  checkWebShare,
  closeWebShareConfirm,
  copyShareLink,
  publishPanelClosed,
  refreshRemotes,
  refreshShare,
  refreshWebShare,
  shellLink,
  webSharePanelClosed,
} from '../actions.ts';
import { useMayAsk, useTitle } from '../hooks.ts';
import { closeCardSettings, closeShareConfirm, copyNetworkLink, copySiteLink, refreshShares, refreshSitesOnce, sharesOffered, sharingPanelClosed } from '../share-actions.ts';
import { DetailsCard, ThumbnailPage, useDetailsRights } from './ShareDetails.tsx';
import { TURN_INTO_SHOWN, hasExportPage, isShared, offersArchive } from '../model.ts';
import { loadSend } from '../send-actions.ts';
import { maySend, targetOf } from '../send.ts';
import { exportAllowed, isExportPage, useBoot, useShell, type SharePage } from '../store.ts';
import { CardSettings } from './share/CardSettings.tsx';
import { CloudSettings, CloudShareTab, hasCloudSettings } from './share/CloudShareTab.tsx';
import { ExportPage, MorePage, moreTitle } from './share/ExportPages.tsx';
import { LanSharing, OlderShareTab } from './share/legacy.tsx';
import { LinkCopy } from './share/blocks/Links.tsx';
import { PanelBody, PanelHeader, StepRow } from './share/PanelRows.tsx';
import { AskBox, CopyButton, CopyWords, LayersContext, PanelButton, ROLE_NAME, type AskSpec, type Layers } from './share/parts.tsx';
import { SendPage } from './share/SendTo.tsx';
import { ShareTargets } from './share/ShareTargets.tsx';
import { TurnPage } from './share/TurnInto.tsx';

// ---- the first page -------------------------------------------------------------------------------------------------

function SharingPage() {
  const boot = useBoot();
  const { view, unsupported } = useShell((state) => state.share);
  const missing = useShell((state) => state.sharing.missing);
  if (view?.cloud) return <CloudShareTab view={view} cloud={view.cloud} />;
  if (boot.cloud) {
    // A cloud host's sharing, not loaded yet (or the host cannot share this type): no "this computer" here.
    return unsupported ? (
      <div>
        <p className="mb-2 mt-0 text-note text-fg-muted">{t('cannotShareCloud', { type: boot.typeTitle })}</p>
        <CopyButton which="page" url={shellLink()} />
      </div>
    ) : (
      <div className="py-3 text-note text-fg-muted">{t('loading')}</div>
    );
  }
  if (boot.typeServer && !boot.typeServer.sharePath) {
    const { invite, role } = boot.typeServer;
    if (role === 'owner' || !invite) {
      return <>
        <div className="mb-2 text-note text-fg-muted">{t(role === 'owner' ? 'onlyThisComputer' : 'yourRole', { role: role === 'owner' ? t('owner') : t(ROLE_NAME[role]) })}</div>
        {role === 'owner' && <p className="mb-2 text-note text-fg-muted">{t('standaloneShare')}</p>}
        <CopyButton which="page" url={shellLink()} />
      </>;
    }
    // A guest passes on the invitation of their own role; the address stays in ⋯ for people who already have access.
    const plan = copyPlan({ access: 'link', address: shellLink(), choices: [{ role, usable: true, on: true, url: invite, manage: false }], picked: role });
    return (
      <LinkCopy plan={plan} which={role} copy={(which, url, place) => void copyShareLink(which, url, false, place)} places address={{ label: t('copyArtifactAddress'), url: shellLink(), which: 'page' }} />
    );
  }
  // A type server's own Shell: this network only, through its own share route.
  if (boot.typeServer) return <LanSharing view={view} unsupported={unsupported} />;
  // A daemon from before sites: its older sections.
  if (missing) return <OlderShareTab />;
  return <ShareTargets />;
}

/** The page's warning about sharing it (`shareNotice`). */
function ShareNotice() {
  const notice = useShell((state) => state.report.shareNotice);
  if (!notice) return null;
  const action = notice.action;
  return (
    <div role="note" className="mb-4 flex gap-2.5 rounded-lg border border-line bg-surface-2 p-3 text-note">
      <TriangleAlert className="mt-px size-3.5 shrink-0 text-danger" />
      <div className="min-w-0">
        <p className="m-0 whitespace-pre-wrap break-words">{notice.text}</p>
        {action ? (
          <button
            type="button"
            className="mt-1.5 font-medium text-accent underline underline-offset-2"
            onClick={() => {
              useShell.getState().closeShare();
              command({ cmd: 'share_notice', action: action.id });
            }}
          >
            {action.label}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The title row's Copy link: the link of the first place it is shared in, or its address on this computer. */
function HeaderLink() {
  const view = useShell((state) => state.sharing.view);
  const link = view ? panelLink([...view.sites, ...view.lingering], shellLink()) : null;
  const copied = useShell((state) => !!link && state.share.copied === link.which);
  // Until the shares are read there is no saying whose link it is.
  if (!link) return null;
  const copy = (): void => {
    if (link.site === null) void copyShareLink(link.which, link.url);
    else if (link.site === LOCAL_SITE) void copyNetworkLink(link.which, link.url, false);
    else void copySiteLink(link.which, link.url);
  };
  return (
    <PanelButton size="sm" variant="ghost" data-share-link={link.site ?? ''} title={t(link.line)} onClick={copy}>
      <CopyWords copied={copied} icon={link.site === null ? <Lock className="-ms-1 size-4" /> : <Link className="-ms-1 size-4" />}>
        {t(link.site === null ? 'copyPrivateLink' : 'copyLink')}
      </CopyWords>
    </PanelButton>
  );
}

/** Loads a v1 page's export items into the dialog. */
async function loadExports(): Promise<void> {
  const items = await requestExports();
  if (useShell.getState().shareOpen) useShell.getState().patchShare({ exports: items });
}

// ---- the button and the dialog ------------------------------------------------------------------------------------

/** The places the artifact is shared in, for the Share button's mark: the panel's view, else the library's, else the older marks. */
function useSharePlaces(): SharePlace[] {
  const local = useShell((state) => !!state.boot && !state.boot.cloud && !state.boot.typeServer);
  const view = useShell((state) => state.sharing.view);
  const summaries = useShell((state) => state.artifact?.shares ?? null);
  const network = useShell((state) => isShared(state.share.view, state.report, state.artifact));
  const webShareUrl = useShell((state) => state.artifact?.webShare?.url ?? null);
  const remoteUrl = useShell((state) => state.artifact?.remote?.url ?? null);
  if (!local) return [];
  return sharePlaces({ view, summaries, network, webShareUrl, remoteUrl });
}

/** The Share dialog and its button: the share icon, "Share", and how many places it is shared in. */
export function SharePanel() {
  const boot = useBoot();
  const title = useTitle();
  const open = useShell((state) => state.shareOpen);
  const asked = useShell((state) => state.sharePage);
  const thumbnailAlone = useShell((state) => state.thumbnailAlone);
  const editingTitle = useShell((state) => state.titleEdit !== null);
  const rights = useDetailsRights();
  const [titleSaved, setTitleSaved] = useState(false);
  const error = useShell((state) => state.share.error);
  const unsupported = useShell((state) => state.share.unsupported);
  const view = useShell((state) => state.share.view);
  const artifact = useShell((state) => state.artifact);
  const report = useShell((state) => state.report);
  const missing = useShell((state) => state.sharing.missing);
  // A site card's settings page, opened by the gear in its row.
  const settingsCard = useShell((state) => (state.sharing.settings ? (state.sharing.view?.sites.find((card) => card.site.id === state.sharing.settings) ?? null) : null));
  const sharesEnabled = useShell((state) => state.sharing.view?.enabled ?? false);
  const store = useShell.getState();
  const places = useSharePlaces();
  // A site's own Shell and a type server's own: one dot while it is shared, as before.
  const local = !boot.cloud && !boot.typeServer;
  const shared = local ? places.length > 0 : isShared(view, report, artifact);
  const [asking, setAsking] = useState<AskSpec | null>(null);
  const menus = useRef(new Set<string>());
  const menuEscapedAt = useRef(0);
  const askingRef = useRef<AskSpec | null>(null);
  askingRef.current = asking;

  const layers = useRef<Layers>({
    menu(id, isOpen, reason) {
      if (isOpen) menus.current.add(id);
      else menus.current.delete(id);
      if (!isOpen && reason === 'escape-key') menuEscapedAt.current = performance.now();
    },
    ask: (spec) => setAsking(spec),
  }).current;

  const standalone = useShell(state => state.boot?.typeServer);
  useEffect(() => {
    if (!open) setAsking(null);
  }, [open]);

  // This computer's own Shell: the artifact's shares on every site, read while open and polled every 4 s (uploads,
  // sync, guests who come and go). A daemon from before sites answers 404: the older pollers below take over.
  useEffect(() => {
    if (!open || !sharesOffered()) return;
    // Each site read afresh once (its own name, what it offers this account), then the shares; the polling does not.
    void refreshSitesOnce();
    const timer = setInterval(() => void refreshShares(), 4000);
    return () => {
      clearInterval(timer);
      sharingPanelClosed();
    };
  }, [open, missing]);

  // A site's own Shell, a type server's own and a daemon from before sites: this network's (or the site's) sharing,
  // loaded then polled every 4 s, unless the type cannot share.
  useEffect(() => {
    if (!open || (local && !missing)) return;
    if (standalone && !standalone.sharePath) return;
    void refreshShare();
    if (unsupported) return;
    const timer = setInterval(() => void refreshShare(), 4000);
    return () => clearInterval(timer);
  }, [open, standalone, unsupported, local, missing]);

  // A daemon from before sites: publishing and "Anyone with the link", as it read them.
  useEffect(() => {
    if (!open || !local || !missing) return;
    void refreshRemotes();
    void refreshWebShare().then(() => checkWebShare());
    const timer = setInterval(() => {
      void refreshRemotes();
      void refreshWebShare();
    }, 4000);
    return () => {
      clearInterval(timer);
      publishPanelClosed();
      webSharePanelClosed();
    };
  }, [open, local, missing]);

  // A v1 page's downloads, once it reports it has some (a page with `formats` lists them in its report).
  const allowed = useShell(exportAllowed);
  const v1Exports = allowed && !!report.exports && !report.formats?.length;
  useEffect(() => {
    if (open && v1Exports) void loadExports();
  }, [open, v1Exports]);
  const exports = standalone ? standalone.role === 'owner' && Boolean(report.formats?.length) : allowed && hasExportPage(report);
  // An older version's page: the agent would work from the artifact as it is now.
  const turns = useMayAsk() && TURN_INTO_SHOWN && local && offersArchive(report);
  const cloudSettings = hasCloudSettings(view?.cloud);
  const offered: Record<SharePage, boolean> = { share: true, settings: !!rights || cloudSettings, thumbnail: !!rights?.thumbnail, export: exports, more: exports, turn: turns };
  const page: SharePage = offered[asked] ? asked : 'share';

  // Where it can be sent to, read each time the Export page shows (the doc has another tab open, or was sent since).
  const sends = maySend(boot, report);
  const exporting = open && isExportPage(page) && sends;
  useEffect(() => {
    if (exporting) void loadSend();
  }, [exporting, boot.id]);
  const sendTarget = useShell((state) => targetOf(state.send, state.send.page));

  const card = settingsCard && cardSettingsOffered(settingsCard) ? settingsCard : null;
  // What is shown: a page, or one that takes a page's place.
  const at = page === 'share' && card ? 'card' : exporting && page === 'export' && sendTarget ? 'send' : page;
  useEffect(() => {
    if (!open || at !== 'settings' || editingTitle) setTitleSaved(false);
  }, [open, at, editingTitle]);

  // Another page has the keyboard on Back, or on what opened the page the person came back from.
  const popup = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    const from = shown.current;
    shown.current = open ? at : null;
    // A place's page takes the keyboard to its own heading, and an edit of the title to its field.
    if (!open || !from || from === at || at === 'send' || (at === 'settings' && editingTitle)) return;
    const opener = from === 'card' ? '[data-share-card-settings]' : `[data-share-step="${from}"]`;
    const next = popup.current?.querySelector<HTMLElement>(opener) ?? popup.current?.querySelector<HTMLElement>('[data-share-back]');
    next?.focus({ preventScroll: true });
  }, [open, at, editingTitle]);

  /** What has the keyboard as the dialog opens: the first export on that page, a title left half typed, else the page's title. */
  const firstFocus = (): HTMLElement | null =>
    popup.current?.querySelector<HTMLElement>(at === 'export' ? '[data-export-row]:not(:disabled)' : at === 'settings' ? '[data-details-title]' : '[data-share-title]') ??
    popup.current?.querySelector<HTMLElement>('[data-share-title]') ??
    null;

  const onClose = (reason: DialogCloseReason): void => {
    // The top layer first: the confirm box, a share's confirmation, a menu (which closes itself), the title's edit.
    if (askingRef.current) return reason === 'escape-key' ? setAsking(null) : undefined;
    if (reason === 'escape-key') {
      const { sharing, webShare, titleEdit, setTitleEdit } = useShell.getState();
      if (sharing.confirm) return closeShareConfirm();
      if (webShare.confirm.step === 'open') return closeWebShareConfirm();
      if (menus.current.size || performance.now() - menuEscapedAt.current < 250) return;
      if (titleEdit && at === 'settings') return titleEdit.saving ? undefined : setTitleEdit(null);
    }
    store.closeShare();
  };

  /** From the thumbnail's page: back to Settings, or away when the title menu opened it by itself. */
  const leaveThumbnail = (): void => (thumbnailAlone ? store.closeShare() : store.setSharePage('settings'));

  const errorLine = error ? (
    <div role="alert" className="mt-3 text-note text-danger">
      {error}
    </div>
  ) : null;

  const content = (): ReactNode => {
    if (at === 'card' && card) {
      return (
        <>
          <PanelHeader title={t('cardSettings', { site: siteName(card.site) })} onBack={closeCardSettings} back={{ 'data-share-settings-back': '' }} />
          <PanelBody>
            <CardSettings card={card} enabled={sharesEnabled} />
          </PanelBody>
        </>
      );
    }
    if (at === 'send' && sendTarget) return <SendPage target={sendTarget} />;
    switch (page) {
      case 'settings':
        return (
          <>
            <PanelHeader title={t('shareSettings')} onBack={() => store.setSharePage('share')} back={{ 'data-share-settings-back': '' }}>
              {titleSaved ? (
                <span aria-hidden data-details-saved="" className="me-1 shrink-0 self-center text-note text-fg-muted">
                  {t('detailsSavedMark')}
                </span>
              ) : null}
              <span role="status" aria-live="polite" className="sr-only">
                {titleSaved ? t('detailsSaved') : ''}
              </span>
            </PanelHeader>
            <PanelBody>
              {rights ? <DetailsCard rights={rights} onSaved={() => setTitleSaved(true)} /> : null}
              {cloudSettings && view?.cloud ? (
                <>
                  {rights ? <div className="-mx-6 mb-2 mt-6 border-t border-line max-sm:-mx-4 max-sm:mt-4" /> : null}
                  <CloudSettings cloud={view.cloud} />
                  {errorLine}
                </>
              ) : null}
            </PanelBody>
          </>
        );
      case 'thumbnail':
        return rights ? <ThumbnailPage rights={rights} onBack={thumbnailAlone ? undefined : leaveThumbnail} onDone={leaveThumbnail} /> : null;
      case 'export':
        return (
          <>
            <PanelHeader title={t('export')} onBack={() => store.setSharePage('share')} />
            <PanelBody>
              <ShareNotice />
              <ExportPage />
            </PanelBody>
          </>
        );
      case 'more':
        return (
          <>
            <PanelHeader title={moreTitle(sends)} onBack={() => store.setSharePage('export')} />
            <PanelBody>
              <MorePage />
            </PanelBody>
          </>
        );
      case 'turn':
        return (
          <>
            <PanelHeader title={t('turnInto')} onBack={() => store.setSharePage('share')} />
            <PanelBody>
              <TurnPage />
            </PanelBody>
          </>
        );
      case 'share':
        return (
          <>
            <PanelHeader title={title || t('shareTitle')}>
              {local ? <HeaderLink /> : null}
              {offered.settings ? (
                <IconButton size="sm" label={t(cloudSettings ? 'shareSettings' : 'detailsEdit')} icon={<Settings className="size-4 text-fg" />} className="hover:bg-line!" data-share-step="settings" {...(cloudSettings ? { 'data-share-settings-open': '' } : {})} onClick={() => store.setSharePage('settings')} />
              ) : null}
            </PanelHeader>
            <PanelBody>
              <ShareNotice />
              <SharingPage />
              {errorLine}
            </PanelBody>
            {exports || turns ? (
              <div data-share-foot="" className="shrink-0 border-t border-line bg-hover bg-clip-padding px-4 py-4 max-sm:px-2 max-sm:py-2">
                {exports ? <StepRow step="export" icon={<ArrowDownToLine className="size-[18px]" />} label={t('export')} onOpen={() => store.setSharePage('export')} /> : null}
                {turns ? <StepRow step="turn" icon={<Files className="size-[18px]" />} label={t('turnInto')} onOpen={() => store.setSharePage('turn')} /> : null}
              </div>
            ) : null}
          </>
        );
    }
  };

  const placeName = (place: SharePlace): string => place.name || t('siteLocal');
  const tooltip = local
    ? [t('share'), places.length ? `${t(places.length === 1 ? 'sharedPlaceOne' : 'sharedPlaces', { count: places.length })}: ${places.map(placeName).join(', ')}` : ''].filter(Boolean).join(' · ')
    : [t('share'), shared ? t(boot.cloud ? 'sharedWithOthers' : 'sharedOnNetwork') : ''].filter(Boolean).join(' · ');

  return (
    <>
      <Button
        ref={button}
        size="lg"
        variant="ghost"
        title={tooltip}
        aria-label={t('share')}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn('gap-1.5 px-2 font-normal', open && 'bg-hover')}
        icon={<Share2 className="size-4" />}
        // Where the person left off: a send that runs, or a form they filled in.
        onClick={() => store.openShare(sends && sendTarget ? 'export' : 'share')}
      >
        <span className={boot.type === 'docs' ? undefined : 'max-sm:hidden'}>{t('share')}</span>
        {shared && local ? (
          <span
            data-share-dot=""
            data-share-count={places.length}
            aria-label={t(places.length === 1 ? 'sharedPlaceOne' : 'sharedPlaces', { count: places.length })}
            className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-success px-1 text-[10px] font-semibold leading-none text-white max-sm:absolute max-sm:right-0.5 max-sm:top-0.5"
          >
            {places.length}
          </span>
        ) : shared ? (
          <span aria-hidden data-share-dot="" className="size-1.5 shrink-0 rounded-full bg-success max-sm:absolute max-sm:right-1 max-sm:top-1" />
        ) : null}
      </Button>
      <DialogPanel ref={popup} open={open} onClose={onClose} label={t('shareTitle')} data-share-pop="" initialFocus={firstFocus} finalFocus={button}>
        <LayersContext.Provider value={layers}>
          {/* A page of its own each time: it starts at its top. */}
          <div key={at} data-share-page={at} className="contents">
            {content()}
          </div>
          {asking ? (
            <AskBox
              spec={asking}
              onDone={(yes) => {
                setAsking(null);
                if (yes === 'alt') asking.alt?.run();
                else if (yes) asking.run();
              }}
            />
          ) : null}
        </LayersContext.Provider>
      </DialogPanel>
    </>
  );
}

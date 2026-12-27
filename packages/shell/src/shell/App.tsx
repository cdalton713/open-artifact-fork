/** The Shell: the bar over the artifact page, and the ask pane beside it. */

import { SHELL_PARAMS } from '@openartifactsai/protocol';
import { LoaderCircle, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useLayoutEffect } from 'react';
import { Button, EmptyState } from '@openartifactsai/ui';
import { t } from '../lib/i18n.ts';
import { takeOpening } from '../home/folder-address.ts';
import { takeStartNote } from '../home/start-note.ts';
import { isCloud, ownsOnSite } from '../lib/cloud.ts';
import { goToSite } from '../lib/portal.ts';
import { cloudMayExport, loadHomeScreen, loadLibrary, openAskByItself, refreshArtifact, restoreSent, startEvents } from './actions.ts';
import { setAwayDownloads, setCloudPolicy } from './broker.ts';
import { browserPlatform, savesInBrowser } from './export-place.ts';
import { editorSample } from './site-sample.ts';
import { editorMedia } from './site-media.ts';
import { setSiteMedia } from '../lib/media-backend.ts';
import { siteMediaOf } from '../lib/site-media.ts';
import { noteSiteArtifact, setSiteModels, siteModels } from '../lib/models-backend.ts';
import { siteModelsOf } from '../lib/site-models.ts';
import { embedded, startBridge } from './bridge.ts';
import { AgentTargetMenu } from './components/AgentTargetMenu.tsx';
import { AskPane } from './components/AskPane.tsx';
import { DevicePermissions } from './components/DevicePermissions.tsx';
import { GrantDialog } from './components/GrantDialog.tsx';
import { ConnectorsDialog } from './components/ConnectorsDialog.tsx';
import { EndedCopyNotice } from './components/EndedCopyNotice.tsx';
import { PageEndedNotice } from './components/PageEndedNotice.tsx';
import { Stage } from './components/Stage.tsx';
import { TopBar } from './components/TopBar.tsx';
import { addressWithout, inlineView, panelOf } from './model.ts';
import { holdsView } from './view-channel.ts';
import { takeOver } from './preboot.ts';
import { loadUsage } from './usage-actions.ts';
import { noticeInPage, startHostUsage } from './host-usage.ts';
import { UsageNoticeBar } from './components/UsageNotice.tsx';
import { UsagePanel } from './components/UsagePanel.tsx';
import { snapshotOf } from './snapshot.ts';
import { takeHere } from './site-mode.ts';
import { exportAllowed, useShell } from './store.ts';
import { useMayAsk } from './hooks.ts';

/** The Shell once its boot is known: starts the protocols, the event stream and the first loads. */
function Shell() {
  const barHidden = useShell(state => state.barHidden || (!!state.boot && inlineView(state.boot, location.href, embedded)));
  // A snapshot view: no Ask pane and no usage notice under the bar (nothing there a snapshot can do).
  const snapshot = useShell((state) => !!snapshotOf(state.boot));
  const artifactId = useShell((state) => state.boot?.id);
  const mayAsk = useMayAsk();
  const askOpen = useShell((state) => state.askOpen) && mayAsk;
  const inPageNotice = useShell((state) => noticeInPage(state, barHidden) && !!state.boot && state.usageNotice?.artifactId === state.boot.id);
  // The Ask pane, before the first paint (it does not push the page aside a moment later): asked for on the address
  // (`?ask=1`), else by itself for an empty artifact no session owns (`askOpensByItself`; `?ask=0` keeps it closed).
  useLayoutEffect(() => {
    const params = new URLSearchParams(location.search);
    const store = useShell.getState();
    takeHere();
    if (snapshotOf(store.boot)) return;
    if (store.boot && !store.boot.typeServer && !store.boot.cloud) {
      if (!embedded) takeOpening(window, store.boot.id);
      // In an app's frame too: the library page that left it was in that frame before.
      const startNote = takeStartNote(window, store.boot.id);
      if (startNote) {
        useShell.setState({ startNote });
        if (startNote.message) store.setAskStatus(startNote.message);
        // The empty artifact's page says it; one that has its first files already only has the pane to say it in.
        if (!store.boot.empty) store.setAskOpen(true);
      }
    }
    if (params.get('chat') === '1' || params.get('ask') === '1') store.setAskOpen(true, { byPerson: true });
    else if (params.get('ask') !== '0') openAskByItself(params.get('toolbar') === '0' || (!!store.boot && inlineView(store.boot, location.href, embedded)));
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const store = useShell.getState();
    if (params.get('toolbar') === '0' || (store.boot && inlineView(store.boot, location.href, embedded))) store.setBarHidden(true);
    // `?panel=share|export` (an agent's open with panel): open it once, and drop it so a reload does not.
    const panel = panelOf(location.href);
    if (panel) {
      if (!useShell.getState().barHidden && !snapshotOf(store.boot)) store.openShare(panel, { wait: true });
      const rest = addressWithout(location.href, SHELL_PARAMS.panel);
      if (rest) history.replaceState(history.state, '', rest);
    }
    // A cloud host: the page's downloads save in the browser, and no connectors (before the page asks for anything).
    // A site whose `sample` the viewer's key answers: this browser runs the calls (`lib/models-backend.ts`).
    setSiteModels(siteModelsOf(store.boot?.cloud, location.origin));
    // A site whose pages and editors make media (`cloud.media`): this browser makes it (`lib/media-backend.ts`).
    setSiteMedia(siteMediaOf(store.boot?.cloud, location.origin));
    if (isCloud(store.boot)) setCloudPolicy({
      mayExport: cloudMayExport,
      exportAllowed: () => exportAllowed(useShell.getState()),
      onExportAllowed: (listener) => useShell.subscribe((state, prev) => {
        const allowed = exportAllowed(state);
        if (allowed !== exportAllowed(prev)) listener(allowed);
      }),
      sample: editorSample,
      media: editorMedia,
    });
    // This computer's Shell in a browser on another device: exports are that browser's downloads (`export-place.ts`).
    // Asked before the bridge starts: it takes a view's ticket off the address.
    else if (store.boot) setAwayDownloads(savesInBrowser(store.boot, { hostname: location.hostname, platform: browserPlatform(navigator.userAgent), appView: embedded || holdsView(store.boot.id) }));
    if (store.boot && siteModels()) noteSiteArtifact({ id: store.boot.id, typeId: store.boot.type, title: store.boot.title, owned: ownsOnSite(store.boot) });
    const stopBridge = startBridge();
    if (store.boot?.typeServer) return stopBridge;
    // Without the bar, the AI mark and the notice go to a declared host.
    const stopHostUsage = startHostUsage(() => {
      const state = useShell.getState();
      return state.barHidden || (!!state.boot && inlineView(state.boot, location.href, embedded));
    });
    restoreSent();
    const stopEvents = startEvents();
    // The artifact says whether it is published to the web (`remote`); the sync state is the Share panel's to load.
    void refreshArtifact();
    void loadLibrary();
    // Whether the page ever used a model: the AI mark shows from the start.
    void loadUsage();
    // A preview on a site: where its icon on a phone's home screen opens.
    void loadHomeScreen();
    return () => {
      stopBridge();
      stopEvents();
      stopHostUsage();
    };
  }, []);
  return (
    <div className="flex h-full flex-col overflow-hidden bg-canvas text-fg">
      {barHidden ? null : <TopBar />}
      {barHidden || snapshot ? null : <UsageNoticeBar />}
      {snapshot ? null : <EndedCopyNotice />}
      {snapshot ? null : <PageEndedNotice />}
      <div className="relative flex min-h-0 flex-1">
        <Stage />
        {inPageNotice && !snapshot ? (
          // No bar and no host to tell: the notice shows over the top of the page, so it is still seen.
          <div data-shell-usage-notice-in-page="" className="pointer-events-auto absolute inset-x-0 top-0 z-20 shadow-sm">
            <UsageNoticeBar />
          </div>
        ) : null}
        <AskPane key={artifactId} open={askOpen && !barHidden && !snapshot} />
      </div>
      <GrantDialog />
      <ConnectorsDialog />
      <UsagePanel />
      <DevicePermissions />
      <AgentTargetMenu />
    </div>
  );
}

/** The Shell page. Once mounted, it replaces the page's static skeleton (`index.html`, `preboot.ts`). */
export function App() {
  const boot = useShell((state) => state.boot);
  const bootError = useShell((state) => state.bootError);
  const trashed = useShell((state) => state.trashed);
  useEffect(() => takeOver(window), []);
  if (boot && trashed) return (
    <EmptyState icon={<Trash2 className="size-6" />} title={t('movedToTrash', { title: trashed })}>
      <Button size="lg" className="mt-2" onClick={() => goToSite('/#settings/trash', boot.cloud)}>{t('openTrash')}</Button>
    </EmptyState>
  );
  if (boot) return <Shell />;
  if (bootError) return <EmptyState icon={<TriangleAlert className="size-6" />} title={t('problemTitle')}>{bootError}</EmptyState>;
  return <EmptyState icon={<LoaderCircle className="size-6 animate-spin" />} title={t('loading')} />;
}

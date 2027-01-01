/** Opens the page: connects to the host, takes a writing session and shows the tab the address names. */
import { lastSeen } from '@openartifactsai/editor-kit';
import { DocClient, maybeDocClient, setDocClient } from './doc-client.ts';
import { startDocShell } from './shell.ts';
import { followDocLink, reportPlace } from '../selbar/navigate.ts';
import { parseDocHref } from '../selbar/fragments.ts';
import { commentInLink } from '../comments/threads.ts';
import { startSession } from './session.ts';
import { lookForSnapshot } from '../topbar/copy-html.ts';
import { returnToKeptScroll } from './tab-scroll.ts';
import { getDocs, orderedTabs, setDocs, useDocs } from './store.ts';
import { heldOffline } from '../offline/held.ts';
import { inCard } from './embedded.ts';
import { hearHost, useHost } from './host.ts';
import { goToAskedHeading } from './host-go.ts';
import { startTelling } from './host-tell.ts';

const TAB_PARAM = 'tab';

function tabInAddress(): string | null {
  const linked = parseDocHref(location.hash)?.tab;
  if (linked) return linked;
  const fromQuery = new URL(location.href).searchParams.get(TAB_PARAM);
  if (fromQuery) return fromQuery;
  return null;
}

/**
 * Shows a tab, and names it in the address so a reload comes back to it. False when it can't be read now, with no
 * connection: the page stays on the tab it shows, and says so.
 */
export function showTab(id: string): boolean {
  if (getDocs().activeTab === id) return true;
  if (!maybeDocClient()?.openTabOf(id) && heldOffline()) return false;
  setDocs({ activeTab: id });
  return true;
}

export async function bootDocsApp(): Promise<void> {
  try {
    const session = await startSession();
    const client = await DocClient.start(session.doc);
    setDocClient(client);
    const files = orderedTabs(getDocs().project?.files ?? []);
    const tabs = lastSeen('tab', session.shell?.artifactId);
    // The page that shows this doc in itself names the tab: now, when its input came before the doc did, and later.
    if (inCard) {
      session.shell?.onEmbedInput?.(input =>
        hearHost(
          input,
          (tab, kept) => {
            if (!getDocs().activeTab || !getDocs().project?.files.some(file => file.id === tab)) return;
            // Back at the place it was being written at, as a tab chosen from the doc's own list; a heading asked
            // for with it is gone to instead.
            if (tab !== getDocs().activeTab && showTab(tab) && kept) returnToKeptScroll(tab);
          },
          (heading, tab) => {
            // Before the doc is there, the asking is kept and gone to once its first tab shows (below).
            if (getDocs().activeTab && (tab === null || getDocs().project?.files.some(file => file.id === tab))) void goToAskedHeading(heading, tab);
          },
        ),
      );
    }
    const asked = useHost.getState().tab;
    const wanted = asked ?? tabInAddress();
    // A link to a tab or a place wins over the tab last open in this browser.
    const kept = wanted === null && location.hash.length < 2 ? tabs.read() : null;
    const first = files.find(file => file.id === (wanted ?? kept)) ?? files[0];
    if (first) {
      const hash = location.hash;
      const linked = parseDocHref(hash);
      const heading = inCard && useHost.getState().unknown === null && (asked === null || asked === first.id) ? useHost.getState().heading : null;
      if (!linked?.block && !linked?.slug && !linked?.suggestion && !commentInLink(location.href) && heading === null) returnToKeptScroll(first.id);
      setDocs({ activeTab: first.id });
      if (heading !== null) void goToAskedHeading(heading, asked);
      tabs.keep(first.id);
      const hashInTab = linked?.tab ? (linked.tab === first.id && (linked.block || linked.slug || linked.suggestion) ? hash : '#' + first.id)
        : '#' + first.id + (hash ? '.' + hash.slice(1) : '');
      session.shell?.currentDocPlace(hashInTab);
    }
    window.addEventListener('hashchange', () => followDocLink(location.hash));
    startDocShell();
    if (inCard && session.shell) startTelling(session.shell);
    reportPlace();
    void lookForSnapshot();
    setDocs({ phase: { kind: 'ready' } });
    useDocs.subscribe((state, before) => {
      if (state.activeTab && state.activeTab !== before.activeTab) {
        tabs.keep(state.activeTab);
        const url = new URL(location.href);
        session.shell?.currentDocPlace('#' + state.activeTab);
        url.hash = '';
        url.searchParams.set(TAB_PARAM, state.activeTab);
        history.replaceState(history.state, '', url);
      }
      if (state.project?.name && state.project.name !== before.project?.name) document.title = state.project.name;
    });
    if (getDocs().project?.name) document.title = getDocs().project!.name;
  } catch (error) {
    setDocs({ phase: { kind: 'failed', message: error instanceof Error ? error.message : String(error) } });
  }
}

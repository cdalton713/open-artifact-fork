/**
 * A test page (not shipped) that mounts the real Shell in a snapshot view, as a page that shows a read-only snapshot
 * of an artifact to anyone with a link would: its own boot with `snapshot`, its main action and the title menu's rows
 * (an action, a separator, a link, an action) set with `setSnapshotActions`, and `public/page.html` framed as the
 * artifact. `shell-snapshot.test.mjs` builds it with Vite.
 *
 * The address says what to show: `?bare=1` sets the flag only (no brand, no time, no actions); `?rows=0` sets no menu
 * rows (the title menu has only when the snapshot was updated); `?type=docs` gives the docs type's shorter bar. Each press of the main action waits for the test (`window.__SNAPSHOT_E2E__`): it reports
 * progress, finishes or fails when the test says.
 */

import { Copy, Flag, Link, Printer } from 'lucide-react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ShellBoot } from '@openartifactsai/protocol';
import { Toaster, TooltipProvider } from '@openartifactsai/ui';
import { locale } from '../../../packages/shell/src/lib/i18n.ts';
import { loadBoot } from '../../../packages/shell/src/shell/actions.ts';
import { App } from '../../../packages/shell/src/shell/App.tsx';
import { setSnapshotActions } from '../../../packages/shell/src/shell/snapshot.ts';
import '../../../packages/shell/src/styles.css';

/** What the test drives. */
interface Control {
  presses: number;
  progress: ((text: string) => void) | null;
  finish: (() => void) | null;
  fail: ((message: string) => void) | null;
  selected: string[];
}

declare global {
  interface Window {
    __OPEN_ARTIFACTS_BOOT__?: ShellBoot | null;
    __SNAPSHOT_E2E__?: Control;
  }
}

const params = new URLSearchParams(location.search);
const bare = params.get('bare') === '1';
const rows = params.get('rows') !== '0';
const page = new URL('page.html', location.href).href;
const updatedAt = new Date(Date.now() - 27 * 60_000).toISOString();

window.__OPEN_ARTIFACTS_BOOT__ = {
  id: 'art_snapshot',
  url: 'open-artifacts://artifact/art_snapshot',
  title: 'Quarterly review for the whole team, with every number from the last three months',
  type: params.get('type') ?? 'page',
  typeTitle: 'Page',
  root: '',
  page,
  pageUrl: page,
  pageKind: null,
  problem: null,
  empty: false,
  prompt: null,
  owner: null,
  agentName: 'Agent',
  userName: '',
  version: 'e2e',
  snapshot: bare ? {} : { brand: { label: 'Open Artifacts', href: '/' }, updatedAt },
};

const control: Control = { presses: 0, progress: null, finish: null, fail: null, selected: [] };
window.__SNAPSHOT_E2E__ = control;

if (!bare) {
  setSnapshotActions({
    main: {
      label: 'Make a copy',
      icon: <Copy />,
      run: ({ progress }) =>
        new Promise<void>((resolve, reject) => {
          control.presses += 1;
          control.progress = progress;
          control.finish = resolve;
          control.fail = (message) => reject(new Error(message));
        }),
    },
    menu: rows
      ? [
          { separator: true }, // dropped: nothing before it
          { label: 'Print', icon: <Printer className="size-3.5" />, run: () => control.selected.push('Print') },
          { separator: true },
          { label: 'Report this page', href: 'https://example.com/report', icon: <Flag className="size-3.5" /> },
          { label: 'Copy link', icon: <Link className="size-3.5" />, run: () => control.selected.push('Copy link') },
          { separator: true }, // dropped: nothing after it
        ]
      : [],
  });
}

document.documentElement.lang = locale;
void loadBoot();
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>
      <Toaster>
        <App />
      </Toaster>
    </TooltipProvider>
  </StrictMode>,
);

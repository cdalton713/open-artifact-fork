/**
 * A test page (not shipped) that shows a shared snapshot of a doc the way a share service's page does: the real Shell
 * in its snapshot view, framing the built docs editor on the snapshot's own content origin (`?page=`). The visitor is
 * nobody the doc knows and may only read: the doc is answered here from a type server behind `/live/`, with every write
 * refused, and nothing else is offered (no exports, no uploads, no comments). `docs-copy-html.test.mjs` builds it.
 */

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { ShellBoot } from '@openartifactsai/protocol';
import { ArtifactError, type CapabilityMap, type CapabilityName, type CapabilityProvider, createLocalProvider, type DocCapability, type Viewer } from '@openartifactsai/runtime';
import { Toaster, TooltipProvider } from '@openartifactsai/ui';
import { loadBoot } from '../../../packages/shell/src/shell/actions.ts';
import { App } from '../../../packages/shell/src/shell/App.tsx';
import { resetBroker } from '../../../packages/shell/src/shell/broker.ts';
import '../../../packages/shell/src/styles.css';

declare global {
  interface Window {
    __OPEN_ARTIFACTS_BOOT__?: ShellBoot | null;
  }
}

const VISITOR: Viewer = { id: 'visitor', name: 'Visitor', role: 'viewer', kind: 'anonymous' };
const live = createLocalProvider({ base: new URL('/live/', location.href).href });
const refuse = async (): Promise<never> => {
  throw new ArtifactError('not_writer', 'This shared artifact is read-only.');
};

async function readOnlyDoc(): Promise<DocCapability | null> {
  const doc = await live.get('doc');
  return (
    doc && {
      ...doc,
      session: async () => ({ ...(await doc.session()), sess: null, writable: false, commentable: false, me: { id: VISITOR.id, name: VISITOR.name } }),
      call: (request) => ('member' in request && request.member.verb === 'read' ? doc.call(request) : refuse()),
      restore: refuse,
      importFile: refuse,
      exportFile: refuse,
    }
  );
}

const offered: { [K in CapabilityName]?: () => CapabilityMap[K] | null | Promise<CapabilityMap[K] | null> } = {
  artifact: () => live.get('artifact'),
  user: () => ({ me: async () => ({ ...VISITOR }) }),
  doc: readOnlyDoc,
};
const provider: CapabilityProvider = { get: (name) => offered[name]?.() ?? null };
resetBroker(() => provider);

const page = new URLSearchParams(location.search).get('page')!;
window.__OPEN_ARTIFACTS_BOOT__ = {
  id: 'art_shared',
  url: location.href,
  title: 'Shared doc',
  type: 'docs',
  typeTitle: 'Doc',
  root: '',
  page,
  pageUrl: page,
  pageKind: null,
  problem: null,
  empty: false,
  prompt: null,
  owner: null,
  agentName: 'Agent',
  userName: VISITOR.name,
  version: 'e2e',
  typeServer: { role: 'viewer' },
  snapshot: { brand: { label: 'Open Artifacts', href: '/' }, updatedAt: new Date().toISOString() },
};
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

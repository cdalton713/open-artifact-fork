/** Resolve local links through the active host. An address alone never creates a frame. */
import { create } from 'zustand';
import { NO_LINKED_ARTIFACTS, watchLinkedArtifacts, type LinkedArtifacts } from '@openartifactsai/editor-kit';
import { artifactAddressParts, isArtifactLink, isLinkKind, type BoardElement, type LinkElement, type LinkKind } from '@openartifactsai/whiteboard-core';
import type { LinkedArtifact } from '@openartifactsai/runtime';
import { localCardHost } from '../lib/card-size.ts';
import { canEditInCard } from '../lib/link-connection.ts';
import { useBoard } from '../state/board.ts';
import { maybeSession } from './session.ts';

const known = create<{ links: LinkedArtifacts }>(() => ({ links: NO_LINKED_ARTIFACTS }));

export function useLinkInfo(href: string | undefined): LinkedArtifact | undefined {
  return known((state) => href ? state.links.get(href) : undefined);
}

export function followArtifactCards(): () => void {
  const artifact = maybeSession()?.artifact;
  if (!artifact?.info) return () => {};
  let current = true;
  const watcher = watchLinkedArtifacts({
    lookup: () => artifact.info?.bind(artifact),
    publish: (links) => { if (current) known.setState({ links }); },
  });
  const read = () => watcher.links(useBoard.getState().board.content.elements.flatMap((item) =>
    item.type === 'link' && isArtifactLink(item.href) ? [item.href] : []));
  const refresh = () => { if (document.visibilityState === 'visible') watcher.cameBack(); };
  const stop = useBoard.subscribe((state, old) => {
    if (state.board.content.elements !== old.board.content.elements) read();
  });
  document.addEventListener('visibilitychange', refresh);
  read();
  return () => {
    current = false;
    stop();
    known.setState({ links: NO_LINKED_ARTIFACTS });
    document.removeEventListener('visibilitychange', refresh);
  };
}

const kinds: Readonly<Record<string, LinkKind>> = { data: 'dashboard', docs: 'doc', sheets: 'sheet' };
export function linkedKind(type: string): LinkKind | undefined {
  return isLinkKind(type) ? type : Object.hasOwn(kinds, type) ? kinds[type] : undefined;
}

/** Metadata only changes the visible copy of a card. Unknown types have a generic face. */
export function linkFaceFor(link: LinkElement, info?: { title?: string; type?: string | null }): LinkElement {
  if (info === undefined) return link;
  const { kind: _, ...copy } = link;
  const kind = linkedKind(info.type ?? '');
  if (info.title) copy.title = info.title;
  return kind ? { ...copy, kind } : copy;
}

export function visibleLinkFaces(elements: readonly BoardElement[]): BoardElement[] {
  const { links } = known.getState();
  return elements.map(item => item.type === 'link' ? linkFaceFor(item, links.get(item.href)) : item);
}

interface HostFrame {
  origin: string;
  artifactId?: string | null;
}

/**
 * The address a card's page is shown at, or none when it stays a card. `inside`: another artifact shows this board, whose
 * own cards then stay cards, so two boards with a card of each other never show one another without end.
 */
export function cardSource(item: LinkElement, info: LinkedArtifact | undefined, host: HostFrame | null | undefined, canEdit: boolean, inside: boolean, fit = false): { url: string; page: string; editing: boolean } | undefined {
  const address = artifactAddressParts(item.href);
  if (!host || inside || !address || !info || item.look || host.artifactId === address.artifact) return;
  // Only known document editors and plain pages with a local host view can appear in a card.
  if (!['slides', 'sheets', 'docs', 'data', 'design', 'motion', 'whiteboard', 'page'].includes(info.type)) return;
  const editing = canEdit && item.preview?.editable === true && canEditInCard(info.type, address.place);
  try {
    const url = new URL('/a/' + encodeURIComponent(address.artifact), host.origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== host.origin) return;
    const page = new URL(url);
    page.hash = address.place ?? '';
    url.searchParams.set('ask', '0');
    url.searchParams.set('toolbar', '0');
    if (fit && canEdit && info.type === 'page' && localCardHost(url)) {
      url.searchParams.set('open_artifacts_card_fit', '1');
    }
    // A page keeps what people enter in it with their own access to it: there is no editor to hold back.
    url.searchParams.set('open_artifacts_card', editing || info.type === 'page' ? 'edit' : 'read');
    url.hash = address.place || (!editing && ['slides', 'data'].includes(info.type) ? '#view-inline' : '');
    return { url: url.href, page: page.href, editing };
  } catch {
    return;
  }
}

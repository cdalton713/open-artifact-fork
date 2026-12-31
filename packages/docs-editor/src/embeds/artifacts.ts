/** What the host tells of the artifacts the text links to, and the pages that show them here. */
import { type ArtifactLink, artifactLink } from '@openartifactsai/docs-core';
import { editorInCard, type LinkedArtifacts, NO_LINKED_ARTIFACTS, watchLinkedArtifacts } from '@openartifactsai/editor-kit';
import { type LinkedFrame, linkedFrame } from '@openartifactsai/editor-kit/linked-frame';
import { artifactUrl } from '@openartifactsai/protocol';
import type { Node as PMNode } from 'prosemirror-model';
import { create } from 'zustand';
import { maybeSession } from '../app/session.ts';
import { type LinkParagraph, linkParagraphs } from './live-paragraph.ts';

interface Linked {
  known: LinkedArtifacts;
  /** Asked about, with no answer yet. */
  waiting: ReadonlySet<string>;
}

const useLinked = create<Linked>(() => ({ known: NO_LINKED_ARTIFACTS, waiting: new Set() }));

/** An artifact the host tells nothing of for this long shows as a link. */
const ANSWER_MS = 4000;

/** The links on the page, by the text they are in. */
const asked = new Map<object, string[]>();
let watcher: ReturnType<typeof watchLinkedArtifacts> | undefined;

/** Where the pages of artifacts are, for a page that can show them; undefined in a page opened by itself. */
export const pagesOrigin = (): string | undefined => maybeSession()?.shell?.origin;

/** The page of the artifact a link names, at the place it names; null for any other link, or with no such pages here. */
export function artifactPage(href: string): string | null {
  const origin = pagesOrigin();
  const link = origin && artifactLink(href, origin);
  return link ? `${origin}/a/${link.id}${link.hash}` : null;
}

const read = new WeakMap<PMNode, readonly LinkParagraph[]>();

/** The paragraphs of a text that hold one link to an artifact. */
export function artifactLines(doc: PMNode): readonly LinkParagraph[] {
  const lines = read.get(doc) ?? linkParagraphs(doc, pagesOrigin());
  read.set(doc, lines);
  return lines;
}

function follow(): typeof watcher {
  const artifact = maybeSession()?.artifact;
  if (watcher || !artifact?.info || !pagesOrigin()) return watcher;
  watcher = watchLinkedArtifacts({
    lookup: () => artifact.info?.bind(artifact),
    publish: known => useLinked.setState({ known, waiting: new Set() }),
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') watcher!.cameBack();
  });
  for (const press of ['pointerdown', 'keydown'] as const) window.addEventListener(press, () => watcher!.pressed(), true);
  return watcher;
}

/** Asks what the artifacts `text` links to are; an empty list once it is gone. */
export function askAbout(text: object, links: readonly ArtifactLink[]): void {
  if (!follow()) return;
  if (links.length) asked.set(text, links.map(({ id }) => artifactUrl(id)));
  else asked.delete(text);
  const all = [...asked.values()].flat();
  const { known, waiting } = useLinked.getState();
  const fresh = all.filter(link => !known.has(link) && !waiting.has(link));
  watcher!.links(all);
  if (!fresh.length) return;
  useLinked.setState({ waiting: new Set([...waiting, ...fresh]) });
  setTimeout(() => {
    const { waiting: still } = useLinked.getState();
    if (fresh.some(link => still.has(link))) useLinked.setState({ waiting: new Set([...still].filter(link => !fresh.includes(link))) });
  }, ANSWER_MS);
}

export interface ShownArtifact extends LinkedFrame {
  frame: string;
  title: string;
}

/**
 * How the artifact a link names shows in the page; `null` when it only opens (not found, this doc itself, a kind with
 * no such page, or this doc shows inside another artifact), `undefined` while the host has not said what it is.
 */
export function shownArtifact(link: ArtifactLink, editable: boolean): ShownArtifact | null | undefined {
  const origin = pagesOrigin();
  if (!origin || editorInCard()) return null;
  const { known, waiting } = useLinked.getState();
  const info = known.get(artifactUrl(link.id));
  if (!info) return waiting.has(artifactUrl(link.id)) ? undefined : null;
  const self = maybeSession()?.shell?.artifactId ?? '';
  const page = linkedFrame(link, { origin, self, nested: false, editable, pages: true }, info.type, editable);
  return page?.frame ? { ...page, frame: page.frame, title: info.title } : null;
}

export const onArtifactsTold = (heard: () => void): (() => void) => useLinked.subscribe(heard);

import { uiText } from '../i18n/locale.ts';
import { create } from 'zustand';
import { announce, NO_LINKED_ARTIFACTS, watchLinkedArtifacts, type ArtifactPickerSource, type LinkedArtifacts } from '@openartifactsai/editor-kit';
import {
  cardLink, isLocked, nodeAt, pinNode, updateNodeAt, walkNodes, type ArtifactCard, type BoxNode, type NodePath, type Rect, type Slide, type SlideNode,
} from '@openartifactsai/slides-core';
import type { LinkedArtifact } from '@openartifactsai/runtime';
import { toast } from '@openartifactsai/ui';
import { CARD_SIZE, cardFace, toneOn } from '../lib/card-face.ts';
import { awaitsContent, placeFrame, wholeSlide, type CardPlace } from '../lib/card-place.ts';
import { bareAddress, cardDestination, isCard, liveLook, previewAllowed, setCardMode, showsLive, type CardHost, type CardNode, type LiveLook } from '../lib/cards.ts';
import { editorInCard } from '../lib/inline-view.ts';
import { slideBeside } from '../lib/whole-slide.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { fitWhenTold, slideObjects } from './card-fit.ts';
import { addSlide, canChange, centeredRect, changeSlide, currentSlide, editableEntry, insertPinned } from './commands.ts';
import { freeRect } from './free-place.ts';
import { maybeSession } from './session.ts';

/** What the host told of the linked artifacts, by their addresses without a place. */
const useLinkedCards = create<{ known: LinkedArtifacts }>(() => ({ known: NO_LINKED_ARTIFACTS }));

/** The artifact a link leads to, as far as the host has told. */
export const cardInfo = (href: string): LinkedArtifact | undefined => useLinkedCards.getState().known.get(bareAddress(href));
export const useCardInfo = (href: string | undefined): LinkedArtifact | undefined =>
  useLinkedCards(s => (href === undefined ? undefined : s.known.get(bareAddress(href))));

export function cardHost(presenting = false): CardHost | undefined {
  const host = maybeSession();
  if (!host?.shell) return;
  return {
    origin: host.shell.origin, self: host.shell.artifactId ?? host.artifact.id,
    nested: editorInCard(), editable: host.canEdit && !presenting && !useDeck.getState().readOnly,
  };
}

export function followCards(): void {
  watchInput();
  const host = maybeSession();
  if (!host?.artifact.info || !host.shell) return;
  const watcher = watchLinkedArtifacts({
    lookup: () => host.artifact.info?.bind(host.artifact),
    publish: known => useLinkedCards.setState({ known }),
  });
  const refs = new Map<string, string[]>();
  const read = (id: string) => {
    const slide = useDeck.getState().slides[id]?.slide;
    if (!slide) { refs.delete(id); return; }
    const links: string[] = [];
    walkNodes(slide, node => {
      if (isCard(node)) links.push(bareAddress(node.artifact.href));
    });
    if (links.length) refs.set(id, links);
    else refs.delete(id);
  };
  const publish = () => watcher.links([...refs.values()].flat());
  Object.keys(useDeck.getState().slides).forEach(read);
  publish();
  useDeck.subscribe((state, previous) => {
    if (state.slides === previous.slides) return;
    for (const id of new Set([...refs.keys(), ...Object.keys(state.slides)])) {
      if (state.slides[id]?.slide !== previous.slides[id]?.slide) read(id);
    }
    publish();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') watcher.cameBack();
  });
  for (const press of ['pointerdown', 'keydown'] as const) window.addEventListener(press, () => watcher.pressed(), true);
}

/** Re-check the target and its permissions on click. The page may have changed since paste. */
export function displayCard(id: string, path: NodePath, expected: BoxNode, mode?: ArtifactCard['live'], size?: LiveLook['size']): void {
  const slide = editableEntry(id)?.slide;
  const card = expected.artifact;
  if (!slide || !card || nodeAt(slide, path) !== expected || isLocked(slide, path)) return;
  if (mode && (!previewAllowed(slide) || !cardDestination(card, cardHost(), cardInfo(card.href))?.frame)) return;
  changeSlide(id, uiText('Change link display'), s => updateNodeAt(s, path, () => setCardMode(expected, mode, size)));
}

/** How each frame turned into a card was shown, until the page is closed. */
const looks = new Map<string, LiveLook>();

/** Shows a live card as a card, and a card live: as it was before, or for the first time to view only. */
export function switchCardDisplay(id: string, path: NodePath, card: CardNode): void {
  const key = [id, card.id ?? path.join('.'), bareAddress(card.artifact.href)].join(' ');
  const shown = liveLook(card);
  if (shown) {
    looks.set(key, shown);
    displayCard(id, path, card);
  } else {
    const before = looks.get(key);
    displayCard(id, path, card, before?.live ?? 'read', before?.size);
  }
}

export function pastedCardAddress(text: string): string | undefined {
  const host = cardHost();
  const link = cardLink(text, host?.origin);
  if (!link || link.id === host?.self) return;
  return link.href;
}

/** Whether artifacts can be shown live on a slide here. */
export function canEmbedArtifacts(): boolean {
  const host = maybeSession();
  return Boolean(host?.shell && host.artifact.info && !editorInCard());
}

/** Where the artifact picker looks: the reader's artifacts as the host lists them, never this deck. */
export function artifactSource(): ArtifactPickerSource {
  const artifact = maybeSession()?.artifact;
  const host = cardHost();
  return {
    ...(artifact?.search ? { search: (query, cursor) => artifact.search!(query, cursor === undefined ? undefined : { cursor }) } : {}),
    linkIn: text => cardLink(text, host?.origin)?.href,
    offers: href => cardLink(href)?.id !== host?.self,
  };
}

const liveCard = (href: string, shape: 'frame' | 'slide', on: Slide | null): BoxNode => {
  const card = cardFace(href, shape, toneOn(on?.style.background));
  return { ...card, artifact: { href, live: 'read' } };
};
const linkCard = (href: string, on: Slide | null, rect: Rect = centeredRect(CARD_SIZE.w, CARD_SIZE.h)) => pinNode(cardFace(href, 'row', toneOn(on?.style.background)), rect);

/** False for an artifact of a kind that can only be linked to. */
const mayShowLive = (href: string, type?: string): boolean => showsLive(type ?? cardInfo(href)?.type);

/** How long the host may take to tell the type of an artifact it was not asked about before. */
const TYPE_WAIT_MS = 30_000;

/**
 * For an artifact put on live by the last undo step before its type was known: when it proves to be of a kind that can
 * only be linked to, a link takes its place in that step, unless something else was done since.
 */
function linkIfOnlyThat(slideId: string, href: string): void {
  const step = useDeck.getState().undo.at(-1);
  const change = step?.slides[slideId];
  if (!change || cardInfo(href)) return;
  const stop = useLinkedCards.subscribe(() => {
    const type = cardInfo(href)?.type;
    if (type === undefined) return;
    clearTimeout(end);
    stop();
    const { undo, redo } = useDeck.getState();
    if (showsLive(type) || undo.at(-1) !== step || redo.length) return;
    const relinked = changeSlide(slideId, step.label, slide => {
      if (slide !== change.after) return null;
      const under = change.before ?? { ...slide, children: [] };
      return { ...under, children: [...under.children, linkCard(href, under)] };
    }, { into: step });
    if (relinked) announce(uiText('Artifact link added'));
  });
  const end = setTimeout(stop, TYPE_WAIT_MS);
}

type InsertedBy = 'pointer' | 'keyboard';

/**
 * Puts an artifact on the current slide as one step: live, over the whole of a slide with nothing on it, else in a
 * frame clear of what is there; or as a link, where it can only be that.
 */
function putOnSlide(href: string, { label, live, by }: { label: string; live: boolean; by: InsertedBy }): void {
  const id = useView.getState().current;
  if (!id || !canChange()) return;
  const slide = editableEntry(id)?.slide;
  if (!slide) {
    toast.add({ title: uiText('That slide can\u2019t be edited right now. Nothing changed.') });
    return;
  }
  if (!live) {
    if (insertPinned(label, [linkCard(href, slide, freeRect(CARD_SIZE))], { slideId: id }).length) announce(uiText('Artifact link added'));
    return;
  }
  const whole = awaitsContent(slide);
  const { rect, moved }: CardPlace = whole ? { rect: wholeSlide() } : placeFrame(slideObjects(slide));
  const paths = insertPinned(label, [pinNode(liveCard(href, whole ? 'slide' : 'frame', slide), rect)], {
    slideId: id,
    select: whole || by === 'keyboard',
    ...(moved ? { prepare: now => updateNodeAt(now, moved.path, node => pinNode(node, moved.rect, false)) } : {}),
  });
  if (!paths.length) return;
  if (!whole && by === 'pointer') useView.getState().select([]);
  announce(uiText('Live artifact added'));
  linkIfOnlyThat(id, href);
  if (!whole) fitWhenTold(id, moved ? [...paths, moved.path] : paths);
}

/** Adds a slide with the artifact and nothing else, on the current slide's background. */
export function addArtifactSlide(href: string, type?: string): void {
  const live = mayShowLive(href, type);
  const beside = currentSlide();
  const id = addSlide(slideBeside(beside, 'artifact', [live ? pinNode(liveCard(href, 'slide', beside), wholeSlide()) : linkCard(href, beside)]));
  if (!id) return;
  useView.getState().select([[0]]);
  announce(live ? uiText('Live artifact added') : uiText('Artifact link added'));
  if (live) linkIfOnlyThat(id, href);
}

/** Puts an artifact picked from the Media menu on the current slide. */
export function insertArtifact(href: string, by: InsertedBy, type?: string): void {
  putOnSlide(href, { label: uiText('Insert artifact'), live: mayShowLive(href, type), by });
}

/** Whether the person last used the pointer. A chord says nothing: it is how a link is pasted. */
let pointed = false;
export const lastPointed = (): boolean => pointed;

function watchInput(): void {
  document.addEventListener('pointerdown', () => { pointed = true; }, true);
  document.addEventListener('keydown', event => { if (!event.ctrlKey && !event.metaKey) pointed = false; }, true);
}

/** What a link pasted over the selection becomes: the artifact shown live where it can be, else a link to it. */
export function pastedCard(href: string): SlideNode {
  const slide = currentSlide();
  return canEmbedArtifacts() && mayShowLive(href) ? liveCard(href, 'frame', slide) : linkCard(href, slide);
}

/** Pastes a link to an artifact; from the slide list (`inList`), beside a slide with content, as a slide of its own. */
export function pasteCard(href: string, inList: boolean): void {
  const slide = currentSlide();
  const live = canEmbedArtifacts() && mayShowLive(href);
  if (live && inList && slide && !awaitsContent(slide)) addArtifactSlide(href);
  else putOnSlide(href, { label: uiText('Paste link'), live, by: pointed && !inList ? 'pointer' : 'keyboard' });
}

/**
 * Live artifacts in what leaves the editor. A download or a print can't run an artifact, so each live card becomes a
 * picture of its artifact as it looks now, over the words of its cover; without a picture the cover stays, under the
 * name the artifact has now.
 */

import {
  nodeText, patchStyle, updateNodeAt, walkNodes,
  type ImageNode, type NodePath, type Slide, type SlideNode, type TextNode,
} from '@openartifactsai/slides-core';
import { faceWords, namedFace } from './card-face.ts';
import { cardAt, cardRect, coversSlide, isCard, previewAllowed, type CardNode } from './cards.ts';

/** A picture to take: an artifact, at the place its link names, in a frame of this size. */
export interface PictureAsk {
  key: string;
  href: string;
  width: number;
  height: number;
}

/** What is known of the artifact a card shows. */
export interface ShownArtifact {
  title: string;
  /** Where the original opens. */
  opens: string;
}

/** The longest title a cover takes, in characters. */
const TITLE_MAX = 60;
const RADIUS = '24px';

export function shortTitle(title: string): string {
  const characters = [...title];
  return characters.length > TITLE_MAX ? `${characters.slice(0, TITLE_MAX - 1).join('')}\u2026` : title;
}

const edge = (node: CardNode): number => Number(/^([\d.]+)px /.exec(node.style.border ?? '')?.[1] ?? 0);

function askFor(node: CardNode): PictureAsk | undefined {
  const rect = cardRect(node);
  if (!rect) return undefined;
  const [width, height] = [rect.w, rect.h].map((side) => Math.round(side - 2 * edge(node))) as [number, number];
  if (width < 1 || height < 1) return undefined;
  const { href } = node.artifact;
  return { key: `${width}x${height} ${href}`, href, width, height };
}

/** The live cards of a slide a picture can stand for: objects of their own, and no whole slide with a page embedded on it. */
function picturedCards(slide: Slide): { path: NodePath; node: CardNode; ask: PictureAsk }[] {
  return slide.children.flatMap((_, i) => {
    const node = cardAt(slide, [i]);
    if (!node?.artifact.live || (coversSlide(node) && !previewAllowed(slide))) return [];
    const ask = askFor(node);
    return ask ? [{ path: [i], node, ask }] : [];
  });
}

/** The pictures these slides need, each once. `shows` tells whether an artifact can be shown live here. */
export function pictureAsks(slides: readonly Slide[], shows: (node: CardNode) => boolean): PictureAsk[] {
  const asks = new Map<string, PictureAsk>();
  for (const slide of slides) {
    for (const { node, ask } of picturedCards(slide)) if (shows(node)) asks.set(ask.key, ask);
  }
  return [...asks.values()];
}

const unseen = ({ style }: SlideNode): boolean => style.display === 'none' || Number(style.opacity ?? 1) === 0;

const hasLetters = (node: SlideNode): boolean => /\p{L}/u.test(nodeText(node));

function hasHeading(nodes: readonly SlideNode[]): boolean {
  return nodes.some((node) => !unseen(node) && (
    node.kind === 'text' ? node.tag !== 'p' && hasLetters(node)
    : node.kind === 'textbox' ? hasHeading(node.blocks)
    : node.kind === 'box' && !(isCard(node) && node.artifact.live) && hasHeading(node.children)));
}

function textsIn(node: SlideNode): TextNode[] {
  if (unseen(node) || isCard(node)) return [];
  if (node.kind === 'box') return node.children.flatMap(textsIn);
  if (node.kind === 'textbox') return node.blocks.flatMap(textsIn);
  if (node.kind === 'text') return [node];
  const text = node.kind === 'list' || node.kind === 'shape' ? nodeText(node) : '';
  return text ? [{ kind: 'text', tag: 'p', style: {}, runs: [{ text }] }] : [];
}

/** The words of a cover, there to be read aloud and searched but not seen. */
function hiddenWords(cover: CardNode, headed: boolean): SlideNode {
  const { padding } = cover.style;
  return {
    kind: 'box',
    style: {
      position: 'absolute', left: '0px', top: '0px', width: '100%', height: '100%', overflow: 'hidden',
      ...(padding ? { padding } : {}),
    },
    children: (faceWords(cover) ?? cover.children.flatMap(textsIn)).map(({ tag, style, runs }) => ({
      kind: 'text',
      tag: headed ? 'p' : tag,
      style: patchStyle({}, { 'font-family': style['font-family'], 'font-size': style['font-size'], color: 'transparent' }),
      runs: [{ text: runs.map((run) => run.text).join('') }],
    })),
  };
}

function pictureCard(cover: CardNode, slide: Slide, src: string, { title, opens }: ShownArtifact): SlideNode {
  const { artifact, ...box } = cover;
  const whole = coversSlide(cover);
  const radius = whole ? undefined : RADIUS;
  const picture: ImageNode = {
    kind: 'image',
    src,
    alt: title,
    style: patchStyle(
      { position: 'absolute', left: '0px', top: '0px', width: '100%', height: '100%', 'object-fit': 'cover' },
      { 'border-radius': radius },
    ),
    ...(whole ? {} : { link: opens }),
  };
  return { ...box, style: patchStyle(box.style, { 'border-radius': radius }), children: [hiddenWords(cover, hasHeading(slide.children)), picture] };
}

/**
 * The slide with its live cards as they leave the editor: a picture where `pictures` has one, else the cover. `known`
 * tells of the artifact a card shows; a card nobody knows anything of stays as it is.
 */
export function withPictures(slide: Slide, pictures: ReadonlyMap<string, string>, known: (node: CardNode) => ShownArtifact | undefined): Slide {
  const drawn = new Map(picturedCards(slide).map(({ path, ask }) => [path[0], pictures.get(ask.key)]));
  const live: { path: NodePath; node: CardNode; shown: ShownArtifact }[] = [];
  walkNodes(slide, (node, path) => {
    if (!isCard(node)) return;
    const shown = node.artifact.live && known(node);
    if (shown) live.push({ path, node, shown });
    return false;
  });
  return live.reduce((next, { path, node, shown }) => {
    const cover: CardNode = { ...namedFace(node, shortTitle(shown.title)), artifact: node.artifact };
    const src = path.length === 1 ? drawn.get(path[0]) : undefined;
    return updateNodeAt(next, path, () => (src ? pictureCard(cover, slide, src, shown) : cover));
  }, slide);
}

/** Takes one picture in the milliseconds there are left, as an address it can be drawn from. */
export type TakePicture = (ask: PictureAsk, timeoutMs: number, signal: AbortSignal) => Promise<string>;

export interface GatherOptions {
  atOnce: number;
  withinMs: number;
  signal?: AbortSignal;
}

/** The pictures that could be taken in the time there is, by the keys of `asks`. One that fails is left out. */
export async function gatherPictures(asks: readonly PictureAsk[], take: TakePicture, { atOnce, withinMs, signal }: GatherOptions): Promise<Map<string, string>> {
  const taken = new Map<string, string>();
  if (!asks.length || signal?.aborted) return taken;
  const over = new AbortController();
  const until = Date.now() + withinMs;
  const end = (): void => over.abort();
  const timer = setTimeout(end, withinMs);
  signal?.addEventListener('abort', end, { once: true });
  const waiting = [...asks];
  const work = async (): Promise<void> => {
    for (let ask = waiting.shift(); ask && !over.signal.aborted; ask = waiting.shift()) {
      const picture = await take(ask, until - Date.now(), over.signal).catch(() => undefined);
      if (picture && !over.signal.aborted) taken.set(ask.key, picture);
    }
  };
  try {
    await Promise.race([
      Promise.all(Array.from({ length: Math.min(atOnce, asks.length) }, work)),
      new Promise<void>((done) => over.signal.addEventListener('abort', () => done(), { once: true })),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', end);
    end();
  }
  return taken;
}

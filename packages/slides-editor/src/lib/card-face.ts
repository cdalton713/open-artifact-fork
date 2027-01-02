/**
 * The content an artifact card keeps in the file: an icon tile and two lines, shown wherever the artifact itself is not
 * (a link, an export, a show without the host). It is a wide row, or the cover of a live frame or of a whole slide.
 */

import {
  cardLink, contrastRatio, isLocked, normalizeRuns, patchStyle, toRgba, updateNodeAt, walkNodes,
  type BoxNode, type IconNode, type NodePath, type Slide, type SlideNode, type StylePatch, type TextNode,
} from '@openartifactsai/slides-core';

export type CardShape = 'row' | 'frame' | 'slide';
export type CardTone = 'light' | 'dark';

/** The title of a card nobody has named. */
const PLACEHOLDER = 'Artifact';

/** A card shown as a link. */
export const CARD_SIZE = { w: 640, h: 112 };

export interface CardColors {
  /** The card's own ground and edge; a whole slide's cover has neither. */
  fill?: string;
  edge?: string;
  tile: string;
  icon: string;
  title: string;
  detail: string;
}

const COLORS: Record<CardTone, Required<CardColors>> = {
  light: { fill: '#ffffff', edge: '#e3e1d8', tile: '#f0eee6', icon: '#5e5d59', title: '#141413', detail: '#5e5d59' },
  dark: { fill: '#262624', edge: '#3d3d3a', tile: '#3d3d3a', icon: '#c2c0b6', title: '#faf9f5', detail: '#c2c0b6' },
};

interface Face {
  box: BoxNode;
  tile: BoxNode;
  icon: IconNode;
  words: BoxNode;
  title: TextNode;
  detail: TextNode;
  arrow?: TextNode;
}

type Layout = Record<'box' | 'tile' | 'icon' | 'words' | 'title' | 'detail', StylePatch>;

const square = (side: number, radius?: number): StylePatch => ({
  width: `${side}px`,
  height: `${side}px`,
  ...(radius ? { 'border-radius': `${radius}px` } : {}),
});
const type = (size: number, weight: string, align?: 'center'): StylePatch => ({
  'font-size': `${size}px`, 'font-weight': weight, 'line-height': '1.25', 'text-align': align,
});
const TILE: StylePatch = { display: 'flex', 'flex-direction': 'row', 'align-items': 'center', 'justify-content': 'center', 'flex-shrink': '0' };
const STACKED: StylePatch = { 'flex-direction': 'column', 'align-items': 'center', 'justify-content': 'center' };
const ROUNDED: StylePatch = { padding: '18px 22px 18px 18px', 'border-radius': '24px' };

const LAYOUTS: Record<CardShape, Layout> = {
  row: {
    box: { ...ROUNDED, 'flex-direction': 'row', 'align-items': 'center', 'justify-content': undefined, gap: '20px' },
    tile: { ...TILE, ...square(72, 20) },
    icon: square(44),
    words: { flex: '1', 'min-width': '0', width: undefined, gap: '2px' },
    title: type(28, '600'),
    detail: type(24, '400'),
  },
  frame: {
    box: { ...ROUNDED, ...STACKED, gap: '24px' },
    tile: { ...TILE, ...square(112, 28) },
    icon: square(64),
    words: { flex: undefined, 'min-width': undefined, width: '100%', gap: '2px' },
    title: type(40, '600', 'center'),
    detail: type(26, '400', 'center'),
  },
  slide: {
    box: { ...STACKED, padding: '128px', 'border-radius': undefined, gap: '48px' },
    tile: { ...TILE, ...square(200, 48) },
    icon: square(112),
    words: { flex: undefined, 'min-width': undefined, width: '100%', gap: '16px' },
    title: type(72, '600', 'center'),
    detail: type(32, '400', 'center'),
  },
};

const styled = <T extends SlideNode>(node: T, patch: StylePatch): T => ({ ...node, style: patchStyle(node.style, patch) });
const line = (text: string): TextNode => ({ kind: 'text', tag: 'p', style: {}, runs: [{ text }] });

/** The parts of a card still built as this file builds it; null once a person has rearranged it. */
function faceOf(node: SlideNode): Face | null {
  if (node.kind !== 'box' || !node.artifact) return null;
  const [tile, words, arrow, ...more] = node.children;
  if (tile?.kind !== 'box' || words?.kind !== 'box' || more.length || (arrow && arrow.kind !== 'text')) return null;
  const icon = tile.children[0];
  const [title, detail] = words.children;
  if (icon?.kind !== 'icon' || tile.children.length !== 1) return null;
  if (title?.kind !== 'text' || detail?.kind !== 'text' || words.children.length !== 2) return null;
  return { box: node, tile, icon, words, title, detail, ...(arrow ? { arrow } : {}) };
}

/** Whether a card is still built as this file builds it. */
export const isStandardFace = (node: SlideNode): boolean => faceOf(node) !== null;

/** Where the title of a card that is still built as this file builds it sits in it. */
export const FACE_TITLE: NodePath = [1, 0];

const whole = ({ box, tile, icon, words, title, detail, arrow }: Face): BoxNode => ({
  ...box,
  children: [{ ...tile, children: [icon] }, { ...words, children: [title, detail] }, ...(arrow ? [arrow] : [])],
});

const edgeColor = (box: BoxNode): string | undefined => /^2px solid (.+)$/.exec(box.style.border ?? '')?.[1];

function colorsOf(face: Face): Partial<CardColors> {
  return {
    fill: face.box.style.background,
    edge: edgeColor(face.box),
    tile: face.tile.style.background,
    icon: face.icon.style.color,
    title: face.title.style.color,
    detail: face.detail.style.color,
  };
}

function paint(face: Face, colors: CardColors): Face {
  return {
    box: styled(face.box, { background: colors.fill, border: colors.edge && `2px solid ${colors.edge}` }),
    tile: styled(face.tile, { background: colors.tile }),
    icon: styled(face.icon, { color: colors.icon }),
    words: face.words,
    title: styled(face.title, { color: colors.title }),
    detail: styled(face.detail, { color: colors.detail }),
    ...(face.arrow ? { arrow: styled(face.arrow, { color: colors.detail }) } : {}),
  };
}

function lay(face: Face, shape: CardShape): Face {
  const look = LAYOUTS[shape];
  const arrow = styled(line('\u2197\ufe0e'), { 'font-size': '32px', 'font-weight': '400', 'line-height': '1.25', 'flex-shrink': '0' });
  return {
    box: styled(face.box, { display: 'flex', ...look.box }),
    tile: styled(face.tile, look.tile),
    icon: styled(face.icon, look.icon),
    words: styled(face.words, { display: 'flex', 'flex-direction': 'column', ...look.words }),
    title: styled({ ...face.title, tag: shape === 'slide' ? 'h2' : 'p' }, look.title),
    detail: styled(face.detail, look.detail),
    ...(shape === 'row' ? { arrow } : {}),
  };
}

const plain = (tone: CardTone, shape: CardShape): CardColors =>
  shape === 'slide' ? { ...COLORS[tone], fill: undefined, edge: undefined } : COLORS[tone];

/** The tone still as it was put on, if no colour was changed since. */
function toneOf(face: Face): CardTone | undefined {
  const colors = colorsOf(face);
  const cover = colors.fill === undefined && colors.edge === undefined;
  return (['light', 'dark'] as const).find((tone) => {
    const own = plain(tone, cover ? 'slide' : 'row');
    if (face.arrow && face.arrow.style.color !== own.detail) return false;
    return (Object.keys(COLORS[tone]) as Array<keyof CardColors>).every((part) => colors[part] === own[part]);
  });
}

/** What reads on a slide with this background; a picture alone counts as light. */
export function toneOn(background: string | undefined): CardTone {
  const color = /#[0-9a-f]{3,8}\b|(?:rgb|hsl)a?\([^()]*\)|^[a-z]+$/i.exec(background ?? '');
  const ground = color && toRgba(color[0]);
  if (!ground || ground.a === 0) return 'light';
  const against = (hex: string): number => contrastRatio(toRgba(hex)!, { ...ground, a: 1 });
  return against('#ffffff') > against('#000000') ? 'dark' : 'light';
}

/** An address as a card shows it: no scheme, and its middle left out when it is long. */
export function shortAddress(href: string): string {
  const link = cardLink(href);
  const text = link ? link.id + link.hash : href.replace(/^[a-z-]+:\/\//i, '').replace(/[?#].*$/, '');
  return text.length > 36 ? `${text.slice(0, 27)}\u2026${text.slice(-8)}` : text;
}

/** The content of a card to `href`. Anyone who opens the deck can read it, so it never names the artifact. */
export function cardFace(href: string, shape: CardShape, tone: CardTone): BoxNode {
  const empty: BoxNode = { kind: 'box', style: {}, children: [] };
  const face: Face = {
    box: { ...empty, group: true, artifact: { href } },
    tile: empty,
    icon: { kind: 'icon', name: 'Link', style: {} },
    words: empty,
    title: line(PLACEHOLDER),
    detail: line(shortAddress(href)),
  };
  return whole(paint(lay(face, shape), plain(tone, shape)));
}

/** The card laid out as `shape`, with its words and the colours it has. A card a person rearranged stays as it is. */
export function reshapeCard(node: BoxNode, shape: CardShape): BoxNode {
  const face = faceOf(node);
  if (!face) return node;
  const kept = colorsOf(face);
  const base = plain(kept.title === COLORS.dark.title ? 'dark' : 'light', shape);
  const own = (part: 'tile' | 'icon' | 'title' | 'detail'): string => kept[part] ?? base[part];
  const ground = shape === 'slide' ? {} : { fill: kept.fill ?? base.fill, edge: kept.edge ?? base.edge };
  return whole(paint(lay(face, shape), { ...ground, tile: own('tile'), icon: own('icon'), title: own('title'), detail: own('detail') }));
}

/** The colours a card's row is drawn with on the stage, where the host has told what it links to. */
export function rowColors(node: BoxNode): Partial<CardColors> {
  const face = faceOf(node);
  return face ? colorsOf(face) : {};
}

/** One line of plain words, all of it looking the same. */
function wordsOfLine(node: TextNode): string | undefined {
  const [words, ...more] = normalizeRuns(node.runs);
  return words && !more.length && !words.text.includes('\n') ? words.text : undefined;
}

const reworded = (node: TextNode, text: string): TextNode => ({ ...node, runs: normalizeRuns(node.runs).map((run) => ({ ...run, text })) });

const wears = (node: SlideNode, look: StylePatch): boolean =>
  (Object.keys(look) as Array<keyof StylePatch>).every((property) => node.style[property] === look[property]);

/** A card with what is known of its artifact now. */
export interface LiveFace {
  node: BoxNode;
  /** Nobody has changed the row, so it may be drawn as the row it was made as. */
  untouched: boolean;
}

/**
 * The card naming its artifact and saying what kind it is, on each line that still reads as the card was made; a line
 * someone wrote or gave a look of its own stays theirs. A card a person rearranged stays as it is.
 */
export function liveFace(node: BoxNode, title: string, kind: string): LiveFace {
  const face = faceOf(node);
  if (!face?.box.artifact) return { node, untouched: false };
  const named = wordsOfLine(face.title) === PLACEHOLDER;
  const addressed = wordsOfLine(face.detail) === shortAddress(face.box.artifact.href) && !face.detail.runs[0]?.marks?.href;
  const plainWords = !face.title.runs[0]?.marks && !face.detail.runs[0]?.marks;
  const parts = Object.keys(LAYOUTS.row) as Array<keyof Layout>;
  return {
    node: whole({ ...face, ...(named ? { title: reworded(face.title, title) } : {}), ...(addressed ? { detail: reworded(face.detail, kind) } : {}) }),
    untouched: named && addressed && plainWords && parts.every((part) => wears(face[part], LAYOUTS.row[part])),
  };
}

/** The card naming its artifact where its title still reads as the card was made; every other line stays as it is. */
export function namedFace(node: BoxNode, title: string): BoxNode {
  const face = faceOf(node);
  return face && title && wordsOfLine(face.title) === PLACEHOLDER ? whole({ ...face, title: reworded(face.title, title) }) : node;
}

/** What a card says besides where it leads; null once a person has rearranged it. */
export function faceWords(node: BoxNode): TextNode[] | null {
  const face = faceOf(node);
  if (!face?.box.artifact) return null;
  return wordsOfLine(face.detail) === shortAddress(face.box.artifact.href) ? [face.title] : [face.title, face.detail];
}

/** The slide after its background changed: cards still in the other tone's colours change with it. */
export function followBackground(before: Slide, after: Slide): Slide {
  if (before.style.background === after.style.background) return after;
  const tone = toneOn(after.style.background);
  const stale: NodePath[] = [];
  walkNodes(after, (node, path) => {
    const face = faceOf(node);
    if (!face || isLocked(after, path)) return;
    const worn = toneOf(face);
    if (worn && worn !== tone) stale.push(path);
  });
  return stale.reduce((slide, path) => updateNodeAt(slide, path, (node) => {
    const face = faceOf(node)!;
    return whole(paint(face, plain(tone, face.box.style.background === undefined ? 'slide' : 'row')));
  }), after);
}

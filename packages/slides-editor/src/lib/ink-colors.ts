/** The color words and objects take when they are added: one the deck already uses that shows on what lies under it. */

import {
  composite, contrastRatio, isPinned, matchTextStyle, parseBackground, pinnedRectOf, rgbaToHex, SLIDE_HEIGHT, SLIDE_WIDTH, toRgba, walkNodes,
  type NodePath, type Rect, type Rgba, type Slide, type SlideNode, type StyleMap, type TextStyleId,
} from '@openartifactsai/slides-core';
import { intersects } from '../components/stage/geometry.ts';
import { hexOf } from '../services/theme/color.ts';
import { mapSlideColors } from '../services/theme/walk.ts';
import { bareWords, defaultInk, flatGround, holdsCover } from './source-look.ts';

/** Contrast a shape needs against what lies under it. */
const SHAPE_CONTRAST = 1.6;
/** Contrast words need against the page. */
const TEXT_CONTRAST = 3;
/** How far apart a color's channels are, of 255, before it reads as a hue rather than a gray. */
const HUE_SPREAD = 0.25 * 255;
const PALETTE = 12;
const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };

export interface ColorPlace {
  /** Where the object goes, in slide px. */
  rect: Rect;
  /** Where the node at `path` is drawn, for one whose place its styles do not give. */
  measure?: (path: NodePath) => Rect | undefined;
  contrast?: number;
}

/** The most used colors of `slides`, most used first. Null stands for one that lets the page through. */
function palette(slides: readonly Slide[]): (string | null)[] {
  const uses = new Map<string, { color: string | null; count: number }>();
  for (const slide of slides) {
    mapSlideColors(slide, ({ value }, raw) => {
      const alpha = toRgba(raw)?.a ?? 1;
      const key = `${value}/${alpha}`;
      const use = uses.get(key) ?? { color: alpha < 1 ? null : value, count: 0 };
      use.count++;
      uses.set(key, use);
      return undefined;
    });
  }
  return [...uses.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, PALETTE)
    .map((use) => use.color);
}

/** Every solid color the slide's own background shows. */
export function pageColors(slide: Slide): Rgba[] {
  const parsed = parseBackground(slide.style.background ?? '');
  if (!parsed.ok || parsed.value.image) return [WHITE];
  const base = composite(toRgba(parsed.value.color ?? '') ?? WHITE, WHITE);
  const stops = (parsed.value.gradient?.stops ?? []).flatMap((stop) => toRgba(stop.color) ?? []);
  return stops.length > 0 ? stops.map((stop) => composite(stop, base)) : [base];
}

/** What a node puts behind something laid over it: one color, a picture, or a mix no one color stands for. */
type Paint = Rgba | 'picture' | 'mixed';

function paintOf(node: SlideNode): Paint | null {
  if (node.style.opacity !== undefined && Number(node.style.opacity) < 1) return null;
  if (node.kind === 'image' || node.kind === 'svg') return 'picture';
  if (node.kind === 'embed' || node.kind === 'table') return 'mixed';
  const parsed = node.style['background-clip'] === 'text' ? null : parseBackground(node.style.background ?? '');
  if (parsed?.ok && parsed.value.image) return 'picture';
  if (parsed?.ok && parsed.value.gradient) return 'mixed';
  const color = parsed?.ok ? toRgba(parsed.value.color ?? '') : null;
  if (color && color.a > 0.5) return { ...color, a: 1 };
  return node.kind === 'shape' ? 'mixed' : null;
}

const isHue = (color: string): boolean => {
  const { r, g, b } = toRgba(color) ?? WHITE;
  return Math.max(r, g, b) - Math.min(r, g, b) >= HUE_SPREAD;
};

/**
 * A color of the slide, else of the deck, that stands out from the page and from everything painted under `rect`, a
 * hue before a gray. Undefined when none does, or when what lies there has no one color to stand out from.
 */
export function newObjectColor(slide: Slide, slides: readonly Slide[], { rect, measure, contrast = SHAPE_CONTRAST }: ColorPlace): string | undefined {
  const under: Paint[] = [];
  walkNodes(slide, (node, path) => {
    const paint = paintOf(node);
    if (!paint) return;
    const area = measure?.(path) ?? (isPinned(node) && path.length === 1 ? pinnedRectOf(node) : null);
    if (!area || intersects(area, rect)) under.push(paint);
  });
  if (under.includes('mixed')) return undefined;
  const grounds = [...pageColors(slide), ...under.filter((paint): paint is Rgba => typeof paint === 'object')];
  const readable = [...palette([slide]), ...palette(slides)].filter((color): color is string => {
    const ink = color && toRgba(color);
    return !!ink && grounds.every((ground) => contrastRatio(ink, ground) >= contrast);
  });
  return readable.find(isHue) ?? (under.includes('picture') ? undefined : readable[0]);
}

/* -------------------------------------------------------------------------- */
/* Words                                                                       */
/* -------------------------------------------------------------------------- */

export type WordRole = 'heading' | 'label' | 'body';

/** One paragraph of the deck that stands on the page itself. */
interface Sample {
  color: string;
  style: TextStyleId;
  role: WordRole;
}

function sampleOf(tag: string, style: StyleMap, color: string): Sample {
  const named = matchTextStyle(tag, style) ?? (tag === 'h1' || tag === 'h2' || tag === 'h3' ? tag : 'body');
  const role = named !== 'eyebrow' && tag !== 'p' ? 'heading' : named === 'eyebrow' || Number(style['font-weight'] ?? 400) >= 600 ? 'label' : 'body';
  return { color, style: named, role };
}

function samplesOf(slide: Slide): Sample[] {
  const page = slide.style.color ?? '#000000';
  return slide.children.flatMap((child) =>
    [...bareWords(child, page)].flatMap(([node, color]): Sample[] => {
      if (node.kind === 'text') return [sampleOf(node.tag, node.style, color)];
      if (node.kind === 'list') return [sampleOf('p', node.style, color)];
      if (node.kind !== 'textbox') return [];
      return node.blocks.map((block) => sampleOf(block.kind === 'text' ? block.tag : 'p', { ...node.style, ...block.style }, hexOf(block.style.color ?? '') ?? color));
    }),
  );
}

/** Whether something laid over the whole page hides its background. */
function isPapered(slide: Slide): boolean {
  return slide.children.some((node) => {
    const rect = isPinned(node) ? pinnedRectOf(node) : null;
    return rect !== null && rect.x <= 0 && rect.y <= 0 && rect.x + rect.w >= SLIDE_WIDTH && rect.y + rect.h >= SLIDE_HEIGHT && holdsCover(node);
  });
}

function mostUsed(colors: readonly string[]): string | undefined {
  const uses = new Map<string, number>();
  for (const color of colors) uses.set(color, (uses.get(color) ?? 0) + 1);
  return [...uses].reduce<[string, number] | undefined>((best, use) => (best && best[1] >= use[1] ? best : use), undefined)?.[0];
}

/** The color plain words have on `slide`, where the page's own cannot be read a light or a dark one. */
export function pageInk(slide: Slide): string {
  const paper = isPapered(slide) ? flatGround(slide) : undefined;
  return defaultInk(slide, paper ? [paper] : pageColors(slide).map(rgbaToHex));
}

/**
 * The color words added to `slide` take: the one the deck's words use on the same background, those in the text style
 * `style` first, then those of the same `role`, then any. Undefined when it is the color they have anyway.
 */
export function newTextColor(slide: Slide, slides: readonly Slide[], { style, role = 'body' }: { style?: TextStyleId; role?: WordRole } = { style: 'body' }): string | undefined {
  const own = hexOf(slide.style.color ?? '#000000');
  const pick = (): string => {
    if (isPapered(slide)) return pageInk(slide);
    const grounds = pageColors(slide);
    const background = slide.style.background ?? '#ffffff';
    const alike = slides.filter((other) => other !== slide && (other.style.background ?? '#ffffff') === background && !isPapered(other));
    const samples = [slide, ...alike].flatMap(samplesOf).filter(({ color }) => {
      const ink = toRgba(color);
      return ink !== null && grounds.every((ground) => contrastRatio(ink, ground) >= TEXT_CONTRAST);
    });
    const groups = [samples.filter((sample) => sample.style === style), samples.filter((sample) => sample.role === role), samples];
    return mostUsed((groups.find((group) => group.length > 0) ?? []).map((sample) => sample.color)) ?? pageInk(slide);
  };
  const color = pick();
  return color === own ? undefined : color;
}

/**
 * `slide`, just given another background, with words that say no color of their own still readable on it: in the color
 * they had in `start` where it shows, else in black or white.
 */
export function withReadableWords(slide: Slide, start: Slide): Slide {
  const own = start.style.color;
  const ground = flatGround(slide);
  const color = ground === undefined ? own : defaultInk(start, [ground]);
  const next = color === own || (own && color === hexOf(own)) ? own : color === '#000000' ? undefined : color;
  if (next === slide.style.color) return slide;
  const { color: _color, ...style } = slide.style;
  return { ...slide, style: next === undefined ? style : { ...style, color: next } };
}

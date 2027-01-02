/**
 * The background of a slide as the panel shows and changes it: the section's own, or an empty box with a gradient
 * laid over the whole slide under everything else. A picture laid there is what shows, whatever is under it.
 */
import {
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  formatBackground,
  isPinned,
  parseBackground,
  patchNodeStyle,
  pinnedRectIn,
  removeNodes,
  toRgba,
  type Background,
  type Gradient,
  type Slide,
  type SlideNode,
} from '@openartifactsai/slides-core';
import { isBackdrop } from './typed-key.ts';

/** What a box may say of itself and still be nothing but the slide's background. */
const LAYER_STYLE: ReadonlySet<string> = new Set(['position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'background']);

const read = (value: string | undefined): Background | null => {
  const parsed = value ? parseBackground(value) : null;
  return parsed?.ok ? parsed.value : null;
};

/** The place of the element under all the others, when it covers the slide; else -1. */
function coveringPlace(slide: Slide): number {
  const under = slide.children.findIndex((node) => node.under);
  const at = under < 0 ? 0 : under;
  const node = slide.children[at];
  return node && isPinned(node) && isBackdrop(pinnedRectIn(node, SLIDE_WIDTH, SLIDE_HEIGHT)) ? at : -1;
}

/** A box a person named, locked, linked or animated is an object of its own. */
const isBare = (node: SlideNode): boolean =>
  node.kind === 'box' &&
  node.children.length === 0 &&
  ![node.id, node.link, node.locked, node.timing, node.buildIn, node.buildOut, node.group, node.artifact].some(Boolean) &&
  Object.keys(node.style).every((property) => LAYER_STYLE.has(property));

/** The gradient box that is the slide's background, and its place. */
function gradientLayer(slide: Slide): { at: number; fill: Background & { gradient: Gradient } } | null {
  const at = coveringPlace(slide);
  const node = slide.children[at];
  const fill = node && isBare(node) ? read(node.style.background) : null;
  return fill?.gradient ? { at, fill: { ...fill, gradient: fill.gradient } } : null;
}

/** The slide's background: a picture that covers it, the section's gradient, the gradient laid over it, or its color. */
export function groundOf(slide: Slide): Background | null {
  const covering = slide.children[coveringPlace(slide)];
  if (covering?.kind === 'image' && covering.src && !covering.video) return { image: { url: covering.src, size: 'cover' } };
  const own = read(slide.style.background);
  return own?.gradient ? own : (gradientLayer(slide)?.fill ?? own);
}

/** Whether the slides have one background between them. */
export function sameGround(slides: readonly Slide[]): boolean {
  const [first, ...rest] = slides.map((slide) => formatBackground(groundOf(slide) ?? {}));
  return rest.every((ground) => ground === first);
}

const seeThrough = (gradient: Gradient): boolean => gradient.stops.some((stop) => (toRgba(stop.color)?.a ?? 1) < 1);

/** The color left when a slide's gradient goes: its first, or the one under it where the gradient lets that through. */
export function flatGround(slide: Slide): string | null {
  const ground = groundOf(slide);
  if (!ground?.gradient) return ground?.color ?? null;
  const under = ground.color ?? read(slide.style.background)?.color;
  return seeThrough(ground.gradient) && under ? under : ground.gradient.stops[0]!.color;
}

/** The slide with a plain color for its background (none: null), and no gradient laid over it. */
export function withGroundColor(slide: Slide, color: string | null): Slide {
  const layer = gradientLayer(slide);
  const plain = color === null ? undefined : formatBackground(read(color) ?? { color });
  return patchNodeStyle(layer ? removeNodes(slide, [[layer.at]]) : slide, [], { background: plain });
}

/** The slide with `gradient` for its background, put where the one before it was. */
export function withGroundGradient(slide: Slide, gradient: Gradient): Slide {
  const own = read(slide.style.background);
  const layer = own?.gradient ? null : gradientLayer(slide);
  if (!layer) return patchNodeStyle(slide, [], { background: formatBackground(own?.gradient ? { ...own, gradient } : { gradient }) });
  const next = patchNodeStyle(slide, [layer.at], { background: formatBackground({ ...layer.fill, gradient }) });
  // The color under the layer goes along with the first stop for as long as the two are one.
  const follows = own?.color?.toLowerCase() === layer.fill.gradient.stops[0]!.color.toLowerCase() && !seeThrough(gradient);
  return follows ? patchNodeStyle(next, [], { background: gradient.stops[0]!.color }) : next;
}

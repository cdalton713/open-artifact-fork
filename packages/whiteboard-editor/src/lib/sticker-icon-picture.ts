/**
 * An icon sticker's picture, cut from paper as the drawn stickers are
 * (`sticker-picture.ts`): what the icon's lucide shapes close is a flat
 * shape of colour with no line round it, and the picture has a darker edge
 * below it.
 *
 * - each closed shape takes a colour of its own, starting from the icon's
 *   ({@link iconStickerHue}) and going round {@link ICON_HUES}; one inside
 *   another lies on it, without an edge;
 * - a line that closes nothing is a thick line of colour with an edge: all
 *   of them one colour next to shapes, one colour a lucide shape when the
 *   icon closes nothing (a check, an arrow);
 * - a line on a shape, or a dot lucide fills there, is a detail in white;
 *   in dark indigo on amber yellow, where white does not show, and on an
 *   icon with a face, as its eyes are.
 *
 * The same marks draw the page (SVG) and exports (canvas). An icon with
 * eyes ({@link ICON_STICKER_EYES}) also says which marks they are, so they
 * can look at the pointer (`services/sticker-gaze.ts`).
 */

import { iconStickerOf, readPathRuns, stickerDrawingOf, type BoardElement, type StickerHue } from '@openartifactsai/whiteboard-core';
import { hashString } from './avatar.ts';
import { stickerIconComponent } from './sticker-icons.ts';
import type { Eye } from './sticker-eyes.ts';
import { PAPER_DEPTH, PICTURE_BOX, STICKER_HUE_SHADES, STICKER_INK, lowered, paperShape, shareInside, type HueShades, type PictureMark, type StickerPicture } from './sticker-picture.ts';

/** One lucide shape: its SVG tag and attributes. */
type IconShape = readonly [tag: string, attributes: Readonly<Record<string, string | number | undefined>>];

/** Side of the box lucide draws in. */
const ICON_BOX = 24;
/** Share of the picture box that box takes. */
const ICON_SPAN = 0.84;
/** The width of a line of colour, and of the line that rounds a shape. */
const ICON_LINE = 6;
/** Of that width: the line round a shape that lies on another, a detail on a shape, a dot, an eye. */
const INNER_LINE = 0.5;
const DETAIL_LINE = 0.78;
const DOT_LINE = 0.9;
const EYE_LINE = 1.15;
/** A run ends this near its start: it closes. */
const CLOSE_GAP = 0.6;
/** Smallest closed shape cut out on its own, box units squared. */
const MIN_SHAPE_AREA = 40;
/** A run lies on a shape when this share of its points is inside it. */
const ON_SHAPE_SHARE = 0.6;
const WHITE = '#FFFFFF';

/** The eyes of an icon, in lucide's box. */
export interface IconEyes {
  /** The middle of each eye. */
  at: readonly (readonly [number, number])[];
  /** How far a shape of an eye reaches from its middle (a dot or a short dash unless said). */
  within?: number;
  /** How far the eyes go, across and down. */
  reach: readonly [number, number];
  /** A pupil in a white of its own: it does not blink. */
  pupils?: true;
}

const FACE_EYES: IconEyes = { at: [[9, 9.5], [15, 9.5]], reach: [1.9, 1.6] };
const SIDE_EYE_REACH = [0.8, 0.8] as const;

/** The icons with eyes that look at the pointer. */
export const ICON_STICKER_EYES: Readonly<Record<string, IconEyes>> = {
  smile: FACE_EYES,
  laugh: FACE_EYES,
  frown: FACE_EYES,
  meh: FACE_EYES,
  'smile-plus': FACE_EYES,
  angry: { at: [[9, 11.2], [15, 11.2]], reach: [1.5, 1.1] },
  annoyed: { at: [[9, 10], [15, 10]], reach: [1.4, 1.2] },
  baby: { at: [[9, 12], [15, 12]], reach: [1.4, 1.2] },
  ghost: { at: [[9, 10.5], [15, 10.5]], reach: [1.7, 1.5] },
  bot: { at: [[9, 14], [15, 14]], reach: [1.2, 0.9] },
  skull: { at: [[9, 12], [15, 12]], reach: [0.9, 0.9] },
  cat: { at: [[8, 14.25], [16, 14.25]], reach: [1.1, 0.9] },
  dog: { at: [[8, 14.25], [16, 14.25]], reach: [1.1, 0.9] },
  bird: { at: [[16, 7]], reach: SIDE_EYE_REACH },
  fish: { at: [[18, 12.25]], reach: SIDE_EYE_REACH },
  rabbit: { at: [[18, 12]], reach: SIDE_EYE_REACH },
  squirrel: { at: [[18, 13]], reach: SIDE_EYE_REACH },
  'piggy-bank': { at: [[16, 10]], reach: SIDE_EYE_REACH },
  eye: { at: [[12, 12]], within: 3.2, reach: [2.4, 0.9], pupils: true },
};
/** How far a dot or a dash of an eye reaches from its middle. */
const EYE_WITHIN = 1.3;

/** The hues icon stickers are cut from, in the order the shapes of one icon take them: neighbours tell apart. */
export const ICON_HUES: readonly StickerHue[] = ['blue', 'ochre', 'red', 'green', 'plum', 'rose'];

/** Icons whose colour people expect (a red heart, a green leaf); the others take one by their name. */
const ICON_OWN_HUES: Readonly<Partial<Record<StickerHue, readonly string[]>>> = {
  red: ['heart', 'heart-handshake', 'hand-heart', 'flame', 'apple', 'gift', 'target', 'siren', 'x', 'circle-x', 'ban', 'circle-stop', 'trending-down', 'angry', 'pin', 'map-pin', 'thermometer'],
  ochre: ['sun', 'sunrise', 'star', 'sparkles', 'smile', 'laugh', 'frown', 'meh', 'annoyed', 'smile-plus', 'baby', 'lightbulb', 'trophy', 'medal', 'award', 'crown', 'moon', 'zap', 'coins', 'triangle-alert', 'bell', 'bell-ring', 'key', 'key-round', 'cat', 'dog', 'cookie', 'popcorn', 'carrot', 'construction', 'traffic-cone', 'sticky-note'],
  green: ['leaf', 'sprout', 'trees', 'tree-pine', 'check', 'circle-check', 'badge-check', 'shield-check', 'clipboard-check', 'file-check', 'calendar-check', 'user-check', 'list-checks', 'banknote', 'trending-up', 'battery', 'circle-play'],
  blue: ['cloud', 'cloud-rain', 'cloud-lightning', 'droplet', 'waves', 'wind', 'snowflake', 'rocket', 'globe', 'earth', 'fish', 'wifi', 'plane', 'ship', 'sailboat', 'mail', 'thumbs-up'],
  plum: ['ghost', 'camera', 'party-popper', 'wand-sparkles', 'gem', 'brain', 'gamepad-2', 'umbrella'],
  rose: ['palette', 'music', 'flower', 'cake', 'ice-cream-cone', 'piggy-bank'],
};
const OWN_HUE = new Map<string, StickerHue>(Object.entries(ICON_OWN_HUES).flatMap(([hue, icons]) => icons.map((icon) => [icon, hue as StickerHue] as const)));

/** The hue of an icon sticker: that of its largest shape, or of its lines. */
export function iconStickerHue(icon: string): StickerHue {
  return OWN_HUE.get(icon) ?? ICON_HUES[hashString(icon) % ICON_HUES.length]!;
}

/** The colour of an icon sticker. */
export function iconStickerColor(icon: string): string {
  return STICKER_HUE_SHADES[iconStickerHue(icon)].base;
}

/**
 * The shapes of a lucide icon. Its component is a `forwardRef` whose render
 * passes them on as `icon.node`; `undefined` when a lucide release changes that
 * (the sticker then shows its emoji).
 */
export function iconShapes(icon: string): readonly IconShape[] | undefined {
  const component = stickerIconComponent(icon) as unknown as { render?: (props: object, ref: null) => { props?: { icon?: { node?: unknown } } } | null } | undefined;
  try {
    const node = component?.render?.({}, null)?.props?.icon?.node;
    return Array.isArray(node) && node.every((shape) => Array.isArray(shape) && typeof shape[0] === 'string') ? (node as IconShape[]) : undefined;
  } catch {
    return undefined;
  }
}

const ellipsePath = (cx: number, cy: number, rx: number, ry: number): string =>
  `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;

/** A lucide shape as path data, in lucide's box. */
export function iconShapePath([tag, attributes]: IconShape): string | undefined {
  const n = (key: string): number => Number(attributes[key] ?? 0) || 0;
  switch (tag) {
    case 'path':
      return typeof attributes.d === 'string' ? attributes.d : undefined;
    case 'circle':
      return ellipsePath(n('cx'), n('cy'), n('r'), n('r'));
    case 'ellipse':
      return ellipsePath(n('cx'), n('cy'), n('rx'), n('ry'));
    case 'line':
      return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
    case 'polyline':
    case 'polygon':
      return typeof attributes.points === 'string' ? `M${attributes.points}${tag === 'polygon' ? 'Z' : ''}` : undefined;
    case 'rect': {
      const [x, y, w, h] = [n('x'), n('y'), n('width'), n('height')];
      const rx = Math.min(n('rx') || n('ry'), w / 2);
      const ry = Math.min(n('ry') || n('rx'), h / 2);
      if (rx === 0 || ry === 0) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
      const corner = (toX: number, toY: number): string => `A${rx} ${ry} 0 0 1 ${toX} ${toY}`;
      return `M${x + rx} ${y}H${x + w - rx}${corner(x + w, y + ry)}V${y + h - ry}${corner(x + w - rx, y + h)}H${x + rx}${corner(x, y + h - ry)}V${y + ry}${corner(x + rx, y)}Z`;
    }
    default:
      return undefined;
  }
}

const PATH_ARGS: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const PATH_NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;

/**
 * Path data with a space between all its numbers. Lucide writes an arc's two
 * flags without one (`0 01.5 2`), which the sticker path reader does not take.
 */
export function spacedPath(path: string): string {
  const out: string[] = [];
  let command = '';
  let arg = 0;
  for (let at = 0; at < path.length; ) {
    const char = path[at]!;
    if (char === ',' || /\s/.test(char)) {
      at++;
    } else if (Object.hasOwn(PATH_ARGS, char.toUpperCase())) {
      out.push((command = char));
      arg = 0;
      at++;
    } else if (command.toUpperCase() === 'A' && (arg % 7 === 3 || arg % 7 === 4) && (char === '0' || char === '1')) {
      out.push(char);
      arg++;
      at++;
    } else {
      PATH_NUMBER.lastIndex = at;
      const number = PATH_NUMBER.exec(path)?.[0];
      if (number === undefined) return path;
      out.push(number);
      arg++;
      at += number.length;
    }
  }
  return out.join(' ');
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** The area of a ring. */
function ringArea(ring: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const j = (i + 2) % ring.length;
    sum += ring[i]! * ring[j + 1]! - ring[j]! * ring[i + 1]!;
  }
  return Math.abs(sum) / 2;
}

/** Whether a run comes back to its start (a closed path may go one piece on past it). */
function closes(run: readonly number[]): boolean {
  if (run.length < 8) return false;
  const near = (at: number): boolean => Math.hypot(run[at]! - run[0]!, run[at + 1]! - run[1]!) < CLOSE_GAP;
  return near(run.length - 2) || near(run.length - 4);
}

/** Pictures by icon name: each icon is worked out once (`null`: it has no shapes to read). */
const pictures = new Map<string, StickerPicture | null>();

/** The marks of an icon sticker, or `undefined` when its shapes cannot be read. */
export function iconStickerPicture(icon: string): StickerPicture | undefined {
  const known = pictures.get(icon);
  if (known !== undefined) return known ?? undefined;
  const picture = workOut(icon);
  pictures.set(icon, picture ?? null);
  return picture;
}

/** A run of an icon, with the lucide shape (its index) it comes from. */
interface IconRun {
  run: number[];
  shape: number;
}

/** A closed shape of an icon: what it lies on, and the hue it is cut from. */
interface IconRing extends IconRun {
  on: IconRing | undefined;
  hue: HueShades;
}

function workOut(icon: string): StickerPicture | undefined {
  const shapes = iconShapes(icon);
  if (shapes === undefined) return undefined;
  const scale = (PICTURE_BOX * ICON_SPAN) / ICON_BOX;
  const left = PICTURE_BOX / 2 - (ICON_BOX / 2) * scale;
  const top = left - PAPER_DEPTH / 2;
  const spec = Object.hasOwn(ICON_STICKER_EYES, icon) ? ICON_STICKER_EYES[icon] : undefined;
  const within = (spec?.within ?? EYE_WITHIN) * scale;
  const middles = (spec?.at ?? []).map(([x, y]) => [x * scale + left, y * scale + top] as const);
  /** The eye a run is all of, if it is one. */
  const eyeOf = (run: readonly number[]): number => {
    const xs = run.filter((_, index) => index % 2 === 0);
    const ys = run.filter((_, index) => index % 2 === 1);
    return middles.findIndex(([x, y]) => Math.min(...xs) >= x - within && Math.max(...xs) <= x + within && Math.min(...ys) >= y - within && Math.max(...ys) <= y + within);
  };
  const lines: IconRun[] = [];
  const dots: IconRun[] = [];
  shapes.forEach((shape, index) => {
    const path = iconShapePath(shape);
    const runs = path === undefined ? undefined : readPathRuns(spacedPath(path), Infinity, scale)?.runs;
    if (runs === undefined) return;
    const filled = shape[1].fill !== undefined && shape[1].fill !== 'none';
    for (const run of runs) (filled ? dots : lines).push({ run: run.map((value, at) => round1(value + (at % 2 === 0 ? left : top))), shape: index });
  });
  if (lines.length + dots.length === 0) return undefined;

  const first = ICON_HUES.indexOf(iconStickerHue(icon));
  let taken = 0;
  /** The hue after the ones already given out, `ahead` further on. */
  const hueAt = (ahead = 0): HueShades => STICKER_HUE_SHADES[ICON_HUES[(first + taken + ahead) % ICON_HUES.length]!];
  const closed = lines.filter(({ run }) => closes(run) && ringArea(run) > MIN_SHAPE_AREA).sort((a, b) => ringArea(b.run) - ringArea(a.run));
  // Largest first, so what a shape lies on is already there: the smallest shape that holds it.
  const rings: IconRing[] = [];
  for (const line of closed) rings.push({ ...line, on: rings.findLast((outer) => shareInside(line.run, outer.run) > ON_SHAPE_SHARE), hue: hueAt() });
  // Shapes on nothing take their hues first, then the ones that lie on them.
  for (const ring of rings) if (ring.on === undefined) (ring.hue = hueAt(), taken++);
  for (const ring of rings) if (ring.on !== undefined) (ring.hue = hueAt(), taken++);
  const homeOf = (run: readonly number[]): IconRing | undefined => rings.findLast((ring) => shareInside(run, ring.run) > ON_SHAPE_SHARE);
  /** The colour of a detail on a shape. */
  const detailOn = (home: IconRing): string => (spec !== undefined || home.hue === STICKER_HUE_SHADES.ochre ? STICKER_INK : WHITE);
  /** The hue of a line or dot on no shape. */
  const loose = new Map<number, HueShades>();
  const looseHue = (shape: number): HueShades => {
    if (rings.length > 0) return hueAt();
    if (!loose.has(shape)) loose.set(shape, hueAt(loose.size));
    return loose.get(shape)!;
  };

  /** The edges of the paper, under everything. */
  const edges: PictureMark[] = [];
  /** Each mark over them, with the run it comes from. */
  const made: (readonly [PictureMark, readonly number[]])[] = [];
  const put = (marks: readonly PictureMark[], run: readonly number[]): void => marks.forEach((mark) => made.push([mark, run]));
  for (const ring of rings) {
    if (ring.on === undefined) edges.push(...paperShape([lowered(ring.run)], ring.hue.dark, ICON_LINE));
    put(paperShape([ring.run], ring.hue.base, ring.on === undefined ? ICON_LINE : ICON_LINE * INNER_LINE), ring.run);
  }
  for (const { run, shape } of lines) {
    if (closed.some((line) => line.run === run)) continue;
    const home = homeOf(run);
    if (eyeOf(run) >= 0) put([{ kind: 'line', points: run, color: STICKER_INK, width: ICON_LINE * EYE_LINE }], run);
    else if (home !== undefined) put([{ kind: 'line', points: run, color: detailOn(home), width: ICON_LINE * DETAIL_LINE }], run);
    else {
      const hue = looseHue(shape);
      edges.push({ kind: 'line', points: lowered(run), color: hue.dark, width: ICON_LINE });
      put([{ kind: 'line', points: run, color: hue.base, width: ICON_LINE }], run);
    }
  }
  for (const { run, shape } of dots) {
    const eye = eyeOf(run) >= 0;
    const home = homeOf(run);
    const color = eye ? STICKER_INK : home !== undefined ? detailOn(home) : looseHue(shape).base;
    put(paperShape([run], color, ICON_LINE * (eye ? EYE_LINE : DOT_LINE)), run);
  }
  const picture: StickerPicture = { kind: 'pictogram', marks: [...edges, ...made.map(([mark]) => mark)] };
  const eyes = middles.map((_, eye): Eye | undefined => {
    const runs = [...lines, ...dots].map(({ run }) => run).filter((run) => eyeOf(run) === eye);
    if (runs.length === 0) return undefined;
    const xs = runs.flatMap((run) => run.filter((_, index) => index % 2 === 0));
    const ys = runs.flatMap((run) => run.filter((_, index) => index % 2 === 1));
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
  // Every eye has to be where the list says: an icon redrawn by lucide keeps still.
  if (spec === undefined || eyes.length === 0 || eyes.some((eye) => eye === undefined)) return picture;
  picture.gaze = {
    rest: [...edges, ...made.filter(([, run]) => eyeOf(run) < 0).map(([mark]) => mark)],
    eyes: made.filter(([, run]) => eyeOf(run) >= 0).map(([mark]) => mark),
    where: { eyes: eyes as Eye[], box: PICTURE_BOX, reach: [round1(spec.reach[0] * scale), round1(spec.reach[1] * scale)], ...(spec.pupils ? { pupils: true as const } : {}) },
  };
  return picture;
}

/**
 * True for a sticker drawn from marks (a picture of its own, or an icon):
 * it draws itself in when it comes onto the board and makes its move when
 * it plays.
 */
export function isPictureSticker(element: BoardElement): boolean {
  if (element.type !== 'sticker') return false;
  if (stickerDrawingOf(element) !== undefined) return true;
  const icon = iconStickerOf(element.art);
  return icon !== undefined && iconStickerPicture(icon.icon) !== undefined;
}

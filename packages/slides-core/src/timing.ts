/**
 * Per-object presentation timing (`data-timing`), styled slide transitions
 * (`data-transition-style`), timed advance (`data-advance`), and object links
 * (`data-href`, including `mailto:` and internal slide jumps).
 */

import { ID_PATTERN, LIMITS } from './limits.ts';
import type { BuildSpec, SlideNode } from './model.ts';

export const TIMING_EFFECTS = [
  'fade',
  'rise',
  'drop',
  'left',
  'right',
  'scale',
  'pop',
  'move',
  'scroll',
] as const;
export type TimingEffect = (typeof TIMING_EFFECTS)[number];

export const TIMING_EASINGS = ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'] as const;
export type TimingEasing = (typeof TIMING_EASINGS)[number];

export interface NodeTiming {
  effect?: TimingEffect;
  exit?: true;
  step?: number;
  leaves?: number;
  was?: number;
  auto?: boolean;
  with?: true;
  x?: number;
  y?: number;
  duration?: number;
  delay?: number;
  easing?: TimingEasing;
  /** Plays when the element with this id is clicked, outside the slide's own steps. */
  trigger?: string;
}

export type Timing = NodeTiming | 'none';

export type StyledTransition =
  | 'cover'
  | 'uncover'
  | 'wipe'
  | 'cube'
  | 'split'
  | 'box'
  | 'diamond'
  | 'circle'
  | 'clock'
  | 'blinds'
  | 'zoom'
  | 'black';

const TRANSITION_SET = new Set<StyledTransition>([
  'black', 'blinds', 'box', 'circle', 'clock', 'cover',
  'cube', 'diamond', 'split', 'uncover', 'wipe', 'zoom',
]);

export const STYLED_TRANSITIONS: readonly StyledTransition[] = [
  'cover', 'uncover', 'wipe', 'cube', 'split', 'box',
  'diamond', 'circle', 'clock', 'blinds', 'zoom', 'black',
];

export type TransitionSide = 'left' | 'right' | 'top' | 'bottom';

export interface TransitionDetails {
  as?: StyledTransition;
  from?: TransitionSide;
  inward?: true;
  ms?: number;
}

export const TIMING_BOUNDS = {
  durationMin: 334,
  durationMax: 120_000,
  transitionMin: 100,
  transitionMax: 10_000,
  advanceMin: 1,
  advanceMax: 3600,
  coordMax: 10_000,
} as const;

const clampInt = (raw: unknown, lo: number, hi: number): number | undefined => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const clamped = Math.round(Math.min(hi, Math.max(lo, raw)));
  return clamped === 0 ? 0 : clamped;
};

export function normalizeNodeTiming(raw: unknown): Timing | undefined {
  if (raw === 'none') return 'none';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: NodeTiming = {};
  if (typeof src.effect === 'string' && (TIMING_EFFECTS as readonly string[]).includes(src.effect)) {
    out.effect = src.effect as TimingEffect;
  }
  if (src.exit === true) out.exit = true;
  const step = clampInt(src.step, 0, LIMITS.buildOrder);
  if (step !== undefined) out.step = step;
  const leaves = clampInt(src.leaves, 0, LIMITS.buildOrder);
  if (leaves !== undefined) out.leaves = leaves;
  const was = clampInt(src.was, 1, LIMITS.buildOrder);
  if (was !== undefined) out.was = was;
  if (typeof src.auto === 'boolean') out.auto = src.auto;
  if (src.with === true) out.with = true;
  const x = clampInt(src.x, -TIMING_BOUNDS.coordMax, TIMING_BOUNDS.coordMax);
  if (x !== undefined) out.x = x;
  const y = clampInt(src.y, -TIMING_BOUNDS.coordMax, TIMING_BOUNDS.coordMax);
  if (y !== undefined) out.y = y;
  const duration = clampInt(src.duration, TIMING_BOUNDS.durationMin, TIMING_BOUNDS.durationMax);
  if (duration !== undefined) out.duration = duration;
  const delay = clampInt(src.delay, 0, TIMING_BOUNDS.durationMax);
  if (delay !== undefined) out.delay = delay;
  if (typeof src.easing === 'string' && (TIMING_EASINGS as readonly string[]).includes(src.easing)) {
    out.easing = src.easing as TimingEasing;
  }
  if (typeof src.trigger === 'string' && ID_PATTERN.test(src.trigger)) out.trigger = src.trigger;
  return Object.keys(out).length > 0 ? out : undefined;
}

function readDurationMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  let multiplier = 0;
  let body = '';
  if (raw.endsWith('ms')) {
    multiplier = 1;
    body = raw.slice(0, -2);
  } else if (raw.endsWith('s')) {
    multiplier = 1000;
    body = raw.slice(0, -1);
  } else {
    return undefined;
  }
  if (!body || body.length > 13) return undefined;
  const parts = body.split('.');
  if (parts.length > 2) return undefined;
  const [whole, frac] = parts;
  if (!whole || whole.length > 6 || !/^\d+$/.test(whole)) return undefined;
  if (frac !== undefined && (!frac || frac.length > 6 || !/^\d+$/.test(frac))) return undefined;
  const val = Number(body);
  return Number.isFinite(val) ? val * multiplier : undefined;
}

export function parseNodeTiming(raw: string): Timing | undefined {
  const trimmed = raw.trim();
  if (trimmed === 'none') return 'none';
  const parsed: Record<string, unknown> = {};
  const toNum = (s: string): number | undefined => {
    if (!s) return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : undefined;
  };
  for (const segment of trimmed.split(';', 16)) {
    const sep = segment.indexOf(':');
    if (sep <= 0) continue;
    const k = segment.slice(0, sep).trim();
    const v = segment.slice(sep + 1).trim();
    switch (k) {
      case 'effect':
      case 'easing':
        parsed[k] = v;
        break;
      case 'exit':
      case 'with':
        if (v === 'true') parsed[k] = true;
        break;
      case 'auto':
        parsed.auto = v === 'true';
        break;
      case 'step':
      case 'leaves':
      case 'was':
      case 'x':
      case 'y':
        parsed[k] = toNum(v);
        break;
      case 'duration':
      case 'delay':
        parsed[k] = readDurationMs(v);
        break;
      case 'on':
        parsed.trigger = v;
        break;
      default:
        break;
    }
  }
  return normalizeNodeTiming(parsed);
}

export function serializeNodeTiming(value: Timing): string {
  if (value === 'none') return 'none';
  const out: string[] = [];
  const push = (label: string, v: unknown, suffix = ''): void => {
    if (v !== undefined) out.push(`${label}:${String(v)}${suffix}`);
  };
  push('effect', value.effect);
  push('exit', value.exit);
  push('step', value.step);
  push('leaves', value.leaves);
  push('was', value.was);
  push('auto', value.auto);
  push('with', value.with);
  push('x', value.x);
  push('y', value.y);
  push('duration', value.duration, 'ms');
  push('delay', value.delay, 'ms');
  push('easing', value.easing);
  push('on', value.trigger);
  return out.join(';');
}

const SIDES = new Set<string>(['left', 'right', 'top', 'bottom']);

export function parseTransitionStyle(raw: unknown): TransitionDetails | undefined {
  if (typeof raw !== 'string') return undefined;
  const tokens = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0 || tokens.length > 5) return undefined;
  const out: TransitionDetails = {};
  for (const token of tokens) {
    if (TRANSITION_SET.has(token as StyledTransition)) {
      out.as = token as StyledTransition;
    } else if (token === 'in') {
      out.inward = true;
    } else if (SIDES.has(token)) {
      out.from = token as TransitionSide;
    } else if (/^\d{1,6}ms$/.test(token)) {
      const n = parseInt(token, 10);
      out.ms = Math.min(TIMING_BOUNDS.transitionMax, Math.max(TIMING_BOUNDS.transitionMin, n));
    } else {
      return undefined;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function serializeTransitionStyle(style: TransitionDetails): string {
  const parts: string[] = [];
  if (style.as) parts.push(style.as);
  if (style.from) parts.push(style.from);
  if (style.inward) parts.push('in');
  if (style.ms !== undefined) parts.push(`${style.ms}ms`);
  return parts.join(' ');
}

export function normalizeSlideAdvance(raw: unknown): number | undefined {
  let seconds = NaN;
  if (typeof raw === 'number') {
    seconds = raw;
  } else if (typeof raw === 'string') {
    const m = /^(\d{1,6}(?:\.\d{1,3})?)s?$/i.exec(raw.trim());
    if (m) seconds = Number(m[1]);
  }
  if (!Number.isFinite(seconds)) return undefined;
  const clamped = Math.min(TIMING_BOUNDS.advanceMax, Math.max(TIMING_BOUNDS.advanceMin, seconds));
  return Math.round(clamped * 10) / 10;
}

const MAIL_QUERY_KEYS = new Set(['subject', 'body', 'cc', 'bcc']);
const MAIL_BAD_ADDR_CHARS = /[\s@?#&%/,]/;
const MAIL_BAD_VAL_CHARS = /[\s&#]/;

export function isSlideMailLink(href: string): boolean {
  if (!href.toLowerCase().startsWith('mailto:')) return false;
  const rest = href.slice(7);
  const qIdx = rest.indexOf('?');
  const addrPart = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
  const queryPart = qIdx >= 0 ? rest.slice(qIdx + 1) : null;
  if (!addrPart) return false;
  for (const recipient of addrPart.split(',')) {
    const at = recipient.indexOf('@');
    if (at <= 0 || at === recipient.length - 1) return false;
    const local = recipient.slice(0, at);
    const domain = recipient.slice(at + 1);
    if (MAIL_BAD_ADDR_CHARS.test(local) || MAIL_BAD_ADDR_CHARS.test(domain)) return false;
  }
  if (queryPart !== null) {
    if (!queryPart) return false;
    for (const pair of queryPart.split('&')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) return false;
      const key = pair.slice(0, eq).toLowerCase();
      const val = pair.slice(eq + 1);
      if (!MAIL_QUERY_KEYS.has(key) || MAIL_BAD_VAL_CHARS.test(val)) return false;
    }
  }
  return true;
}

const RELATIVE_JUMPS = new Set(['next', 'previous', 'first', 'last']);

export function isInternalSlideLink(href: string): boolean {
  if (RELATIVE_JUMPS.has(href)) return true;
  return href.startsWith('#') && ID_PATTERN.test(href.slice(1));
}

export function isSlideHref(href: string): boolean {
  const address = href.trim();
  if (!address || address.length > 2048 || /[\s<>"\x00-\x1f]/.test(address)) return false;
  if (isSlideMailLink(address)) return true;
  if (!/^https?:\/\/[^\s<>"\x00-\x1f]+$/i.test(address)) return false;
  try {
    const parsed = new URL(address);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isObjectLink(value: unknown): value is string {
  return typeof value === 'string' && (isSlideHref(value) || isInternalSlideLink(value));
}

export function canLinkNode(node: SlideNode): boolean {
  if (node.kind === 'image') return node.video === undefined;
  if (node.kind === 'connector' || node.kind === 'table' || node.kind === 'embed' || node.kind === 'rule') return false;
  return true;
}

/** The element id in an `on:<id>` word of a build value (ids keep their case). */
export function buildTriggerId(word: string): string | undefined {
  const id = /^on:(.*)$/i.exec(word)?.[1];
  return id !== undefined && ID_PATTERN.test(id) ? id : undefined;
}

export type SlideAdvance = number;
export const isSafeObjectHref = isObjectLink;
export const parseTiming = (raw: string | undefined): Timing | undefined => (raw === undefined ? undefined : parseNodeTiming(raw));
export const formatTiming = serializeNodeTiming;
export const parseStyledTransition = parseTransitionStyle;
export const formatStyledTransition = serializeTransitionStyle;
export const parseSlideAdvance = normalizeSlideAdvance;
export const formatSlideAdvance = (seconds: number): string => `${Math.round(seconds * 10) / 10}s`;

/** One moment of the show that brings an object on or takes it away. */
interface Cue {
  /** Its click; cues without a number come after all numbered ones. */
  step: number;
  timing: NodeTiming;
}

const cueOf = (timing: NodeTiming, step = timing.step): Cue => ({ step: step ?? Infinity, timing });

const buildTiming = ({ effect, order, auto }: BuildSpec): NodeTiming => ({
  effect,
  ...(order === undefined ? {} : { step: order }),
  ...(auto ? { auto } : {}),
});

/** When `node` itself comes and goes. A move or a scroll does neither. */
function cues(node: SlideNode): { on?: Cue; off?: Cue } {
  const { timing, buildIn, buildOut } = node;
  if (!timing || timing === 'none') {
    return { on: buildIn && cueOf(buildTiming(buildIn)), off: buildOut && cueOf(buildTiming(buildOut)) };
  }
  if (timing.effect === 'move' || timing.effect === 'scroll') return {};
  if (timing.exit) return { off: cueOf(timing) };
  return { on: cueOf(timing), off: timing.leaves ? cueOf(timing, timing.leaves) : undefined };
}

/** One `data-timing` for an object that comes at `on` and goes at `off`. */
function timingOf(on: Cue | undefined, off: Cue | undefined): NodeTiming {
  const timing: NodeTiming = { ...(on ?? off)!.timing };
  delete timing.was;
  delete timing.leaves;
  if (!on) return { ...timing, exit: true };
  delete timing.exit;
  return off ? { ...timing, leaves: Math.min(off.step, LIMITS.buildOrder) } : timing;
}

/** `node` with no animation of its own. */
export function withoutMotion<T extends SlideNode>(node: T): T {
  const still = { ...node };
  delete still.timing;
  delete still.buildIn;
  delete still.buildOut;
  return still;
}

/**
 * `node` as it is taken out of `boxes` (innermost first): it still comes when
 * the last of them came and goes when the first of them went, and the link
 * that covered it stays on it when it has none and can carry one.
 */
export function takenOutOf<T extends SlideNode>(node: T, boxes: readonly SlideNode[]): T {
  const own = cues(node);
  let { on, off } = own;
  for (const box of boxes) {
    const outer = cues(box);
    if (outer.on && (!on || outer.on.step > on.step)) on = outer.on;
    if (outer.off && (!off || outer.off.step < off.step)) off = outer.off;
  }
  let out = node;
  if (on !== own.on || off !== own.off) {
    out = withoutMotion(node);
    // Something that would go before it came is not animated at all.
    if (!on || !off || off.step > on.step) out = { ...out, timing: timingOf(on, off) };
  }
  const link = node.link === undefined && canLinkNode(node) ? boxes.find((box) => box.link)?.link : undefined;
  return link === undefined ? out : { ...out, link };
}

/** `node` as it goes into a box: only the slide's own objects have `data-build-*`, so its builds become a timing. */
export function takenInto<T extends SlideNode>(node: T): T {
  if (!node.buildIn && !node.buildOut) return node;
  const { on, off } = cues(node);
  return on || off ? { ...withoutMotion(node), timing: timingOf(on, off) } : node;
}

/** The animation every one of `nodes` has, exactly alike, or null. A scroll belongs to its own picture. */
export function sharedMotion(nodes: readonly SlideNode[]): Pick<SlideNode, 'timing' | 'buildIn' | 'buildOut'> | null {
  const of = ({ timing, buildIn, buildOut }: SlideNode) => ({
    ...(timing === undefined ? {} : { timing }),
    ...(buildIn && { buildIn }),
    ...(buildOut && { buildOut }),
  });
  const [first, ...rest] = nodes.map(of);
  if (!first || (!first.buildIn && !first.buildOut && typeof first.timing !== 'object')) return null;
  if (typeof first.timing === 'object' && first.timing.effect === 'scroll') return null;
  const written = (motion: typeof first): string =>
    [motion.timing && serializeNodeTiming(motion.timing), ...[motion.buildIn, motion.buildOut].map((b) => b && `${b.effect} ${b.order ?? ''} ${b.auto ?? false}`)].join('|');
  return rest.every((motion) => written(motion) === written(first)) ? first : null;
}

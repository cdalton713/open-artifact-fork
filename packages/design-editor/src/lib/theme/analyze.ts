/**
 * What an artboard's markup does with color and type: which declarations
 * reach which elements, the colors they write (each a token that can be
 * rewritten where it sits), and what every element ends up showing.
 */

import { contrast, hasAlpha, solid, toHex, COLOR_NAMES } from './color.ts';
import { isGenericFace, isMarkKey, isPlainFamily, isSlotName } from './names.ts';
import { readVarRef, plainName, type SystemVar, type VarRef } from './system-vars.ts';
import { takesColor, toneAt, toneSpans, type Tone } from './tints.ts';
import type { ColorRole } from './look.ts';
import { scan, styledParent, within, WRAPPERS, type Complex, type Compound, type Decl, type El, type Rule, type Scan } from './scan.ts';

export type UseProp = 'ground' | 'fill' | 'text' | 'line';

/** One place a color shows. */
export interface ColorUse {
  value: string;
  prop: UseProp;
  /** The color it sits on. */
  on?: string;
  /** The slot the markup names for it. */
  mark?: string;
  /** Kept as it is: a decorative color. */
  keep?: boolean;
  /** Small text. */
  small?: boolean;
  /** The role a design system gives the variable it is written with. */
  role?: ColorRole;
}

export interface FontFamily {
  name: string;
  generic: 'sans' | 'serif' | 'mono';
}

/** The type of one piece of text. */
export interface TypeLook {
  family: FontFamily;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  lineHeight: number;
  letterSpacing: number;
  textTransform?: string;
}

export interface TypeUse extends TypeLook {
  mark?: string;
}

/** A color written in the markup. */
export interface Token {
  start: number;
  end: number;
  hex: string;
  raw: string;
  kind: 'literal' | 'var' | 'hole';
  /** Can be rewritten: inside the artboard's markup. */
  writable: boolean;
  /** In a shadow or filter. */
  effect: boolean;
  /** A whole `var()` naming an installed system's color; rewriting replaces the reference. */
  system?: boolean;
  role?: ColorRole;
  /** In a `<style>` rule: where a slot comment would go, and the one there. */
  sheet?: { end: number; mark?: string };
}

/** A token where a declaration uses it. */
export interface Occurrence {
  token: Token;
  /** In a box-shadow layer that draws a ring. */
  ring: boolean;
  tone?: Exclude<Tone, 'fixed'>;
}

export interface Applied {
  decl: Decl;
  rule?: Rule;
  specificity: number;
  /** From the element's own markup: `style` or an SVG paint attribute. */
  own: boolean;
}

export type LineHeight = { kind: 'normal' } | { kind: 'ratio'; value: number } | { kind: 'px'; value: number };

/** Computed type of an element. */
export interface TypeState {
  family: string;
  size: number;
  weight: number;
  italic: boolean;
  lineHeight: LineHeight;
  letterSpacing: number;
  transform: string;
}

/** What an element shows. */
export interface Shown {
  color?: string;
  colorMark?: string;
  colorRole?: ColorRole;
  /** Its color comes from a prop's hole. */
  held: boolean;
  on: string;
  inner: string;
  innerHeld: boolean;
  type: TypeState;
}

/** What a walk reads instead of the markup: rewritten values and styles to state on elements. */
export interface Reader {
  value?: (decl: Decl) => string | undefined;
  hex?: (token: Token) => string | undefined;
  stated?: (el: El) => Partial<Record<string, string>> | undefined;
}

export interface Analysis extends Scan {
  span: readonly [number, number];
  /** The ground assumed under the page. */
  ground: string;
  /** The page's own ground: the first opaque background of `<html>` or `<body>`, else {@link ground}. */
  page: string;
  /** Per element, the declarations that reach it, in cascade order. */
  applied: Map<El, Applied[]>;
  /** Rules that match no element, or only in some state: elements they would style. */
  bases: Map<Rule, El[]>;
  tokensOf: Map<Decl, Occurrence[]>;
  tokens: Token[];
  marks: Map<El, Map<string, string>>;
  /** `font-family` declarations written with a system's variable, as they read. */
  fonts: Map<Decl, string>;
  /** A text or fill color is written with a variable that can't be read. */
  unread: boolean;
  shown: Map<El, Shown>;
  keep: Set<string>;
}

const COLOR_PROPS: Record<string, 'text' | 'fill' | 'line' | 'effect'> = {};
for (const prop of ['color', '-webkit-text-fill-color', 'caret-color', 'text-decoration', 'text-decoration-color', 'text-emphasis', 'text-emphasis-color', '-webkit-text-stroke', '-webkit-text-stroke-color']) COLOR_PROPS[prop] = 'text';
for (const prop of ['background', 'background-color', 'background-image', 'accent-color', 'fill', 'stop-color', 'flood-color']) COLOR_PROPS[prop] = 'fill';
for (const side of ['', '-top', '-right', '-bottom', '-left', '-block', '-inline', '-block-start', '-block-end', '-inline-start', '-inline-end']) {
  COLOR_PROPS[`border${side}`] = 'line';
  COLOR_PROPS[`border${side}-color`] = 'line';
}
for (const prop of ['outline', 'outline-color', 'column-rule', 'column-rule-color', 'stroke']) COLOR_PROPS[prop] = 'line';
for (const prop of ['box-shadow', 'text-shadow', 'filter']) COLOR_PROPS[prop] = 'effect';

export const colorRoleOf = (prop: string): 'text' | 'fill' | 'line' | 'effect' | undefined => COLOR_PROPS[prop];

export const TYPE_PROPS = ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-transform'] as const;

const SVG_PAINTS = ['fill', 'stroke', 'stop-color', 'flood-color', 'color'];
const CONTROLS = new Set(['button', 'input', 'select', 'textarea', 'optgroup']);
const HIDDEN = new Set(['head', 'helmet', 'script', 'style']);
const SCALE: Record<string, number> = { h1: 2, h2: 1.5, h3: 1.17, h4: 1, h5: 0.83, h6: 0.67, small: 0.8333, sub: 0.8333, sup: 0.8333 };
const BOLD = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'th']);
const BOLDER = new Set(['b', 'strong']);
const ITALIC = new Set(['em', 'i', 'cite', 'address', 'var', 'dfn']);
const MONO = new Set(['code', 'kbd', 'samp', 'pre', 'tt']);
const RAW = new Set(['script', 'style', 'textarea', 'title']);

/** Elements that don't inherit type from their parent. */
export const isControl = (tag: string): boolean => CONTROLS.has(tag);

/** Type properties a tag sets on its own, so a parent's declaration of them doesn't reach its text. */
export function ownTypeProps(tag: string): string[] {
  return [
    ...(SCALE[tag] !== undefined ? ['font-size'] : []),
    ...(BOLD.has(tag) || BOLDER.has(tag) ? ['font-weight'] : []),
    ...(ITALIC.has(tag) ? ['font-style'] : []),
    ...(MONO.has(tag) ? ['font-family'] : []),
  ];
}

/** Inside `<head>`, a script or a sheet. */
export const isHidden = (el: El): boolean => within(el, HIDDEN);
const MAX_STEPS = 4e6;
const MAX_COPIES = 1e6;
const MAX_USES = 50000;

/** The analysis gave up. */
export class AnalysisLimit extends Error {}

export const decode = (value: string): string => value.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();

function readMarks(el: El): Map<string, string> {
  const out = new Map<string, string>();
  const attr = el.attrs.get('data-slots');
  if (!attr) return out;
  for (const word of attr.value.split(/\s+/).filter(Boolean).slice(0, 24)) {
    const colon = word.indexOf(':');
    if (colon < 0) continue;
    const [key, slot] = [word.slice(0, colon), word.slice(colon + 1)];
    if (isMarkKey(key) && isSlotName(slot)) out.set(key, slot);
  }
  return out;
}

/* -------------------------------- matching -------------------------------- */

function matchesCompound(el: El, part: Compound): boolean {
  if (part.tag !== undefined && part.tag !== el.tag) return false;
  if (part.root && el.tag !== 'html') return false;
  if (part.id !== undefined && el.attrs.get('id')?.value !== part.id) return false;
  for (const name of part.classes) if (!el.classes.includes(name)) return false;
  for (const attr of part.attrs) {
    const has = el.attrs.get(attr.name);
    if (!has || (attr.value !== undefined && has.value !== attr.value)) return false;
  }
  return true;
}

function previousSiblings(el: El): El[] {
  const parent = el.parent;
  if (!parent) return [];
  const at = parent.kids.indexOf(el);
  return parent.kids.slice(0, at).reverse();
}

class Matcher {
  steps = 0;
  matches(el: El, complex: Complex, upto = complex.parts.length - 1): boolean {
    if (++this.steps > MAX_STEPS) throw new AnalysisLimit('steps');
    if (!matchesCompound(el, complex.parts[upto]!)) return false;
    if (upto === 0) return true;
    const join = complex.joins[upto - 1];
    if (join === '>') {
      const parent = styledParent(el);
      return parent !== null && this.matches(parent, complex, upto - 1);
    }
    if (join === '+') {
      const prev = previousSiblings(el)[0];
      return prev !== undefined && this.matches(prev, complex, upto - 1);
    }
    if (join === '~') return previousSiblings(el).some((each) => this.matches(each, complex, upto - 1));
    for (let p = styledParent(el); p; p = styledParent(p)) if (this.matches(p, complex, upto - 1)) return true;
    return false;
  }
}

/** The element ghosts hang from: the artboard's first top-level element, else `<body>`. */
function topLevel(s: Scan): El[] {
  return s.els.filter((el) => {
    const parent = styledParent(el);
    if (!parent || !['body', 'html', '#root'].includes(parent.tag)) return false;
    if (el.tag === 'body' || el.tag === 'html' || WRAPPERS.has(el.tag) || RAW.has(el.tag)) return false;
    return !within(el, HIDDEN);
  });
}

/* --------------------------------- tokens --------------------------------- */

const TOKEN = /#[0-9a-fA-F]{3,8}(?![\w-])|\b(?:rgba?|hsla?)\((?!\s*from\s)[^()]*\)|\b(var)\(|\{\{\s*([\w$.-]+)\s*\}\}|[A-Za-z]+/g;
const NAMED = new Set(COLOR_NAMES);
/** A color with no transparency, as `toHex` writes it. */
const SOLID = /^#[\da-f]{6}$/;
/** A variable that names another is followed this far. */
const MAX_VAR_HOPS = 16;
const MAX_VAR_READS = 50000;

function blankStrings(value: string): string {
  return value.replace(/\/\*[\s\S]*?(?:\*\/|$)|"[^"]*"|'[^']*'|url\([^)]*\)/gi, (m) => ' '.repeat(m.length));
}

function ringLayers(value: string, tokens: readonly { at: number; length: number }[]): { from: number; to: number; ring: boolean }[] {
  let blanked = value;
  for (const token of tokens) blanked = blanked.slice(0, token.at) + ' '.repeat(token.length) + blanked.slice(token.at + token.length);
  // Digits in a variable's name are no lengths.
  blanked = blanked.replace(/var\(\s*--(?:[\w.-]|\\.)+\s*,?/g, (m) => `var(${' '.repeat(m.length - 4)}`);
  const out: { from: number; to: number; ring: boolean }[] = [];
  let from = 0;
  let depth = 0;
  for (let i = 0; i <= blanked.length; i++) {
    const c = blanked[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    if (i === blanked.length || (c === ',' && depth === 0)) {
      const lengths = blanked.slice(from, i).match(/-?[\d.]+[a-z%]*/gi) ?? [];
      const blur = lengths[2];
      out.push({ from, to: i, ring: lengths.length >= 2 && (blur === undefined || Number.parseFloat(blur) === 0) });
      from = i + 1;
    }
  }
  return out;
}

/* ---------------------------------- type ---------------------------------- */

const ROOT_TYPE: TypeState = { family: 'serif', size: 16, weight: 400, italic: false, lineHeight: { kind: 'normal' }, letterSpacing: 0, transform: 'none' };
const CONTROL_TYPE: TypeState = { family: 'system-ui, sans-serif', size: 13.3333, weight: 400, italic: false, lineHeight: { kind: 'normal' }, letterSpacing: 0, transform: 'none' };

/** A CSS length in px against a font size; NaN when it isn't one. */
export function lengthPx(value: string, size: number, unitless: 'nan' | 'number' = 'nan'): number {
  const m = /^(-?[\d.]+)(px|pt|em|rem|%)?$/i.exec(value.trim());
  if (!m) return Number.NaN;
  const n = Number.parseFloat(m[1]!);
  switch (m[2]?.toLowerCase()) {
    case 'px':
      return n;
    case 'pt':
      return (n * 4) / 3;
    case 'rem':
      return n * 16;
    case '%':
      return (n / 100) * size;
    case 'em':
      return n * size;
    default:
      return unitless === 'number' ? n : Number.NaN;
  }
}

function nextType(el: El, parent: TypeState, read: (prop: string) => string | undefined): TypeState {
  const base = CONTROLS.has(el.tag) ? CONTROL_TYPE : parent;
  const family = read('font-family');
  const fontFamily = family === undefined ? (MONO.has(el.tag) ? 'monospace' : base.family) : /^inherit$/i.test(family) ? parent.family : family;
  const sizeText = read('font-size');
  const size = sizeText === undefined ? base.size * (SCALE[el.tag] ?? 1) : /^inherit$/i.test(sizeText) ? parent.size : lengthPx(sizeText, base.size);
  const weightText = read('font-weight')?.toLowerCase();
  const bolder = (w: number): number => (w >= 600 ? 900 : w >= 400 ? 700 : 400);
  const lighter = (w: number): number => (w >= 800 ? 700 : w >= 600 ? 400 : 100);
  let weight: number;
  if (weightText === undefined) weight = BOLD.has(el.tag) ? 700 : BOLDER.has(el.tag) ? bolder(base.weight) : base.weight;
  else if (weightText === 'inherit') weight = parent.weight;
  else if (weightText === 'normal') weight = 400;
  else if (weightText === 'bold') weight = 700;
  else if (weightText === 'bolder') weight = bolder(base.weight);
  else if (weightText === 'lighter') weight = lighter(base.weight);
  else weight = Number(weightText) || base.weight;
  const styleText = read('font-style');
  const italic = styleText === undefined ? ITALIC.has(el.tag) || base.italic : /^inherit$/i.test(styleText) ? parent.italic : /italic|oblique/i.test(styleText);
  const lhText = read('line-height');
  let lineHeight: LineHeight;
  if (lhText === undefined) lineHeight = base.lineHeight;
  else if (/^inherit$/i.test(lhText)) lineHeight = parent.lineHeight;
  else if (/^-?[\d.]+$/.test(lhText.trim())) lineHeight = { kind: 'ratio', value: Number.parseFloat(lhText) };
  else {
    const px = lengthPx(lhText, size);
    lineHeight = Number.isNaN(px) ? { kind: 'normal' } : { kind: 'px', value: px };
  }
  const lsText = read('letter-spacing');
  let letterSpacing: number;
  if (lsText === undefined) letterSpacing = base.letterSpacing;
  else if (/^inherit$/i.test(lsText)) letterSpacing = parent.letterSpacing;
  else {
    const px = lengthPx(lsText, size, 'number');
    letterSpacing = Number.isNaN(px) ? 0 : px;
  }
  const tt = read('text-transform');
  const transform = tt === undefined ? base.transform : /^inherit$/i.test(tt) ? parent.transform : tt.toLowerCase();
  return { family: fontFamily, size, weight, italic, lineHeight, letterSpacing, transform };
}


const PAGE_SELECTORS = new Set([':root', 'html', 'body']);
const FOLLOWS_PARENT = new Set(['inherit', 'currentcolor']);
const MONO_HINTS = ['mono', 'courier', 'consolas', 'menlo'];

/** A font stack as a family name and the kind of face it falls back to. */
export function familyOf(stack: string): FontFamily {
  const names = stack.split(',').slice(0, 12).map((each) => each.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean);
  const joined = names.join(',').toLowerCase();
  const generic = MONO_HINTS.some((hint) => joined.includes(hint)) ? 'mono' : /\bserif\b/.test(joined.replace(/sans-serif/g, '')) || /georgia|times/.test(joined) ? 'serif' : 'sans';
  const first = names[0] ?? '';
  return { name: isGenericFace(first) ? '' : first, generic };
}

const round = (n: number, digits: number): number => Number(n.toFixed(digits));

export function lookOf(type: TypeState): TypeLook {
  const ratio = type.lineHeight.kind === 'normal' ? 1.2 : type.lineHeight.kind === 'ratio' ? type.lineHeight.value : type.lineHeight.value / type.size;
  return {
    family: familyOf(type.family),
    fontSize: round(type.size, 4),
    fontWeight: type.weight,
    italic: type.italic,
    lineHeight: round(ratio, 6),
    letterSpacing: round(type.letterSpacing, 4),
    ...(type.transform !== 'none' ? { textTransform: type.transform } : {}),
  };
}

/** Large text by the usual rule: 24px, or 18.66px bold. */
export const isLargeType = (type: TypeState): boolean => type.size >= 24 || (type.size >= 18.66 && type.weight >= 700);

/* -------------------------------- analysis -------------------------------- */

export interface AnalyzeOptions {
  /** The artboard's markup in the file; only it is rewritten. */
  span: readonly [number, number];
  /** Props with a color editor: their default colors, by name. */
  holes?: Readonly<Record<string, string>>;
  /** Page-level sheets. */
  bare?: readonly (readonly [number, number])[];
  /** Variables installed design systems give the artboard, by name without `--`. */
  vars?: ReadonlyMap<string, SystemVar>;
}

/** A font stack with its `var()`s read: a system's stack, else the fallback of a name the page leaves unset. */
function fontStack(value: string, vars: ReadonlyMap<string, SystemVar>, declared: ReadonlyMap<string, number>): string | undefined {
  let out = value;
  for (let hop = 0; hop < MAX_VAR_HOPS; hop++) {
    const at = out.indexOf('var(');
    if (at < 0) return out;
    const ref = readVarRef(out, at);
    if (!ref || declared.has(ref.name)) return undefined;
    const stack = vars.get(ref.name)?.value ?? (ref.fallback ? out.slice(ref.fallback.start, ref.fallback.end) : undefined);
    if (stack === undefined) return undefined;
    out = out.slice(0, ref.start) + stack + out.slice(ref.end);
  }
  return undefined;
}

export function analyze(html: string, options: AnalyzeOptions): Analysis {
  const s = scan(html, options.bare ?? []);
  const [spanStart, spanEnd] = options.span;
  const inSpan = (at: number): boolean => at >= spanStart && at < spanEnd;
  const matcher = new Matcher();
  const applied = new Map<El, Applied[]>();
  const bases = new Map<Rule, El[]>();
  const matched = new Set<Rule>();
  let copies = 0;

  const svgMemo = new Map<El, Decl[]>();
  const svgDecls = (el: El): Decl[] => {
    let list = svgMemo.get(el);
    if (!list) {
      list = within(el, new Set(['svg']))
        ? SVG_PAINTS.flatMap((name) => {
            const attr = el.attrs.get(name);
            return attr && attr.value.trim() ? [{ prop: name, value: attr.value, start: attr.valueStart, end: attr.valueEnd, important: false, quote: attr.quote }] : [];
          })
        : [];
      svgMemo.set(el, list);
    }
    return list;
  };

  const cascade = (el: El): void => {
    const list: (Applied & { order: number })[] = [];
    for (const rule of s.rules) {
      const hits = rule.complexes.filter((complex) => matcher.matches(el, complex));
      if (!hits.length) continue;
      matched.add(rule);
      const live = hits.filter((complex) => !complex.state);
      if (rule.state || !live.length) {
        bases.set(rule, [...(bases.get(rule) ?? []), el]);
        continue;
      }
      const specificity = Math.max(...live.map((complex) => complex.specificity));
      for (const decl of rule.decls) list.push({ decl, rule, specificity, own: false, order: rule.index });
      copies += rule.decls.length;
      if (copies > MAX_COPIES) throw new AnalysisLimit('copies');
    }
    list.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
    const own = [...svgDecls(el), ...el.inline].map((decl): Applied => ({ decl, specificity: Number.POSITIVE_INFINITY, own: true }));
    applied.set(el, [...own.slice(0, svgDecls(el).length), ...list, ...own.slice(svgDecls(el).length)]);
  };
  for (const el of s.els) cascade(el);

  // Ghosts: an element each unmatched class rule would style, so its colors are read in a likely place.
  const top = topLevel(s);
  const host = top[0] ?? s.els.find((el) => el.tag === 'body');
  if (host) {
    const made = new Set<string>();
    for (const rule of s.rules) {
      if (rule.state || matched.has(rule)) continue;
      for (const complex of rule.complexes) {
        if (complex.state) continue;
        const last = complex.parts[complex.parts.length - 1]!;
        if (!last.classes.length) continue;
        const key = `${last.tag ?? 'div'}.${[...last.classes].sort().join('.')}`;
        if (made.has(key)) continue;
        made.add(key);
        let parent: El = host;
        if (complex.parts.length > 1) {
          const lead: Complex = { ...complex, parts: complex.parts.slice(0, -1), joins: complex.joins.slice(0, -1) };
          parent = s.els.find((el) => matcher.matches(el, lead)) ?? host;
        }
        const ghost: El = {
          index: s.els.length,
          tag: last.tag ?? 'div',
          parent,
          kids: [],
          attrs: new Map(),
          start: -1,
          nameEnd: -1,
          text: 1,
          classes: [...last.classes],
          inline: [],
          ghost: true,
        };
        parent.kids.push(ghost);
        s.els.push(ghost);
      }
    }
    for (const el of s.els) if (el.ghost) cascade(el);
  }

  const marks = new Map<El, Map<string, string>>();
  for (const el of s.els) if (el.attrs.has('data-slots')) marks.set(el, readMarks(el));

  // Tokens.
  const holes = options.holes ?? {};
  const holeTokens = new Map<string, Token>();
  for (const [name, value] of Object.entries(holes)) {
    const hex = toHex(value);
    if (hex) holeTokens.set(name, { start: 0, end: 0, hex, raw: value, kind: 'hole', writable: false, effect: false });
  }
  const allDecls: { decl: Decl; rule?: Rule; el?: El }[] = [
    ...s.rules.flatMap((rule) => rule.decls.map((decl) => ({ decl, rule }))),
    ...s.els.flatMap((el) => [...svgDecls(el), ...el.inline].map((decl) => ({ decl, el }))),
  ];
  // Page variables, by name without `--`.
  const declared = new Map<string, number>();
  for (const { decl } of allDecls) if (decl.prop.startsWith('--')) declared.set(plainName(decl.prop.slice(2)), (declared.get(plainName(decl.prop.slice(2))) ?? 0) + 1);
  const vars = new Map<string, Token>();
  const aliases = new Map<string, { decl: Decl; rule: Rule }>();
  for (const { decl, rule } of allDecls) {
    if (!decl.prop.startsWith('--') || !rule || rule.state || !PAGE_SELECTORS.has(rule.selector.toLowerCase())) continue;
    const name = plainName(decl.prop.slice(2));
    if (declared.get(name) !== 1) continue;
    const hex = toHex(decode(decl.value));
    if (hex) vars.set(name, { start: decl.start, end: decl.end, hex, raw: decl.value, kind: 'var', writable: inSpan(decl.start), effect: false });
    else if (/^\s*var\(/.test(decl.value)) aliases.set(name, { decl, rule });
  }

  const made = new Map<number, Token>();
  const inSheet = (token: Token, rule: Rule | undefined): void => {
    if (!rule || (options.bare ?? []).some(([from, to]) => token.start >= from && token.start < to)) return;
    const close = html.startsWith('/*@', token.end) ? html.indexOf('*/', token.end + 3) : -1;
    const mark = close >= 0 && close + 2 <= token.end + 40 ? html.slice(token.end + 3, close) : '';
    token.sheet = isSlotName(mark) ? { end: close + 2, mark } : { end: token.end };
  };
  const tokenAt = (decl: Decl, rule: Rule | undefined, from: number, to: number, hex: string, more: Partial<Token> = {}): Token => {
    const start = decl.start + from;
    let token = made.get(start);
    if (!token) {
      token = { start, end: decl.start + to, hex, raw: decl.value.slice(from, to), kind: 'literal', writable: inSpan(start), effect: colorRoleOf(decl.prop) === 'effect', ...more };
      inSheet(token, rule);
      made.set(start, token);
    }
    return token;
  };
  let reads = 0;
  /** The color a `var()` shows: a page variable's, a system's, else its fallback. */
  const resolve = (ref: VarRef, text: string, decl: Decl, rule: Rule | undefined, hops: number): Token | undefined => {
    if (++reads > MAX_VAR_READS) throw new AnalysisLimit('vars');
    const page = vars.get(ref.name);
    if (page) return page;
    const alias = aliases.get(ref.name);
    if (alias) {
      const value = blankStrings(alias.decl.value);
      const next = readVarRef(value, value.indexOf('var('));
      return next && hops < MAX_VAR_HOPS ? resolve(next, value, alias.decl, alias.rule, hops + 1) : undefined;
    }
    if (declared.has(ref.name)) return undefined;
    const fallback = ref.fallback && decl.value.slice(ref.fallback.start, ref.fallback.end);
    const system = options.vars?.get(ref.name);
    const hex = system && toHex(system.value);
    if (system && hex) {
      const raw = fallback !== undefined && toHex(fallback) ? fallback : system.value;
      return tokenAt(decl, rule, ref.start, ref.end, hex, { raw, kind: 'var', system: true, ...(system.role ? { role: system.role } : {}) });
    }
    if (!ref.fallback) return undefined;
    if (text.startsWith('var(', ref.fallback.start)) {
      const next = readVarRef(text, ref.fallback.start);
      return next && hops < MAX_VAR_HOPS ? resolve(next, text, decl, rule, hops + 1) : undefined;
    }
    const plain = toHex(fallback!);
    return plain ? tokenAt(decl, rule, ref.fallback.start, ref.fallback.end, plain) : undefined;
  };

  const tokensOf = new Map<Decl, Occurrence[]>();
  const tokens = new Set<Token>();
  const fonts = new Map<Decl, string>();
  let unread = false;
  for (const { decl, rule } of allDecls) {
    if (decl.prop === 'font-family' && options.vars && decl.value.includes('var(')) {
      const stack = fontStack(decl.value, options.vars, declared);
      if (stack !== undefined) fonts.set(decl, stack);
    }
    const role = colorRoleOf(decl.prop);
    if (role === undefined || decl.start < 0 || decl.value.length > 2000) continue;
    const blanked = blankStrings(decl.value);
    const spans = toneSpans(blanked);
    const found: { at: number; length: number; token: Token; tone?: Exclude<Tone, 'fixed'> }[] = [];
    const add = (at: number, length: number, token: Token): void => {
      const tone = toneAt(spans, at);
      if (tone !== 'fixed') found.push({ at, length, token, ...(tone ? { tone } : {}) });
    };
    let past = 0;
    for (const m of blanked.matchAll(TOKEN)) {
      const text = m[0];
      const at = m.index;
      if (at < past) continue;
      if (m[1] !== undefined) {
        const ref = takesColor(blanked, at) ? readVarRef(blanked, at) : undefined;
        if (!ref) continue;
        const token = resolve(ref, blanked, decl, rule, 0);
        // A fallback that is more than one color is read for the colors in it.
        const open = !token && ref.fallback !== undefined && !declared.has(ref.name);
        past = open ? ref.fallback!.start : ref.end;
        if (token) add(at, ref.end - at, token);
        else if (!open && (role === 'text' || role === 'fill')) unread = true;
      } else if (m[2] !== undefined) {
        const token = holeTokens.get(m[2]);
        if (token) add(at, text.length, token);
      } else {
        if (/^[A-Za-z]+$/.test(text)) {
          if (!NAMED.has(text.toLowerCase())) continue;
          const before = decl.value[at - 1];
          const after = decl.value[at + text.length];
          if ((before !== undefined && /[\w\-#.]/.test(before)) || (after !== undefined && /[\w\-(]/.test(after))) continue;
        }
        const hex = toHex(text);
        if (hex) add(at, text.length, tokenAt(decl, rule, at, at + text.length, hex, { raw: text }));
      }
    }
    if (!found.length) continue;
    const layers = decl.prop === 'box-shadow' ? ringLayers(decl.value, found) : [];
    tokensOf.set(
      decl,
      found.map(({ at, token, tone }) => ({ token, ring: layers.find((layer) => at >= layer.from && at <= layer.to)?.ring ?? false, ...(tone ? { tone } : {}) })),
    );
    for (const each of found) tokens.add(each.token);
  }

  const analysis: Analysis = {
    ...s,
    span: options.span,
    ground: '#ffffff',
    page: '#ffffff',
    applied,
    bases,
    tokensOf,
    tokens: [...tokens].sort((a, b) => a.start - b.start),
    marks,
    fonts,
    unread,
    shown: new Map(),
    keep: new Set(),
  };
  analysis.shown = walk(analysis);
  analysis.page = pageGround(analysis);
  return analysis;
}

/** The declarations that win, by property (`background-color` counts as `background`). */
export function effective(list: readonly Applied[], read?: (decl: Decl) => string | undefined): Map<string, Applied> {
  const out = new Map<string, Applied>();
  for (const entry of list) {
    if (read && read(entry.decl) === undefined) continue;
    const prop = entry.decl.prop === 'background-color' ? 'background' : entry.decl.prop;
    const was = out.get(prop);
    if (was && was.decl.important && !entry.decl.important) continue;
    out.set(prop, entry);
  }
  return out;
}

/** The color a `color` declaration gives text: its first that isn't a tint. */
export const textOccurrence = (list: readonly Occurrence[] | undefined): Occurrence | undefined => list?.find((each) => each.tone !== 'tint') ?? list?.[0];

/** The color a background reads as: its first opaque one that isn't a tint; of an even mix, the half closer to what is behind. */
function opaqueToken(a: Analysis, entry: Applied | undefined, hexOf: (token: Token) => string, behind: string): Token | undefined {
  if (!entry) return undefined;
  const [first, next] = (a.tokensOf.get(entry.decl) ?? []).filter((each) => each.tone !== 'tint' && SOLID.test(hexOf(each.token)));
  if (first?.tone === 'even' && next?.tone === 'even' && contrast(hexOf(next.token), behind) < contrast(hexOf(first.token), behind)) return next.token;
  return first?.token;
}

export function pageGround(a: Analysis, hexOf: (token: Token) => string = (token) => token.hex): string {
  for (const el of a.els) {
    if (el.tag !== 'body' && el.tag !== 'html') continue;
    const token = opaqueToken(a, effective(a.applied.get(el) ?? []).get('background'), hexOf, a.ground);
    if (token) return hexOf(token);
  }
  return a.ground;
}

/**
 * What every element shows, reading through `reader`. `restate` sees each element as it is reached; when it
 * returns, the element is shown with that color and the styles `reader` now states for it, and so are its children.
 */
export function walk(a: Analysis, reader: Reader = {}, restate?: (el: El, shown: Shown, parent: Shown) => { color?: string } | undefined): Map<El, Shown> {
  const shown = new Map<El, Shown>();
  const valueOf = (decl: Decl): string => {
    const written = reader.value?.(decl);
    return decode(written !== undefined && written !== decl.value ? written : (a.fonts.get(decl) ?? decl.value));
  };
  const hexOf = (token: Token): string => reader.hex?.(token) ?? token.hex;
  const page = pageGround(a, hexOf);
  const rootShown: Shown = { color: '#000000', held: false, on: page, inner: page, innerHeld: false, type: ROOT_TYPE };
  const visit = (el: El, parent: Shown): void => {
    const decls = effective(a.applied.get(el) ?? []);
    let stated = reader.stated?.(el);
    const read = (prop: string): string | undefined => stated?.[prop] ?? (decls.get(prop) ? valueOf(decls.get(prop)!.decl) : undefined);
    let color = parent.color;
    let colorMark = parent.colorMark;
    let held = parent.held;
    let colorRole = parent.colorRole;
    const colorDecl = decls.get('color');
    if (stated?.color !== undefined) {
      color = toHex(stated.color) ?? undefined;
      colorMark = undefined;
      colorRole = undefined;
      held = false;
    } else if (!colorDecl) {
      if (CONTROLS.has(el.tag)) {
        color = '#000000';
        colorMark = undefined;
        colorRole = undefined;
        held = false;
      }
    } else {
      const first = textOccurrence(a.tokensOf.get(colorDecl.decl));
      if (first) {
        color = hexOf(first.token);
        held = first.token.kind === 'hole';
        colorRole = first.token.role;
        colorMark = colorDecl.own ? a.marks.get(el)?.get('color') : first.token.sheet?.mark;
      } else if (!FOLLOWS_PARENT.has(valueOf(colorDecl.decl).toLowerCase())) {
        color = undefined;
        colorMark = undefined;
        colorRole = undefined;
        held = false;
      }
    }
    let inner = parent.inner;
    let innerHeld = parent.innerHeld;
    const solidBg = opaqueToken(a, decls.get('background'), hexOf, parent.inner);
    if (solidBg) {
      inner = hexOf(solidBg);
      innerHeld = solidBg.kind === 'hole';
    }
    const type = nextType(el, parent.type, read);
    let me: Shown = { color, ...(colorMark !== undefined ? { colorMark } : {}), ...(colorRole !== undefined ? { colorRole } : {}), held, on: parent.inner, inner, innerHeld, type };
    const changed = restate?.(el, me, parent);
    if (changed) {
      stated = reader.stated?.(el);
      me = { ...me, color: changed.color ?? me.color, held: false, type: nextType(el, parent.type, read) };
    }
    shown.set(el, me);
    for (const kid of el.kids) visit(kid, me);
  };
  for (const kid of a.root.kids) visit(kid, rootShown);
  return shown;
}

/** The closest small `<svg>` (an icon) an element is in. */
function inIcon(el: El): boolean {
  for (let p: El | null = el; p; p = p.parent) {
    if (p.tag !== 'svg') continue;
    const size = Math.max(Number.parseFloat(p.attrs.get('width')?.value ?? '') || 0, Number.parseFloat(p.attrs.get('height')?.value ?? '') || 0);
    return size <= 64;
  }
  return false;
}

/** The color use of an element's text, when it shows text in a color of its own reading. */
export function textColorUse(a: Analysis, el: El): ColorUse | undefined {
  const shown = a.shown.get(el);
  if (!shown || shown.color === undefined || shown.held || shown.innerHeld || within(el, HIDDEN)) return undefined;
  const decls = (a.applied.get(el) ?? []).map((entry) => entry.decl);
  const paintsText = decls.some((decl) => (decl.prop === 'fill' || decl.prop === 'stroke') && decl.value.toLowerCase() === 'currentcolor');
  if (!(el.text > 0 || paintsText || decls.some((decl) => decl.prop === 'color'))) return undefined;
  const small = el.text > 0 && !isLargeType(shown.type);
  const use: ColorUse = { value: shown.color, prop: 'text', on: shown.inner, ...(small ? { small: true } : {}), ...(shown.colorMark !== undefined ? { mark: shown.colorMark } : {}), ...(shown.colorRole !== undefined ? { role: shown.colorRole } : {}) };
  return a.keep.has(solid(use.value)) ? { ...use, keep: true } : use;
}

/** The type of an element's text, when it can be read. */
export function typeUse(a: Analysis, el: El): TypeUse | undefined {
  const shown = a.shown.get(el);
  if (!shown || within(el, HIDDEN) || within(el, SVG) || Number.isNaN(shown.type.size) || /\{\{|\(/.test(shown.type.family)) return undefined;
  const look = lookOf(shown.type);
  if (look.family.name !== '' && !isPlainFamily(look.family.name)) return undefined;
  const mark = a.marks.get(el)?.get('type');
  return { ...look, ...(mark !== undefined ? { mark } : {}) };
}

const SVG = new Set(['svg']);

export interface Uses {
  colors: ColorUse[];
  texts: { use: TypeUse; el: El }[];
  /** Per token, its uses in the order they were found. */
  usesOf: Map<Token, ColorUse[]>;
}

/** One color use per token where it applies, then the text color of each element showing text. */
export function collectUses(a: Analysis): Uses {
  const colors: ColorUse[] = [];
  const usesOf = new Map<Token, ColorUse[]>();
  const top = topLevel(a);
  const lone = top.length === 1 ? top[0] : undefined;
  const add = (use: ColorUse, token?: Token): void => {
    if (colors.length >= MAX_USES) throw new AnalysisLimit('uses');
    const kept = a.keep.has(solid(use.value)) ? { ...use, keep: true } : use;
    colors.push(kept);
    if (token) {
      const list = usesOf.get(token);
      if (list) list.push(kept);
      else usesOf.set(token, [kept]);
    }
  };
  // Per declaration, the elements it reaches.
  const reach = new Map<Decl, El[]>();
  for (const el of a.els)
    for (const entry of a.applied.get(el) ?? []) {
      const list = reach.get(entry.decl);
      if (list) list.push(el);
      else reach.set(entry.decl, [el]);
    }
  const ownDecl = new Set<Decl>();
  for (const el of a.els) for (const entry of a.applied.get(el) ?? []) if (entry.own) ownDecl.add(entry.decl);
  const record = (decl: Decl, index: number, occurrence: Occurrence, el: El | undefined, shown: Shown, own: boolean): void => {
    const token = occurrence.token;
    if (!token.writable) return;
    /** A color in a `color` declaration that isn't the text's fills something. */
    const extra = decl.prop === 'color' && occurrence !== textOccurrence(a.tokensOf.get(decl));
    const role = colorRoleOf(decl.prop);
    if (role === undefined) return;
    let prop: UseProp;
    if (role === 'effect') {
      if (!(decl.prop === 'box-shadow' && occurrence.ring)) return;
      prop = 'line';
    } else prop = extra ? 'fill' : role;
    if (el && (decl.prop === 'fill' || decl.prop === 'stroke') && inIcon(el)) prop = 'text';
    if (prop === 'fill' && el && !extra && occurrence.tone !== 'tint' && (el.tag === 'body' || el.tag === 'html' || (el === lone && !hasAlpha(token.hex) && decl.prop.startsWith('background')))) prop = 'ground';
    if (prop === 'line' && solid(token.hex) === shown.on) prop = 'fill';
    const mark = own ? (el ? a.marks.get(el)?.get(index > 0 || extra ? `${decl.prop}.${index}` : decl.prop) : undefined) : token.sheet?.mark;
    const on = prop === 'ground' ? undefined : prop === 'text' ? shown.inner : shown.on;
    add({ value: token.hex, prop, ...(on !== undefined ? { on } : {}), ...(mark !== undefined ? { mark } : {}), ...(token.role !== undefined ? { role: token.role } : {}) }, token);
  };
  const fallback: Shown = { held: false, on: a.page, inner: a.page, innerHeld: false, type: ROOT_TYPE };
  const entries: { decl: Decl; rule?: Rule }[] = [];
  for (const rule of a.rules) for (const decl of rule.decls) entries.push({ decl, rule });
  for (const el of a.els) for (const entry of a.applied.get(el) ?? []) if (entry.own) entries.push({ decl: entry.decl });
  const byToken = new Map<Token, (() => void)[]>();
  const later = (token: Token, fn: () => void): void => {
    const list = byToken.get(token);
    if (list) list.push(fn);
    else byToken.set(token, [fn]);
  };
  const seen = new Set<Decl>();
  for (const { decl, rule } of entries) {
    if (seen.has(decl)) continue;
    seen.add(decl);
    const occurrences = a.tokensOf.get(decl);
    if (!occurrences) continue;
    const els = reach.get(decl);
    occurrences.forEach((occurrence, index) => {
      if (rule && (rule.state || !els)) {
        const base = a.bases.get(rule)?.[0];
        const baseShown = base ? a.shown.get(base)! : fallback;
        const bg = effective(rule.decls.map((d) => ({ decl: d, rule, specificity: 0, own: false }))).get('background');
        const ownBg = bg ? a.tokensOf.get(bg.decl)?.filter((each) => each.tone !== 'tint' && SOLID.test(each.token.hex)).at(-1) : undefined;
        const shown: Shown = { ...baseShown, inner: ownBg ? ownBg.token.hex : baseShown.inner };
        later(occurrence.token, () => record(decl, index, occurrence, base, shown, false));
        return;
      }
      if (decl.prop === 'color' && occurrence === textOccurrence(occurrences)) return;
      for (const el of els ?? []) later(occurrence.token, () => record(decl, index, occurrence, el, a.shown.get(el)!, ownDecl.has(decl)));
    });
  }
  for (const token of a.tokens) for (const fn of byToken.get(token) ?? []) fn();

  for (const el of a.els) {
    const use = textColorUse(a, el);
    if (use) add(use);
  }

  const texts: { use: TypeUse; el: El }[] = [];
  for (const el of a.els) {
    const use = el.text > 0 ? typeUse(a, el) : undefined;
    if (use) texts.push({ use, el });
  }
  return { colors, texts, usesOf };
}

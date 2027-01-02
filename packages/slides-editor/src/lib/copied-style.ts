/** Appearance copied by the paintbrush. Placement, wrapping, content and list counters stay with the destination. */
import {
  TEXT_DEFAULTS, canFlipPicture, connectorAtWidth, dropLineLook, isTextual, mapRuns, parseBackground, parseDeclaration, patchStyle,
  type ConnectorNode, type CssProperty, type ImageNode, type LineLook, type ShapeNode, type SlideNode, type StyleMap, type TextTag,
  type WordsLook, type Marks, type StylePatch,
} from '@openartifactsai/slides-core';
import { connectorStroke, parseStroke } from '../render/geometry.ts';
import { isOutlinedPicture } from './box-look.ts';
import { elementKindOf } from './style.ts';
import { restyledTable } from './whole-type.ts';

const frame: CssProperty[] = ['background', 'border', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius'];
const effects: CssProperty[] = ['opacity', 'box-shadow', 'filter', 'backdrop-filter', 'mix-blend-mode'];
const letters: CssProperty[] = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'text-transform',
  'font-variant-numeric', 'text-decoration', 'text-shadow', '-webkit-text-stroke', 'color', 'text-align',
];
const chartLetters: CssProperty[] = ['font-family', 'font-size', 'font-weight', 'color'];
const clip: CssProperty[] = ['background-clip', '-webkit-text-fill-color'];
const sourceDefaults = new Set(['font-family', 'font-variant-numeric', '-webkit-text-stroke', 'mix-blend-mode']);

export interface CopiedStyle {
  family: string;
  style: StyleMap;
  /** The properties looked at. One it has no value for is taken off an element of the same family. */
  read: readonly CssProperty[];
  tag?: TextTag;
  header?: string;
  /** Of a line. */
  dash?: number[];
  /** Of a still picture. */
  floor?: Pick<ImageNode, 'contactShadow' | 'reflection'>;
}

const isLine = (node: SlideNode): node is ConnectorNode | ShapeNode => node.kind === 'connector' || (node.kind === 'shape' && node.shape === 'line');

function family(node: SlideNode): string {
  if (isTextual(node)) return 'text';
  if (node.kind === 'shape') return node.shape === 'line' ? 'line' : 'box';
  if (node.kind === 'connector') return 'line';
  return node.kind;
}

function properties(node: SlideNode): CssProperty[] {
  if (family(node) === 'line') return ['color', 'border-width', 'border-style', ...effects];
  if (node.kind === 'chart') return chartLetters;
  return [
    ...(isOutlinedPicture(node) ? ['background'] as const : frame), ...effects,
    ...(isTextual(node) || node.kind === 'table' || node.kind === 'box' ? letters : ['color'] as const),
    ...(isTextual(node) ? ['align-content', ...clip] as const : []),
  ];
}

export function copyAppearance(node: SlideNode): CopiedStyle {
  const style: StyleMap = {};
  const read = properties(node);
  for (const prop of read) if (node.style[prop] !== undefined) style[prop] = node.style[prop];
  const result: CopiedStyle = { family: family(node), style, read };
  if (node.kind === 'text') result.tag = node.tag;
  if (node.kind === 'table' || isTextual(node)) {
    const defaults = TEXT_DEFAULTS[result.tag ?? 'p'];
    style['font-size'] ??= `${defaults.fontSize}px`;
    style['font-weight'] ??= String(defaults.fontWeight);
    style['line-height'] ??= String(defaults.lineHeight);
  }
  if (node.kind === 'table' && node.rows[0]?.cells[0]?.tag === 'th') {
    result.header = node.rows[0].style['font-weight'] ?? node.rows[0].cells[0].style['font-weight'];
  }
  if (node.kind === 'shape' && node.shape === 'line') {
    const border = parseStroke(node.style.border);
    style.color = border?.color ?? node.style.background ?? '#000000';
    style['border-width'] = `${border?.width ?? 2}px`;
    style['border-style'] = border?.line === 'dashed' || border?.line === 'dotted' ? border.line : 'solid';
  } else if (node.kind === 'connector') {
    style['border-width'] ??= `${connectorStroke(node)}px`;
    style['border-style'] ??= 'solid';
    style.color ??= '#000000';
  }
  if (isLine(node) && node.dash) result.dash = node.dash;
  if (canFlipPicture(node)) result.floor = { contactShadow: node.contactShadow, reflection: node.reflection };
  return result;
}

/** A line with the custom dashes copied, or none. */
function dashedAs<N extends ConnectorNode | ShapeNode>(node: N, dash: number[] | undefined): N {
  const { dash: own, ...rest } = node;
  if (own?.join() === dash?.join()) return node;
  return (dash ? { ...rest, dash } : rest) as N;
}

/** A picture standing on the floor as the copied one does. */
function onFloor(node: ImageNode, floor: NonNullable<CopiedStyle['floor']>): ImageNode {
  const { contactShadow, reflection, ...rest } = node;
  if (contactShadow === floor.contactShadow && reflection === floor.reflection) return node;
  return {
    ...rest,
    ...(floor.contactShadow === undefined ? {} : { contactShadow: floor.contactShadow }),
    ...(floor.reflection === undefined ? {} : { reflection: floor.reflection }),
  };
}

function repeats(background: string | undefined): boolean {
  const parsed = background === undefined ? null : parseBackground(background);
  return parsed?.ok === true && parsed.value.gradient?.type === 'repeating-linear';
}

/** A text whose lines no longer keep a side or a line height of their own. */
const ownLines = <N extends { lineLooks?: Array<LineLook | null> }>(node: N): N => dropLineLook(dropLineLook(node, 'align'), 'line');

/** Copyable properties are filtered through the declaration table of the receiving element. */
export function applyAppearance(node: SlideNode, copied: CopiedStyle, families: ReadonlySet<string>): SlideNode {
  const faces = new Set([...families].map((name) => name.toLowerCase()));
  const same = family(node) === copied.family;
  const paint = copied.style;
  const patch: StylePatch = {};
  const source = node.origin !== undefined;
  const allowed = properties(node);
  if (same && copied.family === 'line' && node.kind === 'shape') {
    patch.border = `${paint['border-width']} ${paint['border-style']} ${paint.color}`;
    patch.background = undefined;
  }
  for (const prop of allowed) {
    if (family(node) === 'line' && node.kind === 'shape' && !effects.includes(prop)) continue;
    if (prop === 'color' && !same && (family(node) === 'line' || copied.family === 'line')) continue;
    if (paint['background-clip'] && !isTextual(node) && prop === 'background') continue;
    // A shape cannot draw a pattern.
    if (prop === 'background' && node.kind === 'shape' && repeats(paint.background)) continue;
    const value = paint[prop];
    if (value === undefined) {
      if (!same || !copied.read.includes(prop) || (source && (sourceDefaults.has(prop) || (prop === 'color' && node.kind === 'table')))) continue;
      if (node.style[prop] !== undefined) patch[prop] = undefined;
      continue;
    }
    const result = parseDeclaration(prop, value, {
      element: elementKindOf(node), pinned: true, flowChild: false, gridChild: false, faces,
      display: 'flex', direction: 'column', shape: node.kind === 'shape' ? node.shape : undefined,
    });
    if (result.ok) for (const [name, canonical] of result.set) patch[name] = canonical;
  }
  const floor = node.kind === 'image' && canFlipPicture(node) ? copied.floor : undefined;
  if (!Object.keys(patch).length && !floor) return node;
  const style = patchStyle(node.style, patch);
  let next = { ...node, style } as SlideNode;
  const width = parseFloat(patch['border-width'] ?? '');
  if (node.kind === 'connector' && width > 0) next = { ...connectorAtWidth(node, width), style };
  if (isLine(next) && (patch['border-style'] || patch.border)) next = dashedAs(next, copied.dash);
  if (floor && next.kind === 'image') next = onFloor(next, floor);
  if (same && node.kind === 'table' && node.rows[0]?.cells[0]?.tag === 'th' && (copied.header || !source)) {
    const [first, ...rows] = node.rows;
    next = { ...node, style, rows: [{ ...first!, style: patchStyle(first!.style, { 'font-weight': copied.header }) }, ...rows] };
  }
  if (node.kind === 'table' && next.kind === 'table') next = restyledTable(node, next);
  if (same && isTextual(next)) {
    if (next.kind === 'text' && copied.tag && !source) next = { ...next, tag: copied.tag };
    next = mapRuns(next, (runs) => runs.map((run) => {
      const { color: _color, look: _look, regular: _regular, u: _underline, ...marks } = run.marks ?? {};
      return { text: run.text, marks };
    }));
    if (next.kind === 'textbox') next = { ...next, blocks: next.blocks.map((block) => ownLines(block)) };
    else if (next.kind === 'text' || next.kind === 'list') next = ownLines(next);
  }
  return JSON.stringify(next) === JSON.stringify(node) ? node : next;
}

/** A selected word can carry its own type and color. A hyperlink, with its line on or off, always belongs to the original words. */
export function paintedMarks(look: CopiedStyle, previous?: Marks): Marks {
  const font: WordsLook = {};
  for (const prop of ['font-size', 'font-family', 'font-weight', 'font-style', 'letter-spacing', 'text-transform', 'line-height'] as const) {
    if (look.style[prop]) font[prop] = look.style[prop];
  }
  const decoration = look.style['text-decoration'] ?? '';
  if (decoration.includes('line-through')) font['text-decoration-line'] = 'line-through';
  const { href, plainLink, math } = previous ?? {};
  return { href, plainLink, math, color: look.style.color, u: decoration.includes('underline') || undefined, look: font };
}

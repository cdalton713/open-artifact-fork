/** What every part of a chart is drawn on: the room that is left, the marks so far, and the SVG they are written in. */

import { CHART_LINE, type TextWidth } from './labels.ts';
import type { ChartSpec } from './model.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Side = 'top' | 'right' | 'bottom' | 'left';
export type Point = readonly [number, number];

export interface ChartLabelHit {
  target:
    | { part: 'title' }
    | { part: 'xTitle' }
    | { part: 'yTitle' }
    | { part: 'y2Title' }
    | { part: 'series'; index: number }
    | { part: 'category'; index: number }
    | { part: 'value'; series: number; index: number }
    | { part: 'label'; series: number; index: number };
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A value's label as it was drawn. */
export interface ChartValueLabel {
  series: number;
  row: number;
  lines: readonly string[];
  color: string;
  /** How far it stands from the middle of its bar, in px. */
  fromMiddle?: Point;
}

export interface Sheet {
  readonly chart: ChartSpec;
  readonly width: number;
  readonly height: number;
  /** Text size of the chart; its own settings may give a part another one. */
  readonly size: number;
  readonly ink: string;
  /** The whole chart is written in bold, as far as its settings do not say otherwise. */
  readonly bold: boolean;
  readonly ground: string;
  /** Color of names, numbers and the legend. */
  readonly quiet: string;
  readonly axis: string;
  readonly grid: string;
  readonly joint: string;
  /** Width of a thin line. */
  readonly hair: number;
  readonly centered: boolean;
  readonly locale: string;
  readonly measure: TextWidth;
  /** The box that title, legend and axes leave for the plot. */
  readonly room: Box;
  /** Where `plot` puts the plot, in px. */
  readonly placed: Box | undefined;
  /** Drawn from the back to the front. */
  readonly behind: string[];
  readonly marks: string[];
  readonly labels: string[];
  readonly hits: ChartLabelHit[];
  readonly valueLabels: ChartValueLabel[];
  /** The boxes of the value labels drawn so far. */
  readonly taken: Box[];
  /** Whether the current build step already shows a series, or one value of it. */
  reveals(series: number, row?: number): boolean;
}

/** Takes room away from one side of a box. */
export function cut(box: Box, side: Side, amount: number): void {
  if (side === 'left') box.x += amount;
  if (side === 'top') box.y += amount;
  if (side === 'left' || side === 'right') box.w -= amount;
  else box.h -= amount;
}

/** Reads `"x y"` or `"x y w h"`, given as shares of the chart, in px. */
export function placedAt(sheet: Pick<Sheet, 'width' | 'height'>, shares: string | undefined): Box | undefined {
  const parts = shares?.split(' ');
  const px = (index: number, side: number): number => Number(parts?.[index] ?? 0) * side;
  return parts && { x: px(0, sheet.width), y: px(1, sheet.height), w: px(2, sheet.width), h: px(3, sheet.height) };
}

export const within = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));
export const greatest = (numbers: readonly number[]): number => numbers.reduce((most, n) => Math.max(most, n), 0);
export const sum = (numbers: readonly number[]): number => numbers.reduce((total, n) => total + n, 0);

export function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function num(n: number): string {
  return String(Math.round(n * 100) / 100);
}

export const pair = ([x, y]: Point): string => `${num(x)} ${num(y)}`;

export interface TextLook {
  size: number;
  color: string;
  /** As the rest of the chart when left out. */
  bold?: boolean;
  anchor?: 'start' | 'middle' | 'end';
}

/** How far a line's baseline lies below its middle, in font sizes. */
const BASELINE = 0.35;

function textTag(content: string, x: number, y: number, look: TextLook, attributes: string): string {
  const more = attributes ? ` ${attributes}` : '';
  const weight = look.bold === undefined ? '' : ` font-weight="${look.bold ? 600 : 400}"`;
  return `<text${more} x="${num(x)}" y="${num(y)}" text-anchor="${look.anchor ?? 'start'}" fill="${esc(look.color)}" font-size="${num(look.size)}"${weight}>${content}</text>`;
}

/** Lines of text below each other, the block centred on `middle`. */
export function textBlock(lines: readonly string[], x: number, middle: number, look: TextLook, attributes = ''): string {
  const leading = look.size * CHART_LINE;
  const first = middle - ((lines.length - 1) / 2) * leading + look.size * BASELINE;
  const content =
    lines.length === 1
      ? esc(lines[0]!)
      : lines.map((line, i) => `<tspan x="${num(x)}"${i === 0 ? '' : ` dy="${num(leading)}"`}>${esc(line)}</tspan>`).join('');
  return textTag(content, x, first, look, attributes);
}

/** A line of text that reads upwards, centred on a point. */
export function textUpwards(line: string, [x, y]: Point, look: TextLook, attributes = ''): string {
  const baseline = x + look.size * BASELINE;
  return textTag(esc(line), baseline, y, { ...look, anchor: 'middle' }, `${attributes} transform="rotate(-90 ${num(baseline)} ${num(y)})"`.trim());
}

/** A line of text that ends at a point and comes up to it at an angle. */
export function textTurned(line: string, [x, y]: Point, degrees: number, look: TextLook, attributes = ''): string {
  return textTag(esc(line), x, y, { ...look, anchor: 'end' }, `${attributes} transform="rotate(${degrees} ${num(x)} ${num(y)})"`.trim());
}

export interface Paint {
  fill?: string;
  stroke?: string;
  width?: number;
  dash?: string;
}

function paintAttributes({ fill, stroke, width, dash }: Paint): string {
  let out = ` fill="${esc(fill ?? 'none')}"`;
  if (stroke !== undefined) out += ` stroke="${esc(stroke)}" stroke-width="${num(width ?? 1)}"`;
  if (dash !== undefined) out += ` stroke-dasharray="${dash}"`;
  return out;
}

const led = (attributes: string): string => (attributes ? ` ${attributes}` : '');

export function rectMark(box: Box, paint: Paint, attributes = ''): string {
  return `<rect${led(attributes)} x="${num(box.x)}" y="${num(box.y)}" width="${num(Math.max(0, box.w))}" height="${num(Math.max(0, box.h))}"${paintAttributes(paint)}/>`;
}

export function lineMark([x1, y1]: Point, [x2, y2]: Point, color: string, width: number, attributes = ''): string {
  return `<line${led(attributes)} x1="${num(x1)}" y1="${num(y1)}" x2="${num(x2)}" y2="${num(y2)}" stroke="${esc(color)}" stroke-width="${num(width)}"/>`;
}

export function pathMark(d: string, paint: Paint, attributes = ''): string {
  return `<path${led(attributes)} d="${d}"${paintAttributes(paint)}/>`;
}

/** Marks the part of the chart a shape or a text stands for. */
export const pointAttributes = (series: number, row?: number): string =>
  `data-chart-series="${series}"${row === undefined ? '' : ` data-chart-point="${row}"`}`;
export const nameAttributes = (part: 'series' | 'category', index: number): string => `data-chart-part="${part}" data-chart-index="${index}"`;

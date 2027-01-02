/** The colors a diagram is drawn again in: those it has, as long as they show on the slide. */

import { composite, contrastRatio, rgbaToHex, toRgba, type Rgba } from '../css/color.ts';
import { parseBorder, plainFill } from '../css/values.ts';
import type { BoxNode, SlideNode } from '../model.ts';
import { wordedNodes } from './step-lines.ts';
import { everyStep, type DiagramOutline, type DiagramPart, type OutlineStep } from './outline.ts';

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };
const READABLE = 4.5;
const VISIBLE = 1.1;

/** The first color that can be read on `background`; without one black, or white where that reads better. */
export function wordsColor(colors: ReadonlyArray<string | undefined>, background: Rgba): string {
  const read = colors.find((color) => {
    const parsed = color && toRgba(color);
    return parsed && contrastRatio(parsed, background) >= READABLE;
  });
  return read ?? (contrastRatio(WHITE, background) > contrastRatio(BLACK, background) ? '#ffffff' : '#000000');
}

function shows(color: string | undefined, background: Rgba): color is string {
  const parsed = color ? toRgba(color) : null;
  return parsed !== null && parsed.a > 0 && contrastRatio(parsed, background) >= VISIBLE;
}

/** What an element is painted in: its fill, else its outline, else the color of an icon or a line. */
function paintOf(node: SlideNode, background: Rgba): string | undefined {
  const { style } = node;
  const border = style.border ?? style['border-left'] ?? style['border-top'];
  const edge = border ? parseBorder(border) : undefined;
  const own = node.kind === 'icon' || node.kind === 'connector' ? style.color : undefined;
  return [plainFill(style.background), edge?.ok ? edge.value.color : undefined, own].find((color) => shows(color, background));
}

const opaque = (color: string, background: Rgba): string => {
  const parsed = toRgba(color);
  return parsed ? rgbaToHex(composite({ ...parsed, a: 1 }, background)) : color;
};

export interface Paint {
  /** The color of words that stand on the slide itself. */
  words: string;
  background: Rgba;
  /** The font the first words with one of their own are in. */
  font?: string;
  fillOf(step: OutlineStep | undefined): string;
}

const inheritedColor = (node: SlideNode): Array<string | undefined> => [
  ...wordedNodes(node).map((words) => words.style.color),
  ...(node.kind === 'box' ? [node.style.color, ...node.children.map((child) => child.style.color)] : []),
];

export function paintOfDiagram(diagram: BoxNode, outline: DiagramOutline, background: Rgba, accent: string): Paint {
  const steps = everyStep(outline.steps).map(({ step }) => step);
  const said = steps.flatMap(({ card }) => (card ? [card.node] : []));
  const stepPaint = (step: OutlineStep | undefined): string | undefined =>
    [step?.card, ...(step?.shown ?? [])].flatMap((part) => (part ? [paintOf(part.node, background)] : [])).find(Boolean);
  const painted = steps.map(stepPaint).filter((color) => color !== undefined);
  const any = (parts: readonly DiagramPart[]): string | undefined => parts.map(({ node }) => paintOf(node, background)).find(Boolean);
  const usual = painted.at(-1) ?? any([...steps.flatMap(({ onward, inward }) => [...onward, ...inward]), ...outline.over]) ?? accent;
  const font = [...said.flatMap((node) => [node.style['font-family'], ...wordedNodes(node).map((words) => words.style['font-family'])]), diagram.style['font-family']].find(Boolean);
  return {
    words: wordsColor([...said.flatMap(inheritedColor), diagram.style.color], background),
    background,
    ...(font ? { font } : {}),
    fillOf: (step) => opaque(stepPaint(step) ?? usual, background),
  };
}

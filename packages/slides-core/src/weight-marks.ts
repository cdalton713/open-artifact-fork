/** How bold text is, and turning bold on and off without losing the weight the text has of its own. */

import { TEXT_DEFAULTS } from './limits.ts';
import { editTextSubject, type ListNode, type Marks, type Run, type SlideNode, type StyleMap, type TextNode } from './model.ts';
import { cleanMarks, normalizeRuns } from './text.ts';

/** The lightest weight that counts as bold. */
const BOLD = 600;

const weightIn = (style: StyleMap | undefined): number | undefined => (style?.['font-weight'] === undefined ? undefined : Number(style['font-weight']));

/** The weight that turning bold on or off gives words that weigh `own` in text that weighs `base`. */
export function boldWeight(own: number, base: number, on: boolean): number {
  return [own, base].find((weight) => weight >= BOLD === on) ?? (on ? 700 : 400);
}

/** The weight words are drawn in, in text that weighs `base`. */
export function markedWeight(marks: Marks | undefined, base: number): number {
  return weightIn(marks?.look) ?? (marks?.b ? 700 : marks?.regular ? 400 : base);
}

/** Marks that leave words in the weight of the text around them. */
export function withoutWeight(marks: Marks): Marks {
  const { b: _bold, regular: _regular, look, ...rest } = marks;
  if (!look) return rest;
  const { 'font-weight': _weight, ...kept } = look;
  return { ...rest, look: kept };
}

/** The marks of words after turning bold on or off in text that weighs `base`; words already so are left as they are. */
export function withBold(marks: Marks | undefined, base: number, on: boolean): Marks | undefined {
  const own = markedWeight(marks, base);
  if (own >= BOLD === on) return marks;
  const weight = boldWeight(own, base, on);
  const next = withoutWeight(marks ?? {});
  if (weight === 700 && base !== 700) next.b = true;
  else if (weight === 400 && base !== 400) next.regular = true;
  else if (weight !== base) next.look = { ...next.look, 'font-weight': String(weight) };
  return cleanMarks(next);
}

function withWeight(style: StyleMap, weight?: number): StyleMap {
  const { 'font-weight': _weight, ...rest } = style;
  return weight === undefined ? rest : { ...rest, 'font-weight': String(weight) };
}

const usualWeight = (block: TextNode | ListNode, around: number): number => (block.kind === 'text' && block.tag !== 'p' ? TEXT_DEFAULTS[block.tag].fontWeight : around);

/** Every run of `node` that has words, with the weight of the text around it; for text without words, one empty run. */
function weighed(node: SlideNode, around = 400): Array<[Run, number]> {
  const words = (runs: readonly Run[], base: number): Array<[Run, number]> => runs.filter((run) => run.text.trim()).map((run) => [run, base]);
  switch (node.kind) {
    case 'text': {
      const base = weightIn(node.style) ?? usualWeight(node, around);
      const found = words(node.runs, base);
      return found.length ? found : [[{ text: '' }, base]];
    }
    case 'list': {
      const base = weightIn(node.style) ?? around;
      const found = node.items.flatMap((item) => words(item.runs, weightIn(node.levels?.[item.level ?? 0]) ?? base));
      return found.length ? found : [[{ text: '' }, base]];
    }
    case 'textbox':
      return node.blocks.flatMap((block) => weighed(block, weightIn(node.style) ?? around));
    case 'shape':
      return node.label ? weighed(node.label) : [];
    case 'box':
      return node.children.flatMap((child) => weighed(child));
    default:
      return [];
  }
}

/** True when all the words of a node are drawn bold. */
export function isAllBold(node: SlideNode): boolean {
  const all = weighed(node);
  const worded = all.filter(([run]) => run.text !== '');
  const counted = worded.length ? worded : all;
  return counted.length > 0 && counted.every(([run, base]) => markedWeight(run.marks, base) >= BOLD);
}

function runsWithoutWeight(runs: readonly Run[]): Run[] {
  return normalizeRuns(runs.map((run) => (run.marks ? { text: run.text, marks: withoutWeight(run.marks) } : run)));
}

/**
 * Bold on or off for the whole of a node: the weight goes on the box, and the
 * marks its words had for it go away. `around` is the weight of the box the
 * text stands in.
 */
export function setNodeBold(node: SlideNode, on: boolean, around = 400): SlideNode {
  switch (node.kind) {
    case 'shape':
      return editTextSubject(node, (label) => setNodeBold(label, on));
    case 'box':
      return { ...node, children: node.children.map((child) => setNodeBold(child, on)) };
    case 'text':
    case 'list':
    case 'textbox': {
      const usual = node.kind === 'textbox' ? around : usualWeight(node, around);
      const weight = boldWeight(weightIn(node.style) ?? usual, usual, on);
      const style = withWeight(node.style, weight === usual ? undefined : weight);
      if (node.kind === 'text') return { ...node, style, runs: runsWithoutWeight(node.runs) };
      if (node.kind === 'textbox') return { ...node, style, blocks: node.blocks.map((block) => setNodeBold(block, on, weight) as TextNode | ListNode) };
      const { levels: former = {}, ...list } = node;
      const levels = Object.fromEntries(Object.entries(former).flatMap(([level, look]) => {
        const kept = withWeight(look);
        return Object.keys(kept).length ? [[level, kept]] : [];
      }));
      return { ...list, style, items: node.items.map((item) => ({ ...item, runs: runsWithoutWeight(item.runs) })), ...(Object.keys(levels).length && { levels }) };
    }
    default:
      return node;
  }
}

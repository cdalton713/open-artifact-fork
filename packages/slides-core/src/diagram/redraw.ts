/** Whether a diagram may be drawn again from its steps, and what of it is not a step and stays. */

import type { BoxNode, SlideNode } from '../model.ts';
import type { Room } from '../off-slide.ts';
import { saysAnything } from './guess-marks.ts';
import { everyStep, linesIn, wordsOf, type DiagramOutline, type DiagramPart, type OutlineStep } from './outline.ts';
import { linesText } from './step-lines.ts';

/** A picture covering more than this part of the diagram is no ornament. */
const LARGE = 1 / 25;
/** A panel is what covers this part of it. */
const PANEL = 0.9;

const area = ({ box }: DiagramPart): number => box.w * box.h;
const isLine = (node: SlideNode): boolean => node.kind === 'connector' || node.kind === 'rule' || (node.kind === 'shape' && node.shape === 'line');

/** Whether an element shows something that is not in the words of the steps. */
export function showsMore(part: DiagramPart, room: Room): boolean {
  const { node } = part;
  switch (node.kind) {
    case 'shape':
      return node.link !== undefined;
    case 'text':
    case 'list':
    case 'textbox':
      return false;
    case 'icon':
    case 'svg':
      return node.link !== undefined || Boolean(node.kind === 'svg' && node.alt) || area(part) > room.w * room.h * LARGE;
    case 'box':
      return node.children.some((child) => showsMore({ ...part, node: child, box: { ...part.box, w: 0 } }, room));
    default:
      return !isLine(node);
  }
}

/** Whether an element of no step can stay where it is when the steps are drawn elsewhere. */
export function mayStay(part: DiagramPart, room: Room): boolean {
  const { node } = part;
  return isLine(node) || saysAnything(node) || node.kind === 'icon' || node.link !== undefined || showsMore(part, room) || area(part) > room.w * room.h * PANEL;
}

/** Three to six corners joined by straight lines: a shape the usual cards can stand in for. */
function isPlainOutline(outline: string): boolean {
  const corners = outline.match(/[ML]/g)?.length ?? 0;
  return !/[QC]/.test(outline) && (outline.match(/M/g)?.length ?? 0) === 1 && corners >= 3 && corners <= 6;
}

const CARD_LOOKS = /^(background|border(-radius)?)$/;

function isPlainCard({ node, role }: DiagramPart, marked: boolean): boolean {
  if (role === 'art' || role === 'substeps') return true;
  if (role === 'onward' || role === 'inward') return isLine(node) || (node.kind === 'shape' && !saysAnything(node));
  switch (node.kind) {
    case 'shape':
      return !node.lines?.length && !node.shades?.length && (node.outline ? isPlainOutline(node.outline) : !node.shape.startsWith('arrow-') && node.shape !== 'line');
    case 'text':
    case 'list':
    case 'textbox':
      return !marked || Object.keys(node.style).some((property) => CARD_LOOKS.test(property));
    case 'box':
      return holdsWordsOnly(node);
    default:
      return false;
  }
}

const holdsWordsOnly = (box: BoxNode): boolean =>
  box.children.every((child) => child.kind === 'text' || child.kind === 'list' || child.kind === 'textbox' || (child.kind === 'box' && holdsWordsOnly(child)));

/** Whether drawing the diagram again would lose nothing but its present look. */
export function mayRedraw(outline: DiagramOutline): boolean {
  const own = everyStep(outline.steps).flatMap(({ step }) => [...step.shown, ...step.onward, ...step.inward, ...(step.said ? [step.said] : [])]);
  return own.every((part) => isPlainCard(part, outline.marked)) && [...outline.behind, ...outline.over].every((part) => mayStay(part, outline.room));
}

/**
 * The elements of steps that a new drawing has no place for and that show more than the words of a step: they stay
 * where they are and belong to none. `gone` tells the steps that are no more, whose words go with them.
 */
export function leftovers(outline: DiagramOutline, used: ReadonlySet<SlideNode>, gone: (step: OutlineStep) => boolean): SlideNode[] {
  return everyStep(outline.steps)
    .flatMap(({ step }) => step.shown.map((part) => ({ part, step })))
    .sort((a, b) => a.part.index - b.part.index)
    .flatMap(({ part, step }) => {
      const { node } = part;
      if (part === step.card || used.has(node)) return node.kind === 'box' && part === step.card && showsMore(part, outline.room) ? [withoutWords(node)] : [];
      if (showsMore(part, outline.room)) return [withoutStep(node)];
      const words = linesText(linesIn(node)).trim();
      return /\p{L}/u.test(words) && !gone(step) && words !== wordsOf(step) ? [withoutStep(node)] : [];
    });
}

export function withoutStep(node: SlideNode): SlideNode {
  const { diagramPart: _part, diagramLevel: _level, ...rest } = node;
  return rest;
}

/** What a card shows besides the words, which are in the new card with its id and its link. */
function withoutWords(box: BoxNode): SlideNode {
  const { id: _id, link: _link, children, ...rest } = box;
  const kept = children.flatMap((child): SlideNode[] => (child.kind === 'box' ? [withoutWords(child)] : saysAnything(child) ? [] : [child]));
  return withoutStep({ ...rest, children: kept });
}

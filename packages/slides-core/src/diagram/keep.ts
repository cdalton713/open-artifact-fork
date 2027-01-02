/**
 * An edit of the steps made in the drawing as it is: the cards that stay move over, and an added step looks like the
 * one beside it. Gives up on a drawing it cannot make out the order of.
 */

import { pinnedRectIn, pxValue, rotationOf, type Rect } from '../edit.ts';
import { isPinned, type ConnectorNode, type Marks, type Run, type SlideNode } from '../model.ts';
import { alongRow, asTree, inGrid, onRing, rowOf, takesTurns, type Branch, type Row } from './arrange.ts';
import { idGiver, identityOf, oneLineOf, starterLine, type DrawingRules } from './draw.ts';
import { usualGap } from './layout.ts';
import { everyStep, linesIn, refBox, type DiagramOutline, type DiagramPart, type OutlineStep } from './outline.ts';
import { formatPartMark, type PartRole, type StepPlace } from './part-mark.ts';
import type { PlanStep } from './plan.ts';
import { showsMore, withoutStep } from './redraw.ts';
import { joins, moveLine, moveMark, retarget, ringBend, type Hold, type Pair } from './rewire.ts';
import { linesText, withLinesChanged, withWordedNodes, type StepLine } from './step-lines.ts';

/** How much further in the steps under a step on a line start. */
const INDENT = 32;

interface Move {
  from: Rect;
  to: Rect;
}

/** A step of the edited diagram, with the old one whose elements it is drawn with. */
interface Member {
  step: PlanStep;
  place: StepPlace;
  source: OutlineStep;
  move: Move | null;
  /** The ids of the elements of `source` in this step. */
  ids: Map<string, string>;
  card?: SlideNode;
}

interface Group {
  members: Member[];
  old: readonly OutlineStep[];
  parent: Member | undefined;
  hold: Hold;
}

interface Emitted {
  place: StepPlace;
  index: number;
  copy: boolean;
  node: SlideNode;
}

const isDrawn = (step: OutlineStep): boolean => step.shown.length > 0;
const digits = (part: DiagramPart): string | null => /^\s*0*\d{1,3}\s*$/.exec(linesText(linesIn(part.node)))?.[0].trim() ?? null;

const isStill = ({ from, to }: Move): boolean => (['x', 'y', 'w', 'h'] as const).every((side) => Math.abs(from[side] - to[side]) < 0.005);

const carried = (box: Rect, { from, to }: Move): Rect => {
  const [sx, sy] = [from.w ? to.w / from.w : 1, from.h ? to.h / from.h : 1];
  return { x: to.x + (box.x - from.x) * sx, y: to.y + (box.y - from.y) * sy, w: box.w * sx, h: box.h * sy };
};

const isRound = ({ node, box }: DiagramPart): boolean =>
  node.kind === 'icon' || node.kind === 'image' || node.kind === 'svg' || (node.kind === 'shape' && node.shape === 'ellipse' && Math.abs(box.w - box.h) < 1);

/** An element with the step it is in. Pictures and circles keep their shape. */
function carry(part: DiagramPart, move: Move, room: Rect): SlideNode {
  const { node, box } = part;
  if (isStill(move) || !isPinned(node)) return node;
  const next = carried(box, move);
  const own = pinnedRectIn(node, room.w, room.h) ?? box;
  const quarter = Math.abs(rotationOf(node)) % 180 === 90;
  let [sx, sy] = [box.w ? next.w / box.w : 1, box.h ? next.h / box.h : 1];
  if (isRound(part)) sx = sy = Math.min(sx, sy);
  const [w, h] = quarter ? [own.w * sy, own.h * sx] : [own.w * sx, own.h * sy];
  const { right: _right, bottom: _bottom, ...style } = node.style;
  const sized = (value: number, was: number, given: boolean): string | undefined => (given || Math.abs(value - was) > 0.005 ? pxValue(value) : undefined);
  const width = sized(w, own.w, node.style.width !== undefined || node.style.right !== undefined);
  const height = sized(h, own.h, node.style.height !== undefined || node.style.bottom !== undefined);
  return {
    ...node,
    style: {
      ...style,
      left: pxValue(next.x + (next.w - w) / 2),
      top: pxValue(next.y + (next.h - h) / 2),
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
    },
  };
}

const withoutLink = (marks: Marks | undefined): Marks => {
  const { href: _href, plainLink: _plain, ...rest } = marks ?? {};
  return rest;
};

/** Words said in the look of a line that is there already. */
const inLookOf = (line: StepLine | undefined, runs: readonly Run[]): Run[] => {
  const base = withoutLink(line?.runs[0]?.marks);
  return runs.map((run) => ({ ...run, marks: { ...base, ...run.marks, ...(base.look ? { look: base.look } : {}) } }));
};

const withStarter = (node: SlideNode, words: string | undefined): SlideNode =>
  withWordedNodes(node, (text) => {
    if (text.kind === 'textbox') return text;
    const { starter: _starter, ...rest } = text;
    return words === undefined ? rest : { ...rest, starter: words };
  });

/** A copy of an element for an added step. A picture in it is another's, so it leaves its frame empty. */
function copyOf(node: SlideNode, ids: Map<string, string>, freshId: (old: string) => string): SlideNode {
  const own = identityOf(node);
  const copy = withoutStep(node);
  for (const key of Object.keys(own) as Array<keyof typeof own>) delete copy[key];
  delete copy.origin;
  if (node.id) {
    const id = ids.get(node.id) ?? freshId(node.id);
    ids.set(node.id, id);
    copy.id = id;
  }
  if (copy.kind === 'image') for (const key of ['src', 'alt', 'altKept', 'crop', 'video', 'unloaded'] as const) delete copy[key];
  if (copy.kind === 'shape') delete copy.ariaLabel;
  if (copy.kind === 'box') copy.children = copy.children.map((child) => copyOf(child, ids, freshId));
  return copy;
}

const sameSteps = (steps: readonly PlanStep[], old: readonly OutlineStep[]): boolean =>
  steps.length === old.length && steps.every(({ was, steps: under }, i) => was === old[i] && sameSteps(under, old[i]!.steps));

const flat = (steps: readonly PlanStep[], depth = 0): Array<{ step: PlanStep; depth: number }> =>
  steps.flatMap((step) => [{ step, depth }, ...flat(step.steps, depth + 1)]);

/** The outlines of cards that are drawn alike, whatever their size. */
const shapeOf = ({ card }: OutlineStep): string => (card?.node.kind === 'shape' ? `${card.node.shape} ${card.node.outline ?? ''}` : '');

class Given extends Error {}
const giveUp = (): never => {
  throw new Given();
};

/** The children of the diagram after the edit, each step's marked, or null. */
export function keepDrawing(outline: DiagramOutline, steps: readonly PlanStep[], children: readonly SlideNode[], rules: DrawingRules): SlideNode[] | null {
  try {
    return kept(outline, steps, children, rules);
  } catch (error) {
    if (error instanceof Given) return null;
    throw error;
  }
}

function kept(outline: DiagramOutline, steps: readonly PlanStep[], children: readonly SlideNode[], { starter, taken }: DrawingRules): SlideNode[] {
  const { kind, room } = outline;
  const page: Rect = { x: 0, y: 0, ...room };
  const everyOld = everyStep(outline.steps);
  const depthOfOld = new Map(everyOld.map(({ step, place }) => [step, place.length]));
  const count = everyOld.filter(({ step }) => isDrawn(step)).length;
  const giveId = idGiver(new Set([...taken, ...children.flatMap(idsIn)]));
  const freshId = (): string => giveId(undefined, count + 1);
  const parts: Emitted[] = [];
  const wires: Emitted[] = [];
  const groups: Group[] = [];
  const flows = everyOld.some(({ step }) => step.card && !isPinned(step.card.node));
  if (flows && everyOld.some(({ step }) => step.shown.some(({ node }) => isPinned(node)))) giveUp();
  if (!flows && !outline.sized) giveUp();

  const branches = kind === 'tree' && !flows && !sameSteps(steps, outline.steps) ? treeSlots() : null;

  function peers(depth: number): OutlineStep[] {
    return everyOld.filter(({ step, place }) => place.length === depth && isDrawn(step)).map(({ step }) => step);
  }

  const byTurns = (old: readonly OutlineStep[]): boolean => {
    const cards = old.flatMap((step) => (step.card ? [step.card.box] : []));
    return cards.length === old.length && takesTurns(old.map(refBox), cards);
  };

  /** Whose elements the `i`th step of a list is drawn with: its own, or those of one beside it, or next to that where steps take turns. */
  function sourceOf(list: readonly PlanStep[], i: number, depth: number, turns = false): { source: OutlineStep; own: boolean } {
    const mine = (step: PlanStep | undefined): OutlineStep | undefined => (step?.was && isDrawn(step.was) && depthOfOld.get(step.was) === depth ? step.was : undefined);
    const was = mine(list[i]);
    if (was) return { source: was, own: true };
    if (list[i]!.was?.shown.some((part) => showsMore(part, room))) giveUp();
    const beside = list.map((step, at) => ({ step: mine(step), away: Math.abs(at - i + 0.1) + (turns && (at - i) % 2 ? list.length : 0) })).filter(({ step }) => step).sort((a, b) => a.away - b.away)[0]?.step;
    return { source: beside ?? peers(depth)[0] ?? giveUp(), own: false };
  }

  function treeSlots(): Map<PlanStep, Rect> {
    const drawn = everyOld.filter(({ step }) => isDrawn(step));
    const order = drawn.map(({ step }) => step);
    const levels: number[][] = [];
    for (const [i, { place }] of drawn.entries()) (levels[place.length - 1] ??= []).push(i);
    const branchesOf = (list: readonly PlanStep[], depth: number): Branch[] =>
      list.map((step, i) => ({ like: order.indexOf(sourceOf(list, i, depth).source), steps: branchesOf(step.steps, depth + 1) }));
    if (order.length !== everyOld.length) giveUp();
    const boxes = asTree(order.map(refBox), levels, branchesOf(steps, 1), room) ?? giveUp();
    return new Map(flat(steps).map(({ step }, i) => [step, boxes[i]!]));
  }

  function slotsFor(list: readonly PlanStep[], sources: readonly OutlineStep[], old: readonly OutlineStep[], core: Rect | undefined): { slots: Rect[]; hold: Hold } {
    if (branches) return { slots: list.map((step) => branches.get(step)!), hold: 'sides' };
    const boxes = old.map(refBox);
    const ringed = kind === 'cycle' || kind === 'hub' || kind === 'venn';
    const hold = ringed ? 'way' : 'sides';
    if (list.length === old.length && list.every(({ was }, i) => was === old[i])) return { slots: boxes, hold };
    if (new Set(old.map(shapeOf)).size > 1 || old.some((step) => step.steps.some(isDrawn))) giveUp();
    const order = sources.map((source) => old.indexOf(source));
    const alike = boxes.every((box) => Math.abs(box.w - boxes[0]!.w) <= box.w / 20 && Math.abs(box.h - boxes[0]!.h) <= box.h / 20);
    if (list.length === old.length && alike && !byTurns(old)) {
      return { slots: boxes.map((box, i) => ({ ...box, w: boxes[order[i]!]!.w, h: boxes[order[i]!]!.h })), hold };
    }
    const row: Row = { axis: kind === 'list' || kind === 'pyramid' ? 'y' : 'x', gap: usualGap(room) };
    const inARow = (): Rect[] | null => alongRow(boxes, order, room, row, { firm: old.some((step) => step.onward.length > 0), level: byTurns(old) });
    const ring = (): Rect[] | null => onRing(boxes, list.length, core);
    const slots = ringed ? ring() ?? inARow() : inARow() ?? inGrid(boxes, list.length, room);
    if (slots) return { slots, hold: ringed && onRing(boxes, list.length, core) ? 'way' : 'sides' };
    return { slots: ring() ?? giveUp(), hold: 'way' };
  }

  function placeGroup(list: readonly PlanStep[], around: StepPlace, old: readonly OutlineStep[], parent: Member | undefined): void {
    const turns = !flows && byTurns(old);
    const found = list.map((_, i) => sourceOf(list, i, around.length + 1, turns));
    const sources = found.map(({ source }) => source);
    const { slots, hold } = flows ? { slots: null, hold: 'sides' as const } : slotsFor(list, sources, old, parent && refBox(parent.source));
    const numbers = numbering(old);
    const members = list.map((step, i): Member => {
      const { source, own } = found[i]!;
      const from = refBox(source);
      const slot = slots?.[i];
      const to = slot && parent?.move && !branches ? carried(slot, parent.move) : slot;
      const member: Member = { step, place: [...around, i], source, move: to ? { from, to } : null, ids: new Map() };
      drawStep(member, own, numbers?.(i));
      return member;
    });
    groups.push({ members, old, parent, hold });
  }

  /** How a list numbers its steps in badges of their own, if it does. */
  function numbering(old: readonly OutlineStep[]): ((i: number) => string) | null {
    const badges = old.map((step) => step.shown.map((part) => (part === step.card ? null : digits(part))).find((badge) => badge !== null));
    const first = Number(badges[0]);
    if (!badges.length || !badges.every((badge, i) => badge !== undefined && badge !== null && Number(badge) === first + i)) return null;
    const width = badges[0]!.startsWith('0') ? badges[0]!.length : 1;
    return (i) => String(first + i).padStart(width, '0');
  }

  function drawStep(member: Member, own: boolean, number: string | undefined): void {
    const { step, place, source, move, ids } = member;
    const emit = (part: DiagramPart, node: SlideNode, role: PartRole): void => {
      parts.push({ place, index: part.index, copy: !own, node: { ...withoutLevel(node), diagramPart: formatPartMark({ step: place, role }) } });
    };
    const base = (part: DiagramPart): SlideNode => {
      const node = move ? carry(part, move, page) : part.node;
      if (own) {
        for (const id of idsIn(node)) ids.set(id, id);
        return node;
      }
      if (part === source.card && step.was?.card?.node.id && part.node.id) ids.set(part.node.id, step.was.card.node.id);
      return copyOf(node, ids, freshId);
    };
    const drawnUnder = step.steps.length > 0 && (step.was?.steps.some(isDrawn) || (!step.was?.said && (kind === 'tree' || (kind === 'hub' && steps.length === 1 && place.length === 1))));
    const details = drawnUnder ? null : detailsOf(member, own);
    for (const part of source.shown) {
      let node = base(part);
      if (part === source.card) {
        if (!own) {
          const words = step.was?.lines ?? [starterLine(starter)];
          node = withStarter(
            withLinesChanged(node, (lines) => words.map((line, i) => ({ ...lines[Math.min(i, source.lines.length - 1)]!, runs: inLookOf(lines[0], line.runs) }))),
            step.was ? undefined : starter,
          );
          if (step.was) node = { ...node, ...identityOf(step.was.card?.node), ...(node.id ? { id: ids.get(part.node.id ?? '') ?? node.id } : {}) };
        }
        if (details?.inside) node = withLinesChanged(node, (lines) => [...lines.slice(0, own ? source.lines.length : (step.was?.lines.length ?? 1)), ...details.lines(lines)]);
        member.card = node;
        emit(part, node, details?.inside && step.steps.length ? 'whole' : part.role === 'whole' ? 'card' : part.role!);
        continue;
      }
      if (number !== undefined && digits(part) !== null) node = withLinesChanged(node, ([line]) => (line ? [{ ...line, runs: inLookOf(line, [{ text: number }]) }] : []));
      else if (!own && linesText(linesIn(node)).trim()) node = withLinesChanged(node, ([line]) => (line ? [{ ...line, runs: inLookOf(line, [{ text: starter }]) }] : []));
      emit(part, node, part.role!);
    }
    if (details?.holder && step.steps.length) emit(details.holder, details.box!(), 'substeps');
    if (drawnUnder) placeGroup(step.steps, place, step.was?.steps.filter(isDrawn) ?? [], member);
  }

  interface Details {
    inside: boolean;
    lines: (all: ReadonlyArray<StepLine & { text: number }>) => Array<StepLine & { text: number }>;
    holder?: DiagramPart;
    box?: () => SlideNode;
  }

  /** The steps under one that are said a line each, where the diagram says such steps. */
  function detailsOf({ step, source, move, ids }: Member, own: boolean): Details | null {
    const wanted = flat(step.steps);
    if (wanted.some(({ step: { was } }) => was && isDrawn(was) && was.shown.some((part) => showsMore(part, room)))) giveUp();
    const before = own ? source.said : undefined;
    if (!wanted.length && !before) return null;
    const host = before ?? (own ? undefined : source.said) ?? everyOld.find(({ step: { said } }) => said?.role === 'substeps')?.step.said;
    const inside = host ? host.role === 'whole' : true;
    const depths = new Map(everyOld.flatMap(({ step: old }) => (old.on ? [[old, depthOfOld.get(old)!] as const] : [])));
    const top = Math.min(...[...depths].filter(([old]) => old.on!.part === host).map(([, depth]) => depth));
    const lines: Details['lines'] = (all) => {
      const old = [...depths].filter(([{ on }]) => on!.part === host).map(([{ on }, depth]) => ({ line: on!.line, depth: depth - top }));
      const usual = (depth: number): (StepLine & { text: number }) | undefined => {
        const like = old.find((entry) => entry.depth === depth) ?? old.at(-1);
        const line = like && all[like.line];
        if (!line) return undefined;
        const further = depth - like.depth;
        if (!further) return line;
        return line.item
          ? { ...line, item: { ...line.item, level: Math.max(0, (line.item.level ?? 0) + further) } }
          : { ...line, look: { ...line.look, shift: Math.max(0, (line.look?.shift ?? 0) + further * INDENT) } };
      };
      const plain = all.at(-1);
      return wanted.map(({ step: { was, ...rest }, depth }) => {
        const there = before && was?.on?.part === before ? was.on.line : undefined;
        const mine = there === undefined ? undefined : old.find((entry) => entry.line === there);
        if (there !== undefined && mine?.depth === depth) return all[there]!;
        const like = usual(depth) ?? { ...plain!, look: { type: 'disc', inside: true, ...(depth ? { shift: depth * INDENT } : {}) } };
        return { ...like, runs: there === undefined ? inLookOf(like, plainRuns(oneLineOf({ ...(was ? { was } : {}), ...rest }, starter).runs, was === undefined)) : all[there]!.runs };
      });
    };
    if (inside) return { inside, lines };
    const holder = host!;
    const theirs = everyOld.find(({ step: { said } }) => said === holder)!.step;
    return {
      inside,
      lines,
      holder,
      box: () => {
        const at = theirs === source ? move : move && beside(refBox(theirs), move.to);
        const node = at ? carry(holder, at, page) : holder.node;
        const kept = before ? node : copyOf(node, ids, freshId);
        return withStarter(withLinesChanged(kept, lines), wanted.length === 1 && !wanted[0]!.step.was ? starter : undefined);
      },
    };
  }

  /** From one step to another, straight along the line the steps are on. */
  function beside(from: Rect, slot: Rect): Move {
    const axis = rowOf(outline.steps.filter(isDrawn).map(refBox), { axis: 'x', gap: 0 })?.axis;
    return { from, to: { ...from, ...(axis === 'y' ? {} : { x: slot.x }), ...(axis === 'x' ? {} : { y: slot.y }) } };
  }

  const plainRuns = (runs: readonly Run[], added: boolean): Run[] => (added ? runs.map(({ text }) => ({ text })) : [...runs]);

  /** The lines of a list, each with the place in the list it is for: they stay with the place, not with the step. */
  function wireGroup({ members, old, parent, hold }: Group): void {
    const same = members.length === old.length && members.every(({ step }, i) => step.was === old[i]);
    const now = (member: Member): Rect => member.move?.to ?? refBox(member.source);
    const reuse = new Set<SlideNode>();
    const wire = (part: DiagramPart, place: StepPlace, role: 'onward' | 'inward', was: Pair, next: Pair, from: [OutlineStep, Member], to: [OutlineStep, Member]): void => {
      const copy = reuse.has(part.node);
      reuse.add(part.node);
      let node = part.node;
      if (copy) node = copyOf(node, new Map(), freshId);
      const moved = !flows && (!same || [from[1], to[1]].some(({ move }) => move && !isStill(move)));
      if (moved && node.kind === 'connector') {
        if (!part.ends || !joins(part, was)) giveUp();
        const line: ConnectorNode = moveLine(role === 'onward' && hold === 'way' ? ringBend(node, old.length, members.length) : node, part.ends!, was, next, hold);
        node = line;
        for (const [key, xy] of [['startTarget', ['x1', 'y1']], ['endTarget', ['x2', 'y2']]] as const) {
          const target = line[key];
          if (!target) continue;
          const [, member] = [from, to].find(([step]) => stepIds(step).includes(target.id)) ?? giveUp();
          const id = member.ids.get(target.id) ?? member.card?.id;
          if (id) line[key] = retarget(target, id, member.card && member.ids.get(target.id) === undefined ? now(member) : elementBox(member, target.id), [line.points![xy[0]].value, line.points![xy[1]].value]);
          else delete line[key];
        }
      } else if (moved && role === 'onward') node = moveMark({ ...part, node }, room, was, next, hold);
      wires.push({ place, index: part.index, copy, node: { ...withoutLevel(node), diagramPart: formatPartMark({ step: place, role }) } });
    };
    const closed = old.length > 1 && old.at(-1)!.onward.length > 0;
    const open = closed ? old.length : old.length - 1;
    if (old.length < 2 && members.length > 1 && (kind === 'cycle' || (kind === 'hub' && !parent))) giveUp();
    members.forEach((member, i) => {
      if (old.length > 1 && (i < members.length - 1 || (closed && members.length > 1))) {
        const last = i === members.length - 1;
        const at = last && closed ? old.length - 1 : Math.min(i, open - 1, Math.max(0, old.length - 2));
        const [a, b] = [old[at]!, old[(at + 1) % old.length]!];
        const next = members[(i + 1) % members.length]!;
        for (const part of a.onward) wire(part, member.place, 'onward', { from: refBox(a), to: refBox(b) }, { from: now(member), to: now(next) }, [a, member], [b, next]);
      }
      if (!parent) return;
      const was = { from: refBox(parent.source), to: refBox(member.source) };
      for (const part of member.source.inward) wire(part, member.place, 'inward', was, { from: now(parent), to: now(member) }, [parent.source, parent], [member.source, member]);
    });
  }

  const stepIds = (step: OutlineStep): string[] => step.shown.flatMap(({ node }) => idsIn(node));
  const elementBox = (member: Member, id: string): Rect => {
    const part = member.source.shown.find(({ node }) => node.id === id);
    return part && member.move ? carried(part.box, member.move) : (part?.box ?? refBox(member.source));
  };

  placeGroup(steps, [], outline.steps, undefined);
  groups.forEach(wireGroup);
  return inOrder(children, outline, parts, wires, flows);
}

function idsIn(node: SlideNode): string[] {
  return [...(node.id ? [node.id] : []), ...(node.kind === 'box' ? node.children.flatMap(idsIn) : [])];
}

function withoutLevel(node: SlideNode): SlideNode {
  if (node.diagramLevel === undefined) return node;
  const { diagramLevel: _level, ...rest } = node;
  return rest;
}

const byPlace = (a: Emitted, b: Emitted): number => {
  const at = a.place.findIndex((n, i) => n !== b.place[i]);
  if (at >= 0) return b.place[at] === undefined ? 1 : a.place[at]! - b.place[at]!;
  return a.place.length - b.place.length || a.index - b.index;
};

/**
 * The elements in the order they are painted and read: those of the steps where such stood before, step by step when
 * they were so. What belongs to no step keeps its place among them.
 */
function inOrder(children: readonly SlideNode[], outline: DiagramOutline, parts: Emitted[], wires: Emitted[], flows: boolean): SlideNode[] {
  const all = everyStep(outline.steps);
  const ofSteps = new Set(all.flatMap(({ step }) => [...step.shown, ...(step.said ? [step.said] : [])].map(({ index }) => index)));
  const ofWires = new Set(all.flatMap(({ step }) => [...step.onward, ...step.inward].map(({ index }) => index)));
  const read = all.flatMap(({ step }) => [...new Set([...step.shown, ...(step.said ? [step.said] : [])])].map(({ index }) => index).sort((a, b) => a - b));
  const inSteps = read.every((index, i) => i === 0 || index > read[i - 1]!);
  const queue = (list: Emitted[], slots: ReadonlySet<number>, sorted: boolean): Map<number, SlideNode[]> => {
    const at = new Map<number, SlideNode[]>();
    if (!sorted) {
      for (const { node, index } of list.sort((a, b) => a.index - b.index || Number(a.copy) - Number(b.copy))) at.set(index, [...(at.get(index) ?? []), node]);
      return at;
    }
    const places = [...slots].sort((a, b) => a - b);
    const nodes = list.sort(byPlace).map(({ node }) => node);
    places.forEach((index, i) => at.set(index, i === places.length - 1 ? nodes.slice(i) : nodes.slice(i, i + 1)));
    return at;
  };
  const queued = flows ? [queue([...parts, ...wires], new Set([...ofSteps, ...ofWires]), true)] : [queue(parts, ofSteps, inSteps), queue(wires, ofWires, true)];
  return children.flatMap((child, index) => {
    if (ofSteps.has(index) || ofWires.has(index)) return queued.flatMap((nodes) => nodes.get(index) ?? []);
    return [child];
  });
}

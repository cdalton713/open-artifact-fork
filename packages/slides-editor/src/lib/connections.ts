import {
  SLIDE_HEIGHT, SLIDE_WIDTH, boxPaints, connectorBounds, isAncestorPath, isLocked, isPinned, memberRect, nodeAt, pathKey, pinnedRectOf, rotationOf, round2, samePath, slideElementIds, updateNodeAt, walkNodes,
  type ConnectorNode, type NodePath, type Rect, type Slide, type SlideNode,
} from '@openartifactsai/slides-core';
import { attachEnd } from '../components/stage/links.ts';
import { drawnConnector } from '../render/anchors.ts';
import { rotate } from '../components/stage/geometry.ts';
import { resolveCoord, type Point } from '../render/geometry.ts';

/** Express a point on a box edge in local percentages, allowing one pixel of layout rounding. */
export function edgePosition(box: Rect, degrees: number, point: Point): Point | null {
  if (box.w < 1 || box.h < 1 || !point.every(Number.isFinite)) return null;
  const { x, y } = rotate({ x: point[0] - box.x - box.w / 2, y: point[1] - box.y - box.h / 2 }, -degrees);
  const axis = (distance: number, length: number): number => {
    if (Math.abs(distance) <= 1) return 0;
    if (Math.abs(distance - length) <= 1) return 100;
    return round2(100 * distance / length);
  };
  const u = axis(x + box.w / 2, box.w);
  const v = axis(y + box.h / 2, box.h);
  if (u < 0 || u > 100 || v < 0 || v > 100) return null;
  return u === 0 || u === 100 || v === 0 || v === 100 ? [u, v] : null;
}

export function visibleEdge(slide: Slide, path: NodePath, node: ConnectorNode): ConnectorNode {
  if (typeof document === 'undefined' || !(node.startTarget || node.endTarget)) return node;
  const root = document.querySelector('[data-open-artifacts-stage] [data-open-artifacts-slide]');
  if (root?.getAttribute('data-open-artifacts-slide') !== slide.id) return node;
  return drawnConnector(root.querySelector(`[data-open-artifacts-path="${pathKey(path)}"]`), node);
}

interface MovedBox {
  path: NodePath;
  old: Rect;
  angle: number;
}

const siblings = (slide: Slide, path: NodePath): number => {
  const host = path.length > 1 ? nodeAt(slide, path.slice(0, -1)) : slide;
  return host && 'children' in host ? host.children.length : 0;
};

/** Complete one edit while both versions of the slide are available. */
export function reconcileConnections(before: Slide, after: Slide): Slide {
  const edges = new Map<ConnectorNode, NodePath>();
  walkNodes(before, (node, path) => {
    if (node.kind === 'connector' && node.points) edges.set(node, path);
  });
  if (!edges.size) return after;

  const removed = slideElementIds(before);
  const kept = new Set<SlideNode>();
  walkNodes(after, (node) => {
    if (node.id) removed.delete(node.id);
    kept.add(node);
  });
  const boxes: MovedBox[] = [];
  walkNodes(before, (node, path) => {
    if (kept.has(node) || node.kind === 'connector' || node.kind === 'rule' || !isPinned(node)) return;
    const now = nodeAt(after, path);
    if (now?.kind !== node.kind || now.id !== node.id || (!node.id && siblings(before, path) !== siblings(after, path)) || !isPinned(now) || (now.kind === 'shape' && now.shape === 'line')) return;
    const old = pinnedRectOf(node);
    const next = pinnedRectOf(now);
    if (old && next && (rotationOf(node) !== rotationOf(now) || Math.max(
      Math.abs(next.x - old.x), Math.abs(next.y - old.y), Math.abs(next.w - old.w), Math.abs(next.h - old.h),
    ) > 0.25)) boxes.push({ path, old, angle: rotationOf(node) });
  });

  let result = after;
  if (!boxes.length && !removed.size) return result;
  walkNodes(after, (node, path) => {
    if (node.kind !== 'connector' || !node.points) return;
    const previousPath = edges.get(node);
    if (!previousPath) return;
    const edge = { ...node };
    const parent = previousPath.slice(0, -1);
    const host = nodeAt(before, parent);
    const w = host ? pinnedRectOf(host)?.w : SLIDE_WIDTH;
    const h = host ? pinnedRectOf(host)?.h : SLIDE_HEIGHT;
    const { x1, x2, y1, y2 } = node.points;
    const a: Point = [resolveCoord(x1, w ?? NaN), resolveCoord(y1, h ?? NaN)];
    const b: Point = [resolveCoord(x2, w ?? NaN), resolveCoord(y2, h ?? NaN)];
    const bounds = connectorBounds(node, w, h);
    const offSlide = bounds !== null && (bounds.x < 0 || bounds.y < 0);
    let changed = false;
    for (const end of [0, 1] as const) {
      const field = end ? 'endTarget' : 'startTarget';
      const target = node[field];
      if (target) {
        if (removed.has(target.id)) {
          // Freeze the last drawn position, leaving the other end's units alone.
          const drawn = visibleEdge(before, previousPath, node).points!;
          edge.points = { ...edge.points!, ...(end ? { x2: drawn.x2, y2: drawn.y2 } : { x1: drawn.x1, y1: drawn.y1 }) };
          delete edge[field];
          changed = true;
        }
        continue;
      }
      if (offSlide || isLocked(before, previousPath)) continue;
      // For a line originally placed by coordinates, moving an adjacent box
      // establishes the link. Moving the line itself never triggers this.
      const matches = boxes.flatMap(({ path: boxPath, old, angle }) => {
        if (!samePath(boxPath.slice(0, -1), parent)) return [];
        const position = edgePosition(old, angle, end ? b : a);
        if (!position || edgePosition(old, angle, end ? a : b)) return [];
        return [{ path: boxPath, position, area: old.w * old.h }];
      });
      const match = matches.sort((l, r) => l.area - r.area)[0];
      if (match) {
        result = attachEnd(result, edge, end, match);
        changed = true;
      }
    }
    if (changed) result = updateNodeAt(result, path, () => edge);
  });
  return result;
}

/** A box as it is drawn, in the coordinates of the slide, or of the turned box it is in (`within`). */
interface Spot {
  path: NodePath;
  box: Rect;
  angle: number;
  within: string;
}

interface LineSpot {
  path: NodePath;
  node: ConnectorNode;
  room: Rect;
  within: string;
}

/** Whether a line can lead to the node: it paints a box of its own. */
function paintsBox(node: SlideNode): boolean {
  if (node.kind === 'rule' || (node.kind === 'shape' && node.shape === 'line')) return false;
  return node.kind === 'text' || node.kind === 'list' || node.kind === 'textbox' || node.kind === 'box' ? boxPaints(node.style) : true;
}

function linesAndBoxes(slide: Slide, drawn?: (path: NodePath) => Rect | null): { lines: LineSpot[]; boxes: Spot[] } {
  const lines: LineSpot[] = [];
  const boxes: Spot[] = [];
  const visit = (children: readonly SlideNode[], parent: NodePath, room: Rect, within: string): void => {
    for (const [i, node] of children.entries()) {
      const path = [...parent, i];
      if (node.kind === 'connector') {
        lines.push({ path, node, room, within });
        continue;
      }
      const at = memberRect(node, room, () => drawn?.(path));
      const box = at && { ...at, x: room.x + at.x, y: room.y + at.y };
      const angle = rotationOf(node);
      if (box && paintsBox(node)) boxes.push({ path, box, angle, within });
      if (node.kind !== 'box') continue;
      // What is in a group with no place of its own counts from the box around that.
      const inner = (node.group && !isPinned(node) ? null : box) ?? room;
      if (angle) visit(node.children, path, { ...inner, x: 0, y: 0 }, pathKey(path));
      else visit(node.children, path, inner, within);
    }
  };
  visit(slide.children, [], { x: 0, y: 0, w: SLIDE_WIDTH, h: SLIDE_HEIGHT }, '');
  return { lines, boxes };
}

/**
 * The lines that go when the elements at `paths` are deleted: those linked to one of them, and those drawn by hand from
 * the edge of a box that goes, with no box left there. Locked lines stay.
 */
export function linesLeftOver(slide: Slide, paths: readonly NodePath[], drawn?: (path: NodePath) => Rect | null): NodePath[] {
  const goes = (path: NodePath): boolean => paths.some((at) => samePath(at, path) || isAncestorPath(at, path));
  const ids = new Set<string>();
  walkNodes(slide, (node, path) => {
    if (node.id && goes(path)) ids.add(node.id);
  });
  const { lines, boxes } = linesAndBoxes(slide, drawn);
  const letGo = ({ node, room, within }: LineSpot, end: 0 | 1): boolean => {
    const target = end ? node.endTarget : node.startTarget;
    if (target) return ids.has(target.id);
    if (!node.points) return false;
    const { x1, x2, y1, y2 } = node.points;
    const [x, y] = end ? [x2, y2] : [x1, y1];
    const point: Point = [room.x + resolveCoord(x, room.w), room.y + resolveCoord(y, room.h)];
    const touched = boxes.filter((spot) => spot.within === within && edgePosition(spot.box, spot.angle, point) !== null);
    return touched.length > 0 && touched.every((spot) => goes(spot.path));
  };
  return lines.filter((line) => !goes(line.path) && !isLocked(slide, line.path) && (letGo(line, 0) || letGo(line, 1))).map((line) => line.path);
}

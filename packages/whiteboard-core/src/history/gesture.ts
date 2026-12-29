import { canonicalValuesEqual } from '../json.ts';
import { tryNormalizeElement } from '../normalize.ts';
import { elementTurn, withElementTurn, type BoardContent, type BoardElement, type ImageElement, type ShapeElement } from '../schema.ts';
import { overflowFitSize } from '../text/fit.ts';
import { frameOnDrawing } from './image-frame.ts';

const POSITION = ['x', 'y', 'on', 'cell', 'from', 'to', 'fromSide', 'toSide', 'jog', 'bends', 'bow', 'bowAt'];
const FRAME = [...POSITION, 'w', 'h', 'crop'];
const GESTURES = {
  Move: POSITION,
  Turn: [...POSITION, 'turn'],
  Resize: [...FRAME, 'wrap', 'points', 'width', 'widths', 'keepRatio', 'cols', 'rowH'],
  Crop: FRAME,
};
export type GeometryGesture = keyof typeof GESTURES;
export const PLACING_STEP_LABELS: ReadonlySet<string> = new Set(Object.keys(GESTURES));

export function autoSizedShape(before: ShapeElement, after: ShapeElement): boolean {
  const fits = (candidate: ShapeElement) => {
    const needed = overflowFitSize(candidate);
    return needed !== undefined && needed.w === after.w && needed.h === after.h;
  };
  const first = { ...after, w: before.w, h: before.h };
  return fits(first) || fits({ ...first, keepRatio: false });
}

/** Order the original items by the current stack, leaving gaps for removed items. */
export function matchStack(before: BoardContent, after: BoardContent): BoardContent {
  const original = new Map(before.elements.map(item => [item.id, item]));
  const ordered: BoardElement[] = [];
  for (const item of after.elements) {
    const old = original.get(item.id);
    if (old) ordered.push(old);
  }
  const shared = new Set(ordered);
  let cursor = 0;
  const elements = before.elements.map(item => shared.has(item) ? ordered[cursor++] : item);
  return elements.every((item, i) => before.elements[i] === item) ? before : { ...before, elements };
}

function originalImage(before: ImageElement, after: ImageElement, gesture: GeometryGesture): BoardElement {
  if (before.sketch !== undefined || after.sketch !== undefined) return before;
  const mapped = frameOnDrawing(before, after);
  if (gesture === 'Crop' || gesture === 'Resize') {
    if (!mapped) return before;
    const { x, y, w, h, crop } = mapped;
    return tryNormalizeElement({ ...after, x, y, w, h, crop }) ?? before;
  }
  const { x, y } = mapped ?? before;
  return gesture === 'Turn' ? withElementTurn({ ...after, x, y }, elementTurn(before)) : { ...after, x, y };
}

/** Keep only the changes attributable to the hand that moved the selection. */
function gestureStart(before: BoardElement, after: BoardElement | undefined, gesture: GeometryGesture): BoardElement {
  if (!after || before === after || before.type !== after.type) return before;
  if (before.type === 'image' && after.type === 'image' && before.src !== after.src) return originalImage(before, after, gesture);
  const owned = new Set(GESTURES[gesture]);
  if (before.type === 'stroke') {
    for (const key of ['points', 'width', 'widths', 'wet', 'turn']) owned.add(key);
  }
  if (before.type === 'shape' && after.type === 'shape' && autoSizedShape(before, after)) {
    owned.add('w');
    owned.add('h');
  }
  const pending = new Map(Object.entries(after));
  const prior = new Map(Object.entries(before));
  for (const key of owned) {
    if (prior.has(key)) pending.set(key, prior.get(key));
    else pending.delete(key);
  }
  const fields = Object.fromEntries(pending);
  if (canonicalValuesEqual(fields, before)) return before;
  return tryNormalizeElement(fields) ?? before;
}

export function gestureBase(before: BoardContent, after: BoardContent, gesture: GeometryGesture): BoardContent {
  const later = new Map(after.elements.map(item => [item.id, item]));
  const ordered = matchStack(before, after);
  return { ...ordered, elements: ordered.elements.map(item => gestureStart(item, later.get(item.id), gesture)) };
}

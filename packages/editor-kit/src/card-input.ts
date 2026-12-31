/**
 * A board's side of the input its live cards leave to it: a turn of the wheel, a pinch or a drag that a card's page had
 * no use for happens again on the card's frame, so the board answers it as one of its own; a key goes to `onKey`.
 */

import { cardGestureOf, cardKeyOf, type CardGesture, type CardKey, type CardTakes } from '@openartifactsai/runtime';

type Step<Kind extends CardGesture['kind']> = Extract<CardGesture, { kind: Kind }>;

/** The mouse has to go this far, px, to say how large a screen pixel is in the page. */
const MEASURE_PX = 50;

/**
 * The person's mouse as this window last saw it: its pointer id, and how many px of the page one px of the screen is
 * (not 1 in a zoomed page).
 */
const mouse = { id: 1, scale: 1, from: null as { client: number; screen: number } | null };
let watching = false;

function watchMouse(): void {
  if (watching) return;
  watching = true;
  window.addEventListener('resize', () => (mouse.from = null));
  window.addEventListener(
    'pointermove',
    (event) => {
      if (!event.isTrusted || event.pointerType !== 'mouse') return;
      mouse.id = event.pointerId;
      const at = { client: event.clientX, screen: event.screenX };
      const went = mouse.from ? at.screen - mouse.from.screen : 0;
      if (mouse.from && Math.abs(went) > MEASURE_PX) mouse.scale = (at.client - mouse.from.client) / went;
      if (!mouse.from || Math.abs(went) > MEASURE_PX) mouse.from = at;
    },
    { capture: true, passive: true },
  );
}

/** Where on the page a point of the card is, given as shares of its width and height. */
function pointIn(frame: HTMLIFrameElement, { x, y }: { x: number; y: number }): { clientX: number; clientY: number } {
  const box = frame.getBoundingClientRect();
  return { clientX: box.left + x * box.width, clientY: box.top + y * box.height };
}

function turnAgain(frame: HTMLIFrameElement, step: Step<'wheel' | 'zoom'>): void {
  if (frame.closest('[inert]')) return;
  const way = step.kind === 'wheel' ? { deltaX: step.dx, deltaY: step.dy } : { deltaY: step.dy, ctrlKey: true };
  frame.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, composed: true, ...pointIn(frame, step), ...way }));
}

/** Drags the card's frame as the person drags in it: the press on the frame, the rest of the drag on what `follows` it. */
function dragAgain(frame: HTMLIFrameElement, follows: () => Element | null): { step(step: Step<'drag-start' | 'drag-move' | 'drag-end' | 'drag-cancel'>): void; cancel(): void } {
  /** Where the drag began, on the page and on the screen; the card itself moves along. */
  let began: { clientX: number; clientY: number; screenX: number; screenY: number } | null = null;
  let last = { screenX: 0, screenY: 0 };
  const send = (type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', at: { screenX: number; screenY: number }): void => {
    if (!began) return;
    last = at;
    const held = type === 'pointerdown' || type === 'pointermove';
    const clientX = began.clientX + (at.screenX - began.screenX) * mouse.scale;
    const clientY = began.clientY + (at.screenY - began.screenY) * mouse.scale;
    if (!held) stop();
    const on = type === 'pointerdown' ? frame : (follows() ?? frame);
    on.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, composed: true,
      pointerId: mouse.id, pointerType: 'mouse', isPrimary: true,
      button: type === 'pointermove' ? -1 : 0, buttons: held ? 1 : 0, pressure: held ? 0.5 : 0,
      clientX, clientY, screenX: at.screenX, screenY: at.screenY,
    }));
  };
  /** The mouse moves over the board with nothing held: the card never told of the end. */
  const onMove = (event: PointerEvent): void => {
    if (event.isTrusted && event.pointerType === 'mouse' && event.buttons === 0) send('pointerup', event);
  };
  const stop = (): void => {
    began = null;
    window.removeEventListener('pointermove', onMove, true);
  };
  return {
    step(step) {
      const { screenX, screenY } = step;
      if (step.kind === 'drag-start') {
        if (began) return;
        const point = pointIn(frame, step);
        // Something of the board lies over the card there.
        const root = frame.getRootNode();
        const top = root instanceof ShadowRoot ? root.elementFromPoint(point.clientX, point.clientY) : document.elementFromPoint(point.clientX, point.clientY);
        if (top !== frame) return;
        began = { ...point, screenX, screenY };
        window.addEventListener('pointermove', onMove, true);
        send('pointerdown', { screenX, screenY });
      } else send(step.kind === 'drag-move' ? 'pointermove' : step.kind === 'drag-end' ? 'pointerup' : 'pointercancel', { screenX, screenY });
    },
    cancel: () => send('pointercancel', last),
  };
}

/**
 * Tells a live card what the board takes of the input its page has no use for, and does it on the board. Safari does not
 * let a page see the mouse of another once its button is down, so no drag is taken there. `follows`: the element that
 * captures the mouse once a drag began, where the board's drags are not heard on what is pressed.
 */
export function watchCardInput(frame: HTMLIFrameElement, url: string, takes: CardTakes, onKey?: (key: CardKey) => void, follows: () => Element | null = () => null): () => void {
  const origin = new URL(url).origin;
  // A show in a window of its own frames its cards there.
  const view = frame.ownerDocument.defaultView ?? window;
  const drag = dragAgain(frame, follows);
  const asked: CardTakes = { ...takes, drag: takes.drag && !navigator.vendor?.startsWith('Apple') };
  watchMouse();
  // To whatever the frame holds by now: it is no secret, and a page that is no card does not know the message.
  const tell = (): void => frame.contentWindow?.postMessage({ openArtifacts: 'card_takes', takes: asked }, '*');
  const onMessage = (event: MessageEvent<{ openArtifacts?: unknown; key?: unknown; gesture?: unknown } | null>): void => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    if (event.data?.openArtifacts === 'card_ready') return tell();
    if (event.data?.openArtifacts === 'card_key') {
      const key = cardKeyOf(event.data.key);
      if (key) onKey?.(key);
    }
    if (event.data?.openArtifacts !== 'card_gesture') return;
    const gesture = cardGestureOf(event.data.gesture);
    if (gesture?.kind === 'wheel' || gesture?.kind === 'zoom') turnAgain(frame, gesture);
    else if (gesture) drag.step(gesture);
  };
  view.addEventListener('message', onMessage);
  tell();
  return () => {
    view.removeEventListener('message', onMessage);
    drag.cancel();
  };
}

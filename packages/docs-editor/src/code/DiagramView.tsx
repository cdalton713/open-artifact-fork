/**
 * A Mermaid diagram on its own over the page, from View larger on its bar: the whole of it at first, then larger or
 * smaller with the buttons, the keys, ⌘ or Ctrl and the wheel, or a pinch, and moved by dragging it.
 */
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { announce, watchTrackpadZoom } from '@openartifactsai/editor-kit';
import { Card, ChromeButton, ChromeDivider, Tip, TipButton, TipGroup } from '@openartifactsai/editor-kit/react';
import { onApplePlatform, usePopupBackRef } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { Maximize, Minus, Plus, X } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type PinchStart, type Place, type Point, type Size, fitted, isFitted, pinchStart, pinched, resized, settled, steppedZoom, toggledAt, viewerKeyOf, zoomLimits, zoomedAt } from './diagram-zoom.ts';
import { type DiagramOpen, closeDiagram, useCodeBlocks } from './store.ts';

/** A press that moves less than this is not a drag. */
const DRAG_FROM = 4;
/** Two presses this close, in time and place, are a double-click or a double tap. */
const DOUBLE_MS = 350;
const DOUBLE_NEAR = 24;

const windowSize = (): Size => ({ w: window.innerWidth, h: window.innerHeight });
const LINE = 16;

/** The button that opened the view hides while nothing points at its block: it shows to take the keyboard back. */
function shownAgain(button: HTMLElement): HTMLElement {
  button.toggleAttribute('data-shown', true);
  button.addEventListener('focus', () => button.removeAttribute('data-shown'), { once: true });
  return button;
}

export function DiagramView(): ReactNode {
  const open = useCodeBlocks(state => state.diagram);
  return open ? <Viewer key={open.serial} diagram={open} /> : null;
}

function Viewer({ diagram }: { diagram: DiagramOpen }): ReactNode {
  const { drawing } = diagram;
  const popup = useRef<HTMLDivElement | null>(null);
  const popupRef = usePopupBackRef(popup);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [{ place, room }, setView] = useState<{ place: Place; room: Size }>(() => {
    const now = windowSize();
    return { place: fitted(drawing, now), room: now };
  });
  const move = (change: (place: Place, room: Size) => Place) => setView(view => ({ ...view, place: change(view.place, view.room) }));
  const pan = (by: Point) => move((at, within) => settled({ ...at, x: at.x + by.x, y: at.y + by.y }, drawing, within));

  const { least, most } = zoomLimits(drawing, room);
  const percent = Math.round(place.zoom * 100);
  const middle = { x: room.w / 2, y: room.h / 2 };
  /** Zooms about the middle of the window and says to what. */
  const zoomTo = (zoom: number) => {
    const next = zoomedAt(place, zoom, middle, drawing, room);
    move(() => next);
    const said = Math.round(next.zoom * 100);
    if (next.zoom === place.zoom && zoom > most) announce(uiFormat`Zoom ${said}%. It can’t zoom in further.`);
    else if (next.zoom === place.zoom && zoom < least) announce(uiFormat`Zoom ${said}%. It can’t zoom out further.`);
    else announce(uiFormat`Zoom ${said}%.`);
  };
  const ask = (what: 'in' | 'out' | 'fit' | 'reset') => zoomTo(what === 'fit' ? fitted(drawing, room).zoom : what === 'reset' ? 1 : steppedZoom(place.zoom, what));

  useLayoutEffect(() => {
    if (!stage) return undefined;
    const observer = new ResizeObserver(() => {
      const now = { w: stage.clientWidth, h: stage.clientHeight };
      if (now.w && now.h) setView(view => (view.room.w === now.w && view.room.h === now.h ? view : { place: resized(view.place, drawing, view.room, now), room: now }));
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stage, drawing]);

  // The fingers (or the pressed mouse) on the diagram, and what they are doing.
  const down = useRef(new Map<number, Point>());
  const pinch = useRef<PinchStart | null>(null);
  const pressed = useRef<{ from: Point; dragged: boolean } | null>(null);
  const lastPress = useRef<{ at: Point; when: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  // The wheel is listened to directly: React's own listener can't stop the browser's Back swipe or its page zoom.
  useEffect(() => {
    const area = popup.current;
    if (!stage || !area) return undefined;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) return;
      const unit = event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? stage.clientHeight : 1;
      const [dx, dy] = event.shiftKey && !event.deltaX ? [event.deltaY, 0] : [event.deltaX, event.deltaY];
      pan({ x: -dx * unit, y: -dy * unit });
    };
    const stop = watchTrackpadZoom(area, stage,
      event => Math.exp(-event.deltaY * (event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? stage.clientHeight : 1) / 100),
      // Safari also tells of two fingers on the screen this way, which are followed below.
      (factor, x, y) => { if (!down.current.size) move((at, within) => zoomedAt(at, at.zoom * factor, { x, y }, drawing, within)); });
    area.addEventListener('wheel', wheel, { passive: false });
    return () => {
      stop();
      area.removeEventListener('wheel', wheel);
    };
  }, [stage, drawing]);

  const startPinch = () => {
    const [first, second] = [...down.current.values()];
    pinch.current = first && second ? pinchStart(place, first, second) : null;
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.pointerType === 'mouse' && event.button !== 0) || down.current.size === 2) return;
    const at = { x: event.clientX, y: event.clientY };
    down.current.set(event.pointerId, at);
    pressed.current = { from: at, dragged: down.current.size > 1 };
    startPinch();
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const before = down.current.get(event.pointerId);
    const press = pressed.current;
    if (!before || !press) return;
    const at = { x: event.clientX, y: event.clientY };
    if (!press.dragged) {
      if (Math.hypot(at.x - press.from.x, at.y - press.from.y) < DRAG_FROM) return;
      press.dragged = true;
      setDragging(true);
    }
    // From here on the pointer is followed past the window's edge. Not before: a captured press can't open a link.
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    down.current.set(event.pointerId, at);
    const [first, second] = [...down.current.values()];
    const start = pinch.current;
    if (start && first && second) move((_, within) => pinched(start, first, second, drawing, within));
    else pan({ x: at.x - before.x, y: at.y - before.y });
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (!down.current.delete(event.pointerId)) return;
    pinch.current = null;
    if (down.current.size) return;
    setDragging(false);
    if (event.type !== 'pointerup' || pressed.current?.dragged || (event.target as Element).closest('a')) {
      lastPress.current = null;
      return;
    }
    const at = { x: event.clientX, y: event.clientY };
    const last = lastPress.current;
    if (last && event.timeStamp - last.when < DOUBLE_MS && Math.hypot(at.x - last.at.x, at.y - last.at.y) < DOUBLE_NEAR) {
      lastPress.current = null;
      move((now, within) => toggledAt(now, at, drawing, within));
    } else lastPress.current = { at, when: event.timeStamp };
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const asked = viewerKeyOf(event);
    if (!asked) return;
    // With ⌘ or Ctrl the arrows are not ours, and + − 0 would zoom the browser.
    if (typeof asked !== 'string' && (event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    if (typeof asked === 'string') ask(asked);
    else pan(asked);
  };

  const whole = isFitted(place, drawing, room);
  return (
    <BaseDialog.Root open onOpenChange={next => (next ? undefined : closeDiagram())}>
      <BaseDialog.Portal>
        <BaseDialog.Popup
          ref={popupRef}
          initialFocus={popup}
          finalFocus={() => (diagram.from.isConnected ? shownAgain(diagram.from) : true)}
          data-testid="diagram-view"
          className="fixed inset-0 z-[901] select-none overflow-hidden bg-surface outline-none"
          onKeyDown={onKeyDown}
        >
          <BaseDialog.Title className="sr-only">{uiText('Diagram')}</BaseDialog.Title>
          <div
            ref={setStage}
            className="absolute inset-0 touch-none"
            style={{ cursor: dragging ? 'grabbing' : 'grab' }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onDragStart={event => event.preventDefault()}
            onClickCapture={event => {
              // The click at the end of a drag opens no link; one made with the keyboard (no `detail`) does.
              if (!event.detail || !pressed.current?.dragged) return;
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <div
              className="code-diagram-larger absolute left-0 top-0"
              data-diagram=""
              style={{ width: drawing.w * place.zoom, height: drawing.h * place.zoom, transform: `translate(${place.x}px, ${place.y}px)` }}
              // The block's own drawing, which Mermaid made in its strict mode.
              dangerouslySetInnerHTML={diagram.html}
            />
          </div>
          <TipGroup>
            <Card className="absolute right-3 top-3 p-1">
              <Tip label={uiText('Close')} shortcut="Esc">
                <BaseDialog.Close render={<ChromeButton square size="lg" aria-label={uiText('Close')} />}>
                  <X className="size-4" strokeWidth={1.75} />
                </BaseDialog.Close>
              </Tip>
            </Card>
            <Card role="toolbar" aria-label={uiText('Zoom')} className="absolute bottom-[max(16px,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 p-1">
              <TipButton square size="lg" side="top" tip={uiText('Zoom out')} shortcut="−" aria-label={uiText('Zoom out')} disabled={place.zoom <= least * 1.001} onClick={() => ask('out')}>
                <Minus className="size-4" strokeWidth={1.75} />
              </TipButton>
              <Tip label={uiText('Reset zoom')} shortcut="0" side="top">
                <ChromeButton size="lg" className="min-w-14 tabular-nums" aria-label={`${uiText('Reset zoom')}, ${percent}%`} onClick={() => ask('reset')}>
                  {percent}%
                </ChromeButton>
              </Tip>
              <TipButton square size="lg" side="top" tip={uiText('Zoom in')} shortcut="+" aria-label={uiText('Zoom in')} disabled={place.zoom >= most * 0.999} onClick={() => ask('in')}>
                <Plus className="size-4" strokeWidth={1.75} />
              </TipButton>
              <ChromeDivider />
              <TipButton square size="lg" side="top" tip={uiText('Fit to window')} shortcut={onApplePlatform() ? '⇧1' : 'Shift+1'} aria-label={uiText('Fit to window')} disabled={whole} onClick={() => ask('fit')}>
                <Maximize className="size-4" strokeWidth={1.75} />
              </TipButton>
            </Card>
          </TipGroup>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

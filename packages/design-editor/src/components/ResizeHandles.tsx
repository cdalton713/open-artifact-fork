import type { Handle } from '../lib/resize-rect.ts';

const CURSOR: Record<Handle, string> = {
  n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', ne: 'nesw-resize', sw: 'nesw-resize', nw: 'nwse-resize', se: 'nwse-resize',
};

const CORNERS: Handle[] = ['nw', 'ne', 'se', 'sw'];
const EDGES: Handle[] = ['n', 'e', 's', 'w'];

/** Below this many screen px a box leaves its handles outside, so that it can still be grabbed. */
const SMALL = 24;
const GRIP = 8;

/** Resize handles around a screen box: squares at the corners, unmarked strips along the edges. */
export function ResizeHandles({ box, edges, marker }: { box: { left: number; top: number; width: number; height: number }; edges: boolean; marker: Record<`data-${string}`, string> }) {
  const small = box.width < SMALL || box.height < SMALL;
  const out = small ? GRIP / 2 : 0;
  const left = box.left - out;
  const top = box.top - out;
  const width = box.width + 2 * out;
  const height = box.height + 2 * out;
  return (
    <>
      {edges && EDGES.map((handle) => {
        const flat = handle === 'n' || handle === 's';
        return (
          <div
            key={handle}
            data-handle={handle}
            {...marker}
            className="pointer-events-auto absolute touch-none"
            style={{
              left: flat ? left : (handle === 'w' ? left : left + width) - GRIP / 2,
              top: flat ? (handle === 'n' ? top : top + height) - GRIP / 2 : top,
              width: flat ? width : GRIP,
              height: flat ? GRIP : height,
              cursor: CURSOR[handle],
            }}
          />
        );
      })}
      {CORNERS.map((handle) => (
        <div
          key={handle}
          data-handle={handle}
          {...marker}
          className="pointer-events-auto absolute size-2 -translate-x-1/2 -translate-y-1/2 touch-none rounded-[2px] border border-accent bg-white"
          style={{ left: handle.includes('w') ? left : left + width, top: handle.includes('n') ? top : top + height, cursor: CURSOR[handle] }}
        />
      ))}
    </>
  );
}

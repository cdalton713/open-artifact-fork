import { useSyncExternalStore } from 'react';

import { cameraFrame, GUIDE_COLOR, onCameraFrame, useSpacing } from '../services/engine.ts';
import { toScreen } from '../state/view.ts';

/** The numbers on the equal gaps of a move; the engine draws the segments under them. */
export function SpacingMarks() {
  const gaps = useSpacing((state) => state.gaps);
  const camera = useSyncExternalStore(onCameraFrame, cameraFrame);
  if (!gaps.length) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {gaps.map((gap, index) => {
        const along = (gap.from + gap.to) / 2;
        const at = gap.vertical ? toScreen(camera, gap.at, along) : toScreen(camera, along, gap.at);
        return (
          <div
            key={index}
            data-spacing-mark={gap.vertical ? 'y' : 'x'}
            className="absolute -translate-x-1/2 -translate-y-1/2 rounded px-1 text-[10px] leading-4 tabular-nums text-white"
            style={{ left: at.x, top: at.y, background: GUIDE_COLOR }}
          >
            {gap.size}
          </div>
        );
      })}
    </div>
  );
}

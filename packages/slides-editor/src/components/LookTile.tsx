/**
 * One look of the Theme panel: the slide on the stage as it would be in that
 * look, and the look's name in its heading typeface. Where there is no such
 * slide to show, a sketch in the look's ground, ink and accent takes its place.
 */

import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { SLIDE_HEIGHT, SLIDE_WIDTH } from '@openartifactsai/slides-core';
import { cn } from '@openartifactsai/ui';
import type { ShownLook } from '../services/theme/look-plan.ts';
import type { LookOption } from '../services/theme/theme.ts';
import { SlideThumb } from './SlideThumb.tsx';
import { hoverLook } from './stage/look-preview.ts';

/** The most room a tile's picture takes, px. */
const PICTURE = { width: 96, height: 54 };

/** Props of {@link LookTile}. */
export interface LookTileProps {
  option: LookOption;
  /** The slide on the stage in this look; null where it cannot be shown. */
  shown: ShownLook | null;
  /** The stack that draws the look's heading typeface. */
  sample?: string;
  current: boolean;
  tabStop: boolean;
  onPick: () => void;
}

export function LookTile({ option, shown, sample, current, tabStop, onPick }: LookTileProps): ReactNode {
  const [ground, ink, accent] = option.swatches;
  const fonts = [option.heading, option.body].filter((f, i, all): f is string => Boolean(f) && all.indexOf(f) === i).join(' \u00b7 ');
  const width = Math.round(Math.min(PICTURE.width, (PICTURE.height * SLIDE_WIDTH) / SLIDE_HEIGHT));
  return (
    <button
      type="button"
      role="option"
      aria-selected={current}
      data-look={option.id}
      tabIndex={tabStop ? 0 : -1}
      onClick={onPick}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') hoverLook(current ? null : shown);
      }}
      onPointerLeave={() => hoverLook(null)}
      className={cn(
        'flex w-full min-w-0 items-center gap-2.5 rounded-[8px] p-1.5 text-left outline-none hover:bg-chrome-hover focus-visible:shadow-[inset_0_0_0_1px_var(--color-chrome-accent)]',
        current && 'bg-chrome-hover',
      )}
    >
      <span className="flex shrink-0 items-center justify-center" style={{ width: PICTURE.width }} aria-hidden>
        <span className="block overflow-hidden rounded-[4px] shadow-[0_0_0_1px_var(--chrome-line)]" style={{ width }}>
          {shown ? (
            <SlideThumb slide={shown.slide} />
          ) : (
            <span className="relative flex flex-col justify-center gap-1.5 px-[12%]" style={{ background: ground, aspectRatio: `${SLIDE_WIDTH} / ${SLIDE_HEIGHT}` }}>
              <span className="h-2 w-3/5 rounded-full" style={{ background: ink }} />
              <span className="h-1 w-4/5 rounded-full opacity-60" style={{ background: ink }} />
              <span className="absolute bottom-1.5 right-1.5 size-3 rounded-full" style={{ background: accent }} />
            </span>
          )}
        </span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] text-chrome-fg" style={{ fontFamily: sample }}>
          {option.title}
        </span>
        {option.subtitle || fonts ? <span className="truncate text-[11px] text-chrome-muted">{[option.subtitle, fonts].filter(Boolean).join(' — ')}</span> : null}
      </span>
      {current ? <Check className="size-4 shrink-0 text-chrome-accent" strokeWidth={2} /> : null}
    </button>
  );
}

/**
 * "+ Add slide" and the View menu. They head the slide rail (Add slide as a
 * bare "+"); with the rail hidden, and in the grid and canvas views, they sit
 * in a card at the top-left of the stage instead.
 *
 * Add slide opens the layout picker. The View menu switches between one
 * slide, grid and canvas, shows or hides the slide thumbnails and the
 * speaker notes, and turns "Scroll to zoom" on the canvas on or off.
 */

import { type ReactNode } from 'react';
import { ChevronDown, Keyboard, Plus } from 'lucide-react';
import { cn } from '@openartifactsai/ui';
import { useDeck } from '../state/deck.ts';
import { useUi } from '../state/ui.ts';
import { railWanted, useView, type ViewMode } from '../state/view.ts';
import { canChange } from '../services/commands.ts';
import { Card, ChromeButton, ChromeDivider, ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, MOD, Tip, WheelZoomMenuItem } from '@openartifactsai/editor-kit/react';

const VIEWS: [ViewMode, string][] = [
  ['edit', 'One slide'],
  ['grid', 'Grid'],
  ['canvas', 'Canvas'],
];

/** Whether Add slide shows: the deck can change and has a slide (an empty deck has its own Add slide in the middle of the stage). */
function useCanAddSlide(): boolean {
  const readOnly = useDeck((s) => s.readOnly);
  const hasSlides = useDeck((s) => s.index.order.length > 0);
  return !readOnly && canChange() && hasSlides;
}

/** "+ Add slide" (`bare`: just the "+"): opens the layout picker. */
export function AddSlideButton({ bare = false }: { bare?: boolean }): ReactNode {
  const open = (): void => useUi.getState().open('newSlide');
  return (
    <Tip label="Add slide" shortcut={`${MOD}M`}>
      {bare ? (
        <ChromeButton square aria-label="Add slide" onClick={open}>
          <Plus className="size-4" strokeWidth={1.5} />
        </ChromeButton>
      ) : (
        <ChromeButton size="lg" className="gap-1 pl-1.5 pr-2.5" onClick={open}>
          <Plus className="size-5" strokeWidth={1.5} />
          Add slide
        </ChromeButton>
      )}
    </Tip>
  );
}

/** "View ⌄": one slide, grid or canvas, and what shows. */
export function ViewMenu({ inRail = false }: { inRail?: boolean }): ReactNode {
  const mode = useView((s) => s.mode);
  const showRail = useView(railWanted);
  const showNotes = useView((s) => s.showNotes);
  const view = useView.getState;
  return (
    <ChromeMenu
      tip={{ label: 'Choose what to show' }}
      trigger={
        <ChromeButton size={inRail ? 'md' : 'lg'} className="gap-0.5 pl-2 pr-1" aria-label="View">
          View
          <ChevronDown className="size-4 text-chrome-muted" strokeWidth={1.5} />
        </ChromeButton>
      }
    >
      {VIEWS.map(([m, label]) => (
        <ChromeMenuItem key={m} checked={mode === m} onSelect={() => view().setMode(m)}>
          {label}
        </ChromeMenuItem>
      ))}
      <ChromeMenuSeparator />
      <ChromeMenuItem checked={showRail} disabled={mode !== 'edit'} closeOnClick={false} onSelect={() => view().toggle('showRail')}>
        Slide thumbnails
      </ChromeMenuItem>
      <ChromeMenuItem checked={showNotes} closeOnClick={false} onSelect={() => view().toggle('showNotes')}>
        Speaker notes
      </ChromeMenuItem>
      <WheelZoomMenuItem disabled={mode !== 'canvas'} closeOnClick={false} />
      <ChromeMenuSeparator />
      <ChromeMenuItem icon={<Keyboard className="size-4" />} shortcut="?" onSelect={() => useUi.getState().open('shortcuts')}>
        Keyboard shortcuts
      </ChromeMenuItem>
    </ChromeMenu>
  );
}

/** The rail's header: "+" at the start, View at the end. */
export function RailHeader(): ReactNode {
  const adding = useCanAddSlide();
  return (
    <div className={cn('flex shrink-0 items-center border-b border-chrome-sep px-2 py-4', adding ? 'justify-between' : 'justify-start')}>
      {adding ? <AddSlideButton bare /> : null}
      <ViewMenu inRail />
    </div>
  );
}

/** The top-left card when the rail doesn't show: "+ Add slide" and View. */
export function StartCard(): ReactNode {
  const adding = useCanAddSlide();
  return (
    <Card data-open-artifacts-start-card="" className="h-10 px-1 py-px">
      {adding ? (
        <>
          <AddSlideButton />
          <ChromeDivider />
        </>
      ) : null}
      <ViewMenu />
    </Card>
  );
}

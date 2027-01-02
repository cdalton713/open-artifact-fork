/**
 * The slide menu (right-click on a thumbnail in the rail, grid or canvas):
 * clipboard, duplicate, delete, skip, cover, sections, moves and links.
 */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, ClipboardPaste, Copy, CopyPlus, Eye, EyeOff, Image, Link, ListPlus, MoreHorizontal, Plus, Scissors, Sparkles, Trash2 } from 'lucide-react';
import { cn, Menu, MenuItem, MenuSeparator, MenuSubmenu } from '@openartifactsai/ui';
import { menuOpened } from '../lib/open-menu.ts';
import { useView } from '../state/view.ts';
import { maybeSession } from '../services/session.ts';
import { deckOrder, useDeck } from '../state/deck.ts';
import { askAgentToFix, useAgent } from '../services/agent.ts';
import { copySlidesToMemory, pasteFromMemory, setClipboardRegion, slidesInMemory } from '../services/clipboard.ts';
import { slideMenuRefusals, slideMoves, slidePasteRow } from '../lib/slide-menu.ts';
import { SLIDE_MOVE_KEYS } from '../lib/slide-order-key.ts';
import {
  addSlide,
  canChange,
  copySlideLink,
  deleteSlides,
  duplicateSlides,
  moveSlidesToEdge,
  nudgeSlides,
  setCoverSlide,
  setSlidesHidden,
  slidesToNewSection,
  startSectionAt,
  targetSlides,
} from '../services/commands.ts';

/** The list a slide menu opened from: the column beside the stage, or the strip under it. The slide on stage stays there. */
export type SlideMenuPlace = 'column' | 'strip';

/** What the menu offers for `ids`, read once as it opens: its rows do not change while it is up. */
function menuFacts(ids: readonly string[]) {
  const deck = useDeck.getState();
  const order = deckOrder(deck);
  const single = ids.length === 1 ? ids[0]! : null;
  const held = ids.filter((id) => deck.slides[id]?.held);
  return {
    editing: canChange(),
    agent: useAgent.getState().status.available,
    single,
    held,
    allHidden: ids.every((id) => deck.slides[id]?.slide.hidden),
    startsSection: single !== null && Object.values(deck.index.sections).some((s) => s.start === single),
    isCover: deck.index.cover === single,
    refusals: slideMenuRefusals({ count: ids.length, total: order.length, held: held.length > 0 }),
    paste: slidePasteRow(slidesInMemory()),
    moves: single === null ? { back: false, on: false } : slideMoves(order.indexOf(single), order.length),
  };
}

const why = (reason: string | null) => ({ disabled: reason !== null, title: reason ?? undefined, description: reason ?? undefined });

/** Menu items acting on `ids` (in deck order). `place` is where the menu opened, for one of the slide lists. */
export function SlideMenuItems({ ids, place }: { ids: readonly string[]; place?: SlideMenuPlace }): ReactNode {
  const [{ editing, agent, single, held, allHidden, startsSection, isCover, refusals, paste, moves }] = useState(() => menuFacts(ids));
  const last = ids.at(-1);
  if (last === undefined) return null;
  const many = ids.length > 1;
  const strip = place === 'strip';
  const moveKeys = place ? SLIDE_MOVE_KEYS : undefined;
  const say = (one: string, some: () => string): string => (many ? some() : one);
  const copy = (
    <MenuItem icon={<Copy className="size-4" />} keys={{ mod: true, key: 'C' }} {...why(refusals.copy)} onSelect={() => copySlidesToMemory(ids)}>
      {say(uiText('Copy slide'), () => uiFormat`Copy ${ids.length} slides`)}
    </MenuItem>
  );
  const link = single && maybeSession()?.shell ? (
    <MenuItem icon={<Link className="size-4" />} keys={{ mod: true, alt: true, key: 'L' }} onSelect={() => void copySlideLink(single)}>
      {uiText('Copy link to slide')}
    </MenuItem>
  ) : null;
  if (!editing) return <>{copy}{link}</>;
  return (
    <>
      <MenuItem icon={<CopyPlus className="size-4" />} keys={{ mod: true, key: 'D' }} {...why(refusals.copy)} onSelect={() => duplicateSlides(ids)}>
        {say(uiText('Duplicate slide'), () => uiFormat`Duplicate ${ids.length} slides`)}
      </MenuItem>
      <MenuItem
        icon={<Scissors className="size-4" />}
        keys={{ mod: true, key: 'X' }}
        {...why(refusals.remove)}
        onSelect={() => {
          copySlidesToMemory(ids);
          deleteSlides(ids);
          if (place) setClipboardRegion('slides');
        }}
      >
        {say(uiText('Cut slide'), () => uiFormat`Cut ${ids.length} slides`)}
      </MenuItem>
      {copy}
      <MenuItem icon={<ClipboardPaste className="size-4" />} keys={{ mod: true, key: 'V' }} {...why(paste.refusal)} onSelect={() => pasteFromMemory(last)}>
        {paste.label}
      </MenuItem>
      {link}
      <MenuSeparator />
      <MenuItem icon={allHidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />} {...why(refusals.change)} onSelect={() => setSlidesHidden(ids, !allHidden)}>
        {allHidden
          ? say(uiText('Unskip slide'), () => uiFormat`Unskip ${ids.length} slides`)
          : say(uiText('Skip slide'), () => uiFormat`Skip ${ids.length} slides`)}
      </MenuItem>
      {single && !isCover ? (
        <MenuItem icon={<Image className="size-4" />} onSelect={() => setCoverSlide(single)}>
          {uiText('Set as thumbnail')}
        </MenuItem>
      ) : null}
      <MenuItem icon={<ListPlus className="size-4" />} onSelect={() => slidesToNewSection(ids)}>
        {say(uiText('Move to a new section'), () => uiFormat`Move ${ids.length} slides to a new section`)}
      </MenuItem>
      {single && !startsSection ? (
        <MenuItem icon={<ListPlus className="size-4" />} onSelect={() => startSectionAt(single)}>
          {uiText('Start a section here')}
        </MenuItem>
      ) : null}
      <MenuItem
        icon={<Plus className="size-4" />}
        onSelect={() => {
          useView.getState().showSlide(last);
          addSlide('blank', last);
        }}
      >
        {uiText('Add slide after')}
      </MenuItem>
      {held.length && agent ? (
        <MenuItem icon={<Sparkles className="size-4" />} onSelect={() => void askAgentToFix(held)}>
          {uiText('Ask agent to fix')}
        </MenuItem>
      ) : null}
      {moves.back || moves.on ? (
        <>
          <MenuSeparator />
          <MenuSubmenu label={uiText('Move')} icon={<ArrowUpDown className={cn('size-4', strip && 'rotate-90')} />}>
            {moves.back ? (
              <MenuItem icon={strip ? <ArrowLeft className="size-4" /> : <ArrowUp className="size-4" />} keys={moveKeys?.earlier} onSelect={() => nudgeSlides(-1, ids)}>
                {strip ? uiText('Move left') : uiText('Move up')}
              </MenuItem>
            ) : null}
            {moves.on ? (
              <MenuItem icon={strip ? <ArrowRight className="size-4" /> : <ArrowDown className="size-4" />} keys={moveKeys?.later} onSelect={() => nudgeSlides(1, ids)}>
                {strip ? uiText('Move right') : uiText('Move down')}
              </MenuItem>
            ) : null}
            {moves.back ? (
              <MenuItem keys={moveKeys?.start} onSelect={() => moveSlidesToEdge('start', ids)}>
                {uiText('Move to beginning')}
              </MenuItem>
            ) : null}
            {moves.on ? (
              <MenuItem keys={moveKeys?.end} onSelect={() => moveSlidesToEdge('end', ids)}>
                {uiText('Move to end')}
              </MenuItem>
            ) : null}
          </MenuSubmenu>
        </>
      ) : null}
      <MenuSeparator />
      <MenuItem icon={<Trash2 className="size-4" />} keys={{ key: 'Backspace' }} danger {...why(refusals.remove)} onSelect={() => deleteSlides(ids)}>
        {say(uiText('Delete slide'), () => uiFormat`Delete ${ids.length} slides`)}
      </MenuItem>
    </>
  );
}

/** The slides a thumbnail's menu acts on: the selection when the thumbnail is in it, else its own slide. */
export function menuSlides(id: string): readonly string[] {
  return useView.getState().slideSelection.includes(id) ? targetSlides() : [id];
}

/** The menu of the thumbnail of slide `id`. Give it `id` as its key where the same menu can open on another slide. */
export function ThumbMenuItems({ id, place }: { id: string; place?: SlideMenuPlace }): ReactNode {
  const [ids] = useState(() => menuSlides(id));
  return <SlideMenuItems ids={ids} place={place} />;
}

/**
 * A thumbnail's actions button (shown on hover, on focus and on the current
 * slide): the same menu as a right-click on it. On one of several selected
 * slides it acts on all of them.
 */
export function SlideActions({ id, n, place, className, onOpenChange }: { id: string; n: number; place?: SlideMenuPlace; className?: string; onOpenChange?: (open: boolean) => void }): ReactNode {
  const count = useView((s) => (s.slideSelection.length > 1 && s.slideSelection.includes(id) ? s.slideSelection.length : 1));
  const current = useView((s) => s.current === id);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (): void => {
      setOpen(false);
      onOpenChange?.(false);
    };
    return menuOpened({ close, slides: menuSlides(id) });
  }, [open, onOpenChange, id]);
  const label = count > 1 ? uiFormat`Actions for ${count} slides` : uiFormat`Slide ${n} actions`;
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        if (next && !place && !useView.getState().slideSelection.includes(id)) useView.getState().showSlide(id);
        setOpen(next);
        onOpenChange?.(next);
      }}
      trigger={
        <button
          type="button"
          aria-label={label}
          title={label}
          data-slide-actions
          // The thumbnail under it does not start a drag or open the slide.
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          className={cn(
            'flex size-6 items-center justify-center rounded-[6px] bg-chrome text-chrome-fg shadow-chrome outline-none transition-opacity hover:bg-chrome-hover focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-chrome-focus group-hover:opacity-100 data-[popup-open]:opacity-100 [@media(hover:none)]:opacity-100',
            !open && !current && 'opacity-0',
            className,
          )}
        >
          <MoreHorizontal className="size-4" strokeWidth={1.75} />
        </button>
      }
    >
      {open ? <ThumbMenuItems id={id} place={place} /> : null}
    </Menu>
  );
}

/**
 * F6 walks the keyboard round the editor: from the slide to the formatting
 * strip, the tools at its foot, the cards, the thumbnails, the panel and
 * back, ⇧F6 the other way. These are the rules, without the page: which
 * regions a press tries and in what order, when Escape brings the focus back
 * to the slide, and whose the Delete key is once F6 has reached the
 * thumbnails. `services/focus-regions.ts` finds the regions on the page.
 */

/**
 * The regions, in walking order: the top-left card, the banners, the slide
 * (or the grid or canvas view), the formatting strip, the tools at the foot,
 * the top-right card, the pager and zoom in it, the thumbnails, the edge
 * lines that stand for them, the properties panel and the notifications.
 */
export const FOCUS_REGIONS = ['start', 'notice', 'stage', 'format', 'foot', 'end', 'pager', 'thumbs', 'edge', 'panel', 'toasts'] as const;
export type FocusRegion = (typeof FOCUS_REGIONS)[number];

/** Where the walk starts from when the focus is in no region. */
export const HOME: FocusRegion = 'stage';

/** One region on (1) or back (-1). */
export type RegionStep = 1 | -1;

/** What is read of a key press. */
export interface RegionKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
}

/** Which way a press walks, or null when it is no F6 of the editor's (Alt+F6 is the browser's or the system's). */
export function walkOf(press: Pick<RegionKey, 'key' | 'altKey' | 'shiftKey'>): RegionStep | null {
  if (press.key !== 'F6' || press.altKey) return null;
  return press.shiftKey ? -1 : 1;
}

/** The visit F6 paid the notifications: it goes there first when one comes up, out of the walk's order. */
export interface ToastVisit {
  /** The region the focus came from, null for none. */
  from: FocusRegion | null;
  step: RegionStep;
}

/**
 * The regions to try, nearest first, from the one that has the focus (`null`
 * for none). All but that one: a region that isn't showing is passed over by
 * the page. Out of the notifications the walk goes on from where it left off:
 * the same way, past the region it came from; the other way, back into it.
 */
export function regionsToTry(at: FocusRegion | null, step: RegionStep, visit: ToastVisit | null = null): FocusRegion[] {
  if (at === 'toasts' && visit) {
    const onward = regionsToTry(visit.from, step).filter((id) => id !== 'toasts');
    return visit.step === step ? onward : [visit.from ?? HOME, ...onward];
  }
  const start = FOCUS_REGIONS.indexOf(at ?? HOME);
  const after = [...FOCUS_REGIONS.slice(start + 1), ...FOCUS_REGIONS.slice(0, start)];
  if (step === -1) after.reverse();
  return at === null ? [...after, HOME] : after;
}

/** Whether a press is a bare Escape on a control of the strip or the panel, which leaves it for the slide, its selection kept. */
export function escapesToStage(press: Omit<RegionKey, 'repeat'>, at: FocusRegion | null): at is 'format' | 'panel' {
  if (press.key !== 'Escape' || press.metaKey || press.ctrlKey || press.altKey || press.shiftKey) return false;
  return at === 'format' || at === 'panel';
}

/** What decides whose the Delete key is. */
export interface DeleteAt {
  /** F6 moved the focus, and nothing was pressed with a pointer since. */
  walked: boolean;
  /** The focus is on the slide thumbnails. */
  onThumbs: boolean;
  /** Slides in the deck. */
  slides: number;
}

/**
 * True when Delete is for the slide on the focused thumbnail although rows or
 * columns of a table are picked. The last slide stays, so there it is still
 * for the table; a held key belongs to what its first press deleted.
 */
export function thumbsTakeDelete(press: Omit<RegionKey, 'shiftKey'>, at: DeleteAt): boolean {
  if (press.key !== 'Delete' && press.key !== 'Backspace') return false;
  if (press.repeat || press.metaKey || press.ctrlKey || press.altKey) return false;
  return at.walked && at.onThumbs && at.slides > 1;
}

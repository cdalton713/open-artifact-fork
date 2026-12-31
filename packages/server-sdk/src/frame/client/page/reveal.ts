/**
 * Opening what hides an element, the way the reader would: the closed `<details>` around it, and the tab or button of
 * the page's own that shows the panel it is in. Nothing is forced visible, so the page's state stays its own. For
 * whatever brings the reader to a place: a fragment, a named part, a comment, a look at one element.
 */

/** Controls that are tabs, whatever the page calls them. */
const TABS = ['[role=tab]', 'button.tab', 'button[data-tab]'].join();
/** Those, and the plain buttons of a tab list or a navigation bar. */
const SWITCHES = [TABS, 'nav > button', '[role=tablist] > button'].join();

/** In comment mode a press places a comment, so nothing here presses anything. */
let commenting = false;
export function setCommenting(on: boolean): void {
  commenting = on;
}

/**
 * Once the window has a size. It has none while the page loads under the shell's cover on a busy computer, in a panel
 * that is not displayed or in a tab in the background: nothing in it is laid out then, so all of it would read as hidden.
 */
export function sized(): Promise<void> {
  if (innerHeight > 0 && innerWidth > 0) return Promise.resolve();
  return new Promise((done) => addEventListener('resize', () => done(sized()), { once: true }));
}

const closedDetails = 'details:not([open])';

/** Laid out, and not inside a closed `<details>` (Chrome gives the boxes of what one holds). */
export function onShow(el: Element): boolean {
  if (el.getClientRects().length === 0) return false;
  for (let box = el.closest(closedDetails); box; box = box.parentElement?.closest(closedDetails) ?? null) {
    if (!inSummaryOf(box, el)) return false;
  }
  return true;
}
const inSummaryOf = (details: Element, el: Element): boolean => details.querySelector(':scope > summary')?.contains(el) === true;

export const isTab = (el: Element): boolean => el.matches(TABS) || (el.localName === 'button' && el.parentElement?.getAttribute('role') === 'tablist');

/** Whether a control says that what it shows is showing. */
export function isOn(control: Element): boolean {
  if (['aria-selected', 'aria-expanded', 'aria-pressed'].some((name) => control.getAttribute(name) === 'true')) return true;
  const current = control.getAttribute('aria-current');
  return (current !== null && current !== 'false') || control.getAttribute('data-state') === 'active' || control.classList.contains('active');
}

/**
 * Whether it may be pressed for the reader: a press changes what the page shows and nothing else (it sends no form,
 * follows no link away), and the control is enabled.
 */
export function pressable(control: Element | null | undefined): control is HTMLElement {
  if (commenting || !(control instanceof HTMLElement) || control.localName === 'input') return false;
  if (control.matches(':disabled,[aria-disabled=true],[commandfor],[popovertarget]') || control.closest('label,[inert]')) return false;
  if (control.parentElement?.closest('button')) return false;
  const link = control.closest('a[href]');
  if (link && !link.getAttribute('href')?.startsWith('#')) return false;
  return !(control instanceof HTMLButtonElement) || control.type === 'button' || control.form === null;
}

export function press(control: HTMLElement): void {
  // Some tab widgets switch as the button goes down, before any click.
  if (control.getAttribute('role') === 'tab') {
    for (const type of ['mousedown', 'mouseup']) control.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  }
  control.click();
}

function byIds(ids: string | null): Element[] {
  return (ids ?? '').split(/\s+/).flatMap((id) => (id && document.getElementById(id)) || []);
}

/**
 * The button of a row where each names its panel in the same data attribute (`<button data-view="costs">` for
 * `#costs`). Sure enough to press only when the row reads as a switch between this panel and the others: no two
 * buttons name the same one, and the button that is on names a sibling of the panel.
 */
function buttonNaming(panel: Element): Element | null {
  for (const button of document.querySelectorAll<HTMLElement>(SWITCHES)) {
    const key = Object.keys(button.dataset).find((name) => button.dataset[name] === panel.id);
    const bar = button.closest('nav,[role=tablist]') ?? button.parentElement;
    if (key === undefined || !bar || !pressable(button)) continue;
    const row = [...bar.querySelectorAll<HTMLElement>(SWITCHES)].filter((other) => other.dataset[key] !== undefined);
    if (new Set(row.map((other) => other.dataset[key])).size !== row.length) continue;
    const siblings = [...(panel.parentElement?.children ?? [])].filter((other) => other !== panel && other.localName === panel.localName && other.id !== '');
    if (siblings.some((other) => other.contains(bar))) continue;
    if (row.some((other) => (isOn(other) || other.classList.contains('on')) && siblings.some((sibling) => sibling.id === other.dataset[key]))) return button;
  }
  return null;
}

/** The page's control that shows `panel`: the one its labels name, else the button that has its id in its data. */
function controlOf(panel: Element): HTMLElement | null {
  if (panel.getAttribute('role') === 'tabpanel') {
    const tab = byIds(panel.getAttribute('aria-labelledby')).find((el) => isTab(el));
    if (pressable(tab)) return tab;
  }
  if (!panel.id) return null;
  const id = CSS.escape(panel.id);
  // Not every control of a panel shows it (the arrows of a carousel): a tab does, and a button that says it folds it.
  const folds = (el: Element): boolean => el.localName === 'button' && el.hasAttribute('aria-expanded') && !el.hasAttribute('aria-haspopup');
  const shows = [...document.querySelectorAll(`[aria-controls~="${id}"]`)].filter((el) => isTab(el) || folds(el));
  return [...shows, ...document.querySelectorAll(`button[data-tab="${id}"]`), buttonNaming(panel)].find((el) => pressable(el)) ?? null;
}

/**
 * Opens what hides `el`, the outermost first; true when it did anything. The page may show it a moment later (its
 * framework draws, a panel fades in). `el` may itself be a tab: then it is pressed, unless it is on.
 */
export function reveal(el: Element): boolean {
  const steps: (() => void)[] = [];
  let link: URL | null = null;
  for (let box: Element | null = el; box && box !== document.documentElement; box = box.parentElement) {
    if (box instanceof HTMLDetailsElement) {
      const details = box;
      if (!details.open && !inSummaryOf(details, el)) steps.unshift(() => (details.open = true));
      continue;
    }
    if (box.getClientRects().length > 0) continue;
    const control = controlOf(box);
    if (control) {
      if (!isOn(control)) steps.unshift(() => press(control));
      continue;
    }
    if (!link && box.id && !commenting && document.querySelector(`a[href="#${CSS.escape(box.id)}"]`)) link = new URL(`#${encodeURIComponent(box.id)}`, location.href);
  }
  // A page that shows its panels by the fragment (`:target`, a hash router) has no control, but a link to this one.
  const to = link;
  if (!steps.length && to && to.hash !== location.hash) steps.push(() => location.replace(to.href));
  if (isTab(el) && onShow(el) && pressable(el) && !isOn(el)) steps.push(() => press(el));
  for (const step of steps) step();
  return steps.length > 0;
}

/** Calls `then` with the element once it shows after {@link reveal}, or with null when it had time to and does not. */
export function whenShown<T extends Element>(find: () => T, then: (el: T | null) => void): void {
  const waits = [300, 200];
  const look = (): void => {
    const el = find();
    if (onShow(el)) return then(el);
    const wait = waits.shift();
    if (wait === undefined) then(null);
    else setTimeout(look, wait);
  };
  look();
}

/** Scrolls `el` to the top of the window, clear of a header the page pins there. */
export function bringToTop(el: Element): void {
  el.scrollIntoView({ block: 'start', behavior: 'instant' });
  const { top, left, width } = el.getBoundingClientRect();
  // Scrolled as far as it goes, it may be a part of a pixel above the edge.
  if (top <= -1 || top >= innerHeight) return;
  let over = document.elementFromPoint(Math.min(Math.max(left + width / 2, 0), innerWidth - 1), top + 1);
  while (over && !/^(fixed|sticky)$/.test(getComputedStyle(over).position)) over = over.parentElement;
  if (over && !over.contains(el) && !el.contains(over)) scrollBy({ top: top - over.getBoundingClientRect().bottom, behavior: 'instant' });
}

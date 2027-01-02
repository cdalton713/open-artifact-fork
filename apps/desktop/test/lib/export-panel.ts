/**
 * Exports from the Share panel in the app's tab: a format has one row, on the panel's Export page or on the page behind
 * it ("More formats"), and its options are in the menu at the row's end.
 */
import type { Page } from './cdp.ts';
import { buttonNamed } from './cdp.ts';

const inPanel = (selector: string) => `document.querySelector('[data-share-pop]:not([data-closed]) ${selector}')`;

/** The panel is a dialog over the whole page and stays open after an export: Escape closes it (see `clickOn`). */
async function closePanel(view: Page) {
  if (!(await view.evaluate("!!document.querySelector('[data-share-pop]:not([data-closed])')"))) return;
  await view.evaluate(
    "(document.querySelector('[data-share-pop]:not([data-closed])') ?? document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })), true",
  );
  await view.waitFor("!document.querySelector('[data-share-pop]:not([data-closed])')");
}

/** Exports `what`, as the panel names it: a format, or `<format> · <option>`; from Artifact options, or from Share. */
export async function pickExport(view: Page, what: string, { from = 'Artifact options' } = {}) {
  const [format, option] = what.split(' · ');
  await closePanel(view);
  await view.clickOn(from === 'Share' ? "document.querySelector('button[aria-label=Share]')" : buttonNamed(from));
  await view.clickOn(from === 'Share' ? inPanel('[data-share-step=export]') : buttonNamed('Export'));
  const row = inPanel(`[data-export-row="${format}"]:not([disabled])`);
  const more = inPanel('[data-share-step=more]');
  // The page's formats arrive with its report; the ones past the first few are behind More formats.
  await view.waitFor(`!!${inPanel('[data-export-row]')} && (!!${row} || !!${more})`);
  if (!(await view.evaluate(`!!${row}`))) await view.clickOn(more);
  if (!option) return view.clickOn(row, { timeoutMs: 15_000 });
  await view.waitFor(`!!${row}`);
  await view.clickOn(inPanel(`[data-export-options="${format}"]`));
  return view.clickOn(
    `[...document.querySelectorAll('[data-share-menu] [data-share-item]:not([data-disabled])')].find((item) => !item.closest('[data-closed]') && item.firstElementChild.firstElementChild.textContent === ${JSON.stringify(option)})`,
  );
}

// The Share panel's Export page and the page behind it ("More formats"), for the tests that export something.
//
// A format has one row, on one of the two pages, and its options are in the menu at the row's end. A test names what it
// exports as the panel does: `Word`, or with an option `PDF · A4`.

import assert from 'node:assert/strict';

const sleep = ms => new Promise(done => setTimeout(done, ms));

/** The panel on screen: one that is closing keeps its rows until its fade-out ends, and a click there goes past them. */
const PANEL = "document.querySelector('[data-share-pop][data-open]:not([data-ending-style])')";
const inPanel = selector => `(${PANEL}?.querySelector(${JSON.stringify(selector)}) ?? null)`;
const step = name => inPanel(`[data-share-step="${name}"]:not(:disabled)`);

/** The row of the format `name` on the page on screen, while it can be picked. */
export const exportRow = name => inPanel(`[data-export-row=${JSON.stringify(name)}]:not(:disabled)`);

/** Clicks `element`, with the real mouse, once it has stopped moving. */
async function press(page, element, what) {
  assert.ok(await page.waitFor(`!!${element}`, 15000), `nothing to click: ${what}; the panel says: ${await page.evaluate(`${PANEL}?.innerText`)}`);
  // A tab behind another one draws nothing, and the click would wait for it to.
  if (await page.evaluate('document.hidden')) await page.cdp('Page.bringToFront');
  let last = '';
  for (let i = 0; i < 100; i++) {
    const at = await page.evaluate(`(() => { const e = ${element}; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return r.width ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`);
    if (at && String(at) === last) return page.click(...at);
    last = String(at);
    await sleep(50);
  }
  assert.fail(`it does not stay to be clicked: ${what}`);
}

/** Opens the panel, unless it is open, on its Export page. */
export async function openExport(page) {
  if (!(await page.evaluate(`!!${PANEL}`))) await press(page, "document.querySelector('header button[aria-label=\"Share\"]')", 'Share');
  const listed = inPanel('[data-export-downloads=""]');
  // The page with the rest is behind this one.
  if (await page.evaluate(`!${listed} && !${step('export')} && !!${inPanel('[data-share-back]')}`)) await press(page, inPanel('[data-share-back]'), 'Back');
  if (!(await page.evaluate(`!!${listed}`))) {
    // The cards above the row push it down when they come and there are more than usual.
    await page.waitFor(`!${inPanel('[data-share-loading]')}`, 15000);
    await press(page, step('export'), 'Export');
  }
  assert.ok(await page.waitFor(`!!${inPanel('[data-export-row]')}`, 15000), `the Export page lists nothing; the panel says: ${await page.evaluate(`${PANEL}?.innerText`)}`);
}

/** Goes to the page that lists the format `name`, and answers its row. */
export async function findExport(page, name) {
  const row = exportRow(name);
  for (let i = 0; i < 4; i++) {
    await openExport(page);
    if (await page.waitFor(`!!${row}`, i ? 5000 : 1500)) return row;
    if (await page.evaluate(`!!${step('more')}`)) {
      await press(page, step('more'), 'More formats');
      if (await page.waitFor(`!!${row}`, 1500)) return row;
      await press(page, inPanel('[data-share-back]'), 'Back');
    }
  }
  return assert.fail(`no export row ${name}; there are: ${JSON.stringify(await listExports(page))}`);
}

/** The labels of the options of the format `name`, each with ` (off)` when it cannot be picked; its menu closed again. */
export async function exportOptions(page, name) {
  await findExport(page, name);
  await press(page, inPanel(`[data-export-options=${JSON.stringify(name)}]`), `the options of ${name}`);
  assert.ok(await page.waitFor("!!document.querySelector('[data-share-menu] [data-share-item]')", 5000), `the options of ${name} do not open`);
  const options = await page.evaluate("[...document.querySelectorAll('[data-share-menu] [data-share-item]')].map(item => [...item.firstElementChild.children].map(line => line.textContent).concat(item.hasAttribute('data-disabled') ? '(off)' : []))");
  await page.press('Escape');
  assert.ok(await page.waitFor("!document.querySelector('[data-share-menu]')", 5000), `the options of ${name} do not close`);
  return options;
}

/** Exports `what`: a format, or `<format> · <option>`. */
export async function pickExport(page, what) {
  const [name, option] = what.split(' · ');
  const row = await findExport(page, name);
  if (option === undefined) return press(page, row, name);
  await press(page, inPanel(`[data-export-options=${JSON.stringify(name)}]`), `the options of ${name}`);
  const item = `([...document.querySelectorAll('[data-share-menu] [data-share-item]:not([data-disabled])')].find(e => e.firstElementChild.firstElementChild.textContent === ${JSON.stringify(option)}) ?? null)`;
  return press(page, item, what);
}

/** The formats of both pages that can be exported now, in order; the panel stays on its Export page. */
export async function listExports(page) {
  await openExport(page);
  const rows = `[...(${PANEL}?.querySelectorAll('[data-export-row]:not(:disabled)') ?? [])].map(e => e.dataset.exportRow)`;
  const names = await page.evaluate(rows);
  if (!(await page.evaluate(`!!${step('more')}`))) return names;
  await press(page, step('more'), 'More formats');
  await page.waitFor(`!!${inPanel('[data-export-downloads="more"], [data-send-connect]')}`, 5000);
  names.push(...(await page.evaluate(rows)));
  await press(page, inPanel('[data-share-back]'), 'Back');
  assert.ok(await page.waitFor(`!!${inPanel('[data-export-downloads=""]')}`, 5000), 'Back does not return to the Export page');
  return names;
}

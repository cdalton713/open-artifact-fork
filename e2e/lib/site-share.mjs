// The Share panel on a site's own Shell, driven the way a person does: the role picker at the end of the general
// access row, the one Copy link under it (what it copies is caught in the page, so nothing reaches the system's
// clipboard), its ⋯ menu, and the settings page behind the gear in the panel's title row.
import assert from 'node:assert/strict';
import { centerOf } from './host-page.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

/**
 * Clicks the element `selector` (an expression) finds with the real mouse, once it is there and has stopped moving
 * (the panel and its menus grow in as they open).
 */
async function clickOn(page, selector, what = selector) {
  assert.ok(await page.waitFor(selector, 15000), `nothing to click: ${what}`);
  let at = await page.evaluate(centerOf(selector));
  for (let i = 0; i < 20 && at; i++) {
    await sleep(100);
    const now = await page.evaluate(centerOf(selector));
    const still = now && Math.abs(now[0] - at[0]) < 0.5 && Math.abs(now[1] - at[1]) < 0.5;
    at = now;
    if (still) break;
  }
  assert.ok(at, `nothing to click: ${what}`);
  await page.click(...at);
}

/** The open Share panel; one that is closing (fading out) is left out. */
export const POP = '[data-share-pop]:not([data-ending-style])';
const inPop = selector => `document.querySelector(${JSON.stringify(`${POP} ${selector}`)})`;

/** The Shell's Share button. */
export const SHARE_BUTTON = "document.querySelector('header button[aria-label=\"Share\"]')";
/** The general access row's button, which opens its menu. */
export const GENERAL_ACCESS = inPop('[aria-label="General access"]');
/** The footer under general access; its `data-share-copy-role` is the role the copied link gives, or `address`. */
export const FOOTER = inPop('[data-share-copy]');
/** The line beside Copy link: who the copied link lets in. */
export const COPY_LINE = inPop('[data-share-copy-line]');
/** Copy link, or Turn on link while the picked role's link is off. */
export const COPY_BUTTON = inPop('[data-share-copy-button] button');
/** Turn on link. */
export const TURN_ON = inPop('[data-share-copy-button] [data-share-turn-on]');
/** The footer's ⋯. */
export const MORE = inPop('[data-share-copy-more]');
/** The role picker; its `data-share-role` is the picked role. */
export const ROLE_PICKER = inPop('[data-share-role]');
/** The gear in the panel's title row, and the settings page it opens. */
export const GEAR = inPop('[data-share-settings-open]');
export const SETTINGS = inPop('[data-share-settings]');
export const SETTINGS_BACK = inPop('[data-share-settings-back]');
/** A setting on the settings page (`viewersCanExport`, `editorsCanAskAgent`, `siteDefault`); `data-on` says its state. */
export const setting = which => inPop(`[data-share-setting="${which}"]`);
/** The item `key` of the panel menu that is open (one closing fades out a moment). */
export const menuItem = key => `document.querySelector(${JSON.stringify(`[data-share-menu]:not([data-ending-style]) [data-share-item="${key}"]`)})`;

/** Runs `press` and returns the text it copied, caught in the page. */
export async function copiedBy(page, press, what) {
  await page.evaluate('window.copied = null; navigator.clipboard.writeText = async value => { window.copied = value; }');
  await press();
  assert.ok(await page.waitFor('window.copied !== null', 5000), `${what} copied nothing`);
  return page.evaluate('window.copied');
}

/** What Copy link copies now. */
export async function copyLink(page) {
  assert.ok(await page.waitFor(`!!${COPY_BUTTON} && !${TURN_ON} && !${COPY_BUTTON}.disabled`, 15000), 'no Copy link to press');
  return copiedBy(page, () => clickOn(page, COPY_BUTTON, 'Copy link'), 'Copy link');
}

/** What the ⋯ item `key` copies (`address`: the artifact's address, for people who already have access). */
export async function copyFromMore(page, key) {
  return copiedBy(
    page,
    async () => {
      await clickOn(page, MORE, '⋯ beside Copy link');
      await clickOn(page, menuItem(key), `⋯ → ${key}`);
    },
    `⋯ → ${key}`,
  );
}

/** Opens ⋯ and presses its item `key` (`off`, `reset`). */
export async function fromMore(page, key) {
  await clickOn(page, MORE, '⋯ beside Copy link');
  await clickOn(page, menuItem(key), `⋯ → ${key}`);
}

/** Sets general access to `access` (`restricted`, `link`, `public`) from its menu. */
export async function setAccess(page, access) {
  await clickOn(page, GENERAL_ACCESS, 'General access');
  await clickOn(page, menuItem(access), `general access: ${access}`);
}

/** Picks `role` in the role picker beside general access. */
export async function pickRole(page, role) {
  assert.ok(await page.waitFor(ROLE_PICKER, 15000), 'no role picker beside general access');
  if ((await page.evaluate(`${ROLE_PICKER}.dataset.shareRole`)) === role) return;
  await clickOn(page, ROLE_PICKER, 'the role picker');
  await clickOn(page, menuItem(role), `the ${role} role`);
  assert.ok(await page.waitFor(`${ROLE_PICKER}?.dataset.shareRole === ${JSON.stringify(role)}`, 10000), `${role} was not picked`);
}

/** The invitation for `role`: the role picked, its link turned on when it is off, and copied with Copy link. */
export async function roleLink(page, role) {
  await pickRole(page, role);
  if (await page.evaluate(`!!${TURN_ON}`)) await clickOn(page, TURN_ON, `Turn on link (${role})`);
  assert.ok(await page.waitFor(`${FOOTER}?.dataset.shareCopyRole === ${JSON.stringify(role)}`, 10000), `Copy link does not give the ${role} link`);
  return copyLink(page);
}

/** Opens the settings page behind the gear, opening the Share panel first when it is closed. */
export async function openSettings(page) {
  if (await page.evaluate(`!!${SETTINGS}`)) return;
  if (!(await page.evaluate(`!!${GEAR}`))) await clickOn(page, SHARE_BUTTON, 'Share');
  await clickOn(page, GEAR, 'the settings gear');
  assert.ok(await page.waitFor(SETTINGS, 10000), 'the settings page did not open');
}

/** Whether the setting `which` is on, as its switch shows it (the settings page open). */
export async function settingOn(page, which) {
  assert.ok(await page.waitFor(setting(which), 10000), `no ${which} setting`);
  return (await page.evaluate(`${setting(which)}.dataset.on`)) === 'true';
}

/** Turns the setting `which` on or off on the settings page (opened first when it is not). */
export async function setSetting(page, which, on) {
  await openSettings(page);
  if ((await settingOn(page, which)) !== on) await clickOn(page, `${setting(which)}.querySelector('[role=switch]')`, which);
  assert.ok(await page.waitFor(`${setting(which)}?.dataset.on === '${on}'`, 10000), `${which} did not turn ${on ? 'on' : 'off'}`);
}

/** Back from the settings page to the Share tab. */
export async function leaveSettings(page) {
  await clickOn(page, SETTINGS_BACK, 'Back');
  assert.ok(await page.waitFor(`!${SETTINGS} && !!${FOOTER}`, 10000), 'Back did not return to the Share tab');
}

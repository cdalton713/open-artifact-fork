/**
 * A comment whose target was taken out, opened from its row of All comments: the same check for every type. Everything
 * is found in whichever frame draws it (the editor's, or the page's inner shell), through shadow roots and frames of
 * the same origin.
 */

import assert from 'node:assert/strict';
import { until } from './http.mjs';

const DEEP = `(sel => { const out = []; const walk = r => { for (const el of r.querySelectorAll('*')) { if (el.matches(sel)) out.push(el); if (el.shadowRoot) walk(el.shadowRoot); if (el.tagName === 'IFRAME' && el.contentDocument) walk(el.contentDocument); } }; walk(document); return out; })`;
const deep = sel => `${DEEP}(${JSON.stringify(sel)})`;
const CARDS = deep('[data-comment-card]');
const PANEL = `${deep('[data-comments-panel]')}[0]`;

/**
 * `p`: a page of `lib/browser.mjs`, in comment mode or not. `text`: the comment's words, `note`: what its card says of
 * its place once that is gone. `saved()`: the thread as stored now. `shot(name)`: takes a picture, when asked for.
 */
export function goneComment(p, { text, note, saved, shot = async () => {} }) {
  const row = `[...(${PANEL}?.querySelectorAll('article') ?? [])].find(el => el.textContent.includes(${JSON.stringify(text)}))`;
  const inCard = label => `[...(${CARDS}[0]?.querySelectorAll('button') ?? [])].find(b => b.getAttribute('aria-label') === ${JSON.stringify(label)})`;
  const reply = `${CARDS}[0]?.querySelector('textarea[aria-label="Reply"]')`;
  /** The first frame's answer that is one. */
  const first = async expression => (await p.evaluateAll(expression).catch(() => [])).find(value => value !== undefined && value !== null);
  /** The list, the comment's row and the cards on the page. */
  const look = async () => (await first(`(() => {
    const panel = ${PANEL}, cards = ${CARDS}, card = cards[0];
    if (!panel && !card) return undefined;
    const box = card?.getBoundingClientRect(), field = card?.querySelector('textarea')?.getBoundingClientRect();
    const hit = field && card.getRootNode().elementFromPoint(field.left + field.width / 2, field.top + field.height / 2);
    return {
      list: !!panel, current: !!${row}?.hasAttribute('data-active'), cards: cards.length, words: card?.textContent ?? '',
      docked: !!card?.closest('[data-comments-whole-card]'),
      clear: !panel || !card || box.right <= panel.getBoundingClientRect().left,
      open: !!hit && card.contains(hit),
    };
  })()`)) ?? { list: false, current: false, cards: 0, words: '', docked: false, clear: true, open: false };
  const fail = async what => {
    await shot('fail-gone-comment');
    assert.fail(`${what}: ${JSON.stringify({ ...await look(), rows: await first(`[...(${PANEL}?.querySelectorAll('article') ?? [])].map(el => el.textContent.slice(0, 60))`) })}`);
  };
  const sees = async (what, holds, ms = 8000) => {
    if (!await until(async () => holds(await look()), ms)) await fail(what);
  };
  const press = async (what, expression) => {
    if (!await until(() => first(`(el => el ? (el.click(), true) : undefined)(${expression})`), 6000)) await fail(`nothing to press: ${what}`);
  };
  const one = now => now.cards === 1 && now.words.includes(text);
  const atPin = now => one(now) && !now.docked && !now.words.includes(note);
  const byList = now => one(now) && now.docked && now.clear && now.open && now.words.includes(note);

  const openList = async () => {
    if ((await look()).list) return;
    await press('More comment options', `${deep('button[aria-label="More comment options"]')}[0]`);
    await press('Show all comments', `${deep('[role=menuitem]')}.find(el => el.textContent.includes('Show all comments'))`);
    await sees('the list did not open', now => now.list);
  };
  const openRow = () => press('the row', row);
  const closed = how => sees(`${how} left the card open`, now => now.cards === 0 && now.list, 4000);

  return {
    /**
     * With the comment's card open at its pin, its target goes (`remove`) and comes back (`restore`). `away`: the view
     * went elsewhere as the target went, so the row is pressed again for the card at its pin.
     */
    async follows({ remove, restore, away = false }) {
      await openList();
      await openRow();
      await sees('the row did not open the card at its pin', now => now.current && atPin(now));
      await remove();
      await sees('the card did not go to the list as its place went', byList, 15000);
      await restore();
      if (away) {
        await sees('the card stayed by the list with its place back', now => !now.docked, 15000);
        await openRow();
      }
      await sees('the card did not go back to its pin', atPin, 15000);
      await remove();
      await sees('the card did not go to the list again', byList, 15000);
    },
    /** With its target gone: the row opens one card, to read, answer, close with Close and Escape, and resolve. */
    async check() {
      await openList();
      if ((await look()).cards) await press('Close', inCard('Close'));
      await closed('Close');
      const open = async () => {
        await openRow();
        await sees('the row opened no card by the list', now => now.current && byList(now));
      };
      await open();
      await shot('gone-comment-card');

      assert.ok(await first(`(el => el ? (el.focus(), true) : undefined)(${reply})`), 'the card has no reply field');
      await p.type('Where did it go?');
      await p.press('Enter');
      assert.ok(await until(() => saved().messages.some(m => m.text === 'Where did it go?'), 10000), 'the answer was not saved');
      await sees('the answer does not show', now => byList(now) && now.words.includes('Where did it go?'));

      assert.ok(await first(`(el => el ? (el.focus(), true) : undefined)(${reply})`), 'the card has no reply field after an answer');
      await p.press('Escape');
      await closed('Escape');
      await open();
      await press('Close', inCard('Close'));
      await closed('Close');
      await open();
      await press('Resolve', inCard('Resolve'));
      assert.ok(await until(() => saved().status === 'resolved', 10000), 'not resolved');
    },
    /** Closes what is left open. */
    async tidy() {
      for (let n = 0; n < 2; n++) await first(`[${inCard('Close')}, ...(${PANEL}?.querySelectorAll('button[aria-label="Close"]') ?? [])].filter(Boolean).map(b => b.click()).length || undefined`);
    },
  };
}

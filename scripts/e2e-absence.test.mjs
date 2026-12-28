// What `page.waitFor` of the e2e tests takes as "gone from every frame" (e2e/lib/absence.mjs).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { saysOnlyAbsent } from '../e2e/lib/absence.mjs';

describe('a wait for something to be gone', () => {
  for (const expression of [
    `!document.querySelector('ins')`,
    ` !document.querySelector('.a, .b > c')?.textContent.includes('x && y') `,
    `!(document.querySelector('a') || document.querySelector('b'))`,
    `(!document.querySelector('[data-x="1"]'))`,
    `!document.querySelector('a') && !document.querySelector('b')`,
    `!/a[/)]b?/.test(document.body.innerText)`,
    `![...document.querySelectorAll('button')].some(b => b.textContent === 'Go' && b.disabled)`,
    '!document.querySelector(`[id="${"x" + (1 ? "}" : "")}"]`)',
    `!document.querySelector('a')?.isConnected`,
  ]) it(`is one: ${expression}`, () => assert.equal(saysOnlyAbsent(expression), true));

  for (const expression of [
    `!!document.querySelector('ins')`,
    `document.querySelector('ins')`,
    `!document.querySelector('a') && document.querySelector('b')`,
    `document.querySelector('b') && !document.querySelector('a')`,
    `!document.querySelector('a') || !document.querySelector('b')`,
    `!document.querySelector('a') === true`,
    `!open ? a : b`,
    `!key in object`,
    `(() => !document.querySelector('a'))()`,
    `window === top && !document.querySelector('a')`,
    'true',
    '',
  ]) it(`is not one: ${expression}`, () => assert.equal(saysOnlyAbsent(expression), false));
});

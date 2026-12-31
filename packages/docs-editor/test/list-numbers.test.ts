import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type Block, h, li, ol, olFrom, press, quote, ul } from './press.ts';

function lines(rows: [name: string, blocks: Block[], line: string, keys: string, now: string][]) {
  for (const [name, blocks, line, keys, now] of rows) it(name, () => assert.equal(press(blocks, line, ...keys.split(', ')), now));
}

const three = () => [ol('a', 'b', 'c')];

describe('a numbered list cut in two goes on counting', () => {
  lines([
    ['by Enter in an empty item', three(), 'b|', 'Enter, Enter', 'ol[a, b] _ ol3[c] at |'],
    ['after its first item', three(), 'a|', 'Enter, Enter', 'ol[a] _ ol2[b, c] at |'],
    ['by Shift-Tab', three(), 'b|', 'Shift-Tab', 'ol[a] b ol2[c] at b|'],
    ['by its own button', three(), 'b|', 'Mod-Shift-7', 'ol[a] b ol2[c] at b|'],
    ['from the number it starts with', [olFrom(3, 'a', 'b', 'c', 'd')], 'b|', 'Enter, Enter', 'ol3[a, b] _ ol5[c, d] at |'],
    ['in a quote', [quote(...three())], 'b|', 'Shift-Tab', 'quote[ol[a] b ol2[c]] at b|'],
    ['in an item', [ol(li('a', ol('x', 'y', 'z')), 'b')], 'y|', 'Enter, Enter', 'ol[a ol[x, y] _ ol3[z], b] at |'],
    ['twice', [ol('a', 'b', 'c', 'd', 'e')], 'b|', 'Enter, Enter, d|, Enter, Enter', 'ol[a, b] _ ol3[c, d] _ ol5[e] at |'],
    ['with a divider', three(), 'b|', 'Enter, Enter, type ---', 'ol[a, b] rule _ ol3[c] at |'],
    ['its first item leaving starts it over', three(), 'a|', 'Shift-Tab', 'a ol[b, c] at a|'],
    ['so does an item going one level up', [ol(li('a', ol('x', 'y', 'z')), 'b')], 'y|', 'Shift-Tab', 'ol[a ol[x], y ol[z], b] at y|'],
    ['bullets have no numbers', [ul('a', 'b', 'c')], 'b|', 'Enter, Enter', 'ul[a, b] _ ul[c] at |'],
    ['two items at once', [ol('a', 'b', 'c', 'd')], 'b|-c|', 'Shift-Tab', 'ol[a] b c ol2[d] at not a caret'],
  ]);
});

describe('Undo takes the cut and its number back together', () => {
  lines([
    ['Enter', [ol('a', 'b', 'c')], 'b|', 'Enter, Enter, Mod-z', 'ol[a, b, _, c] at |'],
    ['Shift-Tab', three(), 'b|', 'Shift-Tab, Mod-z', 'ol[a, b, c] at b|'],
    ['Redo cuts it again, numbered', three(), 'b|', 'Shift-Tab, Mod-z, Mod-Shift-z', 'ol[a] b ol2[c] at b|'],
    ['and Undo once more', three(), 'b|', 'Shift-Tab, Mod-z, Mod-Shift-z, Mod-z', 'ol[a, b, c] at b|'],
    ['a list that follows', [ol('a', 'b'), 'text', olFrom(3, 'c')], 'b|', 'Shift-Tab, Mod-z', 'ol[a, b] text ol3[c] at b|'],
    ['two lists made one', [ol('a'), 'w', ol('b')], '|w', 'type 2. , Mod-z', 'ol[a] 2. w ol[b] at 2. |w'],
  ]);
});

describe('a numbered list that goes on from the one above', () => {
  const pair = (start: number) => [ol('a', 'b'), 'text', olFrom(start, 'c', 'd')];
  lines([
    ['counts an item more', pair(3), 'b|', 'Enter, type n', 'ol[a, b, n] text ol4[c, d] at n|'],
    ['and one less', pair(3), 'b|', 'Shift-Tab', 'ol[a] b text ol2[c, d] at b|'],
    ['and so does the one after it', [...pair(3), 'more', olFrom(5, 'e')], 'b|', 'Enter, type n', 'ol[a, b, n] text ol4[c, d] more ol6[e] at n|'],
    ['past headings and bullets', [ol('a', 'b'), h('H'), ul('q'), olFrom(3, 'c', 'd')], 'b|', 'Enter, type n', 'ol[a, b, n] #H ul[q] ol4[c, d] at n|'],
    ['one with a number of its own keeps it', pair(7), 'b|', 'Enter, type n', 'ol[a, b, n] text ol7[c, d] at n|'],
    ['one that starts over too', [ol('a', 'b'), 'text', ol('c', 'd')], 'b|', 'Enter, type n', 'ol[a, b, n] text ol[c, d] at n|'],
    ['an item in a list of its own counts nothing', [ol(li('a', ol('x')), 'b'), 'text', olFrom(3, 'c')], 'x|', 'Enter, type n', 'ol[a ol[x, n], b] text ol3[c] at n|'],
  ]);
});

describe('numbered lists that come to stand side by side', () => {
  lines([
    ['are one', [ol('a'), 'w', ol('b')], '|w', 'type 2. ', 'ol[a, w, b] at |w'],
    ['a new one above takes in the list', ['w', ol('a', 'b')], '|w', 'type 1. ', 'ol[w, a, b] at |w'],
    ['and gives its number', ['w', olFrom(4, 'a', 'b')], '|w', 'type 3. ', 'ol3[w, a, b] at |w'],
    ['back in the gap a list was cut at', three(), 'b|', 'Enter, Enter, type 3. ', 'ol[a, b, _, c] at |'],
    ['not when the button made one', [ol('a'), 'w', ol('b')], '|w', 'Mod-Shift-7', 'ol[a] ol[w] ol[b] at |w'],
    ['nor when it changed the kind', [ol('a'), ul('w'), ol('b')], '|w', 'Mod-Shift-7', 'ol[a] ol[w] ol[b] at |w'],
    ['nor out of a quote', [ol('a'), quote(ol('b'))], 'b|', 'Mod-Shift-b', 'ol[a] ol[b] at b|'],
    ['nor bullets', [ul('a'), 'w', ul('b')], '|w', 'type - ', 'ul[a, w] ul[b] at |w'],
    ['two that stood so stay two', [ol('a'), ol('b')], 'b|', 'Enter, type n', 'ol[a] ol[b, n] at n|'],
  ]);
});

describe('a number or a bullet typed beside lists', () => {
  lines([
    ['the next number goes on', [ol('a', 'b'), 'w'], '|w', 'type 3. ', 'ol[a, b, w] at |w'],
    ['another number is words', [ol('a', 'b'), 'w'], '|w', 'type 5. ', 'ol[a, b] 5. w at 5. |w'],
    ['1 starts a list of its own', [ul('a'), 'w'], '|w', 'type 1. ', 'ul[a] ol[w] at |w'],
    ['the number due after words between', [ol('a', 'b'), 'x', 'w'], '|w', 'type 3. ', 'ol[a, b] x ol3[w] at |w'],
    ['a number the list below does not follow', ['w', ol('a', 'b')], '|w', 'type 3. ', '3. w ol[a, b] at 3. |w'],
    ['a number in the way of a list that goes on', [ol('a', 'b'), 'w', 'x', olFrom(3, 'c')], '|w', 'type 5. ', 'ol[a, b] 5. w x ol3[c] at 5. |w'],
    ['a bullet does not join a numbered list', [ol('a', 'b'), 'w', olFrom(3, 'c')], '|w', 'type - ', 'ol[a, b] ul[w] ol3[c] at |w'],
    ['nor does a number a bulleted one', [ul('a'), 'w'], '|w', 'type 2. ', 'ul[a] ol2[w] at |w'],
  ]);
});

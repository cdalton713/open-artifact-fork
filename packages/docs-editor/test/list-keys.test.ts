import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { useDocs } from '../src/app/store.ts';
import { useSuggestMode } from '../src/suggest/mode.ts';
import { type Block, check, code, done, h, li, ol, press, quote, rule, table, ul } from './press.ts';

const three = () => [ul('one', 'two', 'three'), 'After'];

function lines(rows: [name: string, blocks: Block[], line: string, keys: string, now: string][]) {
  for (const [name, blocks, line, keys, now] of rows) it(name, () => assert.equal(press(blocks, line, ...keys.split(', ')), now));
}

describe('Backspace at the start of an item', () => {
  lines([
    ['joins the item above, and goes on in its words', three(), '|two', 'Backspace', 'ul[onetwo, three] After at one|two'],
    ['the next one deletes a letter', three(), '|two', 'Backspace, Backspace', 'ul[ontwo, three] After at on|two'],
    ['Undo brings the item back', three(), '|two', 'Backspace, Mod-z', 'ul[one, two, three] After at |two'],
    ['the same with the modifier key', three(), '|two', 'Mod-Backspace', 'ul[onetwo, three] After at one|two'],
    ['numbered', [ol('one', 'two', 'three')], '|two', 'Backspace', 'ol[onetwo, three] at one|two'],
    ['checked', [check('one', 'two', 'three')], '|two', 'Backspace', 'check[onetwo, three] at one|two'],
    ['its own list comes along', [ul('one', li('two', ul('in')), 'three')], '|two', 'Backspace', 'ul[onetwo ul[in], three] at one|two'],
    ['joins the last line of an item with two', [ul(li('one', 'more'), 'two', 'three')], '|two', 'Backspace', 'ul[one moretwo, three] at more|two'],
    ['an empty item above goes', [ul('one', '', 'two', 'three')], '|two', 'Backspace', 'ul[one, two, three] at |two'],
    ['one just split off joins again', [ul('one', 'twothree', 'four')], 'two|three', 'Enter, Backspace', 'ul[one, twothree, four] at two|three'],
    ['in a quote', [quote(ul('one', 'two', 'three')), 'After'], '|two', 'Backspace', 'quote[ul[onetwo, three]] After at one|two'],
  ]);
});

describe('Backspace at the start of the last item', () => {
  lines([
    ['leaves the list first', three(), '|three', 'Backspace', 'ul[one, two] three After at |three'],
    ['then joins the item above', three(), '|three', 'Backspace, Backspace', 'ul[one, twothree] After at two|three'],
    ['one Undo for each', three(), '|three', 'Backspace, Backspace, Mod-z', 'ul[one, two] three After at |three'],
    ['two Undos', three(), '|three', 'Backspace, Backspace, Mod-z, Mod-z', 'ul[one, two, three] After at |three'],
    ['numbered', [ol('one', 'two', 'three')], '|three', 'Backspace', 'ol[one, two] three at |three'],
    ['one just split off too', [ul('one', 'twothree')], 'two|three', 'Enter, Backspace', 'ul[one, two] three at |three'],
    ['with a list of its own it joins at once', [ul('one', li('two', ul('in')))], '|two', 'Backspace', 'ul[onetwo ul[in]] at one|two'],
    ['in a list inside an item it joins at once', [ul(li('one', ul('in', 'on')), 'two')], '|on', 'Backspace', 'ul[one ul[inon], two] at in|on'],
    ['under an empty item it takes its place', [ul('one', '', 'two')], '|two', 'Backspace', 'ul[one, two] at |two'],
    ['a list of one after another kind', [ol('one', 'two'), ul('three'), 'After'], '|three', 'Backspace, Backspace', 'ol[one, twothree] After at two|three'],
  ]);
});

describe('Backspace at the start of the first item', () => {
  lines([
    ['makes it a paragraph', three(), '|one', 'Backspace', 'one ul[two, three] After at |one'],
    ['then joins the paragraph above', ['Before', ...three()], '|one', 'Backspace, Backspace', 'Beforeone ul[two, three] After at Before|one'],
    ['in a list inside an item: one level up, its list with it', [ul(li('one', ul('in', 'on')), 'two')], '|in', 'Backspace', 'ul[one, in ul[on], two] at |in'],
    ['then into the item above', [ul(li('one', ul('in', 'on')), 'two')], '|in', 'Backspace, Backspace', 'ul[onein ul[on], two] at one|in'],
    ['a list of one held by another list after it gives way to its words', [ul(li('one', ul('in'), ol('on')), 'two')], '|in', 'Backspace', 'ul[one in ol[on], two] at |in'],
    ['a longer one stays, and the caret goes up', [ul(li('one', ul('in', 'of'), ol('on')), 'two')], '|in', 'Backspace', 'ul[one ul[in, of] ol[on], two] at one|'],
    ['an empty one becomes an empty line', ['Before', ul('', 'two')], '|', 'Backspace', 'Before _ ul[two] at |'],
    ['right after typing the dash, the dash comes back', ['One', 'Two'], '|Two', 'type - , Backspace', 'One - Two at - |Two'],
  ]);
});

describe('Backspace right after typed signs were turned into what they stand for', () => {
  const after = (typed: string, keys = 'Backspace') => press([''], '|', `type ${typed}`, ...keys.split(', '));

  it('gives back the signs, the caret after them', () => {
    for (const signs of ['# ', '### ', '- ', '* ', '1. ', '3. ', '[ ] ', '[x] ', '> ', '---', '___ ', '*** ']) assert.equal(after(signs), `${signs} at ${signs}|`);
    for (const signs of ['a **b**', 'a __b__', 'a *b*', 'a _b_', 'a ~~b~~', 'a `b`', 'a --> ', 'a <-- ', 'a <-> ', '--> ', 'a :smile:', 'a:smile:']) assert.equal(after(signs), `${signs} at ${signs}|`);
  });

  it('and the next one deletes a letter of them', () => {
    assert.equal(after('# ', 'Backspace, Backspace'), '# at #|');
    assert.equal(after('a **b**', 'Backspace, Backspace'), 'a **b* at a **b*|');
    assert.equal(after('- ', 'Backspace, type x'), '- x at - x|');
  });

  it('Undo turns them again', () => {
    assert.equal(after('# ', 'Backspace, Mod-z'), '#_ at |');
    assert.equal(after('> ', 'Backspace, Mod-z'), 'quote[_] at |');
    assert.equal(after('a --> ', 'Backspace, Mod-z'), 'a →  at a → |');
  });

  it('Undo right after gives them back too, and the next one takes them out', () => {
    for (const signs of ['# ', '- ', '3. ', '[ ] ', '> ', '```js ', '---', 'a **b**', 'a `b`', 'a --> ', 'a :smile:']) assert.equal(after(signs, 'Mod-z'), `${signs} at ${signs}|`);
    assert.equal(after('- ', 'Mod-z, Mod-z'), '_ at |');
    assert.equal(after('- ', 'type x, Mod-z'), 'ul[_] at |');
    assert.equal(after('```js ', 'Backspace, Mod-z'), 'code:_ at |');
  });

  it('does what it always does once something else was typed or the caret moved', () => {
    assert.equal(after('> ', 'type xy, Backspace'), 'quote[x] at x|');
    assert.equal(after('a --> ', 'type b, Backspace, Backspace, Backspace'), 'a  at a |');
    assert.equal(press(['', 'words'], '|', 'type a --> ', 'words|', 'a → |', 'Backspace'), 'a → words at a →|');
  });

  it('leaves the empty code block first, and with the modifier key gives back the fence', () => {
    assert.equal(after('```js '), '_ at |');
    assert.equal(after('```js ', 'Mod-Backspace'), '```js  at ```js |');
  });

  lines([
    ['in front of words', ['words'], '|words', 'type > , Backspace', '> words at > |words'],
    ['in a list', [ul('one', 'two')], '|two', 'type # , Backspace', 'ul[one, # two] at # |two'],
    ['under a list', [ul('one'), 'words'], '|words', 'type - , Backspace', 'ul[one] - words at - |words'],
    ['in a cell', [table('a', 'b')], '|b', 'type - , Backspace', 'table[a, - b] at - |b'],
    ['a rule in the middle of the page', ['words', '', 'next'], '|', 'type ---, Backspace', 'words --- next at ---|'],
  ]);
});

describe('Backspace under an item with a list of its own', () => {
  const nested = (kind: typeof ul) => [kind(li('one', kind('in')), 'two', 'three')];
  lines([
    ['the item leaves the list', nested(ul), '|two', 'Backspace', 'ul[one ul[in]] two ul[three] at |two'],
    ['then joins the line right above', nested(ul), '|two', 'Backspace, Backspace', 'ul[one ul[intwo]] ul[three] at in|two'],
    ['numbered lists are one again', nested(ol), '|two', 'Backspace, Backspace', 'ol[one ol[intwo], three] at in|two'],
    ['an empty item just goes', [ul(li('one', ul('in')), '', 'three')], '|', 'Backspace', 'ul[one ul[in], three] at in|'],
  ]);
});

describe('Backspace in the later lines of an item', () => {
  lines([
    ['joins the line above', [ul(li('one', 'more'), 'two')], '|more', 'Backspace', 'ul[onemore, two] at one|more'],
    ['after a list, the item leaves its list', [ul(li('one', ul('in'), 'more'), 'two')], '|more', 'Backspace', 'one ul[in] more ul[two] at |more'],
    ['after code, too', [ul('one', li('two', code('x'), 'more'), 'three')], '|more', 'Backspace', 'ul[one] two code:x more ul[three] at |more'],
    ['an empty line after a list goes', [ul(li('one', ul('in'), ''), 'two')], '|', 'Backspace', 'ul[one ul[in], two] at in|'],
  ]);
});

describe('Backspace in a line under a list', () => {
  lines([
    ['its words go on the last item, with no item made for them', three(), '|After', 'Backspace', 'ul[one, two, threeAfter] at three|After'],
    ['Undo', three(), '|After', 'Backspace, Mod-z', 'ul[one, two, three] After at |After'],
    ['the last line of the deepest list', [ul(li('one', ul('in'))), 'After'], '|After', 'Backspace', 'ul[one ul[inAfter]] at in|After'],
    ['a heading', [ul('one', 'two'), h('After')], '|After', 'Backspace', 'ul[one, twoAfter] at two|After'],
    ['an empty line between two lists makes them one', [ul('one', 'two', 'three')], 'two|', 'Enter, Enter, Backspace', 'ul[one, two, three] at two|'],
    ['a line of words between two numbered lists', [ol('one'), 'x', ol('two', 'three')], '|x', 'Backspace', 'ol[onex, two, three] at one|x'],
    ['a line of words between two bulleted lists', [ul('one'), 'x', ul('two', 'three')], '|x', 'Backspace', 'ul[onex] ul[two, three] at one|x'],
  ]);
});

describe('Delete at the end of an item', () => {
  const nested = () => [ul(li('one', ul('in', 'on')), 'two', 'three')];
  lines([
    ['takes in the next one', three(), 'one|', 'Delete', 'ul[onetwo, three] After at one|two'],
    ['the next one\u2019s list comes along', [ul('one', li('two', ul('of')), 'three')], 'one|', 'Delete', 'ul[onetwo ul[of], three] at one|two'],
    ['the last item takes in the paragraph under the list', three(), 'three|', 'Delete', 'ul[one, two, threeAfter] at three|After'],
    ['Undo', three(), 'three|', 'Delete, Mod-z', 'ul[one, two, three] After at three|'],
    ['the same with the modifier key', three(), 'three|', 'Mod-Delete', 'ul[one, two, threeAfter] at three|After'],
    ['a heading', [ul('one', 'two'), h('After')], 'two|', 'Delete', 'ul[one, twoAfter] at two|After'],
    ['the first line of a quote', [ul('one', 'two'), quote('said', 'more')], 'two|', 'Delete', 'ul[one, twosaid] quote[more] at two|said'],
    ['a quote of one line goes with it', [ul('one', 'two'), quote('said')], 'two|', 'Delete', 'ul[one, twosaid] at two|said'],
    ['the first item of a list of another kind', [ul('one', 'two'), ol('first', 'second')], 'two|', 'Delete', 'ul[one, twofirst] ol[second] at two|first'],
    ['from a list inside, the next item of the outer one', nested(), 'on|', 'Delete', 'ul[one ul[in, ontwo], three] at on|two'],
    ['but not one that holds a list', [ul(li('one', ul('on')), li('two', ul('of')), 'three')], 'on|', 'Delete', 'ul[one ul[on], two ul[of], three] at on|'],
    ['code stays code', [ul('one', 'two'), code('x')], 'two|', 'Delete', 'ul[one, two] code:x at two|'],
    ['a table stays whole', [ul('one', 'two'), table('a', 'b')], 'two|', 'Delete', 'ul[one, two] table[a, b] at two|'],
    ['a rule is picked, not passed', [ul('one', 'two'), rule(), 'End'], 'two|', 'Delete', 'ul[one, two] rule End at not a caret'],
    ['stays in its cell', [table(ul('one'), 'b')], 'one|', 'Delete', 'table[ul[one], b] at one|'],
    ['numbered lists it closes the gap between are one', [ol('one'), 'x', ol('two', 'three')], 'one|', 'Delete', 'ol[onex, two, three] at one|x'],
  ]);
});

describe('Delete at the end of a line above a list or a table', () => {
  lines([
    ['an empty line goes, and the caret is in the first item', ['', ul('one', 'two')], '|', 'Delete', 'ul[one, two] at |one'],
    ['before a table nothing happens', ['Before', table('a', 'b')], 'Before|', 'Delete', 'Before table[a, b] at Before|'],
    ['nor before a first item that holds a list', ['Before', ul(li('one', ul('in')), 'two')], 'Before|', 'Delete', 'Before ul[one ul[in], two] at Before|'],
  ]);
});

it('leaves both keys to the suggestions while suggesting', () => {
  const writable = useDocs.getState().writable;
  useDocs.setState({ writable: true });
  useSuggestMode.setState({ suggesting: true });
  try {
    assert.notEqual(press(three(), 'three|', 'Delete'), 'ul[one, two, threeAfter] at three|After');
  } finally {
    useSuggestMode.setState({ suggesting: false });
    useDocs.setState({ writable });
  }
});

describe('Enter at the start of an item\u2019s later line', () => {
  lines([
    ['an empty one and what follows make the next item', [ul(li('one', '', 'more'), 'two')], '|', 'Enter', 'ul[one, _ more, two] at |'],
    ['so does one with words', [ul(li('one', 'more'), 'two')], '|more', 'Enter', 'ul[one, more, two] at |more'],
    ['an empty last one leaves the list', [ul(li('one', ''), 'two')], '|', 'Enter', 'ul[one] _ ul[two] at |'],
    ['past a list cut in two inside it', [ol(li('one', ol('x', 'y', 'z')), 'two')], 'y|', 'Enter, Enter, Enter', 'ol[one ol[x, y], _ ol3[z], two] at |'],
    ['Undo', [ul(li('one', '', 'more'), 'two')], '|', 'Enter, Mod-z', 'ul[one _ more, two] at |'],
  ]);
});

describe('Enter among an item\u2019s later lines', () => {
  lines([
    ['in the middle of one breaks it there', [ul(li('one', 'more'), 'two')], 'mo|re', 'Enter', 'ul[one mo re, two] at |re'],
    ['at the end of one that is not the last adds a line', [ul(li('one', 'more', 'last'))], 'more|', 'Enter', 'ul[one more _ last] at |'],
    ['at the end of the last makes the next item', [ul(li('one', 'more'), 'two')], 'more|', 'Enter', 'ul[one more, _, two] at |'],
    ['on an empty last one inside another list leaves that list', [ul(li('one', ul('x', '')), 'two')], '|', 'Enter', 'ul[one ul[x], _, two] at |'],
    ['Undo', [ul(li('one', 'more'))], 'mo|re', 'Enter, Mod-z', 'ul[one more] at mo|re'],
  ]);
});

describe('Enter in a ticked task', () => {
  lines([
    ['makes one still to do', [check(done('one'), 'two')], 'one|', 'Enter', 'check[+one, _, two] at |'],
    ['in its words, too', [check(done('one'))], 'o|ne', 'Enter', 'check[+o, ne] at |ne'],
    ['before its words, which stay done', [check(done('one'))], '|one', 'Enter', 'check[_, +one] at |one'],
    ['from a later line of it', [check(done('one', 'more'))], '|more', 'Enter', 'check[+one, more] at |more'],
    ['an empty one inside another task leaves it', [check(done('one', check('two', done(''))))], '|', 'Enter', 'check[+one check[two], _] at |'],
  ]);
});

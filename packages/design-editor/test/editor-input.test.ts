import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTemplate, type PropSpec } from '@openartifactsai/dc';
import { slideIntent, slideValue } from '../src/lib/slider-motion.ts';
import { DragRelease } from '../src/services/drag-release.ts';
import { cleanAlt, pastedImageAlt } from '../src/lib/replace-picture.ts';
import { characterPrefix } from '../src/lib/character-limit.ts';
import { arrowOffsets, layerStep } from '../src/lib/layer-step.ts';
import { intoLayout, positionedGroup, type MeasuredElement } from '../src/lib/layout-write-back.ts';
import { dialOpacity, hasOpacityField, takesOpacity } from '../src/lib/paint.ts';
import { shownGroups } from '../src/lib/shortcut-sheet.ts';
import { opacityKey } from '../src/lib/physical-keys.ts';
import { afterRemoval, elementRow, otherRoots } from '../src/lib/outline-return.ts';
import { retainedTweaks } from '../src/lib/tweak-values.ts';
import { applyOp } from '../src/lib/ops.ts';
import { numberToken, settleField, stepTypeSize } from '../src/lib/number-field.ts';
import { spanValue, tracksValue } from '../src/lib/grid-tracks.ts';
import { changedFamilies, familyFile, readAddedFonts, type AddedFace } from '../src/lib/font-files.ts';
import { clipboardLine, clipboardMarkup, clipboardPictureDescription, pastedTable, pictureDescription, pipeCells } from '../src/lib/paste-words.ts';

const root = (markup: string) => parseTemplate(markup).elements[0]!;

test('digits set opacity, including on international layouts, except when held or modified', () => {
  const letter = { key: '&', code: 'Digit1', meta: false, shift: false, alt: false };
  assert.equal(opacityKey(letter), 1);
  for (const modifier of ['repeat', 'alt', 'meta', 'ctrl', 'shift']) assert.equal(opacityKey({ ...letter, [modifier]: true }), null);
  assert.equal(dialOpacity(0, ['0', '0%']), '1');
  assert.equal(dialOpacity(0, ['0', undefined]), '0');
  assert.equal(dialOpacity(0, ['0.4%', '.004', '-1']), '1');
  assert.equal(dialOpacity(0, ['0.5%', '0']), '0');
  assert.equal(dialOpacity(6, ['0', '0.4']), '0.6');
  assert.equal(hasOpacityField(root('<sc-for></sc-for>')), false);
  assert.equal(hasOpacityField(root('<dc-import name="Text"></dc-import>')), false);
  assert.equal(takesOpacity({ x: 5, y: 5, kind: 'link' }), false);
  assert.equal(takesOpacity({ x: 5, y: 5, kind: 'arrow' }), true);
});

test('a nudge updates both anchors and moves a positioned descendant just once', () => {
  assert.deepEqual(arrowOffsets({ inline: { left: '16%', right: '6px' }, computed: { left: '44.247px', right: '0px' } }, 1, 0), { left: '45.25px', right: '5px' });
  assert.deepEqual(arrowOffsets({ inline: { bottom: '5.1px' }, computed: { top: '999px' } }, 0, -1), { bottom: '6.1px' });
  const nodes = parseTemplate('<main><div style="position:absolute;left:20px"><span style="position:absolute;left:3px">A</span></div><p>B</p><p>C</p></main>').elements;
  const plan = layerStep(nodes.slice(1, 4), 1, 0);
  assert.deepEqual([...plan.offsets], [[nodes[1], { left: '21px' }]]);
  assert.deepEqual(plan.flow, [nodes[3]]);
});

test('groups cover rounded offsets and flow containers keep a containing block', () => {
  const box = (left: number, width: number): MeasuredElement => ({ tag: 'div', inline: {}, computed: { position: 'absolute' }, box: { width, left, top: 0, height: 18 } });
  assert.match(positionedGroup([box(0.1, 5), box(1.65, 9.2)])!.style, /width: 12px/);
  const child = '<b style="position:absolute">B</b>';
  const wrap = (attr: string) => root(`<div ${attr} style="position:absolute;width:1px;height:2px;inset-inline:4px">${child}</div>`);
  assert.deepEqual(intoLayout(wrap('')), { position: 'relative', 'inset-inline': null });
  assert.equal(intoLayout(wrap('class="box"')).position, null);
});

test('a removed row prefers its group, then following roots before preceding roots', () => {
  const rows = ['top', 'child', 'next', 'last'].map(key => ({ key, depth: key === 'child' ? 2 : 1 }));
  assert.deepEqual(otherRoots(rows, 'next'), ['last', 'top']);
  assert.equal(afterRemoval(rows, rows.filter(row => row.key !== 'child'), 'child'), 'top');
  assert.equal(afterRemoval(rows, rows.filter(row => row.key !== 'next'), 'next'), 'last');
  assert.deepEqual(elementRow('dir:a.dc.html:23'), { path: 'dir:a.dc.html', tid: 23 });
  assert.equal(elementRow('n:23'), null);
});

test('a tweak survives unrelated edits only while its definition still matches', () => {
  const prop = (value: unknown): PropSpec => ({ editor: 'text', default: value });
  const before = { name: prop('old'), count: prop(3), removed: prop(5), logo: prop({ src: 'icon', w: 20 }) };
  const next = { name: prop('old'), count: prop(17), logo: prop({ w: 20, src: 'icon' }) };
  assert.deepEqual(retainedTweaks({ name: 'new', count: 6, removed: 1, logo: { src: 'next' } }, next, before), { name: 'new', logo: { src: 'next' } });
  assert.deepEqual(retainedTweaks({ name: 'old' }, next), {});
  assert.deepEqual(retainedTweaks({ name: 'new' }, null, before), {});
});

test('a link inside linked words updates the outer address and keeps the inner style', () => {
  function replace(href: string, inner: string): string | undefined {
    const source = `<x-dc><a href="${href}"><em>old</em></a></x-dc>`;
    return applyOp(source, { kind: 'richText', target: { tid: 1, path: [0, 0] }, html: inner })?.source;
  }
  assert.equal(replace('https://old.test', ' \t\n<a href="https://new.test">next</a>'), '<x-dc><a href="https://new.test"><em> \t\nnext</em></a></x-dc>');
  assert.equal(replace('https://old.test', '<a href="/local" style="color:red">next</a>'), '<x-dc><a href="https://old.test"><em><span style="color:red">next</span></em></a></x-dc>');
});

test('a numeric token accepts local punctuation without rewriting a list or CSS expression', () => {
  assert.equal(numberToken('\u2212\uff13', false), '-3');
  assert.equal(numberToken('1,000px', true), '1,000px');
  assert.equal(numberToken('min(\uff14px,5px)', true), 'min(\uff14px,5px)');
  assert.deepEqual(settleField('\uff11\uff12,\uff16', { unit: 'px' }, 'Width'), { kind: 'write', text: '12.6px', shown: '12.6', say: null });
  assert.equal(spanValue('2 / span 1', '\uff13'), '2 / span 3');
  assert.equal(tracksValue('\uff14'), 'repeat(4, minmax(0, 1fr))');
  assert.equal(stepTypeSize(2.75, 1, [10, 12, 14], 1, 300), 3);
  assert.equal(stepTypeSize(10, -1, [10, 12, 14], 1, 300), 9);
  assert.equal(stepTypeSize(11, 1, [10, 12, 14], 1, 300), 12);
});

test('paste respects code fences, escaped pipes, superscripts and real line breaks inside cells', () => {
  assert.equal(clipboardLine('**A** `*B*` [work](https://a.test/a(b)c)'), '<strong>A</strong> <code>*B*</code> <a href="https://a.test/a%28b%29c">work</a>');
  assert.deepEqual(pipeCells('|a\\|b|`c|d`|'), ['a\\|b', '`c|d`']);
  assert.equal(clipboardLine('D:\\demo\\**', false), 'D:\\demo\\**');
  assert.equal(clipboardLine('`2<br>3`', true), '<code>2&lt;br&gt;3</code>');
  const words = '|A|B|\n|--|--|\n|1<sup>2</sup>|2<br>3|';
  const html = clipboardMarkup(words)!;
  assert.match(html, /<td>1<sup>2<\/sup><\/td><td>2<br>3<\/td>/);
  assert.equal(pastedTable(html), html);
  assert.equal(clipboardMarkup(words, 3), null);
  assert.equal(pastedTable(html, 3), null);
});

test('font imports use the existing family file or a stable name, and preserve sibling faces', async () => {
  const face: AddedFace = { family: 'Demo', weight: '400', style: 'normal', src: '/main.woff2', format: 'woff2' };
  const bold = { ...face, weight: '700', src: '/bold.woff2' };
  const old = new Set(['demo-font.css']);
  const known = await changedFamilies([face, bold], [bold], old);
  assert.deepEqual(readAddedFonts(known.get('demo-font.css')!), [face, bold]);
  assert.equal(await familyFile('DeMo', new Set()), '2a97516c354b6884.css');
});

test('preview cuts never split a surrogate pair', () => {
  assert.deepEqual([-2, 1, 2, 3, 4, 5].map(size => characterPrefix('a\u{1f44b}b', size)), ['', 'a', 'a', 'a\u{1f44b}', 'a\u{1f44b}b', 'a\u{1f44b}b']);
});

test('a track has stricter horizontal intent than a handle, with no jumps near the threshold', () => {
  assert.equal(slideIntent(9, 2, true), 'undecided');
  assert.equal(slideIntent(-12, 8, true), 'undecided');
  assert.equal(slideIntent(-12, 8, false), 'slide');
  assert.equal(slideIntent(20, 6, true), 'slide');
  assert.equal(slideIntent(4, 23, false), 'scroll');
  assert.equal(slideValue(0.47, 0, 1, 0.1), 0.5);
  assert.equal(slideValue(1.2, -5, 5, 1), 5);
});

test('a missing mouse-up settles once, ignores lone modifiers, and keeps the last real move', () => {
  const view = new EventTarget();
  const pointer = (type: string, buttons: number, ctrlKey: boolean) =>
    Object.assign(new Event(type), { view, pointerType: 'mouse', pointerId: 6, buttons, ctrlKey }) as PointerEvent;
  const start = pointer('pointerdown', 1, true);
  const end = pointer('pointerup', 0, false);
  const lost = pointer('pointermove', 0, true);
  const done: boolean[] = [];
  const watch = new DragRelease(start, (_, changed) => done.push(changed));
  assert.equal(watch.move(lost), false);
  assert.ok(watch.waiting);
  watch.release(end);
  assert.equal(watch.waiting, false);
  const next = new DragRelease(start, (_, changed) => done.push(changed));
  next.move(lost);
  view.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Alt' }));
  assert.ok(next.waiting);
  view.dispatchEvent(Object.assign(new Event('keydown'), { key: 'a' }));
  next.release(end);
  assert.deepEqual(done, [false, false]);
});

test('the shortcut sheet shows the opacity range only while single keys are enabled', () => {
  const offer = { editable: true, comments: false, steps: true, tables: true };
  const keys = (on: boolean) => shownGroups(offer, on, true).flatMap(group => group.rows.flatMap(row => row.keys));
  assert.ok(keys(true).includes('1\u20139'));
  assert.ok(keys(true).includes('0'));
  assert.ok(!keys(false).includes('1\u20139'));
});

test('a lone clipboard picture carries its own description through document and fragment tags', () => {
  const markup = '<html><head><meta charset="utf-8"></head><body><!--StartFragment--><img alt=" North\n&amp; South "><!--EndFragment--></body></html>';
  assert.equal(clipboardPictureDescription(markup, ''), 'North & South');
  assert.equal(clipboardPictureDescription('<img alt="Orchard" src="fruit.png">', 'other words'), 'Orchard');
  assert.equal(clipboardPictureDescription('<img alt="Orange"><img alt="Cherry">', ''), undefined);
  assert.equal(clipboardPictureDescription('<img alt="Orange"> word', ''), undefined);
  assert.equal(clipboardPictureDescription('<img alt="IMG_2.jpg">', ''), undefined);
  assert.equal(clipboardPictureDescription('<img alt="Screen shot Mon 08.42.png">', ''), undefined);
  assert.equal(clipboardPictureDescription('<img alt="{slot}">', ''), undefined);
  assert.equal(clipboardPictureDescription('<img alt="&lt;img>">', ''), undefined);
  assert.equal(clipboardPictureDescription('', 'one.png'), undefined);
  const description = 'b'.repeat(249) + '\u{1f31c}';
  assert.equal(pictureDescription(description + ' overflow'), description);
  assert.equal(pictureDescription('Rose \ud83c'), undefined);
  assert.equal(pictureDescription('\u2800\u200b'), undefined);
});

test('a replacement keeps the whole last character of an authored or fallback description', () => {
  const boundary = 'a'.repeat(499) + '\u{1f30c}';
  assert.equal(cleanAlt(boundary + 'more'), boundary);
  assert.equal(pastedImageAlt(undefined, boundary + 'more'), boundary);
  const pairs = '\u{1f306}'.repeat(500);
  assert.equal(cleanAlt(pairs + 'west'), pairs);
});

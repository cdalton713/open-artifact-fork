import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  drawPeople,
  drawingLayerShapesOf,
  readPersonLayer,
  normalizeImageSource,
  svgToBase64DataUrl,
  unknownSvgParts,
} from '../src/index.ts';

const frame = (body: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 240">${body}</svg>`;
const dancer = (id: string, extra = ''): string => `<g id="${id}" data-person="floor 240 225; who Kit; near wave; ${extra}"/>`;
const count = (s: string): number => s.split('data-drawn=').length - 1;

describe('people in an illustration', () => {
  it('accepts bounded directions and ignores malformed or extra props', () => {
    assert.equal(readPersonLayer('a', 'floor 4px 6', 100, 200), undefined);
    assert.equal(readPersonLayer('a', 'floor .00001 6', 100, 200), undefined);
    const p = readPersonLayer('a', 'floor -100,920; age 8; tall 999; lean -1.2; looks 9 -.5; who Jane-Doe; near ear; far 180 23; holds bag; holds book both; holds cup; top #DEA987; bottom red', 80, 200)!;
    assert.deepEqual(p.floor, [-80, 400]);
    assert.deepEqual([p.tall, p.age, p.lean, p.who, p.near, p.top, p.bottom], [240, 25, -1, '', 'ear', '#DEA987', undefined]);
    assert.deepEqual(p.far, [160, 23]);
    assert.deepEqual(p.holds, { bag: 'near', book: 'both' });
  });

  it('only fills uniquely named direct children, up to three', () => {
    const svg = frame('<g>' + dancer('nested') + '</g>' + ['one', 'one', 'two', 'three', 'four'].map((id) => dancer(id)).join(''));
    const drawn = drawPeople(svg);
    assert.equal(count(drawn), 3);
    assert.ok(drawn.includes(dancer('nested')));
    assert.ok(drawn.includes(dancer('four')));
    assert.equal(drawPeople(drawn), drawn);
    assert.ok(normalizeImageSource(svgToBase64DataUrl(drawn)));
    const offset = svg.replace('0 0 480', '1 0 480');
    assert.equal(drawPeople(offset), offset);
  });

  it('keeps a character in the page coordinate system when other layers extend over its margins', () => {
    const scene = frame(dancer('speaker', 'wear shirt; legs sit; holds book'));
    const extend = (xml: string) => xml.replace('viewBox="0 0 480 240"', 'class="of 0 0 480 240" viewBox="-42 -11 560 255"');
    assert.notEqual(drawPeople(scene), scene);
    assert.equal(drawPeople(extend(scene)), extend(drawPeople(scene)));
  });

  it('writes a foreground across furniture and preserves placements and unrelated markup', () => {
    const desk = "<g id='desk'  ><rect width='80' height='52' fill='#FFAAEE'/></g>";
    const svg = frame(dancer('guest', 'over upper; legs sit; holds laptop both') + desk + '<g id="guest-front" transform="matrix(1 0 0 1 4 3)"/>');
    const marked = drawPeople(svg);
    assert.equal(count(marked), 2);
    assert.ok(marked.includes(desk));
    assert.ok(marked.includes('matrix(1 0 0 1 4 3)'));
    assert.deepEqual(unknownSvgParts(marked), []);
    assert.equal(drawPeople(marked), marked);
    const edited = marked.replace('legs sit', 'legs walk');
    const revised = drawPeople(edited);
    assert.notEqual(edited, revised);
    assert.equal(drawPeople(revised), revised);
    const noLift = drawPeople(revised.replace('over upper', ''));
    assert.doesNotMatch(noLift.split('id="guest-front"')[1]!, /<path/);
    assert.equal(drawPeople(noLift), noLift);
  });

  it('recognizes a saved pose and never replaces more detailed work with a smaller rendering', () => {
    const pose = (stamp: string) => frame(dancer('one').replace('/>',
      ` data-drawn="${stamp}"><g><path d="M20 30L90 60"/></g></g>`));
    const fresh = drawPeople(frame(dancer('one')));
    assert.match(fresh, /data-drawn="yfw1h8\.192"/);
    for (const stamp of ['yfw1h8.192', 'yfw1h8.221', '107fe2k.192']) {
      const kept = pose(stamp);
      assert.equal(drawPeople(kept), kept);
      const changed = kept.replace('near wave', 'near hip');
      assert.notEqual(drawPeople(changed), changed);
    }
    const width = (value: string) => drawPeople(frame(dancer('one')).replace('<svg ', `<svg stroke-width="${value}" `));
    assert.match(width('3px'), /data-drawn="n0my4y\.192"/);
    assert.match(width('3'), /data-drawn="n0my4y\.192"/);
    assert.equal(drawPeople(pose('yfw1h8.191')), fresh);
    assert.equal(drawPeople(pose('yfw1h8.192').replace('<g>', '').replace('</g></g>', '</g>')), fresh);
  });

  it('keeps matching front and back marks together and repairs a stale pair', () => {
    const back = '<g id="reader" data-person="floor 200 228; who Jae; over arms" data-drawn="xjcxhb.192"><g><circle r="5"/></g></g>';
    const front = '<g id="reader-front" data-drawn="xjcxhb.192"><g><circle r="4"/></g></g>';
    const picture = frame(back + front);
    assert.equal(drawPeople(picture), picture);
    const stale = frame(back + front.replace('.192', '.191'));
    const repaired = drawPeople(stale);
    assert.notEqual(repaired, stale);
    assert.equal(repaired.split('xjcxhb.192').length, 3);
    assert.equal(drawPeople(repaired), repaired);
  });

  it('uses stable identities through layer renames and tolerates all profiles', () => {
    const one = drawPeople(frame(dancer('one')));
    assert.equal(one.replace('id="one"', 'id="two"').replace(/data-drawn="[^"]+"/, ''), drawPeople(frame(dancer('two'))).replace(/data-drawn="[^"]+"/, ''));
    for (const setting of ['age 85; hair bald; near chin; facing -90', 'wear apron; legs walk; facing 176', 'hair coily; look woman; facing 60; holds clipboard far', 'wear scrubs; near cross; far cross; hair braids', 'wear dress; lean -1; hair long; mood puzzled; looks 8 20']) {
      const drawing = drawPeople(frame(dancer('guide', setting)));
      assert.equal(count(drawing), 1);
      assert.doesNotMatch(drawing, /undefined|NaN|Infinity/);
      assert.deepEqual(unknownSvgParts(drawing), []);
      assert.ok(drawingLayerShapesOf(drawing));
    }
  });
});

describe('short labels in an illustration', () => {
  it('accepts aligned, styled multilingual words with a shared 200-unit budget', () => {
    assert.deepEqual(unknownSvgParts(frame('<g font-weight="700" text-anchor="end"><text x="10" font-family="serif" font-size="21" font-style="italic" textLength="10" dominant-baseline="middle">\u98df\u4e8b\t\u2615\u200d\u65e9</text></g>')), []);
    assert.deepEqual(unknownSvgParts(frame(`<text>${'\u00e9'.repeat(200)}</text>`)), []);
    assert.deepEqual(unknownSvgParts(frame(`<text>${'a'.repeat(196)}</text><text>2</text>`)), ['<text>']);
    assert.deepEqual(unknownSvgParts(frame('<text>1</text>'.repeat(41))), ['<text>']);
  });

  it('rejects hidden controls, mixed children, spans and event attributes', () => {
    for (const body of ['A\u200bB', '\u202e', '\ue000', '\u2800', '<tspan>X</tspan>', 'a<!--comment-->b']) {
      assert.deepEqual(unknownSvgParts(frame(`<text>${body}</text>`)), ['<text>']);
    }
    assert.ok(unknownSvgParts(frame('<text onclick="run()">Hi</text>')).length);
    assert.ok(unknownSvgParts(frame('<text font-family="url(https://invalid.example)">Hi</text>')).length);
  });

  it('hits a label even on a reader without a canvas', () => {
    const shape = drawingLayerShapesOf(frame('<g id="word"><text x="88" y="49" font-size="22">Exit</text></g>'));
    assert.ok(shape?.layers[0]?.parts.length);
  });
});

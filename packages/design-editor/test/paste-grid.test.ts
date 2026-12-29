import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseTemplate } from '@openartifactsai/dc';
import { planReplacement } from '../src/lib/paste-replace.ts';
import { replaceOffered } from '../src/lib/replace-gate.ts';
import { genericImageName, altFromName, pastedImageAlt } from '../src/lib/replace-picture.ts';
import { gridSlot } from '../src/lib/paste-table.ts';

const inventory = '<table class="inventory"><thead><tr><th>Code</th><th>Stock</th></tr></thead><tbody><tr><td style="width: 80px"><strong>One</strong></td><td>7</td></tr></tbody></table>';
const cities = '<table><tr><td>Town</td></tr><tr><td>Porto</td></tr><tr><td>Leeds</td></tr><tr><td></td></tr></table>';

function paste(original: string, markup: string) {
  const model = parseTemplate(original);
  return planReplacement({ model, markup, tids: [0] })?.[0];
}

describe('replacing a grid of values', () => {
  it('extends the body with matching cells and keeps the heading and emphasis', () => {
    const plan = paste('<figure>' + inventory + '</figure>', cities);
    assert.equal(plan?.element.tag, 'table');
    assert.equal(plan?.html, '<table class="inventory"><thead><tr><th>Town</th></tr></thead><tbody><tr><td><strong>Porto</strong></td></tr><tr><td><strong>Leeds</strong></td></tr><tr><td><br></td></tr></tbody></table>');
  });
  it('does not duplicate a hidden, struck or floating row supplied by a class', () => {
    const cases: Record<string, string>[] = [
      { display: 'none' }, { position: 'absolute' }, { 'text-decoration-line': 'underline line-through' },
      { 'text-decoration': 'line-through solid blue' }, { display: 'table-row', position: 'static', 'text-decoration-line': 'none' },
    ];
    for (const computed of cases) {
      const model = parseTemplate(inventory.replace('<tbody><tr>', '<tbody><tr class="withdrawn">'));
      const row = model.elements.find(el => el.attrs.some(attr => attr.value === 'withdrawn'))!;
      let visits = 0;
      const result = planReplacement({ model, markup: cities, tids: [0], drawn(element) {
        if (element !== row) return null;
        ++visits;
        return { computed, width: 70, height: 40 };
      } })![0]!.html;
      assert.equal(visits, 1);
      assert.equal(result.includes('withdrawn'), computed.display === 'table-row', result);
      assert.match(result, /Porto.*Leeds/);
    }
  });
  it('uses an interior style when growing and keeps both ends when shrinking', () => {
    const map = (source: string, goal: number) => Array.from({ length: goal }, (_, i) => source[gridSlot(i, source.length, goal)]).join('');
    assert.equal(map('ABC', 5), 'ABBBC');
    assert.equal(map('ABCDE', 3), 'ABE');
    assert.equal(map('AB', 1), 'A');
    assert.equal(map('A', 3), 'AAA');
  });
  it('does not stretch rich, linked, protected or merged data as plain cells', () => {
    for (const content of ['<del>No</del>', '<a href="#about">Rules</a>', '<p hidden>Old</p>', '<span class="key">Cost</span>']) {
      const result = paste(inventory.replace('<strong>One</strong>', content), cities);
      assert.doesNotMatch(result!.html, /inventory/);
    }
    assert.doesNotMatch(paste(inventory.replace('<th>', '<th rowspan="2">'), cities)!.html, /inventory/);
  });
});

describe('one picture over another', () => {
  it('offers the image-only command for a local picture but not a group, a link or an unresolved value', () => {
    const menu = (...html: string[]) => replaceOffered({ board: 'front.dc.html', kind: 'elements', html }, true);
    assert.equal(menu('<img src="assets/lime.png">'), true);
    assert.equal(menu('<img src="assets/lime.png">', '<p>caption</p>'), false);
    assert.equal(menu('<img src="{{photo}}">'), false);
    assert.equal(menu('<a href="#apple">pie</a>'), false);
    assert.equal(replaceOffered(null, true), true);
  });
  it('recognizes device counters and timestamps while keeping useful descriptions', () => {
    for (const name of ['IMG_0024.jpg', 'Screenshot_2026-12-29_at_8.00.00_AM.png', 'WhatsApp Image 2025-11-04 at 11.26.03.jpeg', 'DSCN4321.JPG']) {
      assert.equal(genericImageName(name), true);
      assert.equal(altFromName(name), undefined);
    }
    assert.equal(genericImageName('header-photo.png'), false);
    assert.equal(pastedImageAlt('Pasted IMG_0011.jpg', 'Almond blossom'), 'Almond blossom');
    assert.equal(pastedImageAlt('Dropped photo 42.png', 'https://example.org'), undefined);
    assert.match(paste('<img alt="Garden" src="rose.png">', '<img alt="IMG_7392.png" src="lake.png">')!.html, /alt="Garden"/);
  });
});

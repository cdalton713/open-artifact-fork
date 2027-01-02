import assert from 'node:assert/strict';
import { it } from 'node:test';
import { awaitedFont } from '../src/lib/awaited-fonts.ts';

const here = (...families: string[]) => (family: string) => families.includes(family);

it('waits for the first font of a text until it is here', () => {
  assert.equal(awaitedFont('Lora, serif', here()), 'Lora');
  assert.equal(awaitedFont('"Open Sans", Arial, sans-serif', here('Arial')), 'Open Sans');
  assert.equal(awaitedFont('Lora, serif', here('Lora')), null);
});

it('never waits for a generic family', () => {
  for (const generic of ['serif', 'sans-serif', 'monospace', 'cursive', 'system-ui', 'ui-rounded', '-apple-system']) {
    assert.equal(awaitedFont(`${generic}, Lora`, here()), null, generic);
  }
});

it('measures an Office font in the font named after it, when that one is here', () => {
  assert.equal(awaitedFont("Aptos, 'Source Sans 3', sans-serif", here('Source Sans 3')), null);
  assert.equal(awaitedFont("Aptos, 'Source Sans 3', sans-serif", here()), 'Aptos');
  assert.equal(awaitedFont('Aptos, sans-serif', here()), 'Aptos');
  assert.equal(awaitedFont('Aptos', here()), 'Aptos');
});

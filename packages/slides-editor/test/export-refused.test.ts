/** What an export does about a picture nobody can read, and about a file nobody saved. The test runner does not load every source file there is, so esbuild compiles them as they are loaded. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { useExportDelivery } from '@openartifactsai/editor-kit';
import { BLANK_GIF } from '@openartifactsai/export-kit';
import { transformSync } from 'esbuild';

registerHooks({
  load(url, context, next) {
    if (!/^file:.*\/src\/.*\.tsx?$/.test(url)) return next(url, context);
    const path = fileURLToPath(url);
    const { code } = transformSync(readFileSync(path, 'utf8'), { loader: path.endsWith('x') ? 'tsx' : 'ts', jsx: 'automatic', format: 'esm', target: 'es2022', sourcefile: path });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

/** An element with nothing but its attributes and what it holds. */
class Drawn {
  style = {};
  attributes: Record<string, string>;
  held: Drawn[];
  constructor(attributes: Record<string, string> = {}, held: Drawn[] = []) {
    this.attributes = { ...attributes };
    this.held = held;
  }
  get src(): string {
    return this.attributes.src ?? '';
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  removeAttribute(name: string): void {
    delete this.attributes[name];
  }
  querySelectorAll(): Drawn[] {
    return this.held;
  }
  cloneNode(): Drawn {
    return new (this.constructor as typeof Drawn)(this.attributes, this.held.map((each) => each.cloneNode()));
  }
}
class DrawnImage extends Drawn {}

Object.assign(globalThis, {
  // The "Export ready" dialog weighs whether the person is typing: here they are not.
  document: { hasFocus: () => false, getElementById: () => ({ textContent: '' }) },
  HTMLImageElement: DrawnImage,
  SVGImageElement: class {},
});
const { inlinedCopy } = await import('../src/services/capture.ts');
const { finished } = await import('../src/services/shell.ts');

it('draws nothing where a picture cannot be read, and says which', async () => {
  const missing: string[] = [];
  const assets = {
    size: async (src: string) => (src.includes('there') ? { width: 4, height: 1 } : null),
    dataUrl: async (src: string) => `data:image/png;base64,${btoa(src)}`,
  };
  const slide = new Drawn({}, [
    ...['there.png', 'garbled.png'].map((src) => new DrawnImage({ src })),
    new Drawn({ style: 'background:url("gone.png");fill:url("#shade")' }),
  ]);
  const copy = await inlinedCopy(slide as never, { assets, onMissingPicture: (src: string) => missing.push(src) } as never);
  const [there, garbled, box] = [...copy.querySelectorAll('*')];
  assert.equal(there!.getAttribute('src'), `data:image/png;base64,${btoa('there.png')}`);
  assert.equal(garbled!.getAttribute('src'), BLANK_GIF);
  assert.equal(box!.getAttribute('style'), `background:url("${BLANK_GIF}");fill:url("#shade")`);
  assert.deepEqual(missing.sort(), ['garbled.png', 'gone.png']);
});

it('leaves it to the dialog to say that a file was not saved', () => {
  const told: unknown[] = [];
  finished({ name: 'Plan.pdf', notes: [], fontNotes: 0, data: new Blob(['%PDF']), answer: { refusal: 'rate_limited' } }, (...state) => told.push(state));
  assert.deepEqual(useExportDelivery.getState().files.map((each) => each.name), ['Plan.pdf']);
  assert.deepEqual(told, [['declined', 'The save didn\u2019t go through. Try Download again now or in a minute']]);
});

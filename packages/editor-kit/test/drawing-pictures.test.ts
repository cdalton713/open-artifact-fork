import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DrawingPictures, filesNamedIn } from '../src/drawing-pictures.ts';

const PNG = 'data:image/png;base64,AAAA';

/** An artifact whose own files sit under /deck/, read from `files`; every read is recorded. */
function artifact(files: Record<string, string | null | Error>, most?: number) {
  const reads: string[] = [];
  const pictures = new DrawingPictures({
    address(name, drawing) {
      const url = new URL(name, new URL(drawing, 'http://here/deck/'));
      return url.origin === 'http://here' && url.pathname.startsWith('/deck/') ? url.pathname.slice(6) : null;
    },
    async read(address) {
      reads.push(address);
      const file = files[address];
      if (file instanceof Error) throw file;
      return file ?? null;
    },
  }, most);
  return { pictures, reads, files };
}

const svg = (body: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${body}</svg>`;

describe('the files an SVG names', () => {
  it('finds them in attributes and in styles', () => {
    const text = svg(`
      <image href="a.png"/><image xlink:href='b.png'/><foreignObject><img src = "c.png?x=1&amp;y=2"/></foreignObject>
      <rect style="fill:url(d.png)"/><rect style="fill:url(&quot;e (1).png&quot;)"/><style>.x { mask: url( 'f.svg' ) }</style>
      <image href="a.png"/>`);
    assert.deepEqual(filesNamedIn(text), ['a.png', 'b.png', 'c.png?x=1&y=2', 'd.png', 'e (1).png', 'f.svg']);
  });

  it('leaves out its own parts, inlined files and other attributes', () => {
    assert.deepEqual(filesNamedIn(svg(`<use href="#leaf"/><rect fill="url(#fade)"/><image href="${PNG}"/><g data-src="x.png"/><image href=""/>`)), []);
  });
});

describe('an SVG with the pictures it names', () => {
  it('holds them as data URLs', async () => {
    const { pictures, reads } = artifact({ 'assets/a.png': PNG });
    const filled = await pictures.fill(svg('<image href="assets/a.png"/><rect style="fill:url(assets/a.png)"/>'), 'logo.svg');
    assert.deepEqual(filled, { svg: svg(`<image href="${PNG}"/><rect style="fill:url(${PNG})"/>`), complete: true });
    assert.deepEqual(reads, ['assets/a.png']);
  });

  it('finds a file from where the drawing is', async () => {
    const { pictures, reads } = artifact({ 'kit/art/a.png': PNG });
    await pictures.fill(svg('<image href="../art/a.png"/>'), 'kit/logos/logo.svg');
    assert.deepEqual(reads, ['kit/art/a.png']);
  });

  it('never reads a file from outside the artifact', async () => {
    const { pictures, reads } = artifact({});
    const text = svg('<image href="https://example.com/a.png"/><image href="//example.com/b.png"/><image href="/other/c.png"/>');
    assert.deepEqual(await pictures.fill(text, 'logo.svg'), { svg: text, complete: true });
    assert.deepEqual(reads, []);
  });

  it('keeps the name of one that cannot be read, fills the others, and reads it again the next time', async () => {
    const { pictures, reads, files } = artifact({ 'a.png': PNG, 'b.png': null, 'c.png': new Error('offline') });
    const text = svg('<image href="a.png"/><image href="b.png"/><image href="c.png"/>');
    assert.deepEqual(await pictures.fill(text, 'logo.svg'), { svg: svg(`<image href="${PNG}"/><image href="b.png"/><image href="c.png"/>`), complete: false });
    files['b.png'] = PNG;
    files['c.png'] = PNG;
    assert.deepEqual(await pictures.fill(text, 'logo.svg'), { svg: svg(`<image href="${PNG}"/>`.repeat(3)), complete: true });
    assert.deepEqual(reads, ['a.png', 'b.png', 'c.png', 'b.png', 'c.png']);
  });

  it('keeps the names of the pictures that would make it too long', async () => {
    const large = `data:image/png;base64,${'A'.repeat(80)}`;
    const { pictures } = artifact({ 'a.png': PNG, 'large.png': large }, 100);
    const { svg: filled, complete } = await pictures.fill(svg('<image href="a.png"/><image href="large.png"/><image href="a.png"/>'), 'logo.svg');
    assert.equal(filled, svg(`<image href="${PNG}"/><image href="large.png"/><image href="${PNG}"/>`));
    assert.equal(complete, true);
  });

  it('keeps the last 24 pictures it read', async () => {
    const names = Array.from({ length: 25 }, (_, i) => `${i}.png`);
    const { pictures, reads } = artifact(Object.fromEntries(names.map((name) => [name, PNG])));
    for (const name of names) await pictures.fill(svg(`<image href="${name}"/>`), `${name}.svg`);
    await pictures.fill(svg('<image href="24.png"/><g/>'), 'one.svg');
    await pictures.fill(svg('<image href="0.png"/><g/>'), 'two.svg');
    assert.deepEqual(reads.slice(25), ['0.png']);
  });
});

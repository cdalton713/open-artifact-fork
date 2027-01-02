import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { TYPES } from '../src/types.ts';

describe('slides scaffold', () => {
  let dir: string;
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'open-artifacts-slides-scaffold-'));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('starts an empty folder as a source deck that checks clean', async () => {
    const project = join(dir, 'empty', 'project');
    const files = TYPES.slides.scaffold('Q3 Review', project);
    const index = JSON.parse(files['deck.json']!) as { v: number; format?: unknown; title: string };
    assert.equal(index.v, 5);
    assert.deepEqual(index.format, { v: 1, shared: ['project/deck.css'] });
    assert.equal(index.title, 'Q3 Review');
    assert.ok(files['deck.css'], 'deck.css is sent with the index');
    const findings = TYPES.slides.check(new Map(Object.entries(files)));
    assert.deepEqual(findings.filter((f) => f.level !== 'info'), []);
  });

  it('checks slides in the colors the sheet leaves to an installed design system', () => {
    const files = new Map([
      ['deck.json', JSON.stringify({
        v: 5, title: 'Deck', order: ['one'], format: { v: 1, shared: ['project/deck.css'] },
        designSystems: [{ namespace: 'kit', title: 'Kit', artifact: 'kit', copiedAt: '2026-01-01' }],
      })],
      ['deck.css', 'section { background: var(--accent); color: #ffffff; padding: 128px }'],
      ['slides/one.html', '<section id="one"><h1>Hello</h1></section>'],
    ]);
    const contrast = () => TYPES.slides.check(files).filter(({ message }) => message.includes('contrast')).length;
    assert.equal(contrast(), 1);
    files.set('ds/kit/tokens.json', JSON.stringify({
      v: 1, color: { themes: [{ id: 'light', name: 'Light' }], tokens: [{ name: 'accent', value: '#1a3b8c' }] },
    }));
    assert.equal(contrast(), 0);
  });

  it('keeps a folder of inline slides without an index inline', async () => {
    const project = join(dir, 'inline', 'project');
    await mkdir(join(project, 'slides'), { recursive: true });
    await writeFile(join(project, 'slides', 'cover.html'), '<section id="cover"></section>');
    const files = TYPES.slides.scaffold('Old deck', project);
    const index = JSON.parse(files['deck.json']!) as { v: number; format?: unknown };
    assert.equal(index.v, 4);
    assert.equal(index.format, undefined);
    assert.equal(files['deck.css'], undefined);
  });

  it('never overwrites a deck.css that is already there', async () => {
    const project = join(dir, 'css', 'project');
    await mkdir(project, { recursive: true });
    await writeFile(join(project, 'deck.css'), 'section{color:red}');
    const files = TYPES.slides.scaffold('Kept', project);
    assert.equal(JSON.parse(files['deck.json']!).v, 5);
    assert.equal(files['deck.css'], undefined);
  });
});

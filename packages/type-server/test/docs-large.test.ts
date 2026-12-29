/**
 * Large docs: the requests a sync parts one into, each of which leaves a whole doc on the site; and what a doc clears out
 * by itself, with nothing lost.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { type Block, blockText } from '@openartifactsai/docs-core';
import { docFileMemory, linkSynced, STORE_ACTIONS, type StoreSplitResult, type StoreTidyResult } from '@openartifactsai/protocol';
import { birth, runCall } from '../src/docs/calls.ts';
import { UNUSED_MS } from '../src/docs/kept.ts';
import { isOwnFile, mergeDocFiles } from '../src/docs/merge.ts';
import { DocStore, docDirOf } from '../src/docs/store.ts';
import { checkDoc } from '../src/docs/type.ts';
import { runStoreAction } from '../src/store-sync.ts';

const owner = { id: 'owner', name: 'Ada' };
const writer = (user: string) => ({ by: 'human' as const, user, sess: 'page' });
const PERSON = writer('usr_1');
const DAY = 24 * 60 * 60_000;
const MANIFEST = 'doc/doc.json';
const roots: string[] = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Files = Map<string, Uint8Array>;
function filesOf(root: string): Files {
  const files: Files = new Map();
  for (const entry of readdirSync(docDirOf(root), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = `doc/${join(entry.parentPath, entry.name).slice(docDirOf(root).length + 1).replaceAll('\\', '/')}`;
    if (linkSynced(path) && !isOwnFile(path)) files.set(path, readFileSync(join(root, path)));
  }
  return files;
}

function made(): { root: string; store: DocStore; first: string } {
  const root = mkdtempSync(join(tmpdir(), 'open-artifacts-docs-large-'));
  roots.push(root);
  assert.equal(birth(docDirOf(root), { name: 'Plan', doc: { markdown: '# Plan\n\nHire two people.' } }, owner).status, 200);
  const store = DocStore.open(docDirOf(root));
  return { root, store, first: store.tabIds()[0]! };
}
function paragraph(store: DocStore, text: string): Block {
  const session = store.cliSession();
  const id = () => `${session.sess}.${session.next++}`;
  return { id: id(), type: 'paragraph', inline: Array.from(text).map((ch) => ({ id: id(), ch })) };
}
const write = (store: DocStore, tab: string, text: string): void => {
  const doc = structuredClone(store.doc(tab));
  store.putDoc(tab, { ...doc, rev: doc.rev + 1, blocks: [...doc.blocks, paragraph(store, text)] }, PERSON);
};
/** Draws a chart at the end of a tab. */
function draw(store: DocStore, tab: string, label: string, bars = 1): string {
  const shapes = Array.from({ length: bars }, (_, n) => `<rect x="${n}" y="60" width="1" height="40" fill="#4a7"/>`).join('');
  const visual = { svg: `<svg viewBox="0 0 400 120" role="img" aria-label="${label}"><text x="20" y="50" data-text-id="title">${label}</text>${shapes}</svg>` };
  const { body } = runCall(store, { tool: 'create', object: 'node', engine: 'widget', payload: { parent: { object: 'file', id: tab }, visual } }, owner);
  const { minted: id, outcome } = body as { minted?: string; outcome?: string };
  assert.ok(id && outcome === 'published', JSON.stringify(body));
  const doc = structuredClone(store.doc(tab));
  const block: Block = { id: `${store.cliSession().sess}.${store.cliSession().next++}`, type: 'embed', attrs: { ref: `node/${id}` } } as Block;
  store.putDoc(tab, { ...doc, rev: doc.rev + 1, blocks: [...doc.blocks, block] }, PERSON);
  return id;
}
/** Someone else takes it out, so the version before is kept. */
const undraw = (store: DocStore, tab: string, id: string): void => {
  const doc = structuredClone(store.doc(tab));
  store.putDoc(tab, { ...doc, rev: doc.rev + 1, blocks: doc.blocks.filter((block) => block.attrs?.ref !== `node/${id}`) }, writer('usr_2'));
};
const drawingsIn = (store: DocStore): string[] => Object.keys(store.manifest.visuals ?? {}).sort();

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
const memoryOf = (path: string, bytes: Uint8Array, isNew: boolean): number => docFileMemory({ path, text: Buffer.from(bytes).toString('utf8'), bytes: bytes.byteLength, isNew });

/** Takes `from` to `to` in the requests of a split; after each the doc there is whole, and at the end it is the same. */
async function sent(from: Files, to: Files, room: { bytes: number; memory?: number; before?: true }, root: string): Promise<StoreSplitResult> {
  const changed = [...new Set([...from.keys(), ...to.keys()])].filter((path) => !from.has(path) || !to.has(path) || Buffer.compare(from.get(path)!, to.get(path)!) !== 0);
  const site = Object.fromEntries([...new Set([MANIFEST, ...changed])].flatMap((path) => (from.has(path) ? [[path, b64(from.get(path)!)]] : [])));
  const files = Object.fromEntries(changed.map((path) => [path, to.has(path) ? b64(to.get(path)!) : null]));
  const split = (await runStoreAction(STORE_ACTIONS.split, { store: 'doc', root }, { site, files, room })) as unknown as StoreSplitResult;
  const there: Files = new Map(from);
  for (const [n, request] of split.requests.entries()) {
    let [bytes, memory] = [0, 0];
    assert.equal(new Set(request.map(({ path }) => path)).size, request.length, 'a file twice in one request');
    for (const { path, content } of request) {
      const next = content === undefined ? to.get(path) : Buffer.from(content, 'base64');
      if (next) {
        bytes += next.byteLength;
        memory += memoryOf(path, next, !there.has(path));
        there.set(path, next);
      } else there.delete(path);
    }
    if (!split.over) assert.ok(bytes <= room.bytes && (request.length === 1 || memory <= (room.memory ?? Infinity)), `request ${n + 1}: ${bytes} bytes, ${memory}`);
    const problems = checkDoc(new Map([...there].map(([path, content]) => [path.slice('doc/'.length), Buffer.from(content).toString('utf8')]))).filter(({ level }) => level === 'error');
    assert.deepEqual(problems, [], `after request ${n + 1} of ${split.requests.length}`);
  }
  assert.deepEqual([...there.keys()].sort(), [...to.keys()].sort());
  for (const [path, content] of to) assert.equal(Buffer.compare(there.get(path)!, content), 0, path);
  return split;
}

describe('a doc in several requests', () => {
  it('new, changed, deleted and restored tabs: the doc is whole on the site after each', async () => {
    const { root, store, first } = made();
    const [notes, budget, old] = ['Notes', 'Budget', 'Old'].map((name) => store.addTab(name, [paragraph(store, `${name}. `.repeat(200))]));
    const chart = draw(store, notes!, 'Notes chart');
    const kept = draw(store, budget!, 'Budget chart');
    store.deleteTab(old!, owner);
    const from = filesOf(root);
    // A chart leaves the doc with the words around it, one is new, a tab goes, one is back, and two are new.
    undraw(store, notes!, chart);
    delete store.manifest.visuals![chart];
    write(store, notes!, 'Without the chart. '.repeat(100));
    draw(store, first, 'New chart');
    write(store, first, 'More. '.repeat(300));
    store.deleteTab(budget!, owner);
    store.undeleteTab(old!);
    for (const name of ['One', 'Two']) store.addTab(name, [paragraph(store, `${name}. `.repeat(400))]);
    const to = filesOf(root);
    assert.ok(drawingsIn(store).includes(kept) && !drawingsIn(store).includes(chart));

    const largest = Math.max(...[...to].map(([path, bytes]) => memoryOf(path, bytes, !from.has(path))));
    const counts: number[] = [];
    for (const memory of [largest, largest * 1.5, largest * 2, largest * 3, largest * 20]) counts.push((await sent(from, to, { bytes: 1 << 20, memory }, root)).requests.length);
    assert.ok(counts[0]! >= 4, counts.join());
    assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
    // All of it in one, when it fits: no manifest between.
    assert.equal(counts.at(-1), 1);
    // By bytes alone, and by the count of an older site.
    const bytes = Math.max(...[...to.values()].map((content) => content.byteLength));
    assert.ok((await sent(from, to, { bytes }, root)).requests.length > 1);
    assert.ok((await sent(from, to, { bytes: 1 << 20, memory: largest * 3, before: true }, root)).requests.length >= 1);
  });

  it('a chart that left the doc stays on the site until the words that showed it are gone', async () => {
    const { root, store, first } = made();
    const chart = draw(store, first, 'Chart');
    write(store, first, 'Words. '.repeat(500));
    const from = filesOf(root);
    undraw(store, first, chart);
    delete store.manifest.visuals![chart];
    store.touch();
    const to = filesOf(root);
    const { requests } = await sent(from, to, { bytes: 1 << 20, memory: memoryOf(`doc/tabs/${first}.json`, to.get(`doc/tabs/${first}.json`)!, false) }, root);
    const manifests = requests.flat().filter(({ path }) => path === MANIFEST);
    assert.equal(manifests.length, 2);
    assert.ok(Buffer.from(manifests[0]!.content!, 'base64').includes(chart));
    assert.equal(manifests[1]!.content, undefined);
  });

  it('a tab that is too large alone is named', async () => {
    const { root, store } = made();
    const from = filesOf(root);
    store.addTab('All of it', [paragraph(store, 'word '.repeat(4000))]);
    const { over } = await sent(from, filesOf(root), { bytes: 1 << 20, memory: 1_000_000 }, root);
    assert.equal(over?.label, 'All of it');
  });
});

describe('what a doc clears out by itself', () => {
  const tidy = async (root: string, now: number, options: { drawings?: boolean } = {}): Promise<StoreTidyResult> => (await runStoreAction(STORE_ACTIONS.tidy, { store: 'doc', root }, { now: new Date(now).toISOString(), ...options })) as unknown as StoreTidyResult;

  it('a drawing nothing shows leaves the manifest after a week, and is back with the version that showed it', async () => {
    const { root, store, first } = made();
    const [shown, gone, inBin] = [draw(store, first, 'Shown'), draw(store, first, 'Gone'), store.addTab('Old', [paragraph(store, 'Old.')])];
    const deleted = draw(store, inBin, 'Deleted');
    const version = store.doc(first).rev;
    undraw(store, first, gone);
    store.deleteTab(inBin, owner);
    const all = drawingsIn(store);
    const start = Date.now();
    assert.equal((await tidy(root, start)).drawings, 0);
    // Not before the day is over, and not before the week is.
    assert.equal((await tidy(root, start + DAY / 2)).drawings, 0);
    assert.equal((await tidy(root, start + 6 * DAY)).drawings, 0);
    assert.deepEqual(drawingsIn(DocStore.open(docDirOf(root))), all);
    // A site that cannot bring it back: it stays, however long.
    assert.equal((await tidy(root, start + UNUSED_MS + DAY, { drawings: false })).drawings, 0);
    const before = DocStore.open(docDirOf(root)).manifest.head;
    assert.equal((await tidy(root, start + UNUSED_MS + 3 * DAY)).drawings, 1);
    const now = DocStore.open(docDirOf(root));
    assert.deepEqual(drawingsIn(now), all.filter((id) => id !== gone));
    assert.ok(drawingsIn(now).includes(shown) && drawingsIn(now).includes(deleted));
    assert.equal(now.manifest.head, before + 1);
    assert.deepEqual(checkDoc(new Map([...filesOf(root)].map(([path, bytes]) => [path.slice(4), Buffer.from(bytes).toString('utf8')]))).filter(({ level }) => level === 'error'), []);
    assert.ok(now.drawingAt(first, version, gone)!.code.includes('Gone'));

    now.restoreTab(first, version, PERSON);
    assert.ok(drawingsIn(now).includes(gone));
    assert.ok(now.doc(first).blocks.some((block) => block.attrs?.ref === `node/${gone}`));
    assert.ok(DocStore.open(docDirOf(root)).manifest.visuals![gone]!.code.includes('Gone'));
  });

  it('an undo of the page brings a drawing back that had left', async () => {
    const { root, store, first } = made();
    const chart = draw(store, first, 'Chart');
    const shown = structuredClone(store.doc(first));
    undraw(store, first, chart);
    const start = Date.now();
    await tidy(root, start);
    assert.equal((await tidy(root, start + 8 * DAY)).drawings, 1);
    const now = DocStore.open(docDirOf(root));
    now.putDoc(first, { ...shown, rev: now.doc(first).rev + 1 }, PERSON);
    assert.ok(DocStore.open(docDirOf(root)).manifest.visuals![chart]!.code.includes('Chart'));
  });

  it('one side cleared a drawing out, and the other shows it again: the join has it', async () => {
    const { root, store, first } = made();
    const chart = draw(store, first, 'Chart');
    const shown = structuredClone(store.doc(first));
    undraw(store, first, chart);
    const base = filesOf(root);
    store.putDoc(first, { ...shown, rev: store.doc(first).rev + 1 }, PERSON);
    const mine = filesOf(root);
    const cleared = JSON.parse(Buffer.from(base.get(MANIFEST)!).toString('utf8')) as { visuals: Record<string, unknown> };
    delete cleared.visuals[chart];
    const site: Files = new Map([...base, [MANIFEST, Buffer.from(`${JSON.stringify(cleared, null, 2)}\n`)]]);
    for (const [a, b] of [[mine, site], [site, mine]] as const) {
      const { files, conflicts } = mergeDocFiles(base, a, b, []);
      assert.deepEqual(conflicts, []);
      assert.ok(chart in (JSON.parse(Buffer.from(files.get(MANIFEST)!).toString('utf8')) as { visuals: object }).visuals);
    }
  });

  it('versions from before say the same afterwards, and take less room', async () => {
    const { root, store, first } = made();
    const chart = draw(store, first, 'Chart', 80);
    for (let n = 0; n < 8; n++) {
      write(store, first, `Paragraph ${n}. `.repeat(20));
      store.putDoc(first, { ...structuredClone(store.doc(first)), rev: store.doc(first).rev + 1 }, writer(`usr_${n}`));
    }
    const dir = join(docDirOf(root), 'history', first);
    const names = readdirSync(dir).filter((name) => /^\d+\.json$/.test(name));
    assert.ok(names.length > 3, names.join());
    const said = (): unknown[] => names.map((name) => {
      const at = Number(name.slice(0, -5));
      const now = DocStore.open(docDirOf(root));
      const blocks = now.snapshot(first, at)!.blocks;
      return [blocks.map(blockText), blocks.some((block) => block.attrs?.ref) ? now.drawingAt(first, at, chart) : null];
    });
    const before = said();
    // As the versions were written before: each with its own drawings, and indented.
    const shared = join(docDirOf(root), 'history', '.drawings');
    const whole = names.map((name) => {
      const version = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { drawings?: Record<string, { kept?: string }> };
      for (const [id, { kept, ...rest }] of Object.entries(version.drawings ?? {})) if (kept) version.drawings![id] = { ...(JSON.parse(readFileSync(join(shared, `${kept}.json`), 'utf8')) as object), ...rest };
      const text = `${JSON.stringify(version, null, 2)}\n`;
      writeFileSync(join(dir, name), text);
      return text.length;
    });
    rmSync(shared, { recursive: true });
    assert.deepEqual(said(), before);

    const done = await tidy(root, Date.now());
    assert.equal(done.versions, names.length);
    assert.deepEqual(said(), before);
    const now = names.reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
    assert.ok(now * 3 < whole.reduce((sum, one) => sum + one, 0), `${now}`);
    assert.equal(readdirSync(shared).length, 1);
    // Nothing of it is a change that a sync would carry.
    assert.ok([...filesOf(root).keys()].every((path) => !path.startsWith('doc/history')));

    // The versions go, and their drawings after them.
    for (const name of names) rmSync(join(dir, name));
    await tidy(root, Date.now() + 2 * DAY);
    assert.equal(readdirSync(shared).length, 1);
    await tidy(root, Date.now() + 40 * DAY);
    assert.equal(readdirSync(shared).length, 0);
    assert.ok(existsSync(join(docDirOf(root), 'doc.json')));
  });
});

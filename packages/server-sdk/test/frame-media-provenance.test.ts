/**
 * On a site, the provenance of media a page or an editor made (`frame/media-provenance.ts`): kept in the artifact's
 * `_blobs/media-provenance.json` for files the artifact holds, with `by`, `maker` and `at` the server's own; replaced
 * when the same file is made again; at most `MEDIA_PROVENANCE_MAX_RECORDS`, the oldest let go; a broken file reads as
 * none; key-looking text is not kept.
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { MEDIA_MAX_LINES, MEDIA_PROVENANCE_MAX_RECORDS } from '@openartifactsai/protocol';
import { keepSiteMediaProvenance, mediaProvenanceAnswer, mediaProvenancePath, readMediaProvenance } from '../src/frame/media-provenance.ts';

const refOf = (n: number): string => `/_blob/${n.toString(16).padStart(32, '0')}`;
const record = { kind: 'image', source: 'OpenAI', name: 'openai', model: 'gpt-image-1', request: { prompt: 'A lighthouse' } };
const NOW = () => Date.parse('2026-12-20T10:00:00Z');

describe('site media provenance', () => {
  let root: string;
  before(async () => {
    root = await mkdtemp(join(tmpdir(), 'oa-media-provenance-'));
  });
  after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('keeps a record for a held file as the server says it was made, and reads it back', () => {
    const kept = keepSiteMediaProvenance(root, { records: [{ ref: refOf(1), record: { ...record, by: 'agent', maker: 'app', at: '1999-01-01T00:00:00Z' } }] }, 'page', () => true, NOW);
    assert.deepEqual(kept, { kept: 1 });
    const answer = mediaProvenanceAnswer(root, refOf(1));
    assert.ok('provenance' in answer && answer.provenance);
    assert.deepEqual([answer.provenance.by, answer.provenance.maker, answer.provenance.at, answer.provenance.source], ['page', 'source', '2026-12-20T10:00:00.000Z', 'OpenAI']);
    assert.deepEqual(mediaProvenanceAnswer(root, refOf(99)), { provenance: null });
    assert.ok('error' in mediaProvenanceAnswer(root, ''));
  });

  it('keeps music and a sound effect as any other kind: the prompt, the length and the flags asked for', () => {
    const music = { kind: 'music', source: 'ElevenLabs', name: 'el', model: 'music_v2_5', request: { prompt: 'calm piano', seconds: 8, instrumental: true } };
    const sound = { kind: 'sfx', source: 'House', name: 'site', model: 'chime', request: { prompt: 'a soft chime', loop: false } };
    assert.deepEqual(keepSiteMediaProvenance(root, { records: [{ ref: refOf(41), record: music }, { ref: refOf(42), record: sound }] }, 'page', () => true, NOW), { kept: 2 });
    const kept = readMediaProvenance(root).files;
    assert.deepEqual([kept[refOf(41)]?.kind, kept[refOf(41)]?.request, kept[refOf(41)]?.maker], ['music', { prompt: 'calm piano', seconds: 8, instrumental: true }, 'source']);
    assert.deepEqual([kept[refOf(42)]?.kind, kept[refOf(42)]?.name, kept[refOf(42)]?.request], ['sfx', 'site', { prompt: 'a soft chime', loop: false }]);
  });

  it('refuses a ref it does not hold, a ref that is no upload, a bad record, and too many', () => {
    assert.match(String((keepSiteMediaProvenance(root, { records: [{ ref: refOf(2), record }] }, 'editor', () => false) as { problem: string }).problem), /holds no/);
    assert.match(String((keepSiteMediaProvenance(root, { records: [{ ref: '../x', record }] }, 'editor', () => true) as { problem: string }).problem), /\/_blob\//);
    assert.match(String((keepSiteMediaProvenance(root, { records: [{ ref: refOf(2), record: { kind: 'nope' } }] }, 'editor', () => true) as { problem: string }).problem), /record/);
    assert.ok('problem' in keepSiteMediaProvenance(root, { records: [] }, 'editor', () => true));
    const many = Array.from({ length: MEDIA_MAX_LINES + 1 }, (_, i) => ({ ref: refOf(i), record }));
    assert.ok('problem' in keepSiteMediaProvenance(root, { records: many }, 'editor', () => true));
    assert.equal(readMediaProvenance(root).files[refOf(2)], undefined, 'nothing of a refused body is kept');
  });

  it('does not keep text that looks like a key', () => {
    keepSiteMediaProvenance(root, { records: [{ ref: refOf(3), record: { ...record, request: { prompt: 'use sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 now' } } }] }, 'editor', () => true, NOW);
    const text = JSON.stringify(readMediaProvenance(root).files[refOf(3)]);
    assert.equal(text.includes('sk-proj-abcdefghijklmnopqrstuvwxyz0123456789'), false, text);
  });

  it('replaces a record made again; lets the oldest go past the cap; a broken file reads as none', async () => {
    const dir = join(root, 'cap');
    await mkdir(dir, { recursive: true });
    const files: Record<string, unknown> = {};
    for (let i = 0; i < MEDIA_PROVENANCE_MAX_RECORDS; i++) files[refOf(i + 10)] = { ...record, by: 'agent', at: '2026-01-01T00:00:00Z' };
    await mkdir(join(dir, '_blobs'), { recursive: true });
    await writeFile(mediaProvenancePath(dir), JSON.stringify({ v: 1, files }));
    keepSiteMediaProvenance(dir, { records: [{ ref: refOf(10), record: { ...record, source: 'Again' } }, { ref: refOf(5), record }] }, 'editor', () => true, NOW);
    const after = readMediaProvenance(dir).files;
    assert.equal(Object.keys(after).length, MEDIA_PROVENANCE_MAX_RECORDS);
    assert.equal(after[refOf(10)]?.source, 'Again', 'made again: the new record');
    assert.ok(after[refOf(5)]);
    assert.equal(after[refOf(11)], undefined, 'the oldest went');
    await writeFile(mediaProvenancePath(dir), '{ broken');
    assert.deepEqual(readMediaProvenance(dir), { v: 1, files: {} });
    assert.match(await readFile(mediaProvenancePath(dir), 'utf8'), /broken/, 'reading changes nothing');
  });
});

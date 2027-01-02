import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LIBRARY_ROUTES, type DaemonState, type TypePackagePreview } from '@openartifactsai/protocol';
import { zipBytes } from '@openartifactsai/server-sdk/zip';
import { api, readDaemon } from '../src/client.ts';
import { BOOT_PLACEHOLDER, startDaemon, type Daemon } from '../src/daemon.ts';
import { files } from '../src/paths.ts';

/**
 * The line an install preview shows the person (`promptLine`) is the line the always-on prompt then carries for the
 * template, character for character: for a package installed from a file and for a marketplace entry. Few templates
 * are installed here, so both get their full line.
 */

const R = LIBRARY_ROUTES;
const workspace = tempDir('open-artifacts-prompt-line-ws-');
const scratch = tempDir('open-artifacts-prompt-line-');

let daemon: Daemon;
let state: DaemonState;

/** The always-on prompt as `/api/open-artifacts.tools` serves it. */
const instructions = async (): Promise<string> => (await api<{ instructions: string }>(state, 'tools', undefined, { query: { workspace } })).instructions;

/** Installs what `body` names (a package's bytes, or a marketplace entry) after its preview, which it returns. */
async function previewAndInstall(body: Record<string, unknown>): Promise<TypePackagePreview> {
  const preview = await api<TypePackagePreview & { code?: string; message?: string }>(state, R.typesPreview, body);
  assert.ok(preview.sha256, JSON.stringify(preview));
  const installed = await api<{ id?: string; message?: string }>(state, R.typesInstall, { sha256: preview.sha256 });
  assert.equal(installed.id, preview.id, JSON.stringify(installed));
  return preview;
}

before(async () => {
  writeFileSync(files.settings(), JSON.stringify({ homeWorkspace: workspace }));
  const shellDir = tempDir('open-artifacts-shell-');
  writeFileSync(join(shellDir, 'index.html'), `<!doctype html><title>shell</title><script>window.__OPEN_ARTIFACTS_BOOT__ = ${BOOT_PLACEHOLDER};</script>`);
  daemon = await startDaemon({ port: 0, quiet: true, shellDir, homeDir: join(shellDir, 'no-home') });
  state = (await readDaemon())!;
});

after(() => daemon.close());

test('a package from a file: its preview line is the line every session is then told', async () => {
  // No title (the name stands in) and no when (the description's first sentence stands in).
  const manifest = { slug: 'podcast-notes', uid: randomUUID(), name: 'Podcast notes', version: '1.0.0', description: 'Notes from a podcast <i>episode</i>. Then more.', base: 'docs' };
  const text = (name: string, body: string) => ({ name: `podcast-notes/${name}`, file: '', data: Buffer.from(body), size: Buffer.byteLength(body), mode: 0o644, mtime: new Date(0) });
  const bytes = await zipBytes([text('artifact-type.json', JSON.stringify(manifest)), text('SKILL.md', '---\nname: podcast-notes\ndescription: x\n---\n\n# Podcast notes\n')]);
  const preview = await previewAndInstall({ name: 'podcast-notes.oatype', data: Buffer.from(bytes).toString('base64') });
  assert.equal(preview.promptLine, '- podcast-notes: Podcast notes. Notes from a podcast iepisode/i. Makes docs artifacts.');
  const prompt = await instructions();
  assert.ok(prompt.includes(`\n${preview.promptLine}\n`), prompt.slice(prompt.indexOf('<installed_templates>')));
});

test('a marketplace entry: its preview line, with the entry and its cut words, is the line every session is then told', async () => {
  const market = join(scratch, 'market');
  const entry = join(market, 'types', 'translate');
  mkdirSync(entry, { recursive: true });
  const when = `The person asks to translate an <b>article</b>\ninto Chinese,${' carefully'.repeat(30)}.`;
  writeFileSync(join(entry, 'artifact-type.json'), JSON.stringify({ slug: 'translate', uid: randomUUID(), name: 'Translate', title: 'Translate', version: '1.0.0', description: 'Translates an article.', base: ['docs', 'page'], when }));
  writeFileSync(join(entry, 'SKILL.md'), '---\nname: translate\ndescription: Translates an article.\n---\n\n# Translate\n');
  writeFileSync(join(market, 'marketplace.json'), JSON.stringify({ schema: 1, name: 'baoyu', title: 'Baoyu', entries: [{ source: './types/translate' }] }));
  const added = await api<{ marketplace?: { name: string }; message?: string }>(state, R.marketplacesAdd, { source: market });
  assert.equal(added.marketplace?.name, 'baoyu', JSON.stringify(added));
  const preview = await previewAndInstall({ entry: 'translate@baoyu' });
  assert.ok(preview.promptLine!.startsWith('- translate (translate@baoyu): Translate. The person asks to translate an barticle/b into Chinese, carefully'), preview.promptLine);
  assert.ok(preview.promptLine!.includes('…'), 'cut');
  const prompt = await instructions();
  assert.ok(prompt.includes(`\n${preview.promptLine}\n`), prompt.slice(prompt.indexOf('<installed_templates>')));
});

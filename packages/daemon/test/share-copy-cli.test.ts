/**
 * Making a local copy of an artifact shared to the web, from its copy link, with the built Slides type: an in-process
 * daemon and the in-process command line, against the fake share service (`e2e/lib/fake-share-server.mjs`); nothing
 * reaches the real one.
 *
 * The deck is shared the way a person shares it (`open-artifacts account login`, `open-artifacts share <id> --yes`), so
 * the copy is made from what the daemon itself uploaded: a slide, a picture whose name has a space, and an upload in
 * `_blobs/` (listed at `_blob/<id>`, with its folder path as `source`).
 *
 *  (a) `open-artifacts import <copy link>`: a new artifact with the deck's files, byte for byte, a marker of its own (a
 *      new id), nothing of the share's; every file was read from the content origin with `sec-fetch-dest: empty` and no
 *      token or cookie; its page answers.
 *  (b) `open-artifacts import <share page link> --folder <dir>`: the copy is made in that folder; a second time, the
 *      folder exists and nothing is written.
 *  (c) `Artifact {action: "import"}` over `/mcp`, in a session of an app that shows pages (`createHarness` with `open`):
 *      the copy is owned by the session and opens in the app (`host.open`) at its view_url.
 *  (e) Copies turned off (`share <id> --no-copy`): `copy_not_allowed`, with what to do, and nothing written. Sharing
 *      stopped (`share <id> --stop`): `not_found` from the command line, exit 1.
 *
 * The link's forms, the limits and every refusal are in share-copy.test.ts. (d), the copy open in Chrome, is
 * `e2e/share-copy.test.mjs`.
 */

import { until } from './helpers.ts';
import { cli, newComputer, turnOff, turnOn, type Computer } from './cli-computer.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness, type Harness } from '@openartifactsai/harness-kit';
import { artifactIdOf } from '@openartifactsai/protocol';
import { startFakeShareServer, type FakeShareServer } from '../../../e2e/lib/fake-share-server.mjs';

const BUILTIN_TYPES = path.join(import.meta.dirname, '..', '..', '..', 'artifact-types');
const skip = fs.existsSync(path.join(BUILTIN_TYPES, 'slides', 'scripts', 'cli.mjs')) ? false : 'the slides type is not built (npm run build)';
const T = { timeout: 90_000 };
const BLOB = 'c0ffee00c0ffee00c0ffee00c0ffee00';
/** Two small pictures. */
const BLUE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGPgqjjx+/tHBiA+FKYNADpjCFT7KtSeAAAAAElFTkSuQmCC', 'base64');
const RED = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFUlEQVR4nGM4ISLy+/tHBiA+FKYNADedB/ohF5V1AAAAAElFTkSuQmCC', 'base64');
const slide = (text: string): string => `<section class="slide"><h1>${text}</h1><p>Body</p></section>\n`;
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every file of a folder, by its path inside it (forward slashes). */
function filesOf(root: string): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  for (const entry of fs.readdirSync(root, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath, entry.name);
    if (entry.isFile()) found.set(path.relative(root, full).split(path.sep).join('/'), fs.readFileSync(full));
  }
  return found;
}

describe('making a local copy of an artifact shared to the web', { skip }, () => {
  let fake: FakeShareServer;
  let c: Computer;
  let host: Harness;
  let deck: { id: string; root: string };
  let shareId: string;
  let pageLink: string;
  let copyLink: string;
  /** What the app was asked to show. */
  const opened: Array<{ url: string; viewUrl?: string }> = [];
  const session = 'copy-1';

  const call = async (args: Record<string, unknown>): Promise<Record<string, any>> => {
    const result = (await host.call('Artifact', args, { session, workspace: c.cwd })) as Record<string, any>;
    assert.equal(result.error, undefined, `${String(args.action)}: ${JSON.stringify(result.error)}`);
    return result;
  };

  before(async () => {
    fake = await startFakeShareServer({ autoApprove: true });
    c = newComputer({ OPEN_ARTIFACTS_BUILTIN_TYPES: BUILTIN_TYPES, OPEN_ARTIFACTS_OFFICIAL_SITE_URL: 'http://127.0.0.1:9' });
    // The share service is the fake: never the official one.
    fs.writeFileSync(path.join(c.home, 'settings.json'), JSON.stringify({ homeWorkspace: c.workspace, share: { endpoint: fake.origin } }));
    fs.writeFileSync(path.join(c.root, 'shell', 'index.html'), '<!doctype html><title>The Shell</title>');
    await turnOn(c);
    // An app that shows pages itself (`host.open`).
    host = await createHarness({ harness: 'copy-app', agentName: 'Copier', home: c.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued', open: (request) => void opened.push(request) });
    await host.ready();
    await host.attach({ session, workspace: c.cwd, title: 'Copy chat', status: 'idle' });

    // The deck to share: a slide, a picture with a space in its name, and an upload.
    const made = await call({ action: 'publish', type_url: 'open-artifacts://type/slides', title: 'Quarterly deck', open: 'never' });
    // Opening it starts the type's server, which writes the deck's first files.
    await call({ action: 'open', url: made.url });
    const deckFile = path.join(made.root, 'project', 'deck.json');
    await until(() => fs.existsSync(deckFile), 20_000);
    const json = JSON.parse(fs.readFileSync(deckFile, 'utf8')) as Record<string, unknown>;
    await call({ action: 'publish', url: made.url, files: { 'project/slides/s1.html': slide('Quarter in review'), 'project/deck.json': JSON.stringify({ ...json, order: ['s1'] }, null, 2) } });
    fs.mkdirSync(path.join(made.root, 'project', 'assets'), { recursive: true });
    fs.writeFileSync(path.join(made.root, 'project', 'assets', 'team photo.png'), BLUE);
    fs.mkdirSync(path.join(made.root, '_blobs'), { recursive: true });
    fs.writeFileSync(path.join(made.root, '_blobs', `${BLOB}.png`), RED);
    deck = { id: artifactIdOf(made.url)!, root: made.root };
  });

  after(async () => {
    host?.close();
    await turnOff(c);
    await fake?.close();
  });

  /** `Artifact` over `/mcp`, as an agent app's MCP client sends it for the attached session. */
  const mcp = async (args: Record<string, unknown>): Promise<{ isError: boolean; result: Record<string, any> }> => {
    const response = await fetch(`${c.daemon!.origin}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${c.daemon!.token}`,
        'X-Open-Artifacts-Harness': 'copy-app',
        'X-Open-Artifacts-Session': session,
        'X-Open-Artifacts-Workspace': encodeURIComponent(c.cwd),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'Artifact', arguments: args } }),
    });
    const reply = (await response.json()) as Record<string, any>;
    assert.equal(reply.error, undefined, JSON.stringify(reply.error));
    return { isError: reply.result.isError === true, result: reply.result.structuredContent ?? JSON.parse(reply.result.content[0].text) };
  };

  /** The deck's files a copy carries: all but the machine's own (`.artifact.json`, history, agent files). */
  const sharedFiles = (): Map<string, Buffer> => {
    const { live } = fake.shares.get(shareId)!;
    return new Map(live!.files.map((f) => [f.source ?? f.path, fs.readFileSync(path.join(deck.root, ...(f.source ?? f.path).split('/')))]));
  };

  /** Checks a copy's folder against the deck: the same files, byte for byte, and a marker of its own. */
  const assertCopy = (root: string, id: string): void => {
    const want = sharedFiles();
    const got = filesOf(root);
    for (const [rel, bytes] of want) assert.ok(got.get(rel)?.equals(bytes), `${rel} is in the copy, byte for byte`);
    const marker = JSON.parse(got.get('.artifact.json')!.toString('utf8'));
    assert.equal(marker.type, 'slides');
    assert.equal(marker.id, id);
    assert.notEqual(marker.id, deck.id);
    const extra = [...got.keys()].filter((rel) => !want.has(rel) && rel !== '.artifact.json' && !rel.startsWith('_agent/') && !rel.startsWith('history/') && rel !== '.gitignore');
    assert.deepEqual(extra, [], 'nothing else is in the copy');
  };

  it('shares the deck the way a person does', T, async () => {
    const login = await cli(c, ['account', 'login']);
    assert.equal(login.code, 0, login.stderr);
    const shared = await cli(c, ['share', deck.id, '--yes']);
    assert.equal(shared.code, 0, shared.stderr);
    const [share] = fake.shares.values();
    assert.equal(share!.status, 'live');
    shareId = share!.id;
    pageLink = `${fake.meta.share_origin}/a/${shareId}`;
    copyLink = `${pageLink}/copy`;
    const listed = share!.live!.files.map((f) => `${f.path}${f.source ? ` <- ${f.source}` : ''}`);
    assert.ok(listed.includes(`_blob/${BLOB} <- _blobs/${BLOB}.png`), listed.join('\n'));
    assert.ok(listed.includes('project/assets/team photo.png'), listed.join('\n'));
    // The older `share.endpoint` is a site of its own, the default one; the share is on it, as `site` and the list say.
    const sites = await cli(c, ['site', 'list', '--json']);
    assert.equal(sites.code, 0, sites.stderr);
    const view = JSON.parse(sites.stdout) as { sites: Array<Record<string, unknown>>; defaultSite: string };
    assert.deepEqual(view.sites.slice(0, 2).map((s) => s.id), ['local', 'official']);
    const site = view.sites.find((s) => s.url === fake.origin)!;
    assert.ok(site, sites.stdout);
    assert.equal(view.defaultSite, site.id);
    assert.deepEqual(site.signedIn, ['snapshot']);
    assert.equal(site.shared, 1);
    const status = await cli(c, ['share', deck.id, '--status', '--site', String(site.id)]);
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, new RegExp(`${escape(String(site.id))}\tsnapshot\tshared\t${escape(pageLink)}`));
    const answer = await fetch(`${c.daemon!.origin}/api/open-artifacts.artifacts?sharing=shared`, { headers: { Authorization: `Bearer ${c.daemon!.token}` } });
    const here = ((await answer.json()) as { artifacts: Array<Record<string, any>> }).artifacts.find((a) => a.id === deck.id);
    assert.deepEqual(here?.shares?.map((s: Record<string, unknown>) => [s.site, s.sync, s.url]), [[site.id, 'snapshot', pageLink]]);
    // The copy link answers for whoever opens it without Open Artifacts, too.
    const text = await fetch(copyLink);
    assert.equal(text.status, 200);
    assert.match(await text.text(), /Artifact \{action: "import", source: /);
  });

  it('(a) open-artifacts import <copy link> makes a new artifact with the deck’s files', T, async () => {
    assert.ok(copyLink, 'the deck is shared');
    const before = fake.contentRequests.length;
    const run = await cli(c, ['import', copyLink]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(made.type, 'slides');
    assert.equal(made.title, 'Quarterly deck');
    assert.equal(made.copied_from, pageLink);
    assert.equal(made.files, sharedFiles().size);
    assertCopy(made.root, made.id);
    const seen = fake.contentRequests.slice(before);
    assert.ok(seen.some((r) => r.path === '/_share/manifest.json'), 'the manifest was read');
    assert.ok(seen.some((r) => r.path === '/project/assets/team%20photo.png'), seen.map((r) => r.path).join('\n'));
    assert.ok(seen.some((r) => r.path === `/_blob/${BLOB}`), seen.map((r) => r.path).join('\n'));
    assert.deepEqual(seen.filter((r) => r.path !== '/_share/manifest.json' && r.dest !== 'empty'), [], 'every file asked with sec-fetch-dest: empty');
    assert.deepEqual(seen.filter((r) => r.auth || r.cookie), [], 'no token, no cookie');
    // Nothing went to the service's API with the person's token for a copy.
    assert.equal(fake.requests.filter((r) => r.path.endsWith('/copy.json')).every((r) => !r.auth), true);
    const page = await fetch(`${c.daemon!.origin}/a/${made.id}`);
    assert.equal(page.status, 200);
    const log = fs.readFileSync(path.join(c.home, 'logs', 'daemon.log'), 'utf8');
    assert.ok(log.includes(`audit: imported ${copyLink} (a copy of ${pageLink}) as ${made.id}`), 'the daemon log says what was copied');
  });

  it('(b) the share page link with --folder makes the copy there; an existing folder is refused', T, async () => {
    assert.ok(pageLink, 'the deck is shared');
    const folder = path.join(c.root, 'copies', 'from-page');
    const run = await cli(c, ['import', `${pageLink}/`, '--folder', folder]);
    assert.equal(run.code, 0, run.stderr);
    const made = JSON.parse(run.stdout);
    assert.equal(fs.realpathSync.native(made.root), fs.realpathSync.native(folder));
    assertCopy(folder, made.id);
    const again = await cli(c, ['import', copyLink, '--folder', folder]);
    assert.equal(again.code, 1);
    assert.match(again.stderr, /exists/);
  });

  it('(c) Artifact import over /mcp: the copy is the session’s and opens in the app', T, async () => {
    assert.ok(copyLink, 'the deck is shared');
    const count = opened.length;
    const { isError, result } = await mcp({ action: 'import', source: copyLink });
    assert.equal(isError, false, JSON.stringify(result));
    assert.equal(result.type, 'slides');
    assert.equal(result.open, 'now');
    assert.equal(result.copied_from, pageLink);
    assert.match(result.note, /^A copy of .+, made on this computer/);
    assertCopy(result.root, artifactIdOf(result.url)!);
    await until(() => opened.length > count);
    const shown = opened.at(-1)!;
    assert.equal(shown.url, result.url);
    assert.equal(shown.viewUrl, result.view_url);
    const listed = await call({ action: 'list' });
    const mine = (listed.artifacts ?? []).find((a: { url: string }) => a.url === result.url);
    assert.ok(mine, `the session lists the copy: ${JSON.stringify(listed)}`);
  });

  it('(e) copies turned off: copy_not_allowed; sharing stopped: not_found', T, async () => {
    assert.ok(copyLink, 'the deck is shared');
    assert.equal((await cli(c, ['share', deck.id, '--no-copy'])).code, 0);
    const count = fake.contentRequests.length;
    // Where a copy could go: the session's workspace, or the Open Artifacts folder.
    const placed = () => [c.cwd, c.workspace].reduce((count, dir) => count + fs.readdirSync(dir, { recursive: true }).length, 0);
    const were = placed();
    const { isError, result } = await mcp({ action: 'import', source: copyLink });
    assert.equal(isError, true);
    const error = result.error ?? result;
    assert.equal(error.code, 'copy_not_allowed', JSON.stringify(result));
    assert.ok(error.fix, 'it says what to do');
    assert.equal(fake.contentRequests.length, count, 'no file was read');
    assert.equal(placed(), were, 'nothing was written');

    assert.equal((await cli(c, ['share', deck.id, '--stop'])).code, 0);
    const stopped = await cli(c, ['import', copyLink]);
    assert.equal(stopped.code, 1);
    assert.match(stopped.stderr, new RegExp(`Nothing is shared at ${escape(pageLink)}`));
  });
});

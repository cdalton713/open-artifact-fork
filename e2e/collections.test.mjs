// Collections from the command line, on a real daemon (`open-artifacts daemon run`, from source, a temporary
// OPEN_ARTIFACTS_HOME and HOME on a free port) with the built Slides type, against the fake share service
// (`lib/fake-share-server.mjs`, with collections): nothing reaches the real one.
//
// A host connects with `createHarness` and makes two decks in its workspace (one project). The person, in a terminal of
// their own:
//
//  (a) adds the fake as a site (`site add`), makes a collection of the project (`collection create --project`) and
//      shares it (`collection share --yes`): one collection at the service, its artifacts with no page of their own
//      (`/a/<id>` 404), each at its address inside the collection (200).
//  (b) A third deck of the project waits among the suggested ones; `collection add`, then `collection share` again:
//      one upload, the same collection, three artifacts in order.
//  (b2) With automatic updates on (`collection share --auto on`) a deck the person adds goes there by itself; with them
//      off, a deck taken out is not sent, `collection show` says the shared copy is behind, and `--update` brings it
//      level.
//  (c) One member gets a link of its own (`share --own-link on`); another is stopped (`share --stop`): its share ends
//      and it is hidden in the collection.
//  (d) Inside an agent's session (`CLAUDECODE=1`) `collection share` is refused, and an add to the shared collection
//      waits for the person.
//  (e) `collection share --stop`: the collection's link answers 404, its member with no page of its own ends, the one
//      with its own link stays; `collection delete` then forgets it.
//  (f) A live site whose live artifacts take collections (the fake Link host, `packages/daemon/test/fake-host.ts`):
//      `collection share --sync live` publishes the deck that is not live there yet and makes the site's own collection
//      under the same id; `share --status --site` shows that site only; `--stop` moves it to the trash there and the
//      deck stays live.
//
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createHarness } from '@openartifactsai/harness-kit';
import { startFakeShareServer } from './lib/fake-share-server.mjs';
import { until } from './lib/http.mjs';
import { removeTmp, repoRoot, skipFor, tmpDir, typePath } from './lib/target.mjs';

const CLI = path.join(repoRoot, 'packages', 'daemon', 'src', 'bin', 'open-artifacts.ts');
const T = { timeout: 90000 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const slide = text => `<section class="slide"><h1>${text}</h1><p>Body</p></section>\n`;
const idOf = url => url.slice('open-artifacts://artifact/'.length);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

describe('collections from the command line', { skip: skipFor('slides') }, () => {
  const ctx = {};

  before(async () => {
    ctx.fake = await startFakeShareServer({
      autoApprove: true,
      discovery: origin => ({ open_artifacts: 1, site: { name: 'Team Share' }, snapshot: { protocol: 1, api: `${origin}/api/v1`, access: ['link'], roles: ['viewer'], copy: true, collections: true } }),
    });
    const root = tmpDir('collections');
    ctx.root = root;
    ctx.home = path.join(root, 'oa-home');
    ctx.workspace = path.join(root, 'work');
    const userHome = path.join(root, 'user-home');
    const builtin = path.join(root, 'builtin');
    const user = path.join(root, 'user');
    for (const dir of [builtin, ctx.workspace, user, userHome, ctx.home]) fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(typePath('slides'), path.join(builtin, 'slides'), { recursive: true });
    ctx.env = {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      OPEN_ARTIFACTS_HOME: ctx.home,
      OPEN_ARTIFACTS_USER_TYPES: user,
      OPEN_ARTIFACTS_BUILTIN_TYPES: builtin,
      OPEN_ARTIFACTS_BROWSER: 'none',
      OPEN_ARTIFACTS_IDLE_MS: '0',
      // A change to a collection shared with automatic updates goes after this many ms, not half a minute.
      OPEN_ARTIFACTS_SHARE_AUTO_MS: '200',
      // The official site: an address nothing listens on.
      OPEN_ARTIFACTS_OFFICIAL_SITE_URL: 'http://127.0.0.1:9',
    };
    for (const key of ['OPEN_ARTIFACTS_EXTRA_TYPES', 'OPEN_ARTIFACTS_SHELL_DIR', 'OPEN_ARTIFACTS_HOME_DIR', 'OPEN_ARTIFACTS_REMOTE', 'OPEN_ARTIFACTS_REMOTE_TOKEN', 'OPEN_ARTIFACTS_HARNESS', 'OPEN_ARTIFACTS_SESSION', 'OPEN_ARTIFACTS_DAEMON_BIN', 'CLAUDECODE']) delete ctx.env[key];
    const port = await freePort();
    assert.notEqual(port, 4800);
    ctx.daemonOut = '';
    ctx.daemon = spawn(process.execPath, [CLI, 'daemon', 'run', '--port', String(port)], { env: ctx.env, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
    ctx.daemon.stdout.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.daemon.stderr.on('data', chunk => (ctx.daemonOut += chunk));
    ctx.exited = new Promise(resolve => ctx.daemon.once('exit', resolve));
    ctx.kill = () => ctx.daemon.exitCode === null && ctx.daemon.kill('SIGKILL');
    process.on('exit', ctx.kill);
    assert.ok(await until(() => fs.existsSync(path.join(ctx.home, 'daemon.json')), 30000), `the daemon did not start:\n${ctx.daemonOut}`);
    ctx.host = await createHarness({ harness: 'collections-e2e', agentName: 'Collector', home: ctx.home, autoStart: false, caps: { tools: 'native', library: 'own' }, wake: () => 'queued' });
    await ctx.host.ready();
    ctx.caller = { session: 'col-1', workspace: ctx.workspace };
    await ctx.host.attach({ ...ctx.caller, title: 'Collections chat', status: 'idle' });
    ctx.call = async args => {
      const result = await ctx.host.call('Artifact', args, ctx.caller);
      assert.equal(result.error, undefined, `${args.action}: ${JSON.stringify(result.error)}`);
      return result;
    };
    /** A deck with one slide, made by the session in its workspace (so of its project). */
    ctx.deck = async title => {
      const made = await ctx.call({ action: 'publish', type_url: 'open-artifacts://type/slides', title, open: 'never' });
      await ctx.call({ action: 'open', url: made.url });
      const deckFile = path.join(made.root, 'project', 'deck.json');
      assert.ok(await until(() => fs.existsSync(deckFile), 15000), 'the server scaffolds the deck');
      const json = JSON.parse(fs.readFileSync(deckFile, 'utf8'));
      await ctx.call({ action: 'publish', url: made.url, files: { 'project/slides/s1.html': slide(title), 'project/deck.json': JSON.stringify({ ...json, order: ['s1'] }, null, 2) } });
      return idOf(made.url);
    };
    ctx.decks = [await ctx.deck('Deck one'), await ctx.deck('Deck two')];
  });

  after(async () => {
    ctx.host?.close();
    if (ctx.daemon && ctx.daemon.exitCode === null) {
      ctx.daemon.kill('SIGTERM');
      await Promise.race([ctx.exited, sleep(10000)]);
    }
    ctx.kill?.();
    if (ctx.kill) process.off('exit', ctx.kill);
    await ctx.fake?.close();
    ctx.link?.close();
    removeTmp(ctx.root);
  });

  /** The command line, as the person runs it in a terminal of their own (`extra`: more variables, e.g. an agent's). */
  const cli = (args, extra = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, ...args], { env: { ...ctx.env, ...extra }, cwd: ctx.workspace, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => (stdout += chunk));
      child.stderr.on('data', chunk => (stderr += chunk));
      const timer = setTimeout(() => child.kill(), 60000);
      child.on('error', reject);
      child.on('close', code => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
    });
  const json = async (args, extra) => {
    const run = await cli([...args, '--json'], extra);
    assert.equal(run.code, 0, `${args.join(' ')}: ${run.stderr}`);
    return JSON.parse(run.stdout);
  };
  const page = async url => (await fetch(url)).status;
  const shareOf = id => JSON.parse(fs.readFileSync(path.join(ctx.home, 'artifacts', `${id}.json`), 'utf8')).share ?? null;

  it('(a) makes a collection of the project and shares it: one link, no page of their own', T, async () => {
    const added = await cli(['site', 'add', ctx.fake.origin, '--name', 'team', '--no-browser']);
    assert.equal(added.code, 0, added.stderr);
    const made = await json(['collection', 'create', 'Quarterly decks', '--project']);
    ctx.id = made.id;
    assert.deepEqual(made.items.map(i => i.artifact), ctx.decks);
    assert.equal(made.source.kind, 'project');
    const shared = await json(['collection', 'share', ctx.id, '--site', 'team', '--yes']);
    assert.equal(shared.progress.team.phase, 'done', JSON.stringify(shared.progress));
    const kept = shared.collection.shares.team;
    ctx.url = kept.url;
    assert.equal(ctx.fake.collections.size, 1);
    const remote = ctx.fake.collections.get(kept.id);
    const shares = ctx.decks.map(shareOf);
    assert.deepEqual(remote.items.map(i => i.share), shares.map(s => s.id), 'in order');
    for (const share of shares) {
      assert.equal(share.visibility, 'collection');
      assert.equal(await page(share.url), 404, 'no page of its own');
      assert.equal(await page(`${kept.url}/${share.id}`), 200, 'its address inside the collection');
    }
    assert.equal(await page(kept.url), 200);
    const text = await cli(['collection', 'show', ctx.id]);
    assert.match(text.stdout, /Shared on team: http/);
    assert.match(fs.readFileSync(path.join(ctx.home, 'logs', 'daemon.log'), 'utf8'), new RegExp(`audit: shared the collection ${ctx.id} on team`));
  });

  it('(b) a new deck of the project is suggested; added and shared again, it is the one upload', T, async () => {
    const third = await ctx.deck('Deck three');
    ctx.decks.push(third);
    const shown = await json(['collection', 'show', ctx.id]);
    assert.deepEqual(shown.suggested.map(s => s.id), [third]);
    const added = await json(['collection', 'add', ctx.id, third]);
    assert.equal(added.collection.items.at(-1).artifact, third);
    const before = new Set(ctx.fake.uploads.map(u => u.share));
    const shared = await json(['collection', 'share', ctx.id, '--site', 'team', '--yes']);
    assert.equal(shared.progress.team.phase, 'done');
    const newShares = new Set(ctx.fake.uploads.map(u => u.share).filter(s => !before.has(s)));
    assert.deepEqual([...newShares], [shareOf(third).id], 'only the new deck went up');
    assert.equal(ctx.fake.collections.size, 1, 'the same collection');
    const [remote] = ctx.fake.collections.values();
    assert.deepEqual(remote.items.map(i => i.share), ctx.decks.map(id => shareOf(id).id));
  });

  it('(b2) with automatic updates a deck added goes by itself; without them the collection reads as behind', T, async () => {
    const on = await cli(['collection', 'share', ctx.id, '--site', 'team', '--auto', 'on']);
    assert.equal(on.code, 0, on.stderr);
    const deck = await ctx.deck('Deck auto');
    const added = await json(['collection', 'add', ctx.id, deck]);
    assert.ok(added.collection.items.some(i => i.artifact === deck));
    const [remote] = ctx.fake.collections.values();
    assert.ok(await until(() => remote.items.length === 4, 30000), 'sent by itself');
    assert.equal(shareOf(deck).visibility, 'collection');
    assert.equal((await json(['collection', 'show', ctx.id])).shares.team.behind, false);
    const off = await cli(['collection', 'share', ctx.id, '--site', 'team', '--auto', 'off']);
    assert.equal(off.code, 0, off.stderr);
    // Off: taken out here, still listed there, and said to be behind.
    await json(['collection', 'remove', ctx.id, deck]);
    await sleep(1000);
    assert.equal(remote.items.length, 4, 'nothing sent');
    const shown = await cli(['collection', 'show', ctx.id]);
    assert.match(shown.stdout, /Shared on team: http\S+; behind: the list/);
    const level = await json(['collection', 'share', ctx.id, '--site', 'team', '--update', '--yes']);
    assert.equal(level.collection.shares.team.behind, false);
    assert.deepEqual(remote.items.map(i => i.share), ctx.decks.map(id => shareOf(id).id));
  });

  it('(c) one member gets its own link; another is stopped and hidden', T, async () => {
    const [one, two] = ctx.decks;
    const own = await cli(['share', one, '--own-link', 'on', '--site', 'team']);
    assert.equal(own.code, 0, own.stderr);
    const s1 = shareOf(one);
    assert.equal(s1.visibility, undefined);
    assert.equal(await page(s1.url), 200);
    const s2 = shareOf(two);
    const stopped = await cli(['share', two, '--stop', '--site', 'team']);
    assert.equal(stopped.code, 0, stopped.stderr);
    assert.equal(ctx.fake.shares.get(s2.id).status, 'revoked');
    assert.equal(await page(`${ctx.url}/${s2.id}`), 404);
    const shown = await json(['collection', 'show', ctx.id]);
    const item = shown.items.find(i => i.artifact === two);
    assert.equal(item.hidden, true);
    assert.equal(item.shared.team.state, 'left_out');
  });

  it("(d) inside an agent's session: sharing is refused, an add waits for the person", T, async () => {
    const refused = await cli(['collection', 'share', ctx.id, '--site', 'team', '--yes'], { CLAUDECODE: '1' });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /person's decision/);
    const fourth = await ctx.deck('Deck four');
    const waited = await json(['collection', 'add', ctx.id, fourth], { CLAUDECODE: '1' });
    assert.deepEqual(waited.waiting, [fourth]);
    assert.ok(!waited.collection.items.some(i => i.artifact === fourth));
    const removed = await cli(['collection', 'remove', ctx.id, ctx.decks[0]], { CLAUDECODE: '1' });
    assert.equal(removed.code, 1);
    const deleted = await cli(['collection', 'delete', ctx.id], { CLAUDECODE: '1' });
    assert.equal(deleted.code, 1);
  });

  it('(e) stopping the collection: its link goes, its member with no page of its own ends, the one with its own link stays', T, async () => {
    const [one, , three] = ctx.decks;
    const s1 = shareOf(one);
    const s3 = shareOf(three);
    const stopped = await json(['collection', 'share', ctx.id, '--stop', '--site', 'team']);
    assert.equal(stopped.collection.shares.team, undefined);
    assert.equal(await page(ctx.url), 404);
    assert.equal(ctx.fake.shares.get(s3.id).status, 'revoked');
    assert.equal(shareOf(three), null, 'forgotten in its record');
    assert.equal(ctx.fake.shares.get(s1.id).status, 'live');
    assert.equal(await page(s1.url), 200);
    const deleted = await cli(['collection', 'delete', ctx.id]);
    assert.equal(deleted.code, 0, deleted.stderr);
    const list = await json(['collection', 'list']);
    assert.ok(!list.collections.some(c => c.id === ctx.id));
  });

  it("(f) a live site's collection: its decks published there, the site's own collection, stopped to the trash there", T, async () => {
    const { FakeHost } = await import('../packages/daemon/test/fake-host.ts');
    ctx.link = await new FakeHost().start();
    ctx.link.share = true;
    ctx.link.collections = true;
    ctx.link.capabilities = { live: { access: ['restricted', 'link', 'public'], roles: ['viewer', 'commenter', 'editor'], collections: true } };
    // Adding it waits for the person's approval at the site: approved there.
    const adding = cli(['site', 'add', ctx.link.url, '--name', 'lab', '--no-browser']);
    assert.ok(await until(() => ctx.link.lastDevice()?.state === 'pending', 30000), 'the sign-in starts');
    ctx.link.lastDevice().state = 'approved';
    const added = await adding;
    assert.equal(added.code, 0, added.stderr);
    const deck = await ctx.deck('Deck live');
    const made = await json(['collection', 'create', 'Live decks', deck]);
    const asked = await cli(['collection', 'share', made.id, '--site', 'lab', '--sync', 'live']);
    assert.equal(asked.code, 1, 'asks first, with no terminal to ask at');
    assert.match(asked.stderr, /Published there now/);
    const shared = await json(['collection', 'share', made.id, '--site', 'lab', '--sync', 'live', '--yes']);
    assert.equal(shared.progress.lab.phase, 'done', JSON.stringify(shared.progress));
    const kept = shared.collection.shares.lab;
    assert.equal(kept.sync, 'live');
    assert.equal(kept.id, made.id, 'the same id on the site');
    assert.ok(ctx.link.artifacts.has(deck), 'the deck is live there');
    assert.deepEqual(ctx.link.siteCollections.get(made.id).items.map(i => i.artifact), [deck]);
    assert.equal(shared.live.lab.manage, 'here');
    const status = await cli(['share', deck, '--status', '--site', 'lab']);
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, /lab\tlive\tshared/);
    assert.doesNotMatch(status.stdout, /team|local/, 'that site only');
    const stopped = await json(['collection', 'share', made.id, '--stop', '--site', 'lab']);
    assert.equal(stopped.collection.shares.lab, undefined);
    assert.equal(ctx.link.siteCollections.get(made.id).trashed, true);
    assert.ok(ctx.link.artifacts.has(deck), 'its decks stay live');
  });
});

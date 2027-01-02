import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { runInNewContext } from 'node:vm';
import { OPEN_RPC } from '../src/gui-rpc.ts';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const origin = 'http://127.0.0.1:4312';
const url = origin + '/a/art_123';
const local = { id: 'tab-1', sessionId: 'ses_1', directory: '/one', server: 'local' };
const other = { id: 'tab-2', sessionId: 'ses_2', directory: '/two', server: 'local' };
const remote = { id: 'tab-3', sessionId: 'ses_3', directory: '/three', server: 'remote' };
const topic = 'rpc.open-artifacts.open';
const event = { type: topic, serverId: 'local', data: { id: 'req', session: 'ses_2', title: 'A', url } };
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

type Tab = typeof local;
type Handler = (...args: any[]) => unknown;
interface Link { href: string; origin?: string; sessionId?: string }
interface Action { title: string; menu?: string; run: Handler }

/** Evaluate the exported window script with just the services provided by Desktop. Focus takes a frame. */
async function desktop(start: Tab | null = local, daemon = origin) {
  const module = { exports: {} as { setup: Handler } };
  const controller = new AbortController();
  const timers: { seconds: number; run: Handler }[] = [];
  const rpc: { method: string; input: any; directory?: string; timeout?: number }[] = [];
  const focused: string[] = [], shown: string[] = [], external: string[] = [], errors: string[] = [];
  const callbacks: Record<string, Handler> = {};
  const listen = (name: string) => ({ Connect: (cb: Handler) => { callbacks[name] = cb; } });
  const actions = {} as { command: Action; menu: Action; link: { priority: number; match: (l: Link) => boolean; open: Handler } };
  const state = { current: start, daemon, pane: 'active', denied: false, throws: false, waits: 0, failed: false, now: 0, delay: 0 };
  let pending: Tab | undefined;
  const tabs = [remote, local, other];
  const strings = JSON.parse(read('gui/locales/en.json'));
  const browser = {
    canOpen(session: { id: string; server: string }, page: string) {
      return !state.denied && session.id === state.current?.sessionId && session.server === 'local' && !!page;
    },
    open(session: { id: string }, page: string) {
      if (state.throws) throw new Error('pane unavailable');
      shown.push(session.id + ' ' + page);
    },
  };
  const services: Record<string, unknown> = {
    Tabs: { List: () => tabs, Focus(id: string) { focused.push(id); pending = tabs.find(t => t.id === id); } },
    Servers: { Current: () => state.current?.server ?? 'local' },
    Sessions: { Routed() {
      const tab = state.current;
      return tab && { id: tab.sessionId, directory: tab.directory, serverId: tab.server };
    } },
    Server: {
      Connected: listen('connected'),
      OnEvent(name: string, opts: { server: string }) {
        assert.equal(opts.server, 'local');
        return listen(name);
      },
      async RpcAsync(id: string, method: string, input: unknown, opts: { server: string; directory?: string; timeout?: number }) {
        assert.equal(id, OPEN_RPC.id);
        assert.equal(opts.server, 'local');
        rpc.push({ method, input, directory: opts.directory, timeout: opts.timeout });
        state.now += state.delay;
        const output = method === 'state' ? { origin: state.daemon, libraryUrl: state.daemon && state.daemon + '/' } : { ok: true };
        return { ok: !state.failed, json: { output } };
      },
    },
    System: { Now: () => state.now, OpenExternal: (page: string) => external.push(page) },
    Toast: { Error: (title: string) => errors.push(title) },
    I18n: { T: (key: string) => strings[key] },
    Contracts: { Use(id: string) {
      assert.equal(id, 'browser');
      return { State: () => state.pane, Get: () => state.pane === 'active' ? browser : null };
    } },
  };
  runInNewContext(read('gui/init.js'), {
    module,
    require(id: string) {
      assert.equal(id, '@opencode/plugin');
      return { defineWindow: (setup: Handler) => ({ setup }) };
    },
    task: {
      signal: controller.signal,
      delay: (seconds: number, run: Handler) => timers.push({ seconds, run }),
      async wait() {
        state.now += 100;
        if (++state.waits > 40) throw new Error('did not stop waiting');
        if (pending) state.current = pending;
        pending = undefined;
      },
    },
  });
  module.exports.setup({
    GetService: (name: string) => services[name],
    AddCommand: (spec: Action) => { actions.command = spec; },
    AddMenuItem: (spec: Action) => { actions.menu = spec; },
    AddLinkHandler: (spec: typeof actions.link) => { actions.link = spec; },
  });
  await settle();
  const emit = async (e: unknown = event) => { callbacks[topic](e); await settle(); };
  const answers = () => rpc.filter(call => call.method === 'opened').map(({ input, directory }) => [input.id, input.opened, directory]);
  return { ...actions, callbacks, timers, controller, rpc, state, shown, focused, external, errors, emit, answers };
}

describe('the OpenCode Desktop window plugin', () => {
  it('exports the Desktop manifest, the window entry and both translations', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.exports['./gui-experimental'], './gui/plugin.toml');
    assert.ok(pkg.files.includes('gui'));
    const manifest = read('gui/plugin.toml');
    assert.match(manifest, /^id = "open-artifacts"$/m);
    assert.match(manifest, /^contract = "1\.22"$/m);
    assert.match(manifest, /^entry = "init\.js"$/m);
    assert.match(manifest, /^capabilities = \["server-rpc", "embeds"\]$/m);
    for (const locale of ['en', 'zh']) {
      const messages = JSON.parse(read('gui/locales/' + locale + '.json'));
      for (const key of ['library', 'library.description', 'library.unavailable']) assert.ok(messages[key]);
    }
  });

  it('checks in on the local server at startup, on reconnect and every minute until disposal', async () => {
    const d = await desktop();
    assert.equal(d.rpc[0].directory, '/one');
    assert.equal(d.rpc[0].input.start, false);
    assert.equal(d.timers[0].seconds, 60);
    d.callbacks.connected(true);
    await settle();
    d.timers.shift()!.run();
    await settle();
    assert.equal(d.rpc.length, 3);
    d.controller.abort();
    d.timers.shift()!.run();
    await settle();
    assert.equal(d.rpc.length, 3);
    assert.equal(d.timers.length, 0);
  });

  it('waits for focus, opens in the owning tab and acknowledges from its directory even after a cold start', async () => {
    const d = await desktop(local, '');
    d.state.daemon = origin;
    await d.emit();
    assert.deepEqual(d.focused, ['tab-2']);
    assert.ok(d.state.waits > 0);
    assert.deepEqual(d.shown, ['ses_2 ' + url]);
    assert.deepEqual(d.answers(), [['req', true, '/two']]);
    assert.equal(d.link.match({ href: url }), true);
  });

  it('never switches tabs for a stale request, a different origin or a disabled browser', async () => {
    const d = await desktop(local, '');
    d.state.daemon = origin;
    d.state.delay = 9000;
    await d.emit();
    assert.equal(d.rpc[1].timeout, 3);
    d.state.delay = 0;
    await d.emit({ ...event, data: { ...event.data, id: 'other', url: 'http://localhost:43120/' } });
    d.state.pane = 'inactive';
    await d.emit({ ...event, data: { ...event.data, id: 'off' } });
    assert.deepEqual(d.focused, []);
    assert.deepEqual(d.shown, []);
    assert.deepEqual(d.answers(), [['req', false, '/two'], ['other', false, '/two'], ['off', false, '/two']]);
  });

  it('ignores remote events, prefix collisions, malformed events and sessions held elsewhere', async () => {
    const d = await desktop();
    await d.emit({ ...event, serverId: 'remote' });
    await d.emit({ ...event, type: topic + '.other' });
    await d.emit({ ...event, data: {} });
    for (const session of ['ses_3', 'ses_4']) await d.emit({ ...event, data: { ...event.data, session } });
    assert.deepEqual([d.focused, d.shown, d.answers()], [[], [], []]);
  });

  it('leaves fallback to the daemon when the pane is disabled, denied, unavailable or throws', async () => {
    for (const setting of [{ pane: 'inactive' }, { pane: 'pending' }, { denied: true }, { throws: true }]) {
      const d = await desktop(other);
      Object.assign(d.state, setting);
      await d.emit({ ...event, data: { data: event.data } });
      assert.deepEqual(d.answers(), [['req', false, '/two']]);
      assert.ok(d.state.waits <= 30);
      assert.deepEqual([d.shown, d.external], [[], []]);
    }
  });

  it('only handles local links to the known daemon or an artifact, and rechecks at click time', async () => {
    const d = await desktop();
    for (const href of [url, 'http://localhost:4312/', 'http://[::1]:4312/?a', 'open-artifacts://artifact/art_123']) assert.ok(d.link.match({ href }), href);
    for (const href of ['https://localhost:4312/', 'http://localhost:43120', 'http://localhost:4312@other/', 'http://user@localhost:4312', 'http://external:4312', 'open-artifacts://artifact/..']) {
      assert.equal(d.link.match({ href }), false, href);
    }
    assert.equal(d.link.match({ href: url, origin: 'other-plugin' }), false);
    assert.equal(d.link.match({ href: url, sessionId: 'ses_2' }), false);
    d.link.open({ href: 'open-artifacts://artifact/art_123' });
    await settle();
    d.state.current = remote;
    assert.equal(d.link.match({ href: url }), false);
    d.link.open({ href: url });
    await settle();
    assert.deepEqual(d.shown, ['ses_1 ' + url]);
    assert.deepEqual(d.external, []);
    assert.equal((await desktop(local, '')).link.match({ href: url }), false);
  });

  it('opens the library from the command and the session panel, using the system browser on Home or without a pane', async () => {
    const d = await desktop();
    assert.equal(d.command.title, 'Open Artifacts library');
    assert.equal(d.menu.title, d.command.title);
    assert.equal(d.menu.menu, 'session.panel');
    d.menu.run('ses_1');
    await settle();
    assert.equal(d.rpc.at(-1)!.input.start, true);
    assert.deepEqual(d.shown, ['ses_1 ' + origin + '/']);
    d.state.pane = 'inactive';
    d.link.open({ href: url });
    await settle();
    d.state.current = null;
    d.command.run();
    await settle();
    assert.deepEqual(d.external, [url, origin + '/']);
    d.state.failed = true;
    d.command.run();
    await settle();
    assert.deepEqual(d.errors, ['Open Artifacts could not start']);
    assert.equal(d.external.length, 2);
  });
});

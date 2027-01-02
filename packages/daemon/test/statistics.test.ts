/**
 * The anonymous statistics (`src/statistics.ts`) against a service of the test's own: what is counted and when, the
 * exact bodies, that nothing leaves before the person was told or once they are off, and that no name of a person's own
 * is ever written or sent. The daemon's hooks and routes are in statistics-daemon.test.ts.
 */
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { DayCounts, OpenArtifactsSettings } from '@openartifactsai/protocol';
import { installCounting, STATISTICS_NOTICE, statisticsText, terminalNotice } from '../src/cli-statistics.ts';
import { withFileLock } from '../src/file-lock.ts';
import { files } from '../src/paths.ts';
import { loadSettings } from '../src/settings.ts';
import { installCountsFile, Statistics, type StatisticsOptions } from '../src/statistics.ts';

interface Asked {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

/** The service: what it was asked, and what it answers (`answer`; null: the connection is cut). */
class Service {
  asked: Asked[] = [];
  answer: (asked: Asked) => { status: number; body: string; headers?: Record<string, string> } | null = () => ({ status: 202, body: '{"ok":true,"counted":true}' });
  private server!: Server;
  url = '';
  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const asked = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
        this.asked.push(asked);
        const answer = this.answer(asked);
        if (!answer) return void res.destroy();
        res.writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers }).end(answer.body);
      });
    });
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
  }
  posts(path = ''): Asked[] {
    return this.asked.filter((a) => a.method === 'POST' && a.path.includes(path));
  }
  close(): void {
    this.server.closeAllConnections();
    this.server.close();
  }
}

const service = new Service();
const home0 = process.env.OPEN_ARTIFACTS_HOME;
let now = 0;
let settings: Pick<OpenArtifactsSettings, 'statistics'>;
let env: Record<string, string | undefined>;
let logged: string[];
const at = (time: string): void => void (now = Date.parse(time));
const made = (o: Partial<StatisticsOptions> = {}): Statistics =>
  new Statistics({ settings: () => settings, version: '0.35.0-dev.1', log: (line) => logged.push(line), env: () => env, now: () => now, random: () => 0, ...o });
/** Whatever is under the home now, as text. */
function everything(dir = process.env.OPEN_ARTIFACTS_HOME!): string {
  return readdirSync(dir).map((name) => (statSync(join(dir, name)).isDirectory() ? everything(join(dir, name)) : readFileSync(join(dir, name), 'utf8'))).join('\n');
}
const days = (): Record<string, DayCounts> => (existsSync(files.statisticsDays()) ? (JSON.parse(readFileSync(files.statisticsDays(), 'utf8')) as Record<string, DayCounts>) : {});
const settled = async (check: () => boolean): Promise<void> => {
  for (const until = Date.now() + 3000; !check(); ) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((done) => setTimeout(done, 5));
  }
};

before(() => service.start());
after(() => {
  service.close();
  process.env.OPEN_ARTIFACTS_HOME = home0;
});
beforeEach(() => {
  process.env.OPEN_ARTIFACTS_HOME = tempDir('open-artifacts-statistics-');
  service.asked = [];
  service.answer = () => ({ status: 202, body: '{"ok":true,"counted":true}' });
  settings = {};
  env = { OPEN_ARTIFACTS_STATISTICS_ENDPOINT: service.url };
  logged = [];
  at('2026-12-22T10:00:00Z');
});

describe('the gate', () => {
  test('nothing before the notice; then on; the setting and the environment turn it off', () => {
    const s = made();
    assert.deepEqual(s.sending(), { on: false, reason: 'notice' });
    s.told('home');
    assert.deepEqual(s.sending(), { on: true, reason: 'on' });
    settings = { statistics: false };
    assert.deepEqual(s.sending(), { on: false, reason: 'setting' });
    settings = { statistics: true };
    assert.deepEqual(s.sending(), { on: true, reason: 'on' });
    for (const [name, value, reason] of [['DO_NOT_TRACK', '1', 'do_not_track'], ['OPEN_ARTIFACTS_STATISTICS', 'off', 'environment'], ['CI', 'true', 'ci']] as const) {
      env = { OPEN_ARTIFACTS_STATISTICS_ENDPOINT: service.url, [name]: value };
      assert.deepEqual(s.sending(), { on: false, reason });
    }
    env = { OPEN_ARTIFACTS_GITHUB_API: 'http://127.0.0.1:9' };
    assert.deepEqual(s.sending(), { on: false, reason: 'redirected' });
  });

  test('written into settings.json by hand, on still waits for the notice, and a file that cannot be read is off', () => {
    settings = { statistics: true };
    const s = made();
    assert.equal(s.sending().reason, 'notice');
    s.told('home');
    writeFileSync(files.settings(), '{ "statistics": fal');
    assert.equal(s.sending().reason, 'setting');
  });

  test('a setting written as a word: off is off, and a slip is never on', () => {
    for (const [written, read] of [['"off"', false], ['"on"', true], ['false', false], ['true', true], ['"yes please"', false], ['0', false], ['null', undefined]] as const) {
      writeFileSync(files.settings(), `{"statistics":${written}}`);
      assert.equal(loadSettings().statistics, read, written);
    }
    writeFileSync(files.settings(), '{}');
    assert.equal(loadSettings().statistics, undefined);
  });

  test('off, or not told: nothing is counted, written, sent or asked for', async () => {
    const cases: Array<() => void> = [
      () => undefined,
      () => (settings = { statistics: false }),
      () => (env = { ...env, DO_NOT_TRACK: '1' }),
      () => (env = { ...env, OPEN_ARTIFACTS_STATISTICS: 'off' }),
      () => (env = { ...env, CI: '1' }),
      () => (env = { OPEN_ARTIFACTS_GITHUB_RAW: 'http://127.0.0.1:9' }),
    ];
    for (const [i, set] of cases.entries()) {
      process.env.OPEN_ARTIFACTS_HOME = tempDir('open-artifacts-statistics-');
      settings = {};
      env = { OPEN_ARTIFACTS_STATISTICS_ENDPOINT: service.url };
      const s = made();
      // All but the first were told, before they were turned off.
      if (i > 0) mkdirSync(join(process.env.OPEN_ARTIFACTS_HOME, 'statistics'), { recursive: true });
      if (i > 0) writeFileSync(files.statisticsState(), JSON.stringify({ notice: { at: '2026-12-01T00:00:00.000Z', where: 'home' }, last: null, sending: null }));
      set();
      s.used();
      s.created({ type: 'slides', builtin: true, agent: 'codex', template: 'translate' });
      s.commented();
      s.installed('translate', '2.1.0', undefined);
      assert.equal(await s.installs(), null);
      assert.equal(s.kept(), null);
      now += 3 * 24 * 60 * 60 * 1000;
      assert.deepEqual(await s.send(), { wait: null });
      assert.deepEqual(days(), {}, `case ${i}`);
      assert.deepEqual(s.view().pending, []);
      assert.deepEqual(s.view().sent, []);
    }
    assert.deepEqual(service.asked, []);
  });
});

describe('counting', () => {
  test('from the notice on, one day at a time, and the first report a day later', async () => {
    const s = made();
    s.created({ type: 'slides', builtin: true, agent: 'codex' });
    assert.deepEqual(days(), {});
    s.told('home');
    // Told again elsewhere: the first time stands.
    now += 60_000;
    s.told('terminal');
    assert.deepEqual(s.view().notice, { at: '2026-12-22T10:00:00.000Z', where: 'home' });
    assert.equal(s.view().startsAt, '2026-12-23T10:00:00.000Z');
    s.created({ type: 'slides', builtin: true, agent: 'claude-code', template: 'translate' });
    s.created({ type: 'slides', builtin: true, agent: 'claude-code' });
    s.created({ type: 'docs', builtin: true, agent: null });
    for (let i = 0; i < 4; i++) s.commented();
    const report = { schema: 1, day: '2026-12-22', version: '0.35.0', platform: s.view().pending[0]!.platform, first: ['ever', 'month', 'week'], created: { type: { docs: 1, slides: 2 }, agent: { 'claude-code': 2, none: 1 }, template: { translate: 1 } }, comments: 4 };
    assert.deepEqual(s.view().pending, [report]);
    // Not today, nor tomorrow before 10:00: a day after the person was told.
    assert.deepEqual(await s.send(), { wait: 24 * 60 * 60 * 1000 - 60_000 });
    at('2026-12-23T09:59:00Z');
    assert.deepEqual(await s.send(), { wait: 60_000 });
    assert.deepEqual(service.asked, []);
    at('2026-12-23T10:00:00Z');
    assert.deepEqual(await s.send(), { wait: null });
    assert.equal(service.asked.length, 1);
    const asked = service.posts()[0]!;
    assert.equal(asked.path, '/api/v1/stats/usage');
    assert.equal(asked.body, JSON.stringify(report));
    // Exactly once, and nothing is left of it but the record.
    assert.deepEqual(await s.send(), { wait: null });
    assert.equal(service.asked.length, 1);
    assert.deepEqual(days(), {});
    assert.deepEqual(s.view().sent, [{ at: '2026-12-23T10:00:00.000Z', url: `${service.url}/api/v1/stats/usage`, body: asked.body, status: 202, answer: '{"ok":true,"counted":true}' }]);
  });

  test('a request carries nothing but its body: no cookie, account, origin or language', async () => {
    const s = made();
    s.told('home');
    s.installed('translate', '2.1.0', true);
    await settled(() => service.posts('/installs').length === 1);
    at('2026-12-24T00:00:00Z');
    await s.send();
    await s.installs();
    assert.equal(service.asked.length, 3);
    for (const { headers } of service.asked) {
      for (const name of ['cookie', 'authorization', 'origin', 'referer', 'x-open-artifacts-agent']) assert.equal(headers[name], undefined, name);
      assert.equal(headers['user-agent'], 'open-artifacts');
      assert.ok(['*', undefined].includes(headers['accept-language'] as string | undefined));
    }
  });

  test('a redirect is not followed', async () => {
    const s = made();
    s.told('home');
    service.asked = [];
    service.answer = () => ({ status: 307, body: '', headers: { location: `${service.url}/elsewhere` } });
    at('2026-12-24T00:00:00Z');
    await s.send();
    assert.deepEqual(service.posts().map((a) => a.path), ['/api/v1/stats/usage']);
    assert.equal(s.view().sent[0]!.status, 307);
  });

  test('a day of use on which nothing was made says only that', async () => {
    const s = made();
    s.told('home');
    at('2026-12-23T08:00:00Z');
    s.used();
    s.used();
    at('2026-12-24T01:00:00Z');
    await s.send();
    assert.deepEqual(
      service.posts().map((a) => JSON.parse(a.body) as Record<string, unknown>).map(({ day, first, created, comments }) => ({ day, first, created, comments })),
      [
        { day: '2026-12-22', first: ['ever', 'month', 'week'], created: { type: {}, agent: {}, template: {} }, comments: undefined },
        { day: '2026-12-23', first: [], created: { type: {}, agent: {}, template: {} }, comments: undefined },
      ],
    );
  });

  test("a name of the person's own is never written, sent or logged", async () => {
    const s = made();
    s.told('home');
    s.created({ type: 'acme-payroll', builtin: false, agent: 'acme-secret-agent', template: null });
    // A type of the person's that took a built-in name is not that type.
    s.created({ type: 'slides', builtin: false, agent: 'my-own-app' });
    assert.deepEqual(days()['2026-12-22']!.created, { type: { other: 2 }, agent: { other: 2 }, template: { other: 1 } });
    at('2026-12-24T00:00:00Z');
    await s.send();
    const all = [everything(), JSON.stringify(service.asked), logged.join('\n')].join('\n');
    for (const name of ['acme', 'secret', 'payroll', 'my-own-app']) assert.ok(!all.includes(name), name);
  });

  test('a file with odd values in it sends counts only', async () => {
    const s = made();
    s.told('home');
    writeFileSync(files.statisticsDays(), JSON.stringify({ '2026-12-22': { created: { type: { slides: 2.5, docs: -1, page: 'x' }, agent: null }, comments: 99999 }, 'not-a-day': {}, '2026-12-21': 7 }));
    assert.deepEqual(s.view().pending.map(({ day, created, comments }) => ({ day, created, comments })), [{ day: '2026-12-22', created: { type: { slides: 2 }, agent: {}, template: {} }, comments: 1000 }]);
  });
});

describe('days, weeks and months across gaps and restarts', () => {
  test('first is worked out from the last day the service counted', async () => {
    const report = async (day: string): Promise<string[]> => {
      at(`${day}T12:00:00Z`);
      // Another process each day: all of it is in the files.
      const s = made();
      s.used();
      at(`${day}T12:00:00Z`);
      now += 24 * 60 * 60 * 1000;
      await s.send();
      return (JSON.parse(service.posts().at(-1)!.body) as { day: string; first: string[] }).first;
    };
    at('2026-12-20T00:00:00Z');
    made().told('home');
    at('2026-12-21T00:01:00Z');
    await made().send();
    assert.deepEqual((JSON.parse(service.posts()[0]!.body) as { first: string[] }).first, ['ever', 'month', 'week']);
    assert.deepEqual(await report('2026-12-21'), ['week']);
    assert.deepEqual(await report('2026-12-26'), []);
    assert.deepEqual(await report('2026-12-31'), ['week']);
    // The year ends in the middle of an ISO week.
    assert.deepEqual(await report('2027-01-01'), ['month']);
    assert.deepEqual(await report('2027-01-04'), ['week']);
    assert.deepEqual(await report('2027-08-04'), ['month', 'week']);
    assert.equal(JSON.parse(readFileSync(files.statisticsState(), 'utf8')).last, '2027-08-04');
  });

  test('several days that waited go one by one, the oldest first; one older than 35 days is dropped', async () => {
    at('2026-11-01T00:00:00Z');
    const s = made();
    s.told('home');
    for (const day of ['2026-11-17', '2026-11-18', '2026-12-01']) {
      at(`${day}T08:00:00Z`);
      s.used();
    }
    at('2026-12-22T08:00:00Z');
    s.used();
    at('2026-12-23T08:00:00Z');
    assert.deepEqual(await s.send(), { wait: null });
    assert.deepEqual(service.posts().map((a) => (JSON.parse(a.body) as { day: string; first: string[] })).map((b) => [b.day, b.first]), [
      ['2026-11-18', ['ever', 'month', 'week']],
      ['2026-12-01', ['month', 'week']],
      ['2026-12-22', ['week']],
    ]);
  });
});

describe('what goes wrong', () => {
  test('a refused report is not sent again, and is not remembered as reported', async () => {
    const s = made();
    s.told('home');
    service.answer = (a) => (a.method === 'GET' ? { status: 200, body: '{}' } : { status: 400, body: '{"error":"invalid_request"}' });
    at('2026-12-24T00:00:00Z');
    assert.deepEqual(await s.send(), { wait: null });
    service.answer = () => ({ status: 202, body: '{"ok":true,"counted":true}' });
    assert.deepEqual(await s.send(), { wait: null });
    assert.equal(service.posts().length, 1);
    assert.equal(s.view().sent[0]!.status, 400);
    assert.match(logged.join('\n'), /refused \(HTTP 400\)/);
    s.used();
    at('2026-12-25T00:00:00Z');
    await s.send();
    assert.deepEqual((JSON.parse(service.posts()[1]!.body) as { first: string[] }).first, ['ever', 'month', 'week']);
  });

  test('no answer: the day waits, and goes later as one line of the record', async () => {
    const s = made();
    s.told('home');
    s.commented();
    service.answer = () => null;
    at('2026-12-24T00:00:00Z');
    assert.deepEqual(await s.send(), { wait: 60 * 60 * 1000 });
    assert.deepEqual(Object.keys(days()), ['2026-12-22']);
    assert.equal(s.view().sent[0]!.status, null);
    assert.ok(s.view().sent[0]!.answer);
    assert.equal(s.view().pending.length, 1);
    // Not for more than 35 days.
    service.answer = () => ({ status: 202, body: '{"ok":true,"counted":true}' });
    at('2026-12-24T01:00:00Z');
    assert.deepEqual(await s.send(), { wait: null });
    assert.equal(service.posts().length, 2);
    assert.equal(service.posts()[0]!.body, service.posts()[1]!.body);
    assert.deepEqual(s.view().sent.map((e) => e.status), [202]);
    assert.deepEqual(days(), {});
  });

  test('a limit reached: answered, not counted, and the periods are still to be counted', async () => {
    const s = made();
    s.told('home');
    service.answer = () => ({ status: 202, body: '{"ok":true,"counted":false}' });
    at('2026-12-24T00:00:00Z');
    await s.send();
    assert.equal(JSON.parse(readFileSync(files.statisticsState(), 'utf8')).last, null);
    assert.deepEqual(days(), {});
  });

  test('a home that cannot be written breaks nothing', () => {
    writeFileSync(join(process.env.OPEN_ARTIFACTS_HOME!, 'statistics'), 'a file where the folder goes');
    const s = made();
    s.used();
    s.created({ type: 'docs', builtin: true, agent: null });
    s.commented();
    assert.equal(terminalNotice({ interactive: true, agent: false, json: false, version: '0.35.0', say: () => undefined }), false);
  });

  test('the record keeps the last 100', () => {
    const s = made();
    s.told('home');
    writeFileSync(files.statisticsSent(), JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ at: '2026-12-01T00:00:00.000Z', url: 'x', body: `{"n":${i}}`, status: 202, answer: '' }))));
    s.installed('translate', '2.1.0', true);
    const { sent } = s.view();
    assert.equal(sent.length, 100);
    assert.match(sent[0]!.body, /translate/);
    assert.equal(sent.at(-1)!.body, '{"n":1}');
  });
});

describe('two daemons of one home', () => {
  test('a day is sent once, whoever sends it, and their counts add up', async () => {
    const [a, b] = [made(), made()];
    a.told('home');
    for (let i = 0; i < 3; i++) {
      a.created({ type: 'docs', builtin: true, agent: 'codex' });
      b.created({ type: 'docs', builtin: true, agent: 'codex' });
    }
    assert.equal(days()['2026-12-22']!.created.type.docs, 6);
    at('2026-12-23T09:00:00Z');
    a.used();
    at('2026-12-24T09:00:00Z');
    await Promise.all([a.send(), b.send(), a.send(), b.send()]);
    await a.send();
    await b.send();
    const sent = service.posts('/usage').map((p) => (JSON.parse(p.body) as { day: string }).day);
    assert.deepEqual([...sent].sort(), ['2026-12-22', '2026-12-23']);
  });

  test('one that ended while it sent is waited for a minute', async () => {
    const s = made();
    s.told('home');
    at('2026-12-24T00:00:00Z');
    s.used();
    // It said it is sending, then its process ended.
    writeFileSync(files.statisticsState(), JSON.stringify({ ...JSON.parse(readFileSync(files.statisticsState(), 'utf8')), sending: { by: '1.gone', at: now } }));
    assert.deepEqual(await s.send(), { wait: 5 * 60_000 });
    assert.equal(service.posts().length, 0);
    now += 60_000;
    assert.deepEqual(await s.send(), { wait: null });
    assert.equal(service.posts().length, 1);
  });

  test('counts of many processes at once are all there', async () => {
    made().told('home');
    const src = new URL('../src/statistics.ts', import.meta.url).href;
    const script = `const { Statistics } = await import(${JSON.stringify(src)});
      const s = new Statistics({ settings: () => ({}), version: '0.35.0', log: (l) => console.error(l), env: () => ({ OPEN_ARTIFACTS_STATISTICS_ENDPOINT: 'http://127.0.0.1:9' }), now: () => ${now} });
      for (let i = 0; i < 10; i++) s.commented();`;
    const run = (): Promise<string> =>
      new Promise((done, fail) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: process.env, stdio: ['ignore', 'ignore', 'pipe'] });
        let said = '';
        child.stderr.on('data', (c: Buffer) => (said += c.toString('utf8')));
        child.on('error', fail);
        child.on('close', () => done(said));
      });
    const said = await Promise.all([run(), run(), run()]);
    assert.ok(!said.join('').includes('not counted'), said.join(''));
    assert.equal(days()['2026-12-22']!.comments, 30);
  });

  test('a file another process holds is not waited for long', () => {
    const s = made();
    s.told('home');
    const lockless = Date.now();
    withFileLock(files.statisticsState(), () => {
      s.commented();
    });
    assert.ok(Date.now() - lockless < 5_000);
    assert.equal(days()['2026-12-22']!.comments, 1);
  });
});

describe('turning off', () => {
  test('deletes what was waiting at once, keeps the record, and the days before are never sent', async () => {
    const s = made();
    s.told('home');
    s.installed('translate', '2.1.0', true);
    await settled(() => s.view().sent[0]?.status === 202);
    s.commented();
    assert.ok(existsSync(files.statisticsDays()));
    settings = { statistics: false };
    s.settingChanged(null);
    assert.ok(!existsSync(files.statisticsDays()));
    assert.ok(!existsSync(installCountsFile()));
    assert.equal(s.view().sent.length, 1);
    assert.deepEqual(s.view().pending, []);
    s.commented();
    at('2026-12-26T00:00:00Z');
    await s.send();
    assert.equal(service.posts('/usage').length, 0);
    // On again: from here on, and the record is still there until it is cleared.
    settings = { statistics: true };
    s.settingChanged('settings');
    s.commented();
    assert.deepEqual(s.view().pending.map((p) => [p.day, p.comments]), [['2026-12-26', 1]]);
    s.clear();
    assert.deepEqual(s.view().sent, []);
  });

  test('by hand in settings.json, or by DO_NOT_TRACK at the next start: the same, at the next look', () => {
    for (const no of [() => (settings = { statistics: false }), () => (env = { ...env, DO_NOT_TRACK: '1' })]) {
      process.env.OPEN_ARTIFACTS_HOME = tempDir('open-artifacts-statistics-');
      settings = {};
      env = { OPEN_ARTIFACTS_STATISTICS_ENDPOINT: service.url };
      const s = made();
      s.told('home');
      assert.ok(existsSync(files.statisticsDays()));
      no();
      s.view();
      assert.ok(!existsSync(files.statisticsDays()));
    }
  });

  test('while a report is on its way: it is not put back, and no other one follows', async () => {
    const s = made();
    s.told('home');
    at('2026-12-23T01:00:00Z');
    s.used();
    at('2026-12-24T12:00:00Z');
    service.answer = () => {
      settings = { statistics: false };
      s.settingChanged(null);
      return null;
    };
    await s.send();
    assert.equal(service.posts('/usage').length, 1);
    assert.deepEqual(days(), {});
  });

  test('a computer that reported before does not count as a new one after off and on', async () => {
    const s = made();
    s.told('home');
    at('2026-12-24T00:00:00Z');
    await s.send();
    settings = { statistics: false };
    s.settingChanged(null);
    settings = { statistics: true };
    s.settingChanged('settings');
    s.used();
    assert.deepEqual(s.view().pending.map((p) => p.first), [[]]);
  });

  test('turned on by an agent with full access: the person was still not told', () => {
    settings = { statistics: true };
    const s = made();
    s.settingChanged(null);
    assert.equal(s.sending().reason, 'notice');
    s.settingChanged('terminal');
    assert.deepEqual(s.sending(), { on: true, reason: 'on' });
    assert.equal(s.view().notice!.where, 'terminal');
  });
});

describe('installs of official templates', () => {
  test('the exact body, once told, or when the dialog said so', async () => {
    const s = made();
    // Nobody was told and no dialog said so: `--yes` in an agent's session.
    s.installed('translate', '2.1.0', undefined);
    s.installed('translate', '2.1.0', false);
    assert.equal(s.view().installs, true);
    // The dialog said so: that install only, and still no report.
    s.installed('translate', '2.1.0', true);
    await settled(() => s.view().sent[0]?.status === 202);
    assert.deepEqual(service.asked.map((a) => [a.method, a.path, a.body]), [['POST', '/api/v1/stats/installs', '{"schema":1,"marketplace":"open-artifacts","template":"translate","version":"2.1.0"}']]);
    assert.equal(s.sending().reason, 'notice');
    // Told: every one, except where whoever asked said no.
    s.told('home');
    s.installed('book-cards', '1.0.0', undefined);
    s.installed('zebra', '1.0.0', false);
    await settled(() => service.posts('/installs').length === 2);
    assert.match(service.posts('/installs')[1]!.body, /book-cards/);
  });

  test('a failed one is in the record and is not tried again', async () => {
    const s = made();
    service.answer = () => null;
    s.installed('translate', '2.1.0', true);
    await settled(() => !!s.view().sent[0]?.answer);
    assert.equal(s.view().sent[0]!.status, null);
    s.told('home');
    at('2026-12-26T00:00:00Z');
    service.answer = () => ({ status: 202, body: '{"ok":true,"counted":true}' });
    await s.send();
    assert.equal(service.posts('/installs').length, 1);
  });
});

describe('the counts on the cards', () => {
  const counts = (installs: number): { status: number; body: string } => ({ status: 200, body: JSON.stringify({ schema: 1, marketplaces: { 'open-artifacts': { templates: { translate: { installs } } } } }) });
  const gets = (): number => service.asked.filter((a) => a.method === 'GET').length;

  test('asked for at most once an hour, kept on disk, and one more after an install that counted', async () => {
    const s = made();
    s.told('home');
    service.answer = (a) => (a.method === 'GET' ? counts(12) : { status: 202, body: '{"ok":true,"counted":true}' });
    assert.deepEqual(await s.installs(), { translate: 12 });
    assert.deepEqual(await s.installs(), { translate: 12 });
    assert.equal(gets(), 1);
    // Another process: the kept ones.
    assert.deepEqual(await made().installs(), { translate: 12 });
    assert.equal(gets(), 1);
    s.installed('translate', '2.1.0', true);
    await settled(() => s.kept()?.translate === 13);
    now += 61 * 60_000;
    service.answer = () => counts(20);
    assert.deepEqual(await s.installs(), { translate: 20 });
    assert.equal(gets(), 2);
  });

  test('unreachable: the kept ones, and not asked again for an hour', async () => {
    const s = made();
    s.told('home');
    service.answer = () => counts(12);
    await s.installs();
    now += 61 * 60_000;
    service.answer = () => ({ status: 503, body: 'down' });
    assert.deepEqual(await s.installs(), { translate: 12 });
    assert.deepEqual(await s.installs(), { translate: 12 });
    assert.equal(gets(), 2);
    process.env.OPEN_ARTIFACTS_HOME = tempDir('open-artifacts-statistics-');
    const fresh = made();
    fresh.told('home');
    assert.equal(await fresh.installs(), null);
  });

  test('slow: nothing waits longer than a second and a half, and the change is told when they come', async () => {
    let changes = 0;
    let release!: () => void;
    const gate = new Promise<void>((done) => (release = done));
    const s = made({
      changed: () => (changes += 1),
      fetcher: (async () => {
        await gate;
        return new Response(counts(7).body, { status: 200 });
      }) as typeof fetch,
    });
    settings = {};
    writeFileSync(join(process.env.OPEN_ARTIFACTS_HOME!, 'x'), '');
    mkdirSync(join(process.env.OPEN_ARTIFACTS_HOME!, 'statistics'), { recursive: true });
    writeFileSync(files.statisticsState(), JSON.stringify({ notice: { at: '2026-12-01T00:00:00.000Z', where: 'home' }, last: null, sending: null }));
    const started = Date.now();
    assert.equal(await s.installs(), null);
    const took = Date.now() - started;
    assert.ok(took >= 1_300 && took < 4_000, `${took} ms`);
    release();
    await settled(() => changes === 1);
    assert.deepEqual(s.kept(), { translate: 7 });
  });
});

describe('when it looks', () => {
  test('some minutes after the start, then after midnight UTC; an override only with a server of its own', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const s = made({ random: () => 0.5 });
    s.told('home');
    service.asked = [];
    at('2026-12-23T23:00:00Z');
    s.start();
    const tick = async (ms: number): Promise<void> => {
      for (let left = ms; left > 0; left -= 60_000) {
        now += Math.min(left, 60_000);
        t.mock.timers.tick(Math.min(left, 60_000));
        for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
      }
    };
    await tick(6 * 60_000);
    assert.equal(service.posts('/usage').length, 0);
    await tick(2 * 60_000);
    await settledImmediate(() => service.posts('/usage').length === 1);
    // Used after that look: it goes after the next midnight.
    s.used();
    await tick(52 * 60_000);
    assert.equal(service.posts('/usage').length, 1);
    await tick(20 * 60_000);
    await settledImmediate(() => service.posts('/usage').length === 2);
    s.close();
    s.used();
    await tick(26 * 60 * 60_000);
    assert.equal(service.posts('/usage').length, 2);
  });
  /** As {@link settled}, while the timers are the test's. */
  async function settledImmediate(check: () => boolean): Promise<void> {
    for (const until = Date.now() + 3000; !check(); await new Promise((done) => setImmediate(done))) if (Date.now() > until) throw new Error('timed out waiting');
  }
});

describe('the command line', () => {
  test('the notice is shown once, to a person at a terminal, and only there', () => {
    const kept = { statistics: process.env.OPEN_ARTIFACTS_STATISTICS, api: process.env.OPEN_ARTIFACTS_GITHUB_API, raw: process.env.OPEN_ARTIFACTS_GITHUB_RAW, ci: process.env.CI, dnt: process.env.DO_NOT_TRACK };
    const said: string[] = [];
    const show = (o: Partial<Parameters<typeof terminalNotice>[0]> = {}): boolean => terminalNotice({ interactive: true, agent: false, json: false, version: '0.35.0', say: (text) => said.push(text), ...o });
    try {
      // The tests' own environment is off.
      assert.equal(show(), false);
      for (const name of ['OPEN_ARTIFACTS_STATISTICS', 'OPEN_ARTIFACTS_GITHUB_API', 'OPEN_ARTIFACTS_GITHUB_RAW', 'CI', 'DO_NOT_TRACK']) delete process.env[name];
      assert.equal(show({ interactive: false }), false);
      assert.equal(show({ agent: true }), false);
      assert.equal(show({ json: true }), false);
      process.env.DO_NOT_TRACK = '1';
      assert.equal(show(), false);
      delete process.env.DO_NOT_TRACK;
      assert.deepEqual(said, []);
      assert.equal(show(), true);
      assert.equal(show(), false);
      assert.deepEqual(said, [STATISTICS_NOTICE]);
      const state = JSON.parse(readFileSync(files.statisticsState(), 'utf8')) as { notice: { where: string } };
      assert.equal(state.notice.where, 'terminal');
    } finally {
      const back = { OPEN_ARTIFACTS_STATISTICS: kept.statistics, OPEN_ARTIFACTS_GITHUB_API: kept.api, OPEN_ARTIFACTS_GITHUB_RAW: kept.raw, CI: kept.ci, DO_NOT_TRACK: kept.dnt };
      for (const [name, value] of Object.entries(back)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });

  test('an install says it is counted only when it is', () => {
    const s = made();
    const official = { marketplace: { name: 'open-artifacts', slug: 'translate', at: 'x', sourceText: '', official: true, verified: true }, replaces: null };
    const line = (o: Parameters<typeof installCounting>[0], asking: boolean, e = {}) => installCounting(o, s.view(), asking, e);
    // Not told yet: the question says it, so that install counts; with --yes nobody was shown it.
    assert.equal(line(official, true).counted, true);
    assert.match(line(official, true).line!, /adds one to this template's public count/);
    assert.deepEqual(line(official, false), { line: null });
    s.told('home');
    assert.equal(line(official, false).counted, undefined);
    assert.ok(line(official, false).line);
    // An update, another marketplace, a plain package.
    assert.deepEqual(line({ ...official, replaces: { version: '1.0.0', source: '', sha256: '' } }, true), { line: null });
    assert.deepEqual(line({ ...official, marketplace: { ...official.marketplace, official: false } }, true), { line: null });
    assert.deepEqual(line({ replaces: null }, true), { line: null });
    // This terminal's environment says no, whatever the daemon's does.
    assert.deepEqual(line(official, true, { DO_NOT_TRACK: '1' }), { line: null, counted: false });
    settings = { statistics: false };
    assert.deepEqual(line(official, true), { line: null });
  });

  test('statistics show: the state, the counts to be sent and the requests sent, word for word', async () => {
    const s = made();
    assert.match(statisticsText(s.view(), {}), /on, not started/);
    s.told('home');
    s.installed('translate', '2.1.0', true);
    await settled(() => s.view().sent[0]?.status === 202);
    const text = statisticsText(s.view(), {});
    assert.ok(text.includes(JSON.stringify(s.view().pending[0])));
    assert.ok(text.includes('{"schema":1,"marketplace":"open-artifacts","template":"translate","version":"2.1.0"}'));
    assert.match(text, /HTTP 202/);
    assert.match(statisticsText(s.view(), { DO_NOT_TRACK: '1' }), /not where Open Artifacts was started/);
    settings = { statistics: false };
    assert.match(statisticsText(s.view(), {}), /off: you turned it off/);
  });
});

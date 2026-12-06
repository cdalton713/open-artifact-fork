import type { CliOptions, CliResult } from '../src/service.ts';
/**
 * Agent plugins in the main process (`agent-apps.ts`), with the command line replaced: the list as the page is
 * sent it, one action at a time, every request checked against the last list, the questions asked before an action
 * (and the flags their yes adds), an action that comes back `needs_replace` or `daemon_in_use` asked about and run
 * again, results kept per app, the notice's count, the test-mode environment; the skill's places and copies, several
 * projects and Update All as a queue (a failure does not stop it; a copy the daemon runs from is asked about once).
 * Then the words: every code of the engine's has this app's words in both languages, with the same arguments.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { describe, it } from 'node:test';
import { AGENT_CODES, errorArgs } from '../src/agent-contract.ts';
import { AgentApps, agentsEnv, noticeDue, reportOf, skillUpdates, updatable, type AgentsAnswer, type AgentsReportView } from '../src/agent-apps.ts';
import { APP_WORDS } from '../renderer/src/words.ts';
import { APP } from './lib/env.ts';

const HOME = '/test-home';
const app = (id: string, title: string, state: string, actions: string[], notes: unknown[] = [], extra: Record<string, unknown> = {}) => ({
  id,
  title,
  method: actions[0] === 'guide' ? 'guide' : 'copy',
  app: { found: true, by: 'bundle', cli: null, bundle: `/Applications/${title}.app` },
  plugin: { state, version: state === 'absent' ? null : '0.24.0', path: state === 'absent' ? null : `${HOME}/.${id}/plugins/open-artifacts`, source: state === 'absent' ? null : 'managed', legacy: null },
  actions,
  notes,
  ...extra,
});
const LIST = {
  version: '0.25.0',
  node: { path: null, version: null, ok: false },
  apps: [
    app('cursor', 'Cursor', 'absent', ['install']),
    app('antigravity', 'Antigravity', 'outdated', ['update', 'uninstall']),
    app('dsh', 'DeepSeek Harness', 'absent', ['guide', 'prepare'], [{ code: 'guide-only', args: { title: 'DeepSeek Harness' } }]),
    app('codex', 'Codex', 'legacy', ['migrate', 'remove-legacy']),
    app('claude-code', 'Claude Code', 'absent', ['install'], [{ code: 'replaces-other-source', args: { path: '/elsewhere', source: 'git' } }]),
    app('grok', 'Grok', 'current', ['update', 'uninstall'], [{ code: 'daemon-in-use', args: { path: `${HOME}/.grok/plugins/open-artifacts` } }]),
    { id: '../bad', title: 'Bad' },
  ],
  skills: [
    { path: `${HOME}/.agents/skills/open-artifacts`, form: 'full', scope: 'global', version: '0.25.0', state: 'current', managed: true, display: '~/.agents/skills/open-artifacts', project: null, extra: 'x' },
    { path: `${HOME}/.claude/skills/open-artifacts`, form: 'full', scope: 'global', version: '0.24.0', state: 'outdated', managed: false, display: '~/.claude/skills/open-artifacts', project: null },
    {
      path: `${HOME}/work/ferry/.agents/skills/open-artifacts`,
      form: 'light',
      scope: 'project',
      version: '0.24.0',
      state: 'outdated',
      managed: true,
      display: '~/work/ferry/.agents/skills/open-artifacts',
      project: { dir: `${HOME}/work/ferry`, display: '~/work/ferry', subdir: '.agents/skills' },
    },
    { path: `${HOME}/.codex/skills/open-artifacts`, form: 'full', scope: 'global', version: '0.26.0', state: 'dev', managed: false, display: '~/.codex/skills/open-artifacts', project: null },
  ],
  skillTargets: [
    { id: 'default', dir: `${HOME}/.agents/skills`, label: '~/.agents/skills', display: '~/.agents/skills', title: null, skill: 0 },
    { id: 'cursor', dir: `${HOME}/.cursor/skills`, label: 'Cursor (~/.cursor/skills)', display: '~/.cursor/skills', title: 'Cursor', skill: null },
    { id: 'claude-code', dir: `${HOME}/.claude/skills`, label: 'Claude Code (~/.claude/skills)', display: '~/.claude/skills', title: 'Claude Code', skill: 1 },
  ],
  skillUpdates: 2,
  mcp: { json: '{"open-artifacts":{}}' },
};
const ok = (value: unknown): CliResult => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });

/** An AgentApps over a fake command line: `answer(args)` answers each run but the list's. */
function fake(answer: (args: string[]) => CliResult | Promise<CliResult> = () => ok({ ok: true, steps: [] }), list: unknown = LIST) {
  const calls: CliOptions[] = [];
  const shown: { reveal: string[]; copy: string[]; links: string[]; picks: string[] } = { reveal: [], copy: [], links: [], picks: [] };
  let folder: string | null = '/projects/ferry';
  let now = 1_000_000;
  const agents = new AgentApps({
    runtimeDir: '/runtime',
    profile: { home: '/test-oa-home', port: 4891 },
    env: { HOME },
    cli: async (options) => {
      calls.push(options);
      return options.args.join(' ') === 'agents list --json' ? ok(list) : answer(options.args);
    },
    pick: async (purpose) => {
      shown.picks.push(purpose);
      return folder;
    },
    reveal: (path) => !!shown.reveal.push(path),
    copy: (text) => !!shown.copy.push(text),
    openExternal: (url) => !!shown.links.push(url),
    now: () => now,
  });
  return {
    agents,
    calls,
    shown,
    /** The runs other than the list's. */
    actions: () => calls.filter((c) => c.args[1] !== 'list').map((c) => c.args.join(' ')),
    pickNext: (next: string | null) => (folder = next),
    later: (ms: number) => (now += ms),
  };
}
const confirmOf = (answer: AgentsAnswer) => {
  assert.equal(answer.kind, 'confirm', JSON.stringify(answer));
  if (answer.kind !== 'confirm') throw new Error('not a question');
  return answer.confirm;
};
const batchOf = (answer: AgentsAnswer) => {
  assert.equal(answer.kind, 'batch', JSON.stringify(answer));
  if (answer.kind !== 'batch') throw new Error('not a batch');
  return answer.results;
};
const resultOf = (answer: AgentsAnswer) => {
  assert.equal(answer.kind, 'done', JSON.stringify(answer));
  if (answer.kind !== 'done') throw new Error('not a result');
  return answer.result;
};

describe('Agent plugins, as the main process keeps them', () => {
  it('the list is picked field by field; a bad app is left out; the apps to update are counted', async () => {
    const { agents, calls } = fake();
    const view = await agents.open();
    assert.equal(calls[0].args.join(' '), 'agents list --json');
    assert.equal(calls[0].env?.HOME, HOME);
    const report = view.report as AgentsReportView;
    assert.deepEqual(
      report.apps.map((a) => a.id),
      ['cursor', 'antigravity', 'dsh', 'codex', 'claude-code', 'grok'],
    );
    assert.equal(JSON.stringify(report.skills).includes('extra'), false);
    assert.equal(view.generation, 1);
    // Outdated Antigravity and legacy Codex; not the guide app, whatever it says.
    assert.equal(view.updatable, 2);
    assert.equal(updatable(reportOf({ ...LIST, apps: [app('dsh', 'DSH', 'outdated', ['guide'])] })), 0);
    assert.equal(reportOf({ apps: 'no' }), null);
    // The outdated copies of the skill, global and project; never the link.
    assert.equal(view.skillUpdates, 2);
    assert.deepEqual(
      report.skillTargets.map((t) => [t.id, t.display, t.title, t.skill]),
      [
        ['default', '~/.agents/skills', null, 0],
        ['cursor', '~/.cursor/skills', 'Cursor', null],
        ['claude-code', '~/.claude/skills', 'Claude Code', 1],
      ],
    );
    assert.deepEqual(report.skills[2].project, { dir: `${HOME}/work/ferry`, display: '~/work/ferry', subdir: '.agents/skills' });
    // A copy that cannot be read leaves the folders naming the right ones.
    const holed = reportOf({ ...LIST, skills: [{ nope: 1 }, ...LIST.skills] });
    assert.deepEqual(
      holed?.skillTargets.map((t) => t.skill),
      [null, null, 0],
    );
    assert.equal(skillUpdates(holed), 2);
    assert.equal(skillUpdates(null), 0);
  });

  it('a list that cannot be read is said, and the one before is kept', async () => {
    let broken = false;
    const calls: string[] = [];
    const agents = new AgentApps({
      runtimeDir: '/runtime',
      profile: { home: '/h', port: 1 },
      cli: async ({ args }) => (calls.push(args.join(' ')), broken ? { code: 1, stdout: '', stderr: 'Error: nope\n' } : ok(LIST)),
    });
    await agents.open();
    broken = true;
    await agents.refresh();
    assert.equal(agents.view().failure, 'Error: nope');
    assert.equal(agents.view().report?.apps.length, 6);
    assert.equal(agents.view().generation, 1);
  });

  it('the window coming to the front reads the list again only once the section was opened, at most every 30 s', async () => {
    const { agents, calls, later } = fake();
    agents.focused();
    assert.equal(calls.length, 0);
    await agents.open();
    agents.focused();
    assert.equal(calls.length, 1);
    later(30_000);
    agents.focused();
    await agents.reading;
    assert.equal(calls.length, 2);
  });

  it('an action runs as the command line, keeps its result, and reads the list again', async () => {
    const { agents, calls, actions } = fake(() =>
      ok({ ok: true, app: app('cursor', 'Cursor', 'current', ['update', 'uninstall']), steps: [{ label: 'copy', command: null, code: 0, tail: 'x' }], next: [{ code: 'next-restart-app', args: { title: 'Cursor' } }] }),
    );
    await agents.open();
    const result = resultOf(await agents.do({ act: 'run', id: 'cursor', action: 'install' }));
    assert.deepEqual(actions(), ['agents install cursor --json']);
    assert.equal(calls.find((c) => c.args[1] === 'install')?.timeoutMs, 5 * 60_000);
    assert.equal(result.ok, true);
    assert.equal(result.subject, 'Cursor');
    assert.equal(result.version, '0.24.0');
    assert.deepEqual(result.next, [{ code: 'next-restart-app', args: { title: 'Cursor' } }]);
    assert.equal(calls.at(-1)?.args[1], 'list');
    assert.equal(agents.view().generation, 2);
    assert.equal(agents.view().last, result.id);
    assert.equal(agents.view().busy, null);
  });

  it('an error result keeps its code and English; a command line that printed no JSON keeps its last error line', async () => {
    let out: CliResult = { code: 1, stdout: JSON.stringify({ ok: false, error: { code: 'app-not-found', message: 'Cursor was not found.' }, steps: [{ label: 'cli', command: 'cursor --install', code: 2, tail: 'boom' }] }), stderr: '' };
    const { agents } = fake(() => out);
    await agents.open();
    const failed = resultOf(await agents.do({ act: 'run', id: 'cursor', action: 'install' }));
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.error, { code: 'app-not-found', message: 'Cursor was not found.' });
    assert.deepEqual(failed.steps, [{ label: 'cli', command: 'cursor --install', code: 2, tail: 'boom' }]);
    out = { code: 2, stdout: '', stderr: '\nError: unknown option --x\n    at main (cli.mjs:1:1)\n' };
    const died = resultOf(await agents.do({ act: 'run', id: 'cursor', action: 'install' }));
    assert.deepEqual(died.error, { code: null, message: 'Error: unknown option --x' });
    // One result per app: the newer one.
    assert.equal(agents.view().results.length, 1);
    assert.equal(agents.view().results[0].id, died.id);
  });

  it('every request is checked against the last list: unknown apps, actions not offered, stale copies, junk', async () => {
    const { agents, actions } = fake();
    await assert.rejects(agents.do({ act: 'run', id: 'cursor', action: 'install' }), { code: 'agents_unknown' });
    await agents.open();
    await assert.rejects(agents.do({ act: 'run', id: 'nope', action: 'install' }), { code: 'agents_unknown' });
    await assert.rejects(agents.do({ act: 'run', id: 'cursor', action: 'uninstall' }), { code: 'agents_not-offered' });
    await assert.rejects(agents.do({ act: 'run', id: 'cursor', action: 'install; rm -rf /' }), { code: 'agents_not-offered' });
    await assert.rejects(agents.do({ act: 'guide', id: 'cursor' }), { code: 'agents_not-offered' });
    await assert.rejects(agents.do({ act: 'skill', index: 0, generation: 0, action: 'update' }), { code: 'agents_stale' });
    await assert.rejects(agents.do({ act: 'skill', index: 5, generation: 1, action: 'update' }), { code: 'agents_unknown' });
    await assert.rejects(agents.do({ act: 'skill', index: 0, generation: 1, action: 'delete' }), { code: 'agents_not-offered' });
    // A link is never changed.
    await assert.rejects(agents.do({ act: 'skill', index: 3, generation: 1, action: 'update' }), { code: 'agents_not-offered' });
    await assert.rejects(agents.do({ act: 'skill', index: 3, generation: 1, action: 'remove' }), { code: 'agents_not-offered' });
    await assert.rejects(agents.do({ act: 'skill-update-all', generation: 0 }), { code: 'agents_stale' });
    await assert.rejects(agents.do({ act: 'skill-global', target: '/etc' }), { code: 'agents_unknown' });
    await assert.rejects(agents.do({ act: 'skill-project', full: true, subdir: '../..' }), { code: 'agents_unknown' });
    await assert.rejects(agents.do({ act: 'confirm', ticket: 'made-up' }), { code: 'agents_no-ticket' });
    await assert.rejects(agents.do({ act: 'reveal', what: 'app', id: 'cursor' }), { code: 'agents_no-path' });
    await assert.rejects(agents.do({ act: 'copy', what: 'step', result: 99, index: 0 }), { code: 'agents_no-path' });
    await assert.rejects(agents.do({ act: 'link', to: 'https://example.com' }), { code: 'agents_unknown' });
    await assert.rejects(agents.do({ act: 'exec', command: 'ls' }), { code: 'agents_unknown' });
    await assert.rejects(agents.do(null), { code: 'agents_unknown' });
    assert.deepEqual(actions(), []);
  });

  it('one action at a time', async () => {
    let release = () => {};
    const { agents, actions } = fake(() => new Promise<CliResult>((resolve) => (release = () => resolve(ok({ ok: true, steps: [] })))));
    await agents.open();
    const first = agents.do({ act: 'run', id: 'cursor', action: 'install' });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(agents.view().busy, { kind: 'app', id: 'cursor', action: 'install' });
    await assert.rejects(agents.do({ act: 'run', id: 'antigravity', action: 'update' }), { code: 'agents_busy' });
    await assert.rejects(agents.do({ act: 'skill-project', full: false, subdir: '.agents/skills' }), { code: 'agents_busy' });
    release();
    await first;
    assert.deepEqual(actions(), ['agents install cursor --json']);
  });

  it('uninstall, migrate and remove-legacy are asked first; only the ticket runs them', async () => {
    const { agents, actions } = fake();
    await agents.open();
    let ran = 0;
    for (const [id, action] of [
      ['antigravity', 'uninstall'],
      ['codex', 'migrate'],
      ['codex', 'remove-legacy'],
    ]) {
      const confirm = confirmOf(await agents.do({ act: 'run', id, action }));
      assert.deepEqual(
        confirm.reasons.map((r) => r.code),
        [action],
      );
      assert.equal(confirm.retry, false);
      assert.equal(actions().length, ran);
      resultOf(await agents.do({ act: 'confirm', ticket: confirm.ticket }));
      ran += 1;
      // A ticket is good once.
      await assert.rejects(agents.do({ act: 'confirm', ticket: confirm.ticket }), { code: 'agents_no-ticket' });
    }
    assert.deepEqual(actions(), ['agents uninstall antigravity --json', 'agents migrate codex --json', 'agents remove-legacy codex --json']);
    // A newer question puts away the one before.
    const a = confirmOf(await agents.do({ act: 'run', id: 'antigravity', action: 'uninstall' }));
    confirmOf(await agents.do({ act: 'run', id: 'codex', action: 'migrate' }));
    await assert.rejects(agents.do({ act: 'confirm', ticket: a.ticket }), { code: 'agents_no-ticket' });
  });

  it('an install from elsewhere is replaced only after a yes (--replace); a plugin the daemon runs from restarts it (--restart-daemon)', async () => {
    const { agents, actions } = fake();
    await agents.open();
    const replace = confirmOf(await agents.do({ act: 'run', id: 'claude-code', action: 'install' }));
    assert.deepEqual(replace.reasons, [{ code: 'replace', args: { title: 'Claude Code', path: '/elsewhere', source: 'git' } }]);
    resultOf(await agents.do({ act: 'confirm', ticket: replace.ticket }));
    const restart = confirmOf(await agents.do({ act: 'run', id: 'grok', action: 'uninstall' }));
    assert.deepEqual(
      restart.reasons.map((r) => r.code),
      ['uninstall', 'restart'],
    );
    assert.equal(restart.reasons[1].args.path, `${HOME}/.grok/plugins/open-artifacts`);
    resultOf(await agents.do({ act: 'confirm', ticket: restart.ticket }));
    assert.deepEqual(actions(), ['agents install claude-code --replace --json', 'agents uninstall grok --restart-daemon --json']);
  });

  it('an action that comes back needs_replace or daemon_in_use is asked about, then run again with the flag', async () => {
    const needs = AGENT_CODES.needs_replace.replace('{path}', '/opt/other');
    const inUse = AGENT_CODES.daemon_in_use.replace('{path}', '/dev/plugin');
    const { agents, actions } = fake((args) => {
      if (args.includes('--replace') && args.includes('--restart-daemon')) return ok({ ok: true, steps: [] });
      if (args.includes('--replace')) return { code: 1, stdout: JSON.stringify({ ok: false, error: { code: 'daemon_in_use', message: inUse } }), stderr: '' };
      return { code: 1, stdout: JSON.stringify({ ok: false, error: { code: 'needs_replace', message: needs } }), stderr: '' };
    });
    await agents.open();
    const first = confirmOf(await agents.do({ act: 'run', id: 'cursor', action: 'install' }));
    assert.equal(first.retry, true);
    assert.deepEqual(first.reasons, [{ code: 'replace', args: { title: 'Cursor', path: '/opt/other' } }]);
    const second = confirmOf(await agents.do({ act: 'confirm', ticket: first.ticket }));
    assert.deepEqual(second.reasons, [{ code: 'restart', args: { path: '/dev/plugin' } }]);
    const done = resultOf(await agents.do({ act: 'confirm', ticket: second.ticket }));
    assert.equal(done.ok, true);
    assert.deepEqual(actions(), ['agents install cursor --json', 'agents install cursor --replace --json', 'agents install cursor --replace --restart-daemon --json']);
    // No result was kept for the runs that asked.
    assert.equal(agents.view().results.length, 1);
  });

  it('a guide app opens its steps; a step is copied and shown by its place; prepare is an action', async () => {
    const { agents, shown, actions } = fake((args) =>
      args[1] === 'guide'
        ? ok({ app: 'dsh', steps: [{ code: 'guide-dsh-open', args: {}, command: 'dsh plugins add x' }, { code: 'guide-dsh-folder', args: { path: '/p' }, path: '/p' }, { junk: 1 }] })
        : ok({ ok: true, steps: [] }),
    );
    await agents.open();
    const answer = await agents.do({ act: 'run', id: 'dsh', action: 'guide' });
    assert.equal(answer.kind, 'guide');
    if (answer.kind === 'guide') assert.equal(answer.guide.steps.length, 2);
    await agents.do({ act: 'copy', what: 'guide', id: 'dsh', index: 0 });
    await agents.do({ act: 'reveal', what: 'guide', id: 'dsh', index: 1 });
    await assert.rejects(agents.do({ act: 'copy', what: 'guide', id: 'dsh', index: 1 }), { code: 'agents_no-path' });
    assert.deepEqual(shown.copy, ['dsh plugins add x']);
    assert.deepEqual(shown.reveal, ['/p']);
    resultOf(await agents.do({ act: 'run', id: 'dsh', action: 'prepare' }));
    assert.deepEqual(actions(), ['agents guide dsh --json', 'agents prepare dsh --json']);
  });

  it('the skill: a global copy in a listed folder or one picked; a project copy in the folder picked; update and remove', async () => {
    const { agents, actions, shown, pickNext } = fake();
    await agents.open();
    resultOf(await agents.do({ act: 'skill-global', target: 'default' }));
    resultOf(await agents.do({ act: 'skill-global', target: 'cursor' }));
    pickNext('/picked/skills');
    resultOf(await agents.do({ act: 'skill-global', target: 'other' }));
    pickNext('/projects/ferry');
    assert.equal(batchOf(await agents.do({ act: 'skill-project', full: false, subdir: '.agents/skills' })).length, 1);
    assert.equal(batchOf(await agents.do({ act: 'skill-project', full: true, subdir: '.claude/skills' })).length, 1);
    pickNext(null);
    assert.deepEqual(await agents.do({ act: 'skill-project', full: false, subdir: '.agents/skills' }), { kind: 'cancelled' });
    const generation = agents.view().generation;
    resultOf(await agents.do({ act: 'skill', index: 0, generation: agents.view().generation, action: 'update' }));
    const remove = confirmOf(await agents.do({ act: 'skill', index: 0, generation: agents.view().generation, action: 'remove' }));
    assert.deepEqual(remove.reasons, [{ code: 'remove-skill', args: { path: `${HOME}/.agents/skills/open-artifacts` } }]);
    resultOf(await agents.do({ act: 'confirm', ticket: remove.ticket }));
    assert.ok(agents.view().generation > generation);
    assert.deepEqual(shown.picks, ['global', 'project', 'project', 'project']);
    assert.deepEqual(actions(), [
      'agents skill install --global --json',
      `agents skill install --global --dir ${HOME}/.cursor/skills --json`,
      'agents skill install --global --dir /picked/skills --json',
      'agents skill install --project /projects/ferry --json',
      'agents skill install --project /projects/ferry --subdir .claude/skills --full --json',
      `agents skill update ${HOME}/.agents/skills/open-artifacts --json`,
      `agents skill remove ${HOME}/.agents/skills/open-artifacts --json`,
    ]);
    await agents.do({ act: 'copy', what: 'mcp' });
    await agents.do({ act: 'reveal', what: 'skill', index: 0, generation: agents.view().generation });
    assert.deepEqual(shown.copy, ['{"open-artifacts":{}}']);
    assert.deepEqual(shown.reveal, [`${HOME}/.agents/skills/open-artifacts`]);
  });

  it('Add Projects: several folders in turn, one command line at a time; one failing does not stop the rest', async () => {
    const busy: unknown[] = [];
    // Folders in HOME as this system writes them (`D:\test-home\broken` on Windows), said as `~/…`.
    const home = resolve(HOME);
    const broken = join(home, 'broken');
    const b = join(home, 'b');
    const said = (project: string) => project.replace(home, '~').split(sep).join('/');
    const install = (project: string) => ok({ ok: true, steps: [], next: [{ code: 'install-global-first', args: { path: `${HOME}/.agents/skills/open-artifacts` } }], skill: { ...LIST.skills[2], path: `${project}/.claude/skills/open-artifacts`, version: '0.25.0', state: 'current', display: said(project), project: { dir: project, display: said(project), subdir: '.claude/skills' } } });
    const picked: string[] = [];
    const calls: string[] = [];
    let agents: AgentApps;
    agents = new AgentApps({
      runtimeDir: '/runtime',
      profile: { home: '/h', port: 1 },
      env: { HOME: home },
      cli: async ({ args }) => {
        if (args[1] === 'list') return ok(LIST);
        calls.push(args.join(' '));
        busy.push(agents.view().busy);
        const project = args[args.indexOf('--project') + 1];
        if (project === broken) return { code: 1, stdout: JSON.stringify({ ok: false, error: { code: 'copy_failed', message: 'Copying the plugin folder failed.' }, steps: [] }), stderr: '' };
        if (project === '/p/crash') throw new Error('spawn failed');
        return install(project);
      },
      pick: async () => assert.fail('one folder is not asked for'),
      pickMany: async (purpose) => (picked.push(purpose), ['/p/a', broken, '/p/a', '/p/crash', b]),
    });
    await agents.open();
    const results = batchOf(await agents.do({ act: 'skill-project', full: false, subdir: '.claude/skills' }));
    assert.deepEqual(picked, ['project']);
    assert.deepEqual(calls, [
      'agents skill install --project /p/a --subdir .claude/skills --json',
      `agents skill install --project ${broken} --subdir .claude/skills --json`,
      'agents skill install --project /p/crash --subdir .claude/skills --json',
      `agents skill install --project ${b} --subdir .claude/skills --json`,
    ]);
    assert.deepEqual(busy, ['/p/a', broken, '/p/crash', b].map((path) => ({ kind: 'skill-install', action: 'project', path })));
    assert.deepEqual(
      results.map((r) => [r.subject, r.ok, r.error?.code ?? null]),
      [
        ['/p/a', true, null],
        // A folder with no copy to show is said as `~/…` too.
        ['~/broken', false, 'copy_failed'],
        ['/p/crash', false, null],
        ['~/b', true, null],
      ],
    );
    assert.equal(results[2].error?.message, 'spawn failed');
    const view = agents.view();
    assert.deepEqual(view.batch, { kind: 'projects', results: results.map((r) => r.id) });
    assert.equal(view.last, results.at(-1)?.id);
    assert.equal(view.busy, null);
    assert.equal(view.queue, null);
    // One result per folder; the list was read again once, at the end.
    assert.equal(view.results.length, 4);
    assert.equal(view.generation, 2);
    // Nothing picked: nothing runs.
    const none = new AgentApps({ runtimeDir: '/r', profile: { home: '/h', port: 1 }, cli: async () => ok(LIST), pickMany: async () => [] });
    await none.open();
    assert.deepEqual(await none.do({ act: 'skill-project', full: true, subdir: '.agents/skills' }), { kind: 'cancelled' });
  });

  it('the queue says how far it is while it runs', async () => {
    const seen: unknown[] = [];
    let agents: AgentApps;
    agents = new AgentApps({
      runtimeDir: '/runtime',
      profile: { home: '/h', port: 1 },
      cli: async ({ args }) => (args[1] === 'list' ? ok(LIST) : (seen.push(agents.view().queue), ok({ ok: true, steps: [] }))),
      pickMany: async () => ['/p/a', '/p/b'],
    });
    await agents.open();
    batchOf(await agents.do({ act: 'skill-project', full: false, subdir: '.agents/skills' }));
    assert.deepEqual(seen, [
      { kind: 'projects', done: 0, total: 2 },
      { kind: 'projects', done: 1, total: 2 },
    ]);
  });

  it('Update All updates every older copy in turn (never the link); one the daemon runs from is asked about once, then run again', async () => {
    const inUse = AGENT_CODES.daemon_in_use.replace('{path}', `${HOME}/.claude/skills/open-artifacts`);
    const { agents, actions } = fake((args) =>
      args.includes(`${HOME}/.claude/skills/open-artifacts`) && !args.includes('--restart-daemon')
        ? { code: 1, stdout: JSON.stringify({ ok: false, error: { code: 'daemon_in_use', message: inUse } }), stderr: '' }
        : ok({ ok: true, steps: [], skill: { ...LIST.skills[1], path: args[3], state: 'current', version: '0.25.0' } }),
    );
    await agents.open();
    const confirm = confirmOf(await agents.do({ act: 'skill-update-all', generation: agents.view().generation }));
    assert.equal(confirm.retry, true);
    assert.deepEqual(confirm.subject, { kind: 'skills', count: 1, action: 'update' });
    assert.deepEqual(confirm.reasons, [{ code: 'restart', args: { path: `${HOME}/.claude/skills/open-artifacts` } }]);
    // The one that worked is kept already.
    assert.equal(agents.view().batch?.results.length, 1);
    const results = batchOf(await agents.do({ act: 'confirm', ticket: confirm.ticket }));
    assert.deepEqual(
      results.map((r) => [r.action, r.ok]),
      [
        ['skill-update', true],
        ['skill-update', true],
      ],
    );
    assert.deepEqual(agents.view().batch?.results, results.map((r) => r.id));
    assert.deepEqual(actions(), [
      `agents skill update ${HOME}/.claude/skills/open-artifacts --json`,
      `agents skill update ${HOME}/work/ferry/.agents/skills/open-artifacts --json`,
      `agents skill update ${HOME}/.claude/skills/open-artifacts --restart-daemon --json`,
    ]);
    // Nothing older: nothing to run.
    const current = fake(() => ok({ ok: true, steps: [] }), { ...LIST, skills: [LIST.skills[0]], skillTargets: [] });
    await current.agents.open();
    assert.equal(current.agents.view().skillUpdates, 0);
    await assert.rejects(current.agents.do({ act: 'skill-update-all', generation: 1 }), { code: 'agents_not-offered' });
  });

  it('closing the app stops a queue after the run under way', async () => {
    let agents: AgentApps;
    const ran: string[] = [];
    agents = new AgentApps({
      runtimeDir: '/runtime',
      profile: { home: '/h', port: 1 },
      cli: async ({ args }) => {
        if (args[1] === 'list') return ok(LIST);
        ran.push(args[4]);
        agents.close();
        return ok({ ok: true, steps: [] });
      },
      pickMany: async () => ['/p/a', '/p/b', '/p/c'],
    });
    await agents.open();
    batchOf(await agents.do({ act: 'skill-project', full: false, subdir: '.agents/skills' }));
    assert.deepEqual(ran, ['/p/a']);
  });

  it("a step's command is copied by the result's id; links go to the plugin's page and Node's", async () => {
    const { agents, shown } = fake(() => ({ code: 1, stdout: JSON.stringify({ ok: false, error: { code: 'x', message: 'm' }, steps: [{ label: 'cli', command: 'cursor --install-extension x', code: 1, tail: '' }] }), stderr: '' }));
    await agents.open();
    const result = resultOf(await agents.do({ act: 'run', id: 'cursor', action: 'install' }));
    await agents.do({ act: 'copy', what: 'step', result: result.id, index: 0 });
    await agents.do({ act: 'link', to: 'app', id: 'cursor' });
    await agents.do({ act: 'link', to: 'node' });
    assert.deepEqual(shown.copy, ['cursor --install-extension x']);
    assert.deepEqual(shown.links, ['https://github.com/openartifactsai/open-artifacts/tree/main/plugins/cursor', 'https://nodejs.org/en/download']);
  });

  it('closing stops a run under way and sends nothing more', async () => {
    let signal: AbortSignal | undefined;
    const changes: number[] = [];
    const agents = new AgentApps({
      runtimeDir: '/runtime',
      profile: { home: '/h', port: 1 },
      cli: (options) =>
        new Promise((resolve) => {
          signal = options.signal;
          options.signal?.addEventListener('abort', () => resolve({ code: 1, stdout: '', stderr: 'aborted' }));
        }),
      onChange: (view) => changes.push(view.generation),
    });
    const reading = agents.refresh();
    const before = changes.length;
    agents.close();
    await reading;
    assert.equal(signal?.aborted, true);
    assert.equal(changes.length, before);
  });

  it('the notice: on the first run of a new version, when an app has a plugin to update or migrate', () => {
    const report = reportOf(LIST);
    assert.equal(noticeDue('0.24.0', '0.25.0', report), 2);
    assert.equal(noticeDue('', '0.25.0', report), 2);
    assert.equal(noticeDue('0.25.0', '0.25.0', report), 0);
    assert.equal(noticeDue('0.24.0', '0.25.0', null), 0);
    assert.equal(noticeDue('0.24.0', '0.25.0', reportOf({ ...LIST, apps: [app('cursor', 'Cursor', 'current', ['update'])] })), 0);
  });

  it("test mode never looks at this computer's apps or login shell, unless a test names its own folders", () => {
    assert.deepEqual(agentsEnv({ HOME: '/h' }, false), { HOME: '/h' });
    assert.deepEqual(agentsEnv({ HOME: '/h' }, true), { HOME: '/h', OPEN_ARTIFACTS_AGENTS_APP_DIRS: '', OPEN_ARTIFACTS_AGENTS_BIN_DIRS: '', OPEN_ARTIFACTS_AGENTS_LOGIN_SHELL: 'off' });
    assert.equal(agentsEnv({ OPEN_ARTIFACTS_AGENTS_APP_DIRS: '/fake', OPEN_ARTIFACTS_AGENTS_LOGIN_SHELL: 'on' }, true).OPEN_ARTIFACTS_AGENTS_APP_DIRS, '/fake');
    assert.equal(agentsEnv({ OPEN_ARTIFACTS_AGENTS_LOGIN_SHELL: 'on' }, true).OPEN_ARTIFACTS_AGENTS_LOGIN_SHELL, 'off');
  });

  it("an error's arguments are read back from the engine's English", () => {
    assert.deepEqual(errorArgs(AGENT_CODES.needs_replace, `${AGENT_CODES.needs_replace.replace('{path}', '/a b/c.d')} Fix: something`), { path: '/a b/c.d' });
    assert.equal(errorArgs(AGENT_CODES.needs_replace, 'Something else'), null);
    assert.deepEqual(errorArgs('No {thing} here.', 'No [x](y) here.'), { thing: '[x](y)' });
  });
});

describe('Agent plugins: the words', () => {
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  it("every code of the engine's has words in both languages, with the English's arguments", () => {
    const missing: string[] = [];
    for (const [code, english] of Object.entries(AGENT_CODES)) {
      for (const [lang, words] of Object.entries(APP_WORDS)) {
        const own: string | undefined = (words as Record<string, string>)[`agents.code.${code}`];
        if (own === undefined) missing.push(`${lang}: ${code}`);
        else assert.deepEqual(placeholders(own), placeholders(english), `${lang}: ${code}`);
      }
    }
    assert.deepEqual(missing, []);
  });

  it('every word the page, the menu and the notice name is there in both languages, with the same arguments', () => {
    const source = ['renderer/src/AgentApps.tsx', 'renderer/src/Sidebar.tsx', 'src/main.ts', 'src/menu.ts'].map((file) => readFileSync(join(APP, file), 'utf8')).join('\n');
    const keys = new Set([...source.matchAll(/\bt\('((?:agents|menu\.agents|nav\.agents)[\w.-]*)'/g)].map((m) => m[1]));
    for (const action of ['install', 'update', 'uninstall', 'migrate', 'repair', 'remove-legacy', 'prepare']) keys.add(`agents.action.${action}`);
    for (const code of ['uninstall', 'migrate', 'remove-legacy', 'remove-skill', 'replace', 'restart']) {
      keys.add(`agents.confirm.title.${code}`);
      keys.add(`agents.confirm.yes.${code}`);
      keys.add(`agents.confirm.${code}`);
    }
    for (const code of ['replace', 'restart']) keys.add(`agents.confirm.${code}Unknown`);
    keys.add('agents.confirm.replaceCopy');
    keys.add('agents.code.replaces-other-source.copy');
    for (const code of ['unknown', 'not-offered', 'stale', 'busy', 'no-path', 'no-ticket']) keys.add(`agents.error.agents_${code}`);
    for (const word of ['full', 'light']) keys.add(`agents.skill.${word}`);
    for (const kind of ['projects', 'update-all']) keys.add(`agents.batch.${kind}`);
    for (const key of ['nav.agents', 'menu.agents']) assert.ok(keys.has(key), key);
    assert.ok(keys.size > 60, String(keys.size));
    const zh = APP_WORDS.zh as Record<string, string>;
    const en = APP_WORDS.en as Record<string, string>;
    const missing = [...keys].filter((key) => !Object.hasOwn(zh, key) || !Object.hasOwn(en, key));
    assert.deepEqual(missing, []);
    for (const key of Object.keys(en).filter((k) => k.startsWith('agents.'))) assert.deepEqual(placeholders(zh[key] ?? ''), placeholders(en[key]), key);
  });
});

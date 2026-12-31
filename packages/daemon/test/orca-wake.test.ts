/**
 * Waking an idle agent in an Orca terminal (`orca-wake.ts`), with a fake Orca and a fake clock: one `worktree ps` a
 * read for every waiting session, a fixed line typed only into an agent that is `done` and has been for a moment, at
 * most once for the messages since the last line, never into one that is working or at a prompt; the session is
 * forgotten when its inbox is empty, it left Orca, or after a day. Which sessions it takes, and which line each gets.
 * An agent in an Orca chat instead of a terminal is woken the same way, through Orca's command for chats. What the Orca
 * plugin says of a session it attached (its terminal, the person's switch and line) decides where nothing else is known.
 */

import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { OrcaSettings, SessionRef } from '@openartifactsai/protocol';
import type { HostRunResult } from '../src/host-starters.ts';
import { ORCA_CONTEXT_ENV, orcaPaneKey, orcaPlace, orcaPlaceFrom, sameOrcaPlace } from '../src/orca-cli.ts';
import { chatRowOf, DEFAULT_WAKE_LINE, orcaAppOf, OrcaWaker, ORCA_WAKE_TIMING, rowOf, toolLine, wakeLine, wakeLineOf, type OrcaAgentRow, type OrcaApp } from '../src/orca-wake.ts';
import { sessionKeyOf } from '../src/store.ts';

const workspace = tempDir('open-artifacts-orca-wake-ws-');
const PANE_A = 'tab-a:0f1e2d3c-4b5a-4968-8776-655443322110';
const PANE_B = '7d0b6a63-4e9e-4b44-9a3e-2b5c0a1d9e8f:1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const CHAT = '3540ecf3-47c3-4876-b825-81bf5d6b3595';
const OTHER_CHAT = '9b1d6c02-5e7f-4d38-a1c4-60f2e8b7d915';
const START = 1_700_000_000_000;

const ok = (result: unknown): HostRunResult => ({ ok: true, stdout: JSON.stringify({ ok: true, result }) });
const refused = (code: string, message: string): HostRunResult => ({ ok: false, stdout: JSON.stringify({ ok: false, error: { code, message } }), stderr: '', message: 'Command failed' });

const codex = (session = 'thread-1'): SessionRef => ({ harness: 'codex', session, workspace });

/** A waker over a fake Orca (its agents: `rows`) and a fake clock, and what it ran and said. */
function setup(options: { settings?: OrcaSettings; screen?: boolean; env?: NodeJS.ProcessEnv; program?: string | null } = {}) {
  let now = START;
  const timers = new Set<{ at: number; fn: () => void }>();
  const runs: Array<{ command: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number; at: number }> = [];
  const lines: string[] = [];
  const panes = new Map<string, string | null>([
    ['thread-1', PANE_A],
    ['thread-2', PANE_B],
    ['claude-1', PANE_A],
  ]);
  /** The sessions in an Orca chat. */
  const chats = new Map<string, string>([['chat-1', CHAT]]);
  /** What the Orca plugin says, of the sessions it attached. */
  const apps = new Map<string, OrcaApp>();
  const waiting = new Map<string, number>();
  const settings: OrcaSettings = options.settings ?? { wakeIdleAgents: 'on' };
  const orca = {
    rows: [] as OrcaAgentRow[],
    /** What `worktree ps` answers instead of {@link rows}, when it gives an answer. */
    ps: null as ((args: string[]) => HostRunResult | null) | null,
    send: ok({ send: { accepted: true } }) as HostRunResult,
    /** What happens while Orca takes a line. */
    sending: null as ((args: string[]) => void) | null,
  };
  const env: NodeJS.ProcessEnv = options.env ?? { PATH: '/usr/bin:/bin', ORCA_USER_DATA_PATH: '/srv/orca-data' };
  const waker = new OrcaWaker({
    settings: () => settings,
    placeOf: (target) => {
      const chat = chats.get(String(target.session));
      const pane = target.harness === 'orca' ? orcaPaneKey(target.session) : (panes.get(String(target.session)) ?? null);
      return pane ? { pane } : chat ? { chat } : null;
    },
    app: (target) => apps.get(String(target.session)) ?? null,
    waiting: (target) => waiting.get(sessionKeyOf(target)!) ?? 0,
    ...(options.program !== undefined ? { program: () => options.program! } : options.env ? {} : { program: () => '/opt/orca' }),
    run: async (command, args, opts) => {
      runs.push({ command, args, ...opts, at: now });
      if (args[0] === 'worktree') return orca.ps?.(args) ?? ok({ worktrees: [{ path: workspace, agents: structuredClone(orca.rows) }], totalCount: 1, truncated: false });
      orca.sending?.(args);
      return orca.send;
    },
    env,
    screen: () => options.screen ?? false,
    now: () => now,
    setTimer: (fn, ms) => {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return timer;
    },
    clearTimer: (timer) => void timers.delete(timer as { at: number; fn: () => void }),
    log: (line) => lines.push(line),
  });
  /** Moves the clock on by `ms`, running each read that falls due. */
  const advance = async (ms: number): Promise<void> => {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.delete(due);
      now = Math.max(now, due.at);
      due.fn();
      await waker.flush();
    }
    now = end;
  };
  /** A wake for `target` (`artifactId`) lands in its inbox, and the waker is asked to take it. */
  const wake = (target: SessionRef, artifactId = 'art_board'): boolean => {
    const key = sessionKeyOf(target)!;
    waiting.set(key, (waiting.get(key) ?? 0) + 1);
    const claimed = waker.claims(target);
    if (claimed) waker.add(target, { artifactId });
    return claimed;
  };
  const row = (fields: Partial<OrcaAgentRow> = {}): OrcaAgentRow => ({ paneKey: PANE_A, address: 'term_1', state: 'done', hasLivePty: true, agentWait: null, stateStartedAt: now - 60_000, ...fields });
  return {
    waker,
    runs,
    lines,
    panes,
    waiting,
    settings,
    orca,
    advance,
    wake,
    row,
    timers,
    now: () => now,
    ps: () => runs.filter((r) => r.args[0] === 'worktree'),
    sends: () => runs.filter((r) => r.args[0] === 'terminal'),
    chatSends: () => runs.filter((r) => r.args[0] === 'agent'),
    chats,
    apps,
  };
}

test('orca wake: an agent done for a while gets the line once, in its own terminal, through Orca run without the terminal\'s variables', async () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', ORCA_USER_DATA_PATH: '/srv/orca-data', OPEN_ARTIFACTS_ORCA: '/opt/orca' };
  for (const name of ORCA_CONTEXT_ENV) env[name] = `stale-${name}`;
  const t = setup({ env });
  t.orca.rows = [t.row()];
  assert.equal(t.wake(codex()), true);
  await t.advance(ORCA_WAKE_TIMING.firstMs - 1);
  assert.equal(t.runs.length, 0, 'nothing before the first read');
  await t.advance(1);
  assert.deepEqual(
    t.runs.map((r) => r.args),
    [
      ['worktree', 'ps', '--json', '--agent-wait', '--limit', '10000'],
      ['terminal', 'send', '--terminal', 'term_1', '--text', DEFAULT_WAKE_LINE, '--enter', '--json'],
    ],
  );
  for (const r of t.runs) {
    assert.equal(r.command, '/opt/orca');
    assert.equal(r.cwd, workspace);
    for (const name of ORCA_CONTEXT_ENV) assert.equal(r.env?.[name], undefined, `${name} is left out`);
    assert.equal(r.env?.ORCA_USER_DATA_PATH, '/srv/orca-data', 'which Orca is kept');
  }
  assert.ok(t.lines.includes('orca wake: typed the wake line for codex:thread-1'), t.lines.join('\n'));
  // The messages still wait (the hook has not taken them yet): no second line for them.
  await t.advance(10 * 60_000);
  assert.equal(t.sends().length, 1);
  assert.ok(t.ps().length > 1, 'it keeps reading while they wait');
  // A new message: one more line.
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.sends().length, 2);
});

test('orca wake: a working agent gets nothing; once it is done, and has been for a moment, one line', async () => {
  const t = setup();
  t.orca.rows = [t.row({ state: 'working', stateStartedAt: t.now() })];
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.ps().length, 1);
  assert.equal(t.sends().length, 0);
  // Done just now, as Orca says: the next read (3 s on) finds it settled.
  t.orca.rows = [t.row({ state: 'done', stateStartedAt: t.now() })];
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.sends().length, 1);

  // An Orca that gives no stateStartedAt: settled by when the waker first saw it done.
  const u = setup();
  u.orca.rows = [u.row({ state: 'working', stateStartedAt: undefined })];
  u.wake(codex());
  await u.advance(ORCA_WAKE_TIMING.firstMs);
  u.orca.rows = [u.row({ state: 'done', stateStartedAt: undefined })];
  await u.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(u.sends().length, 0, 'first seen done now');
  await u.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(u.sends().length, 1);
});

test('orca wake: an agent blocked, waiting, at a prompt Orca sees, with no live terminal, no address or no row gets nothing', async () => {
  for (const fields of [
    { state: 'blocked' },
    { state: 'waiting' },
    { agentWait: { source: 'prompt-text', reason: 'permission' } },
    { agentWait: { source: 'hook' } },
    { hasLivePty: false },
    { address: undefined },
    { address: '--text' },
    { paneKey: 'tab-z:00000000-0000-4000-8000-000000000000' },
  ] as Array<Partial<OrcaAgentRow>>) {
    const t = setup();
    t.orca.rows = [t.row(fields)];
    t.wake(codex());
    await t.advance(5 * 60_000);
    assert.equal(t.sends().length, 0, JSON.stringify(fields));
    assert.equal(t.waker.pending.size, 1, 'it keeps waiting');
  }
});

test('orca wake: a session that took its messages is forgotten, and nothing is typed or read again', async () => {
  const t = setup();
  t.orca.rows = [t.row()];
  t.wake(codex());
  t.waiting.clear();
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.runs.length, 0);
  assert.equal(t.waker.pending.size, 0);
  assert.ok(t.lines.includes('orca wake: codex:thread-1 took its messages'), t.lines.join('\n'));
  assert.equal(t.timers.size, 0, 'no more reads');
});

// Issue #244: the inbox was looked at only before `worktree ps` ran, so an agent whose hook took the last message while
// Orca answered still got a line, and a turn with nothing to handle.
test('orca wake: a session that takes its messages while Orca answers gets no line; the others in the same read do', async () => {
  const t = setup();
  const [first, second] = [codex('chat-1'), codex('chat-2')];
  t.chats.set('chat-2', OTHER_CHAT);
  t.orca.rows = [chatRow({ agentType: 'codex' }), chatRow({ agentType: 'codex', paneKey: `structured-agent-session-${OTHER_CHAT}:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f`, address: `orca_session_id:${OTHER_CHAT}`, orcaSessionId: OTHER_CHAT })];
  t.wake(first);
  t.wake(second);
  t.orca.ps = () => {
    t.waiting.delete(sessionKeyOf(first)!);
    return null;
  };
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.ps().length, 1);
  assert.deepEqual(t.chatSends().map((r) => r.args[3]), [`orca_session_id:${OTHER_CHAT}`]);
  assert.deepEqual([...t.waker.pending.keys()], [sessionKeyOf(second)], 'the one that took them is forgotten');
  assert.ok(t.lines.includes('orca wake: codex:chat-1 took its messages'), t.lines.join('\n'));
  // A message after that: it is woken again.
  t.orca.ps = null;
  t.wake(first);
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.deepEqual(t.chatSends().map((r) => r.args[3]), [`orca_session_id:${OTHER_CHAT}`, `orca_session_id:${CHAT}`]);
});

test('orca wake: a session that takes its messages while the line before its own goes gets none', async () => {
  const t = setup();
  t.orca.rows = [t.row(), t.row({ paneKey: PANE_B, address: 'term_2' })];
  t.wake(codex('thread-1'));
  t.wake(codex('thread-2'));
  t.orca.sending = () => void t.waiting.delete(sessionKeyOf(codex('thread-2'))!);
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.deepEqual(t.sends().map((r) => r.args[3]), ['term_1']);
  assert.deepEqual([...t.waker.pending.keys()], [sessionKeyOf(codex('thread-1'))]);
});

test('orca wake: a session that left Orca (its hook named no pane) is forgotten', async () => {
  const t = setup();
  t.orca.rows = [t.row({ state: 'working' })];
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  t.panes.set('thread-1', null);
  await t.advance(ORCA_WAKE_TIMING.maxMs);
  assert.equal(t.waker.pending.size, 0);
  assert.equal(t.sends().length, 0);
});

test('orca wake: a session whose agent never goes idle is forgotten after 24 hours', async () => {
  const t = setup();
  t.orca.rows = [t.row({ state: 'working' })];
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.forgetMs - 60_000);
  assert.equal(t.waker.pending.size, 1);
  await t.advance(2 * 60_000);
  assert.equal(t.waker.pending.size, 0);
  assert.ok(t.lines.some((l) => l.includes('waited 24 hours')));
  assert.equal(t.sends().length, 0);
});

test('orca wake: several waiting sessions share one worktree ps a read; each idle one gets its own line', async () => {
  const t = setup();
  t.orca.rows = [t.row({ state: 'working' }), t.row({ paneKey: PANE_B, address: 'term_2', state: 'working' })];
  t.wake(codex('thread-1'));
  t.wake(codex('thread-2'), 'art_other');
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.ps().length, 1);
  t.orca.rows = [t.row(), t.row({ paneKey: PANE_B, address: 'term_2' })];
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.ps().length, 2);
  assert.deepEqual(
    t.sends().map((r) => r.args[3]),
    ['term_1', 'term_2'],
  );
});

test('orca wake: the pace is 3 seconds, then slower while nothing changes, up to 30 seconds; a new message brings it back', async () => {
  const t = setup();
  t.orca.rows = [t.row({ state: 'working' })];
  t.wake(codex());
  await t.advance(3 * 60_000);
  const times = t.ps().map((r) => r.at);
  assert.equal(times[0]! - START, ORCA_WAKE_TIMING.firstMs);
  assert.deepEqual(
    times.slice(1, 7).map((at, i) => at - times[i]!),
    [3_000, 6_000, 12_000, 24_000, 30_000, 30_000],
  );
  // A new message: the next read is 3 s later, not up to 30.
  const reads = t.ps().length;
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.ps().length, reads + 1);
  // Something changed (the agent went on to another state): the read that sees it is followed 3 s later.
  await t.advance(2 * 60_000);
  const seen = t.ps().length;
  t.orca.rows = [t.row({ state: 'blocked' })];
  await t.advance(60_000);
  const after = t.ps().map((r) => r.at);
  assert.equal(after[seen + 1]! - after[seen]!, ORCA_WAKE_TIMING.firstMs);
  assert.equal(after[seen + 2]! - after[seen + 1]!, 2 * ORCA_WAKE_TIMING.firstMs);
});

test('orca wake: Orca refusing the line (accepted: false, an error) is not a line typed; after three refusals it stops for these messages', async () => {
  const t = setup();
  t.orca.rows = [t.row()];
  t.orca.send = { ok: false, stdout: JSON.stringify({ ok: true, result: { send: { accepted: false } } }), stderr: '', message: 'Command failed' };
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.sends().length, 1);
  assert.ok(!t.lines.some((l) => l.startsWith('orca wake: typed')), t.lines.join('\n'));
  assert.ok(t.lines.some((l) => l.includes('Orca did not take the wake line for codex:thread-1')), t.lines.join('\n'));
  t.orca.send = refused('runtime_unavailable', 'Orca could not verify prompt-delivery support, so no input was sent.');
  await t.advance(10 * 60_000);
  assert.equal(t.sends().length, 3, 'tried again, three times in all');
  assert.ok(t.lines.some((l) => l.includes('no input was sent') && l.includes('not tried again')), t.lines.join('\n'));
  // A message after that: tried again.
  t.orca.send = ok({ send: { accepted: true } });
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.sends().length, 4);
  assert.ok(t.lines.includes('orca wake: typed the wake line for codex:thread-1'));
});

test('orca wake: worktree ps failing is logged and read again later; an Orca without --agent-wait is asked without it', async () => {
  const t = setup();
  t.orca.ps = () => refused('runtime_unavailable', 'Orca is not running');
  t.orca.rows = [t.row()];
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.ok(t.lines.includes('orca wake: orca worktree ps: Orca is not running'), t.lines.join('\n'));
  assert.equal(t.sends().length, 0);
  t.orca.ps = null;
  await t.advance(ORCA_WAKE_TIMING.maxMs);
  assert.equal(t.sends().length, 1);

  const u = setup();
  u.orca.rows = [u.row({ agentWait: undefined })];
  u.orca.ps = (args) => (args.includes('--agent-wait') ? refused('invalid_argument', 'Unknown flag: --agent-wait') : null);
  u.wake(codex());
  await u.advance(ORCA_WAKE_TIMING.firstMs);
  assert.deepEqual(
    u.ps().map((r) => r.args),
    [
      ['worktree', 'ps', '--json', '--agent-wait', '--limit', '10000'],
      ['worktree', 'ps', '--json', '--limit', '10000'],
    ],
  );
  assert.equal(u.sends().length, 1);
  u.wake(codex());
  await u.advance(ORCA_WAKE_TIMING.firstMs);
  assert.deepEqual(u.ps().at(-1)!.args, ['worktree', 'ps', '--json', '--limit', '10000'], 'not asked with it again');
});

test('orca wake: which sessions it takes', () => {
  const t = setup();
  assert.equal(t.waker.claims(codex()), true);
  assert.equal(t.waker.claims({ harness: 'cursor', session: 'thread-1', workspace }), true);
  assert.equal(t.waker.claims({ harness: 'claude-code', session: 'claude-1', workspace }), false, "Claude Code's own monitor wakes it");
  assert.equal(t.waker.claims(codex('not-in-orca')), false, 'no pane');
  assert.equal(t.waker.claims({ harness: 'codex', session: 'thread-1', workspace: null }), false, 'no folder');
  assert.equal(t.waker.claims({ harness: 'orca', session: PANE_B, workspace }), true, "an orca session's id is its pane");
  assert.equal(t.waker.claims({ harness: 'orca', session: 'pane-1', workspace }), false, 'not a pane key');

  // auto (the default): only on a computer without a screen.
  for (const settings of [{}, { wakeIdleAgents: 'auto' as const }]) {
    assert.equal(setup({ settings, screen: true }).waker.claims(codex()), false);
    assert.equal(setup({ settings, screen: false }).waker.claims(codex()), true);
  }
  const screened = setup({ settings: {}, screen: true });
  screened.waker.claims(codex());
  assert.ok(screened.lines.some((l) => l.includes('has a screen')), screened.lines.join('\n'));
  assert.equal(setup({ settings: { wakeIdleAgents: 'on' }, screen: true }).waker.claims(codex()), true);
  assert.equal(setup({ settings: { wakeIdleAgents: 'off' }, screen: false }).waker.claims(codex()), false);

  // OPEN_ARTIFACTS_ORCA=off: no Orca command line, nothing claimed.
  const off = setup({ env: { PATH: '/usr/bin:/bin', OPEN_ARTIFACTS_ORCA: 'off' } });
  assert.equal(off.waker.claims(codex()), false);
  assert.ok(off.lines.some((l) => l.includes("Orca's command line was not found")), off.lines.join('\n'));
  assert.equal(setup({ program: null }).waker.claims(codex()), false);
});

test('orca wake: turned off while a session waits, it is forgotten at the next read', async () => {
  const t = setup();
  t.orca.rows = [t.row({ state: 'working' })];
  t.wake(codex());
  t.settings.wakeIdleAgents = 'off';
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.waker.pending.size, 0);
  assert.equal(t.runs.length, 0);
});

test('orca wake: an orca session gets the line that names the tool call; a hooked one the person\'s line, when it is one', async () => {
  const t = setup();
  t.orca.rows = [t.row({ paneKey: PANE_B, address: 'term_2' })];
  const orcaSession: SessionRef = { harness: 'orca', session: PANE_B, workspace };
  t.wake(orcaSession, 'art_one');
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.sends().at(-1)!.args[5], toolLine('art_one'));
  assert.match(toolLine('art_one'), /ArtifactComments \{action: "read", url: "open-artifacts:\/\/artifact\/art_one"\}/);
  // Messages about two artifacts: a wait hands them all over.
  t.wake(orcaSession, 'art_one');
  t.wake(orcaSession, 'art_two');
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.sends().at(-1)!.args[5], toolLine(null));
  assert.match(toolLine(null), /ArtifactComments \{action: "wait"\}/);

  const custom = setup({ settings: { wakeIdleAgents: 'on', wakeLine: '  Check the board, please.  ' } });
  custom.orca.rows = [custom.row()];
  custom.wake({ harness: 'cursor', session: 'thread-1', workspace });
  await custom.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(custom.sends()[0]!.args[5], 'Check the board, please.');

  for (const bad of ['two\nlines', 'tab\there', 'x'.repeat(201), '--enter', '   ', 'line break']) {
    const t2 = setup({ settings: { wakeIdleAgents: 'on', wakeLine: bad } });
    t2.orca.rows = [t2.row()];
    t2.wake(codex());
    await t2.advance(ORCA_WAKE_TIMING.firstMs);
    assert.equal(t2.sends()[0]!.args[5], DEFAULT_WAKE_LINE, JSON.stringify(bad));
  }
  assert.equal(wakeLineOf('x'.repeat(200)), 'x'.repeat(200));
  assert.equal(wakeLine(undefined), DEFAULT_WAKE_LINE);
  assert.equal(toolLine('bad id!'), toolLine(null), 'never page text');
});

test('orca wake: pane keys are what Orca makes; a row is found by its pane key, or by its leaf after the pane moved', () => {
  for (const good of [PANE_A, PANE_B, 'tab-1:42']) assert.equal(orcaPaneKey(good), good, good);
  for (const bad of ['', 'pane-1', 'a:b:c', ':0f1e2d3c-4b5a-4968-8776-655443322110', '-x:0f1e2d3c-4b5a-4968-8776-655443322110', 'tab a:42', `${'t'.repeat(190)}:0f1e2d3c-4b5a-4968-8776-655443322110`, 'tab:42\n', 42, null]) {
    assert.equal(orcaPaneKey(bad), null, JSON.stringify(bad));
  }
  const moved = 'tab-new:0f1e2d3c-4b5a-4968-8776-655443322110';
  const rows: OrcaAgentRow[] = [{ paneKey: 'tab-x:1' }, { paneKey: moved }];
  assert.equal(rowOf(rows, PANE_A)?.paneKey, moved);
  assert.equal(rowOf(rows, 'tab-y:1'), null, 'a numeric pane is matched only exactly');
  assert.equal(rowOf(rows, 'tab-x:1')?.paneKey, 'tab-x:1');
});

/** The row Orca gives the chat {@link CHAT}. */
const chatRow = (fields: Partial<OrcaAgentRow> = {}): OrcaAgentRow => ({
  paneKey: `structured-agent-session-${CHAT}:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f`,
  address: `orca_session_id:${CHAT}`,
  orcaSessionId: CHAT,
  agentType: 'antigravity',
  state: 'done',
  stateStartedAt: START - 60_000,
  ...fields,
});
const inChat: SessionRef = { harness: 'antigravity', session: 'chat-1', workspace };

test('orca wake: an idle chat gets the line through the chat command, once, and not as the chat that started the daemon', async () => {
  const env: NodeJS.ProcessEnv = { PATH: '/usr/bin:/bin', ORCA_USER_DATA_PATH: '/srv/orca-data', OPEN_ARTIFACTS_ORCA: '/opt/orca' };
  for (const name of ORCA_CONTEXT_ENV) env[name] = `stale-${name}`;
  const t = setup({ env });
  t.orca.send = ok({ status: 'accepted', receipt: { kind: 'chat', orcaSessionId: CHAT, delivery: 'admitted_submitted' } });
  t.orca.rows = [t.row(), chatRow()];
  assert.equal(t.wake(inChat), true);
  await t.advance(10 * 60_000);
  assert.deepEqual(
    t.chatSends().map((r) => r.args),
    [['agent', 'send', '--id', `orca_session_id:${CHAT}`, '--text', DEFAULT_WAKE_LINE, '--json']],
  );
  assert.equal(t.sends().length, 0, 'nothing is typed into a terminal');
  assert.equal(t.chatSends()[0]!.cwd, workspace);
  for (const name of ['ORCA_AGENT_SESSION_ID', 'ORCA_STRUCTURED_SESSION', 'ORCA_BOT_TOOLS_TOKEN', 'ORCA_PANE_KEY']) assert.equal(t.chatSends()[0]!.env?.[name], undefined, name);
  assert.equal(t.chatSends()[0]!.env?.ORCA_USER_DATA_PATH, '/srv/orca-data');
  assert.ok(t.lines.includes('orca wake: sent the wake line for antigravity:chat-1'), t.lines.join('\n'));
});

test('orca wake: a chat that works, asks or waits, that another agent has now, or that Orca does not list gets nothing', async () => {
  for (const rows of [
    [chatRow({ state: 'working' })],
    [chatRow({ state: 'blocked' })],
    [chatRow({ state: 'waiting' })],
    [chatRow({ agentType: 'codex' })],
    [chatRow({ paneKey: 'structured-agent-session-other-chat:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', address: 'orca_session_id:other-chat', orcaSessionId: 'other-chat' })],
    [],
  ]) {
    const t = setup();
    t.orca.rows = rows;
    t.wake(inChat);
    await t.advance(5 * 60_000);
    assert.equal(t.chatSends().length + t.sends().length, 0, JSON.stringify(rows));
  }
});

test('orca wake: a chat is found by its id, by its pane when it has an address of its own, or by the conversation it had before it was cleared', () => {
  const other = chatRow({ paneKey: 'structured-agent-session-aaaaaaaa:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', address: 'orca_session_id:aaaaaaaa', orcaSessionId: 'aaaaaaaa' });
  const own = chatRow();
  assert.equal(chatRowOf([other, own], CHAT), own);
  const started = chatRow({ address: 'worker_7' });
  assert.equal(chatRowOf([other, started], CHAT), started);
  const cleared = chatRow({ paneKey: 'structured-agent-session-bbbbbbbb:1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', address: 'orca_session_id:bbbbbbbb' });
  assert.equal(chatRowOf([other, cleared], CHAT), cleared);
  assert.equal(chatRowOf([cleared, own], CHAT), own, 'the chat itself first');
  assert.equal(chatRowOf([other], CHAT), null);
});

test('orca wake: an Orca that cannot send to chats is asked three times, says why in the log, and is left alone', async () => {
  const t = setup();
  t.orca.rows = [chatRow()];
  t.orca.send = refused('incompatible_runtime', "This Orca host doesn't have `orca agent send` yet. Update Orca on this computer. Nothing was sent.");
  t.wake(inChat);
  await t.advance(10 * 60_000);
  assert.equal(t.chatSends().length, 3);
  assert.ok(t.lines.some((l) => l.includes('Update Orca on this computer') && l.includes('not tried again')), t.lines.join('\n'));
});

test('orca wake: which chats it takes: by the setting and what wakes the harness, and with auto also at a screen', () => {
  assert.equal(setup().waker.claims(inChat), true);
  assert.equal(setup({ settings: { wakeIdleAgents: 'off' } }).waker.claims(inChat), false);
  for (const settings of [{}, { wakeIdleAgents: 'auto' as const }]) {
    for (const screen of [true, false]) assert.equal(setup({ settings, screen }).waker.claims(inChat), true, `${JSON.stringify(settings)}, screen ${screen}`);
  }
  const t = setup();
  t.chats.set('claude-2', CHAT);
  assert.equal(t.waker.claims({ harness: 'claude-code', session: 'claude-2', workspace }), false);
});

test('orca wake: with auto at a screen, an idle chat gets the line; one whose conversation goes on in a terminal no plugin speaks for is left alone', async () => {
  const t = setup({ settings: {}, screen: true });
  t.orca.send = ok({ status: 'accepted' });
  t.orca.rows = [chatRow({ state: 'working' })];
  assert.equal(t.wake(inChat), true);
  await t.advance(60_000);
  assert.equal(t.chatSends().length, 0, 'not while it works');
  t.orca.rows = [chatRow()];
  await t.advance(60_000);
  assert.equal(t.chatSends().length, 1);

  const moved = setup({ settings: {}, screen: true });
  moved.orca.rows = [chatRow({ state: 'working' })];
  assert.equal(moved.wake(inChat), true);
  await moved.advance(10_000);
  moved.chats.delete('chat-1');
  moved.panes.set('chat-1', PANE_A);
  moved.orca.rows = [moved.row({ agentType: 'antigravity' })];
  await moved.advance(60_000);
  assert.equal(moved.chatSends().length + moved.sends().length, 0);
  assert.equal(moved.waker.pending.size, 0);
});

test('orca wake: a session the Orca plugin attached is woken with auto at a screen, in the terminal it names, whether or not a hook did', async () => {
  const t = setup({ settings: {}, screen: true });
  assert.equal(t.waker.claims(codex()), false, 'a terminal at a screen, with no plugin');
  t.apps.set('thread-1', { wake: true, terminal: 'term_7' });
  t.apps.set('thread-9', { wake: true, terminal: 'term_9' });
  t.orca.rows = [t.row({ address: 'term_7', paneKey: PANE_B }), t.row({ address: 'term_9', paneKey: 'other' })];
  assert.equal(t.wake(codex()), true);
  assert.equal(t.wake(codex('thread-9')), true, 'no hook of it named a pane');
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.deepEqual(t.sends().map((r) => r.args[3]), ['term_7', 'term_9']);

  // The terminal it named is not there: where the hooks say it is.
  const moved = setup({ settings: {}, screen: true });
  moved.apps.set('thread-1', { wake: true, terminal: 'term_gone' });
  moved.orca.rows = [moved.row()];
  moved.wake(codex());
  await moved.advance(ORCA_WAKE_TIMING.firstMs);
  assert.deepEqual(moved.sends().map((r) => r.args[3]), ['term_1']);
});

test('orca wake: the switch in Orca off is off, in a chat too; the line set there goes before the setting; Claude Code stays with its own plugin', async () => {
  const t = setup({ settings: { wakeIdleAgents: 'on', wakeLine: 'From the settings.' } });
  for (const session of ['thread-1', 'chat-1']) t.apps.set(session, { wake: false });
  assert.equal(t.waker.claims(codex()), false);
  assert.equal(t.waker.claims(inChat), false);
  t.apps.set('thread-1', { wake: true, terminal: 'term_1', line: 'From Orca.' });
  t.apps.set('claude-1', { wake: true, terminal: 'term_1' });
  assert.equal(t.waker.claims({ harness: 'claude-code', session: 'claude-1', workspace }), false);
  t.settings.wakeIdleAgents = 'off';
  assert.equal(t.waker.claims(codex()), false, 'off here is off, whatever the plugin says');
  t.settings.wakeIdleAgents = 'on';
  t.orca.rows = [t.row()];
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.firstMs);
  assert.equal(t.sends()[0]!.args[5], 'From Orca.');
});

test('orca wake: the plugin says the agent is idle: read at once, and again when it says so later', async () => {
  const t = setup({ settings: {}, screen: true });
  t.apps.set('thread-1', { wake: true, terminal: 'term_1', idle: true });
  t.orca.rows = [t.row()];
  t.wake(codex());
  await t.advance(ORCA_WAKE_TIMING.soonMs);
  assert.equal(t.sends().length, 1);

  const busy = setup({ settings: {}, screen: true });
  busy.apps.set('thread-1', { wake: true, terminal: 'term_1', idle: false });
  busy.orca.rows = [busy.row({ state: 'working' })];
  busy.wake(codex());
  await busy.advance(60_000);
  assert.equal(busy.sends().length, 0);
  busy.orca.rows = [busy.row({ stateStartedAt: busy.now() })];
  busy.waker.idle(codex());
  await busy.advance(ORCA_WAKE_TIMING.settleMs + ORCA_WAKE_TIMING.soonMs);
  assert.equal(busy.sends().length, 1, 'not half a minute later');
  busy.waker.idle(codex());
  await busy.advance(60_000);
  assert.equal(busy.sends().length, 1, 'one line for these messages');
});

test('orca wake: attached with messages waiting: one line; attached again: none', async () => {
  const t = setup({ settings: {}, screen: true });
  t.apps.set('thread-1', { wake: true, terminal: 'term_1', idle: true });
  t.orca.rows = [t.row()];
  t.waker.attached(codex(), []);
  assert.equal(t.waker.pending.size, 0, 'nothing waits');
  t.waiting.set(sessionKeyOf(codex())!, 2);
  t.waker.attached(codex(), ['art_a', 'art_b']);
  await t.advance(10_000);
  assert.equal(t.sends().length, 1);
  t.waker.attached(codex(), ['art_a', 'art_b']);
  await t.advance(60_000);
  assert.equal(t.sends().length, 1);
});

test('orca wake: asked by the person: sent whatever the switches say, and never to an agent that is not idle', async () => {
  const t = setup({ settings: { wakeIdleAgents: 'off' }, screen: true });
  t.apps.set('thread-1', { wake: false, terminal: 'term_1' });
  t.orca.rows = [t.row()];
  assert.deepEqual(await t.waker.wakeNow(codex()), { ok: false, reason: 'empty' });
  assert.equal(t.runs.length, 0);
  t.waiting.set(sessionKeyOf(codex())!, 1);
  for (const [fields, reason] of [
    [{ state: 'working' }, 'working'],
    [{ state: 'blocked' }, 'blocked'],
    [{ state: 'waiting' }, 'waiting'],
    [{ agentWait: { kind: 'permission' } }, 'waiting'],
    [{ address: 'term_2', paneKey: PANE_B }, 'gone'],
    [{ agentType: 'cursor' }, 'gone'],
  ] as Array<[Partial<OrcaAgentRow>, string]>) {
    t.orca.rows = [t.row(fields)];
    assert.deepEqual(await t.waker.wakeNow(codex()), { ok: false, reason }, JSON.stringify(fields));
  }
  assert.equal(t.sends().length, 0);
  t.orca.rows = [t.row({ stateStartedAt: t.now() })];
  assert.deepEqual(await t.waker.wakeNow(codex()), { ok: true }, 'no settling: the person sees it idle');
  assert.deepEqual(t.sends().map((r) => r.args), [['terminal', 'send', '--terminal', 'term_1', '--text', DEFAULT_WAKE_LINE, '--enter', '--json']]);
  t.orca.send = refused('terminal_not_writable', 'no');
  assert.deepEqual(await t.waker.wakeNow(codex()), { ok: false, reason: 'refused' });
  t.orca.ps = () => refused('runtime_unavailable', 'Orca is not running');
  assert.deepEqual(await t.waker.wakeNow(codex()), { ok: false, reason: 'unavailable' });

  // Claude Code too: nothing else is asked twice for the same messages by itself.
  const own = setup({ settings: {}, screen: true });
  own.apps.set('thread-1', { wake: true, terminal: 'term_1' });
  own.orca.rows = [own.row({ state: 'working' })];
  own.wake(codex());
  await own.advance(ORCA_WAKE_TIMING.firstMs);
  own.orca.rows = [own.row()];
  assert.deepEqual(await own.waker.wakeNow(codex()), { ok: true });
  await own.advance(60_000);
  assert.equal(own.sends().length, 1, 'the line the person asked for was the one for these messages');
});

test('orca wake: asked by the person: an agent that takes its messages while Orca answers gets no line, whatever it does by then', async () => {
  for (const state of ['done', 'working']) {
    const t = setup();
    t.orca.rows = [t.row({ state })];
    t.waiting.set(sessionKeyOf(codex())!, 1);
    t.orca.ps = () => {
      t.waiting.clear();
      return null;
    };
    assert.deepEqual(await t.waker.wakeNow(codex()), { ok: false, reason: 'empty' }, state);
    assert.equal(t.ps().length, 1);
    assert.equal(t.sends().length, 0);
  }
});

test("orca wake: the plugin's command line is used when none is found, never when it is turned off", () => {
  const cli = process.execPath;
  const env: NodeJS.ProcessEnv = { PATH: '/nowhere', HOME: '/nowhere' };
  const t = setup({ settings: {}, screen: true, program: null, env });
  t.apps.set('thread-1', { wake: true, terminal: 'term_1' });
  assert.equal(t.waker.claims(codex()), false);
  t.apps.set('thread-1', { wake: true, terminal: 'term_1', cli: '/nowhere/orca' });
  assert.equal(t.waker.claims(codex()), false, 'not there');
  t.apps.set('thread-1', { wake: true, terminal: 'term_1', cli });
  assert.equal(t.waker.claims(codex()), true);
  env.OPEN_ARTIFACTS_ORCA = 'off';
  assert.equal(t.waker.claims(codex()), false);
});

test('orca app: what an adapter says, less what is not well formed', () => {
  assert.equal(orcaAppOf(undefined), null);
  assert.equal(orcaAppOf('yes'), null);
  assert.deepEqual(orcaAppOf({}), { wake: false });
  assert.deepEqual(orcaAppOf({ wake: 'yes', terminal: '--help', line: 'one\ntwo', cli: 'orca' }), { wake: false });
  assert.deepEqual(orcaAppOf({ wake: true, terminal: 'term_1', line: 'Handle them.', cli: '/opt/orca', idle: true }), { wake: true, terminal: 'term_1', line: 'Handle them.', cli: '/opt/orca' });
});

test('orca place: the pane of a terminal or the id of a chat, as Orca gives them to the agent; anything else is none', () => {
  assert.deepEqual(orcaPlaceFrom({ ORCA_PANE_KEY: PANE_A }), { pane: PANE_A });
  assert.deepEqual(orcaPlaceFrom({ ORCA_STRUCTURED_SESSION: '1', ORCA_AGENT_SESSION_ID: CHAT }), { chat: CHAT });
  assert.deepEqual(orcaPlaceFrom({ ORCA_AGENT_SESSION_ID: 'antigravity_3540ecf3_47c3_4876_b825_81bf5d6b3595' }), { chat: 'antigravity_3540ecf3_47c3_4876_b825_81bf5d6b3595' });
  assert.deepEqual(orcaPlaceFrom({ ORCA_PANE_KEY: PANE_A, ORCA_AGENT_SESSION_ID: CHAT }), { pane: PANE_A });
  assert.equal(orcaPlaceFrom({}), null);
  for (const odd of ['', 'short', `-${CHAT}`, `${CHAT}\n`, `${CHAT} --now`, 'x'.repeat(129), `orca_session_id:${CHAT}`]) assert.equal(orcaPlaceFrom({ ORCA_AGENT_SESSION_ID: odd }), null, JSON.stringify(odd));
  for (const odd of [null, undefined, 'x', [], { pane: 7 }, { chat: { id: CHAT } }]) assert.equal(orcaPlace(odd), null, JSON.stringify(odd));
  assert.equal(sameOrcaPlace({ chat: CHAT }, { chat: CHAT }), true);
  assert.equal(sameOrcaPlace({ chat: CHAT }, { chat: 'another-chat' }), false);
  assert.equal(sameOrcaPlace({ pane: PANE_A }, { chat: CHAT }), false);
  assert.equal(sameOrcaPlace({ chat: CHAT }, { pane: PANE_A }), false);
});

test('orca wake: stop forgets everything and reads no more', async () => {
  const t = setup();
  t.orca.rows = [t.row({ state: 'working' })];
  t.wake(codex());
  t.waker.stop();
  await t.advance(ORCA_WAKE_TIMING.maxMs);
  assert.equal(t.runs.length, 0);
  assert.equal(t.waker.claims(codex()), false);
});

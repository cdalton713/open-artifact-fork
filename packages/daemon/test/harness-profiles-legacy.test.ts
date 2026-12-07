/**
 * The plugins installed before Open Artifact was renamed Open Artifacts (0.22 and earlier) keep their names
 * (`open-artifact`, `dsh-open-artifact`, `/open-artifact`, `mcp__…open-artifact…__Artifact`) until people switch. The
 * daemon tells their sessions apart by what did not change: the harness name each plugin passes (`--harness <name>`,
 * `hello`), the session variable and the markers. A profile's `plugin` and command names say what the current plugin
 * is called; nothing matches on them. These tests pin the first to what 0.22 shipped, and check that a 0.22 adapter
 * reporting its old names still gets its own command.
 */

import { TEST_HOME } from './helpers.ts';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { harnessProfile, profiledHarnesses, saveAdapterProfile } from '../src/harness-profiles.ts';
import { commandOf, capsOf, harnessSkillOptions } from '../src/harness-skill.ts';

beforeEach(() => rmSync(join(TEST_HOME, 'harnesses'), { recursive: true, force: true }));

/** What the 0.22 profiles said a session of each harness is known by (`harness` is the `--harness` its MCP entry passes). */
const V022: Record<string, { sessionEnv?: string; markers?: string[]; harness?: string; entry: string }> = {
  antigravity: { sessionEnv: 'ANTIGRAVITY_CONVERSATION_ID', markers: ['ANTIGRAVITY_AGENT', 'ANTIGRAVITY_CONVERSATION_ID'], harness: 'antigravity', entry: 'mcp' },
  chatgpt: { entry: 'mcp' },
  'claude-code': { sessionEnv: 'CLAUDE_CODE_SESSION_ID', markers: ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID'], harness: 'claude-code', entry: 'mcp' },
  codex: { sessionEnv: 'CODEX_THREAD_ID', markers: ['CODEX_THREAD_ID'], harness: 'codex', entry: 'mcp' },
  copilot: { harness: 'copilot', entry: 'mcp' },
  cursor: { harness: 'cursor', entry: 'mcp' },
  devin: { harness: 'devin', entry: 'mcp' },
  dsh: { entry: 'harness-api' },
  grok: { sessionEnv: 'GROK_SESSION_ID', markers: ['GROK_AGENT', 'GROK_SESSION_ID'], harness: 'grok', entry: 'mcp' },
  hermes: { sessionEnv: 'HERMES_SESSION_KEY', markers: ['HERMES_AGENT', 'HERMES_SESSION_KEY'], entry: 'harness-api' },
  omp: { sessionEnv: 'OMP_BASH_SESSION', markers: ['OMP_BASH_SESSION'], entry: 'harness-api' },
  orca: { harness: 'orca', entry: 'mcp' },
  pi: { sessionEnv: 'PI_SESSION_ID', markers: ['PI_CODING_AGENT', 'PI_SESSION_ID'], entry: 'harness-api' },
  zcode: { harness: 'zcode', entry: 'mcp' },
};

test('every harness of 0.22 still has its profile, known by the same name, session variable and markers', () => {
  const shipped = profiledHarnesses();
  for (const [name, was] of Object.entries(V022)) {
    assert.ok(shipped.includes(name), `${name} has a profile`);
    const profile = harnessProfile(name);
    assert.equal(profile.source, 'shipped', name);
    assert.equal(profile.entry, was.entry, name);
    assert.equal(profile.sessionEnv, was.sessionEnv, name);
    assert.deepEqual(profile.markers, was.markers, name);
    const args = profile.mcp?.args ?? [];
    assert.equal(args.includes('--harness') ? args[args.indexOf('--harness') + 1] : undefined, was.harness, name);
  }
});

test('a 0.22 adapter that reports its old names keeps them: its command is the one its plugin registered', () => {
  // What dsh-open-artifact 0.22 says in hello: its package name and /open-artifact.
  const reported = { title: 'DeepSeek Harness', plugin: 'dsh-open-artifact', commands: ['open-artifact'], caps: { commands: { names: ['open-artifact'] } } };
  assert.equal(saveAdapterProfile('dsh', reported).saved, true);
  const profile = harnessProfile('dsh');
  assert.equal(profile.plugin, 'dsh-open-artifact');
  assert.equal(commandOf(profile, capsOf(profile)), 'open-artifact');
  assert.equal(harnessSkillOptions('dsh').command, 'open-artifact');
  // Its hello caps alone are enough too (a 0.22 MCP client without a profile).
  rmSync(join(TEST_HOME, 'harnesses'), { recursive: true, force: true });
  assert.equal(harnessSkillOptions('claude-code', { commands: { names: ['open-artifact'] } }).command, 'open-artifact');
  // And the plugin of this release says the new one.
  assert.equal(harnessSkillOptions('claude-code').command, 'open-artifacts');
});

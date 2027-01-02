/**
 * The Claude Code plugin (`plugins/claude-code`): its comments monitor starts only once the session uses the skill.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const PLUGIN = resolve(ROOT, 'plugins', 'claude-code');
const json = (file: string): unknown => JSON.parse(readFileSync(resolve(PLUGIN, file), 'utf8'));

// 2026-12-09 (issue #140): with no `when`, Claude Code started the monitor in every interactive session and ran it to
// the session's end, so `/goal` kept deferring its check and apps that wait for no background task (Orca's
// automations) never saw a session finish, also where Open Artifacts was never used. Claude Code compares
// `on-skill-invoke:` with the name the skill was invoked by, plugin and skill: the skill's name alone never starts it.
test('the comments monitor starts the first time the session uses the open-artifacts skill', () => {
  const monitors = json('monitors/monitors.json') as Array<{ name: string; command: string; description: string; when?: string }>;
  assert.equal(monitors.length, 1);
  const [monitor] = monitors;
  const plugin = (json('.claude-plugin/plugin.json') as { name: string }).name;
  const skill = /^name:\s*(\S+)\s*$/m.exec(readFileSync(resolve(ROOT, 'skills', 'open-artifacts', 'SKILL.md'), 'utf8'))?.[1];
  assert.equal(plugin, 'open-artifacts');
  assert.equal(skill, 'open-artifacts');
  assert.equal(monitor!.when, `on-skill-invoke:${plugin}:${skill}`);
  assert.match(monitor!.command, / watch --harness claude-code$/);
});

// 2026-12-23: Claude Code starts a plugin's monitor only in its terminal, so a comment for an idle session of the desktop
// app waited until the person wrote there. The second `Stop` hook waits in the background and wakes the session.
test('a background Stop hook wakes an idle session where no monitor runs', () => {
  type Hook = { command: string; args: string[]; asyncRewake?: boolean; timeout: number };
  const { hooks } = json('hooks/hooks.json') as { hooks: Record<string, Array<{ hooks: Hook[] }>> };
  const [handOver, wake, ...rest] = hooks.Stop!.flatMap((entry) => entry.hooks);
  assert.deepEqual(rest, []);
  assert.deepEqual(handOver!.args.slice(1), ['hook', 'Stop', '--harness', 'claude-code']);
  assert.equal(handOver!.asyncRewake, undefined, 'the hook that hands messages over at the end of a turn answers in time');
  assert.deepEqual(wake!.args.slice(1), ['watch', '--rewake', '--harness', 'claude-code']);
  assert.equal(wake!.asyncRewake, true);
  // Claude Code still ends such a hook at its timeout (seconds), and a timer cannot be longer than 2^31 - 1 ms.
  assert.ok(wake!.timeout >= 24 * 3600 && wake!.timeout * 1000 < 2 ** 31);
});

/**
 * `upgrade`: a film written in the older format is marked current in one write its history keeps; a current film, a
 * film with no scenes.json and a folder of films each answer as they should, and what to change is told apart from
 * what stays.
 */

import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { actionsOfType, createTypeServer } from '../src/index.ts';
import { History } from '../src/history.ts';
import { runCheck } from '../src/project-check.ts';
import { cmdUpgrade, filmsUnder, upgradeFilm, upgradeText } from '../src/upgrade-cli.ts';

const OLD_SCENES = '{\n  "v": 1,\n  "stage": "final",\n  "scenes": [\n    { "id": "a", "name": "Dawn", "dur": 2 },\n    { "id": "b", "name": "Dusk", "dur": 2, "enter": "fade" }\n  ]\n}\n';

async function film(dir: string, scenes: string | null, modules: Record<string, string> = {}): Promise<string> {
  const db = join(dir, 'db');
  await mkdir(join(db, 'film'), { recursive: true });
  await mkdir(join(db, 'modules'), { recursive: true });
  await writeFile(join(db, 'film', 'meta.json'), JSON.stringify({ v: 1, title: 'Fox', updatedAt: '2026-12-01T00:00:00.000Z' }));
  await writeFile(join(db, 'film', 'script.json'), JSON.stringify({ code: scenes === null ? 'window.CUT = { duration: 1, width: 1920, height: 1080, render() {} };' : 'window.CUT = kit.scenes();' }));
  const all: Record<string, string> = {
    ...(scenes === null ? {} : { 'scenes.json': scenes, 'scene-a.js': 'scene("a", (t) => {});', 'scene-b.js': 'scene("b", (t) => {});' }),
    ...modules,
  };
  for (const [name, text] of Object.entries(all)) await writeFile(join(db, 'modules', `${name}.json`), JSON.stringify({ kind: name.endsWith('.json') ? 'json' : 'js', text }));
  return dir;
}

const scenesText = async (root: string): Promise<string> => (JSON.parse(await readFile(join(root, 'db', 'modules', 'scenes.json.json'), 'utf8')) as { text: string }).text;

/** Runs the command with console.log and console.error caught. */
async function run(argv: string[], flags: [string, string | true][] = []): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...parts: unknown[]) => out.push(parts.join(' '));
  console.error = (...parts: unknown[]) => err.push(parts.join(' '));
  try {
    return { code: await cmdUpgrade(argv, new Map(flags)), out: out.join('\n'), err: err.join('\n') };
  } finally {
    console.log = log;
    console.error = error;
  }
}

describe('upgrade', () => {
  it('marks an older film current in one write, every other key kept, and its history can bring it back', async () => {
    const root = await film(await mkdtemp(join(tmpdir(), 'oa-upgrade-')), OLD_SCENES, { 'shared.js': 'window.W = { fox: 1 };', 'score.js': 'kit.score((S) => { S.note("m", "C4"); });' });
    try {
      const report = await upgradeFilm(root);
      assert.equal(report.upgraded, true);
      assert.equal(report.already, false);
      assert.deepEqual(report.wrote, ['modules/scenes.json']);
      const text = await scenesText(root);
      assert.deepEqual(Object.keys(JSON.parse(text) as object), ['v', 'stage', 'prompt', 'scenes']);
      assert.equal(text.replace('  "prompt": "2",\n', ''), JSON.stringify(JSON.parse(OLD_SCENES), null, 2) + '\n');
      assert.deepEqual(report.findings.filter((finding) => finding.level === "error"), []);
      assert.ok(!report.findings.some((finding) => /"prompt":"2"/.test(finding.message)));
      const codes = report.notes.map((note) => note.code);
      for (const code of ['shared-whole-w', 'no-plan', 'no-shared-parts', 'old-score'] as const) assert.ok(codes.includes(code), code);
      assert.ok(report.notes.every((note) => note.kind === 'older'));
      // The version before the upgrade is kept: restoring it gives the scenes back without the prompt.
      const history = new History(root);
      const versions = history.versions();
      assert.ok(versions.length >= 2);
      const before = history.stateAt(versions[versions.length - 2]!.n)!;
      const sha = before.get('db/modules/scenes.json');
      assert.ok(sha);
      assert.ok(!history.read(sha)!.toString('utf8').includes('prompt'));
      // A second run finds it current.
      const again = await upgradeFilm(root);
      assert.equal(again.already, true);
      assert.deepEqual(again.wrote, []);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('writes nothing on a dry run, and says what the check would find', async () => {
    const root = await film(await mkdtemp(join(tmpdir(), 'oa-upgrade-')), OLD_SCENES);
    try {
      const { code, out } = await run([root], [['dry-run', true], ['json', true]]);
      assert.equal(code, 0);
      const answer = JSON.parse(out) as { upgraded: boolean; already: boolean; wrote: string[]; findings: { message: string }[]; notes: unknown[] };
      assert.deepEqual(Object.keys(answer), ['upgraded', 'already', 'wrote', 'findings', 'notes']);
      assert.equal(answer.upgraded, true);
      assert.deepEqual(answer.wrote, []);
      assert.ok(!answer.findings.some((finding) => /"prompt":"2"/.test(finding.message)));
      assert.equal(await scenesText(root), OLD_SCENES);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prints what to change under one heading and what stays under another', async () => {
    const base = await mkdtemp(join(tmpdir(), 'oa-upgrade-'));
    const narration = "kit.narration(() => ({ lines: [{ at: 0, dur: 2, text: 'Hi' }] }));";
    try {
      const older = await upgradeFilm(await film(join(base, 'older'), OLD_SCENES, { 'shared.js': 'window.W = { fox: 1 };', 'narration.js': narration }), { dryRun: true });
      assert.deepEqual(
        older.notes.map((note) => [note.code, note.kind]),
        [
          ['shared-whole-w', 'older'],
          ['no-plan', 'older'],
          ['no-shared-parts', 'older'],
          ['narration', 'keep'],
        ],
      );
      const text = upgradeText(older, true);
      const change = text.indexOf('  Still written the older way (change these as you next work on it):');
      const stays = text.indexOf('  Also in this film (nothing to change):');
      assert.ok(change > 0 && stays > change, text);
      const said = (note: { message: string }): number => text.indexOf(`    - ${note.message}`);
      assert.ok(older.notes.every((note) => (note.kind === 'keep' ? said(note) > stays : said(note) > change && said(note) < stays)), text);

      const current = await upgradeFilm(
        await film(join(base, 'current'), OLD_SCENES.replace('"stage": "final",', '"stage": "final",\n  "prompt": "2",'), {
          'shared.js': 'window.W ||= {};\nW.plan = { scenes: {} };\nW.layer = () => null;',
          'shared-1-kit.js': 'window.W ||= {};\nW.ink = "#111";',
          'narration.js': narration,
        }),
      );
      assert.equal(current.already, true);
      assert.deepEqual(current.notes.map((note) => [note.code, note.kind]), [['narration', 'keep']]);
      const kept = upgradeText(current, false);
      assert.ok(!kept.includes('Still written the older way'), kept);
      assert.match(kept, /\n  Also in this film \(nothing to change\):\n    - /);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  // The films the e2e suite plays: `entrances` in the current format, `bakery` with versions, each checked as a film.
  it('the films in test-artifacts check clean, and the one in the current format is found current', async () => {
    const base = await mkdtemp(join(tmpdir(), 'oa-upgrade-'));
    try {
      const copy = async (name: string): Promise<string> => {
        const root = join(base, name);
        await cp(fileURLToPath(new URL(`../../../test-artifacts/motion/${name}/db/`, import.meta.url)), join(root, 'db'), { recursive: true });
        return root;
      };
      const entrances = await copy('entrances');
      assert.deepEqual((await runCheck(entrances, 'motion')).findings, []);
      const upgraded = await run([entrances], [['json', true]]);
      assert.equal(upgraded.code, 0, upgraded.err);
      const { already, wrote } = JSON.parse(upgraded.out) as { already: boolean; wrote: string[] };
      assert.deepEqual([already, wrote], [true, []]);
      assert.deepEqual((await runCheck(await copy('bakery'), 'motion')).findings, []);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('leaves a film that is current already, and one with no scenes.json, as they are', async () => {
    const base = await mkdtemp(join(tmpdir(), 'oa-upgrade-'));
    try {
      const current = await film(join(base, 'current'), OLD_SCENES.replace('"stage": "final",', '"stage": "final",\n  "prompt": "2",'));
      const older = await film(join(base, 'older'), null);
      const a = await run([current]);
      assert.equal(a.code, 0);
      assert.match(a.out, /Already in the current format/);
      const b = await run([older], [['json', true]]);
      assert.equal(b.code, 0);
      const answer = JSON.parse(b.out) as { upgraded: boolean; already: boolean; wrote: string[]; reason: string };
      assert.equal(answer.upgraded, false);
      assert.equal(answer.already, false);
      assert.deepEqual(answer.wrote, []);
      assert.match(answer.reason, /window\.CUT itself.*later\.md/);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('upgrades each film of a folder that holds films, and refuses a folder that holds none', async () => {
    const base = await mkdtemp(join(tmpdir(), 'oa-upgrade-'));
    try {
      await film(join(base, 'film-10'), OLD_SCENES);
      await film(join(base, 'film-2'), OLD_SCENES);
      await film(join(base, 'film-1'), null);
      await mkdir(join(base, 'notes'));
      assert.deepEqual(
        (await filmsUnder(base)).map((dir) => dir.slice(base.length + 1)),
        ['film-1', 'film-2', 'film-10'],
      );
      const { code, out } = await run([base], [['json', true]]);
      assert.equal(code, 0);
      const answer = JSON.parse(out) as { films: { root: string; upgraded: boolean }[] };
      assert.deepEqual(
        answer.films.map((one) => [one.root.slice(base.length + 1), one.upgraded]),
        [
          ['film-1', false],
          ['film-2', true],
          ['film-10', true],
        ],
      );
      const empty = await run([join(base, 'notes')]);
      assert.equal(empty.code, 1);
      assert.match(empty.err, /no folder in it is one/);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('is a motion film’s action, and no other type’s', () => {
    assert.ok(actionsOfType('motion').some((action) => action.name === 'upgrade' && action.effect === 'write'));
    assert.ok(!actionsOfType('slides').some((action) => action.name === 'upgrade'));
  });

  it('runs as a host action on an open film, through the film’s own write', async () => {
    const base = await mkdtemp(join(tmpdir(), 'oa-upgrade-'));
    const assets = join(base, 'assets');
    await mkdir(join(assets, 'shell'), { recursive: true });
    await writeFile(join(assets, 'shell', 'index.html'), '<script>window.boot = /*__OPEN_ARTIFACTS_BOOT__*/null;</script>');
    const root = await film(join(base, 'film'), OLD_SCENES);
    const secret = 'test-secret';
    const server = createTypeServer({ assetsDir: assets, secret, idleMs: 0, downloadsDir: join(base, 'downloads') });
    try {
      await server.listen();
      const { url } = await server.open({ root, type: 'motion', title: 'Fox' });
      const call = async (args: Record<string, unknown>): Promise<Record<string, unknown>> => {
        const res = await fetch(new URL('/__open-artifacts/actions/upgrade', url), {
          method: 'POST',
          headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
          body: JSON.stringify({ root, args }),
        });
        assert.equal(res.status, 200, await res.clone().text());
        return (await res.json()) as Record<string, unknown>;
      };
      const dry = await call({ dry_run: true });
      assert.deepEqual([dry.upgraded, dry.already, dry.wrote], [true, false, []]);
      assert.equal(await scenesText(root), OLD_SCENES);
      const done = await call({});
      assert.deepEqual([done.upgraded, done.wrote], [true, ['modules/scenes.json']]);
      assert.match(await scenesText(root), /"prompt": "2"/);
      assert.equal((await call({})).already, true);
    } finally {
      await server.stop();
      await rm(base, { recursive: true, force: true });
    }
  });
});

/**
 * npm's command shims on Windows (`shims.ts`): what a shim of each shape runs, the program started in its place, and
 * (on Windows) that a real shim runs with every argument as given and no shell, from a folder whose name has a space
 * and `&`, `%`, `^`, `!` in it; that an app installed by npm (only a `.cmd`) is found and installs; and that the folder
 * Codex registers there, written `\\?\C:\…`, is still the managed one.
 */

import { world } from './agent-apps-helpers.ts';
import { tempDir } from './helpers.ts';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { defaultExec } from '../src/agent-apps/context.ts';
import { runAgentAction, listAgents } from '../src/agent-apps/engine.ts';
import { nodeOnPath, shimCommand, shimTarget, type ShimIo } from '../src/agent-apps/shims.ts';
import { samePath } from '../src/paths.ts';

const WINDOWS_ONLY = process.platform === 'win32' ? false : 'runs a .cmd, which only Windows can';

/** npm 7+ (cmd-shim 4+), as `npm install -g @openai/codex` writes it. */
const npmShim = (target: string, flags = ''): string =>
  [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    'IF EXIST "%dp0%\\node.exe" (',
    '  SET "_prog=%dp0%\\node.exe"',
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" ${flags} "%dp0%\\${target}" %*`,
    '',
  ].join('\r\n');

/** Older npm and Yarn. */
const yarnShim = (target: string): string =>
  [
    '@IF EXIST "%~dp0\\node.exe" (',
    `  "%~dp0\\node.exe"  "%~dp0\\${target}" %*`,
    ') ELSE (',
    '  @SETLOCAL',
    '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
    `  node  "%~dp0\\${target}" %*`,
    ')',
    '',
  ].join('\r\n');

/** pnpm. */
const pnpmShim = (target: string): string =>
  [
    '@SETLOCAL',
    '@IF NOT DEFINED NODE_PATH (',
    '  @SET "NODE_PATH=%~dp0\\..\\node_modules"',
    ') ELSE (',
    '  @SET "NODE_PATH=%NODE_PATH%;%~dp0\\..\\node_modules"',
    ')',
    '@IF EXIST "%~dp0\\node.exe" (',
    `  "%~dp0\\node.exe"  "%~dp0\\${target}" %*`,
    ') ELSE (',
    '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
    `  node  "%~dp0\\${target}" %*`,
    ')',
    '',
  ].join('\n');

/** cmd-shim for a package's binary (no `#!`): the target is run itself. */
const binaryShim = (target: string): string => ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', `"%dp0%\\${target}"   %*`, ''].join('\r\n');

const NPM = 'C:\\Users\\A & B\\AppData\\Roaming\\npm';

test('shimTarget: the script or .exe each shape of shim runs, against the shim’s folder', () => {
  assert.deepEqual(shimTarget(npmShim('node_modules\\@openai\\codex\\bin\\codex.js'), NPM), {
    kind: 'script',
    path: `${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`,
    nodeArgs: [],
  });
  assert.deepEqual(shimTarget(npmShim('node_modules\\tool\\bin\\tool', '--no-warnings --max-old-space-size=4096'), NPM), {
    kind: 'script',
    path: `${NPM}\\node_modules\\tool\\bin\\tool`,
    nodeArgs: ['--no-warnings', '--max-old-space-size=4096'],
  });
  assert.deepEqual(shimTarget(yarnShim('node_modules\\@github\\copilot\\npm-loader.js'), NPM), {
    kind: 'script',
    path: `${NPM}\\node_modules\\@github\\copilot\\npm-loader.js`,
    nodeArgs: [],
  });
  assert.deepEqual(shimTarget(pnpmShim('..\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.js'), 'C:\\pnpm\\bin'), {
    kind: 'script',
    path: 'C:\\pnpm\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.js',
    nodeArgs: [],
  });
  assert.deepEqual(shimTarget(binaryShim('node_modules\\tool\\bin\\tool.exe'), NPM), { kind: 'exe', path: `${NPM}\\node_modules\\tool\\bin\\tool.exe` });
});

test('shimTarget: anything else is not read as a shim', () => {
  const sh = npmShim('node_modules\\tool\\bin\\tool.sh').replace('SET "_prog=node"', 'SET "_prog=sh"').replaceAll('node.exe', 'sh.exe');
  assert.equal(shimTarget(sh, NPM), null, 'another interpreter');
  assert.equal(shimTarget(binaryShim('node_modules\\tool\\bin\\tool.js'), NPM), null, 'a script with nothing to run it');
  assert.equal(shimTarget('@echo off\r\nC:\\tools\\real.exe %*\r\n', NPM), null, 'a wrapper someone wrote');
  assert.equal(shimTarget('@echo off\r\n"%~dp0\\tool.exe" %* & del C:\\x\r\n', NPM), null, 'something after %*');
  assert.equal(shimTarget('@echo off\r\n"%~dp0\\%TOOL%\\tool.exe" %*\r\n', NPM), null, 'a variable in the path');
  assert.equal(shimTarget('@echo off\r\nnode "%~dp0\\cli.js"\r\n', NPM), null, 'no %*');
  assert.equal(shimTarget('', NPM), null);
});

test('shimCommand: Node.js beside the shim, else on the PATH; an .exe itself; why not, when not', () => {
  const files = new Map<string, string>();
  const io: ShimIo = { readText: (path) => files.get(path) ?? null, exists: (path) => files.has(path) };
  const shim = `${NPM}\\codex.cmd`;
  const script = `${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`;
  const args = ['plugin', 'marketplace', 'add', 'C:\\Users\\A & B\\.agents\\open-artifacts\\agent-plugins'];
  assert.match((shimCommand(shim, args, {}, io) as { error: string }).error, /could not be read/);
  files.set(shim, npmShim('node_modules\\@openai\\codex\\bin\\codex.js'));
  assert.match((shimCommand(shim, args, {}, io) as { error: string }).error, /codex\.js, which is not there/);
  files.set(script, '');
  assert.match((shimCommand(shim, args, { Path: 'C:\\nowhere' }, io) as { error: string }).error, /no node\.exe was found on the PATH/);
  files.set('C:\\Program Files\\nodejs\\node.exe', '');
  assert.deepEqual(shimCommand(shim, args, { Path: 'relative;C:\\nowhere;"C:\\Program Files\\nodejs"' }, io), { file: 'C:\\Program Files\\nodejs\\node.exe', args: [script, ...args] });
  files.set(`${NPM}\\node.exe`, '');
  assert.deepEqual(shimCommand(shim, args, { PATH: 'C:\\Program Files\\nodejs' }, io), { file: `${NPM}\\node.exe`, args: [script, ...args] }, 'the shim’s own node.exe, as the shim does');
  const tool = `${NPM}\\tool.cmd`;
  files.set(tool, binaryShim('node_modules\\tool\\tool.exe'));
  files.set(`${NPM}\\node_modules\\tool\\tool.exe`, '');
  assert.deepEqual(shimCommand(tool, ['a b'], {}, io), { file: `${NPM}\\node_modules\\tool\\tool.exe`, args: ['a b'] });
  files.set(tool, '@echo off\r\nC:\\tools\\tool.exe %*\r\n');
  assert.match((shimCommand(tool, [], {}, io) as { error: string }).error, /not an npm command shim.*OPEN_ARTIFACTS_<PROGRAM>_BIN/);
});

test('nodeOnPath: PATH or Path, absolute folders only', () => {
  const has = new Set(['C:\\node\\node.exe']);
  assert.equal(nodeOnPath({ Path: 'C:\\a;node;C:\\node' }, (path) => has.has(path)), 'C:\\node\\node.exe');
  assert.equal(nodeOnPath({ PATH: 'C:\\a' }, (path) => has.has(path)), null);
  assert.equal(nodeOnPath({}, (path) => has.has(path)), null);
});

test('defaultExec on Windows runs npm’s .cmd as the script it wraps: every argument as given, no shell', { skip: WINDOWS_ONLY }, async () => {
  const root = join(tempDir('open-artifacts-shim-'), 'A & B %PATH% ^ !x! (1)', 'npm');
  const script = join(root, 'node_modules', 'echo-args', 'bin', 'echo-args.js');
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
  const shim = join(root, 'echo-args.cmd');
  writeFileSync(shim, npmShim('node_modules\\echo-args\\bin\\echo-args.js'));
  const marker = join(root, 'ran');
  const args = ['plugin', 'add', 'C:\\Users\\A & B\\agent plugins\\', 'a"b', 'x & echo hi > ran', '%PATH%', '^^', '!PATH!', 'a|b', '<in>', '(x)', ''];
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH')), PATH: dirname(process.execPath) };
  const run = await defaultExec(shim, args, { env, timeoutMs: 30_000, cwd: root });
  assert.equal(run.code, 0, run.stderr || run.error);
  assert.deepEqual(JSON.parse(run.stdout), args);
  assert.equal(existsSync(marker), false, 'nothing ran through a shell');

  // A .cmd that is not a shim is not run at all.
  const other = join(root, 'other.cmd');
  writeFileSync(other, `@echo off\r\necho ran> "${marker}"\r\n`);
  const refused = await defaultExec(other, [], { env, timeoutMs: 30_000 });
  assert.equal(refused.code, null);
  assert.match(refused.error ?? '', /not an npm command shim/);
  assert.equal(existsSync(marker), false);
});

test('codex on Windows: the folder it registers as \\\\?\\C:\\… is the managed folder (the plugin is current, nothing to replace)', { skip: WINDOWS_ONLY }, async () => {
  const w = world({ programs: ['codex'] });
  w.plant('codex/installed');
  const config = join(w.userHome, '.codex', 'config.toml');
  // As Codex 0.154 writes it on Windows: a literal string with the verbatim prefix.
  writeFileSync(config, `[marketplaces.open-artifacts]\nsource_type = "local"\nsource = '\\\\?\\${w.market}'\n\n[plugins."open-artifacts@open-artifacts"]\nenabled = true\n`);
  const status = (await listAgents(w.ctx)).apps.find((app) => app.id === 'codex')!;
  assert.equal(status.plugin.state, 'current');
  assert.equal(status.plugin.source, 'managed');
  assert.deepEqual(status.actions, ['uninstall', 'repair']);
  assert.equal(samePath(`\\\\?\\${w.market}`, w.market), true);
  assert.equal(samePath(`\\\\?\\UNC\\server\\share\\x`, '\\\\server\\share\\x'), true);
  assert.equal(samePath(`\\\\?\\${w.market}`, w.other), false);
});

test('an app installed by npm on Windows (only its .cmd, in %APPDATA%\\npm, nothing on the PATH) is found and installs', { skip: WINDOWS_ONLY }, async () => {
  const w = world();
  const appData = join(w.userHome, 'AppData', 'Roaming');
  const cmd = join(appData, 'npm', 'codex.cmd');
  mkdirSync(dirname(cmd), { recursive: true });
  writeFileSync(cmd, '');
  const ctx = { ...w.ctx, env: { PATH: '', APPDATA: appData } };
  const codex = (await listAgents(ctx)).apps.find((app) => app.id === 'codex');
  assert.equal(codex?.app.by, 'cli');
  assert.equal(codex?.app.cli, cmd);
  const result = await runAgentAction(ctx, 'codex', 'install');
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.deepEqual(
    w.calls.map((call) => `${call.app} ${call.args.join(' ')}`),
    [`codex plugin marketplace add ${w.market}`, 'codex plugin add open-artifacts@open-artifacts --json'],
  );
  assert.ok(result.steps.some((step) => step.command?.startsWith(`"${cmd}" plugin marketplace add`)), 'the command shown is the .cmd a person would run');
  assert.equal(result.app?.plugin.state, 'current');
});

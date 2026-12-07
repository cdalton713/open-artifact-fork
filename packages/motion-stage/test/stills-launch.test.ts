import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { drawStills, findChromium } from '../src/stills.ts';

const skip = process.platform === 'win32' ? 'the stand-in browser is a shell script' : false;

// A browser that writes down the switches it was started with and names a DevTools address nothing listens on, so
// `drawStills` gives up there. It becomes `sleep`, which `drawStills` then stops.
const STAND_IN = `#!/bin/sh
printf '%s\\n' "$@" > "$0.switches"
echo 'DevTools listening on ws://127.0.0.1:1/devtools/browser/none' >&2
exec sleep 30
`;

/** The switches `drawStills` starts its browser with on `platform`. */
async function switchesOn(platform: NodeJS.Platform): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), 'stills-launch-'));
  const browser = join(dir, 'browser');
  writeFileSync(browser, STAND_IN);
  chmodSync(browser, 0o755);
  const root = join(dir, 'film');
  mkdirSync(join(root, 'db', 'film'), { recursive: true });
  writeFileSync(join(root, 'db', 'film', 'meta.json'), '{}');

  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const chromePath = process.env.CHROME_PATH;
  const error = console.error;
  const said: string[] = [];
  Object.defineProperty(process, 'platform', { ...real, value: platform });
  process.env.CHROME_PATH = browser;
  console.error = (...parts: unknown[]): void => {
    said.push(parts.map(String).join(' '));
  };
  try {
    const code = await drawStills({ root, times: [0], scale: 1, mode: 'final', out: join(dir, 'out') }, '<!doctype html>');
    assert.equal(code, 1);
    assert.match(said.join('\n'), /could not reach Chromium/);
    return readFileSync(browser + '.switches', 'utf8').split('\n').filter(Boolean);
  } finally {
    Object.defineProperty(process, 'platform', real);
    if (chromePath === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = chromePath;
    console.error = error;
    rmSync(dir, { recursive: true, force: true });
  }
}

test('on macOS, stills keeps its browser away from the login keychain', { skip }, async () => {
  const switches = await switchesOn('darwin');
  assert.ok(switches.includes('--use-mock-keychain'), switches.join(' '));
  assert.ok(switches.includes('--headless=new'), switches.join(' '));
});

test('elsewhere, stills adds no keychain switch', { skip }, async () => {
  const switches = await switchesOn('linux');
  assert.ok(!switches.includes('--use-mock-keychain'), switches.join(' '));
  assert.ok(switches.includes('--headless=new'), switches.join(' '));
});

function chromium(): string | null {
  try {
    return findChromium({ ...process.env, CHROME_PATH: undefined });
  } catch {
    return null;
  }
}

/** Browsers (not their helpers) still running on `profile`. */
function browsersOn(profile: string): string[] {
  return execFileSync('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\n')
    .filter((line) => line.includes(`--user-data-dir=${profile}`) && !line.includes('--type='));
}

// 2026-12-04: on Windows, a Chromium started by an elevated process starts itself again without the elevation, and the
// process started exits 0 at once, having printed nothing: stills failed with "Chromium exited (0)" and left the
// browser running. The stand-in starts the real one apart from itself and exits 0.
const REAL = chromium();
test('stills reaches its page through a Chromium that starts itself again, then ends it', { skip: skip || (REAL ? false : 'no Chromium here (set CHROME_PATH)'), timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stills-relaunch-'));
  const browser = join(dir, 'browser');
  writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.switches"\n"${REAL}" "$@" </dev/null >/dev/null 2>&1 &\nexit 0\n`);
  chmodSync(browser, 0o755);
  const profileOf = (): string => (existsSync(browser + '.switches') ? /^--user-data-dir=(.+)$/m.exec(readFileSync(browser + '.switches', 'utf8'))?.[1] ?? '' : '');
  const root = join(dir, 'film');
  mkdirSync(join(root, 'db', 'film'), { recursive: true });
  writeFileSync(join(root, 'db', 'film', 'meta.json'), '{}');
  const chromePath = process.env.CHROME_PATH;
  const error = console.error;
  const said: string[] = [];
  process.env.CHROME_PATH = browser;
  console.error = (...parts: unknown[]): void => {
    said.push(parts.map(String).join(' '));
  };
  try {
    // A tools page that only answers that it is there: reaching it proves the browser was found and driven.
    const page = '<!doctype html><script>window.filmTools = { load: () => ({ error: { message: "the tools page answered" }, problems: [] }) };</script>';
    const code = await drawStills({ root, times: [0], scale: 1, mode: 'final', out: join(dir, 'out') }, page);
    assert.equal(code, 1);
    assert.match(said.join('\n'), /the tools page answered/);
    const profile = profileOf();
    assert.ok(profile);
    for (let i = 0; i < 100 && browsersOn(profile).length > 0; i++) await new Promise((done) => setTimeout(done, 100));
    assert.deepEqual(browsersOn(profile), []);
  } finally {
    if (chromePath === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = chromePath;
    console.error = error;
    // A failed run must not leave its browser behind either.
    const profile = profileOf();
    for (const line of profile ? browsersOn(profile) : []) process.kill(Number(line.trim().split(/\s+/)[0]), 'SIGKILL');
    if (profile) rmSync(join(profile, '..'), { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

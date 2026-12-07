// End-to-end test of the installed Motion type's `stills` under a HOME with no login keychain, as a suite's temporary
// HOME is: on macOS, a Chrome started there without `--use-mock-keychain` stops to ask the person for a keychain
// ("Keychain Not Found"). The browser is run through a stand-in that writes down its switches and, on macOS, refuses to
// start Chrome without that one, so that a regression fails here and never puts the dialog on the screen.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { findChrome } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { browserOff, install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const TYPE = 'motion';

function skip() {
  if (browserOff) return 'E2E_BROWSER=0';
  if (process.platform === 'win32') return 'the stand-in browser is a shell script';
  if (!findChrome()) return 'no Chrome found (set E2E_CHROME)';
  const dir = typePath(TYPE);
  return fs.existsSync(path.join(dir, 'scripts', 'cli.mjs')) ? false : `${TYPE} is not built (npm run build)`;
}

const STAND_IN = `#!/bin/sh
printf '%s\\n' "$@" > "$STAND_IN_SWITCHES"
if [ "$(uname)" = Darwin ]; then
  case " $* " in
    *" --use-mock-keychain "*) ;;
    *) echo 'stand-in: not starting Chrome without --use-mock-keychain' >&2; exit 64 ;;
  esac
fi
exec "$STAND_IN_CHROME" "$@"
`;

const SCENES = {
  v: 1,
  stage: 'final',
  width: 640,
  height: 360,
  fps: 30,
  background: '#2b5f8c',
  fonts: {},
  palettes: [],
  scenes: [{ id: 'card', name: 'Card', dur: 2, desc: 'One headline.' }],
};

const CARD = `kit.scene('card', {
  init(kit) {
    kit.stage.append(kit.h('<h1 style="margin:0;font:48px sans-serif;color:#fff">Stills</h1>'));
  },
  render() {},
});`;

describe(`${TYPE} stills without a login keychain`, { skip: skip() }, () => {
  let run, root, switches;

  before(async () => {
    const { dir } = install(typePath(TYPE), TYPE);
    const tools = tmpDir('motion-stills-browser');
    const standIn = path.join(tools, 'chrome');
    fs.writeFileSync(standIn, STAND_IN, { mode: 0o755 });
    switches = path.join(tools, 'switches.txt');
    run = cli(dir, {
      HOME: tmpDir('motion-stills-home'),
      OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-stills-state'),
      OPEN_ARTIFACTS_USER: 'E2E',
      CHROME_PATH: standIn,
      STAND_IN_CHROME: findChrome(),
      STAND_IN_SWITCHES: switches,
    });
    root = path.join(tmpDir('motion-stills-film'), 'film');
    await run.json(['open', root, '--type', TYPE, '--title', 'Stills film', '--json']);
    const writes = [
      { op: 'set', path: 'film/meta', data: { v: 1, title: 'Stills film', updatedAt: Date.now() } },
      { op: 'set', path: 'modules/scenes.json', data: { kind: 'json', text: JSON.stringify(SCENES) } },
      { op: 'set', path: 'modules/scene-card.js', data: { kind: 'js', text: CARD } },
      { op: 'set', path: 'film/script', data: { code: 'window.CUT = kit.scenes();' } },
    ];
    const wrote = await run.run(['write-db', root, JSON.stringify(writes)]);
    assert.equal(wrote.code, 0, wrote.stdout + wrote.stderr);
  });

  after(async () => {
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  it('draws a still, its Chrome kept away from the keychain on macOS', { timeout: 180_000 }, async () => {
    const out = tmpDir('motion-stills-out');
    const made = await run.run(['stills', root, '--at', '1', '--scale', '0.5', '--out', out], { timeout: 150_000 });
    assert.equal(made.code, 0, made.stdout + made.stderr);
    const png = fs.readFileSync(path.join(out, 't_1.000.png'));
    assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
    const given = fs.readFileSync(switches, 'utf8').split('\n');
    assert.equal(given.includes('--use-mock-keychain'), process.platform === 'darwin', given.join(' '));
  });
});

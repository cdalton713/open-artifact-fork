import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, before, after } from 'node:test';
import { recordingSceneModule } from '../packages/motion-core/src/video-clips/recording.ts';
import { findChrome, launch, useBrowserPool } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { clickOn } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { browserOff, install, removeTmp, repoRoot, tmpDir, typePath } from './lib/target.mjs';

useBrowserPool();

const fixture = path.join(repoRoot, 'test-artifacts/motion/laid');
const screen = 'rec-abc123';
const file = screen + '-1.mp4';
const skip = browserOff || !findChrome() || !fs.existsSync(path.join(typePath('motion'), 'scripts/editors/motion/index.html'));
const element = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')';
const sceneMenu = (index) => element('[data-scene-menu="' + index + '"]');
const choice = (action) => element('[data-scene-audio="' + action + '"]');

describe('motion scene audio', { skip, timeout: 90_000 }, () => {
  let run, root, browser, page, url;
  const doc = (key) => path.join(root, 'db', key + '.json');
  const read = (key) => JSON.parse(fs.readFileSync(doc(key), 'utf8'));
  const write = (key, value) => fs.writeFileSync(doc(key), JSON.stringify(value));
  // Removing the final layer also removes the empty file.
  const laid = () => fs.existsSync(doc('modules/laid.json')) ? JSON.parse(read('modules/laid.json').text) : { items: [], mutes: [] };

  const open = async (flags) => {
    await browser?.close();
    browser = await launch({ initialStorage: { 'open-artifacts.video.flags': JSON.stringify(flags) } });
    page = await browser.load(url, { ready: element('[data-video-transport] button[aria-label="Play"], [data-video-transport] button[aria-label="Pause"]') });
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  };

  before(async () => {
    const { dir } = install(typePath('motion'), 'motion');
    root = path.join(tmpDir('motion-audio'), 'film');
    for (const folder of ['db', '_blobs']) fs.cpSync(path.join(fixture, folder), path.join(root, folder), { recursive: true });
    // Use the same short media file under a recording's filename to test both kinds of scene.
    const film = JSON.parse(read('modules/scenes.json').text);
    film.scenes.push({ id: screen, name: 'Recording', dur: 2, desc: 'A recorded screen.' });
    write('modules/scenes.json', { kind: 'json', text: JSON.stringify(film) });
    write('assets/' + file, read('assets/clip'));
    write('modules/scene-' + screen + '.js', {
      kind: 'js',
      text: recordingSceneModule({ id: screen, from: 0, shows: 'screen', parts: [[file, 0, 2]], face: null, voice: file }),
    });
    run = cli(dir, {
      HOME: tmpDir('motion-audio-home'), OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('motion-audio-state'), OPEN_ARTIFACTS_USER: 'E2E',
    });
    const opened = await run.json(['open', root, '--type', 'motion', '--json']);
    url = new URL('index.html', opened.url).href;
  });

  after(async () => {
    await browser?.close();
    await run?.run(['stop']).catch(() => {});
    removeTmp();
  });

  const select = async (index, action) => {
    await clickOn(page, sceneMenu(index));
    await clickOn(page, choice(action));
    assert.ok(await page.waitFor('!' + choice(action), 5_000), 'scene menu closed');
  };

  it('mutes, separates and restores a video and a screen recording with only the sound rows enabled', async () => {
    await open({ recording: true });
    assert.ok(await page.waitFor("document.querySelectorAll('[data-clip-sound]').length === 2", 15_000), 'both original sounds appear');
    for (const [index, scene, asset] of [[0, 'intro', 'clip'], [2, screen, file]]) {
      const silence = () => laid().mutes.some((mute) => mute.scene === scene && mute.asset === asset);
      const track = () => laid().items.find((item) => item.kind === 'sound' && item.of === scene && item.asset === asset);
      await select(index, 'mute');
      assert.ok(await until(silence), 'mute saved for ' + scene);
      assert.equal(track(), undefined);
      await select(index, 'unmute');
      assert.ok(await until(() => !silence()), 'mute removed for ' + scene);
      await select(index, 'detach');
      assert.ok(await until(() => silence() && track()), 'sound separated for ' + scene);
      assert.ok(await page.waitFor(element('[data-laid-id="' + track().id + '"]'), 5_000), 'separate sound row shown');
      await select(index, 'restore');
      assert.ok(await until(() => !silence() && !track()), 'sound rejoined for ' + scene);
    }
  });

  it('keeps mute available when the separate track has been turned off', async () => {
    await open({ timeline: { detach: 'off' } });
    await clickOn(page, sceneMenu(0));
    assert.ok(await page.waitFor(choice('mute'), 10_000));
    assert.equal(await page.evaluate('!!' + choice('detach')), false);
    assert.equal(await page.evaluate('!!' + element('[data-clip-sound]')), false);
  });

  it('follows the remaining layers in timeline order after a keyboard deletion', async () => {
    await open({ timelineRows: true });
    const picture = (id) => element('[data-laid-id="' + id + '"]');
    const bar = element('[data-comment-scenes] > [role="slider"]');
    assert.ok(await page.waitFor(picture('video1'), 10_000));
    const remove = async (id, target, key = 'Delete') => {
      await page.evaluate(picture(id) + '.focus()');
      await page.press(key);
      assert.ok(await until(() => !laid().items.some((item) => item.id === id)), 'deleted ' + id);
      assert.ok(await page.waitFor('document.activeElement === ' + target, 3_000), 'focus after ' + id);
    };
    await remove('photo1', picture('oval1'));
    await remove('video1', picture('oval1'), 'Backspace');
    await remove('oval1', picture('arrow1'));
    await remove('arrow1', bar);
  });

  it('detaches every piece of a split video and restores them from another piece', async () => {
    await browser?.close();
    browser = undefined;
    const recut = { v: 1, scenes: [{ id: 'intro-second', split: { of: 'intro', was: 4, at: 2 } }] };
    write('modules/recut.json', { kind: 'json', text: JSON.stringify(recut) });
    await open({ splitScenes: true });
    assert.ok(await page.waitFor("document.querySelectorAll('[data-clip-sound]').length === 3", 10_000), 'two cuts and the screen');
    await select(1, 'detach');
    assert.ok(await until(() => laid().mutes.length === 1));
    assert.deepEqual(laid().mutes, [{ scene: 'intro', asset: 'clip' }]);
    const pieces = () => laid().items.filter((item) => item.of === 'intro');
    assert.deepEqual(pieces().map((item) => item.at).sort(), [0, 2]);
    assert.ok(await page.waitFor("document.querySelectorAll('[data-clip-sound][data-off]').length === 2", 5_000));
    await select(0, 'restore');
    assert.ok(await until(() => !laid().mutes.length && !pieces().length));
  });
});

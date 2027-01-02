import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { crashes, findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { until } from './lib/http.mjs';
import { browserOff, install, removeTmp, skipFor, tmpDir, typePath } from './lib/target.mjs';

const frame = spec => `<x-embed id="scene" aria-label="Sky" style="position:absolute;left:0;top:0;width:1920px;height:1080px"><script>frame({${spec}})</script></x-embed>`;
const caption = '<h1 id="name" style="position:absolute;left:80px;top:100px;width:740px;font-size:56px">Ocean</h1>';
const mode = (name, id) => `[data-open-artifacts-mode="${name}"][data-open-artifacts-slide="${id}"]`;
const pixel = (selector, color) => `(() => {
  const canvas = document.querySelector('${selector}');
  if (!canvas?.width || (canvas instanceof HTMLImageElement && !canvas.naturalWidth)) return false;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  return ctx.getImageData(1,1,1,1).data.join(',') === '${color},255';
})()`;

describe('slides playback and output', { skip: skipFor('slides') || browserOff || !findChrome() }, () => {
  let browser, run;
  let dir;
  before(async () => {
    const home = tmpDir('slides-show-home');
    dir = path.join(home, 'Downloads');
    run = cli(install(typePath('slides')).dir, { HOME: home, OPEN_ARTIFACTS_TYPE_SERVER_HOME: tmpDir('slides-show-state') });
    browser = await launch();
  });
  after(async () => {
    await browser?.close();
    removeTmp();
  });

  async function deck(t, slides, scene, moves, setup) {
    const root = tmpDir('slides-playback');
    const project = path.join(root, 'project');
    const order = Object.keys(slides);
    fs.mkdirSync(path.join(project, 'slides'), { recursive: true });
    const faces = setup?.(project) ?? {};
    fs.writeFileSync(path.join(project, 'deck.json'), JSON.stringify({
      v: 5, lists: 'css', title: 'Example', order, cover: order[0], moves, format: { v: 1, shared: ['project/deck.css'] },
      createdOnFiles: { v: 1, at: '2026-12-19T00:00:00Z' }, sections: {}, faces, designSystems: [],
    }));
    fs.writeFileSync(path.join(project, 'deck.css'), 'section {background: white} ' +
      '@keyframes drift { from { transform: translateX(0); } to { transform: translateX(30px); } } .ticker { animation: drift 8s linear infinite; }');
    if (scene) fs.writeFileSync(path.join(project, 'scene.js'), scene);
    for (const [id, body] of Object.entries(slides)) {
      const source = body.startsWith('<section ') ? body : '<section id="' + id + '">' + body + '</section>';
      fs.writeFileSync(path.join(project, 'slides', id + '.html'), source);
    }
    const { url } = await run.json(['open', root, '--type', 'slides', '--json']);
    let page;
    t.after(async () => {
      await page?.close();
      await run.run(['stop', root]);
    });
    page = await browser.load(new URL('index.html?lang=en', url).href, { ready: `!!document.querySelector('${mode('edit', order[0])}')` });
    return { page, project };
  }

  async function show(page) {
    await page.evaluate(`document.querySelector('button[aria-label="Ways to present"]').click()`);
    const item = `[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.startsWith('This window'))`;
    assert.ok(await page.waitFor(`!!${item}`));
    await page.evaluate(`(${item}).click()`);
    assert.ok(await page.waitFor(`!!document.querySelector('[data-open-artifacts-mode="present"]')`));
  }

  it('pauses a code frame without a page timer and resumes from the same time on S', async t => {
    const { page } = await deck(t, {
      start: frame('draw(c,s){c.fillStyle=s.t < 1.4 ? "#123456" : "#abcdef"; c.fillRect(0,0,W,H)}') + caption,
    });
    await show(page);
    const canvas = mode('present', 'start') + ' canvas';
    assert.ok(await page.waitFor(pixel(canvas, '18,52,86')));
    await page.press('s');
    assert.ok(await page.waitFor(`!!document.querySelector('[aria-label="Resume looping animations (S)"]')`, 1500));
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 1600))');
    assert.ok(await page.evaluate(pixel(canvas, '18,52,86')), 'scene advanced during the pause');
    await page.press('s');
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 120))');
    assert.ok(await page.evaluate(pixel(canvas, '18,52,86')), 'pause time counted toward the animation');
    assert.ok(await page.waitFor(pixel(canvas, '171,205,239'), 3500));
    assert.deepEqual(await crashes(page), []);
  });

  it('honours a deck loop set on the opening slide and pauses the final timer', async t => {
    const { page } = await deck(t, {
      start: '<section id="start" data-loop><h1>Introduction</h1></section>',
      end: '<section id="end" data-advance="1s"><h1>Finish</h1></section>',
    });
    await show(page);
    await page.press('ArrowRight');
    const visible = id => `!!document.querySelector('${mode('present', id)}')`;
    assert.ok(await page.waitFor(visible('end')));
    await page.press('s');
    assert.ok(await page.waitFor(`!!document.querySelector('[aria-label="Resume timed slides (S)"]')`, 1400));
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 1250))');
    assert.ok(await page.evaluate(visible('end')));
    await page.press('s');
    assert.ok(await page.waitFor(visible('start'), 3200), 'did not return to the opening slide');
    assert.deepEqual(await crashes(page), []);
  });

  it('limits PDF and web download warnings to the pages in the selected range', async t => {
    const { page } = await deck(t, {
      start: '<h1>Opening</h1>',
      middle: '<p>In range</p>',
      end: '<svg viewBox="0 0 10 10" style="width:200px;height:200px"><style><b>x</b></style><rect width="10" height="10"/></svg>',
    });
    const dialog = `document.querySelector('[role="dialog"]:not([data-toast])')`;
    for (const option of ['^PDF$', 'web page|html']) {
      await page.evaluate(`document.querySelector('button[aria-label="Download"]').click()`);
      const item = `[...document.querySelectorAll('[role="menuitem"]')].find(b => /${option}/i.test(b.textContent.trim()))`;
      assert.ok(await page.waitFor(`!!${item}`));
      await page.evaluate(`(${item}).click()`);
      assert.ok(await page.waitFor(`${dialog}?.textContent.includes('Slide 3 has errors')`));
      await page.evaluate(`${dialog}.querySelector('[aria-label="Only some slides"]').click()`);
      const fields = `${dialog}.querySelectorAll('input[inputmode="numeric"]')`;
      assert.ok(await page.waitFor(`${fields}.length === 2`));
      const to = value => page.evaluate(`(() => {
        const field = ${fields}[1];
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '${value}');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await to(2);
      const line = `${dialog}.querySelector('[data-testid="slides-download-warning"]')?.textContent`;
      assert.ok(await page.waitFor(`${dialog}.innerText && !${line}?.includes('Slide 3 has errors')`, 1800), option);
      assert.equal(await page.evaluate(`${dialog}.textContent.includes('Range set to')`), false);
      // A number past the last slide is put right on leaving the field, and that is read out.
      await page.evaluate(`${fields}[1].focus()`);
      await to(99);
      await page.evaluate(`${fields}[0].focus()`);
      assert.ok(await page.waitFor(`${dialog}.textContent.includes('Range set to slides 1 to 3.')`), option);
      await to(3);
      assert.ok(await page.waitFor(`${line}?.includes('Slide 3 has errors')`));
      await page.press('Escape');
      assert.ok(await page.waitFor(`!${dialog}`));
    }
    assert.deepEqual(await crashes(page), []);
  });

  const drifting = state => `document.getAnimations().some(a => a.animationName === 'drift' && a.playState === '${state}')`;
  async function checkAnimationPause(page) {
    assert.ok(await page.waitFor(drifting('running'), 4000), 'the repeating animation did not start');
    await page.press('s');
    assert.ok(await page.waitFor(drifting('paused'), 2000), 'the repeating animation did not pause');
    await page.press('s');
    assert.ok(await page.waitFor(drifting('running'), 2000), 'the repeating animation did not resume');
  }

  it('pauses and resumes an infinite animation without restarting the slide', async t => {
    const { page } = await deck(t, { start: '<h1 class="ticker">The news</h1>' });
    await show(page);
    await checkAnimationPause(page);
    assert.deepEqual(await crashes(page), []);
  });

  it('draws a frame, reads measured text and applies a pose in radians while presenting', async t => {
    const { page } = await deck(t, {
      start: frame(`draw(c,s){ paint(c, s.box('name').w > 0 && s.ids.includes('name') && s.letters('name').length === 5 ? '#123456' : 'red'); },
        words(s){ s.word('name', {x:30, rotate:Math.PI/2, opacity:0.5}); }`) + caption,
    }, 'function paint(c,color){ c.fillStyle=color; c.fillRect(0,0,W,H); }');
    await show(page);
    const root = mode('present', 'start');
    assert.ok(await page.waitFor(pixel(root + ' canvas', '18,52,86'), 5000), 'frame did not draw the measured caption');
    const text = `document.querySelector('${root} [data-slide-anchor="name"]')`;
    assert.ok(await page.waitFor(`getComputedStyle(${text}).opacity === '0.5'`));
    assert.ok(await page.evaluate(`Math.abs(new DOMMatrix(getComputedStyle(${text}).transform).b - 1) < 0.001`));
    assert.deepEqual(await crashes(page), []);
  });

  it('replaces the running scene when scene.js changes, and draws a nonblank thumbnail', async t => {
    const { page, project } = await deck(t,
      { start: frame('draw(c){ c.fillStyle=ink; c.fillRect(0,0,W,H); }') + caption }, 'const ink="#123456";');
    const canvas = mode('edit', 'start') + ' canvas';
    assert.ok(await page.waitFor(pixel(canvas, '18,52,86'), 5000), 'edit canvas is blank');
    assert.ok(await page.waitFor(pixel(mode('thumb', 'start') + ' img', '18,52,86'), 4000), 'thumbnail is blank');
    fs.writeFileSync(path.join(project, 'scene.js'), 'const ink="#abcdef";');
    assert.ok(await page.waitFor(pixel(canvas, '171,205,239'), 7000), 'the shared scene did not reload');
    assert.deepEqual(await crashes(page), []);
  });

  it('plays a custom move from the previous frame for the duration in deck.json', async t => {
    const { page } = await deck(t, {
      start: frame('cast:42, draw(c){paint(c,"#123456")}') + caption,
      end: frame(`draw(c){paint(c,"#abcdef")}, from:{ start(c,m){ if(m.p>0 && m.p<1 && m.seconds===1.2 && m.a.data.cast===42){m.a.draw(c);} } }`) + caption,
    }, 'function paint(c,color){ c.fillStyle=color; c.fillRect(0,0,W,H); }', { 'start>end': { seconds: 1.2 } });
    await show(page);
    assert.ok(await page.waitFor(pixel(mode('present', 'start') + ' canvas', '18,52,86')));
    await page.press('ArrowRight');
    const arriving = mode('present', 'end') + ' canvas';
    assert.ok(await page.waitFor(pixel(arriving, '18,52,86'), 2600), 'arrival handler did not draw the previous frame');
    assert.ok(await page.waitFor(pixel(arriving, '171,205,239'), 4000));
    assert.deepEqual(await crashes(page), []);
  });

  it('recovers the failed bold file of a family without fetching a working weight again', async t => {
    const font = new URL('../node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2', import.meta.url);
    const { page, project } = await deck(t, {
      start: '<p style="font-family:Returning">Regular</p><p style="font-family:Returning;font-weight:700">Bold</p>',
    }, undefined, undefined, dir => {
      const folder = path.join(dir, 'ds', 'font');
      fs.mkdirSync(folder, { recursive: true });
      fs.copyFileSync(font, path.join(folder, 'regular.woff2'));
      fs.writeFileSync(path.join(folder, 'bold.woff2'), 'incomplete');
      return { returning: { family: 'Returning', files: [
        { src: 'project/ds/font/regular.woff2', weight: 400 }, { src: 'project/ds/font/bold.woff2', weight: 700 },
      ] } };
    });
    const status = (weight, state) => `[...document.fonts].some(f => f.family.includes('Returning') && f.weight === '${weight}' && f.status === '${state}')`;
    assert.ok(await page.waitFor(status(400, 'loaded')));
    assert.ok(await page.waitFor(status(700, 'error')));
    await page.evaluate(`(() => {
      window.fontRequests = [];
      const fetchFile = window.fetch.bind(window);
      window.fetch = (url, ...args) => {
        const file = String(url).split('/').at(-1);
        if (file === 'regular.woff2' || file === 'bold.woff2') window.fontRequests.push(file);
        return fetchFile(url, ...args);
      };
    })()`);
    fs.copyFileSync(font, path.join(project, 'ds/font/bold.woff2'));
    await page.evaluate("window.dispatchEvent(new Event('online'))");
    assert.ok(await page.waitFor(status(700, 'loaded'), 4500));
    assert.ok(await page.evaluate(status(400, 'loaded')));
    assert.deepEqual(await page.evaluate('window.fontRequests'), ['bold.woff2']);
    assert.deepEqual(await crashes(page), []);
  });

  it('exports entrances, automatic steps and later exits to editable PowerPoint', async t => {
    const { page } = await deck(t, {
      start: '<p data-timing="step:1;effect:fade;duration:650ms;delay:150ms;leaves:3" style="position:absolute;left:0;top:0;width:500px">A</p>' +
        '<p data-timing="step:2;effect:fade;auto:true;duration:400ms" style="position:absolute;left:0;top:150px;width:500px">B</p>',
    });
    fs.mkdirSync(dir, { recursive: true });
    await browser.downloadsTo(dir);
    await page.evaluate(`document.querySelector('button[aria-label="Download"]').click()`);
    const pptx = `[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === 'PowerPoint, basic fonts')`;
    assert.ok(await page.waitFor(`!!${pptx}`));
    await page.evaluate(`(${pptx}).click()`);
    const file = () => fs.readdirSync(dir).find(name => name.endsWith('.pptx'));
    assert.ok(await until(file, 20000), await page.evaluate('document.body.innerText.slice(-500)'));
    const xml = execFileSync('unzip', ['-p', path.join(dir, file()), 'ppt/slides/slide1.xml'], { encoding: 'utf8' });
    assert.equal((xml.match(/presetClass="entr"/g) ?? []).length, 2);
    assert.equal((xml.match(/presetClass="exit"/g) ?? []).length, 1);
    assert.ok(xml.includes('nodeType="afterEffect"'));
    assert.ok(xml.includes('dur="650"') && xml.includes('delay="150"'));
    assert.deepEqual(await crashes(page), []);
  });

  // A window a little taller than the slide shows the slide's own colours, not black bars. A build that
  // drops in from above the slide would show in that room, so that slide keeps its bars.
  it('stretches edge-to-edge colours into a taller window, on screen and in the web page', async t => {
    const band = '<div style="position:absolute;left:0;top:0;width:1920px;height:300px;background:#f2b875"></div>';
    const title = '<h1 style="position:absolute;left:132px;top:400px;width:1200px;font-size:96px">Edge</h1>';
    const { page } = await deck(t, {
      start: '<section id="start" style="background:#0f3b4c">' + band + title + '</section>',
      parked: '<section id="parked" style="background:#0f3b4c">' + band +
        '<div data-timing="effect:drop;step:1" style="position:absolute;left:400px;top:0;width:200px;height:40px;background:#cc3333"></div>' + title + '</section>',
    });
    const size = { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false };
    await page.cdp('Emulation.setDeviceMetricsOverride', size);
    await show(page);
    const placed = slide => `(() => {
      const s = document.querySelector('${mode('present', slide)}');
      if (!s) return null;
      const r = s.getBoundingClientRect(), b = s.querySelector('[data-open-artifacts-path="0"]').getBoundingClientRect();
      return { top: Math.round(r.top), height: Math.round(r.height), band: Math.round(b.top), view: innerHeight };
    })()`;
    assert.ok(await page.waitFor(`(${placed('start')})?.top === 0`), JSON.stringify(await page.evaluate(placed('start'))));
    const start = await page.evaluate(placed('start'));
    assert.equal(start.band, 0);
    assert.ok(Math.abs(start.height - start.view) <= 1, JSON.stringify(start));
    await page.press('ArrowRight');
    assert.ok(await page.waitFor(`(${placed('parked')})?.top > 50`), JSON.stringify(await page.evaluate(placed('parked'))));
    await page.press('Escape');

    fs.mkdirSync(dir, { recursive: true });
    const clear = () => { for (const name of fs.readdirSync(dir)) fs.rmSync(path.join(dir, name), { force: true }); };
    clear();
    t.after(clear);
    await browser.downloadsTo(dir);
    await page.evaluate(`document.querySelector('button[aria-label="Download"]').click()`);
    const html = `[...document.querySelectorAll('[role="menuitem"]')].find(b => /web page|html/i.test(b.textContent))`;
    assert.ok(await page.waitFor(`!!${html}`));
    await page.evaluate(`(${html}).click()`);
    const submit = `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Download')`;
    assert.ok(await page.waitFor(`!!${submit}`));
    await page.evaluate(`(${submit}).click()`);
    const file = () => fs.readdirSync(dir).find(name => name.endsWith('.html'));
    assert.ok(await until(file, 15000), await page.evaluate('document.body.innerText.slice(-500)'));
    const saved = await browser.load(pathToFileURL(path.join(dir, file())).href);
    t.after(() => saved.close());
    await saved.cdp('Emulation.setDeviceMetricsOverride', size);
    const shown = `(() => {
      const s = document.querySelector('.open-artifacts-frame.open-artifacts-on .open-artifacts-slide');
      const r = s.getBoundingClientRect(), b = s.querySelector('[data-open-artifacts-path="0"]').getBoundingClientRect();
      return { top: Math.round(r.top), height: Math.round(r.height), band: Math.round(b.top), view: innerHeight };
    })()`;
    assert.ok(await saved.waitFor(`(${shown}).top === 0`), JSON.stringify(await saved.evaluate(shown)));
    const first = await saved.evaluate(shown);
    assert.equal(first.band, 0);
    assert.ok(Math.abs(first.height - first.view) <= 1, JSON.stringify(first));
    await saved.press('ArrowRight');
    assert.ok(await saved.waitFor(`(${shown}).top > 50`), JSON.stringify(await saved.evaluate(shown)));
    assert.deepEqual(await crashes(page), []);
    assert.deepEqual(await crashes(saved), []);
  });

  it('plays an exported web page with the selected wipe and a painted code-frame still', async t => {
    const { page } = await deck(t, {
      start: '<section id="start" data-loop data-transition-style="wipe top 1400ms">' +
        frame('draw(c){c.fillStyle="#123456";c.fillRect(0,0,W,H)}') + caption + '</section>',
      end: '<h1 class="ticker">Finish</h1>',
    });
    assert.ok(await page.waitFor(pixel(mode('edit', 'start') + ' canvas', '18,52,86')));
    fs.mkdirSync(dir, { recursive: true });
    await browser.downloadsTo(dir);
    await page.evaluate(`document.querySelector('button[aria-label="Download"]').click()`);
    const html = `[...document.querySelectorAll('[role="menuitem"]')].find(b => /web page|html/i.test(b.textContent))`;
    assert.ok(await page.waitFor(`!!${html}`), await page.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map(b=>b.textContent).join(', ')`));
    await page.evaluate(`(${html}).click()`);
    const submit = `[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Download')`;
    assert.ok(await page.waitFor(`!!${submit}`));
    await page.evaluate(`(${submit}).click()`);
    const file = () => fs.readdirSync(dir).find(name => name.endsWith('.html'));
    assert.ok(await until(file, 15000), await page.evaluate('document.body.innerText.slice(-500)'));
    const saved = await browser.load(pathToFileURL(path.join(dir, file())).href);
    t.after(() => saved.close());
    assert.ok(await saved.waitFor(pixel('.open-artifacts-frame img', '18,52,86')), 'missing code-frame still');
    const look = await saved.evaluate(`JSON.parse(document.getElementById('open-artifacts-plan').textContent).slides[0].transitionStyle`);
    assert.deepEqual(look, { as: 'wipe', from: 'top', ms: 1400 });
    await saved.press('ArrowRight');
    assert.ok(await saved.waitFor(`document.getAnimations().some(a => a.effect?.getTiming().duration === 1400 &&
      a.effect.getKeyframes().some(frame => frame.clipPath?.includes('inset')))`, 2500), 'expected a 1.4 s wipe');
    await checkAnimationPause(saved);
    const finger = (type, ...at) => saved.cdp('Input.dispatchTouchEvent', { type, touchPoints: at.length ? [{ x: at[0], y: at[1], id: 1 }] : [] });
    await finger('touchStart', 700, 400);
    for (let x = 650; x >= 450; x -= 50) await finger('touchMove', x, 400);
    await finger('touchEnd');
    assert.ok(await saved.waitFor(`document.querySelector('.open-artifacts-frame.open-artifacts-on')?.textContent.includes('Ocean')`));
    assert.deepEqual(await crashes(saved), []);
  });

  it('announces a deleted chart only after removal and restores it on undo', async t => {
    const { page } = await deck(t, {
      start: '<x-chart kind="column" style="position:absolute;left:100px;top:100px;width:900px;height:600px">' +
        '<table><tr><th></th><th>Sales</th></tr><tr><td>Q1</td><td>10</td></tr></table></x-chart>',
    });
    const chart = `document.querySelector('${mode('edit', 'start')} [data-open-artifacts-path="0"]')`;
    const center = await page.evaluate(`(() => {
      const r = ${chart}.getBoundingClientRect();
      return [r.x + r.width * 0.4, r.y + r.height * 0.4];
    })()`);
    await page.click(...center);
    assert.ok(await page.waitFor(`!!document.querySelector('[data-open-artifacts-properties] table[aria-label="Chart data"]')`, 3000));
    await page.press('Backspace');
    assert.ok(await page.waitFor(`!${chart}`, 2500), 'chart still present');
    assert.ok(await page.waitFor(`[...document.querySelectorAll('[role="status"]')].some(s => s.textContent.includes('Chart deleted'))`, 2000),
      'missing deletion announcement');
    const mac = process.platform === 'darwin';
    await page.press('z', { meta: mac, ctrl: !mac });
    assert.ok(await page.waitFor(`!!${chart}`, 3000));
    assert.deepEqual(await crashes(page), []);
  });

  function soundProject(project) {
    const wave = Buffer.alloc(44 + 16000 * 5);
    wave.write('RIFF');
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.write('WAVEfmt ', 8);
    wave.writeUInt32LE(16, 16);
    wave.writeUInt16LE(1, 20);
    wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(8000, 24);
    wave.writeUInt32LE(16000, 28);
    wave.writeUInt16LE(2, 32);
    wave.writeUInt16LE(16, 34);
    wave.write('data', 36);
    wave.writeUInt32LE(wave.length - 44, 40);
    fs.mkdirSync(path.join(project, 'sound'));
    fs.writeFileSync(path.join(project, 'sound/intro.wav'), wave);
  }

  it('names a sound track before and during playback, and pauses without leaving the slide', async t => {
    const { page } = await deck(t, {
      start: '<img alt="Welcome" data-video="project/sound/intro.wav" data-video-start="click" ' +
        'style="position:absolute;left:200px;top:300px;width:120px;height:120px">',
      end: '<h1>End</h1>',
    }, undefined, undefined, soundProject);
    await show(page);
    const stage = mode('present', 'start');
    const button = `document.querySelector('${stage} .open-artifacts-clip-button')`;
    const audio = `document.querySelector('${stage} audio')`;
    const label = `document.querySelector('${stage} button[aria-label]')?.getAttribute('aria-label')`;
    const clickSound = async () => {
      const center = await page.evaluate(`(() => {
        const r = ${button}.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      })()`);
      await page.click(...center);
    };
    assert.ok(await page.waitFor(`${label} === 'Play sound: Welcome'`, 3000));
    await clickSound();
    assert.ok(await page.waitFor(`${audio}?.currentTime > 0 && ${label} === 'Pause sound: Welcome'`, 3500));
    await clickSound();
    assert.ok(await page.waitFor(`${audio}?.paused && ${label} === 'Play sound: Welcome'`, 2000));
    await clickSound();
    assert.ok(await page.waitFor(`!${audio}?.paused && ${label} === 'Pause sound: Welcome'`, 2000));
    assert.equal(await page.evaluate(`!!${button}.closest('[role="img"]')`), false);
    assert.deepEqual(await crashes(page), []);
  });

  it('keeps the display on during a show and lets it sleep again after', async t => {
    const { page } = await deck(t, { start: caption });
    await page.evaluate(`(() => {
      window.lights = { asked: 0, released: 0 };
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async kind => {
        window.lights.asked += kind === 'screen' ? 1 : 100;
        return { addEventListener: () => undefined, release: async () => { window.lights.released += 1; } };
      } } });
    })()`);
    await show(page);
    assert.ok(await page.waitFor('window.lights?.asked === 1'));
    assert.equal(await page.evaluate('window.lights.released'), 0);
    await page.press('Escape');
    assert.ok(await page.waitFor(`window.lights?.released === 1`));
    assert.equal(await page.evaluate('window.lights.asked'), 1);
    assert.deepEqual(page.problems, []);
  });

  it('sets the notes in their own window in a column of a readable width, in the middle', async t => {
    const { page } = await deck(t, { start: `${caption}<aside>${'A long line of notes. '.repeat(20)}\n\n- Point</aside>` });
    await page.evaluate(`{ const open = window.open; window.open = (...args) => (window.opened = open.apply(window, args)); }`);
    await show(page);
    const button = `document.querySelector('[data-present-controls] button[aria-label^="Show speaker notes"], button[aria-label^="Show speaker notes"]')`;
    assert.ok(await page.waitFor(`!!${button}`));
    const [x, y] = await page.evaluate(`(() => { const { left, top, width, height } = ${button}.getBoundingClientRect(); return [left + width / 2, top + height / 2]; })()`);
    await page.click(x, y);
    const field = `window.opened?.document.querySelector('[role="textbox"]')`;
    assert.ok(await page.waitFor(`${field}?.children.length >= 2`, 5000), 'the notes window did not open');
    const blocks = await page.evaluate(`(() => {
      window.opened.resizeTo?.(1800, 900);
      const field = ${field}, around = field.getBoundingClientRect();
      const leftEdge = around.left + field.clientLeft, rightEdge = leftEdge + field.clientWidth;
      return [...field.children].map(block => {
        const { left, right, width } = block.getBoundingClientRect();
        const style = window.opened.getComputedStyle(block);
        return { tag: block.tagName, width, most: parseFloat(style.maxWidth), off: Math.abs((left - leftEdge) - (rightEdge - right)), room: field.clientWidth };
      });
    })()`);
    assert.ok(blocks.some(({ tag }) => tag === 'UL'), JSON.stringify(blocks));
    for (const { width, most, off, room } of blocks) {
      assert.ok(most > 300 && width <= most + 1, `${width} wide, over ${most}`);
      assert.ok(off < 2, `off the middle by ${off} of ${room}`);
    }
    await page.evaluate('window.opened.close()');
    assert.deepEqual(page.problems, []);
  });

  it('reports sound and CSS animation omitted from PowerPoint without describing audio as a video', async t => {
    const { page } = await deck(t, {
      start: '<h1 class="ticker">News</h1>' +
        '<img alt="Music" data-video="project/sound/intro.wav" style="position:absolute;left:40px;top:400px;width:64px;height:64px">',
    }, undefined, undefined, soundProject);
    fs.mkdirSync(dir, { recursive: true });
    await browser.downloadsTo(dir);
    await page.evaluate(`document.querySelector('button[aria-label="Download"]').click()`);
    const pptx = `[...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent.trim() === 'PowerPoint, basic fonts')`;
    assert.ok(await page.waitFor(`!!${pptx}`));
    await page.evaluate(`(${pptx}).click()`);
    const details = `[...document.querySelectorAll('[data-toast] button')].find(b => b.textContent.trim() === 'Details')`;
    assert.ok(await page.waitFor(`!!${details}`, 8000));
    await page.evaluate(`(${details}).click()`);
    assert.ok(await page.waitFor(`!!document.querySelector('[role="dialog"] li')`, 3000));
    const notes = await page.evaluate(`[...document.querySelectorAll('[role="dialog"] li')].map(el => el.textContent).join(' ')`);
    assert.match(notes, /sound isn\u2019t included/i);
    assert.match(notes, /some animations aren\u2019t included/i);
    assert.doesNotMatch(notes, /Videos? (?:became|without|is saved)/i);
    assert.deepEqual(await crashes(page), []);
  });
});

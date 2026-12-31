// Drawings in a doc that can be read, in Chrome: the names along a chart's axis, the values at its marks, a line through
// missing values, the words of a diagram on coloured nodes, and what stands where a drawing cannot be drawn.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch } from './lib/browser.mjs';
import { cli } from './lib/cli.mjs';
import { chromeSkip, focusTaken } from './lib/editor.mjs';
import { until } from './lib/http.mjs';
import { install, removeTmp, tmpDir, typePath } from './lib/target.mjs';

const T = { timeout: 90000 };
const built = fs.existsSync(path.join(typePath('docs'), 'scripts/editors/docs/index.html'));

const chart = (title, definition, rows) => ({ definition: { kind: 'chart', source: 'rows', title, ...definition }, sources: { rows: { kind: 'data', data: rows } } });
const by = [{ type: 'band', column: 'name' }];
const bars = names => chart('Orders', { axes: { x: by }, marks: [{ type: 'bar', y: 'value' }] }, names.map((name, i) => ({ name, value: 20 + ((i * 37) % 60) })));
const REGIONS = ['North America', 'South America', 'Western Europe', 'Central and Eastern Europe', 'Middle East', 'Southeast Asia', 'Central Asia', 'Australia and Oceania'];
const SECTORS = ['Internationalization', 'Telecommunications', 'Pharmaceuticals', 'Transportation', 'Entertainment', 'Biotechnology', 'Semiconductors', 'Manufacturing', 'Construction', 'Agriculture', 'Hospitality'];
const CHANNELS = ['搜索引擎广告投放', '老用户口碑推荐', '线下行业活动', '合作伙伴导流', '内容营销与公众号', '短视频平台投放', '应用商店自然流量', '邮件与短信召回', '社群与直播活动'];

describe('docs in Chrome: drawings that can be read', { skip: chromeSkip() || (!built && 'docs is not built (npm run build)') }, () => {
  let docs, browser;

  before(async () => {
    const { dir } = install(typePath('docs'), 'docs');
    docs = cli(dir, { OPEN_ARTIFACTS_TYPE_SERVER_HOME: path.join(tmpDir('docs-charts-state'), 'state'), HOME: tmpDir('docs-charts-home'), OPEN_ARTIFACTS_USER: 'E2E' });
    browser = await launch({ width: 1100, height: 900 });
  });

  after(async () => {
    await browser?.close();
    await docs?.run(['stop']).catch(() => {});
    removeTmp();
  });

  /** A doc with these drawings one after the other, under `lead`. */
  async function make(name, visuals, lead = '# Drawings') {
    const root = path.join(tmpDir(`docs-charts-${name}`), 'doc');
    const ids = Object.keys(visuals);
    await docs.json(['create', root, JSON.stringify({
      name: 'Drawings',
      batch: ids.map(id => ({ verb: 'create', object: 'node', engine: 'widget', $lid: id, payload: { parent: { object: 'file', id: '$lid:f' }, visual: visuals[id] } })),
      doc: { markdown: [lead, ...ids.map(id => `<?oa block ${id}?>`), 'After them.'].join('\n\n'), blocks: Object.fromEntries(ids.map(id => [id, { type: 'embed', ref: `node/$lid:${id}` }])) },
    })]);
    return root;
  }

  async function open(root) {
    const { url } = await docs.json(['open', root, '--json']);
    const page = await browser.load(url, { ready: `document.querySelector('.doc-text')`, ignore: [/\/favicon\.ico$/] });
    const inDoc = expression => page.evaluate(`((document, window) => (${expression}))(...(frame => [frame.contentDocument, frame.contentWindow])(document.querySelector('iframe[name="open-artifacts-shell"]')))`);
    const middleOf = element => inDoc(`(() => {
      const outer = window.frameElement.getBoundingClientRect(), box = (${element}).getBoundingClientRect();
      return [outer.x + box.x + box.width / 2, outer.y + box.y + box.height / 2];
    })()`);
    const pointOf = async element => {
      await inDoc(`(${element}).scrollIntoView({ block: 'center' })`);
      return middleOf(element);
    };
    return {
      page,
      inDoc,
      sees: async (expression, message) => assert.ok(await until(async () => await inDoc(expression), 10000), message),
      hover: async element => page.hover(...await pointOf(element)),
      async click(element) {
        await page.click(...await pointOf(element));
        await focusTaken(page);
      },
      /** On a button that stands beside a picked part: the page stays where it is, as for a person who sees it there. */
      async clickHere(element) {
        await page.click(...await middleOf(element));
        await focusTaken(page);
      },
    };
  }

  /**
   * The names along the axis of drawing `n`, as this computer's fonts set them: their words, how many lines they take,
   * whether they are slanted, which touch each other, and which run past the drawing.
   */
  const namesOf = n => `(() => {
    const svg = document.querySelectorAll('.doc-embed svg')[${n}];
    const names = [...svg.querySelectorAll('text[data-column="name"]')];
    const corners = text => {
      const { x, y, width, height } = text.getBBox(), at = text.getScreenCTM();
      return [[x, y], [x + width, y], [x + width, y + height], [x, y + height]].map(([x, y]) => [at.a * x + at.c * y + at.e, at.b * x + at.d * y + at.f]);
    };
    // Two boxes are apart when the sides of one of them give a direction in which they do not meet.
    const apart = (a, b) => [a, b].some(box => [0, 1].some(i => {
      const [dx, dy] = [box[i + 1][0] - box[i][0], box[i + 1][1] - box[i][1]];
      const reach = c => c.map(([x, y]) => x * dx + y * dy);
      const [p, q] = [reach(a), reach(b)];
      return Math.max(...p) <= Math.min(...q) || Math.max(...q) <= Math.min(...p);
    }));
    const boxes = names.map(corners), frame = svg.getBoundingClientRect();
    return {
      words: names.map(name => name.textContent),
      lines: names.map(name => name.querySelectorAll('tspan').length || 1),
      slanted: names.filter(name => name.getAttribute('transform')?.startsWith('rotate(-45')).length,
      touching: boxes.flatMap((box, i) => boxes.slice(i + 1).flatMap((other, j) => apart(box, other) ? [] : [[names[i].textContent, names[i + 1 + j].textContent]])),
      outside: names.filter((name, i) => boxes[i].some(([x, y]) => x < frame.left || x > frame.right || y < frame.top || y > frame.bottom)).map(name => name.textContent),
    };
  })()`;

  it('long names under the bars are all there: on several lines, else slanted, each apart from the next', T, async () => {
    const root = await make('names', { regions: bars(REGIONS), sectors: bars(SECTORS), channels: bars(CHANNELS), teams: bars(Array.from({ length: 60 }, (_, i) => `Team ${String.fromCharCode(65 + (i % 26))}${'xyz'[Math.floor(i / 26)]}`)) });
    const doc = await open(root);
    await doc.sees(`document.querySelectorAll('.doc-embed svg').length === 4`, 'the charts are not drawn');
    const [regions, sectors, channels, teams] = [await doc.inDoc(namesOf(0)), await doc.inDoc(namesOf(1)), await doc.inDoc(namesOf(2)), await doc.inDoc(namesOf(3))];
    assert.deepEqual(regions.words, REGIONS);
    assert.deepEqual([Math.max(...regions.lines), regions.slanted], [3, 0]);
    assert.deepEqual(sectors.words, SECTORS);
    assert.deepEqual([Math.max(...sectors.lines), sectors.slanted], [1, SECTORS.length]);
    assert.deepEqual(channels.words, CHANNELS);
    assert.equal(channels.slanted, CHANNELS.length);
    for (const { touching, outside } of [regions, sectors, channels]) assert.deepEqual({ touching, outside }, { touching: [], outside: [] });
    // Slots narrower than a line of letters: some names go, and those that stay do not touch.
    assert.ok(teams.words.length < 20 && !teams.slanted && !teams.touching.length, JSON.stringify(teams));
    assert.deepEqual(doc.page.problems, []);

    // A name on several lines, or slanted, is one part of the drawing: ringed as a whole and commented on by its whole name.
    for (const [names, name] of [[REGIONS, 'Western Europe'], [SECTORS, 'Pharmaceuticals']]) {
      const root = await make('name', { orders: bars(names) });
      const doc = await open(root);
      await doc.sees(`!!document.querySelector('.doc-embed svg')`, 'the chart is not drawn');
      const label = `[...document.querySelectorAll('.doc-embed svg text[data-column="name"]')].find(text => text.textContent === '${name}')`;
      await doc.click(label);
      await doc.sees(`(() => {
        const ring = document.querySelector('.doc-visual-ring-picked:not([hidden])')?.getBoundingClientRect(), box = (${label}).getBoundingClientRect();
        return !!ring && ring.left <= box.left && ring.right >= box.right && ring.top <= box.top && ring.bottom >= box.bottom;
      })()`, `${name} is not ringed as a whole`);
      await doc.clickHere(`document.querySelector('[data-visual-bar][data-on-part] button[aria-label="Comment"]')`);
      await doc.sees(`document.activeElement?.matches('[data-comment-composer] textarea[placeholder^="Comment"]')`, `no comment box for ${name}`);
      await doc.page.type('Say this one');
      await doc.page.press('Enter');
      const quoted = async () => JSON.stringify((await docs.json(['comments', root, '--json'])).threads.find(thread => JSON.stringify(thread).includes('Say this one')) ?? null);
      assert.ok(await until(async () => (await quoted()).includes(name), 8000), `the comment does not quote ${name}: ${await quoted()}`);
      assert.deepEqual(doc.page.problems, []);
    }
  });

  it('the value of a short bar stands off its bar, and a line’s value on a bar has a ground under it', T, async () => {
    const values = [{ kind: 'column', column: 'value' }];
    const rows = change => ['East', 'West', 'North', 'South', 'Central', 'Online'].map((name, i) => ({ name, value: change[i] }));
    const doc = await open(await make('values', {
      upright: chart('Change', { axes: { x: by }, marks: [{ type: 'bar', y: 'value', labels: values }] }, rows([62, -7, 40, -3, -9, 55])),
      lying: chart('Change', { orient: 'horizontal', axes: { x: by }, marks: [{ type: 'bar', y: 'value', labels: values }] }, rows([62, -2, 40, -3, -1, 55])),
      target: chart('Orders and target', { axes: { x: by }, marks: [{ type: 'bar', y: 'value' }, { type: 'line', y: 'target', title: 'Target', labels: [{ kind: 'column', column: 'target' }] }] },
        [['One', 40, 30], ['Two', 80, 45], ['Three', 30, 50], ['Four', 90, 55], ['Five', 70, 60]].map(([name, value, target]) => ({ name, value, target }))),
    }));
    await doc.sees(`document.querySelectorAll('.doc-embed svg').length === 3`, 'the charts are not drawn');
    for (const n of [0, 1]) {
      const over = await doc.inDoc(`(() => {
        const svg = document.querySelectorAll('.doc-embed svg')[${n}];
        const boxes = selector => [...svg.querySelectorAll(selector)].map(element => ({ words: element.textContent, box: element.getBBox() }));
        const marks = boxes('rect[data-row]');
        const labels = boxes('text[data-column="value"]').map(({ words, box }) => ({ words, x: box.x, y: box.y + 3, width: box.width, height: box.height - 6 }));
        return { said: labels.length, over: labels.filter(label => marks.some(({ box }) => label.x < box.x + box.width && label.x + label.width > box.x && label.y < box.y + box.height && label.y + label.height > box.y)).map(label => label.words) };
      })()`);
      assert.deepEqual(over, { said: 6, over: [] });
    }
    const grounds = await doc.inDoc(`[...document.querySelectorAll('.doc-embed svg')[2].querySelectorAll('text[data-column="target"]')].map(text => {
      const under = text.previousElementSibling, box = text.getBBox();
      if (under?.getAttribute('fill') !== '#fff') return [text.textContent, null];
      const ground = under.getBBox();
      return [text.textContent, ground.x <= box.x && ground.x + ground.width >= box.x + box.width];
    })`);
    assert.deepEqual(grounds, [['30', true], ['45', true], ['50', null], ['55', true], ['60', true]]);
    assert.deepEqual(doc.page.problems, []);
  });

  it('a line goes on past an empty row when another row of that day has a value, and breaks where none has', T, async () => {
    const days = [['2026-01-01', 10], ['2026-01-02', null], ['2026-01-02', 20], ['2026-01-03', null], ['2026-01-04', 30]];
    const doc = await open(await make('gaps', { readings: chart('Readings', { axes: { x: [{ type: 'time', column: 'day', period: 'day' }] }, marks: [{ type: 'line', y: 'value' }] }, days.map(([day, value]) => ({ day, value }))) }));
    await doc.sees(`!!document.querySelector('.doc-embed svg circle')`, 'the chart is not drawn');
    const joined = await doc.inDoc(`(() => {
      const svg = document.querySelector('.doc-embed svg'), dots = [...svg.querySelectorAll('circle')];
      const at = (x, y) => dots.findIndex(dot => Math.abs(dot.cx.baseVal.value - x) < 0.1 && Math.abs(dot.cy.baseVal.value - y) < 0.1);
      return { dots: dots.length, lines: [...svg.querySelectorAll('line[stroke-width="2"]')].map(({ x1, y1, x2, y2 }) => [at(x1.baseVal.value, y1.baseVal.value), at(x2.baseVal.value, y2.baseVal.value)]) };
    })()`);
    assert.deepEqual(joined, { dots: 3, lines: [[0, 1]] });
    assert.deepEqual(doc.page.problems, []);
  });

  const FLOW = ['# Diagram', '', '```mermaid', 'flowchart LR', '  A[Dark ground] --> B[Light ground] --> C[Own words] --> D[Plain]', '  style A fill:#1a1a1a', '  style B fill:#ffff00', '  style C fill:#1a1a1a,color:#ff8080', '```'].join('\n');
  const LETTERS = `[...document.querySelectorAll('svg .node .nodeLabel')].map(label => [label.textContent.trim(), getComputedStyle(label.querySelector('p, span') ?? label).color])`;

  it('the words of a diagram node suit the colour it is given, in the light theme, in the dark one and in a file', T, async () => {
    const root = await make('diagram', {}, FLOW);
    const doc = await open(root);
    const letters = async () => Object.fromEntries(await doc.inDoc(LETTERS.replace('getComputedStyle', 'window.getComputedStyle')));
    const shown = async (expected, theme) => {
      let last;
      assert.ok(await until(async () => JSON.stringify((last = await letters())) === JSON.stringify(expected), 15000), `${theme}: ${JSON.stringify(last)}`);
    };
    const light = { 'Dark ground': 'rgb(255, 255, 255)', 'Light ground': 'rgba(0, 0, 0, 0.9)', 'Own words': 'rgb(255, 128, 128)', Plain: 'rgba(0, 0, 0, 0.9)' };
    await shown(light, 'light');
    await doc.page.colorScheme('dark');
    await shown({ 'Dark ground': 'rgba(255, 255, 255, 0.93)', 'Light ground': 'rgb(11, 11, 11)', 'Own words': 'rgba(255, 255, 255, 0.93)', Plain: 'rgba(255, 255, 255, 0.93)' }, 'dark');
    await doc.page.colorScheme('');
    assert.deepEqual(doc.page.problems, []);

    const out = tmpDir('docs-charts-out');
    const env = { CHROME_PATH: findChrome() };
    const html = path.join(out, 'diagram.html');
    assert.equal((await docs.run(['export', root, '--format', 'html', '--out', html], { env })).code, 0);
    const file = await browser.load(pathToFileURL(html).href, { ready: `document.querySelector('svg .node')` });
    assert.deepEqual(Object.fromEntries(await file.evaluate(LETTERS)), light);

    // The picture in the Word file: light letters on the dark node.
    const docx = path.join(out, 'diagram.docx');
    assert.equal((await docs.run(['export', root, '--format', 'docx', '--out', docx], { env })).code, 0);
    const picture = execFileSync('unzip', ['-Z1', docx], { encoding: 'utf8' }).split('\n').find(name => /^word\/media\/.*\.png$/.test(name));
    assert.ok(picture, 'no picture in the Word file');
    const bytes = execFileSync('unzip', ['-p', docx, picture], { maxBuffer: 1 << 26 }).toString('base64');
    const node = await file.evaluate(`(async () => {
      const image = new Image();
      image.src = 'data:image/png;base64,${bytes}';
      await image.decode();
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
      const paint = canvas.getContext('2d');
      paint.drawImage(image, 0, 0);
      const { data } = paint.getImageData(0, 0, canvas.width, canvas.height);
      const near = (i, [r, g, b]) => data[i + 3] > 250 && Math.abs(data[i] - r) + Math.abs(data[i + 1] - g) + Math.abs(data[i + 2] - b) < 30;
      // The first node on its middle rows, from its left edge to where it ends.
      const row = Math.round(canvas.height / 2), dark = x => near((row * canvas.width + x) * 4, [26, 26, 26]);
      const columns = Array.from({ length: canvas.width }, (_, x) => x), first = columns.find(dark);
      let light = 0;
      for (let y = row - 12; y <= row + 12; y++) for (let x = first; x < first + canvas.width / 6; x++) if (near((y * canvas.width + x) * 4, [255, 255, 255])) light++;
      return { first, light };
    })()`);
    assert.ok(node.first !== undefined && node.light > 40, `the words of the dark node are not light in the picture: ${JSON.stringify(node)}`);
  });

  it('a chart that cannot be drawn says why, and copies its code', T, async () => {
    const root = await make('broken', { orders: chart('Orders', { axes: { x: by }, marks: [{ type: 'bar', y: 'value' }] }, [{ name: 'May', value: 4 }, { name: 'June', value: 8 }]) });
    await docs.run(['stop']);
    // The column a mark draws is gone from its rows, as a source that changed under it leaves it.
    const file = path.join(root, 'doc/doc.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const [item] = Object.values(saved.visuals);
    item.visual = JSON.parse(item.code);
    item.visual.definition.marks[0].y = 'refunds';
    item.code = JSON.stringify(item.visual);
    fs.writeFileSync(file, JSON.stringify(saved));

    const doc = await open(root);
    const card = `document.querySelector('.doc-embed .doc-visual-failure')`;
    await doc.sees(`!!${card}`, 'nothing says that it cannot be drawn');
    assert.equal(await doc.inDoc(`${card}.querySelector('.doc-visual-failure-title').textContent`), 'A chart couldn’t be drawn.');
    assert.match(await doc.inDoc(`${card}.querySelector('.doc-visual-failure-reason').textContent`), /refunds/);
    await doc.page.cdp('Browser.grantPermissions', { origin: new URL(await doc.page.evaluate('location.href')).origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
    await doc.click(`${card}.querySelector('button')`);
    assert.equal(await doc.inDoc(`${card}.querySelector('button').textContent`), 'Copy code');
    assert.ok(await until(async () => (await doc.page.evaluateAll(`[...document.querySelectorAll('[data-toast]')].some(toast => toast.innerText.includes('Code copied'))`)).includes(true), 5000), 'it does not say that the code was copied');
    assert.deepEqual(JSON.parse(await doc.inDoc('window.navigator.clipboard.readText()')), item.visual);
    // The rest of the doc is there, and a press on the button left the drawing where it was.
    assert.equal(await doc.inDoc(`[...document.querySelectorAll('.doc-text > p')].at(-1).textContent`), 'After them.');
    assert.deepEqual(doc.page.problems, []);
  });
});

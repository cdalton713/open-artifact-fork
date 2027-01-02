// The pages the suites put in their artifacts (lib/sample-pages.mjs, fixtures/sample-pages/), each opened in Chrome from
// a server of its own. Skipped, and says why, with --no-browser or without Chrome.
//
//  Every page: a title no other has and one heading; at 1280 and at 375 pixels nothing runs off the side; it asks for
//  nothing but itself and nothing goes wrong in it; and what it has to press works (a real click changes what it says).
//  OA_E2E_SHOTS=<folder> saves a picture of each.
//
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { findChrome, launch, screenshots } from './lib/browser.mjs';
import { until } from './lib/http.mjs';
import { SAMPLE_PAGES, samplePage } from './lib/sample-pages.mjs';
import { browserOff } from './lib/target.mjs';

const T = { timeout: 60000 };
const text = selector => `document.querySelector(${JSON.stringify(selector)}).textContent`;

/** For each page: what to press, what to read, and what it says before and after. */
const PRESS = {
  'field-notes': { press: 'th:first-child button', read: text('tbody td'), says: ['Teal', 'Grey heron'] },
  garden: { press: '.plot .d', read: text('#told'), says: ['Pick a bed to read its note.', 'Leeks and lettuce share: the lettuce is eaten before the leeks need the room.'] },
  'launch-plan': { press: 'tbody tr:last-child button', read: text('#done'), says: ['2', '3'] },
  'reading-log': { press: '.pick [data-kind="fact"]', read: text('#shown'), says: ['5', '2'] },
  recipe: { press: '#more', read: text('[data-per]'), says: ['800 克', '1000 克'] },
  trip: { press: '.pack label:last-child', read: text('#packed'), says: ['2 of 6 packed', '3 of 6 packed'] },
  workshop: { press: 'details:nth-of-type(2) summary', read: "String(document.querySelectorAll('details')[1].open)", says: ['false', 'true'] },
};

const skip = browserOff ? 'E2E_BROWSER=0' : findChrome() ? false : 'no Chrome found (set E2E_CHROME)';

describe('the sample pages of the suites', { skip }, () => {
  const ctx = {};
  const shots = screenshots();

  before(async () => {
    ctx.server = createServer((req, res) => {
      const name = decodeURIComponent(req.url.slice(1));
      if (!SAMPLE_PAGES.includes(name)) return void res.writeHead(req.url === '/favicon.ico' ? 204 : 404).end();
      res.writeHead(200, { 'content-type': 'text/html' }).end(samplePage(name));
    });
    await new Promise(resolve => ctx.server.listen(0, '127.0.0.1', resolve));
    ctx.origin = `http://127.0.0.1:${ctx.server.address().port}`;
    ctx.browser = await launch({ width: 1280, height: 900 });
  });

  after(async () => {
    await ctx.browser?.close();
    ctx.server?.close();
  });

  it('are different pages, each with something to press', () => {
    assert.deepEqual(Object.keys(PRESS).sort(), SAMPLE_PAGES, 'a new page needs its line in PRESS');
    const titles = SAMPLE_PAGES.map(name => /<title>(.+)<\/title>/.exec(samplePage(name))?.[1]);
    assert.equal(new Set(titles.filter(Boolean)).size, SAMPLE_PAGES.length, titles.join(' | '));
  });

  for (const name of SAMPLE_PAGES) {
    it(name, T, async () => {
      const page = await ctx.browser.load(`${ctx.origin}/${name}`, { ready: "document.readyState === 'complete'" });
      const { press, read, says } = PRESS[name];
      assert.equal(await page.evaluate("document.querySelectorAll('h1').length"), 1);
      for (const width of [375, 1280]) {
        await page.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
        assert.ok(await page.waitFor(`innerWidth === ${width}`, 5000));
        assert.ok(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), `runs off the side at ${width} pixels`);
        await shots(page, `sample-${name}-${width}.png`);
      }
      assert.equal(await page.evaluate(read), says[0]);
      const [x, y] = await page.evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(press)});
        button.scrollIntoView({ block: 'center' });
        const box = button.getBoundingClientRect();
        return [box.x + box.width / 2, box.y + box.height / 2];
      })()`);
      await page.click(x, y);
      assert.ok(await until(async () => (await page.evaluate(read)) === says[1], 5000), `after the click it says ${await page.evaluate(read)}`);
      assert.deepEqual([...page.urls].filter(url => !url.startsWith(`${ctx.origin}/`)), [], 'asks for nothing outside itself');
      assert.deepEqual(page.problems, []);
      await page.close();
    });
  }
});

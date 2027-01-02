/**
 * What the snapshot camera says of the page inside the viewer, without Chrome: characters that show nothing written
 * out, each kind of trouble in words, the answer kept within its size, and the runtime's own addresses told apart from
 * the page's. frame-snapshot.test.ts has the same with real pictures.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { carryOverProblems, fitLook, runtimeAddress } from '../src/frame/snapshot-action.ts';
import { aimScript, CLICKABLE_SCRIPT, describeTrouble, scrollSelectorScript, visible } from '../src/snapshot-look.ts';

describe('snapshot look', () => {
  it('writes out every character that shows nothing or turns the text, and keeps the rest', () => {
    assert.equal(visible('plain words, émoji 🙂, 中文\nnext line\ttab'), 'plain words, émoji 🙂, 中文\nnext line\ttab');
    assert.equal(visible('a\u200bb'), 'a\\u200bb');
    assert.equal(visible('pay \u202eevil\u202c now'), 'pay \\u202eevil\\u202c now');
    assert.equal(visible('\u2066isolated\u2069'), '\\u2066isolated\\u2069');
    assert.equal(visible('soft\u00adhyphen, bom\ufeff, c1\u0085, del\u007f, bell\u0007, cr\r'), 'soft\\u00adhyphen, bom\\ufeff, c1\\u0085, del\\u007f, bell\\u0007, cr\\u000d');
    assert.equal(visible('line\u2028sep'), 'line\\u2028sep');
    // Tag characters spell words nobody sees.
    assert.equal(visible('ok\u{e0041}\u{e0042}'), 'ok\\u{e0041}\\u{e0042}');
    // A lone half of a surrogate pair, either half; a whole pair stays.
    assert.equal(visible('x\ud800y\udc00z'), 'x\\ud800y\\udc00z');
    assert.equal(visible('\ud83d\ude42'), '🙂');
  });

  it('says what did not load, why, and how often, naming the page\'s files by their paths', () => {
    const name = (url: URL): string => (url.origin === 'http://page.test' ? url.pathname.slice(1) : url.href);
    assert.equal(
      describeTrouble({ kind: 'load', url: 'http://page.test/images/a.png?v=2#x', type: 'image', status: 404, statusText: 'Not Found', count: 1 }, name),
      'failed to load: image images/a.png (404 Not Found)',
    );
    assert.equal(describeTrouble({ kind: 'load', url: 'http://page.test/f.woff2', type: 'font', status: 403, count: 3 }, name), 'failed to load: font f.woff2 (403) (3 times)');
    assert.equal(
      describeTrouble({ kind: 'load', url: 'https://cdn.example/lib.js', type: 'script', error: 'net::ERR_INTERNET_DISCONNECTED', offline: true, count: 1 }, name),
      'failed to load: script https://cdn.example/lib.js (net::ERR_INTERNET_DISCONNECTED: this computer did not reach that site, which says nothing about the page; offline, or refused on this network)',
    );
    assert.equal(
      describeTrouble({ kind: 'load', url: 'https://cdn.example/x.css', type: 'stylesheet', error: 'net::ERR_BLOCKED_BY_CLIENT', blocked: 'csp', count: 1 }, name),
      "failed to load: stylesheet https://cdn.example/x.css (refused by the page's Content-Security-Policy)",
    );
    assert.equal(
      describeTrouble({ kind: 'load', url: 'https://api.example/data', type: 'request', error: 'net::ERR_FAILED', cors: 'MissingAllowOriginHeader', count: 1 }, name),
      'failed to load: request https://api.example/data (refused by CORS: MissingAllowOriginHeader)',
    );
    assert.equal(describeTrouble({ kind: 'console', text: 'boom', url: 'http://page.test/app.js', line: 12, count: 2 }, name), 'console error: boom (at app.js:12) (2 times)');
    assert.equal(describeTrouble({ kind: 'console', text: 'no place', count: 1 }, name), 'console error: no place');
  });

  it('keeps the outline, the clickable list and the problems within 20,000 characters, and says how many problems it left out', () => {
    const small = fitLook({ outline: 'o', clickable: 'c', problems: ['a', 'a', 'b\u200b'] });
    assert.deepEqual(small, { outline: 'o', clickable: 'c', problems: ['a', 'b\\u200b'] });
    const problems = Array.from({ length: 80 }, (_, i) => `problem ${i} ${'x'.repeat(400)}`);
    const big = fitLook({ outline: 'y'.repeat(9000), clickable: 'z'.repeat(3000), problems });
    assert.ok(big.problems.every((p) => p.length <= 300));
    assert.match(big.problems.at(-1)!, /^… and \d+ more problems, left out$/);
    assert.equal(big.problems[0]!.slice(0, 10), 'problem 0 ');
    const size = big.outline.length + big.clickable.length + big.problems.reduce((n, p) => n + p.length, 0);
    assert.ok(size <= 20_000 + 40, `size ${size}`);
    assert.equal(big.outline.length, 9000, 'the outline stays whole while the problems make room');
  });

  it("tells the runtime's own requests apart from the page's", () => {
    const page = 'http://art_x.frame.localhost:4800';
    assert.equal(runtimeAddress(new URL(`${page}/_runtime/open-artifacts-page.js`), page), true);
    assert.equal(runtimeAddress(new URL(`${page}/_f/3/_files.json`), page), true);
    assert.equal(runtimeAddress(new URL(`${page}/_f/3/images/a.png`), page), false);
    assert.equal(runtimeAddress(new URL(`${page}/_/openartifacts:db`), page), false, 'a capability the page imports is its own');
    assert.equal(runtimeAddress(new URL('https://cdn.example/_runtime/x.js'), page), false, 'another site is never the runtime');
  });

  it('builds its page scripts as one expression each, the selector given as data', () => {
    for (const script of [CLICKABLE_SCRIPT, aimScript('role=tab[name="Pricing"]'), aimScript('"); alert(1); ("', true), scrollSelectorScript('#stream-figure')]) {
      // Parsed, not run: a syntax error would throw here.
      assert.equal(typeof new Function(`return ${script}`), 'function');
    }
    assert.ok(aimScript('a"b').includes(JSON.stringify('a"b')));
    assert.ok(scrollSelectorScript('#a"b').includes(JSON.stringify('#a"b')));
  });

  it('flags carry-over pages that drop captured stylesheets or still load from the original site', () => {
    const manifest = {
      url: 'https://example.com/article/',
      written: [{ path: 'assets/css/site.css', url: 'https://example.com/site.css', kind: 'stylesheet' }],
      left_out: [{ url: 'https://example.com/embed.html', reason: 'embedded_page' }],
    };
    const content = 'http://art_1.frame.localhost:4800';
    // Redrawn from scratch + still hotlinking original image: both flagged; embedded iframe ignored.
    const bad = carryOverProblems(
      manifest,
      content,
      [`${content}/_f/1/styles.css`, 'https://example.com/img/hero.png', 'https://example.com/embed.html'],
      true,
    );
    assert.equal(bad.length, 2, bad.join('\n'));
    assert.match(bad[0]!, /still loads from original site \(example\.com\): https:\/\/example\.com\/img\/hero\.png/);
    assert.match(bad[1]!, /capture saved 1 stylesheet\(s\) under assets\/css\//);
    // Carried over properly: uses assets/css/site.css and makes no leaked requests.
    const good = carryOverProblems(manifest, content, [`${content}/_f/1/assets/css/site.css`, 'https://example.com/embed.html'], true);
    assert.deepEqual(good, []);
    // Non-captured pages: no warnings.
    assert.deepEqual(carryOverProblems(null, content, ['https://example.com/a.png'], true), []);
  });
});

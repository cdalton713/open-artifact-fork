import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { embeddedFontCss } from '../src/font-embed.ts';
import { requestedFamilies, SilentAddresses } from '../src/fonts.ts';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** A document whose linked sheets hide their rules, as sheets of another origin do. */
function linking(...hrefs: string[]): Document {
  const styleSheets = hrefs.map((href) => ({
    href,
    get cssRules(): never {
      throw new Error('SecurityError');
    },
  }));
  return { styleSheets, adoptedStyleSheets: [], baseURI: 'http://localhost/', documentElement: { textContent: '' } } as object as Document;
}

function serve(answer: (url: string) => Response | 'silence'): string[] {
  const asked: string[] = [];
  globalThis.fetch = async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    const response = answer(url);
    if (response === 'silence') throw new DOMException('timed out', 'TimeoutError');
    return response;
  };
  return asked;
}

describe('a stylesheet that cannot be read', () => {
  it('is reported with the families its address asks for', async () => {
    serve(() => new Response('', { status: 500 }));
    const fonts = await embeddedFontCss(linking('https://fonts.test/css2?family=Inter:wght@400;700&family=Noto+Serif'));
    assert.deepEqual(fonts.skipped, ['Inter', 'Noto Serif']);
    assert.equal(fonts.unreadSheet, true);
  });

  it('is reported without names when its address holds none', async () => {
    serve(() => new Response('', { status: 404 }));
    const fonts = await embeddedFontCss(linking('https://x.test/a.css'));
    assert.deepEqual(fonts.skipped, []);
    assert.equal(fonts.unreadSheet, true);
  });

  it('is not reported when it was read', async () => {
    serve(() => new Response('body{margin:0}'));
    assert.deepEqual(await embeddedFontCss(linking('https://ok.test/css?family=Lora')), { css: '', skipped: [] });
  });
});

describe('a font server that does not answer', () => {
  it('is waited for once in an export, and again in the next one', async () => {
    const asked = serve(() => 'silence');
    const silent = new SilentAddresses();
    await embeddedFontCss(linking('https://hung.test/css?family=A'), { silent });
    const second = await embeddedFontCss(linking('https://hung.test/css?family=B'), { silent });
    assert.equal(asked.length, 1);
    assert.deepEqual(second.skipped, ['B']);
    await embeddedFontCss(linking('https://hung.test/css?family=B'), { silent: new SilentAddresses() });
    assert.equal(asked.length, 2);
  });

  it('is asked again after an error it did answer with', async () => {
    const asked = serve(() => new Response('', { status: 404 }));
    const silent = new SilentAddresses();
    await embeddedFontCss(linking('https://there.test/1.css'), { silent });
    await embeddedFontCss(linking('https://there.test/1.css'), { silent });
    assert.equal(asked.length, 2);
  });
});

describe('the memory of silent addresses', () => {
  it('passes over only the address that hung on a server that had answered', () => {
    const silent = new SilentAddresses();
    silent.answered('https://a.test/ok.woff2');
    silent.timedOut('https://a.test/slow.woff2');
    assert.equal(silent.has('https://a.test/slow.woff2'), true);
    assert.equal(silent.has('https://a.test/other.woff2'), false);
  });

  it('keeps web addresses of a sensible length only, and no more than 256', () => {
    const silent = new SilentAddresses();
    for (const address of ['data:font/woff2,AAAA', `https://long.test/${'x'.repeat(300)}`]) {
      silent.timedOut(address);
      assert.equal(silent.has(address), false);
    }
    for (let index = 0; index <= 256; index++) silent.timedOut(`https://h${index}.test/f`);
    assert.equal(silent.has('https://h255.test/g'), true);
    assert.equal(silent.has('https://h256.test/f'), false);
  });
});

describe('the families a font stylesheet address asks for', () => {
  it('reads both address forms', () => {
    assert.deepEqual(requestedFamilies('https://fonts.test/css?family=Open%20Sans:400|Roboto+Mono'), ['Open Sans', 'Roboto Mono']);
    assert.deepEqual(requestedFamilies('https://fonts.test/styles.css?family=Lora'), []);
    assert.deepEqual(requestedFamilies('not an address'), []);
  });
});

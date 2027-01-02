import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chooseLink, linkName, linkedPage, pageLinkScript, pageMayOpen, watchLinks, type LinkWindow, type PageLinkMessage } from '../src/own-pages/own-page-links.ts';

const root = 'http://127.0.0.1:4000/a/project/';
const page = `${root}guides/voice.html`;
const choose = (written: string, download: string | null = null) => chooseLink(written, new URL(written, page).href, download, page);

describe('a link in an own page', () => {
  it('hands another site, mail and telephone to the editor for review', () => {
    for (const url of ['https://example.com/a', 'http://example.com/', 'mailto:a@example.com', 'tel:+100']) assert.equal(choose(url).kind, 'outside', url);
    assert.equal(choose('https://example.com/x.zip', 'x.zip').kind, 'outside');
  });

  it('only opens independent sites and addressed mail with supported fields', () => {
    const canOpen = (url: string) => pageMayOpen(url, 'editor.sample.test');
    for (const url of ['https://example.org/a', 'http://example.org', 'mailto:one@example.org,two@example.org?subject=Hi&body=Hello%20there']) {
      assert.equal(canOpen(url), true, url);
    }
    for (const url of ['tel:+100', 'mailto:words', 'mailto:x@example.org?other=1', 'https://example.org./', 'https://editor.sample.test:4000/',
      'https://sample.test/', 'https://images.sample.test/', 'https://user@example.org/', 'file:///tmp/x', 'about:blank', 'not a URL']) {
      assert.equal(canOpen(url), false, url);
    }
  });

  it('stays in the page for no address, an anchor, or its own address', () => {
    assert.deepEqual(choose(''), { kind: 'within', hash: '' });
    assert.deepEqual(choose('#tone'), { kind: 'within', hash: '#tone' });
    assert.deepEqual(choose('voice.html#tone'), { kind: 'within', hash: '#tone' });
    assert.deepEqual(choose('voice.html'), { kind: 'within', hash: '' });
  });

  it('goes to a page for HTML, a folder or an address with no extension', () => {
    assert.deepEqual(choose('../welcome.html'), { kind: 'page', url: `${root}welcome.html` });
    assert.deepEqual(choose('motion/'), { kind: 'page', url: `${root}guides/motion/index.html` });
    assert.deepEqual(choose('motion'), { kind: 'page', url: `${root}guides/motion` });
    assert.equal(choose('old.HTM').kind, 'page');
  });

  it('saves other files and anything marked for download', () => {
    assert.deepEqual(choose('kit%20one.zip'), { kind: 'save', url: `${root}guides/kit%20one.zip`, filename: 'kit one.zip' });
    assert.deepEqual(choose('welcome.html', ''), { kind: 'save', url: `${root}guides/welcome.html`, filename: 'welcome.html' });
    assert.deepEqual(choose('data:text/plain,hi', 'hi.txt'), { kind: 'save', url: 'data:text/plain,hi', filename: 'hi.txt' });
    assert.deepEqual(choose('data:text/plain,hi'), { kind: 'leave' });
    assert.deepEqual(choose('blob:demo', ''), { kind: 'save', url: 'blob:demo', filename: 'download' });
    assert.equal(choose('#part', 'part.txt').kind, 'save');
  });

  it('leaves other schemes to the browser', () => {
    assert.equal(choose('javascript:void 0').kind, 'leave');
  });

  it('names a file as a person reads it', () => {
    assert.equal(linkName(`${root}my%20page.html#part`), 'my page.html');
    assert.equal(linkName(`${root}50%.html`), '50%.html');
  });

  it('finds the page a link leads to', () => {
    const pages = ['welcome.html', 'guides/welcome.html'];
    assert.equal(linkedPage(`${root}welcome.html`, root, pages), 'welcome.html');
    assert.equal(linkedPage(`${root}guides/welcome.html`, root, pages), 'guides/welcome.html');
    assert.equal(linkedPage('http://127.0.0.1:4000/guides/welcome.html', root, pages), 'guides/welcome.html');
    assert.equal(linkedPage(root + 'guides/missing/welcome.html', root, pages), null);
    assert.equal(linkedPage(root + 'guides/welcome.html', root, ['welcome.html']), null);
    assert.equal(linkedPage('http://127.0.0.1:4000/other/welcome.html', root, pages), null);
    assert.equal(linkedPage('https://example.org/a/project/welcome.html', root, pages), null);
    assert.equal(linkedPage(`${root}missing.html`, root, pages), null);
  });
});

function frame(files: Record<string, string> = {}, version: number | null = null) {
  const log: (string | PageLinkMessage)[] = [];
  let listener: (event: Parameters<Parameters<LinkWindow['addEventListener']>[1]>[0]) => void = () => {};
  class Anchor {
    localName = 'a';
    baseURI = page;
    isConnected = false;
    own: (typeof listener)[] = [];
    attributes: Record<string, string>;
    constructor(attributes: Record<string, string>) {
      this.attributes = attributes;
    }
    getAttribute(name: string): string | null {
      return this.attributes[name] ?? null;
    }
    addEventListener(_type: 'click', added: typeof listener): void {
      if (!this.own.includes(added)) this.own.push(added);
    }
    click(): void {
      this.dispatchEvent(new Event('click'));
    }
    dispatchEvent(_event: Event): boolean {
      for (const added of this.own.splice(0)) added(press(this));
      return true;
    }
  }
  let prevented = false;
  const press = (target: Anchor, defaultPrevented = false) => ({
    type: 'click',
    defaultPrevented,
    preventDefault: () => {
      prevented = true;
    },
    composedPath: () => [{}, target],
  });
  const view: LinkWindow = {
    addEventListener: (_type, added) => {
      listener = added;
    },
    location: {
      set hash(value: string) {
        log.push(`hash ${value}`);
      },
      get hash() {
        return '';
      },
    },
    scrollTo: () => log.push('top'),
    fetch: async (url) => ({ ok: url in files, blob: async () => new Blob([files[url]!]) }),
    HTMLAnchorElement: Anchor,
  };
  watchLinks(view, page, (message) => log.push(message), chooseLink, version);
  return {
    log,
    anchor: (attributes: Record<string, string>) => new Anchor(attributes),
    press(target: Anchor, defaultPrevented = false): boolean {
      prevented = false;
      listener(press(target, defaultPrevented));
      return prevented;
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('the link watch in the frame', () => {
  it('moves within the page itself and passes other presses on', () => {
    const { log, anchor, press } = frame();
    assert.equal(press(anchor({ href: '#tone' })), true);
    assert.equal(press(anchor({ href: '#' })), true);
    assert.equal(press(anchor({ href: '../welcome.html' })), true);
    assert.deepEqual(log, ['hash #tone', 'top', { kind: 'page', url: `${root}welcome.html` }]);
  });

  it('leaves a press the page has taken, and an anchor with no address', () => {
    const { log, anchor, press } = frame();
    assert.equal(press(anchor({ href: 'kit.zip' }), true), false);
    assert.equal(press(anchor({ name: 'here' })), false);
    assert.deepEqual(log, []);
  });

  it('asks the editor for the same revision when following a file link in history', () => {
    const { log, anchor, press } = frame({}, 24);
    press(anchor({ href: '../brand.txt' }));
    assert.deepEqual(log, [{ kind: 'project', filename: 'brand.txt', url: root + 'brand.txt', version: 24 }]);
  });

  it('fetches a file to save, and says when it cannot', async () => {
    const { log, anchor, press } = frame({ [`${root}guides/kit.txt`]: 'kit' });
    press(anchor({ href: 'kit.txt' }));
    press(anchor({ href: 'gone.txt', download: 'spare.txt' }));
    await settle();
    await settle();
    const saved = log.find((entry) => typeof entry !== 'string' && entry.kind === 'save');
    assert.ok(saved && typeof saved !== 'string' && saved.kind === 'save');
    assert.equal(await saved.file.text(), 'kit');
    assert.deepEqual(log.filter((entry) => entry !== saved), [{ kind: 'unsaved', filename: 'spare.txt' }]);
  });

  it('hears a press a script sends to a link outside the page', () => {
    const { log, anchor } = frame();
    anchor({ href: 'https://example.com/' }).click();
    anchor({ href: 'https://example.com/b' }).dispatchEvent(new Event('click'));
    assert.deepEqual(log, [{ kind: 'outside', url: 'https://example.com/' }, { kind: 'outside', url: 'https://example.com/b' }]);
  });

  it('is injected with everything it needs', () => {
    const script = pageLinkScript(page, 'page-1');
    const source = script.slice('<script>'.length, -'</script>'.length);
    let added = false;
    const window = { addEventListener: () => (added = true), HTMLAnchorElement: { prototype: {} } };
    new Function('window', 'parent', source)(window, {});
    assert.equal(added, true);
    assert.equal(script.indexOf('</script>'), script.length - '</script>'.length);
  });
});

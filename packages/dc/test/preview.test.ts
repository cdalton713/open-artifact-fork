import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { previewCss, previewFragment, previewPage, writingBoard } from '../src/preview.ts';
import { previewFeed } from '../src/preview-stream.ts';
import { renderTemplate } from '../src/render.ts';

function markup(source: string) {
  const page = previewPage(source);
  assert.ok(page);
  return renderToStaticMarkup(renderTemplate(page.model, page.values, {
    importComponent() { throw new Error('asked for an import'); },
    globalComponent() { throw new Error('asked for a component'); },
    head: null, stamp: true, streaming: true,
  }));
}

describe('artboards in progress', () => {
  it('recognizes a pending script and keeps the documented short form of a saved file', () => {
    assert.ok(writingBoard('<x-dc><p>north'));
    assert.ok(writingBoard('<x-dc></x-dc><script data-dc-script>class Line'));
    assert.ok(!writingBoard('<x-dc><span>card</span><script data-dc-script></script>'));
    assert.ok(!writingBoard('<x-dc></x-dc>'));
    assert.ok(!writingBoard('<html><body>simple</body></html>'));
    for (const suffix of ['&', '&#', '&#45', '&amp', '{', '{{city', '<img title="']) {
      assert.equal(previewFragment('  Oak ' + suffix), '  Oak ');
    }
    assert.equal(previewFragment('Oak &amp; {{city}}'), 'Oak &amp; {{city}}');
    assert.equal(previewPage('<link href="icons.css"><x-dc>Hi'), null);
  });

  it('keeps an SVG image box and table framing without requesting its picture', () => {
    const page = '<x-dc><svg><image width="42" href="pic.svg"></image></svg><math><mtable frame="solid"></mtable></math></x-dc>';
    assert.match(markup(page), /<image[^>]*width="42"/);
    assert.doesNotMatch(markup(page), /pic.svg/);
    assert.match(markup(page), /<mtable[^>]*frame="solid"/);
    assert.equal(previewPage(page, [])?.ready, false);
  });

  it('only reads entire scalar names, even when they include a dot', () => {
    const spec = { size: { default: 54 }, 'a.b': { default: 'literal' }, a: { default: { b: 'nested' } }, checked: { default: false } };
    const source = '<x-dc><section>{{size}} {{a.b}} {{a}} {{checked}} {{toString}}</section></x-dc>' +
      '<script data-dc-script data-props=\'' + JSON.stringify(spec) + '\'>throw Error()</script>';
    const html = markup(source);
    assert.match(html, /54 literal/);
    assert.doesNotMatch(html, /throw|nested|\[object/);
    assert.equal(html.match(/data-dc-pending/g)?.length, 2);
    assert.equal(previewPage(source, [])?.ready, false);
    assert.equal(previewPage(source.replace('{{a}}', '').replace('{{toString}}', ''), [])?.ready, true);
  });

  it('keeps local paint, sizes and placeholder links without navigation or network attributes', () => {
    const html = markup('<x-dc><form><a href="other.html" title="see">A</a><img src="hero" alt="photo"><video poster="scene"></video>' +
      '<x-import hint-size="19,25" name="Box"></x-import><svg><linearGradient href="#tone"/><rect fill="url(#tone)"/></svg>' +
      '<iframe src="remote"></iframe><script>bad()</script></form></x-dc>');
    assert.doesNotMatch(html, /<form|other\.html|hero|photo|scene|remote|bad\(\)/);
    assert.match(html, /data-preview-anchor/);
    assert.match(html, /width:19px;height:25px/);
    assert.match(html, /href="#tone"/);
    assert.match(html, /fill="url\(#tone\)"/);
    assert.equal(previewCss('url(#dot) attr(data-label) url(sheet.png)'), 'url(#dot) attr(data-label) linear-gradient(#0000,#0000)');
    assert.equal(previewCss('var(--t, url("tile.png"))'), 'var(--t, linear-gradient(#0000,#0000))');
    assert.doesNotMatch(previewCss('@import "style.css"; @\\69 mport "lib"; a{background:u\\72 l(icon);background:image-set("tile" 2x)}'), /@import|@\\69|u\\72|image-set/i);
    assert.equal(previewCss('a'.repeat(90_000)), 'a'.repeat(90_000));
  });

  it('uses typed boolean and numeric fields in the drawing', () => {
    const source = `<x-dc><p hidden="{{busy}}">Hi</p><button disabled="{{busy}}">Run</button>
      <input type="checkbox" checked="{{busy}}"><progress value="{{done}}" max="2"></progress></x-dc>
      <script data-dc-script data-props='{"busy":{"default":false},"done":{"default":1}}'></script>`;
    const out = markup(source);
    assert.doesNotMatch(out, /hidden=|checked=|disabled=/);
    assert.match(out, /value="1"/);
    assert.match(markup(source.replace('false', 'true')), /checked=""/);
    assert.equal(previewPage(source, [])?.ready, true);
  });

  it('checks the file prefix and embedded resources separately from interpolation', () => {
    const body = '<x-dc><div onclick="{{event}}">Visible</div></x-dc>';
    assert.equal(previewPage('<script src="./support.js"></script>' + body, [])?.ready, true);
    assert.equal(previewPage('<script  src="./support.js"></script>' + body, [])?.ready, false);
    assert.equal(previewPage(body.replace('{{event}}', 'url(icon)'), [])?.ready, false);
    assert.equal(previewPage('<x-dc><!-- <video> --></x-dc>', [])?.ready, false);
    assert.equal(previewPage('<x-dc><link href="//fonts.googleapis.com/css2?family=Moss"></x-dc>', ['Moss'])?.ready, true);
  });

  it('shares the preview budget across nested repetitions', () => {
    const out = markup('<x-dc><sc-for hint-placeholder-count="61"><i>R</i><sc-for hint-placeholder-count="17"><b>C</b></sc-for></sc-for>');
    assert.equal(out.match(/>R<\/i>/g)?.length, 50);
    assert.equal(out.match(/>C<\/b>/g)?.length, 500);
  });

  it('requires complete markup, values and declared fonts for a final preview', () => {
    const title = '<x-dc><helmet><link href="https://fonts.googleapis.com/css2?family=New+Day:wght@500"></helmet><h2>A</h2></x-dc>';
    assert.equal(previewPage(title, [])?.ready, false);
    assert.equal(previewPage(title, ['New Day'])?.ready, true);
    for (const source of ['<x-dc><p>hi', '<x-dc><textarea>open</x-dc>', '<x-dc><!--open</x-dc>',
      '<x-dc><p>{{name}}</p></x-dc>', '<x-dc><img src="a"></x-dc>', '<x-dc><helmet><style>{{x}}</style></helmet></x-dc>',
      '<x-dc><svg><feImage href="#img"/></svg></x-dc>', '<x-dc><form></form></x-dc>', '<x-dc><object></object></x-dc>']) {
      assert.equal(previewPage(source, [])?.ready, false, source);
    }
    assert.equal(previewPage('<x-dc><h3>finished</h3></x-dc>', [])?.ready, true);
  });

  it('uses the last paint time as a floor, spreads appends and drops cancelled frames', () => {
    let now = 0;
    const frames: [string, boolean][] = [];
    let delay = 0;
    let next: (() => void) | null = null;
    function tick() {
      assert.ok(next);
      now += delay;
      const run = next;
      next = null;
      run();
    }
    const feed = previewFeed({
      time: () => now,
      schedule(fn, ms) {
        delay = ms;
        next = fn;
        return () => { next = null; };
      },
    }, (value, done) => {
      if (!frames.length) now += 90;
      frames.push([value, done]);
      return true;
    });
    feed.write('a', false);
    assert.equal(delay, 360);
    assert.deepEqual(frames, [['a', true]]);
    tick();
    now += 3000;
    feed.write('abcdefg', true);
    assert.deepEqual(frames.at(-1), ['abc', false]);
    assert.equal(delay, 200);
    tick();
    assert.deepEqual(frames.at(-1), ['abcde', false]);
    feed.write('new', false);
    tick();
    assert.deepEqual(frames.at(-1), ['new', true]);
    feed.close();
    assert.equal(next, null);
  });
});

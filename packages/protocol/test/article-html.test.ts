/** An article's HTML read as tags: a page's marked element, the SVG elements counted, the pictures given addresses. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { articleMarks, htmlTokens, htmlText, svgCounts, withPictureAddresses } from '../src/index.ts';

test('a page’s marked element is counted in its source, and nothing that only speaks of it', () => {
  assert.equal(articleMarks('<body><main data-oa-article>x</main></body>'), 1);
  assert.equal(articleMarks('<MAIN class="a" DATA-OA-ARTICLE="" aria-busy=true></MAIN>'), 1);
  assert.equal(articleMarks('<p>No mark: data-oa-article</p>'), 0);
  assert.equal(articleMarks('<p title="<b data-oa-article>">x</p>'), 0);
  assert.equal(articleMarks('<!-- <div data-oa-article> --><div data-oa-article></div>'), 1);
  assert.equal(articleMarks('<style>[data-oa-article]{}</style><script>const a = "<div data-oa-article>"; document.querySelector("[data-oa-article]")</script><div data-oa-article></div>'), 1);
  assert.equal(articleMarks('<template><div data-oa-article></div></template><div data-oa-article></div>'), 1);
  assert.equal(articleMarks('<div data-oa-article></div><div data-oa-article></div>'), 2);
  assert.equal(articleMarks('<div data-oa-article-note></div>'), 0);
});

test('tags are read whole, whatever their attributes hold', () => {
  const [img, close] = [...htmlTokens('<img alt="a > b" src=\'x.png\' hidden data-n=3></p>')];
  assert.deepEqual(img!.attributes, [{ name: 'alt', raw: 'a > b' }, { name: 'src', raw: 'x.png' }, { name: 'hidden', raw: null }, { name: 'data-n', raw: '3' }]);
  assert.deepEqual([close!.kind, close!.name], ['close', 'p']);
  // Text that is no tag, a tag that never ends, and a comment that never ends.
  assert.deepEqual([...htmlTokens('1 < 2 <3')], []);
  assert.equal([...htmlTokens('<p class="a')].length, 1);
  assert.equal([...htmlTokens('<!-- x')].length, 1);
  assert.equal(htmlText('&lt;a&gt; &amp;amp; &#20320;&#x597d; &quot;&nbsp;&unknown;'), '<a> &amp; 你好 "\u00a0&unknown;');
});

test('the SVG elements are counted each for itself, in any case', () => {
  const html = '<svg><image href="a"></image><animate/><animateTransform/><animateMotion/><set></set></svg><p>animate</p>';
  assert.deepEqual(svgCounts(html), { svg: 1, animate: 1, animateTransform: 1, animateMotion: 1, set: 1, image: 1 });
  assert.deepEqual(svgCounts(html.toLowerCase()), svgCounts(html));
});

test('pictures get their addresses in <img>, <image> and a style, and nothing else changes', () => {
  const html =
    '<p>oa-picture:p1</p><img alt="a &gt; b" src="oa-picture:p1"><svg viewBox="0 0 1 1"><image href="oa-picture:p2" width="1"><animate attributeName="opacity"></animate></image></svg>' +
    '<section style="background-image:url(&quot;oa-picture:p2&quot;);color:red"></section>';
  const asked: string[] = [];
  const { html: out, missing, places } = withPictureAddresses(html, (name, tag) => (asked.push(`${tag} ${name}`), `https://x.test/${name}?a=1&b=2`));
  assert.equal(
    out,
    '<p>oa-picture:p1</p><img alt="a &gt; b" src="https://x.test/p1?a=1&amp;b=2"><svg viewBox="0 0 1 1"><image href="https://x.test/p2?a=1&amp;b=2" width="1"><animate attributeName="opacity"></animate></image></svg>' +
      '<section style="background-image:url(&quot;https://x.test/p2?a=1&amp;b=2&quot;);color:red"></section>',
  );
  assert.deepEqual([missing.size, places], [0, 0]);
  assert.ok(asked.includes('image p2') && asked.includes('section p2'));
});

test('a picture without an address leaves the text, an SVG one with what animates it; a style keeps the rest', () => {
  const html = 'a<img src="oa-picture:p1">b<svg><image href="oa-picture:p1"><set></set></image><rect></rect></svg><i style="color:red;background:url(oa-picture:p1) center"></i>c';
  const { html: out, missing, places } = withPictureAddresses(html, () => undefined);
  assert.equal(out, 'ab<svg><rect></rect></svg><i style="color:red;background:none center"></i>c');
  assert.deepEqual([[...missing], places], [['p1'], 3]);
});

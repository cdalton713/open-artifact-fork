/** Joining two versions of a slide, a board or a page element by element (`replica/merge/html-join.ts`). */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkDcFile } from '../../dc/src/check.ts';
import { parseHtml, VOID_ELEMENTS, type HtmlNode } from '../../dc/src/html.ts';
import { checkSlidesProject } from '../../slides-core/src/check.ts';
import { mergeHtml } from '../src/replica/merge/html-join.ts';

/** Joins both ways round and with the result again; `swapped` when the order of two new things differs. */
function joins(base: string, mine: string, site: string, result: string, swapped = result): void {
  assert.equal(mergeHtml(base, mine, site), result);
  assert.equal(mergeHtml(base, site, mine), swapped);
  assert.equal(mergeHtml(base, mine, result), result, 'joined with mine again');
  assert.equal(mergeHtml(base, result, site), result, 'joined with the site again');
}
function asks(base: string, mine: string, site: string): void {
  assert.equal(mergeHtml(base, mine, site), null);
  assert.equal(mergeHtml(base, site, mine), null);
}
const slide = (inside: string, attrs = ''): string => `<section id="plan"${attrs}>\n${inside}\n</section>\n`;

test('one side changed: its version, byte for byte', () => {
  for (const [base, side] of [['<p>a</p>', '<p>b'], ['<div><p>a</p></div>\r\n', 'not < html'], ['', '<b>']] as const) {
    assert.equal(mergeHtml(base, side, base), side);
    assert.equal(mergeHtml(base, base, side), side);
    assert.equal(mergeHtml(base, side, side), side);
  }
});

test('attributes are joined by name', () => {
  joins(slide('<h1 id="t">Hi</h1>'), slide('<h1 id="t" lang="fr">Hi</h1>'), slide('<h1 id="t" data-locked>Hi</h1>'), slide('<h1 id="t" data-locked lang="fr">Hi</h1>'));
  joins(slide('<a href="/a" target="_top">Go</a>'), slide('<a href="/b" target="_top">Go</a>'), slide('<a href="/a">Go</a>'), slide('<a href="/b">Go</a>'));
  asks(slide('<a href="/a">Go</a>'), slide('<a href="/b">Go</a>'), slide('<a href="/c">Go</a>'));
  // The quotes and the order of a tag one side wrote anew are kept.
  joins(slide("<p title='x' lang=en>Hi</p>"), slide('<p lang="en" title="x">Hi</p>'), slide("<p title='y' lang=en>Hi</p>"), slide('<p lang="en" title=\'y\'>Hi</p>'));
});

test('style is joined by property', () => {
  const box = (style: string): string => slide(`<div style="${style}">Box</div>`);
  joins(box('left: 10px; top: 20px; color: red'), box('left: 90px; top: 20px; color: red'), box('left: 10px; top: 20px; color: blue'), box('left: 90px; top: 20px; color: blue'));
  joins(box('left:10px'), box('left:10px;opacity:.5'), box('left:10px;color:red'), box('left:10px;color:red;opacity:.5'));
  joins(box('left:10px;top:20px;color:red'), box('left:10px;top:20px'), box('left:10px;top:30px;color:red'), box('left:10px;top:30px'));
  asks(box('left:10px'), box('left:20px'), box('left:30px'));
  // One says what the other says too.
  asks(box('color:red'), box('color:red;font:12px serif'), box('color:red;font-size:20px'));
  asks(box('color:red'), box('color:red;border-left:none'), box('color:red;border-color:red'));
  asks(box('color:red'), box('color:red;left:0'), box('color:red;right:0'));
  asks(box('color:red;padding:4px'), box('color:red;padding:8px'), box('color:red;padding:4px;padding-top:0'));
  joins(box('color:red'), box('color:red;border-left-color:red'), box('color:red;border-right-color:blue'), box('color:red;border-left-color:red;border-right-color:blue'));
  // Text with a `;` or a quote in it is one value.
  joins(box("font-family:'a;b';left:1px"), box("font-family:'a;b';left:2px"), box("font-family:'a;c';left:1px"), box("font-family:'a;c';left:2px"));
  joins(box('font-family:&quot;A&quot;, serif;left:1px'), box('font-family:&quot;A&quot;, serif;left:2px'), box('font-family:&quot;B&quot;, serif;left:1px'), box('font-family:&quot;B&quot;, serif;left:2px'));
  asks(box('{{look}}'), box('left:1px'), box('{{other}}'));
});

test('class is joined as a set of words', () => {
  const card = (name: string): string => slide(`<div class="${name}">Card</div>`);
  joins(card('card'), card('card wide'), card('card dark'), card('card dark wide'));
  joins(card('card old wide'), card('card wide'), card('card old'), card('card'));
  asks(card('btn first'), card('btn second'), card('btn third'));
  // One takes the last word away, or all of a style, and the other adds one: what was added stays.
  joins(slide('<p class="a">Go now</p>'), slide('<p>Go now</p>'), slide('<p class="a b">Go now</p>'), slide('<p class="b">Go now</p>'));
  joins(slide('<p style="left: 1px">Go now</p>'), slide('<p>Go now</p>'), slide('<p style="left: 1px; top: 3px">Go now</p>'), slide('<p style="top: 3px">Go now</p>'));
});

test('words of one text are joined when unchanged words lie between', () => {
  const p = (text: string): string => slide(`<p>${text}</p>`);
  joins(p('The trip takes 40 minutes in all.'), p('The ride takes 40 minutes in all.'), p('The trip takes 45 minutes in all.'), p('The ride takes 45 minutes in all.'));
  asks(p('The trip takes 40 minutes.'), p('The ride takes 40 minutes.'), p('The trip lasts 40 minutes.'));
  asks(p('The trip takes 40 minutes.'), p('The trip takes 45 minutes.'), p('The trip takes 50 minutes.'));
  asks(p('One two three four.'), p('Something else here altogether, two.'), p('One two three five.'));
  asks(p('Go'), p('Go now'), p('Go home'));
  asks('<p></p>', '<p>Hello</p>', '<p>Hi</p>');
  joins(p('今天我们坐船去看灯塔。'), p('明天我们坐船去看灯塔。'), p('今天我们坐船去看海豚。'), p('明天我们坐船去看海豚。'));
  asks(p('今天坐船。'), p('明天坐船。'), p('今日坐船。'));
  joins(p('R&amp;D costs {{ total.sum }} a year now'), p('R&amp;D costs {{ total.net }} a year now'), p('R&amp;D costs {{ total.sum }} a year then'), p('R&amp;D costs {{ total.net }} a year then'));
});

test('a line with markup in it: bold on one side, other words on the other', () => {
  const p = (text: string): string => slide(`<p>${text}</p>`);
  joins(p('The evening ferry calls at three piers.'), p('The <b>evening ferry</b> calls at three piers.'), p('The evening ferry calls at four piers.'), p('The <b>evening ferry</b> calls at four piers.'));
  joins(p('It takes <b>40 minutes</b> in all.'), p('It takes <b>45 minutes</b> in all.'), p('It lasts <b>40 minutes</b> in all.'), p('It lasts <b>45 minutes</b> in all.'));
  asks(p('The evening ferry calls.'), p('The <b>evening ferry</b> calls.'), p('The late ferry calls.'));
  // Two spans that cross would each end where the other does.
  asks(p('one two three four five six'), p('<span a>one two three</span> four five six'), p('one two <span b>three four five</span> six'));
  asks(p('one two three four five six seven'), p('<span a>one two three four</span> five six seven'), p('one two <span b>three four five six</span> seven'));
  // A word one side replaced, and the other wrote something right before.
  asks(p('Described or decorative or only a file name'), p(' some notDescribed or decorative or only one name'), p('<b>All new</b> or decorative or only a file name'));
  // Only the full stop at the end of a word.
  asks(slide('<p>The trip takes <b>40 minutes</b>, with the stop at Pine Island.</p>'), slide('<p>The trip takes <b>40 minutes</b>, with the stop at Pine Island</p>'), slide('<p>The trip takes <b>40 minutes</b>, with the stop at Pine Island<b>.</b></p>'));
  // A word one side made bold, or put into a box, and the other deleted.
  asks('<p>The ferry goes at nine</p>', '<p><b>The</b> ferry goes at nine</p>', '<p>ferry goes at nine</p>');
  asks('<p>一条船停靠三个码头。</p>', '<p><b>一</b>条船停靠三个码头。</p>', '<p>条船停靠三个码头。</p>');
  asks('<p>一条<b>船</b>停靠三个码头。</p>', '<p>一<b>条船</b>停靠三个码头。</p>', '<p>一<b>船</b>停靠三个码头。</p>');
  asks('<div><i>x</i>The ferry goes at nine</div>', '<div><i>x</i><p>The ferry goes at nine</p></div>', '<div><i>x</i></div>');
  joins('<p>一条船停靠三个码头。</p>', '<p><b>一</b>条船停靠三个码头。</p>', '<p>一条船停靠三个码头</p>', '<p><b>一</b>条船停靠三个码头</p>');
});

test('equal elements, fewer on one side and more on the other: a person must choose', () => {
  const row = (count: number, last = ''): string => slide(`<h2>The team</h2>\n<div class="row">\n${'<div class="card"><h3>Name</h3><p>What this person does</p></div>\n'.repeat(count)}${last}</div>`);
  asks(row(5), row(4), row(6));
  asks(row(5), row(3), row(4));
  asks(row(5), row(4), row(7, '<p>Site</p>\n'));
  joins(row(5), row(4), row(5).replace('<h2>', '<h2 class="a">'), row(4).replace('<h2>', '<h2 class="a">'));
  joins(row(5), row(6), row(5).replace('<h2>', '<h2 class="a">'), row(6).replace('<h2>', '<h2 class="a">'));
  // Line and text by turns: did the first line go to the end, or the last text to the front? The changed text is another one then.
  const [line, text] = ['<div class="line"></div>\n', '<p>One more line</p>\n'];
  asks(slide((line + text).repeat(3)), slide(line + text.replace('<p>', '<p class="a">') + line + text.replace('line', 'word') + line + text), slide(text + line + text.replace('One', 'And one') + line + text + line));
  joins(slide((line + text).repeat(3)), slide(line + text.replace('line', 'word') + (line + text).repeat(2)), slide((line + text).repeat(2) + line + text.replace('One', 'And one')), slide(line + text.replace('line', 'word') + line + text + line + text.replace('One', 'And one')));
});

test('children: new ones of both sides stay, the site\'s first', () => {
  const list = (...items: string[]): string => slide(`<ul>\n${items.map((item) => `  <li>${item}</li>\n`).join('')}</ul>`);
  joins(list('One', 'Two'), list('One', 'Two', 'Mine'), list('One', 'Two', 'Site'), list('One', 'Two', 'Site', 'Mine'), list('One', 'Two', 'Mine', 'Site'));
  joins(list('One', 'Two'), list('Mine', 'One', 'Two'), list('One', 'Two', 'Site'), list('Mine', 'One', 'Two', 'Site'));
  joins(list('One', 'Two', 'Three'), list('One', 'Three'), list('One', 'Two', 'Three', 'Four'), list('One', 'Three', 'Four'));
  joins(list('One', 'Two', 'Three'), list('Three', 'One', 'Two'), list('One', 'Two', 'Three', 'Four'), list('Three', 'One', 'Two', 'Four'));
  // Both made the same change.
  joins(list('One', 'Two'), list('One', 'Two', 'New'), list('One', 'Two', 'New', 'More'), list('One', 'Two', 'New', 'More'));
});

test('a deleted element that the other side changed is a question', () => {
  const [a, b, c] = ['<p id="a">First words</p>', '<p id="b">Second words</p>', '<p id="c">Third words</p>'];
  asks(slide([a, b, c].join('\n')), slide([a, c].join('\n')), slide([a, b.replace('words', 'things'), c].join('\n')));
  asks(slide([a, b, c].join('\n')), slide([a, c].join('\n')), slide([b, a, c].join('\n').replace(a, a.replace('First', '1st'))).replace('Second', '2nd'));
});

test('an element one side moved and the other changed: changed, at its new place', () => {
  const [a, b, c] = ['<h1>A title here</h1>', '<p class="lead">The lead of it</p>', '<img src="/_blob/x" alt="A boat">'];
  joins(slide([a, b, c].join('\n')), slide([c, a, b].join('\n')), slide([a, b, c.replace('>', ' width="90">')].join('\n')), slide([c.replace('>', ' width="90">'), a, b].join('\n')));
  // Into a box, and out of one.
  const box = (inside: string): string => `<div class="row">${inside}</div>`;
  const changed = b.replace('of it', 'of this');
  joins(slide([a, b, c].join('\n')), slide([a, box(b + c)].join('\n')), slide([a, changed, c].join('\n')), slide([a, box(changed + c)].join('\n')));
  joins(slide([a, box(b + c)].join('\n')), slide([a, b, c].join('\n')), slide([a, box(changed + c)].join('\n')), slide([a, changed, c].join('\n')));
  // Moved to two places.
  asks(slide([box(a), box(b), box(c)].join('\n')), slide([box(''), box(a + b), box(c)].join('\n')), slide([box(''), box(b), box(a + c)].join('\n')));
});

test('equal elements are only told apart while their number and order stand', () => {
  const card = '<div class="card"><h3>Title</h3></div>';
  const named = (name: string): string => card.replace('Title', name);
  joins(slide(card + card + card), slide(card + named('Mine') + card), slide(named('Site') + card + card), slide(named('Site') + named('Mine') + card));
  asks(slide(card + card + card), slide(card + card), slide(card + named('Site') + card));
  asks(slide(card + card), slide(card + card + card), slide(card + named('Site')));
  // One deleted, one changed: which one is it?
  asks(slide(named('One') + named('Two')), slide(named('Three')), slide(named('One').replace('card', 'card dark') + named('Two')));
});

test('a changed copy beside its original does not take the original\'s changes', () => {
  const card = (name: string, look = ''): string => `<div class="card"${look}><h3>${name}</h3><p>Some words about the ${name} pier</p></div>`;
  joins(slide(card('North') + card('South')), slide(card('North') + card('West') + card('South')), slide(card('North', ' lang="en"') + card('South')), slide(card('North', ' lang="en"') + card('West') + card('South')));
  asks(slide(card('North') + card('South')), slide(card('West') + card('North') + card('South')), slide(card('North', ' lang="en"') + card('South')));
});

test('attributes that say one thing together', () => {
  const picture = slide('<img src="/_blob/a" alt="A boat" style="width:90px">');
  asks(picture, picture.replace('/_blob/a', '/_blob/b'), picture.replace('A boat', 'A red boat'));
  asks(picture, picture.replace('/_blob/a', '/_blob/b'), picture.replace('90px', '90px;object-position:left'));
  joins(picture, picture.replace('/_blob/a', '/_blob/b'), picture.replace('90px', '80px'), picture.replace('/_blob/a', '/_blob/b').replace('90px', '80px'));
  const line = slide('<x-connector x1="0" y1="0" x2="9" y2="9"></x-connector>');
  asks(line, line.replace('x1="0"', 'x1="5"'), line.replace('y2="9"', 'y2="5"'));
  const lines = slide('<div data-text data-lines="1:left"><p>One</p><p>Two</p></div>');
  asks(lines, lines.replace('1:left', '2:left'), lines.replace('<p>Two</p>', ''));
  const drawing = slide('<svg viewBox="0 0 9 9"><circle r="4"/></svg>');
  asks(drawing, drawing.replace('0 0 9 9', '0 0 99 99').replace('"4"', '"40"'), drawing.replace('</svg>', '<rect width="9" height="9"/></svg>'));
  const builds = slide('<p style="position:absolute">One thing</p><h2 style="position:absolute">Another one</h2>');
  asks(builds, builds.replace('<p', '<p data-build-in="fade 1"'), builds.replace('<h2', '<h2 data-build-in="rise 1"'));
  asks(slide('<p>One</p>'), slide('<p>One</p>\n<aside>Mine</aside>'), slide('<p>One</p>\n<aside>Site</aside>'));
  const notes = '\n<aside>Notes</aside>';
  joins(slide('<p>One</p>'), slide(`<p>One</p>${notes}`), slide('<p>One</p>\n<h2>Two</h2>'), slide(`<p>One</p>\n<h2>Two</h2>${notes}`));
  asks(slide('<p class="lead">One</p>'), slide('<p style="color:red">One</p>', ' data-flat'), slide('<p class="lead">One</p><p class="lead">Two</p>'));
});

test('a table keeps its columns', () => {
  const table = (...rows: string[]): string => slide(`<table>\n${rows.map((row) => `<tr>${row.split('|').map((cell) => `<td>${cell}</td>`).join('')}</tr>\n`).join('')}</table>`);
  joins(table('A|B', '1|2', '3|4'), table('A|B', '1|9', '3|4'), table('A|B', '1|2', '3|4', '5|6'), table('A|B', '1|9', '3|4', '5|6'));
  joins(table('A|B', '1|2'), table('A|B', '9|2'), table('A|B', '1|8'), table('A|B', '9|8'));
  asks(table('A|B', '1|2'), table('A|B|C', '1|2|3'), table('A|B', '1|2', '5|6'));
  asks(table('A|B', '1|2'), table('B|A', '2|1'), table('A|B', '1|2', '5|6'));
});

test('a style sheet is joined rule by rule', () => {
  const sheet = (css: string): string => `<!doctype html>\n<html><head><style>\n${css}\n</style></head><body><p class="a b">Text</p></body></html>`;
  joins(sheet('.a { color: red }\n.b { left: 0 }'), sheet('.a { color: blue }\n.b { left: 0 }'), sheet('.a { color: red }\n.b { left: 9px }'), sheet('.a { color: blue }\n.b { left: 9px }'));
  joins(sheet('.a{}'), sheet('.a{}\n.c{top:0}'), sheet('.a{color:red}\n/* new */\n.d > p{top:0}'), sheet('.a{color:red}\n/* new */\n.d > p{top:0}\n.c{top:0}'), sheet('.a{color:red}\n.c{top:0}\n/* new */\n.d > p{top:0}'));
  asks(sheet('.a { color: red }'), sheet('.a { color: blue }'), sheet('.a { color: green }'));
  asks(sheet('.a { color: red }'), sheet('.a { color: red } .c { top: 0 }'), sheet('.a { color: red } .c { top: 1px }'));
  asks(sheet('.a { color: red }'), sheet('.a { color: blue }'), sheet('.a { color: red } .a { top: 1px }'));
  joins(
    sheet('@media (max-width: 9px) { .a { top: 0 } .b { top: 0 } }'), sheet('@media (max-width: 9px) { .a { top: 1px } .b { top: 0 } }'),
    sheet('@media (max-width: 9px) { .a { top: 0 } .b { top: 2px } }'), sheet('@media (max-width: 9px) { .a { top: 1px } .b { top: 2px } }'),
  );
  asks(sheet('.a { color: red }\n.b { left: 0'), sheet('.a { color: blue }\n.b { left: 0'), sheet('.a { color: red }\n.b { left: 9px'));
});

const board = (markup: string, script = 'class Component extends DCLogic {\n  renderVals() {\n    return {\n      total: 1,\n      name: "a",\n      when: "now",\n      size: 4,\n      place: "here",\n    };\n  }\n}', css = 'body{margin:0}'): string =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Board</title>\n<script src="./support.js"></script>\n</head>\n<body>\n<x-dc>\n<helmet>\n<style>\n${css}\n</style>\n</helmet>\n${markup}\n</x-dc>\n<script type="text/x-dc" data-dc-script data-props='{"a":{"default":"<b>"}}'>\n${script}\n</script>\n</body>\n</html>\n`;

test('the script of a board is joined by line, with three lines between', () => {
  const lines = board('<p>{{total}}</p>');
  joins(lines, lines.replace('total: 1', 'total: 2'), lines.replace('"here"', '"there"').replace('place', 'place'), lines.replace('total: 1', 'total: 2').replace('"here"', '"there"'));
  asks(lines, lines.replace('total: 1', 'total: 2'), lines.replace('"now"', '"then"').replace('"a"', '"b"'));
  asks(lines, lines.replace('class Component', 'const x = 1;\nclass Component'), lines.replace('}\n</script>', '}\nconst x = 2;\n</script>'));
  joins(lines, lines.replace('total: 1', 'total: 2'), lines.replace('<p>', '<p lang="fr">'), lines.replace('total: 1', 'total: 2').replace('<p>', '<p lang="fr">'));
});

test('a page whose script both sides changed is a question', () => {
  const page = '<!doctype html><html><body><p>Hi</p><script>\nlet a = 1;\n\n\n\n\n\n\nlet b = 2;\n</script></body></html>';
  asks(page, page.replace('a = 1', 'a = 2'), page.replace('b = 2', 'b = 3'));
  asks(page, page.replace('a = 1', 'a = 2'), page.replace('</body>', '<script>c()</script></body>'));
  joins(page, page.replace('a = 1', 'a = 2'), page.replace('Hi', 'Hello'), page.replace('a = 1', 'a = 2').replace('Hi', 'Hello'));
});

test('a name that would lose what it names is a question', () => {
  const tied = slide('<x-shape id="a" style="left:0"><p>North Quay</p></x-shape><x-shape id="b" style="left:9px"><p>Pine Island</p></x-shape>');
  asks(tied, tied.replace(/<x-shape id="b".*?<\/x-shape>/, ''), tied.replace('</section>', '<x-connector x1="0" y1="0" x2="9" y2="9" to="b left"></x-connector></section>'));
  const styled = board('<p class="card">One</p>', undefined, '.card{color:red}\n.wide{left:0}\nb{top:0}');
  asks(styled, styled.replaceAll('card', 'tile'), styled.replace('</p>', '</p><div class="card">Two</div>'));
  const value = board('<p>{{name}}</p>');
  asks(value, value.replace('name:', 'label:').replace('{{name}}', '{{label}}'), value.replace('</p>', '</p><b>{{name}}</b>'));
  asks(slide('<p>One</p><h2>Two</h2>'), slide('<p id="e1-x">One</p><h2>Two</h2>'), slide('<p>One</p><h2 id="e1-x">Two</h2>'));
});

test('what cannot be read for certain is a question', () => {
  const inside = (text: string): [string, string, string] => [
    `<div>${text}<p>One thing</p><h2>Two</h2></div>`, `<div>${text}<p>Another thing</p><h2>Two</h2></div>`, `<div>${text}<p>One thing</p><h2>Three</h2></div>`,
  ];
  for (const text of [
    '<b>open', '<p>a<p>b', '<li>x', '</b>', '<b></i></b>', '<b x="1"', "<b x='1>", '<b a="1"b="2"></b>', '<b a=\'1\'"></b>', '<b / c></b>', '<b></b x>', '</>', '<!-- open', '<!--> x -->', '<!-- a --!> b -->',
    '<div/>', '<style>a{', '<script>let a = "</script>";</script>', '<script><!-- <script> </script> --></script>', '<![CDATA[ a > b ]]>', '<?php a ?>', '<!foo>', '<svg><p>x</p></svg>', '<svg><title>a<b></title></svg>',
    '<svg><style>a{}<b></style></svg>', '<plaintext>', '\0', '<a b\u00a0c="1"></a>', '<b a=x"y></b>', '<title>a <b> c</title>',
  ]) assert.equal(mergeHtml(...inside(text)), null, text);
  for (const text of [
    'a < b and <3 {', '<b title="a > b" x=\'"\'></b>', '<!-- a > b <c> -- -->', '<br><br/><img src=a/b/><input disabled>', '<svg><path d="M0"/><g><use href="#a"/></g><title>x</title><style><![CDATA[a{b:c}]]></style></svg>',
    '<svg><![CDATA[ a ]]></svg>', '<template><p>x</p></template>', '<script>if (a < b && "<p>") { x("<\\/script>") }</script>', '<style>a > b { content: "</p>" }</style>', '<textarea><b></textarea>',
    '<SPAN CLASS=x>y</SPAN >', '<svg><foreignObject><div>x</div></foreignObject></svg>', '&lt;b&gt; &amp; &nbsp;', '<a\n  href="x"\n  title="y"\n>z</a>', '<pre>a\n  b</pre>',
  ]) {
    const [base, mine, site] = inside(text);
    joins(base, mine, site, `<div>${text}<p>Another thing</p><h2>Three</h2></div>`);
  }
  assert.equal(mergeHtml(...(inside('<b>'.repeat(5000) + '</b>'.repeat(5000)))), null);
});

test('line ends and a byte order mark are one change of the whole file', () => {
  const base = slide('<h1>One title</h1>\n<p>Two words</p>');
  const [mine, site] = [base.replace('One', 'My'), base.replace('Two', 'Three')];
  const both = mine.replace('Two', 'Three');
  const windows = (text: string): string => text.replaceAll('\n', '\r\n');
  joins(base, windows(mine), site, windows(both));
  joins(windows(base), windows(mine), windows(site), windows(both));
  joins(windows(base), mine, windows(site), both);
  joins(base, `\uFEFF${mine}`, site, `\uFEFF${both}`);
  assert.equal(mergeHtml(base, windows(base), site), windows(site));
});

test('one side wrote the whole slide anew, as the editor does', () => {
  const base = '<section id="s" style="padding: 128px; color: #111111">\n<h1 style="font-size: 88px; margin: 0">One title</h1>\n<p style="font-size: 36px">Some words</p>\n</section>\n';
  const site = '<section id="s" style="padding:128px;color:#111111">\n  <h1 style="font-size:88px;margin:0">One title</h1>\n  <p style="font-size:36px;left:9px">Some words</p>\n</section>\n';
  joins(base, base.replace('Some words', 'Some other words').replace('margin: 0', 'margin: 0; color: red'), site,
    '<section id="s" style="padding:128px;color:#111111">\n  <h1 style="font-size: 88px; margin: 0; color: red">One title</h1>\n  <p style="font-size:36px;left:9px">Some other words</p>\n</section>\n');
});

test('a large file is joined in well under a second', () => {
  const rows = Array.from({ length: 16_000 }, (_, i) => `<li class="row" style="left: ${i}px; top: ${i % 90}px"><b>Row ${i}</b> with some words of its own and a value of ${i * 7}</li>\n`);
  const words = Array.from({ length: 60_000 }, (_, i) => `w${i % 977}`);
  const page = (list: string[], text: string[]): string => `<!doctype html>\n<html><body><ul>\n${list.join('')}</ul><p>${text.join(' ')}</p></body></html>\n`;
  const [base, mine, site, both] = [0, 1, 2, 3].map((which) => page(
    rows.flatMap((row, i) => (which & 1 && i % 400 === 7 ? [row.replace('some words', 'other words')] : which & 2 && i % 400 === 9 ? [row.replace('top:', 'bottom:')] : which & 1 && i === 5000 ? [row, '<li>Mine</li>\n'] : which & 2 && i === 8000 ? [] : [row])),
    words.map((word, i) => (which & 1 && i % 3000 === 50 ? 'mine' : which & 2 && i % 3000 === 90 ? 'site' : word)),
  )) as [string, string, string, string];
  assert.ok(base.length > 2_000_000);
  const from = performance.now();
  const joined = mergeHtml(base, mine, site);
  const took = performance.now() - from;
  assert.ok(joined === both, 'joined');
  assert.ok(took < 5000, `took ${Math.round(took)} ms`);
});

test('a style sheet with thousands of changed rules takes no longer for each of them', () => {
  const sheet = (rule: (i: number) => string): string => `<!doctype html>\n<html><head><style>\n${Array.from({ length: 8000 }, (_, i) => rule(i)).join('\n')}\n</style></head><body></body></html>\n`;
  const from = performance.now();
  // Each rule is there twice on one side: nobody can tell which of the two the other side's note belongs to.
  asks(
    sheet((i) => `.a${i} { margin: ${i}px } /* old ${i} */`),
    sheet((i) => `.a${i} { margin: ${i}px } /* old ${i} */\n.a${i} { margin: ${i}px } /* old ${i} */`),
    sheet((i) => `.a${i} { margin: ${i}px } /* new ${i} */`),
  );
  const took = performance.now() - from;
  assert.ok(took < 5000, `took ${Math.round(took)} ms`);
});

test('a copy that fits as well as the original leaves nobody to change', () => {
  const box = (inside: string): string => `<div class="box" style="left:10px;top:20px"><h3>Harbor office</h3><p>Open from nine to five</p>${inside}</div>`;
  const base = slide(`<h1>Title</h1>\n${box('')}`);
  const wide = base.replace('top:20px', 'top:90px');
  // Both have all of the old one, and more.
  asks(base, slide(`<h1>Title</h1>\n${box('<p>One more line of text here</p><b>and this</b>')}\n${box('<i>also</i>')}`), wide);
  // One went into a new box, and what stayed is the copy with less in it.
  asks(base, slide(`<h1>Title</h1>\n<div data-group="">${box('').replace('nine', 'ten')}</div>\n${box('').replace('<p>Open from nine to five</p>', '')}`), wide);
  asks(base, slide(`<h1>Title</h1>\n<div data-group="">${box('')}</div>\n${box('')}`), wide);
  // What stayed in place has less in it than a copy further away.
  const [one, two, three] = ['<p>Open from nine to five</p>', '<p>Closed in the winter months</p>', '<p>Ask for the harbor master</p>'];
  const desk = (...lines: string[]): string => `<div class="desk" style="left:10px;top:20px"><h3>Harbor office</h3>${lines.join('')}</div>`;
  const long = slide(`<h1>Title</h1>\n${desk(one, two, three)}\n<p>Last line of it</p>`);
  asks(long, slide(`<h1>Title</h1>\n${desk(one, two)}\n<p>Last line of it</p>\n<div data-group="">${desk(one, two, three.replace('Ask', 'Look'))}\n<i>x</i></div>`), long.replace('top:20px', 'top:90px'));
  asks(long, slide(`<h1>Title</h1>\n${desk(one, three)}\n<p>Last line of it</p>\n<div class="card"><h3>More</h3>${desk(one, two.replace('winter', 'summer'), three)}</div>`), long.replace('top:20px', 'top:90px'));
  // A copy with other words is a new one.
  const other = box('').replace('Harbor office', 'Ticket sales').replace('nine to five', 'noon until late');
  joins(base, slide(`<h1>Title</h1>\n${box('')}\n${other}`), wide, slide(`<h1>Title</h1>\n${box('').replace('20px', '90px')}\n${other}`));
  // A group around the old row holds all of its words, and is not the row.
  const row = '<div class="row" style="padding:14px"><span>2.8 mi loop</span><span>1 h 20 min</span></div>';
  asks(slide(row), slide('<div data-group=""><span>2.8 mi loop</span><div class="row" style="padding:14px"><span>All year</span><span>1 h 20 min</span></div></div>'), slide(row.replace('class="row"', 'class="row" title="a"')));
});

test('moves of both sides that cross are a question, others are not', () => {
  const list = (...items: string[]): string => slide(items.map((item) => `<p>${item} pier with its own words</p>`).join('\n'));
  asks(list('A', 'B', 'C', 'D'), list('B', 'A', 'C', 'D'), list('A', 'C', 'B', 'D'));
  // C goes to the front, and A and B change places: both hold.
  joins(list('A', 'B', 'C'), list('C', 'A', 'B'), list('B', 'A', 'C'), list('C', 'B', 'A'));
  joins(list('A', 'B', 'C', 'D', 'E'), list('B', 'A', 'C', 'D', 'E'), list('A', 'B', 'C', 'E', 'D'), list('B', 'A', 'C', 'E', 'D'));
  // Both to the front: my first one goes before all of them, the site's only before those it passed.
  joins(list('A', 'B', 'C', 'D'), list('D', 'A', 'B', 'C'), list('C', 'A', 'B', 'D'), list('D', 'C', 'A', 'B'));
  // Two changed places, and the other side deleted one of them: it may be the one that was moved.
  asks(list('A', 'B', 'C'), list('A', 'C'), list('A', 'C', 'B'));
  joins(list('A', 'B', 'C', 'D'), list('A', 'C', 'D'), list('A', 'B', 'D', 'C'), list('A', 'D', 'C'));
});

test('two for one is a question: both sides wrote another element in place of the same one', () => {
  const [title, mine, site] = ['<h2>A second slide</h2>', '<h2 class="big"><b>Quite</b> other words</h2>', '<h2>Nothing like it</h2>\n<p>and a line</p>'];
  asks(slide(`${title}\n<p>Some text</p>\n<img src="/_blob/a" alt="">`), slide(`${mine}\n<img src="/_blob/a" alt="">`), slide(`${site}\n<img src="/_blob/a" alt="">`));
  // Deleted by one, written anew by the other.
  asks(slide(`${title}\n<p class="lead">Some text</p>`), slide('<h3>Else</h3>'), slide(`${title}\n<p class="lead">Written all anew</p>\n<p>More</p>`));
});

test('both put the same elements into a box', () => {
  const [a, b, c] = ['<h1>A title here</h1>', '<p class="lead">The lead of it</p>', '<p class="foot">Page nine</p>'];
  const group = (...inside: string[]): string => `<div data-group="">${inside.join('\n')}</div>`;
  joins(slide([a, b, c].join('\n')), slide([group(a.replace('title', 'word'), b), c].join('\n')), slide([group(a, b.replace('lead of', 'end of')), c].join('\n')), slide([group(a.replace('title', 'word'), b.replace('lead of', 'end of')), c].join('\n')));
  asks(slide([a, b, c].join('\n')), slide([group(a, b), c].join('\n')), slide([a, group(b, c)].join('\n')));
});

test('an element that lost its id, or says nothing it said, is another one', () => {
  const [under, over] = ['left:420px;top:500px;width:280px;height:180px;border-radius:16px', 'left:520px;top:560px;width:280px;height:180px;border-radius:16px'];
  const base = slide(`<div id="under" style="${under}"></div>\n<div id="over" style="${over}"></div>`);
  // The site deleted one and copied the other: the copy is not the deleted one.
  asks(base, base.replace('id="under"', 'id="under" class="wide"'), slide(`<div style="${over}">A copy</div>\n<div id="over" style="${over}"></div>`));
  asks(slide('<h2 style="font-size:72px">A second slide</h2>'), slide('<h2 style="font-size:90px;color:red">Else</h2>'), slide('<h2 style="font-size:72px;left:80px">A second slide</h2>'));
  // Other words in the same look are the same title.
  joins(slide('<h2 style="font-size:72px">A second slide</h2>'), slide('<h2 style="font-size:72px">Else</h2>'), slide('<h2 style="font-size:72px;left:80px">A second slide</h2>'), slide('<h2 style="font-size:72px;left:80px">Else</h2>'));
  // Written anew by one, in another look on the other side: nothing is left of the old one in what comes out, and it is still known.
  const around = (title: string): string => slide(`${title}\n<p>Some more text here</p>\n<div class="x">And a box</div>`);
  joins(around('<h2 style="font-size:72px">Harbor days</h2>'), around('<h2 style="font-size:72px">One two three four five</h2>'), around('<h2 style="font-size:90px">Harbor days</h2>'), around('<h2 style="font-size:90px">One two three four five</h2>'));
  joins(around('<h1 class="a">How we plan the harbor for the next ten years</h1>'), around('<h1 class="a">Boats, piers and people: a new start in spring</h1>'), around('<h1 class="b">How we plan the harbor for the next ten years</h1>'), around('<h1 class="b">Boats, piers and people: a new start in spring</h1>'));
  // Another one at the same place does not take the changes of the one that was there.
  asks(around('<h2 style="max-width:900px">Harbor days</h2>'), around('<h2 style="left:10px;top:20px">All new</h2>'), around('<h2 style="max-width:900px;color:red" class="c">Harbor days</h2>'));
  // Another name and none of the words: another box in the place of the deleted one, even in much the same look.
  const badge = (label: string, text: string, look: string): string => `<div data-label="${label}" style="left:10px;width:180px;height:64px;${look}">${text}</div>`;
  asks(around(badge('Free badge', 'Free', 'font:600 18px a')), around(badge('Price', 'Ten', 'font:600 18px a')), around(badge('Free badge', 'Free', 'top:4px')));
  joins(around(badge('Free badge', 'Free', 'top:0')), around(badge('Price', 'Free', 'top:0')), around(badge('Free badge', 'Free', 'top:4px')), around(badge('Price', 'Free', 'top:4px')));
  asks(around('<div data-text style="left:10px;top:20px;width:800px">Harbor days</div>'), around('<div data-text style="left:10px;top:20px">Harbor days</div>'), around('<div class="c" style="left:10px;top:20px;width:800px">All new</div>'));
  asks(around(badge('Free badge', 'Free', 'top:0')), around(badge('Free badge', 'Free', 'top:0').replace(' data-label="Free badge"', '').replace('Free', 'Ten')), around(badge('Free badge', 'Free', 'top:0').replace('style', 'class="a" style')));
  // Two in the look of the old one, and neither has its words.
  const title = (text: string, look = 'font-size:40px;color:red'): string => `<h1 style="${look}">${text}</h1>`;
  asks(around(title('Harbor days')), around(`${title('One')}\n<div data-group="">${title('Two or three of them')}</div>`), around(title('Harbor days', 'font-size:40px')));
  // Deleted by one and rewritten by the other, which also moved what is beside it.
  asks(slide('<p>First line</p>\n<h1>Harbor</h1>\n<img src="a">'), slide('<p>First line</p>\n<img src="a">'), slide('<img src="a">\n<p>First line</p>\n<h1>All new</h1>'));
  // A copy of another picture where the deleted one was; the same one with another file.
  const picture = (file: string, alt: string, look = ''): string => `<img src="${file}" alt="${alt}" style="top:200px;width:480px;height:270px${look}">`;
  asks(slide(`${picture('a', 'Dawn')}\n${picture('b', '')}`), slide(`${picture('a', 'Dawn')}\n${picture('b', '', ';left:0')}`), slide(`${picture('a', 'Dawn', ';left:0')}\n${picture('a', 'Dawn')}`));
  joins(slide(`${picture('a', 'Dawn')}\n${picture('b', '')}`), slide(`${picture('a', 'Dawn')}\n${picture('b', '', ';left:0')}`), slide(`${picture('a', 'Dawn')}\n${picture('c', '')}`), slide(`${picture('a', 'Dawn')}\n${picture('c', '', ';left:0')}`));
});

test('a new element whose neighbors are both gone has no place', () => {
  const [a, b, c, d] = ['A', 'B', 'C', 'D'].map((one) => `<p>${one} pier with its own words</p>`) as [string, string, string, string];
  const base = slide([a, b, c, d].join('\n'));
  const mine = slide([a, b, '<img src="/_blob/new" alt="">', c, d].join('\n'));
  asks(base, mine, slide([a, d, `<div data-group="">${b}\n${c}</div>`].join('\n')));
  asks(base, mine, slide([a, d].join('\n')));
  joins(base, mine, slide([a, b, d].join('\n')), slide([a, b, '<img src="/_blob/new" alt="">', d].join('\n')));
  joins(base, mine, slide([b, c, d, a].join('\n')), slide([b, '<img src="/_blob/new" alt="">', c, d, a].join('\n')));
});

test('of equal elements one is lost and one is new: nobody can tell which is which', () => {
  const card = (inside = '<h3>Name</h3><p>What this person does</p>'): string => `<div class="card">${inside}</div>`;
  const row = (...cards: string[]): string => slide(`<div class="row">\n${cards.join('\n')}\n</div>`);
  asks(row(card(), card(), card()), row(card(), card(), card('<h3 class="big">Name</h3><p>What this person does</p>')), row(card(), card('<p>What this person does</p>'), card('<h3>Else</h3><p>What this person does</p><h3>Name</h3>')));
});

/*
 * Random edits of real files. In the model below every element and every word has a number that the merge never sees, so
 * what a right join holds is known from the numbers alone. Results are read with another reader than the merge's.
 */

interface Part {
  id: number;
  /** The white space before it. */
  lead: string;
  /** A word (or a line of a script or style sheet) when there is no `tag`. */
  text: string;
  tag?: string;
  attrs: Map<string, string | null>;
  parts: Part[];
  tail: string;
  close: string;
}
type Versions = { base: Part; mine: Part; site: Part };
class Conflict extends Error {}

const LINES = new Set(['script', 'style']);
let lastId = 0;
const part = (lead: string, text: string, tag?: string, attrs: [string, string | null][] = [], parts: Part[] = []): Part =>
  ({ id: ++lastId, lead, text, tag, attrs: new Map(attrs), parts, tail: '', close: tag && !VOID_ELEMENTS.has(tag) ? `</${tag}>` : '' });
const words = (text: string): Part[] => [...text.matchAll(/(\s*)(&[^;\s]+;|\{\{.*?\}\}|[\p{Script=Han}]|[^\s\p{Script=Han}\p{P}\p{S}]+|\S)/gu)].map((match) => part(match[1]!, match[2]!));

function read(source: string): Part {
  const convert = (nodes: HtmlNode[], into: Part): Part => {
    let lead = '';
    for (const node of nodes) {
      const raw = source.slice(node.start, node.end);
      if (node.type === 'text' && LINES.has(into.tag!)) into.parts.push(...raw.split(/(?<=\n)/).map((line) => part('', line)));
      else if (node.type === 'text') {
        const found = words(raw);
        if (found[0]) found[0].lead = lead + found[0].lead;
        into.parts.push(...found);
        lead = (found.length ? '' : lead) + /\s*$/.exec(raw)![0];
      } else {
        const child = node.type === 'comment' ? part(lead, raw) : convert(node.children, part(lead, '', node.rawTag, node.attrs.map((attr) => {
          const raw = source.slice(attr.start, attr.end);
          const value = /^([^=]*)="([^]*)"$/.exec(raw);
          return value ? [value[1]!, value[2]!] : [raw, null];
        })));
        if (node.type === 'element') child.close = node.selfClosing && !VOID_ELEMENTS.has(node.tag) ? '/' : child.close;
        into.parts.push(child);
        lead = '';
      }
    }
    into.tail = lead;
    return into;
  };
  return convert(parseHtml(source), part('', '', '#root'));
}
const start = ({ tag, attrs, close }: Part): string => `<${tag}${[...attrs].map(([name, value]) => (value === null ? ` ${name}` : ` ${name}="${value}"`)).join('')}${close === '/' ? '/' : ''}>`;
const write = (node: Part): string => (node.tag ? `${node.tag === '#root' ? '' : start(node)}${node.parts.map((child) => child.lead + write(child)).join('')}${node.tail}${node.tag === '#root' || node.close === '/' ? '' : node.close}` : node.text);

const styleOf = (value: string): Map<string, string> => new Map(value.split(/;(?![^(]*\))/).filter((one) => one.trim()).map((one) => [one.slice(0, one.indexOf(':')).trim(), one.slice(one.indexOf(':') + 1).trim()]));
/** What a tag says, as single facts. */
function facts(node: Part): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of node.attrs) {
    if (name === 'style') for (const [key, set] of styleOf(value ?? '')) out.set(`style ${key}`, set);
    else if (name === 'class') for (const word of (value ?? '').split(/\s+/)) word && out.set(`class ${word}`, '');
    else out.set(name, value ?? '');
  }
  return out;
}

interface Place {
  node: Part;
  parent: Part | null;
}
function places(root: Part): Map<number, Place> {
  const out = new Map<number, Place>([[root.id, { node: root, parent: null }]]);
  const walk = (node: Part): void => node.parts.forEach((child) => (out.set(child.id, { node: child, parent: node }), walk(child)));
  walk(root);
  return out;
}
/** The text of a part with the numbers in it: equal when nothing in it changed. */
const numbered = (node: Part): string => `${node.id}:${node.tag ? `${start(node)}[${node.parts.map((child) => child.lead + numbered(child)).join('')}${node.tail}]` : node.text}`;

/** A part as the checks compare it. */
interface Fact {
  id: number;
  tag?: string;
  text: string;
  said: Map<string, string>;
  parts: Fact[];
}
const fact = (node: Part): Fact => ({ id: node.id, tag: node.tag, text: (node.lead ? ' ' : '') + node.text.trim(), said: facts(node), parts: node.parts.map(fact) });
const hasWords = (node: Fact): boolean => !LINES.has(node.tag!) && node.parts.some((child) => !child.tag);
/** Equal for parts that say the same with their elements in any order. */
const shape = (node: Fact): string => (node.tag ? `${node.text}<${node.tag} ${[...node.said].map((one) => one.join('=')).sort().join('|')}>${hasWords(node) ? node.parts.map(shape).join('').trim() : alone(node).map((one) => shape(one).trim()).sort().join(' ')}</>` : node.text);
const alone = (node: Fact): Fact[] => node.parts.filter((one) => one.tag || one.text.trim());

/** The longest list of parts that are the same in both, in their order. */
function aligned(one: Part[], other: Part[], isSame: (x: Part, y: Part) => boolean): [Part, Part][] {
  const best = Array.from({ length: one.length + 1 }, () => new Array<number>(other.length + 1).fill(0));
  for (let i = one.length - 1; i >= 0; i--) {
    for (let j = other.length - 1; j >= 0; j--) best[i]![j] = isSame(one[i]!, other[j]!) ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
  }
  const out: [Part, Part][] = [];
  for (let i = 0, j = 0; i < one.length && j < other.length; ) {
    if (isSame(one[i]!, other[j]!)) out.push([one[i++]!, other[j++]!]);
    else if (best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/**
 * Tells the numbers of a side as its text tells them. A copy nobody changed is the original, of equal elements that are
 * all still there the first is the first, what both sides added alike is one, and a new element right where one that
 * looked the same was deleted is that one with other words.
 */
function settle({ base, mine, site }: Versions, joined: string): void {
  const was = places(base);
  const parentIn = (all: Map<number, Place>, id: number): number | undefined => all.get(id)?.parent?.id;
  /** Gives a part the numbers of another that is equal to it. */
  const take = (to: Part, from: Part): void => (to.parts.forEach((child, i) => take(child, from.parts[i]!)), void (to.id = from.id));
  for (const side of [mine, site]) {
    const now = places(side);
    for (const { node } of now.values()) {
      if (!node.tag || was.has(node.id)) continue;
      const text = write(node);
      const equal = [...was.values()].filter((one) => one.node.tag === node.tag && write(one.node) === text);
      const beside = parentIn(now, node.id);
      // Away from there only one that is the only one of its kind.
      const only = equal.length === 1 && text.length >= 20;
      const old = equal.find((one) => (only || one.parent!.id === beside) && !(now.has(one.node.id) && write(now.get(one.node.id)!.node) === text));
      if (!old) continue;
      const original = now.get(old.node.id)?.node;
      if (original) for (const inner of places(original).values()) inner.node.id = ++lastId;
      take(node, old.node);
      return settle({ base, mine, site }, joined);
    }
    for (const { node } of was.values()) {
      const there = places(side);
      const elements = node.parts.filter((one) => one.tag);
      for (const text of new Set(elements.map(write))) {
        const list = elements.filter((one) => write(one) === text);
        if (list.length < 2) continue;
        const sides = there.get(node.id)?.node.parts.filter((one) => list.some(({ id }) => id === one.id)) ?? [];
        const own = there.get(node.id)?.node.parts ?? [];
        // As many as before, some with something else in them: each is the one that was at its place.
        const isElsewhere = list.some((one) => there.has(one.id) && there.get(one.id)!.parent!.id !== node.id);
        if (sides.length < list.length && !isElsewhere && own.length === node.parts.length && own.every((one, i) => one.tag === node.parts[i]!.tag && (list.includes(node.parts[i]!) || one.id === node.parts[i]!.id))) {
          own.forEach((one, i) => {
            const [from, to] = [was.get(one.id)?.node, node.parts[i]!];
            if (!list.includes(to) || from === to) return;
            const numbers = new Map<number, number>([[one.id, to.id]]);
            const walk = (x: Part, y: Part): void => (numbers.set(x.id, y.id), x.parts.forEach((child, k) => walk(child, y.parts[k]!)));
            if (from) walk(from, to);
            for (const inner of places(one).values()) inner.node.id = numbers.get(inner.node.id) ?? inner.node.id;
          });
          continue;
        }
        // Of fewer than there were, nobody can tell which are left, unless all are as they were.
        if (sides.length < list.length && (isElsewhere || sides.some((one) => write(one) !== text))) continue;
        const plain = sides.map((one) => list.find(({ id }) => id === one.id)!);
        // Which are left is told by what is beside them, and else they are the first ones.
        const kept = aligned(elements, own.filter((one) => one.tag), (one, other) => write(one) === write(other) || (one.id === other.id && !list.includes(one)));
        const byPlace = sides.map((one) => kept.find(([, there]) => there === one)?.[0]);
        const wanted = byPlace.every((one) => one && list.includes(one)) ? (byPlace as Part[]) : list;
        if (plain.every((one, i) => one === wanted[i])) continue;
        const numbers = new Map<number, number>();
        const walk = (from: Part, to: Part): void => (numbers.set(from.id, to.id), from.parts.forEach((child, i) => walk(child, to.parts[i]!)));
        plain.forEach((one, i) => walk(one, wanted[i]!));
        for (const one of sides) for (const inner of places(one).values()) inner.node.id = numbers.get(inner.node.id) ?? inner.node.id;
      }
    }
  }
  for (const side of [mine, site]) {
    const now = places(side);
    for (const { node } of was.values()) {
      const [old, own] = [node.parts, now.get(node.id)?.node.parts ?? []];
      if (old.length !== own.length || old.some((one, i) => !one.tag || one.tag !== own[i]!.tag)) continue;
      const looksSame = (one: Part, other: Part): boolean => [...facts(one)].filter(([key, value]) => facts(other).get(key) === value).length * 2 >= facts(one).size;
      old.forEach((one, i) => !now.has(one.id) && !was.has(own[i]!.id) && looksSame(one, own[i]!) && (own[i]!.id = one.id));
    }
  }
  // A copy that was changed is the original when that is gone and the words are still the same.
  const wordsOf = (node: Part): Part[] => (node.tag ? node.parts.flatMap(wordsOf) : node.text.trim() ? [node] : []);
  for (const side of [mine, site]) {
    const now = places(side);
    for (const { node, parent } of now.values()) {
      if (!node.tag || was.has(node.id)) continue;
      const own = wordsOf(node);
      const beside = was.get(parent!.id)?.node.parts ?? [];
      const text = (one: Part): string => wordsOf(one).map((word) => word.text).join(' ');
      // The only one of its tag before and now, with all its tag said, was written anew: the files cannot tell it from another one.
      const isOnly = [beside, parent!.parts].every((parts) => parts.filter((one) => one.tag === node.tag).length === 1);
      const old = beside.find((one) => one.tag === node.tag && !now.has(one.id) && own.length > 0 && (text(one) === text(node) || (isOnly && [...facts(one)].every(([key, value]) => facts(node).get(key) === value))))
        // Or it went further away with all of its words.
        ?? [[...was.values()].map((one) => one.node).filter((one) => one.tag === node.tag && text(one).length >= 20 && text(one) === text(node))].find((list) => list.length === 1 && !now.has(list[0]!.id))?.[0];
      if (!old) continue;
      node.id = old.id;
      const numbers = text(old) === text(node) ? wordsOf(old) : [];
      own.forEach((one, i) => numbers[i] && (one.id = numbers[i].id));
      return settle({ base, mine, site }, joined);
    }
  }
  // One that says nothing any more of what it said, in its words or its tag, is another one; without attributes, when it is elsewhere too.
  const oneBefore = (parts: Part[], id: number): number | undefined => parts.slice(0, parts.findIndex((one) => one.id === id)).findLast((one) => one.tag && was.has(one.id))?.id;
  for (const side of [mine, site]) {
    const now = places(side);
    for (const { node, parent } of now.values()) {
      const old = was.get(node.id)?.node;
      if (!old?.tag || !isRenewed(node.id, was, now)) continue;
      const said = facts(node);
      const isThere = old.attrs.size === 0 && parent!.id === was.get(node.id)!.parent!.id && oneBefore(parent!.parts, node.id) === oneBefore(was.get(node.id)!.parent!.parts, node.id);
      if (!isThere && [...facts(old)].every(([key, value]) => said.get(key) !== value)) node.id = ++lastId;
    }
  }
  const [inMine, inSite] = [places(mine), places(site)];
  /** Equal to one the base has in the same element: when both sides put one more somewhere, it may be one copy or two. */
  const isCopy = (node: Part, parent: Part): boolean => {
    const text = write(node);
    const [old, one, other, now] = [write(base), write(mine), write(site), joined].map((file) => file.split(text).length) as [number, number, number, number];
    return now < one + other - old && Boolean(was.get(parent.id)?.node.parts.some((there) => write(there) === text));
  };
  for (const { node, parent } of inSite.values()) {
    if (!node.tag || was.has(node.id) || inMine.has(node.id)) continue;
    const before = (parts: Part[], id: number): number | undefined => parts.slice(0, parts.findIndex((one) => one.id === id)).findLast((one) => was.has(one.id))?.id;
    const known = (one: Part): string => one.parts.filter((child) => was.has(child.id)).map((child) => child.id).join();
    const twin = inMine.get(parent!.id)?.node.parts.find((one) => !was.has(one.id) && !inSite.has(one.id)
      && ((write(one) === write(node) && (isCopy(node, parent!) || before(inMine.get(parent!.id)!.node.parts, one.id) === before(parent!.parts, node.id))) || (Boolean(known(one)) && known(one) === known(node) && start(one) === start(node))))
      ?? [...inMine.values()].map((one) => one.node).find((one) => one.tag && !was.has(one.id) && !inSite.has(one.id) && Boolean(known(one)) && known(one) === known(node) && start(one) === start(node));
    if (!twin) continue;
    if (write(twin) === write(node) && !known(node)) take(node, twin);
    else node.id = twin.id;
    return settle({ base, mine, site }, joined);
  }
}

/** Whether a side left a part of another version alone, and all that the other version has in it. */
function untouched(node: Part, base: Part, side: Part): boolean {
  const [was, now] = [places(base), places(side)];
  return [...places(node).keys()].every((id) => !was.has(id) || (now.has(id) && numbered(now.get(id)!.node) === numbered(was.get(id)!.node)));
}

/** Whether an element of the base has none of its old words left in a side: as well another one in its place. */
function isRenewed(id: number, was: Map<number, Place>, now: Map<number, Place>): boolean {
  const [old, own] = [was.get(id)?.node, now.get(id)?.node];
  return Boolean(old && own && old.parts.some((one) => !one.tag) && ![...places(own).keys()].some((one) => one !== id && was.has(one)));
}

/** The parts that keep their place among those around them however a side's moves are told. */
function stayed(was: Map<number, Place>, now: Map<number, Place>): Set<number> {
  const out = new Set<number>();
  for (const { node } of now.values()) {
    const isNew = (id: number): boolean => !node.parts.some((one) => !one.tag) && isRenewed(id, was, now);
    const ids = node.parts.map((one) => one.id).filter((id) => was.get(id)?.parent?.id === node.id && !isNew(id));
    const at = new Map([...was.keys()].map((id, i) => [id, i]));
    const run = (list: number[], fits: (x: number, y: number) => boolean): number[] => list.reduce<number[]>((all, id) => [...all, 1 + Math.max(0, ...all.filter((_, i) => fits(list[i]!, id)))], []);
    const up = run(ids, (x, y) => at.get(x)! < at.get(y)!);
    const down = run([...ids].reverse(), (x, y) => at.get(x)! > at.get(y)!).reverse();
    const longest = Math.max(0, ...up);
    ids.forEach((id, i) => up[i]! + down[i]! - 1 === longest && !ids.some((_, j) => j !== i && up[j] === up[i] && up[j]! + down[j]! - 1 === longest) && out.add(id));
  }
  return out;
}

interface Right {
  root: Fact;
  before: Map<number, Set<number>>;
  free: boolean;
  /** Whether a new part is beside one it was put beside, among those of the result. */
  isBeside(id: number, list: number[]): boolean;
  /** 2 for one the base has, 1 for a new one, 0 for one of several that are just alike: only those of one kind have an order. */
  kind(id: number): 0 | 1 | 2;
}

/** The right join by the numbers, and which of two siblings comes first where that is known. Throws {@link Conflict}. */
function rightJoin(v: Versions): Right {
  const [b, m, s] = [places(v.base), places(v.mine), places(v.site)];
  const deleted = (id: number, there: Map<number, Place>): boolean => b.has(id) && !there.has(id);
  const said = (node: Part): string => `${node.text}${[...facts(node)].sort().join()} ${node.parts.map((child) => child.id).join()}`;
  for (const [gone, other] of [[m, s], [s, m]] as const) {
    for (const [id, was] of b) {
      const now = other.get(id);
      // What it held is looked at on its own: the side may have taken it out first.
      // Words that only went into a new tag around them are not changed.
      const parent = now?.parent && !now.node.tag && !b.has(now.parent.id) ? other.get(now.parent.id)!.parent! : now?.parent;
      if (deleted(id, gone) && now && (said(now.node) !== said(was.node) || parent!.id !== was.parent!.id)) throw new Conflict(`deleted and changed: ${write(was.node)}, now ${write(now.node)}`);
    }
  }
  const parentOf = (id: number): number => {
    const [was, mine, site] = [b, m, s].map((there) => there.get(id)?.parent?.id);
    if (was !== undefined) {
      if (mine !== was && site !== was && mine !== site) {
        // Words both put into a new tag, one around more of them than the other: they are in the inner one.
        const held = [m, s].map((there, i) => new Set(there.get([mine, site][i]!)?.node.parts.map((one) => one.id)));
        const inside = (few: Set<number>, many: Set<number>): boolean => [...few].every((one) => many.has(one));
        if (b.get(id)!.node.tag || b.has(mine!) || b.has(site!) || !(inside(held[0]!, held[1]!) || inside(held[1]!, held[0]!))) throw new Conflict('moved twice');
        return (inside(held[0]!, held[1]!) ? mine : site)!;
      }
      return (mine !== was ? mine : site)!;
    }
    const [own, others] = mine === undefined ? [s, m] : [m, s];
    const { parent, node } = own.get(id)!;
    if (deleted(parent!.id, others)) throw new Conflict('added to a deleted one');
    // A new one goes where the other side took both around it.
    const at = parent!.parts.indexOf(node);
    const near = [parent!.parts.slice(0, at).findLast((one) => b.has(one.id)), parent!.parts.slice(at).find((one) => b.has(one.id))].map((one) => {
      const there = one && others.get(one.id)?.parent?.id;
      return there === (one && b.get(one.id)!.parent!.id) ? undefined : there;
    });
    return near[0] !== undefined && near[0] === near[1] ? near[0] : parent!.id;
  };
  const children = new Map<number, number[]>();
  for (const id of new Set([...b.keys(), ...m.keys(), ...s.keys()])) {
    if (id === v.base.id || deleted(id, m) || deleted(id, s)) continue;
    const parent = parentOf(id);
    children.set(parent, [...(children.get(parent) ?? []), id]);
  }
  const orders = [b, m, s].map((there) => new Map([...there].map(([id, { parent }], i) => [id, { at: i, parent: parent?.id }])));
  type Order = (typeof orders)[number];
  /** Where a part is in a version: for a new box the version does not have, where the first of what it holds is. */
  const spot = (order: Order, id: number): { at: number; parent?: number } | undefined => order.get(id) ?? children.get(id)?.map((child) => spot(order, child)).find(Boolean);
  const [stayedMine, stayedSite] = [stayed(b, m), stayed(b, s)];
  /** The part itself, or the first one of the base in it. */
  const known = (id: number): number | undefined => (b.has(id) ? id : children.get(id)?.map(known).find((one) => one !== undefined));
  /** A new box that is not where what it holds was. */
  const away = (id: number, box: Order, side: Set<number>): boolean => {
    const [inside, here] = [orders[0]!.get(known(id)!)!, box.get(id)!];
    return [...side].some((one) => orders[0]!.get(one)!.parent === inside.parent && box.get(one)!.parent === here.parent && orders[0]!.get(one)!.at < inside.at !== box.get(one)!.at < here.at);
  };
  /** Whether there is another one just like it beside it: nobody can tell which of them is the old one. */
  const isDoubled = (id: number): boolean => {
    const { node, parent } = b.get(id)!;
    return Boolean(node.tag) && [b, m, s].some((there) => there.get(parent?.id ?? -1)?.node.parts.some((one) => one.id !== id && one.tag === node.tag && write(one) === write(node)));
  };
  const isOld = (id: number): boolean => b.has(id) && !isRenewed(id, b, m) && !isRenewed(id, b, s) && !isDoubled(id);
  const before = new Map<number, Set<number>>();
  let free = false;
  const sorted = (ids: number[]): number[] => {
    const spots = new Map(ids.map((id) => {
      const isAway = !b.has(id) && known(id) !== undefined && away(id, orders[m.has(id) ? 1 : 2]!, m.has(id) ? stayedMine : stayedSite);
      return [id, orders.map((order) => (isAway ? order.get(id) : spot(order, id)))];
    }));
    for (const x of ids) {
      before.set(x, new Set());
      for (const y of ids) {
        if (x === y) continue;
        const [was, mine, site] = orders.map((_, i) => {
          const [one, other] = [spots.get(x)![i], spots.get(y)![i]];
          return one && other && one.parent === other.parent ? one.at < other.at : undefined;
        });
        // Beside one that the other side took elsewhere is no place.
        const loose = was === undefined && [x, y].some((id) => known(id) && (known(id) === id ? Boolean(b.get(id)!.node.tag) : !orders[mine === undefined ? 2 : 1]!.has(id)) && !(mine === undefined ? stayedMine : stayedSite).has(known(id)!));
        const answer = loose || (mine === undefined && site === undefined) ? undefined : was === undefined ? mine ?? site : mine !== undefined && mine !== was ? mine : site ?? was;
        if (answer) before.get(x)!.add(y);
        if (answer === undefined) free = true;
      }
    }
    const rest = new Set(ids);
    const out: number[] = [];
    while (rest.size) {
      const first = (counts: (x: number, y: number) => boolean): number[] => [...rest].filter((y) => ![...rest].some((x) => before.get(x)!.has(y) && counts(x, y)));
      let ready = first(() => true);
      // Between two that the other side turned round there is no place: a new one is beside one of them, see isBeside.
      if (!ready.length) ready = first((x, y) => isOld(x) === isOld(y));
      if (!ready.length) throw new Conflict(`no order of ${[...rest].map((id) => `${id}:${(b.get(id) ?? m.get(id) ?? s.get(id))!.node.text || 'element'}${b.has(id) ? '' : m.has(id) ? ' mine' : ' site'}`).join()}`);
      const next = ready.find((id) => !b.has(id) && s.has(id)) ?? ready.find((id) => !b.has(id)) ?? ready[0]!;
      rest.delete(next);
      out.push(next);
    }
    return out;
  };
  const build = (id: number): Fact => {
    const [was, mine, site] = [b, m, s].map((there) => there.get(id)?.node);
    const node: Fact = { ...fact((mine ?? site)!), parts: sorted(children.get(id) ?? []).map(build) };
    if (!was) return node;
    const said = [was, mine!, site!].map(facts);
    node.said = new Map();
    for (const key of new Set(said.flatMap((one) => [...one.keys()]))) {
      const [old, x, y] = said.map((one) => one.get(key));
      if (x !== old && y !== old && x !== y) throw new Conflict(`${key} changed twice`);
      const now = x !== old ? x : y;
      if (now !== undefined) node.said.set(key, now);
    }
    return node;
  };
  const isBeside = (id: number, list: number[]): boolean => {
    if (b.has(id)) return true;
    const own = (m.get(id) ?? s.get(id))!.parent!.parts.filter((one) => one.tag || one.text.trim()).map((one) => one.id);
    /** Those of the base from there to the first that never moved. */
    const from = (all: number[], step: -1 | 1): Set<string> => {
      const out = new Set<string>();
      for (let i = all.indexOf(id) + step; ; i += step) {
        const one = all[i];
        if (one === undefined) return out.add('the end');
        if (b.has(one)) out.add(b.get(one)!.node.tag ? write(b.get(one)!.node) : String(one));
        if (stayedMine.has(one) && stayedSite.has(one) && isOld(one)) return out;
      }
    };
    return ([-1, 1] as const).some((step) => [...from(own, step)].some((one) => from(list, step).has(one)));
  };
  return { root: build(v.base.id), before, free, isBeside, kind: (id) => (isOld(id) ? 2 : b.has(id) ? 0 : 1) };
}

/** Finds each part of the right join in the result; throws when the result holds anything else or in another order. */
function match(right: Fact, got: Fact, rules: Right, found = new Map<number, number>()): Map<number, number> {
  const { before, isBeside } = rules;
  assert.equal(shape({ ...got, parts: [], text: '' }), shape({ ...right, parts: [], text: '' }));
  found.set(right.id, got.id);
  if (hasWords(right)) {
    assert.equal(shape(got).trim(), shape(right).trim());
    const inside = got.parts.filter((one) => one.tag);
    right.parts.filter((one) => one.tag).forEach((child, i) => match(child, inside[i]!, rules, found));
    return found;
  }
  const [parts, wanted] = [alone(got), alone(right)];
  const byShape = new Map<string, Fact[]>();
  for (const child of wanted) byShape.set(shape(child).trim(), [...(byShape.get(shape(child).trim()) ?? []), child]);
  const placed = parts.map((child) => {
    const one = byShape.get(shape(child).trim())?.shift();
    assert.ok(one, `not in the right join: ${shape(child)}\nwanted: ${[...byShape].filter(([, list]) => list.length).map(([one]) => one).join('\n        ')}`);
    match(one, child, rules, found);
    return one;
  });
  assert.deepEqual([...byShape.values()].flat().map(shape), [], 'missing in the result');
  const list = placed.map((one) => one.id);
  placed.forEach((one, i) => {
    assert.ok(isBeside(one.id, list), `beside none of its own: ${shape(one)}`);
    for (const earlier of placed.slice(0, i)) if (rules.kind(one.id) === rules.kind(earlier.id) && rules.kind(one.id)) assert.ok(!before.get(one.id)!.has(earlier.id), `out of order: ${shape(earlier)} before ${shape(one)}`);
  });
  return found;
}

/* Edits as the editors and agents make them. Each answers the numbers of the elements it touched, or null when it does not fit here. */

type Random = () => number;
const seeded = (seed: number): Random => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};
class Side {
  readonly root: Part;
  private readonly random: Random;
  private readonly name: string;
  private count = 0;
  /** Elements this side copied or moved, and all in them: with other words too, nobody could tell which one is which. */
  private readonly settled = new Set<number>();
  /** Lines this side gave other words: not moved for the same reason. */
  private readonly told = new Set<number>();
  constructor(base: Part, name: string, random: Random) {
    this.root = structuredClone(base);
    this.name = name;
    this.random = random;
  }

  private below(n: number): number {
    return Math.floor(this.random() * n);
  }
  private pick<T>(list: T[]): T {
    return list[this.below(list.length)]!;
  }
  /** A word nobody else writes. */
  private word(): string {
    return `${this.name}${++this.count}`;
  }
  private picture(): string {
    return `/_blob/${(this.name === 'm' ? 'a' : 'b').repeat(20)}${String(++this.count).padStart(12, '0')}`;
  }
  private text(n: number): Part[] {
    return words(Array.from({ length: n }, () => this.word()).join(' '));
  }

  edit(): number[] | null {
    const all = [...places(this.root).values()].filter(({ node, parent }) => parent && node.tag);
    const inside = (node: Part | null, tags: string[]): boolean => Boolean(node) && (tags.includes(node!.tag!) || inside(places(this.root).get(node!.id)!.parent, tags));
    const drawn = all.filter(({ node }) => !['html', 'head', 'body', 'meta', 'title', 'x-dc', 'helmet', 'link', 'aside', ...LINES].includes(node.tag!));
    /** Elements that are laid out one by one: not part of a line of text, a table or a drawing. */
    const blocks = drawn.filter(({ node, parent }) => !parent!.parts.some((one) => !one.tag && one.text) && !['tr', 'td', 'th', 'tbody', 'thead'].includes(node.tag!) && !inside(parent, ['svg', 'td', 'th']) && parent!.tag !== '#root');
    const lines = drawn.filter(({ node }) => node.parts.some((one) => !one.tag) && !this.settled.has(node.id));
    if (!drawn.length || !blocks.length) return null;
    const { node, parent } = this.pick(blocks);
    const at = parent!.parts.indexOf(node);
    const line = lines.length ? this.pick(lines).node : null;
    const run = (): [number, number] | null => {
      const from = this.below(line!.parts.length);
      let to = from;
      while (to < line!.parts.length && to - from < 3 && !line!.parts[to]!.tag && (to === from || this.random() < 0.6)) to++;
      return to > from ? [from, to] : null;
    };
    const kind = this.below(24);
    const ids = [...places(node).keys()];
    if (kind >= 16 && kind <= 22 && ids.some((id) => this.settled.has(id))) return null;
    if (kind >= 20 && kind <= 22 && ids.some((id) => this.told.has(id))) return null;
    if (kind >= 18 && kind <= 21) ids.forEach((id) => this.settled.add(id));
    if (line && kind <= 7) this.told.add(line.id);
    switch (kind) {
      case 0: case 1: case 2: case 3: case 4: { // other words
        const range = line && run();
        if (!range) return null;
        const fresh = this.text(1 + this.below(2));
        fresh[0]!.lead = line.parts[range[0]]!.lead;
        line.parts.splice(range[0], range[1] - range[0], ...fresh);
        return [line.id];
      }
      case 5: { // more words, or fewer
        const range = line && run();
        if (!range || line.parts.length < 4) return null;
        if (this.random() < 0.5) line.parts.splice(range[0], range[1] - range[0]);
        else line.parts.splice(range[0], 0, ...this.text(2).map((one) => ({ ...one, lead: ' ' })));
        return [line.id];
      }
      case 6: { // all of a text
        if (!line || line.parts.some((one) => one.tag)) return null;
        line.parts = this.text(2 + this.below(4));
        return [line.id];
      }
      case 7: { // bold
        const range = line && run();
        if (!range) return null;
        const inner = line.parts.slice(...range);
        const bold = part(inner[0]!.lead, '', 'b', [], inner);
        inner[0]!.lead = '';
        line.parts.splice(range[0], range[1] - range[0], bold);
        return [line.id, bold.id];
      }
      case 8: case 9: case 10: case 11: { // a look
        const { node } = this.pick(drawn);
        const style = styleOf(node.attrs.get('style') ?? '');
        const n = String(this.below(900));
        const [key, value] = this.pick([['color', `#${n.padStart(6, '3')}`], ['font-size', `${n}px`], ['background', `#${n.padStart(6, '7')}`], ['opacity', `.${n}`], ['left', `${n}px`], ['top', `${n}px`], ['width', `${n}px`], ['text-align', 'center']]);
        if (this.random() < 0.15 && style.size > 1) style.delete(this.pick([...style.keys()]));
        else style.set(key!, value!);
        node.attrs.set('style', [...style].map(([key, value]) => `${key}: ${value}`).join('; '));
        return [node.id];
      }
      case 12: { // a class
        const { node } = this.pick(drawn);
        const now = (node.attrs.get('class') ?? '').split(' ').filter(Boolean);
        if (now.length && this.random() < 0.3) now.splice(this.below(now.length), 1);
        else now.push(this.word());
        if (now.length) node.attrs.set('class', now.join(' '));
        else node.attrs.delete('class');
        return [node.id];
      }
      case 13: { // an attribute
        const { node } = this.pick(drawn);
        const pictures = drawn.filter((one) => one.node.tag === 'img');
        if (pictures.length && this.random() < 0.5) {
          const picture = this.pick(pictures).node;
          picture.attrs.set('src', this.picture());
          return [picture.id];
        }
        if (this.random() < 0.3) node.attrs.set('lang', this.pick(['fr', 'de', 'nl', 'it']));
        else node.attrs.set(this.pick(['title', 'data-label']), this.word());
        return [node.id];
      }
      case 14: case 15: { // a new element
        const fresh = this.pick([
          () => part('', '', 'p', [['style', `left: ${this.below(900)}px; top: ${this.below(900)}px`]], this.text(3)),
          () => part('', '', node.tag === 'img' ? 'p' : node.tag, [...node.attrs].filter(([name]) => name === 'class' || name === 'style'), this.text(2)),
          () => part('', '', 'div', [['class', 'card']], [part('', '', 'h3', [], this.text(1)), part('', '', 'p', [], this.text(4))]),
          () => part('', '', 'img', [['src', this.picture()], ['alt', '']]),
        ])();
        fresh.lead = node.lead;
        parent!.parts.splice(at + this.below(2), 0, fresh);
        return [fresh.id];
      }
      case 16: case 17: { // one less
        if (parent!.parts.length < 2) return null;
        parent!.parts.splice(at, 1);
        return [node.id];
      }
      case 18: case 19: { // a copy, often with other words
        const copy = structuredClone(node);
        for (const { node } of places(copy).values()) node.id = ++lastId;
        for (const { node } of places(copy).values()) if (node.attrs.has('id')) node.attrs.set('id', `e-${this.word()}`);
        const texts = [...places(copy).values()].filter((one) => one.node.parts.some((child) => !child.tag && child.text));
        if (texts.length && this.random() < 0.7) this.pick(texts).node.parts = this.text(2);
        parent!.parts.splice(at + 1, 0, copy);
        return [copy.id];
      }
      case 20: { // another place in the row
        if (parent!.parts.length < 3) return null;
        parent!.parts.splice(at, 1);
        parent!.parts.splice(this.below(parent!.parts.length + 1), 0, node);
        return [node.id];
      }
      case 21: { // into another box
        const boxes = blocks.filter((one) => one.node.tag === 'div' && one.node.parts.every((child) => child.tag) && !places(node).has(one.node.id) && one.node !== parent);
        if (!boxes.length || parent!.parts.length < 2) return null;
        parent!.parts.splice(at, 1);
        const box = this.pick(boxes).node;
        box.parts.splice(this.below(box.parts.length + 1), 0, node);
        return [node.id];
      }
      case 22: { // a group
        const next = parent!.parts[at + 1];
        if (!next?.tag || next.tag === 'aside') return null;
        const box = part(node.lead, '', 'div', [['data-group', '']], [{ ...node, lead: '' }, next]);
        parent!.parts.splice(at, 2, box);
        return [box.id, node.id, next.id];
      }
      default: { // a line of the style sheet or the script
        const sheets = all.filter((one) => LINES.has(one.node.tag!) && one.node.parts.length > 2);
        if (!sheets.length) return null;
        const sheet = this.pick(sheets).node;
        const i = this.below(sheet.parts.length);
        const now = sheet.parts[i]!.text.replace(/\d+/, () => String(1000 + this.below(9000)));
        if (now === sheet.parts[i]!.text) return null;
        sheet.parts[i] = part('', now);
        return [sheet.id];
      }
    }
  }
}

/** What the type's own checker says is wrong with a slide or a board, without the places. */
function problems(source: string, level: 'error' | 'warning' = 'warning'): string[] {
  const id = /^<section id="([^"]+)"/.exec(source)?.[1];
  const found = id ? checkSlidesProject(new Map([['deck.json', JSON.stringify({ v: 5, title: 'Deck', order: [id] })], [`slides/${id}.html`, source]]), { lints: false })
    : source.includes('<x-dc>') ? checkDcFile('Board.dc.html', source) : [];
  // A slide with an element that is drawn as it is says nothing of the rest of it: one side's notes may show when the other deleted that.
  return found.filter((one) => (one.level === 'error' || one.level === level) && !/: lang is kept only on|: lists at level \d+ disagree on styling|: text directly in a container/.test(one.message)).map((one) => one.message);
}

/** What the real files have too little of: equal cards, tables, lists, boxes in boxes, text without spaces. */
const WRITTEN = [
  `<section id="team">\n<h2>The team</h2>\n<div class="row">\n${'<div class="card"><h3>Name</h3><p>What this person does</p></div>\n'.repeat(5)}</div>\n<p class="foot">Page 3</p>\n</section>\n`,
  `<section id="plan" style="padding: 40px">\n  <h2>Plan for the year</h2>\n  <table>\n${['Quarter|Boats|Trips', 'First|3|120', 'Second|4|180', 'Third|4|240', 'Fourth|3|90'].map((row) => `    <tr>${row.split('|').map((cell) => `<td>${cell}</td>`).join('')}</tr>\n`).join('')}  </table>\n  <ul>\n    <li>Buy one more boat</li>\n    <li>Train two more captains</li>\n    <li>Open the pier at <b>Pine Island</b></li>\n    <li>Close in winter</li>\n  </ul>\n</section>\n`,
  `<section id="zh">\n<h1>晚间渡轮</h1>\n<div class="columns"><div class="left"><p>一条船停靠三个码头。</p><p>在松岛不要下船，可以看到灯塔。</p></div><div class="right"><img src="/_blob/a" alt="灯塔"><p>全程四十分钟。</p></div></div>\n</section>\n`,
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Harbor</title>\n<style>\n:root { --ink: #111111; --gap: 12px }\n.hero { padding: 60px; color: var(--ink) }\n.hero h1 {\n  font-size: 64px;\n  margin: 0;\n}\n@media (max-width: 600px) {\n  .hero { padding: 20px }\n  .grid { display: block }\n}\n.grid { display: grid; gap: 12px }\n.foot { color: #777777 }\n</style>\n</head>\n<body>\n<header class="hero"><h1>A quiet harbor</h1><p>Boats leave every morning at 7 from the north pier.</p></header>\n<main class="grid">\n${['Fishing', 'Sailing', 'Rowing', 'Swimming'].map((name, i) => `  <article class="tile" style="order: ${i}"><img src="/_blob/${name}" alt="${name}"><h3>${name}</h3><p>${name} is on every day but Monday, from ${i + 8} to ${i + 11}.</p><a href="#${i}">Book it</a></article>\n`).join('')}</main>\n<section class="notes">\n  <h2>Good to know</h2>\n  <p>Dogs are welcome. Bring <em>warm clothes</em>, and something to eat.</p>\n  <svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="9"/><path d="M0 40L40 0"/></svg>\n</section>\n<footer class="foot">Harbor office, open 9 to 5</footer>\n</body>\n</html>\n`,
  `<section id="log">\n<h2>Log of the day</h2>\n<table>\n<tr><th>Time</th><th>Pier</th><th>Boat</th></tr>\n${'<tr><td>Open</td><td></td><td></td></tr>\n'.repeat(3)}<tr><td>Noon</td><td>North</td><td></td></tr>\n${'<tr><td>Open</td><td></td><td></td></tr>\n'.repeat(2)}</table>\n</section>\n`,
  `<section id="stars">\n<h2>Five boats</h2>\n<div class="rating">${'<img src="/_blob/star" alt="A star">'.repeat(4)}<img src="/_blob/half" alt="Half a star"></div>\n<ul>\n${'  <li>To be written</li>\n'.repeat(3)}  <li>Bring warm clothes</li>\n</ul>\n${'<div class="line" style="width: 40px"></div>\n<p>One more line</p>\n'.repeat(3)}</section>\n`,
];

test('random edits of real files: a join holds what both sides did, and nothing else', (t) => {
  // A long run by hand, about a minute for 5,000 rounds; take a FROM nobody used yet, and at most a few runs at a time:
  //   OA_MERGE_HTML_ROUNDS=5000 OA_MERGE_HTML_FROM=10000000 node --test packages/daemon/test/replica-merge-html-join.test.ts
  // It stops at the first failure and prints its seed, both sides and the join. Of several equal elements the model may
  // take another one for the changed one than the merge: count what came and went before you call such a join wrong.
  const [rounds, first] = [Number(process.env.OA_MERGE_HTML_ROUNDS ?? 200), Number(process.env.OA_MERGE_HTML_FROM ?? 1)];
  const folder = new URL('../../../test-artifacts/', import.meta.url);
  const files = readdirSync(folder, { recursive: true, encoding: 'utf8' }).map((name) => name.replaceAll('\\', '/')).filter((name) => /\/project\/.*\.html$/.test(name)).sort()
    .map((name) => readFileSync(new URL(name, folder), 'utf8').replaceAll('\r\n', '\n'));
  assert.ok(files.length > 10);
  const bases = [...files, ...WRITTEN].map((source) => {
    const base = read(source);
    assert.equal(write(base), source, 'the model gives the file back');
    return base;
  });
  const seen = new Map<string, [number, number]>();
  const count = (name: string, joined: boolean): void => {
    const [yes, all] = seen.get(name) ?? [0, 0];
    seen.set(name, [yes + (joined ? 1 : 0), all + 1]);
  };
  for (let seed = first; seed < first + rounds; seed++) {
    const random = seeded(seed);
    const base = bases[Math.floor(random() * bases.length)]!;
    const [mine, site] = [new Side(base, 'm', random), new Side(base, 's', random)];
    const edits = [1, 2, 3, 5, 8, 12, 20, 30][Math.floor(random() * 8)]!;
    const touched = [mine, site].map((side) => {
      const out = new Set<number>();
      for (let done = 0, tries = 0; done < edits && tries < 300; tries++) {
        const ids = side.edit();
        ids?.forEach((id) => out.add(id));
        if (ids) done++;
      }
      return out;
    });
    const [b, m, s] = [write(base), write(mine.root), write(site.root)];
    const joined = mergeHtml(b, m, s);
    const swapped = mergeHtml(b, s, m);
    const kind = [...touched[0]!].some((id) => touched[1]!.has(id)) ? 'the same element' : 'other elements';
    const versions = { base, mine: mine.root, site: site.root };
    let right: ReturnType<typeof rightJoin> | null = null;
    let conflict = '';
    settle(versions, joined ?? '');
    try {
      right = rightJoin(versions);
    } catch (error) {
      if (!(error instanceof Conflict)) throw error;
      conflict = error.message;
    }
    count(`${String(edits).padStart(2)} edits a side, ${kind}${right ? '' : ', against each other'}`, joined !== null);
    try {
      assert.equal(mergeHtml(b, m, b), m);
      assert.equal(mergeHtml(b, b, s), s);
      assert.equal(joined === null, swapped === null, 'one way round only');
      if (joined === null) continue;
      assert.ok(right, `joined, but ${conflict}`);
      const known = new Set([b, m, s].flatMap((one) => problems(one)));
      // A side that is broken itself is told of more or less, by what else there is.
      if (![m, s].some((one) => problems(one, 'error').length)) assert.deepEqual(problems(joined).filter((one) => !known.has(one)), [], 'as valid as the two sides');
      for (const [text, there] of [[joined, true], [swapped!, false]] as const) {
        const result = read(text);
        assert.equal(write(result), text);
        const found = match(right.root, fact(result), right);
        if (!there) continue;
        // What only one side changed is in the result as that side wrote it.
        const [was, x, y, now] = [base, mine.root, site.root, result].map(places) as [Map<number, Place>, Map<number, Place>, Map<number, Place>, Map<number, Place>];
        for (const [id, at] of found) {
          const [old, one, other, got] = [was.get(id), x.get(id), y.get(id), now.get(at)!];
          if (got.node.tag === '#root') continue;
          const own = !old ? null : untouched(other!.node, base, mine.root) ? other : untouched(one!.node, base, site.root) ? one : null;
          // One that only wrote it another way did not change it.
          const isSame = own && shape(fact(own.node)) === shape(fact(old!.node));
          if (own && !(isSame && write(got.node) === write(old!.node))) assert.equal(write(got.node), write(own.node));
          assert.ok([old, one, other].some((side) => side?.node.lead === got.node.lead) || !got.node.tag, 'the space before it');
        }
      }
      if (!right.free) assert.equal(swapped, joined);
      assert.equal(mergeHtml(b, m, joined), joined);
      assert.equal(mergeHtml(b, joined, s), joined);
    } catch (error) {
      (error as Error).message = `seed ${seed}: ${(error as Error).message}\n--- base\n${b}\n--- mine\n${m}\n--- site\n${s}\n--- joined\n${joined}`;
      throw error;
    }
  }
  for (const [name, [yes, all]] of [...seen].sort(([x], [y]) => x.localeCompare(y))) t.diagnostic(`${name}: ${yes} of ${all} joined (${Math.round((100 * yes) / all)}%)`);
});

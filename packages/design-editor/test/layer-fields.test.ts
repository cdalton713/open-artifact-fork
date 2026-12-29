import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseTemplate } from '@openartifactsai/dc';
import { renderTemplate } from '@openartifactsai/dc/render';
import { expressionFields, interactiveLists, layerFields, transferLayer } from '../src/lib/layer-fields.ts';
import { imageKeys, packImages, unpackImages } from '../src/lib/clipboard-images.ts';
import { anonymousPaths, projectSuffix } from '../src/lib/project-paths.ts';
import { clipboardData, payloadFromHtml, remapBoardReferences } from '../src/lib/clipboard-data.ts';

const menu = '<nav><sc-for list="{{links}}" as="tab"><a key="{{tab.href}}" href="{{tab.href}}" onClick="{{tab.open}}">{{$index}} {{tab.name}}</a></sc-for></nav>';
const copy = { links: [{ name: 'Gardens & paths', href: '#a' }, { name: 'Water', href: '#b' }] };

test('identifiers in expressions exclude property names and quotes', () => {
  assert.deepEqual(expressionFields('row.title + $index + ax + "foo"'), ['row', '$index', 'ax']);
  assert.deepEqual(expressionFields('items[pos].name === "yes"'), ['items', 'pos']);
});

test('only a destination missing a list gets its visible rows, with event handlers and keys removed', () => {
  const fields = layerFields(menu, copy)!;
  assert.deepEqual(Object.keys(fields.values), []);
  assert.equal(transferLayer(menu, fields, null, '', {}), '<nav><a href="#a">0 Gardens &amp; paths</a><a href="#b">1 Water</a></nav>');
  assert.equal(transferLayer(menu, fields, null, '', { links: [] }), menu);
  assert.equal(transferLayer(menu, fields, null, '<x-dc></x-dc><script data-dc-script>function links() {}</script>', {}), menu);
  assert.equal(transferLayer(menu, layerFields(menu, copy, true), null, '', {}), menu);
  assert.equal(interactiveLists('this.setState({ opened: true })'), true);
  assert.equal(interactiveLists('<button onClick="{{send}}"></button>'), true);
});

test('nested lists use their own index and outer value. The result is escaped once', () => {
  const markup = '<ul><sc-for list="{{groups}}" as="set"><li>{{set.title}}<sc-for list="{{set.labels}}"><b>{{$index}}: {{item}}</b></sc-for></li></sc-for></ul>';
  const data = { groups: [{ title: 'N', labels: ['a < b', 'o'] }, { title: 'S', labels: [] }] };
  assert.equal(transferLayer(markup, layerFields(markup, data), null, '', {}), '<ul><li>N<b>0: a &lt; b</b><b>1: o</b></li><li>S</li></ul>');
});

test('keeps an incomplete, too large or top-level list intact', () => {
  for (const source of [
    menu.slice(5, -6), menu.replace('<sc-for ', '<sc-for dc-slot="a" '), menu.replace('{{tab.name}}', '{{missing}}'),
    menu.replace('{{tab.name}}', '<style>{{tab.name}}</style>'),
  ]) assert.equal(transferLayer(source, layerFields(source, copy), 'fallback', '', {}), source);
  const large = { links: Array(30_000).fill(copy.links[0]) };
  assert.equal(transferLayer(menu, layerFields(menu, large), 'fallback', '', {}), menu);
});

test('serialized fields reject active content or more than one rendering of the same list', () => {
  const fields = layerFields(menu, copy)!;
  const source = () => clipboardData({ kind: 'elements', board: 'One.dc.html', html: [menu], fields: [fields] }).html;
  assert.ok(payloadFromHtml(source()));
  fields.loops.push(fields.loops[0]!);
  assert.equal(transferLayer(menu, fields, null, '', {}), menu);
  fields.loops[0]!.html = '<script src="other"></script>';
  assert.equal(payloadFromHtml(source()), null);
});

test('scalar values in both forms travel without list data', () => {
  const fields = layerFields('<div>{{heading}}</div>', { heading: 'New', previous: 2, rows: [1] }, false, '{{previous}} {{rows}}');
  assert.deepEqual({ ...fields?.values }, { heading: 'New', previous: 2 });
  assert.equal(transferLayer('<div>{{heading}}</div>', fields, null, '', {}), '<div>New</div>');
});

test('renaming a pasted picture changes its upload name and references together without touching bytes', async () => {
  const markup = '<img src="assets/weekend.png">';
  const packed = packImages({ kind: 'elements', board: 'Main.dc.html', html: [markup, markup] }, 'other', () => 'data:image/png;base64,YWJj').payload;
  const aliases = anonymousPaths(imageKeys(packed), new Set(), () => 0);
  let count = 0;
  const { payload } = await unpackImages(packed, async file => {
    count++;
    assert.equal(file.name, 'file-a0a0.png');
    assert.equal(await file.text(), 'abc');
    return 'media/upload.png';
  }, aliases);
  assert.equal(count, 1);
  assert.equal(payload.kind, 'elements');
  assert.deepEqual(payload.html, Array(2).fill('<img src="media/upload.png">'));
});

test('private paste names avoid existing folders and match import and prototype link destinations', () => {
  const random = () => 0;
  assert.equal(projectSuffix(random), 'a0a0');
  const names = anonymousPaths(['Club/Map.dc.html', 'Club/Zone.dc.html', 'assets/Banner.png'], new Set(['folder1/Main.dc.html']), random);
  assert.equal(names.get('Club/Map.dc.html'), 'folder2/Artboard-a0a0.dc.html');
  assert.equal(names.get('assets/Banner.png'), 'assets/file-a0a0.png');
  const html = '<x-dc><div><dc-import name="Map"></dc-import><a href="Map.dc.html#north">Go</a></div></x-dc>';
  const result = remapBoardReferences(html, 'Club/Zone.dc.html', names);
  assert.equal(result, html.replaceAll('Map', 'Artboard-a0a0'));
});

test('only script names, template holes, property declarations and live values supply a binding', () => {
  const markup = '<div>{{title}}<sc-for list="{{rows}}"><p>{{item}}</p></sc-for></div>';
  const fields = layerFields(markup, { title: 'Notices', rows: ['Day', 'Night'] });
  const send = (dest: string, scope = {}) => transferLayer(markup, fields, null, dest, scope);
  const literal = '<div>Notices<p>Day</p><p>Night</p></div>';
  assert.equal(send('<x-dc><textarea rows="8" title="old"></textarea></x-dc>'), literal);
  assert.equal(send('<title>Home</title><x-dc><article class="rows">Intro</article></x-dc>'), literal);
  assert.equal(send('<x-dc><p>{{title}}</p></x-dc>'), '<div>{{title}}<p>Day</p><p>Night</p></div>');
  assert.equal(send('<x-dc></x-dc><script data-dc-script>class View { read() {return {title,rows}} }</script>'), markup);
  assert.equal(send(`<x-dc></x-dc><script data-dc-script data-props='{"rows":{"editor":null},"title":{"editor":"text"}}'></script>`), markup);
  assert.equal(send('<x-dc></x-dc>', { rows: [], title: null }), markup);
  assert.equal(send('<x-dc></x-dc>', { rows: undefined, title: undefined }), literal);
});

test('the rendered checked state and typed properties survive a list with no receiving data', () => {
  const draw = (html: string, values = {}) => renderToStaticMarkup(renderTemplate(parseTemplate(html), values, {
    head: null, streaming: false, stamp: false, globalComponent: () => null, importComponent: () => null,
  }));
  const markup = '<section><sc-for list="{{tasks}}"><input type="checkbox" readonly checked="{{item.done}}" title="{{item.help}}" data-id="{{item.id}}" data-label="no-{{item.id}}"></sc-for></section>';
  const data = { tasks: [{ done: false, help: null, id: 0 }, { done: true, help: '', id: 2.5 }] };
  const copy = transferLayer(markup, layerFields(markup, data), null, '', {});
  assert.equal(draw(copy), draw(markup, data));
  assert.ok(copy.includes('checked="{{false}}" title="{{null}}" data-id="{{0}}" data-label="no-0"'), copy);
  assert.ok(copy.includes('checked="{{true}}" title="{{\'\'}}" data-id="{{2.5}}" data-label="no-2.5"'), copy);
  const single = '<input type="checkbox" readonly checked="{{done}}" title="{{hint}}" data-width="{{width}}" style="padding:{{width}}px">';
  const props = { done: false, hint: null, width: 8 };
  const one = transferLayer(single, layerFields(single, props), null, '', {});
  assert.equal(draw(one), draw(single, props));
  assert.ok(one.includes('checked="{{false}}" title="{{null}}" data-width="{{8}}" style="padding:8px"'), one);
});

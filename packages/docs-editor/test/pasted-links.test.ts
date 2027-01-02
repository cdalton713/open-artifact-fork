import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Fragment, type Mark, type Node as PMNode, Slice } from 'prosemirror-model';
import { schema } from '../src/editor/schema.ts';
import { addressesIn, linkAddresses } from '../src/paste/addresses-in.ts';

const { nodes, marks } = schema;
const URL = 'https://example.com/a';

const read = (line: string) => addressesIn(line).map(({ at, text, href }) => (assert.equal(line.slice(at, at + text.length), text), assert.equal(href, text), text));

describe('the web addresses in a pasted line', () => {
  it('are every one with a scheme, wherever it stands', () => {
    assert.deepEqual(read(`see ${URL} and http://localhost:3000/x, then HTTPS://B.org`), [URL, 'http://localhost:3000/x', 'HTTPS://B.org']);
    assert.deepEqual(read(`看${URL}`), [URL]);
    assert.deepEqual(read('http://go/abc https://a http://127.0.0.1:80/'), ['http://go/abc', 'https://a', 'http://127.0.0.1:80/']);
  });

  it('not a host, a file, a mailbox or a short name alone', () => {
    for (const words of ['foo.com', 'www.foo.com/x', 'notes.md', 'me@site.org', 'mailto:me@site.org', 'go/abc', 'localhost:3000', '//a.com/x', 'tel:+123456']) assert.deepEqual(read(words), [], words);
  });

  it('end before the stops, quotes and brackets that follow; brackets of their own go with them', () => {
    for (const [line, address] of [
      ['(https://a.com/b)', 'https://a.com/b'],
      ['"https://a.com/b".', 'https://a.com/b'],
      ['<https://a.com/b>', 'https://a.com/b'],
      ['https://a.com/b?!', 'https://a.com/b'],
      ['https://a.com/b_(c)', 'https://a.com/b_(c)'],
      ['https://a.com/b_(c))', 'https://a.com/b_(c)'],
      ['https://a.com/{x}/[y]', 'https://a.com/{x}/[y]'],
      ['https://a.com/a,b;c', 'https://a.com/a,b;c'],
      ['「https://a.com/b」', 'https://a.com/b'],
      ['https://a.com/路径 x', 'https://a.com/路径'],
      ['https://a.com/?q=1&b=2#h', 'https://a.com/?q=1&b=2#h'],
    ]) assert.deepEqual(read(line!), [address], line);
  });

  it('not after a letter, inside another address, nor with a host or a login no link may have', () => {
    for (const words of [
      'xhttps://a.com/b',
      'web.archive.org/web/2020/https://a.com/b',
      'ftp://a.com/https://b.com',
      'mailto:https://a.com',
      'https://user:pw@a.com/',
      'https://例子.com/x',
      'https://a.com:99999/x',
      'https://',
      'http://.',
      'http://[::1]/x',
    ]) assert.deepEqual(read(words), [], words);
    assert.deepEqual(read('https://a.com/bhttps://c.com/d'), ['https://a.com/bhttps://c.com/d']);
    assert.deepEqual(read('https://"https://a.com'), ['https://a.com']);
  });

  it('over the limit are words: 8,192 bytes, 2,048 in a suggestion', () => {
    const long = (length: number) => 'https://a.com/'.padEnd(length, 'x');
    assert.equal(addressesIn(long(8192)).length, 1);
    assert.equal(addressesIn(long(8193)).length, 0);
    assert.equal(addressesIn(long(2048), true).length, 1);
    assert.equal(addressesIn(long(2049), true).length, 0);
  });
});

describe('what is pasted', () => {
  const t = (text: string, ...on: Mark[]) => schema.text(text, on);
  const p = (...content: PMNode[]) => nodes.paragraph!.create(null, content);
  const link = (href: string) => marks.link!.create({ href });
  const [bold, code] = [marks.bold!.create(), marks.code!.create()];
  const formula = marks.code!.create({ language: 'latex' });
  /** Each run of text as `text`, `[text](href)` when linked, `*` before it when bold. */
  const runs = (slice: Slice) => {
    const out: string[] = [];
    slice.content.descendants(node => {
      const href = marks.link!.isInSet(node.marks)?.attrs.href;
      if (node.isText) out.push(`${marks.bold!.isInSet(node.marks) ? '*' : ''}${href ? `[${node.text}](${href})` : node.text}`);
    });
    return out;
  };
  const pasted = (...content: PMNode[]) => runs(linkAddresses(Slice.maxOpen(Fragment.from(content))));

  it('has its addresses linked in every line, cell and item, the other looks kept', () => {
    assert.deepEqual(pasted(p(t(`a ${URL} b`)), p(t(URL))), ['a ', `[${URL}](${URL})`, ' b', `[${URL}](${URL})`]);
    assert.deepEqual(pasted(p(t('https://exam', bold), t('ple.com/a now'))), [`*[https://exam](${URL})`, `[ple.com/a](${URL})`, ' now']);
    const item = nodes.listItem!.create(null, p(t(`b ${URL}`)));
    assert.deepEqual(pasted(nodes.list!.create({ kind: 'bullet' }, item)), ['b ', `[${URL}](${URL})`]);
    const cell = nodes.cell!.create(null, p(t(URL)));
    assert.deepEqual(pasted(nodes.table!.create(null, nodes.tableRow!.create(null, [cell]))), [`[${URL}](${URL})`]);
  });

  it('an address that opened elsewhere opens what it says; words that stand for one keep their link', () => {
    assert.deepEqual(pasted(p(t(URL, link('https://t.example/x')), t(' and '), t('here', link(URL)))), [`[${URL}](${URL})`, ' and ', `[here](${URL})`]);
  });

  it('nothing changes in code and formulas', () => {
    for (const block of [nodes.codeBlock!.create(null, t(URL)), p(t(URL, code)), p(t(`x ${URL}`, formula)), p(t(`$\\href{${URL}}{x}$`))]) {
      const slice = Slice.maxOpen(Fragment.from(block));
      assert.ok(linkAddresses(slice).content.eq(slice.content), block.toString());
    }
    assert.deepEqual(pasted(p(t(`x${URL}`, code), t(URL))), [`x${URL}`, `[${URL}](${URL})`]);
  });
});

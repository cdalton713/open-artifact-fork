import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mergeSlideFiles as merge, mergeSlideWords, mintedId } from '../src/index.ts';

const slide = (content: string): string => `<section id="slide">${content}</section>`;
const chunk = (id: string, text: string): string => `<p id="${id}">${text}</p>`;

describe('concurrent slide files', () => {
  it('keeps both changes to any two of twelve adjacent elements, with and without ids', () => {
    for (const keyed of [false, true]) {
      const parts = Array.from({ length: 12 }, (_, i) => keyed ? chunk('x' + i, `[${i}]`) : `<p>[${i}]</p>`);
      const base = slide(parts.join(''));
      for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) {
        const a = base.replace(`[${i}]`, 'local');
        const b = base.replace(`[${j}]`, 'remote');
        assert.equal(merge(base, a, b), i === j ? null : a.replace(`[${j}]`, 'remote'));
      }
    }
  });

  it('merges independent properties on one tag with text, comments, and notes', () => {
    const base = slide('<p style="font-size: 40px; color: blue">Now</p><!-- X --><aside>Notes</aside>');
    const local = base.replace('40px', '32px').replace('Notes', 'Present').replace(' X ', ' Y ');
    const other = base.replace('blue', 'red').replace('Now', 'Next');
    assert.equal(merge(base, local, other), local.replace('blue', 'red').replace('Now', 'Next'));
    assert.equal(merge(base, local, other.replace('40px', '60px')), null);
  });

  it('retains untouched bytes and inline marks when two ends of a text run change', () => {
    const base = slide("<h1 class='name'>\u732b\ud83d\udc08 and <em>fish &amp; chips</em></h1>");
    assert.equal(merge(base, base.replace('fish', 'rice'), base.replace('chips', 'peas')), base.replace('fish', 'rice').replace('chips', 'peas'));
    assert.equal(merge(base, base.replace('\u732b', '\u84dd\u732b'), base.replace(' and ', ' or ')), base.replace('\u732b', '\u84dd\u732b').replace(' and ', ' or '));
  });

  it('moves, removes and inserts siblings around the other edit', () => {
    const a = chunk('a', 'A'), b = chunk('b', 'B'), c = chunk('c', 'C'), d = '<aside>Notes</aside>';
    const remote = slide(a + b + c).replace('B', 'Other');
    assert.equal(merge(slide(a + b + c), slide(c + b + a), remote), slide(c + b + a).replace('B', 'Other'));
    assert.equal(merge(slide(a + b + c), slide(b + c), remote), slide(b + c).replace('B', 'Other'));
    assert.equal(merge(slide(a + b + c), slide(a + c), remote), null);
    assert.equal(merge(slide(a), slide(a + b), slide(a + c)), slide(a + c + b));
    assert.equal(merge(slide(a), slide(a + d), slide(a + b)), slide(a + b + d));
    assert.equal(merge(slide(a), slide(a + d), slide(a + d.replace('Notes', 'Other'))), null);
    assert.equal(merge(slide(a), slide(a + b + b.replace('id="b"', '')), slide(a + c)), slide(a + c + b + b.replace('id="b"', '')));
  });

  it('merges stable element ids into a slide another editor was changing', () => {
    const unlabeled = '<p>first</p><p>second</p>';
    const id = mintedId('slide', 0);
    const withId = unlabeled.replace('<p>', `<p id="${id}">`);
    const other = unlabeled.replace('first', 'other');
    assert.equal(merge(slide(unlabeled), slide(withId), slide(other)), slide(withId.replace('first', 'other')));
    assert.equal(merge(slide(unlabeled), slide(withId), slide(withId.replace('first', 'other'))), slide(withId.replace('first', 'other')));
  });

  it('separates two generated ids and rewrites the local endpoint', () => {
    const id = mintedId('slide', 1), id2 = mintedId('slide', 2);
    const a = chunk(id, 'One') + `<connector from="${id} right" to="90% 60%"></connector>`;
    const b = chunk(id, 'Two');
    assert.equal(merge(slide(''), slide(a), slide(b)), slide(b + a.replaceAll(id, id2)));
    assert.equal(merge(slide(''), slide(chunk('exact', 'A')), slide(chunk('exact', 'B'))), null);
  });

  it('leaves mixed representations and competing insertions to a person', () => {
    const base = slide('<p>Test</p>');
    assert.equal(merge(base, base.replace('section ', 'section data-flat '), base.replace('Test', 'Other')), null);
    assert.equal(merge(base, base.replace('Test', 'Test one'), base.replace('Test', 'Test two')), null);
  });
});

describe('what belongs together in two versions of a slide', () => {
  const tied = (from: string, to: string, more = '') =>
    slide(chunk('a', 'A') + chunk('b', 'B') + chunk('c', 'C') + `<x-connector id="l" x1="0" y1="0" x2="90" y2="90" from="${from}" to="${to}"${more}></x-connector>`);

  it('does not join two ends of a connector tied by different people', () => {
    const base = tied('a right', 'b left');
    assert.equal(merge(base, tied('c right', 'b left'), tied('a right', 'c left')), null);
    assert.equal(mergeSlideWords(base, tied('c right', 'b left'), tied('a right', 'c left')), null);
    const plain = (html: string): string => html.replace(' id="l"', '');
    assert.equal(merge(plain(base), plain(tied('c right', 'b left')), plain(tied('a right', 'c left'))), null);
    // One side's ends and the other's look, or the same ends on both sides.
    assert.equal(merge(base, tied('c right', 'b left'), tied('a right', 'b left', ' dash="dot"')), tied('c right', 'b left', ' dash="dot"'));
    assert.equal(merge(base, tied('c', 'b left'), tied('c', 'b left').replace('>A<', '>Z<')), tied('c', 'b left').replace('>A<', '>Z<'));
  });

  it('unties a connector from an element the other side deleted', () => {
    const base = tied('a right', 'b left');
    const gone = tied('a right', 'b left').replace(chunk('c', 'C'), '');
    assert.equal(merge(base, tied('c right', 'b left'), gone), gone.replace(' from="a right"', ''));
    assert.equal(merge(base, gone, tied('a right', 'c 50% 20%')), gone.replace(' to="b left"', ''));
    // An end that already named nothing is not this merge's to mend.
    const loose = tied('nobody', 'b left');
    assert.equal(merge(loose, loose.replace('>A<', '>Y<'), loose.replace('>C<', '>Z<')), loose.replace('>A<', '>Y<').replace('>C<', '>Z<'));
  });

  it('ties a connector to an element whose text the other side is changing', () => {
    const base = slide('<p>One</p><x-connector x1="0" y1="0" x2="9" y2="9"></x-connector>');
    const id = mintedId('slide', 1);
    const mine = base.replace('<p>', `<p id="${id}">`).replace('y2="9"', `y2="9" to="${id} top"`);
    assert.equal(merge(base, mine, base.replace('One', 'Two')), mine.replace('One', 'Two'));
  });

  it('merges a drawing by line, when the outcome is still a drawing', () => {
    const byLine = (a: string, b: string, c: string): string | null => {
      const [base, mine, other] = [a, b, c].map((text) => text.split('\n')) as [string[], string[], string[]];
      const out = base.map((line, i) => (mine[i] === line ? other[i] : other[i] === line || other[i] === mine[i] ? mine[i] : null));
      return out.includes(null) || mine.length !== base.length || other.length !== base.length ? null : out.join('\n');
    };
    const base = slide('<svg id="s" viewBox="0 0 9 9">\n<path d="M0 0"/>\n<circle r="1"/>\n</svg><p>Now</p>');
    const mine = base.replace('M0 0', 'M1 1'), other = base.replace('r="1"', 'r="2"').replace('Now', 'Next');
    assert.equal(merge(base, mine, other), null);
    assert.equal(merge(base, mine, other, byLine), other.replace('M0 0', 'M1 1'));
    assert.equal(merge(base, mine, base.replace('M0 0', 'M2 2'), byLine), null);
    const wrapped = base.replace('<circle r="1"/>', '<g>\n<circle r="1"/>\n</g>');
    assert.equal(merge(wrapped, wrapped.replace('\n<g>', '\n<g><g>').replace('</g>', '</g></g>'), wrapped.replace('</g>', '')), null);
    assert.equal(merge(wrapped, wrapped.replace('M0 0', 'M1 1'), wrapped.replace('</g>', '<g>'), byLine), null);
  });

  it('does not put a crop from one side on a picture or a fit from the other', () => {
    const picture = (attrs = '', style = '') => slide(`<img src="/_blob/${'a'.repeat(32)}"${attrs} style="width:300px; height:200px${style}"><p>Now</p>`);
    const base = picture(), crop = ' data-crop="1.5 50% 50%"', contain = '; object-fit:contain';
    const swapped = (html: string): string => html.replaceAll('a'.repeat(32), 'b'.repeat(32));
    assert.equal(merge(base, picture('', contain), picture(crop)), null);
    assert.equal(merge(picture(crop), picture(crop, contain), picture(' data-crop="2 50% 50%"')), null);
    assert.equal(merge(base, swapped(base), picture(crop)), null);
    assert.equal(merge(picture(crop), picture(crop, contain), picture(crop, '; object-position:0% 0%')), null);
    // The same choice on both sides, or a crop beside something else.
    assert.equal(merge(base, picture(crop, contain), picture(crop, contain).replace('Now', 'Next')), picture(crop, contain).replace('Now', 'Next'));
    assert.equal(merge(base, picture(crop), picture('', '; opacity:0.5')), picture('', '; opacity:0.5').replace('0.5">', `0.5"${crop}>`));
    // Without a crop the fit goes its own way.
    assert.equal(merge(base, picture('', contain), base.replace('Now', 'Next')), picture('', contain).replace('Now', 'Next'));
    assert.equal(merge(base, picture('', contain), swapped(base)), swapped(picture('', contain)));
  });

  it('does not put spaces counted by line on lines the other side added', () => {
    const base = slide('<p data-space="10">One<br>Two</p><p>Now</p>');
    assert.equal(merge(base, base.replace('Two', 'Two<br>Three').replace('"10"', '"10 0"'), base.replace('"10"', '"30"')), null);
    assert.equal(merge(base, base.replace('Two', 'Two<br>Three'), base.replace('"10"', '"30"')), null);
    assert.equal(merge(base, base.replace('"10"', '"30"'), base.replace('Two', 'Two<br>Three')), null);
    assert.equal(merge(base, base.replace('Two', 'Second'), base.replace('"10"', '"30"')), base.replace('Two', 'Second').replace('"10"', '"30"'));
    assert.equal(merge(base, base.replace('"10"', '"30"'), base.replace('Now', 'Next')), base.replace('"10"', '"30"').replace('Now', 'Next'));
  });

  it('keeps edits to separate cells and items', () => {
    const base = slide('<table><tr><td>A</td><td>B</td></tr></table><ul><li>One</li><li>Two</li></ul>');
    assert.equal(merge(base, base.replace('A', 'X').replace('One', 'First'), base.replace('B', 'Y').replace('Two', 'Second')),
      base.replace('A', 'X').replace('One', 'First').replace('B', 'Y').replace('Two', 'Second'));
  });
});

describe('two versions that disagree about words', () => {
  const base = slide('<h1 id="t">Plan</h1><div><p id="p">Ship in May</p><p id="q">Costs</p></div><aside>Say hello</aside>');
  const words = (mine: string, other: string, from = base): string | null => {
    assert.equal(merge(from, mine, other), null);
    return mergeSlideWords(from, mine, other);
  };

  it("lets this page's words stand and keeps the rest of theirs", () => {
    const mine = base.replace('Ship in May', 'Ship in June');
    assert.equal(words(mine, base.replace('Ship in May', 'Launch in July').replace('Costs', 'Budget')), mine.replace('Costs', 'Budget'));
    // What this page added beside it stays too.
    const added = mine.replace('</div>', '<p id="n">New</p></div>');
    assert.equal(words(added, base.replace('in May', 'in July').replace('Plan', 'Road map')), added.replace('Plan', 'Road map'));
  });

  it("lets this page's notes stand", () => {
    const mine = base.replace('Say hello', 'Say hi');
    const other = base.replace('Say hello', 'Say welcome').replace('Plan', 'Road map');
    assert.equal(words(mine, other), other.replace('Say welcome', 'Say hi'));
    const both = mine.replace('in May', 'in June');
    assert.equal(words(both, other.replace('in May', 'in July')), other.replace('Say welcome', 'Say hi').replace('in May', 'in June'));
    // Also when the two changed different words of them.
    const welcome = base.replace('Say hello', 'Say hello and welcome').replace('Costs', 'Budget');
    assert.equal(words(base.replace('Say hello', 'First say hello'), welcome), welcome.replace('Say hello and welcome', 'First say hello'));
    const lines = slide('<p id="p">Text</p><aside><p>One</p><p>Two</p></aside>');
    assert.equal(words(lines.replace('One', 'One!'), lines.replace('Two', 'Two!'), lines), lines.replace('One', 'One!'));
    // Notes where there were none, on both sides.
    const bare = slide('<p id="p">Text</p>');
    assert.equal(words(bare.replace('</section>', '<aside>Mine</aside></section>'), bare.replace('Text', 'Words').replace('</section>', '<aside>Theirs</aside></section>'), bare),
      bare.replace('Text', 'Words').replace('</section>', '<aside>Mine</aside></section>'));
  });

  it('asks when their words went from one element to another', () => {
    const mine = base.replace('Ship in May', 'Ship in June');
    assert.equal(words(mine, base.replace('Ship in May', 'Ship').replace('Costs', 'Costs in May')), null);
    assert.equal(words(mine, base.replace('Ship in May', 'Ship Costs').replace('>Costs<', '>Money<')), null);
    assert.equal(words(base.replace('Say hello', 'Say hi'), base.replace('Say hello', 'Say hello, ship in May').replace('Ship in May', 'Soon')), null);
    const han = slide('<p id="p">\u4e94\u6708\u4e0a\u7ebf\u65b0\u7248</p><p id="q">\u9884\u7b97</p>');
    assert.equal(words(han.replace('\u65b0\u7248', '\u6b63\u5f0f\u7248'), han.replace('\u65b0\u7248', '\u5b8c\u6210').replace('\u9884\u7b97', '\u65b0\u7248\u9884\u7b97'), han), null);
    assert.equal(words(han.replace('\u65b0\u7248', '\u6b63\u5f0f\u7248'), han.replace('\u65b0\u7248', '\u5b8c\u6210').replace('\u9884\u7b97', '\u6210\u672c'), han),
      han.replace('\u65b0\u7248', '\u6b63\u5f0f\u7248').replace('\u9884\u7b97', '\u6210\u672c'));
  });

  it("asks when their notes hold an address or a number the page lost, or they gave the slide more notes", () => {
    const from = slide('<p id="p">See <a href="https://a.example/x">this</a>, 12.5 up</p><aside>Hello</aside>');
    const mine = from.replace('Hello', 'Mine');
    assert.equal(words(mine, from.replace('<a href="https://a.example/x">this</a>', 'this').replace('Hello', 'Hello https://a.example/x'), from), null);
    assert.equal(words(mine, from.replace('12.5', 'far').replace('Hello', '12.5 it is'), from), null);
    assert.equal(words(mine, from.replace('<aside>Hello', '<aside>Extra</aside><aside>Theirs'), from), null);
    assert.equal(words(mine, from.replace('up', 'more').replace('Hello', 'Theirs'), from), mine.replace('up', 'more'));
  });

  it('finds a word that went elsewhere in writing without spaces', () => {
    for (const [word, end] of [
      ['\u30d7\u30ec\u30bc\u30f3', '\u8cc7\u6599'],
      ['\u0e01\u0e32\u0e23\u0e1b\u0e23\u0e30\u0e0a\u0e38\u0e21', '\u0e40\u0e0a\u0e49\u0e32'],
      ['\u1781\u17d2\u1798\u17c2\u179a', '\u1797\u17b6\u179f\u17b6'],
    ] as const) {
      const from = slide(`<p id="p">${word}${end}</p><p id="q">Costs</p>`);
      const mine = from.replace(word + end, 'Mine');
      const other = from.replace(word + end, 'Theirs');
      assert.equal(words(mine, other.replace('Costs', 'Costs' + word), from), null, word);
      assert.equal(words(mine, other.replace('Costs', 'Budget'), from), mine.replace('Costs', 'Budget'), word);
    }
  });

  it('asks when more than one element, or more than words, is in dispute', () => {
    const mine = base.replace('Ship in May', 'Ship in June');
    assert.equal(words(mine.replace('Plan', 'My plan'), base.replace('in May', 'in July').replace('Plan', 'Our plan')), null);
    assert.equal(words(mine, base.replace('in May', 'in July').replace('id="q"', 'id="q" class="big"')), null);
    assert.equal(words(base.replace('<p id="p">Ship in May</p>', ''), base.replace('in May', 'in July')), null);
    assert.equal(words(mine, base.replace('<p id="p">Ship in May</p>', '')), null);
    assert.equal(words(base.replace('<h1 id="t"', '<h1 id="t" style="color: red"'), base.replace('<h1 id="t"', '<h1 id="t" style="color: blue"')), null);
  });

  it('gives up one cell where it can and the whole table where it must', () => {
    const table = slide('<table><tr><td>A</td><td>B</td></tr></table>');
    const mine = table.replace('A', 'Mine');
    assert.equal(words(mine, table.replace('A', 'Theirs').replace('B', 'Kept'), table), mine.replace('B', 'Kept'));
    assert.equal(words(mine, table.replace('A', 'Theirs').replace('</tr>', '</tr><tr><td>C</td><td>D</td></tr>'), table), mine);
  });

  it('never joins two versions of one chart', () => {
    const chart = slide('<x-chart type="bar">\n<table><tr><td>1</td><td>2</td></tr></table></x-chart><p>Text</p>');
    const mine = chart.replace('1', '3');
    assert.equal(words(mine, chart.replace('1', '4').replace('2', '5').replace('Text', 'Words'), chart), mine.replace('Text', 'Words'));
  });
});

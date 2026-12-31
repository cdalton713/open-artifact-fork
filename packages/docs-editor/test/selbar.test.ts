import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EditorState, TextSelection } from 'prosemirror-state';
import { toBodyText, toggleQuote } from '../src/editor/commands.ts';
import { readFormat } from '../src/editor/format.ts';
import { formatPreviewAttrs, schema } from '../src/editor/schema.ts';
import { formatChord } from '../src/selbar/chords.ts';
import { fillCss, inkCss, ownHighlight, ownTextColor } from '../src/selbar/colors.ts';
import { docHeadings, findPlace, headingHref, matchTargets, parseDocHref, placeThere, tabHref } from '../src/selbar/fragments.ts';
import { checkHref, hrefProblem, isAllowedHref, normalizeHref, shortLink, webLinkParts } from '../src/selbar/link-url.ts';
import { type BarStand, placeBeside, scrollClear, standsStill } from '../src/selbar/placement.ts';

const { nodes } = schema;
const heading = (level: number, text: string, bid: string) => nodes.paragraph!.create({ heading: level, bid }, text ? schema.text(text) : null);
const para = (text: string, bid: string) => nodes.paragraph!.create({ bid }, schema.text(text));

describe('selection colours', () => {
  const red = schema.marks.textColor!.create({ color: 'red' });
  const yellow = schema.marks.highlight!.create();
  const doc = nodes.doc!.create(null, nodes.paragraph!.create(null, [
    schema.text('A', [red, yellow]),
    schema.text('B', [red]),
    schema.text('C'),
  ]));
  const colors = (from: number, to: number) => {
    const { textColor, highlightColor } = readFormat(EditorState.create({ doc, selection: TextSelection.create(doc, from, to) }));
    return [textColor, highlightColor];
  };

  it('distinguishes the default, a shared colour and mixed colours independently for each swatch', () => {
    assert.deepEqual(colors(1, 2), ['red', 'yellow']);
    assert.deepEqual(colors(1, 3), ['red', undefined]);
    assert.deepEqual(colors(2, 4), [undefined, null]);
    assert.deepEqual(colors(3, 4), [null, null]);
  });
});

describe('a colour of one’s own', () => {
  it('goes by the menu’s nearest name; text has no blue, so blue goes by purple', () => {
    assert.equal(ownTextColor('#C53030'), 'red#c53030');
    assert.equal(ownTextColor('#2563eb'), 'purple#2563eb');
    assert.equal(ownHighlight('#2563eb'), 'blue#2563eb');
    assert.equal(ownHighlight('#ffe066'), 'yellow#ffe066');
    assert.equal(ownTextColor('#6b4423'), 'orange#6b4423');
    for (const grey of ['#000000', '#888888', '#ffffff']) assert.equal(ownTextColor(grey), `grey${grey}`);
  });

  it('is drawn itself on a light page, and as the name’s shade on a dark one', () => {
    assert.deepEqual([inkCss('red#c53030', false), inkCss('red#c53030', true), inkCss(null, true)], ['#c53030', 'var(--doc-text-red)', 'var(--doc-text)']);
    assert.deepEqual([fillCss('yellow#ffe066', false), fillCss('yellow#ffe066', true), fillCss('blue', false)], ['#ffe066', 'var(--doc-mark)', 'var(--doc-mark-blue)']);
  });

  it('puts the name and the colour on the words, and light words on a dark highlight', () => {
    const attrs = (name: 'textColor' | 'highlight', color: string | null) => (schema.marks[name]!.spec.toDOM!(schema.marks[name]!.create({ color }), true) as [string, object])[1];
    assert.deepEqual(attrs('textColor', 'red'), { 'data-text-color': 'red' });
    assert.deepEqual(attrs('textColor', 'red#c53030'), { 'data-text-color': 'red', 'data-own-ink': '#c53030', style: '--own-ink:#c53030' });
    assert.deepEqual(attrs('highlight', null), {});
    assert.deepEqual(attrs('highlight', 'yellow#ffe066'), { 'data-color': 'yellow', 'data-own-fill': '#ffe066', style: '--own-fill:#ffe066' });
    assert.deepEqual(attrs('highlight', 'blue#103070'), { 'data-color': 'blue', 'data-own-fill': '#103070', style: '--own-fill:#103070', 'data-deep-fill': '' });
    assert.deepEqual(formatPreviewAttrs('+highlight=yellow#ffe066 +textColor=red#c53030'), {
      'data-fmt-highlight': 'yellow',
      'data-own-fill': '#ffe066',
      'data-text-color': 'red',
      'data-own-ink': '#c53030',
      style: '--own-fill:#ffe066;--own-ink:#c53030',
      'data-fmt-on': 'highlight textColor',
    });
  });
});

describe('quoting from the style menu', () => {
  const stateOf = (...blocks: Parameters<NonNullable<typeof nodes.doc>['create']>[1][]) => {
    const doc = nodes.doc!.create(null, blocks as never);
    let from = 0;
    doc.descendants((node, pos) => {
      if (node.isText && node.text!.includes('here')) from = pos + node.text!.indexOf('here');
    });
    return EditorState.create({ doc, selection: TextSelection.create(doc, from, from + 4) });
  };
  const after = (state: EditorState, command: typeof toggleQuote) => {
    let next = state;
    assert.equal(command(state, tr => (next = state.apply(tr))), true);
    return next;
  };

  it('puts the selected paragraph in a quote and takes it out; Body takes it out too', () => {
    const plain = stateOf(para('Before', 'a'), para('Words here', 'b'));
    assert.equal(readFormat(plain).quote, null);
    const quoted = after(plain, toggleQuote);
    assert.deepEqual([quoted.doc.childCount, quoted.doc.child(1).type.name, readFormat(quoted).quote], [2, 'blockquote', 'quote']);
    assert.equal(after(quoted, toggleQuote).doc.child(1).type.name, 'paragraph');
    assert.equal(after(quoted, toBodyText).doc.child(1).type.name, 'paragraph');
    assert.equal(toBodyText(plain), false, 'a plain line stays as it is');
  });

  it('makes a heading in a quote plain before it leaves the quote', () => {
    const state = stateOf(nodes.blockquote!.create(null, [heading(2, 'Words here', 'a')]));
    const body = after(state, toBodyText);
    assert.deepEqual([body.doc.firstChild!.type.name, body.doc.firstChild!.firstChild!.attrs.heading], ['blockquote', null]);
    assert.equal(after(body, toBodyText).doc.firstChild!.type.name, 'paragraph');
  });

  it('tells a callout from a quote, and Body leaves the callout alone', () => {
    const callout = stateOf(nodes.blockquote!.create(null, [para('⚠️ Words here', 'a')]));
    assert.equal(readFormat(callout).quote, 'callout');
    assert.equal(toBodyText(callout), false);
  });
});

describe('chords', () => {
  it('shows chords for the platform', () => {
    assert.equal(formatChord('Mod-Alt-m', true), '⌘⌥M');
    assert.equal(formatChord('Mod-Alt-m', false), 'Ctrl+Alt+M');
    assert.equal(formatChord('Shift-Tab', true), '⇧⇥');
    assert.equal(formatChord('Tab', false), 'Tab');
    assert.equal(formatChord('Mod-Shift-8', false), 'Ctrl+Shift+8');
    assert.equal(formatChord('Mod-]', true), '⌘]');
    assert.equal(formatChord('Mod-Alt-Enter', true), '⌘⌥↵');
  });
});

describe('placement', () => {
  const bounds = { left: 0, top: 0, right: 1000, bottom: 800 };
  const size = { width: 200, height: 40 };
  it('goes above the range, centred', () => {
    assert.deepEqual(placeBeside({ left: 400, right: 600, top: 300, bottom: 320 }, size, bounds), { left: 400, top: 252, below: false });
  });
  it('flips below when there is no room above', () => {
    assert.deepEqual(placeBeside({ left: 400, right: 600, top: 20, bottom: 40 }, size, bounds), { left: 400, top: 48, below: true });
  });
  it('avoids the page cards without wasting the space between them', () => {
    const cards = [{ left: 12, right: 44, top: 12, bottom: 44 }, { left: 760, right: 988, top: 12, bottom: 44 }];
    const heading = { left: 52, right: 294, top: 65, bottom: 90 };
    const toolbar = { width: 566, height: 36 };
    assert.deepEqual(placeBeside(heading, toolbar, bounds, 10, cards), { left: 0, top: 100, below: true });
    assert.deepEqual(placeBeside({ ...heading, left: 350, right: 450 }, toolbar, bounds, 10, cards), { left: 117, top: 19, below: false });
  });
  it('stays inside the bounds sideways', () => {
    assert.equal(placeBeside({ left: 0, right: 20, top: 300, bottom: 320 }, size, bounds)?.left, 0);
    assert.equal(placeBeside({ left: 980, right: 1000, top: 300, bottom: 320 }, size, bounds)?.left, 800);
  });
  it('is gone while the range is out of sight', () => {
    assert.equal(placeBeside({ left: 0, right: 20, top: 900, bottom: 920 }, size, bounds), null);
  });
  // GitHub issue #222.
  it('leaves room for the system’s own menu on whichever side it goes', () => {
    const word = { left: 400, right: 600, top: 300, bottom: 320 };
    assert.deepEqual(placeBeside(word, size, bounds, 10, [], 64), { left: 400, top: 186, below: false });
    assert.deepEqual(placeBeside({ ...word, top: 80, bottom: 100 }, size, bounds, 10, [], 64), { left: 400, top: 174, below: true });
    // Out of sight is about the words, not the room next to them.
    assert.equal(placeBeside({ ...word, top: 820, bottom: 840 }, size, bounds, 10, [], 64), null);
  });

  it('stands still while the selection grows or stays under it, and moves for another room, another place or another width', () => {
    const room = [8, 992] as const;
    const stand: BarStand = { target: { left: 400, right: 460, top: 300, bottom: 320 }, left: 230, width: 400, room };
    const at = (left: number, right: number, top = 300, bottom = 320) => ({ left, right, top, bottom });
    assert.equal(standsStill(stand, at(400, 520), 400, room), true, 'a word more');
    assert.equal(standsStill(stand, at(400, 900), 400, room), true, 'to the end of the line');
    assert.equal(standsStill(stand, at(100, 900, 300, 345), 400, room), true, 'down a line');
    assert.equal(standsStill(stand, at(700, 760), 400, room), false, 'another word, away from the bar');
    assert.equal(standsStill(stand, at(400, 520), 519, room), true, 'a few buttons more');
    assert.equal(standsStill(stand, at(400, 520), 520, room), false, 'a bar as wide as this is another one');
    assert.equal(standsStill(stand, at(400, 520), 400, [8, 700]), false, 'a panel opened');
    assert.deepEqual(placeBeside(at(400, 900), { width: 400, height: 40 }, { left: 8, right: 992, top: 0, bottom: 800 }, 10, [], 0, 230), { left: 230, top: 250, below: false });
    assert.equal(placeBeside(at(400, 900), { width: 400, height: 40 }, { left: 8, right: 600, top: 0, bottom: 800 }, 10, [], 0, 230)?.left, 200, 'still in the room');
  });
  it('scrolls the end of a selection clear of the docked toolbar, and no further', () => {
    const view = { top: 50, bottom: 800 };
    assert.equal(scrollClear({ top: 200, bottom: 220 }, 400, view), 0);
    assert.equal(scrollClear({ top: 340, bottom: 360 }, 400, view), 52);
    // Under the keyboard it is brought up; a line past the page's foot, as after Select all, is left where it is.
    assert.equal(scrollClear({ top: 700, bottom: 720 }, 400, view), 412);
    assert.equal(scrollClear({ top: 900, bottom: 920 }, 400, view), 0);
    assert.equal(scrollClear({ top: 60, bottom: 380 }, 400, view), 10);
  });
  it('stays at the top when the range fills the view', () => {
    assert.deepEqual(placeBeside({ left: 0, right: 1000, top: -100, bottom: 900 }, size, bounds), { left: 400, top: 0, below: false });
  });
});

describe('typed links', () => {
  it('takes addresses as they are', () => {
    assert.equal(normalizeHref('https://example.com/a?b=1'), 'https://example.com/a?b=1');
    assert.equal(normalizeHref('  http://example.com  '), 'http://example.com');
    assert.equal(normalizeHref('mailto:a@b.co'), 'mailto:a@b.co');
  });
  it('completes bare domains and emails', () => {
    assert.equal(normalizeHref('example.com/path'), 'https://example.com/path');
    assert.equal(normalizeHref('someone@example.com'), 'mailto:someone@example.com');
    assert.equal(normalizeHref('tel: +1 555 0100'), 'tel:+15550100');
  });
  it('keeps places in the doc and paths', () => {
    assert.equal(normalizeHref('#ab12.3~intro'), '#ab12.3~intro');
    assert.equal(normalizeHref('/docs/a b'), '/docs/a%20b');
  });
  it('takes the address of an artifact, and no other of its scheme', () => {
    for (const href of ['open-artifacts://artifact/art_0123456789ab', 'open-artifacts://artifact/art_0123456789ab?live=420x300#slide-2']) {
      assert.equal(normalizeHref(` ${href} `), href);
      assert.equal(isAllowedHref(href), true);
    }
    for (const other of ['open-artifacts://type/slides', 'open-artifacts://artifact/art_0123456789ab#a%22b']) {
      assert.equal(normalizeHref(other), null);
      assert.equal(isAllowedHref(other), false);
    }
  });
  it('finds the one address in a pasted sentence', () => {
    assert.equal(normalizeHref('see https://example.com/x.'), 'https://example.com/x');
    assert.equal(normalizeHref('https://a.com and https://b.com'), null);
  });
  it('refuses what is not a link', () => {
    for (const bad of ['', 'hello', 'hello world', 'javascript:alert(1)', '//evil.com', 'https://user:pw@example.com', '# a', 'localhost']) assert.equal(normalizeHref(bad), null, bad);
  });
  it('shortens web links for the card', () => {
    assert.equal(webLinkParts('ftp://x.com'), null);
    assert.equal(shortLink('https://example.com/'), 'example.com');
    assert.equal(shortLink('https://example.com/a/very/long/path/that/goes/on/and/on'), 'example.com/a/very/long/pat…n/and/on');
  });
});

describe('how long a link may be', () => {
  const web = (bytes: number) => {
    const head = 'https://maps.example.org/route?stops=';
    return head + 'x'.repeat(bytes - head.length);
  };
  it('takes web addresses up to 8,192 bytes and keeps them whole', () => {
    const long = `${web(6000)}#leg-3`;
    assert.equal(normalizeHref(long), long);
    assert.equal(webLinkParts(long)?.open, long);
    assert.deepEqual(checkHref(web(8192)), { href: web(8192) });
    assert.deepEqual(checkHref(web(8193)), { problem: 'too_long', limit: 8192 });
  });
  it('counts the bytes of the address as stored, after percent-encoding', () => {
    const head = 'https://shop.example.net/?q=';
    const stored = normalizeHref(head + 'é'.repeat(1300));
    assert.ok(stored === head + '%C3%A9'.repeat(1300), 'stored percent-encoded');
    assert.equal(normalizeHref(head + 'é'.repeat(1400)), null, '1,400 é take 8,428 bytes once encoded');
    assert.equal(webLinkParts(head + 'é'.repeat(1400)), null, 'webLinkParts enforces the 8,192-byte limit after encoding');
    assert.deepEqual(checkHref(head + 'é'.repeat(1300), true), { problem: 'too_long', limit: 2048 });
  });
  it('keeps every other link to 2,048 bytes, counting its own characters', () => {
    assert.deepEqual(checkHref(`/notes/${'ü'.repeat(1000)}`), { href: `/notes/${'ü'.repeat(1000)}` });
    assert.deepEqual(checkHref(`/notes/${'ü'.repeat(1021)}`), { problem: 'too_long', limit: 2048 });
    assert.deepEqual(checkHref(`mailto:team@example.com?subject=${'a'.repeat(2048)}`), { problem: 'too_long', limit: 2048 });
    assert.deepEqual(checkHref(`#${'b'.repeat(2048)}`), { problem: 'too_long', limit: 2048 });
    assert.deepEqual(checkHref(`tel:+1${'5'.repeat(2048)}`), { problem: 'too_long', limit: 2048 });
  });
  it('keeps web links in suggestions to 2,048 bytes', () => {
    assert.deepEqual(checkHref(web(2048), true), { href: web(2048) });
    assert.deepEqual(checkHref(web(3000), true), { problem: 'too_long', limit: 2048 });
    assert.equal(normalizeHref(web(3000)), web(3000), 'outside suggestions it is a link');
  });
  it('tells a long text from one that is not a link', () => {
    assert.deepEqual(checkHref('just words'), { problem: 'not_link' });
    assert.deepEqual(checkHref(`  ${web(40000)}`), { problem: 'too_long', limit: 8192 });
    assert.deepEqual(checkHref(`/${'c'.repeat(40000)}`), { problem: 'too_long', limit: 2048 });
  });
  it('says which limit a long link went over', () => {
    const say = (input: string, suggesting = false) => {
      const checked = checkHref(input, suggesting);
      return 'href' in checked ? null : hrefProblem(checked, suggesting);
    };
    assert.equal(say(web(9000)), 'Web addresses can be at most 8,192 bytes long');
    assert.equal(say(`/files/${'d'.repeat(2100)}`), 'Links other than web addresses can be at most 2,048 bytes long');
    assert.equal(say(web(3000), true), 'Links in a suggestion can be at most 2,048 bytes long');
    assert.equal(say('not a link at all'), "That doesn't look like a link");
    assert.equal(say(web(3000)), null);
  });
});

describe('places in the doc', () => {
  const doc = nodes.doc!.create(null, [heading(1, 'Getting Started!', 'aa.1'), para('words', 'aa.2'), heading(2, 'Café menu', 'aa.3'), heading(2, '', 'aa.4')]);
  it('lists the headings with their slugs', () => {
    const headings = docHeadings(doc);
    assert.deepEqual(
      headings.map(item => [item.bid, item.level, item.text, item.slug]),
      [
        ['aa.1', 1, 'Getting Started!', 'getting-started'],
        ['aa.3', 2, 'Café menu', 'café-menu'],
      ],
    );
  });
  it('links a heading by id and slug, or by id when the slug is not plain', () => {
    assert.equal(headingHref('aa.1', 'Getting Started!'), '#aa.1~getting-started');
    assert.equal(headingHref('aa.3', 'Café menu'), '#aa.3');
    assert.equal(tabHref('0123abcd-4567'), '#0123abcd-4567');
  });
  it('reads in-doc links', () => {
    assert.deepEqual(parseDocHref('#aa.1~getting-started'), { block: 'aa.1', slug: 'getting-started' });
    assert.deepEqual(parseDocHref('#aa.1'), { block: 'aa.1' });
    assert.deepEqual(parseDocHref('#0123abcd-4567'), { tab: '0123abcd-4567' });
    assert.deepEqual(parseDocHref('#0123abcd-4567.aa.1~x'), { tab: '0123abcd-4567', block: 'aa.1', slug: 'x' });
    assert.deepEqual(parseDocHref('#Getting-Started'), { slug: 'getting-started' });
    assert.equal(parseDocHref('https://example.com'), null);
  });
  it('finds a block by id, else a heading by its slug', () => {
    assert.equal(findPlace(doc, { block: 'aa.2' }), doc.child(0).nodeSize);
    assert.equal(findPlace(doc, { block: 'gone.9', slug: 'getting-started' }), 0);
    assert.equal(findPlace(doc, { slug: 'nothing' }), null);
  });

  it('says whether the place an address names is there, once its tab shows', () => {
    const tab = 'aaaaaaaa-0001';
    const other = 'aaaaaaaa-0002';
    const doc = nodes.doc!.create(null, [heading(1, 'Getting started', 'aa.1'), para('Words', 'aa.2')]);
    const at = (href: string, shown: { tab: string; doc: typeof doc } | null = { tab, doc }) => placeThere(href, [tab, other], shown);
    assert.equal(at('#getting-started'), true);
    assert.equal(at(`#${tab}.aa.2`), true);
    assert.equal(at('#nothing'), false);
    assert.equal(at('#nothing', null), null, 'the text is not there yet');
    assert.equal(at(`#${other}.nothing`), null, 'another tab shows');
    assert.equal(at(`#${other}`, null), true);
    assert.equal(at('#aaaaaaaa-0003'), false);
    assert.equal(at('#suggestion~abc'), null);
    assert.equal(at(''), null);
  });
  it('matches what is typed after # or /', () => {
    const headings = docHeadings(doc);
    const tabs = [{ id: '0123abcd-4567', name: 'Menu ideas' }];
    assert.equal(matchTargets('#', headings, tabs).headings.length, 2);
    assert.deepEqual(matchTargets('/get', headings, tabs).headings.map(item => item.bid), ['aa.1']);
    assert.deepEqual(matchTargets('#menu', headings, tabs), { headings: [headings[1]], tabs });
  });
});

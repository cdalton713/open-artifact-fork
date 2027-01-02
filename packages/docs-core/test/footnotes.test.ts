import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyOps,
  type Block,
  blocksToMarkdown,
  type DocState,
  docToJson,
  docXml,
  footnoteNumbers,
  footnotesForPrint,
  isAtom,
  noteKeyOf,
  parseMarkdown,
  Refusal,
  type Session,
} from '../src/index.ts';

const idsFor = (session: Session) => ({ take: () => `${session.sess}.${session.next++}` });
const text = (block: Block) => (block.inline ?? []).map(item => (isAtom(item) ? (item.atom === 'footnote' ? `[${String(item.attrs?.footnote)}]` : '') : item.ch)).join('');

test('[^1] and its [^1]: line are a footnote: a number in the text and a note paragraph with the same key', () => {
  const blocks = parseMarkdown('Tea grows on hills.[^a] And rivers.[^7]\n\n[^7]: Rivers note.\n[^a]: Hills note,\n    on two lines.\n\n    A second paragraph.\n\nAfter.', idsFor({ sess: 'f1', next: 1 }));
  assert.deepEqual(
    blocks.map(block => [text(block), noteKeyOf(block)]),
    [
      [`Tea grows on hills.[${String(blocks[2]!.attrs?.footnote)}] And rivers.[7]`, null],
      ['Rivers note.', 7],
      ['Hills note, on two lines.', blocks[2]!.attrs?.footnote],
      ['A second paragraph.', blocks[2]!.attrs?.footnote],
      ['After.', null],
    ],
  );
  assert.deepEqual([...footnoteNumbers(blocks).values()], [1, 2]);
  assert.match(docXml({ rev: 1, blocks }), /<footnote id='[^']+' footnote='7'\/>/);
  assert.match(docXml({ rev: 1, blocks }), /<paragraph id='[^']+' footnote='7'><t id='[^']+'>Rivers note\.<\/t><\/paragraph>/);
  assert.equal((docToJson({ rev: 1, blocks }).content as { attrs: { footnote?: number } }[])[1]!.attrs.footnote, 7);
});

test('markdown out numbers footnotes in the order they appear and indents a note’s later paragraphs', () => {
  const blocks = parseMarkdown('One.[^b] Two.[^a]\n\n[^a]: First note.\n\n[^b]: Second note.\n\n    More of it.', idsFor({ sess: 'f2', next: 1 }));
  assert.equal(blocksToMarkdown(blocks), 'One.[^1] Two.[^2]\n\n[^2]: First note.\n\n[^1]: Second note.\n\n    More of it.');
});

test('an agent’s footnotes land at the root’s end with keys of their own', () => {
  const session: Session = { sess: 'f3', next: 1 };
  const doc: DocState = { rev: 1, blocks: parseMarkdown('Intro.[^1]\n\n## Later\n\nEnd.\n\n[^1]: Old note.', idsFor(session)) };
  const later = doc.blocks[1]!;
  const { doc: after } = applyOps(doc, [{ op: 'insert', target: { kind: 'blocks', ids: [later.id] }, side: 'after', source: { markdown: 'New words.[^1]\n\n[^1]: New note.' } }], session, { guards: true });
  const notes = after.blocks.filter(block => noteKeyOf(block) !== null);
  assert.deepEqual(after.blocks.map(text).slice(0, 4), ['Intro.[1]', 'Later', `New words.[${String(notes[1]!.attrs?.footnote)}]`, 'End.']);
  assert.deepEqual(notes.map(text), ['Old note.', 'New note.']);
  assert.notEqual(notes[1]!.attrs?.footnote, 1);
  assert.ok(after.blocks.slice(-2).every(block => noteKeyOf(block) !== null));
});

test('an agent can add a number after words and its note as two inserts, and a bad key is refused', () => {
  const session: Session = { sess: 'f4', next: 1 };
  const doc: DocState = { rev: 1, blocks: parseMarkdown('Claim here.', idsFor(session)) };
  const para = doc.blocks[0]!;
  const last = para.inline!.at(-1)!;
  const { doc: after } = applyOps(
    doc,
    [
      { op: 'insert', target: { kind: 'chars', range: [last.id, last.id] }, side: 'after', source: { as: 'inline', from: { kind: 'inline', content: [{ type: 'footnote', footnote: 42 }] } } },
      { op: 'insert', target: { kind: 'root' }, source: { as: 'blocks', from: { kind: 'blocks', content: [{ type: 'paragraph', footnote: 42, content: [{ type: 'text', text: 'Source.' }] }] } } },
    ],
    session,
    { guards: true },
  );
  assert.deepEqual(after.blocks.map(text), ['Claim here.[42]', 'Source.']);
  assert.equal(noteKeyOf(after.blocks[1]!), 42);
  assert.throws(
    () => applyOps(doc, [{ op: 'insert', target: { kind: 'chars', range: [last.id, last.id] }, side: 'after', source: { as: 'inline', from: { kind: 'inline', content: [{ type: 'footnote', footnote: 0 }] } } }], session, { guards: true }),
    (error: unknown) => error instanceof Refusal && error.code === 'bad_attr',
  );
});

test('a second number with a key the tab already has is refused; a number written without its note gets an empty one', () => {
  const session: Session = { sess: 'f6', next: 1 };
  const doc: DocState = { rev: 1, blocks: parseMarkdown('One.[^5] Two.\n\n[^5]: Five.', idsFor(session)) };
  const last = doc.blocks[0]!.inline!.at(-1)!;
  const number = (key: number) => ({ op: 'insert', target: { kind: 'chars', range: [last.id, last.id] }, side: 'after', source: { as: 'inline', from: { kind: 'inline', content: [{ type: 'footnote', footnote: key }] } } });
  assert.throws(() => applyOps(doc, [number(5)], session, { guards: true }), (error: unknown) => error instanceof Refusal && error.code === 'bad_attr');
  const { doc: after } = applyOps(doc, [number(9)], session, { guards: true });
  assert.deepEqual(after.blocks.map(block => [text(block), noteKeyOf(block)]), [['One.[5] Two.[9]', null], ['Five.', 5], ['', 9]]);
});

test('striking a number while suggesting strikes its note with it: taken, both go; turned down, both stay', () => {
  const session: Session = { sess: 'f7', next: 1 };
  const doc: DocState = { rev: 1, blocks: parseMarkdown('One.[^5] Two.[^6]\n\n[^5]: Five.\n\n[^6]: Six.', idsFor(session)) };
  const five = doc.blocks[0]!.inline!.find(item => isAtom(item) && item.attrs?.footnote === 5)!;
  const { doc: struck } = applyOps(doc, [{ op: 'delete', target: { kind: 'chars', range: [five.id, five.id] }, suggest: 'sg_f' }], session, { author: 'u1' });
  assert.deepEqual(struck.blocks.map(block => block.suggest?.op ?? null), [null, 'del', null]);
  const decide = (verdict: string) => applyOps(struck, [{ op: 'decide', suggestId: 'sg_f', verdict }], session, { author: 'u1' }).doc;
  assert.deepEqual(decide('accept').blocks.map(block => [text(block), noteKeyOf(block)]), [['One. Two.[6]', null], ['Six.', 6]]);
  assert.deepEqual(decide('reject').blocks.map(block => [text(block), noteKeyOf(block), block.suggest ?? null]), [['One.[5] Two.[6]', null, null], ['Five.', 5, null], ['Six.', 6, null]]);
});

test('a proposed footnote whose number the person takes back before anyone decides loses its note too', () => {
  const session: Session = { sess: 'f9', next: 1 };
  const doc: DocState = { rev: 1, blocks: parseMarkdown('One.', idsFor(session)) };
  const last = doc.blocks[0]!.inline!.at(-1)!;
  const { doc: proposed } = applyOps(
    doc,
    [
      { op: 'insert', target: { kind: 'chars', range: [last.id, last.id] }, side: 'after', with: { as: 'inline', from: { kind: 'inline', content: [{ type: 'footnote', footnote: 7 }] } }, suggest: 'sg_x' },
      { op: 'insert', target: { kind: 'blocks', ids: [doc.blocks[0]!.id] }, side: 'after', with: { as: 'blocks', from: { kind: 'blocks', content: [{ type: 'paragraph', footnote: 7 }] } }, suggest: 'sg_x' },
    ],
    session,
    { author: 'u1' },
  );
  const seven = proposed.blocks[0]!.inline!.find(item => isAtom(item))!;
  const { doc: after } = applyOps(proposed, [{ op: 'delete', target: { kind: 'chars', range: [seven.id, seven.id] }, suggest: 'sg_x' }], session, { author: 'u1' });
  assert.deepEqual(after.blocks.map(block => [text(block), noteKeyOf(block)]), [['One.', null]]);
  assert.deepEqual(Object.keys(after.suggestions ?? {}), []);
});

test('an agent striking a number in a suggestion strikes its note in the same one', () => {
  const session: Session = { sess: 'f8', next: 1 };
  const doc: DocState = { rev: 1, blocks: parseMarkdown('One.[^5]\n\n[^5]: Five.', idsFor(session)) };
  const five = doc.blocks[0]!.inline!.find(item => isAtom(item) && item.attrs?.footnote === 5)!;
  const info = { by: 'u1', at: '2026-01-01T00:00:00Z', via: 'agent' };
  const { doc: struck } = applyOps(doc, [{ op: 'delete', target: { kind: 'chars', range: [five.id, five.id] } }], session, { guards: true, suggest: { id: 'sg_ag', info } });
  assert.deepEqual(struck.blocks.map(block => [block.suggest?.id ?? null, block.suggest?.op ?? null]), [[null, null], ['sg_ag', 'del']]);
});

test('a printed file shows raised numbers and notes that open with theirs; a note no number points to is left out', () => {
  const blocks = parseMarkdown('A.[^x] B.[^y]\n\n[^y]: Why.\n\n[^x]: Ex.\n\n[^z]: Orphan.', idsFor({ sess: 'f5', next: 1 }));
  const printed = footnotesForPrint(blocks);
  const shown = (block: Block) => (block.inline ?? []).map(item => (isAtom(item) ? '' : item.marks?.baseline === 'super' ? `^${item.ch}` : item.ch)).join('');
  assert.deepEqual(printed.map(shown), ['A.^1 B.^2', '^2 Why.', '^1 Ex.']);
  assert.ok(printed.every(block => block.attrs?.footnote === undefined));
});

test('split footnotes across ops of one update pair by label without empty or orphan notes', () => {
  const session: Session = { sess: 'f10', next: 1 };
  const doc: DocState = {
    rev: 1,
    blocks: parseMarkdown('<?oa block s1?>\n\n<?oa block s2?>\n\n<?oa block end?>', idsFor(session), {
      s1: { type: 'pending', intent: 'Section 1' },
      s2: { type: 'pending', intent: 'Section 2' },
      end: { type: 'pending', intent: 'Closing' },
    }),
  };
  const [p1, p2, pEnd] = doc.blocks;
  const { doc: after } = applyOps(
    doc,
    [
      { op: 'replace', target: { kind: 'blocks', ids: [p1!.id] }, source: { markdown: 'First claim.[^1]' } },
      { op: 'replace', target: { kind: 'blocks', ids: [p2!.id] }, source: { markdown: 'Second claim.[^2] And `[^1]` in code.' } },
      {
        op: 'replace',
        target: { kind: 'blocks', ids: [pEnd!.id] },
        source: { markdown: 'Closing remark.[^3]\n\n[^1]: Note one.\n[^2]: Note two.\n[^3]: Note three.' },
      },
    ],
    session,
    { guards: true },
  );
  const notes = after.blocks.filter(block => noteKeyOf(block) !== null);
  assert.deepEqual(
    notes.map(block => [text(block), noteKeyOf(block)]),
    [
      ['Note one.', 1],
      ['Note two.', 2],
      ['Note three.', 3],
    ],
  );
  assert.deepEqual(
    after.blocks.slice(0, 3).map(text),
    ['First claim.[1]', 'Second claim.[2] And [^1] in code.', 'Closing remark.[3]'],
  );
});

test('two self-contained ops in one update can both reuse [^1] without colliding', () => {
  const session: Session = { sess: 'f11', next: 1 };
  const doc: DocState = {
    rev: 1,
    blocks: parseMarkdown('<?oa block s1?>\n\n<?oa block s2?>', idsFor(session), {
      s1: { type: 'pending', intent: 'One' },
      s2: { type: 'pending', intent: 'Two' },
    }),
  };
  const [p1, p2] = doc.blocks;
  const { doc: after } = applyOps(
    doc,
    [
      { op: 'replace', target: { kind: 'blocks', ids: [p1!.id] }, source: { markdown: 'Alpha.[^1]\n\n[^1]: Alpha note.' } },
      { op: 'replace', target: { kind: 'blocks', ids: [p2!.id] }, source: { markdown: 'Beta.[^1]\n\n[^1]: Beta note.' } },
    ],
    session,
    { guards: true },
  );
  const notes = after.blocks.filter(block => noteKeyOf(block) !== null);
  assert.equal(notes.length, 2);
  assert.deepEqual(notes.map(text), ['Alpha note.', 'Beta note.']);
  assert.notEqual(noteKeyOf(notes[0]!), noteKeyOf(notes[1]!));
});

test('a <figure> with an image or embed and <figcaption> parses into a figure block in one step', () => {
  const session: Session = { sess: 'fig1', next: 1 };
  const blocks = parseMarkdown(
    '<figure>\n![Platform architecture](blob/abc123)\n<figcaption>Figure 1: Platform stack at [04:21](https://example.com).</figcaption>\n</figure>\n\n<figure>\n<?oa block chart?>\n\nPlain caption line.\n</figure>\n\n<figure>\nNot a picture.\n</figure>',
    idsFor(session),
    { chart: { type: 'embed', ref: 'node/chart-1' } },
  );
  assert.equal(blocks.length, 3);
  const [imgFig, embedFig, fallback] = blocks;
  assert.equal(imgFig!.type, 'figure');
  assert.equal(imgFig!.children!.length, 2);
  assert.equal(imgFig!.children![0]!.type, 'paragraph');
  assert.ok(imgFig!.children![0]!.inline!.some(item => isAtom(item) && item.atom === 'media' && item.attrs?.blob === 'blob/abc123'));
  assert.equal(text(imgFig!.children![1]!), 'Figure 1: Platform stack at 04:21.');
  assert.equal(embedFig!.type, 'figure');
  assert.equal(embedFig!.children![0]!.type, 'embed');
  assert.equal(text(embedFig!.children![1]!), 'Plain caption line.');
  // A <figure> without a media/embed first child falls back cleanly instead of producing an invalid figure.
  assert.equal(fallback!.type, 'paragraph');
  assert.equal(text(fallback!), 'Not a picture.');
});

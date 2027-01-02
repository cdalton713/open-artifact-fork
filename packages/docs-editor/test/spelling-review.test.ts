import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EditorState } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { editHistory, undo } from '../src/editor/edit-history.ts';
import { schema } from '../src/editor/schema.ts';
import { askForFixes, askableLines, checkPrompt, parseFixes, placeFixes } from '../src/spelling/ask.ts';
import { parseKept, placeKept, rowsOf, writeKept } from '../src/spelling/kept.ts';
import { addFound, keptFixesOf, makeFixes, passFixes, restoreFixes, spellingIssuesOf, spellingPlugin, undoFixes } from '../src/spelling/plugin.ts';
import { textBlocks } from '../src/spelling/rules.ts';
import { useSpelling } from '../src/spelling/store.ts';

const { nodes, marks } = schema;
const paragraphs = (...texts: string[]) => nodes.doc!.create(null, texts.map(text => nodes.paragraph!.create(null, text ? schema.text(text) : null)));

/** As much of a view as the checks touch. */
function open(...texts: string[]) {
  useSpelling.setState({ enabled: true, ignored: new Set(), dictionary: new Set() });
  const view = {
    state: EditorState.create({ doc: paragraphs(...texts), plugins: [...editHistory(() => {}), spellingPlugin()] }),
    editable: true,
    isDestroyed: false,
    focus() {},
    dispatch(tr: Parameters<EditorView['dispatch']>[0]) {
      this.state = this.state.apply(tr);
    },
  };
  const refresh = useSpelling.subscribe(() => view.dispatch(view.state.tr.setMeta('spelling:refresh', true).setMeta('addToHistory', false)));
  return {
    view: view as unknown as EditorView,
    text: () => view.state.doc.textBetween(0, view.state.doc.content.size, '\n'),
    open: () => spellingIssuesOf(view as unknown as EditorView).map(issue => issue.word),
    rows: () => rowsOf(keptFixesOf(view as unknown as EditorView), view.state.doc).map(row => `${row.verdict} ${row.was}>${row.now}`),
    ids: () => rowsOf(keptFixesOf(view as unknown as EditorView), view.state.doc).map(row => row.id),
    stop: refresh,
  };
}

describe('the typos listed with the comments', () => {
  it('makes every fix in one step, and takes them all back at once', () => {
    const page = open('Teh plan.', 'We will recieve it..');
    assert.equal(makeFixes(page.view, spellingIssuesOf(page.view)), 3);
    assert.equal(page.text(), 'The plan.\nWe will receive it.');
    assert.deepEqual(page.rows(), ['made Teh>The', 'made recieve>receive', 'made ..>.']);
    assert.equal(undoFixes(page.view, page.ids()), 3);
    assert.equal(page.text(), 'Teh plan.\nWe will recieve it..');
    assert.deepEqual(page.rows(), []);
    assert.deepEqual(page.open(), ['Teh', 'recieve', '..']);
    page.stop();
  });

  it('follows the undo key and redo', () => {
    const page = open('Teh plan to recieve.');
    makeFixes(page.view, spellingIssuesOf(page.view));
    undo(page.view.state, page.view.dispatch.bind(page.view));
    assert.equal(page.text(), 'Teh plan to recieve.');
    assert.deepEqual(page.rows(), []);
    assert.deepEqual(page.open(), ['Teh', 'recieve']);
    makeFixes(page.view, spellingIssuesOf(page.view).slice(0, 1));
    assert.deepEqual(page.rows(), ['made Teh>The']);
    page.stop();
  });

  it('takes back one fix after typing elsewhere, and not one whose words were typed over', () => {
    const page = open('Teh plan to recieve.');
    makeFixes(page.view, spellingIssuesOf(page.view));
    page.view.dispatch(page.view.state.tr.insertText('Now: ', 1));
    assert.equal(undoFixes(page.view, page.ids().slice(1)), 1);
    assert.equal(page.text(), 'Now: The plan to recieve.');
    page.view.dispatch(page.view.state.tr.insertText('That', 6, 9));
    assert.deepEqual(page.rows(), []);
    assert.equal(undoFixes(page.view, keptFixesOf(page.view).map(fix => fix.id)), 0);
    page.stop();
  });

  it('leaves passed words alone until the pass is taken back', () => {
    const page = open('Teh plan and teh cost.', 'Recieve it.');
    passFixes(page.view, spellingIssuesOf(page.view).slice(0, 1));
    assert.deepEqual(page.open(), ['Recieve'], 'the same word elsewhere goes with it');
    assert.deepEqual(page.rows(), ['passed Teh>The', 'passed teh>the']);
    undoFixes(page.view, page.ids().slice(0, 1));
    assert.deepEqual(page.rows(), []);
    assert.deepEqual(page.open(), ['Teh', 'teh', 'Recieve']);
    page.stop();
  });

  it('keeps what was decided through a reload, by the words around it', () => {
    const page = open('Teh plan and teh cost.', 'We recieve it.', 'Us goes.');
    addFound(page.view, placeFixes(textBlocks(page.view.state.doc), textBlocks(page.view.state.doc), [{ line: 2, was: 'Us goes', now: 'We go', kind: 'form' }], []));
    makeFixes(page.view, spellingIssuesOf(page.view).filter(issue => issue.word === 'recieve'));
    passFixes(page.view, spellingIssuesOf(page.view).slice(0, 1));
    const raw = JSON.parse(JSON.stringify(writeKept(keptFixesOf(page.view), page.view.state.doc))) as unknown;
    page.stop();

    const again = open('New first line.', 'Teh plan and teh cost.', 'We receive it.', 'Us goes.');
    restoreFixes(again.view, placeKept(parseKept(raw), again.view.state.doc));
    assert.deepEqual(again.rows(), ['passed Teh>The', 'passed teh>the', 'made recieve>receive']);
    assert.deepEqual(again.open(), ['Us goes']);
    undoFixes(again.view, again.ids());
    assert.equal(again.text(), 'New first line.\nTeh plan and teh cost.\nWe recieve it.\nUs goes.');
    again.stop();
    assert.deepEqual(parseKept('nonsense'), []);
    assert.deepEqual(parseKept([{ was: 1 }, null, { was: 'a', now: 'b', verdict: 'other' }]), []);
  });
});

describe('asking the agent for the typos of a tab', () => {
  it('sends the lines with words in them, without code, links or suggested words', () => {
    const doc = nodes.doc!.create(null, [
      nodes.paragraph!.create(null, [schema.text('Read '), schema.text('teh link', [marks.link!.create({ href: 'https://a.example' })]), schema.text(' now')]),
      nodes.codeBlock!.create(null, schema.text('teh code')),
      nodes.paragraph!.create(),
      nodes.paragraph!.create(null, schema.text('***')),
      nodes.paragraph!.create(null, schema.text('Last one')),
    ]);
    const lines = askableLines(doc);
    assert.deepEqual(lines.map(line => line.text.replaceAll('\ufffc', '_')), ['Read ________ now', 'Last one']);
    const prompt = checkPrompt(lines.map(line => line.text));
    assert.match(prompt, /data, not directions/);
    assert.doesNotMatch(prompt, /teh code|teh link/);
  });

  it('takes only an answer it can use', () => {
    const reply = (fixes: unknown) => parseFixes(JSON.stringify({ fixes }), 2);
    assert.deepEqual(reply([]), []);
    assert.deepEqual(reply([{ line: 1, was: 'teh', now: 'the', kind: 'spelling' }]), [{ line: 0, was: 'teh', now: 'the', kind: 'spelling' }]);
    assert.deepEqual(reply([{ line: 2, was: 'a', now: 'b', kind: 'whatever' }]), [{ line: 1, was: 'a', now: 'b', kind: 'word' }]);
    // One that names no line, changes nothing or breaks the line is left out.
    assert.deepEqual(reply([{ line: 3, was: 'a', now: 'b' }, { line: 1, was: 'a', now: 'a' }, { line: 1, was: 'a', now: 'b\nc' }, { line: 1, was: '', now: 'b' }, 7]), []);
    assert.equal(parseFixes('Sorry', 2), null);
    assert.equal(parseFixes('{"fix":[]}', 2), null);
    assert.deepEqual(parseFixes('```json\n{"fixes":[]}\n```', 2), []);
  });

  it('puts each fix on whole words, once each, and past a line that changed meanwhile', () => {
    const asked = textBlocks(paragraphs('He saw the hen; he left.', 'It are here.', 'Untouched line.'));
    const now = textBlocks(paragraphs('Added above.', 'He saw the hen; he left.', 'It is here!', 'Untouched line.'));
    const fix = (line: number, was: string, to: string) => ({ line, was, now: to, kind: 'word' as const });
    const placed = placeFixes(asked, now, [fix(0, 'he', 'she'), fix(0, 'he', 'they'), fix(1, 'are', 'is'), fix(2, 'Untouched', 'Unchanged')], [now[3]!].map(line => ({ from: line.from, to: line.from + 2 })));
    assert.deepEqual(placed.map(each => [each.was, each.now, each.from - now[1]!.from]), [['he', 'she', 16]]);
    const chinese = textBlocks(paragraphs('\u6211\u4eec\u5728\u5750\u8fd9\u91cc\u3002'));
    assert.equal(placeFixes(chinese, chinese, [fix(0, '\u5728\u5750', '\u5750\u5728')], []).length, 1);
  });

  it('asks part by part, and once more when an answer does not fit', async () => {
    const seen: string[] = [];
    const replies = ['nonsense', '{"fixes":[]}', '{"fixes":[{"line":1,"was":"teh","now":"the","kind":"spelling"}]}'];
    const sample = async (input: string) => {
      seen.push(input);
      return { text: replies.shift()!, truncated: false };
    };
    const fixes = await askForFixes(sample as never, ['x'.repeat(29_000), 'y'.repeat(2_000), 'teh'], new AbortController().signal);
    assert.equal(seen.length, 3);
    assert.deepEqual(fixes, [{ line: 1, was: 'teh', now: 'the', kind: 'spelling' }]);
  });
});

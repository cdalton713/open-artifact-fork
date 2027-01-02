import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inlineText, parseInline, parseMarkdown } from '../src/markdown/markdown.ts';

describe('markdown', () => {
  it('parses blocks', () => {
    const blocks = parseMarkdown(`# Acme

Use **ink** on \`surface\`.
Second line.

- one
  continued
- two
  - nested

| Token | Use |
|---|:-:|
| ink | text \\| body |

> Quote

\`\`\`css
a { color: red }
\`\`\`
<!-- hidden -->
---`);
    assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'paragraph', 'list', 'table', 'quote', 'code', 'rule']);
    const list = blocks[2] as Extract<(typeof blocks)[number], { kind: 'list' }>;
    assert.equal(list.items.length, 2);
    assert.equal(inlineText(list.items[0]!.children), 'one continued');
    assert.equal(list.items[1]!.sub?.kind, 'list');
    const table = blocks[3] as Extract<(typeof blocks)[number], { kind: 'table' }>;
    assert.equal(inlineText(table.rows[0]![1]!), 'text | body');
    assert.equal(table.align[1], 'center');
  });

  it('renders the same checklist and strike syntax the toolbar writes', () => {
    const block = parseMarkdown('- [x] ~~Complete~~\n- [ ] Pending')[0];
    assert.ok(block?.kind === 'list');
    assert.deepEqual(block.items.map((item) => item.checked), [true, false]);
    assert.equal(block.items[0]?.children[0]?.kind, 'strike');
  });

  it('parses inline marks without HTML', () => {
    const runs = parseInline('a *b* __c__ [d](https://x.test) ![e](logo.svg) <b>f</b> snake_case_name');
    assert.deepEqual(runs.map((r) => r.kind), ['text', 'em', 'text', 'strong', 'text', 'link', 'text', 'image', 'text']);
    assert.equal(inlineText(runs.slice(-1)), ' <b>f</b> snake_case_name');
  });

  it('keeps the numbers an ordered list was written with', () => {
    type List = Extract<ReturnType<typeof parseMarkdown>[number], { kind: 'list' }>;
    const [list] = parseMarkdown('3. three\n4. four\n   1. inner\n   2. inner too\n9. nine\n10. ten') as List[];
    assert.equal(list!.ordered, true);
    assert.equal(list!.start, 3);
    assert.deepEqual(list!.items.map((item) => item.value), [undefined, undefined, 9, undefined]);
    const inner = list!.items[1]!.sub as List;
    assert.equal(inner.start, undefined, 'a list from 1 says nothing');
    assert.deepEqual(inner.items.map((item) => inlineText(item.children)), ['inner', 'inner too']);
    const [plain] = parseMarkdown('1. a\n2. b\n   - x\n3. c') as List[];
    assert.equal(plain!.start, undefined);
    assert.deepEqual(plain!.items.map((item) => item.value), [undefined, undefined, undefined], 'a number that runs on needs no value');
  });

  it('reads three levels of nested items', () => {
    type List = Extract<ReturnType<typeof parseMarkdown>[number], { kind: 'list' }>;
    const [list] = parseMarkdown('- top\n  - middle\n    - bottom\n- next') as List[];
    const middle = list!.items[0]!.sub as List;
    const bottom = middle.items[0]!.sub as List;
    assert.equal(inlineText(bottom.items[0]!.children), 'bottom');
    assert.equal(list!.items.length, 2);
  });
});

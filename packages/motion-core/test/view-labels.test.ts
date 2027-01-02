import assert from 'node:assert/strict';
import { test } from 'node:test';
import { visibleJoiners } from '../src/context-label.ts';
import { buildVideoViewContext, shortLabel, validateVideoViewContext } from '../src/view-context.ts';
import { COMMON_GOOGLE_FONT_FAMILIES as families } from '../src/fonts/variants.ts';

test('writing systems, emoji and ideographic variants retain at most eight join controls per label', () => {
  assert.equal(visibleJoiners(' a  b '), 'a b');
  assert.equal(visibleJoiners('\u{1f469}\u200d\u{1f527}'), '\u{1f469}\u200d\u{1f527}');
  assert.equal(visibleJoiners('a\u200db\ufe0fc\u200cd'), 'abcd');
  assert.equal(visibleJoiners('\u6f22\u{e0100}\u5b57'), '\u6f22\u{e0100}\u5b57');
  assert.equal(visibleJoiners('\u0646\u064e\u200c\u0633'), '\u0646\u064e\u200c\u0633');
  assert.equal(visibleJoiners('\u{1f469}\u200d'.repeat(7) + '\u2764\ufe0f\u200d\u{1f525}'), '\u{1f469}\u200d'.repeat(7) + '\u2764\u{1f525}');
  assert.equal(visibleJoiners('0\ufe0f'.repeat(10)), '0\ufe0f'.repeat(8) + '00');
  assert.equal(shortLabel('x'.repeat(62)), 'x'.repeat(59) + '\u2026');
});

test('both ends of a view report clean shared labels, leaving the actual title intact', () => {
  const label = ' \uff21\\u200b   B\u200c<script>  '.replace('\\u200b', '\u200b');
  const entry = { kind: 'title', id: 'a', label };
  const view = buildVideoViewContext({ mode: 'player', dirty: false, selected: [], handEditRecords: [], selection: [entry] });
  assert.deepEqual(view.selection, [{ ...entry, label: '\uff21 Bscript' }]);
  assert.deepEqual(validateVideoViewContext({ selection: [entry] })?.selection, view.selection);
  assert.equal(entry.label, label);
});

test('common families describe split faces independently of their reserved names', () => {
  assert.equal(families.flatMap((family) => family.splitFaces ?? []).length, 17);
  assert.deepEqual(families.filter((family) => family.reserved).map((item) => item.family), ['Lato', 'Raleway', 'Playfair Display', 'Lora']);
});

test('passages retain their ending, object labels keep a longer prefix', () => {
  const words = 'A'.repeat(34) + '\u200d' + 'Z'.repeat(34);
  const context = buildVideoViewContext({ mode: 'player', dirty: false, selected: [], handEditRecords: [], highlight: { words, at: 0 } });
  assert.deepEqual(context.words, { text: 'A'.repeat(28) + ' \u2026 ' + 'Z'.repeat(28) });
  assert.equal(shortLabel(words.replace('\u200d', '')), 'A'.repeat(34) + 'Z'.repeat(25) + '\u2026');
});

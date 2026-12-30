import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentValue } from '@openartifactsai/live-store';
import { MAX_ASSETS, buildClock, decodeFilm, filmSeconds, parseRecutRecord, playSeconds, sceneClockParts } from '@openartifactsai/motion-core';
import { recordingOptions } from '../src/host/recording-settings.ts';
import { findNarrationCode } from '../src/voiceover/narration-code.ts';
import { batchChanges, chooseBatch, rejectedWords, replayIfCurrent, type VoiceDraft } from '../src/voiceover/retake-request.ts';
import { lengthsForVoice, speechTime } from '../src/voiceover/retake-timing.ts';
import { matchingRetakes, planRetakes, protectSharedTakes, retakesStillMatch, type RetakeTimeline } from '../src/voiceover/retake-write.ts';

const scenes = ['yard', 'gate'].map((id) => ({ id, name: id, dur: filmSeconds(2) }));
const inputs = sceneClockParts(scenes);
const lines = [
  { text: 'At home.', audio: 'home', at: 0.3, dur: 0.8 },
  { text: 'By the gate.', audio: 'gate', at: 2.5, dur: 0.8 },
];
const timeline: RetakeTimeline = { lines, scenes, end: 4, parts: buildClock(inputs).parts };
const script = 'modules/narration.js';
const cut = 'modules/recut.json';
const moduleText = (first: string): string => [
  'kit.narration((T) => ({ voice: "airy", lines: [',
  '  { audio: "home", text: ' + JSON.stringify(first) + ', at: 0.3, dur: 0.8 },',
  '  { audio: "gate", text: "By the gate.", at: T.gate + 0.5, dur: 0.8 },',
  ']}));',
].join('\n');
const clip = (dur: number, hex = 'c') => ({ ref: '/_blob/' + hex.repeat(32), dur, mime: 'audio/wav' });
const documents = (first = lines[0]!.text) => new Map<string, DocumentValue>([
  ['film/script', { code: 'window.CUT = kit.scenes();' }],
  [script, { kind: 'js', text: moduleText(first) }],
  ['assets/home', clip(0.8, 'a')],
  ['assets/gate', clip(0.8, 'b')],
]);
const spoken = (dur: number) => ({ audio: 'home', was: 'At home.', words: 'In the yard.', clip: clip(dur) });
const remove = { audio: 'gate', was: 'By the gate.', words: '', clip: null };
function apply(documents: Map<string, DocumentValue>, edits: ReadonlyMap<string, DocumentValue | null>): void {
  for (const [path, value] of edits) {
    if (value === null) documents.delete(path);
    else documents.set(path, value);
  }
}

test('A page may record only when its option is set. Scene limits reach the playback clock.', () => {
  assert.deepEqual(recordingOptions(null), { page: false });
  assert.deepEqual(recordingOptions({ voice: { record: true }, scenes: { shortestPct: -10, longestPct: 400 } }), { page: false });
  const opts = recordingOptions(JSON.stringify({ voice: { record: 'page' }, scenes: { shortestPct: 70.6, longestPct: 99 } }));
  assert.deepEqual(opts, { page: true, sceneSpan: [0.71, 1] });
  const parts = buildClock(inputs.map((p) => ({ ...p, span: opts.sceneSpan }))).parts;
  assert.equal(planRetakes(documents(), { ...timeline, parts }, [spoken(2.2)]), null);
});

test('A short retake changes the literal text and the upload, and keeps its place and other lines', () => {
  const docs = documents();
  const edit = planRetakes(docs, timeline, [spoken(0.918)])!;
  assert.ok(edit);
  assert.equal(edit.extended, false);
  assert.equal(edit.after.get('assets/home'), null);
  assert.deepEqual(edit.after.get('assets/vo-cccccccc'), clip(0.92));
  assert.equal(edit.after.has('assets/gate'), false);
  assert.equal(edit.after.has(cut), false);
  const code = String(edit.after.get(script)?.text);
  assert.match(code, /audio: "vo-cccccccc", text: "In the yard\.", at: 0\.3, dur: 0\.92/);
  assert.ok(code.includes('T.gate + 0.5'));
});

test('Words across two lines still match. Replacements that cannot fit leave all the originals in place.', () => {
  const docs = documents('At\nhome.');
  const received = matchingRetakes(docs, docs, { ...timeline, lines: [{ ...lines[0]!, text: 'At\nhome.' }, lines[1]!] }, [spoken(1)]);
  assert.equal(received.length, 1);
  assert.ok(planRetakes(docs, timeline, received));
  assert.equal(planRetakes(docs, timeline, [spoken(10)]), null);
  assert.equal(planRetakes(docs, timeline, [spoken(0)]), null);
  assert.equal(planRetakes(docs, timeline, [spoken(0.8), spoken(0.9)]), null);
  const changed = documents('A cottage.');
  assert.deepEqual(matchingRetakes(docs, changed, timeline, received), []);
  changed.set(script, docs.get(script)!);
  changed.set('assets/home', clip(0.9, 'd'));
  assert.deepEqual(matchingRetakes(docs, changed, timeline, received), []);
});

test('Stretch, speech and words undo and redo as one edit, leaving unrelated uploads in place', () => {
  const docs = documents();
  const changed = new Map(docs);
  changed.set('assets/rain', clip(5, 'f'));
  const edit = planRetakes(changed, timeline, matchingRetakes(docs, changed, timeline, [spoken(2.2)]))!;
  assert.ok(edit?.extended);
  assert.equal(retakesStillMatch(changed, edit.before), true);
  apply(changed, edit.after);
  const first = parseRecutRecord(changed.get(cut)?.text).scenes[0]!;
  assert.deepEqual(first.dur, { was: 2, v: 2.6 });
  assert.equal(retakesStillMatch(changed, edit.after), true);
  apply(changed, edit.before);
  assert.deepEqual(changed, new Map([...docs, ['assets/rain', clip(5, 'f')]]));
  apply(changed, edit.after);
  changed.set(script, { kind: 'js', text: moduleText('New words.') });
  assert.equal(retakesStillMatch(changed, edit.after), false);
});

test('An empty field removes exactly one entry, including the comma in a literal array', () => {
  const docs = documents();
  const edit = planRetakes(docs, timeline, [spoken(1), remove])!;
  assert.ok(edit);
  apply(docs, edit.after);
  const code = findNarrationCode(decodeFilm(docs));
  assert.equal(code?.lines.length, 1);
  assert.equal(docs.has('assets/gate'), false);
  assert.equal(planRetakes(documents(), timeline, [remove, { ...spoken(1), clip: null, words: '' }]), null);
});

test('Fast cuts do not manufacture room in which to record fresh speech', () => {
  const parts = [{ ...timeline.parts[0]!, playDur: playSeconds(1) }, { ...timeline.parts[1]!, playStart: playSeconds(1) }];
  assert.equal(speechTime(parts, 0.4), 0.8);
  assert.equal(speechTime(parts, 1.5), 2.5);
  assert.equal(lengthsForVoice(parts, [{ ...lines[0]!, at: 0.15, dur: 0.4 }], 3, new Map([['home', 2.2]])), null);
});

test('Choose a bounded set of recordings with a common delivery. Empty and failed rows keep speech numbers aligned.', () => {
  const edits: VoiceDraft[] = Array.from({ length: 12 }, (_, i) => ({
    key: 'line-' + i, change: { at: filmSeconds(i), audio: 'take-' + i, words: 'new ' + i, was: 'old' },
  }));
  const takes = new Map(edits.map(({ change }) => [change.audio, { voice: 'a' }]));
  const size = { assets: 12, lines: 12 };
  const none = new Set<string>();
  assert.equal(chooseBatch(edits, takes, none, size)?.entries.length, 10);
  assert.equal(chooseBatch(edits, takes, new Set(['new 10']), size), null);
  assert.equal(chooseBatch(edits, takes, none, { ...size, assets: MAX_ASSETS - 9 }), null);
  takes.set('take-1', { voice: 'b' });
  assert.equal(chooseBatch(edits, takes, none, size)?.entries.length, 1);
  takes.delete('take-8');
  assert.equal(chooseBatch(edits, takes, none, size), null);
  edits[0]!.change.words = '';
  assert.equal(chooseBatch(edits.slice(0, 1), takes, none, { ...size, lines: 1 }), null);
  const first = edits.slice(0, 3);
  assert.deepEqual(rejectedWords(first, 'refused', 2), new Set(['new 2']));
  assert.deepEqual(rejectedWords(first, 'blocked', 2), new Set(['new 1', 'new 2']));
  assert.deepEqual(rejectedWords(first.slice(0, 1), 'blocked'), new Set(['']));
  assert.equal(rejectedWords(first, 'no_source'), 'all');
  const result = batchChanges(edits, [{ ...clip(1), n: 2 }]);
  assert.deepEqual(result.map((e) => [e.audio, e.clip?.dur]), [['take-0', undefined], ['take-2', 1]]);
});

test('A request fallback belongs to one draft and one open panel, and can only be sent once', () => {
  let draft = 0;
  let open = true;
  let sent = 0;
  const button = (n: number) => replayIfCurrent(() => open && draft === n, () => sent++);
  const early = button(0);
  draft++;
  assert.equal(early(), false);
  const live = button(1);
  assert.equal(live(), true);
  assert.equal(live(), false);
  const late = button(1);
  open = false;
  assert.equal(late(), false);
  assert.equal(sent, 1);
});

test('Editing a version does not take away another version\u2019s narration audio', () => {
  const docs = documents();
  const edit = planRetakes(docs, timeline, [spoken(1)])!;
  const version = 'vnight1';
  const variant = 'version-modules/' + version + '.narration.js';
  const stored = new Map(docs).set(variant, { ...docs.get(script)!, of: version });
  assert.deepEqual(protectSharedTakes(stored, version, edit.after).get('assets/home'), docs.get('assets/home'));
  assert.deepEqual(protectSharedTakes(stored, null, edit.after).get('assets/home'), docs.get('assets/home'));
  stored.delete(variant);
  assert.equal(protectSharedTakes(stored, null, edit.after).get('assets/home'), null);
});

test('A sound layer added after recording still plays when the old words return', () => {
  const docs = documents();
  const edit = planRetakes(docs, timeline, [spoken(1)])!;
  apply(docs, edit.after);
  docs.set('modules/laid.json', { kind: 'json', text: JSON.stringify({ v: 1, items: [{ id: 'music', kind: 'sound', asset: 'vo-cccccccc' }] }) });
  const back = protectSharedTakes(docs, null, edit.before);
  assert.deepEqual(back.get('assets/vo-cccccccc'), docs.get('assets/vo-cccccccc'));
  apply(docs, back);
  assert.ok(retakesStillMatch(docs, back));
  assert.equal(docs.get(script)?.text, moduleText(lines[0]!.text));
});

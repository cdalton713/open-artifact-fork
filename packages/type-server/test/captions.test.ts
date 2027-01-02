/** The caption reader (`read-captions`) and a doc's `coverage`: what is read, what is counted, what is flagged. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { amountOf, CaptionsError, captionsText, captionTrackOf, clock, cuesOf, readCaptions, secondsOf } from '../src/captions.ts';
import { runDocAction } from '../src/docs/actions.ts';
import { docCommandOf } from '../src/docs/cli.ts';
import { rangesOf } from '../src/docs/coverage.ts';

describe('cuesOf', () => {
  it('reads rolling vtt once per line, without tags, and keeps a voice as its name', () => {
    const vtt = 'WEBVTT\nKind: captions\n\n00:00:01.000 --> 00:00:03.000 align:start\n<v Dana>Hi &amp; <00:00:01.500><c>welcome</c>\n\n00:00:03.000 --> 00:00:03.010\nHi &amp; welcome\n \n\n00:00:03.010 --> 00:00:05.000\nHi &amp; welcome\nto the show\n';
    assert.deepEqual(cuesOf(vtt), [{ t: 1, text: 'Dana: Hi & welcome' }, { t: 3.01, text: 'to the show' }]);
  });

  it('reads srt with commas, a byte order mark and Windows line ends', () => {
    assert.deepEqual(cuesOf('\uFEFF1\r\n00:00:01,500 --> 00:00:03,000\r\n大家好\r\n\r\n2\r\n01:02:04,000 --> 01:02:06,000\r\n收听节目。\r\n'), [{ t: 1.5, text: '大家好' }, { t: 3724, text: '收听节目。' }]);
  });

  it('leaves out a timing line that a broken file has inside a cue, and still reads its own text back', () => {
    const srt = '1\n00:00:01,000 --> 00:00:03,000\n前半句 486 00:28:39,416 --> 00:28:40,916 后半句\n';
    assert.deepEqual(cuesOf(srt), [{ t: 1, text: '前半句 后半句' }]);
    assert.deepEqual(cuesOf('[00:01] 前半句 --> 后半句'), [{ t: 1, text: '前半句 --> 后半句' }]);
  });

  it('reads json3, leaving out events without words', () => {
    const json3 = { events: [{ tStartMs: 0, id: 1 }, { tStartMs: 1200, segs: [{ utf8: 'so ' }, { utf8: 'this is' }] }, { tStartMs: 1300, segs: [{ utf8: '\n' }] }] };
    assert.deepEqual(cuesOf(JSON.stringify(json3)), [{ t: 1.2, text: 'so this is' }]);
  });

  it('reads a transcript with its times before, after or beside the names, and not the times people say', () => {
    const text = '**[00:10] Dana:** Hello there,\nwe met at 10:30 that day.\n\nPriya Raman (00:12:31) Yes.\nSpeaker 1  13:05\nOn the next line.\n14:00\nAlone.';
    assert.deepEqual(cuesOf(text), [
      { t: 10, text: 'Dana: Hello there, we met at 10:30 that day.' },
      { t: 751, text: 'Priya Raman Yes.' },
      { t: 785, text: 'Speaker 1 On the next line.' },
      { t: 840, text: 'Alone.' },
    ]);
  });

  it('finds none in text without times, and says which files it does not read', () => {
    assert.deepEqual(cuesOf('Just words.\nMore words.'), []);
    assert.throws(() => cuesOf('<?xml version="1.0"?><timedtext></timedtext>'), (error: CaptionsError) => error.code === 'bad_captions' && /json3/.test(error.message));
    assert.throws(() => cuesOf('{"events": ['), (error: CaptionsError) => error.code === 'bad_captions');
  });
});

describe('captionsText', () => {
  const vtt = (lines: [string, string][]) => `WEBVTT\n\n${lines.map(([at, text]) => `${at}.000 --> ${at}.900\n${text}`).join('\n\n')}\n`;

  it('puts lines of half a minute under the chapters, counts each and points at a sponsor', () => {
    const made = captionsText(vtt([['00:00:00', 'one two'], ['00:00:20', 'three'], ['00:00:31', 'four'], ['00:01:00', 'this episode is sponsored by a shop']]), { duration: 95, chapters: [{ start_time: 0, title: 'Start' }, { start_time: 60, title: 'Then' }] });
    assert.equal(made.text, '## 00:00 Start (t=0)\n[00:00] one two three\n[00:31] four\n\n## 01:00 Then (t=60)\n[01:00] this episode is sponsored by a shop');
    assert.deepEqual(made.chapters, [{ t: 0, at: '00:00', title: 'Start', words: 4 }, { t: 60, at: '01:00', title: 'Then', words: 7 }]);
    assert.equal(made.words, 11);
    assert.equal(made.last, '01:00');
    assert.equal(made.duration, '01:35');
    assert.deepEqual(made.adverts.map((advert) => advert.at), ['01:00']);
  });

  it('writes text it reads back as the same words, and splits by ten minutes without chapters', () => {
    const made = captionsText(vtt([['00:00:05', '我们今天'], ['00:00:09', '聊一聊'], ['00:11:00', '第二段']]));
    assert.match(made.text, /\[00:05\] 我们今天聊一聊/);
    assert.deepEqual(made.chapters.map((chapter) => [chapter.at, chapter.words]), [['00:00', 7], ['10:00', 3]]);
    assert.equal(captionsText(made.text).words, made.words);
  });
});

it('counts a Chinese or Japanese character as one and a word of other scripts as one', () => {
  assert.equal(amountOf('Claude 3.7 很强，don’t worry — 可以'), 2 + 2 + 2 + 2);
  assert.equal(amountOf('안녕하세요 여러분'), 2);
  assert.deepEqual([secondsOf('12:40'), secondsOf('1:02:09'), secondsOf('00:00:01,500')], [760, 3729, 1.5]);
  assert.deepEqual([clock(760), clock(3729), clock(0)], ['12:40', '01:02:09', '00:00']);
});

describe('captionTrackOf', () => {
  const tracks = (...names: string[]) => Object.fromEntries(names.map((name) => [name, []]));

  it('goes by the language spoken, not by the -orig ending every dub has', () => {
    assert.deepEqual(captionTrackOf({ language: 'en-US', subtitles: {}, automatic_captions: tracks('ar-orig', 'ar', 'en-orig', 'en', 'zh-Hans') }), { track: 'en-orig', kind: 'machine', spoken: 'en-US' });
  });

  it("takes a person's track first, under any of its names", () => {
    assert.deepEqual(captionTrackOf({ language: 'en', subtitles: tracks('live_chat', 'de', 'en-j3PyPqV-e1s'), automatic_captions: tracks('en-orig') }), { track: 'en-j3PyPqV-e1s', kind: 'person', spoken: 'en' });
  });

  it('says so when nothing tells the language, or there are no captions', () => {
    assert.deepEqual(captionTrackOf({ subtitles: tracks('zh-Hans', 'en-US') }), { track: null, tracks: ['zh-Hans', 'en-US'] });
    assert.deepEqual(captionTrackOf({ automatic_captions: tracks('ja-orig', 'en') }), { track: 'ja-orig', kind: 'machine', spoken: 'ja' });
    assert.deepEqual(captionTrackOf({ language: 'en', subtitles: {} }), { track: null });
  });
});

describe('on files and docs', () => {
  let dir: string;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'captions-'));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (name: string) => join(dir, name);
  const minutes = (count: number, words: string) => Array.from({ length: count }, (_, minute) => `[${String(minute).padStart(2, '0')}:00] ${words}`).join('\n');
  const owner = { id: 'owner', name: 'Owner' };

  it('read-captions writes the text beside its facts, and with meta alone names the track', async () => {
    writeFileSync(at('a.srt'), '1\n00:00:01,000 --> 00:00:02,000\nHello there\n');
    writeFileSync(at('meta.json'), JSON.stringify({ language: 'en', duration: 4, subtitles: { en: [] } }));
    const made = await readCaptions({ file: at('a.srt'), meta: at('meta.json'), out: at('new/source.txt') });
    assert.deepEqual([made.ok, made.words, made.duration], [true, 2, '00:04']);
    assert.equal(readFileSync(at('new/source.txt'), 'utf8'), '## 00:00 (t=0)\n[00:01] Hello there\n');
    assert.deepEqual(await readCaptions({ meta: at('meta.json') }), { ok: true, track: 'en', kind: 'person', spoken: 'en' });
  });

  it('read-captions refuses what it cannot do, and never writes over the file it reads', async () => {
    const code = (expected: string) => (error: CaptionsError) => error.code === expected;
    await assert.rejects(readCaptions({}), code('invalid_argument'));
    await assert.rejects(readCaptions({ file: at('a.srt') }), code('invalid_argument'));
    await assert.rejects(readCaptions({ file: at('a.srt'), out: at('a.srt') }), code('invalid_argument'));
    await assert.rejects(readCaptions({ file: 'a.srt', out: at('b.txt') }), code('invalid_argument'));
    await assert.rejects(readCaptions({ file: at('none.srt'), out: at('b.txt') }), code('not_found'));
  });

  it('coverage measures each chapter, leaves out tables, captions and skipped minutes, and flags the short one', async () => {
    const root = at('doc');
    writeFileSync(at('source.txt'), minutes(40, 'word '.repeat(10).trim()));
    const said = (count: number) => Array(count).fill('kept').join(' ');
    const chapter = (title: string, from: string, words: number, extra = '') => `## ${title}\n\n*[${from}](https://www.youtube.com/watch?v=aaaaaaaaaaa&t=${secondsOf(from)}s) – later*\n\n${said(words - 1 - 1)}\n\n${extra}`;
    const markdown = [
      '# Title\n\nOpening words that are nobody’s.',
      chapter('One', '00:00', 80, '| a | b |\n| --- | --- |\n| not | counted |\n\n'),
      chapter('Two', '10:00', 30, 'Figure 2. Not counted either\n\n'),
      chapter('Three', '20:00', 80, '<?oa block draw?>\n\n'),
      '## Four\n\n*30:00*\n\n<?oa block todo?>',
      '## Notes\n\nNo time here.\n\n---\n\n*Source: not counted.*',
    ].join('\n\n');
    const birth = {
      name: 'T',
      doc: { markdown, blocks: { draw: { type: 'embed', ref: 'node/$lid:v', caption: 'Figure 3: a drawing' }, todo: { type: 'pending', intent: 'Chapter four' } } },
      batch: [{ $lid: 'v', verb: 'create', object: 'node', engine: 'widget', payload: { parent: { object: 'file', id: '$lid:f' }, title: 'S', visual: { svg: "<svg viewBox='0 0 100 50' aria-label='t'><circle cx='50' cy='25' r='10' fill='#1d5fa8'/></svg>" } } }],
    };
    const created = await runDocAction('create', { call: birth }, { root, owner });
    assert.equal(created.body.ok, true, JSON.stringify(created.body));
    const command = docCommandOf('coverage', ['Tab 1', at('source.txt'), '--skip', '20:00-22:00']);
    assert.deepEqual(command.args, { tab: 'Tab 1', source: at('source.txt'), skip: ['20:00-22:00'] });
    const { status, body } = await runDocAction(command.name, command.args, { root, owner });
    assert.equal(status, 200, JSON.stringify(body));
    const chapters = body.chapters as { title: string; at: string; kept: number; said: number; ratio: number; figures: number; flag?: string }[];
    assert.deepEqual(chapters.map(({ title, at: from, said: total, figures, flag }) => [title, from, total, figures, flag]), [
      ['One', '00:00', 100, 0, undefined],
      ['Two', '10:00', 100, 0, 'thin'],
      ['Three', '20:00', 80, 1, undefined],
      ['Four', '30:00', 100, 0, 'open'],
    ]);
    assert.deepEqual(chapters.map((each) => each.kept), [80, 30, 80, 1]);
    assert.deepEqual([body.floor, body.untimed, Object.keys(body.flags as object).sort()], [0.6, ['Notes'], ['open', 'thin']]);
    const refused = async (args: Record<string, unknown>) => (await runDocAction('coverage', args, { root, owner })).body.code;
    assert.equal(await refused({ tab: 'Nope', source: at('source.txt') }), 'no_tab');
    assert.equal(await refused({ tab: 'Tab 1', source: at('none.txt') }), 'not_found');
    assert.equal(await refused({ tab: 'Tab 1', source: at('source.txt'), skip: ['22:00-20:00'] }), 'bad_range');
    writeFileSync(at('plain.txt'), 'word '.repeat(400));
    const whole = (await runDocAction('coverage', { tab: 'Tab 1', source: at('plain.txt') }, { root, owner })).body;
    assert.deepEqual([whole.chapters, whole.said, typeof whole.note], [[], 400, 'string']);
  });

  it('coverage of a tab without chapters measures the whole, and takes no time of its card for a chapter', async () => {
    const root = at('skeleton');
    writeFileSync(at('ten.txt'), minutes(10, 'one two'));
    const markdown = '# Title\n\n> **Episode:** A talk (37:29)\n\nFour words of opening\n\n<?oa block todo?>';
    assert.equal((await runDocAction('create', { call: { name: 'T', doc: { markdown, blocks: { todo: { type: 'pending', intent: 'Chapter one' } } } } }, { root, owner })).body.ok, true);
    const { body } = await runDocAction('coverage', { tab: 'Tab 1', source: at('ten.txt') }, { root, owner });
    assert.deepEqual([body.chapters, body.said, body.kept], [[], 20, 8]);
    assert.match(String(body.note), /no ## sections yet/);
  });

  it('takes ranges in a list or with commas', () => {
    assert.deepEqual(rangesOf(['31:58-34:30', '1:00:00 – 1:01:00']), [[1918, 2070], [3600, 3660]]);
    assert.deepEqual(rangesOf('00:10-00:20,01:00-02:00'), [[10, 20], [60, 120]]);
    assert.deepEqual([rangesOf(undefined), rangesOf('soon'), rangesOf(5)], [[], null, null]);
  });
});

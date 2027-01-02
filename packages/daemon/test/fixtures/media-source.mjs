#!/usr/bin/env node
/**
 * A media command source for tests: it speaks the media command protocol (`describe`, `run`) and makes everything
 * locally, with no network: one second of near silence per speech line (16 kHz WAV; its first sample follows the
 * words, so a line said again with other words is another file) with evenly spaced word times, a fixed
 * transcript of any recording, small grey PNG pictures of the asked size, music and sound effects as short silent WAVs
 * (their first sample follows the prompt), and video clips as tiny MP4 files that say their size, length and whether
 * they have a sound track (enough to be measured, not to be played).
 *
 * What it does is set by the source's settings, `config.options` (models.json `options`), or the request's own
 * `options` group:
 *   fixture: "slow"        waits 30 s before answering (time limits, cancelling)
 *            "pause"       waits 600 ms, or `pauseMs` (a call that answers later, as a task)
 *            "echo-key"    fails with the key in its message and on standard error (the daemon must take it out)
 *            "echo-result" includes the key in its description and a successful result
 *            "split-text"  writes a transcript in chunks split inside a multibyte character
 *            "link"        answers a file through a link to a folder outside this call
 *            "refuse-key"  fails `session_expired`
 *            "outside"     answers a file outside its folder
 *            "nothing"     exits 3 without an answer
 *   words: false           says it gives no word times
 *   segments: false        transcripts as text alone, with no times (says so, and answers so)
 *   loop: false            says it makes no seamless sound loops
 *   silent: false          says its video clips always have sound (and makes them so)
 *   label: "…"             its name in lists
 *   dump: "<file>"         writes what it was given (standard input, the names of its environment variables, its
 *                          working folder) to that file, for the test to read
 */

import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const verb = process.argv[process.argv.length - 1];
const input = readFileSync(0, 'utf8');
const message = input.trim() ? JSON.parse(input) : {};
const config = message.config ?? {};
const settings = config.options ?? {};

const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (settings.dump) {
  writeFileSync(settings.dump, JSON.stringify({ verb, message, env: Object.keys(process.env).sort(), cwd: process.cwd(), hasKey: !!process.env.OPEN_ARTIFACTS_MEDIA_KEY }));
}

if (verb === 'describe') {
  say({
    kinds: ['speech', 'transcript', 'image', 'music', 'sfx', 'video'],
    label: settings.fixture === 'echo-result' ? `Fixture ${process.env.OPEN_ARTIFACTS_MEDIA_KEY}` : settings.label ?? 'Fixture',
    remote: false,
    speech: { voices: [{ id: 'v1', name: 'Fixture voice' }, { id: 'v2', name: 'Other voice' }], defaultVoice: 'v1', timestamps: settings.words !== false, formats: ['wav'], instructions: true },
    transcript: settings.segments === false ? { words: false, segments: false, languages: ['en'] } : { words: true, languages: ['en'] },
    image: { references: true, transparent: false, maxCount: 2, aspects: ['1:1', '16:9'] },
    music: { instrumental: true, seconds: { min: 1, max: 30 }, maxCount: 2 },
    sfx: { loop: settings.loop !== false, seconds: { min: 0.5, max: 10 }, maxCount: 2 },
    video: { aspects: ['16:9', '9:16', '1:1'], resolutions: ['360p'], seconds: { min: 1, max: 4 }, firstFrame: true, references: true, maxReferences: 1, audio: true, silent: settings.silent !== false },
  });
  process.exit(0);
}

if (verb !== 'run') {
  process.stderr.write(`unknown verb ${verb}\n`);
  process.exit(2);
}

const request = message.request ?? {};
const mode = message.options?.fixture ?? settings.fixture;
const out = message.outDir;

if (mode === 'slow') await sleep(30_000);
if (mode === 'pause') await sleep(Number(message.options?.pauseMs ?? settings.pauseMs ?? 600));
if (mode === 'nothing') process.exit(3);
if (mode === 'echo-key') {
  const key = process.env.OPEN_ARTIFACTS_MEDIA_KEY ?? '';
  process.stderr.write(`the service said: bad key ${key}\n`);
  say({ error: { code: 'upstream_error', message: `The service refused ${key} for this request.` } });
  process.exit(1);
}
if (mode === 'refuse-key') {
  say({ error: { code: 'session_expired', message: 'The service refused the key.' } });
  process.exit(1);
}

function wav(seconds, mark = 0, rate = 16000) {
  const data = Math.round(seconds * rate) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + data, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(data, 40);
  if (data >= 2) b.writeInt16LE(mark, 44);
  return b;
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes) {
  let c = -1;
  for (const byte of bytes) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
function png(w, h, shade = 0x80) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  const rows = Buffer.alloc((w + 1) * h, shade);
  for (let y = 0; y < h; y++) rows[y * (w + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** An MP4 box. */
function box(type, ...parts) {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, body]);
}
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
};
/** A tiny MP4 that says its size, its length and whether it has sound: its `moov` only, no frames. */
function mp4(w, h, seconds, audio, mark) {
  const duration = Math.round(seconds * 1000);
  const matrix = Buffer.concat([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32));
  const tkhd = (id, ww, hh) => box('tkhd', u32(3), u32(0), u32(0), u32(id), u32(0), u32(duration), Buffer.alloc(16), matrix, u32(ww * 65536), u32(hh * 65536));
  const hdlr = (handler) => box('hdlr', u32(0), u32(0), Buffer.from(handler, 'ascii'), Buffer.alloc(13));
  const trak = (id, handler, ww, hh) => box('trak', tkhd(id, ww, hh), box('mdia', hdlr(handler)));
  const mvhd = box('mvhd', u32(0), u32(0), u32(0), u32(1000), u32(duration), Buffer.alloc(80));
  const moov = box('moov', mvhd, trak(1, 'vide', w, h), ...(audio ? [trak(2, 'soun', 0, 0)] : []));
  return Buffer.concat([box('ftyp', Buffer.from('isom', 'ascii'), u32(512), Buffer.from('isommp41', 'ascii')), box('mdat', u32(mark)), moov]);
}
/** A number that follows a text, so a file asked for again with other words is another file. */
const markOf = (text) => [...String(text ?? '')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 0x7fff;

if (mode === 'outside') {
  say({ result: { files: [{ path: '../escaped.wav', n: 1 }], model: 'fixture' } });
  process.exit(0);
}
if (mode === 'link') {
  symlinkSync(settings.folder, join(out, 'link'), 'junction');
  say({ result: { files: [{ path: 'link/talk.wav', n: 1 }], model: 'fixture' } });
  process.exit(0);
}
if (mode === 'split-text') {
  const bytes = Buffer.from(JSON.stringify({ result: { text: '你好，世界！' } }));
  const split = bytes.indexOf('世') + 1;
  process.stdout.write(bytes.subarray(0, split));
  await sleep(50);
  process.stdout.write(bytes.subarray(split));
  process.exit(0);
}

if (request.kind === 'speech') {
  const files = [];
  const lines = request.lines ?? [];
  for (const [i, line] of lines.entries()) {
    const name = `line-${i + 1}.wav`;
    const spoken = String(line.say ?? line.text).split(/\s+/).filter(Boolean);
    writeFileSync(join(out, name), wav(1, [...spoken.join(' ')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 0x7fff));
    const words = request.timestamps === 'none' ? undefined : spoken.map((text, k) => ({ text, start: (k / spoken.length).toFixed(2) * 1, end: ((k + 1) / spoken.length).toFixed(2) * 1 }));
    files.push({ path: name, mime: 'audio/wav', n: i + 1, ...(words ? { words } : {}) });
    say({ progress: { done: i + 1, total: lines.length } });
  }
  const model = mode === 'echo-result' ? `TTS ${process.env.OPEN_ARTIFACTS_MEDIA_KEY}` : 'fixture-tts';
  say({ result: { files, model, voice: request.voice ?? 'v1' } });
} else if (request.kind === 'transcript') {
  const audio = (message.inputs ?? []).find((i) => i.name === request.audio);
  const bytes = audio ? readFileSync(audio.path).length : 0;
  say({
    result: {
      text: `A fixture transcript of ${bytes} bytes.`,
      language: 'en',
      ...(settings.segments === false ? {} : { segments: [{ start: 0, end: 1, text: `A fixture transcript of ${bytes} bytes.`, words: [{ text: 'A', start: 0, end: 0.1 }] }] }),
      model: 'fixture-asr',
    },
  });
} else if (request.kind === 'image') {
  const count = request.count ?? 1;
  const [w, h] = request.size ? [request.size.w, request.size.h] : request.aspect === '16:9' ? [160, 90] : [64, 64];
  // The grey follows the prompt, so a picture asked for again with other words is another file.
  const shade = 0x40 + ([...String(request.prompt ?? '')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 0x80);
  const files = [];
  for (let i = 0; i < count; i++) {
    const wrongExtension = settings.fixture === 'misnamed-png';
    const name = `image-${i + 1}.${wrongExtension ? 'jpg' : 'png'}`;
    writeFileSync(join(out, name), png(w, h, shade));
    files.push({ path: name, mime: wrongExtension ? 'image/jpeg' : 'image/png' });
  }
  say({ result: { files, model: 'fixture-image', revisedPrompt: `${request.prompt} (as drawn)`, references: (request.references ?? []).length } });
} else if (request.kind === 'music' || request.kind === 'sfx') {
  const count = request.count ?? 1;
  // Short, so the tests stay quick: the length asked for, at most 3 s.
  const seconds = Math.min(3, request.seconds ?? (request.kind === 'music' ? 2 : 0.5));
  const files = [];
  for (let i = 0; i < count; i++) {
    const name = `${request.kind}-${i + 1}.wav`;
    writeFileSync(join(out, name), wav(seconds, (markOf(request.prompt) + i) % 0x7fff));
    files.push({ path: name, mime: 'audio/wav', n: i + 1 });
    say({ progress: { done: i + 1, total: count } });
  }
  say({ result: { files, model: request.kind === 'music' ? 'fixture-music' : 'fixture-sfx' } });
} else if (request.kind === 'video') {
  const [w, h] = request.size ? [request.size.w, request.size.h] : request.aspect === '9:16' ? [36, 64] : request.aspect === '1:1' ? [48, 48] : [64, 36];
  const seconds = Math.min(4, Math.max(1, Math.round(request.seconds ?? 2)));
  say({ progress: { done: 0, note: 'queued' } });
  const from = request.firstFrame ? ` (from ${request.firstFrame})` : '';
  writeFileSync(join(out, 'video-1.mp4'), mp4(w, h, seconds, request.audio !== false || settings.silent === false, markOf(request.prompt)));
  say({ progress: { done: 1, total: 1 } });
  say({ result: { files: [{ path: 'video-1.mp4', mime: 'video/mp4' }], model: 'fixture-video', revisedPrompt: `${request.prompt}${from}` } });
} else {
  say({ error: { code: 'invalid_request', message: `unknown kind ${request.kind}` } });
  process.exit(1);
}

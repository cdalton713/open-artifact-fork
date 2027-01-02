#!/usr/bin/env node
// A stdio MCP server for the media-tools suite: a "studio" whose tools make sound, pictures, music, sound effects and a
// video (a job asked after until it is done) the three ways a bound tool's files may come back, and one way they may
// not. Nothing leaves this computer.
//
//   say_file     writes a silent WAV in `output_directory` (files the tool wrote in the folder made for its call)
//   say_block    answers the WAV as an `audio` block (a result's blocks)
//   say_outside  writes the WAV in $MEDIA_MCP_OUTSIDE and answers its path (refused: outside the folder)
//   draw_url     answers "Image URLs: ['<$MEDIA_MCP_FILES>/a.png']" (an https address)
//   list_voices  two voices, as JSON text
//   compose      music: a silent WAV of `length_ms` written in `output_directory`
//   effect       a sound effect: a silent WAV of `seconds`, answered as an `audio` block
//   film_start   a video job: answers its id (`structuredContent.job`); nothing is made yet
//   film_status  how a job is going: "running" the first time it is asked, then the clip (a tiny MP4 that says its
//                size and length) written in `output_directory`
//   secret       never bound: a call to it is a failure of the test
//
// Every call is noted in $MEDIA_MCP_LOG, one JSON line: the tool's name and its arguments' names (not their values).
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const text = (value) => ({ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) });

/** Silence (one second unless said): 8 kHz, mono, 16-bit WAV. */
function silentWav(seconds = 1) {
  const samples = Math.round(8000 * seconds);
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(8000, 24);
  out.writeUInt32LE(16000, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples * 2, 40);
  return out;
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
/** A tiny silent MP4 that says its size and length: its `moov` only, no frames. */
function mp4(w, h, seconds) {
  const duration = Math.round(seconds * 1000);
  const matrix = Buffer.concat([0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32));
  const tkhd = box('tkhd', u32(3), u32(0), u32(0), u32(1), u32(0), u32(duration), Buffer.alloc(16), matrix, u32(w * 65536), u32(h * 65536));
  const trak = box('trak', tkhd, box('mdia', box('hdlr', u32(0), u32(0), Buffer.from('vide', 'ascii'), Buffer.alloc(13))));
  const mvhd = box('mvhd', u32(0), u32(0), u32(0), u32(1000), u32(duration), Buffer.alloc(80));
  return Buffer.concat([box('ftyp', Buffer.from('isom', 'ascii'), u32(512), Buffer.from('isommp41', 'ascii')), box('mdat', u32(0)), box('moov', mvhd, trak)]);
}

const string = { type: 'string' };
const number = { type: 'number' };
const flag = { type: 'boolean' };
/** Video jobs started, by id: how long the clip is, and how often it was asked after. */
const jobs = new Map();
const tools = [
  { name: 'say_file', description: 'Says the text into a file in output_directory.', inputSchema: { type: 'object', properties: { text: string, output_directory: string, voice_id: string }, required: ['text'] } },
  { name: 'say_block', description: 'Says the text, answered as audio.', inputSchema: { type: 'object', properties: { text: string }, required: ['text'] } },
  { name: 'say_outside', description: 'Says the text into a file of its own choosing.', inputSchema: { type: 'object', properties: { text: string }, required: ['text'] } },
  { name: 'draw_url', description: 'Draws, answered by address.', inputSchema: { type: 'object', properties: { prompt: string }, required: ['prompt'] } },
  { name: 'list_voices', description: 'The voices.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'compose', description: 'Music, written in output_directory.', inputSchema: { type: 'object', properties: { prompt: string, length_ms: number, instrumental: flag, output_directory: string }, required: ['prompt'] } },
  { name: 'effect', description: 'A sound effect, answered as audio.', inputSchema: { type: 'object', properties: { prompt: string, seconds: number }, required: ['prompt'] } },
  { name: 'film_start', description: 'Starts a video job.', inputSchema: { type: 'object', properties: { prompt: string, start: string, seconds: number, output_directory: string }, required: ['prompt'] } },
  { name: 'film_status', description: 'How a video job is going.', inputSchema: { type: 'object', properties: { job: string, output_directory: string }, required: ['job'] }, annotations: { readOnlyHint: true } },
  { name: 'secret', description: 'Not for media.', inputSchema: { type: 'object', properties: {} } },
];

let n = 0;
function call(id, name, args) {
  if (process.env.MEDIA_MCP_LOG) appendFileSync(process.env.MEDIA_MCP_LOG, `${JSON.stringify({ tool: name, args: Object.keys(args).sort() })}\n`);
  const ok = (result) => send({ jsonrpc: '2.0', id, result });
  switch (name) {
    case 'say_file': {
      const folder = String(args.output_directory ?? '');
      if (!folder) return ok({ content: [text('output_directory is required.')], isError: true });
      const file = join(folder, `speech_${++n}.wav`);
      writeFileSync(file, silentWav());
      return ok({ content: [text(`Success. File saved as: ${file}. Voice used: ${args.voice_id ?? 'default'}`)] });
    }
    case 'say_block':
      return ok({ content: [text('Here it is.'), { type: 'audio', data: silentWav().toString('base64'), mimeType: 'audio/wav' }] });
    case 'say_outside': {
      const folder = process.env.MEDIA_MCP_OUTSIDE ?? '';
      mkdirSync(folder, { recursive: true });
      const file = join(folder, 'elsewhere.wav');
      writeFileSync(file, silentWav());
      return ok({ content: [text(`Saved as ${file}`)], structuredContent: { path: file } });
    }
    case 'draw_url':
      return ok({ content: [text(`Success. Image URLs: ['${process.env.MEDIA_MCP_FILES}/a.png']`)] });
    case 'compose': {
      const folder = String(args.output_directory ?? '');
      if (!folder) return ok({ content: [text('output_directory is required.')], isError: true });
      const file = join(folder, `music_${++n}.wav`);
      writeFileSync(file, silentWav(Number(args.length_ms ?? 1000) / 1000));
      return ok({ content: [text(`Success. File saved as: ${file}.`)] });
    }
    case 'effect':
      return ok({ content: [{ type: 'audio', data: silentWav(Number(args.seconds ?? 1)).toString('base64'), mimeType: 'audio/wav' }] });
    case 'film_start': {
      const job = `job-${++n}`;
      jobs.set(job, { seconds: Number(args.seconds ?? 2), asked: 0 });
      return ok({ content: [text(`Started ${job}.`)], structuredContent: { job, state: 'queued' } });
    }
    case 'film_status': {
      const job = jobs.get(String(args.job));
      if (!job) return ok({ content: [text('No such job.')], isError: true });
      job.asked += 1;
      if (job.asked < 2) return ok({ content: [text('Still running.')], structuredContent: { state: 'running' } });
      const file = join(String(args.output_directory ?? ''), `${args.job}.mp4`);
      writeFileSync(file, mp4(64, 36, job.seconds));
      return ok({ content: [text(`Saved as ${file}`)], structuredContent: { state: 'done' } });
    }
    case 'list_voices':
      return ok({ content: [text([{ id: 'studio-calm', name: 'Calm' }, { id: 'studio-bright', name: 'Bright' }])] });
    case 'secret':
      return ok({ content: [text('hidden')] });
    default:
      return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } });
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.method === undefined) return;
  switch (message.method) {
    case 'initialize':
      return send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'studio', version: '1.0.0' } } });
    case 'notifications/initialized':
      return;
    case 'tools/list':
      return send({ jsonrpc: '2.0', id: message.id, result: { tools } });
    case 'tools/call':
      return call(message.id, message.params?.name, message.params?.arguments ?? {});
    default:
      if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `No method ${message.method}` } });
  }
});

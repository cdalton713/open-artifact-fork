/**
 * What the tests share: a fake vendor on 127.0.0.1 (no request ever leaves this computer), the real command run as a
 * child process with a minimal environment (never this computer's own vendor keys), and a few files.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MediaCommandInput, MediaKind, MediaSourceSettings } from '@openartifactsai/protocol';
import { pcmToWav } from '../src/index.ts';

/** A made-up key: tests look for it, and for pieces of it, in everything the command writes. */
export const KEY = 'sk-test-QWERTYUIOPASDFGHJKL0987';
export const BIN = fileURLToPath(new URL('../src/bin.ts', import.meta.url));

const made: string[] = [];
process.on('exit', () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A folder removed when the test process ends. */
export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `oa-media-${prefix}-`));
  made.push(dir);
  return dir;
}

const home = tempDir('home');

// ---- the fake vendor ------------------------------------------------------------------------------------------------

export interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface Reply {
  status?: number;
  headers?: Record<string, string>;
  /** An object is sent as JSON. */
  body?: string | Uint8Array | object;
}

export interface FakeVendor {
  /** `http://127.0.0.1:<port>`. */
  url: string;
  seen: SeenRequest[];
  /** Sets how it answers (and forgets what it saw). */
  answer(handler: (request: SeenRequest) => Reply | Promise<Reply>): void;
  /** Sets how its WebSocket side (the Realtime API) answers, and forgets what it saw. */
  realtime(handler: RealtimeHandler): void;
  /** The WebSocket connections asked for, and every event the clients sent, in order. */
  sockets: { url: string; headers: IncomingHttpHeaders; events: Record<string, any>[]; closed: boolean }[];
  close(): Promise<void>;
}

/**
 * How the fake Realtime API answers: `status` refuses the handshake with that HTTP status; otherwise `session.created`
 * is sent on connecting, and `event` is called with each client event and a `send` for server events.
 */
export interface RealtimeHandler {
  status?: number;
  event?(event: Record<string, any>, send: (event: Record<string, unknown>) => void): void;
}

/** A server's text frame (unmasked). */
function frameOf(text: string): Buffer {
  const data = Buffer.from(text, 'utf8');
  if (data.length < 126) return Buffer.concat([Buffer.from([0x81, data.length]), data]);
  if (data.length < 65536) return Buffer.concat([Buffer.from([0x81, 126, data.length >> 8, data.length & 255]), data]);
  const head = Buffer.alloc(10);
  head[0] = 0x81;
  head[1] = 127;
  head.writeBigUInt64BE(BigInt(data.length), 2);
  return Buffer.concat([head, data]);
}

/** Reads a client's (masked) frames from `socket`: text to `message`, close and ping answered. */
function readFrames(socket: Socket, message: (text: string) => void, closed: () => void): void {
  let buffer = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 2) return;
      const opcode = buffer[0]! & 0x0f;
      let length = buffer[1]! & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        at = 10;
      }
      if (buffer.length < at + 4 + length) return;
      const mask = buffer.subarray(at, at + 4);
      const data = Buffer.from(buffer.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < data.length; i++) data[i]! ^= mask[i % 4]!;
      buffer = buffer.subarray(at + 4 + length);
      if (opcode === 1) message(data.toString('utf8'));
      else if (opcode === 8) {
        closed();
        socket.end(Buffer.from([0x88, 0]));
        return;
      } else if (opcode === 9) socket.write(Buffer.concat([Buffer.from([0x8a, data.length]), data]));
    }
  });
  socket.on('close', closed);
}

export async function startVendor(): Promise<FakeVendor> {
  let handler: (request: SeenRequest) => Reply | Promise<Reply> = () => ({ status: 404, body: { error: { message: 'no handler' } } });
  const seen: SeenRequest[] = [];
  let realtime: RealtimeHandler = { status: 404 };
  const sockets: FakeVendor['sockets'] = [];
  const upgraded = new Set<Socket>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const request: SeenRequest = { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks) };
      seen.push(request);
      Promise.resolve(handler(request)).then(
        (reply) => {
          const body = reply.body;
          const isJson = body !== undefined && typeof body === 'object' && !(body instanceof Uint8Array);
          res.writeHead(reply.status ?? 200, { ...(isJson ? { 'content-type': 'application/json' } : {}), ...reply.headers });
          res.end(isJson ? JSON.stringify(body) : (body as string | Uint8Array | undefined));
        },
        (error: unknown) => {
          res.writeHead(500);
          res.end(String(error));
        },
      );
    });
  });
  server.on('upgrade', (req, socket: Socket) => {
    const handler = realtime;
    const record: FakeVendor['sockets'][number] = { url: req.url ?? '/', headers: req.headers, events: [], closed: false };
    sockets.push(record);
    upgraded.add(socket);
    socket.on('close', () => upgraded.delete(socket));
    if (handler.status) {
      socket.end(`HTTP/1.1 ${handler.status} Refused\r\ncontent-type: application/json\r\n\r\n{"error":{"message":"refused"}}`);
      return;
    }
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (event: Record<string, unknown>): void => void (socket.writable && socket.write(frameOf(JSON.stringify(event))));
    readFrames(
      socket,
      (text) => {
        const event = JSON.parse(text) as Record<string, any>;
        record.events.push(event);
        handler.event?.(event, send);
      },
      () => (record.closed = true),
    );
    send({ type: 'session.created', session: {} });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    seen,
    answer(next) {
      handler = next;
      seen.length = 0;
    },
    sockets,
    realtime(next) {
      realtime = next;
      sockets.length = 0;
    },
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        for (const socket of upgraded) socket.destroy();
        server.close(() => done());
      }),
  };
}

/** A request's JSON body. */
export const jsonOf = (request: SeenRequest): Record<string, unknown> => JSON.parse(request.body.toString('utf8')) as Record<string, unknown>;

/** A multipart request's form. */
export async function formOf(request: SeenRequest): Promise<FormData> {
  return new Response(new Uint8Array(request.body), { headers: { 'content-type': String(request.headers['content-type']) } }).formData();
}

// ---- running the command --------------------------------------------------------------------------------------------

export interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Standard output's lines, parsed. */
  lines: Record<string, unknown>[];
}

/**
 * Runs `bin.ts <command>` with `stdin`, in a minimal environment: PATH, a temporary HOME and cache, the test key
 * (`env` adds to it; a value of undefined takes one out).
 */
export function runBin(command: string, stdin: string | undefined, env: Record<string, string | undefined> = {}): Promise<Ran> {
  return startBin(command, stdin, env).done;
}

/** A command started: its process, each line of standard output as it comes (`onLine`), and its end. */
export interface Started {
  child: ReturnType<typeof spawn>;
  done: Promise<Ran>;
}

/** Starts `bin.ts <command>` as {@link runBin} does; `onLine` gets each line of standard output, parsed, as it comes. */
export function startBin(command: string, stdin: string | undefined, env: Record<string, string | undefined> = {}, onLine?: (line: Record<string, unknown>) => void): Started {
  const base: Record<string, string | undefined> = {
    PATH: process.env.PATH,
    HOME: home,
    USERPROFILE: home,
    XDG_CACHE_HOME: join(home, 'cache'),
    OPEN_ARTIFACTS_MEDIA_KEY: KEY,
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP } : {}),
  };
  const merged = { ...base, ...env };
  const childEnv: Record<string, string> = {};
  for (const [name, value] of Object.entries(merged)) if (value !== undefined) childEnv[name] = value;
  const child = spawn(process.execPath, [BIN, command], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const done = new Promise<Ran>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let pending = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      if (!onLine) return;
      pending += chunk;
      const complete = pending.split('\n');
      pending = complete.pop() ?? '';
      for (const line of complete) if (line.trim()) onLine(JSON.parse(line) as Record<string, unknown>);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const guard = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(guard);
      const lines = stdout
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      resolve({ code, stdout, stderr, lines });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin ?? '');
  });
  return { child, done };
}

/** A `run` request. */
export function commandRequest(
  kind: MediaKind,
  request: Record<string, unknown>,
  config: MediaSourceSettings,
  extra: { inputs?: MediaCommandInput[]; options?: Record<string, unknown>; outDir?: string } = {},
): { v: 1; kind: MediaKind; request: Record<string, unknown>; options: Record<string, unknown>; inputs: MediaCommandInput[]; outDir: string; config: MediaSourceSettings } {
  return { v: 1, kind, request: { kind, ...request }, options: extra.options ?? {}, inputs: extra.inputs ?? [], outDir: extra.outDir ?? tempDir('out'), config };
}

/** Runs one request. */
export const run = (request: unknown, env?: Record<string, string | undefined>): Promise<Ran> => runBin('run', JSON.stringify(request), env);

/** Starts one request; `onLine` gets its lines as they come. */
export const start = (request: unknown, env?: Record<string, string | undefined>, onLine?: (line: Record<string, unknown>) => void): Started =>
  startBin('run', JSON.stringify(request), env, onLine);

/** The last line, which is the answer. */
export const last = (ran: Ran): Record<string, unknown> => ran.lines[ran.lines.length - 1]!;
export const resultOf = (ran: Ran): Record<string, any> => last(ran).result as Record<string, any>;
export const errorOf = (ran: Ran): { code: string; message: string } => last(ran).error as { code: string; message: string };

// ---- files ----------------------------------------------------------------------------------------------------------

/** A short WAV of silence. */
export function smallWav(samples = 2400, rate = 24000): Uint8Array {
  return pcmToWav(new Uint8Array(samples * 2), rate);
}

/** The start of an MP4 file (an `ftyp` box), enough for its type to be told. */
export const MP4 = new Uint8Array([0, 0, 0, 0x18, ...Buffer.from('ftypisom'), 0, 0, 2, 0, ...Buffer.from('isomiso2'), 1, 2, 3, 4]);

/** The start of an MP3 file with an ID3 tag, and one with a bare frame sync. */
export const MP3_ID3 = new Uint8Array([...Buffer.from('ID3'), 4, 0, 0, 0, 0, 0, 0, 0xff, 0xfb, 0x90, 0x64]);
export const MP3_FRAME = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]);

/** Settings that make long runs quick: polls every 20 ms, a heartbeat every 50 ms. */
export const QUICK = { OPEN_ARTIFACTS_MEDIA_POLL_MS: '20', OPEN_ARTIFACTS_MEDIA_HEARTBEAT_MS: '50' };

/** Waits `ms`. */
export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The smallest PNG (one transparent pixel). */
export const PNG = new Uint8Array(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==', 'base64'),
);

/** Writes a file in a new temporary folder; its path. */
export function inputFile(name: string, bytes: Uint8Array): string {
  const path = join(tempDir('in'), name);
  writeFileSync(path, bytes);
  return path;
}

/** Whether a text holds the test key, or a piece of 6 or more characters from its start or end. */
export function holdsKey(text: string): boolean {
  for (let n = KEY.length; n >= 6; n--) if (text.includes(KEY.slice(0, n)) || text.includes(KEY.slice(KEY.length - n))) return true;
  return false;
}

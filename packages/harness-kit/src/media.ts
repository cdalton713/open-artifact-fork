/**
 * The `media` option of `createHarness`: the app makes speech, transcripts, pictures, music, sound effects or video for artifacts with its own
 * models (feature `media.create`). The daemon keeps the person's choice of source, the limits, the usage and storing
 * the files in the artifact; `run` only makes what one call asks for.
 *
 * Files cross by path when the adapter runs on the daemon's computer (it can write in the call's folder), and by the
 * daemon's one-time addresses otherwise: this module reads the inputs and hands the files over either way, so `run`
 * always gets readable paths and writes into an `outDir` of its own.
 */

import { accessSync, constants, copyFileSync, createWriteStream, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  MEDIA_FILE_NAME,
  MEDIA_KINDS,
  MEDIA_REFUSAL_CODES,
  OpenArtifactsError,
  type AdapterMediaCaps,
  type HarnessMediaCreateParams,
  type HarnessMediaCreateResult,
  type ImageRequest,
  type MediaCommandFile,
  type MediaCommandResult,
  type MediaImageCaps,
  type MediaKind,
  type MediaSpeechCaps,
  type MediaTranscriptCaps,
  type MediaMusicCaps,
  type MediaSfxCaps,
  type MediaVideoCaps,
  type MusicRequest,
  type SfxRequest,
  type SpeechRequest,
  type TranscriptRequest,
  type VideoRequest,
} from '@openartifactsai/protocol';
import { NO_REPLY } from './client.ts';

/** A file a call hands `run`: readable at `path` on this computer. */
export interface MediaRunInput {
  /** `audio` (the recording to transcribe), `reference-1`, … (pictures to follow or change), `first-frame` (the picture a video starts on). */
  name: string;
  mime: string;
  path: string;
}

/** The second argument of a kind's `run`. */
export interface MediaRunContext {
  /** The files the request names, by the names the request uses for them (`request.audio`, `request.references`). */
  inputs: MediaRunInput[];
  /** An empty folder for the files `run` makes (a file elsewhere is copied in). */
  outDir: string;
  /** The request's options for this app (`options["harness:<name>"]` or `options["<name>"]`). */
  options: Record<string, unknown>;
  artifactId: string;
  /** The artifact's title. */
  artifact: string;
  /** The session that owns the artifact, when it is one of this app's. */
  session?: string;
  workspace?: string;
  /** Says how far the call is (`media.progress`); dropped once it ended or was cancelled. */
  onProgress(done: number, total?: number, note?: string): void;
  /** Aborts when the daemon cancels the call (`media.cancel`) or the connection drops: stop, and spend no more. */
  signal: AbortSignal;
}

/**
 * What a kind's `run` resolves with: a command source's result. Each file's `path` is absolute, or relative to
 * `outDir`; speech says each clip's line (`n`, from 1) and may give word times; music and sound effects number their clips (`n`).
 */
export type MediaRunResult = MediaCommandResult;

/** One kind the app makes: what `hello` declares of it, and how it is made. */
export interface MediaKindOptions<Request, Caps> {
  caps: Caps;
  /**
   * Makes what one call asks for. Throw an error whose `code` is one of {@link MEDIA_REFUSAL_CODES} to refuse for that
   * reason (`unsupported`: it cannot do something the request requires; `session_expired`: the app's own sign-in was
   * rejected); any other throw is a failed call. Several calls may run at once.
   */
  run(request: Request, context: MediaRunContext): Promise<MediaRunResult>;
}

/** The `media` option of `createHarness`: the kinds the app makes. */
export interface MediaOptions {
  speech?: MediaKindOptions<SpeechRequest, MediaSpeechCaps>;
  transcript?: MediaKindOptions<TranscriptRequest, MediaTranscriptCaps>;
  image?: MediaKindOptions<ImageRequest, MediaImageCaps>;
  music?: MediaKindOptions<MusicRequest, MediaMusicCaps>;
  sfx?: MediaKindOptions<SfxRequest, MediaSfxCaps>;
  /** A video call may run up to 30 minutes (`MEDIA_VIDEO_RUN_TIMEOUT_MS`): report progress as it goes. */
  video?: MediaKindOptions<VideoRequest, MediaVideoCaps>;
  /** It keeps what it is given on this computer (`false`); default `true`, it sends it to a service. */
  remote?: boolean;
}

/** `caps.media` of a {@link MediaOptions}; undefined when it makes no kind. */
export function mediaCapsOf(options: MediaOptions | undefined): AdapterMediaCaps | undefined {
  if (!options) return undefined;
  const caps: AdapterMediaCaps = {};
  for (const kind of MEDIA_KINDS) {
    const given = options[kind];
    if (given && typeof given.run === 'function') (caps as Record<string, unknown>)[kind] = { ...(given.caps ?? {}) };
  }
  if (!Object.keys(caps).length) return undefined;
  if (options.remote === false) caps.remote = false;
  return caps;
}

/** Whether this process can write in `dir` (the daemon's folder for the call: then both are on one computer). */
function writable(dir: string | undefined): dir is string {
  if (!dir || !isAbsolute(dir)) return false;
  try {
    if (!statSync(dir).isDirectory()) return false;
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** Whether this process can read `path`. */
function readable(path: string | undefined): path is string {
  if (!path || !isAbsolute(path)) return false;
  try {
    accessSync(path, constants.R_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** A file name the daemon takes for a file made as `path`, not yet in `taken`. */
function nameFor(path: string, taken: Set<string>, n: number): string {
  let base = basename(path).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '');
  if (!MEDIA_FILE_NAME.test(base)) base = `file-${n}`;
  let name = base;
  for (let i = 2; taken.has(name); i++) name = base.replace(/(\.[^.]*)?$/, (ext) => `-${i}${ext}`);
  taken.add(name);
  return name;
}

/** The calls running now, their handler, and how to stop them. */
export function mediaMaker(options: MediaOptions, notify: (method: 'media.progress', params: { id: string; done: number; total?: number; note?: string }) => void, log: (line: string) => void) {
  const calls = new Map<string, AbortController>();

  const cancel = (id: string, why: string): void => {
    const controller = calls.get(id);
    if (!controller || controller.signal.aborted) return;
    log(`open-artifacts media ${id}: ${why}`);
    controller.abort();
  };

  const create = async (params: HarnessMediaCreateParams): Promise<HarnessMediaCreateResult | typeof NO_REPLY> => {
    const id = params?.id;
    if (typeof id !== 'string' || !id) throw new OpenArtifactsError('invalid_argument', 'media.create: id is required.');
    const kind = params.kind as MediaKind;
    const maker = (MEDIA_KINDS as readonly string[]).includes(kind) ? options[kind] : undefined;
    if (!maker) throw new OpenArtifactsError('unsupported', `media.create: this app makes no ${String(kind)}.`);
    if (calls.has(id)) throw new OpenArtifactsError('invalid_argument', `media.create: call ${id} is already running.`);
    const controller = new AbortController();
    calls.set(id, controller);
    const put = params.put ?? {};
    // Same computer: the daemon's folder itself. Elsewhere: a folder of our own, its files put afterwards.
    const local = writable(put.dir);
    let own: string | null = null;
    const ownDir = (): string => (own ??= realpathSync(mkdtempSync(join(tmpdir(), 'open-artifacts-media-'))));
    let open = true;
    try {
      if (!local && !put.url) throw new OpenArtifactsError('invalid_argument', 'media.create: put has neither a folder this app can write in nor an address.');
      const out = local ? put.dir! : realpathSync(mkdtempSync(join(ownDir(), 'out-')));
      const inputs: MediaRunInput[] = [];
      for (const input of Array.isArray(params.inputs) ? params.inputs : []) {
        if (!input || typeof input.name !== 'string') continue;
        if (readable(input.path)) {
          inputs.push({ name: input.name, mime: input.mime, path: input.path });
          continue;
        }
        if (typeof input.url !== 'string') throw new OpenArtifactsError('invalid_argument', `media.create: the input ${input.name} can be neither read nor fetched.`);
        const response = await fetch(input.url, { signal: controller.signal });
        if (!response.ok || !response.body) throw new OpenArtifactsError('unavailable', `media.create: the input ${input.name} could not be fetched (HTTP ${response.status}).`);
        const path = join(ownDir(), `input-${inputs.length + 1}-${input.name.replace(/[^A-Za-z0-9._-]/g, '-')}`);
        await pipeline(Readable.fromWeb(response.body as never), createWriteStream(path));
        inputs.push({ name: input.name, mime: input.mime, path });
      }
      const context: MediaRunContext = {
        inputs,
        outDir: out,
        options: params.options && typeof params.options === 'object' ? params.options : {},
        artifactId: params.artifactId,
        artifact: params.artifact ?? '',
        ...(params.session ? { session: params.session } : {}),
        ...(params.workspace ? { workspace: params.workspace } : {}),
        onProgress: (done, total, note) => {
          if (!open || controller.signal.aborted || typeof done !== 'number' || !Number.isFinite(done)) return;
          notify('media.progress', { id, done, ...(typeof total === 'number' && Number.isFinite(total) ? { total } : {}), ...(typeof note === 'string' && note ? { note } : {}) });
        },
        signal: controller.signal,
      };
      const result = await (maker.run as (request: unknown, context: MediaRunContext) => Promise<MediaRunResult>)(params.request, context);
      if (controller.signal.aborted) return NO_REPLY;
      if (!result || typeof result !== 'object') throw new OpenArtifactsError('error', 'media.create: run resolved without a result.');
      const taken = new Set<string>();
      const files: MediaCommandFile[] = [];
      for (const [i, file] of (Array.isArray(result.files) ? result.files : []).entries()) {
        if (!file || typeof file.path !== 'string' || !file.path) throw new OpenArtifactsError('error', 'media.create: a file without a path.');
        const path = resolve(out, file.path);
        if (!existsSync(path)) throw new OpenArtifactsError('error', `media.create: run answered ${file.path}, which it did not write.`);
        let handed: string;
        if (local) {
          // In the daemon's folder already, or copied in.
          const rel = relative(out, path);
          if (rel && !rel.startsWith('..') && !isAbsolute(rel)) handed = rel;
          else {
            handed = nameFor(path, taken, i + 1);
            copyFileSync(path, join(out, handed));
          }
        } else {
          handed = nameFor(path, taken, i + 1);
          const response = await fetch(`${put.url}/${encodeURIComponent(handed)}`, { method: 'PUT', body: readFileSync(path), signal: controller.signal });
          if (!response.ok) throw new OpenArtifactsError('unavailable', `media.create: the daemon did not take ${handed} (HTTP ${response.status}).`);
        }
        files.push({ ...file, path: handed });
      }
      if (controller.signal.aborted) return NO_REPLY;
      return { ...result, ...(files.length || Array.isArray(result.files) ? { files } : {}) };
    } catch (error) {
      if (controller.signal.aborted) return NO_REPLY;
      const e = error as { code?: unknown; message?: unknown } | null;
      const message = typeof e?.message === 'string' && e.message ? e.message : String(error);
      log(`open-artifacts media ${id}: ${message}`);
      const code = typeof e?.code === 'string' && (MEDIA_REFUSAL_CODES as readonly string[]).includes(e.code) ? e.code : 'error';
      throw new OpenArtifactsError(code, message);
    } finally {
      open = false;
      calls.delete(id);
      if (own) rmSync(own, { recursive: true, force: true });
    }
  };

  return {
    handlers: { 'media.create': create },
    /** `media.cancel` from the daemon. */
    onCancel: (params: unknown): void => {
      const id = (params as { id?: unknown } | null)?.id;
      if (typeof id === 'string') cancel(id, 'The daemon cancelled the call.');
    },
    /** The connection dropped: no answer could reach the daemon. */
    cancelAll: (why: string): void => {
      for (const id of [...calls.keys()]) cancel(id, why);
    },
  };
}

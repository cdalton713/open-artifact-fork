/**
 * A media source made of one tool of a connector (`tool: {server, name}` in `models.json`; the mapping in
 * `@openartifactsai/protocol`'s media-tools.ts): what it can do, why it cannot answer now, and one call.
 *
 * A call goes through the media gateway as any source's does (the limits, the queue, the page's consent, the usage
 * record, the stored uploads and their provenance); this file only turns the request into the tool's arguments, calls
 * the tool (once a line for speech), and leaves the files it made in the call's run folder as a command source leaves
 * them, with a `MediaCommandResult` naming them. Files come from three places only: the result's `audio`, `image` and
 * `resource` blocks, files the tool wrote in the folder made for its call (`{outDir}`, every path checked to be inside
 * it once links are followed), and `https` addresses (tool-fetch.ts). Only the bound tool is called, the tool that
 * lists voices when the mapping names one, and the tool asked how a long job is going when it names one
 * (tool-wait.ts). Music and sound effects are asked for in as many calls as the mapping's `perCall` needs, a clip that
 * fails leaving the others. Neither the arguments nor the tool's answers are logged or recorded.
 */

import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  hostServerName,
  MEDIA_KINDS,
  MEDIA_MAX_CLIPS,
  MEDIA_TOOL_CALL_MAX_MS,
  MEDIA_TOOL_FETCH_MAX_BYTES,
  MEDIA_TOOL_LENT_CALL_MAX_MS,
  mediaExtension,
  mediaToolArgs,
  mediaToolLentSlowKinds,
  mediaToolPick,
  mediaToolResolve,
  mediaToolStrings,
  mediaToolTexts,
  mediaToolUrlsIn,
  mediaToolUses,
  mediaToolVoicesOf,
  mediaTypeOf,
  type MediaCommandFile,
  type MediaCommandInput,
  type MediaCommandResult,
  type MediaKind,
  type MediaKindSettings,
  type MediaRequest,
  type MediaSecondsRange,
  type MediaSourceConfig,
  type MediaSourceDescription,
  type MediaToolKindMap,
  type MediaToolOrigin,
  type MediaToolResolved,
  type MediaToolResultLike,
  type MediaToolServerView,
  type MediaVoice,
  type TranscriptSegment,
} from '@openartifactsai/protocol';
import { connectorsFile, parseConnectors } from '@openartifactsai/server-sdk/connectors';
import { MediaFailure } from './command.ts';
import { fetchToolFile, MediaFetchRefused, type MediaFetchOptions } from './tool-fetch.ts';
import { waitForJob } from './tool-wait.ts';

/** The artifact a call is for: a lent server is looked for in its owner's app first. */
export interface MediaToolArtifact {
  id: string;
  ownerHarness?: string | null;
}

/** The connectors, as a tool source reaches them (the daemon's `PageMcpService`). */
export interface MediaToolHost {
  /** A known problem without starting anything. Settings can display the last known status until a fresh lookup. */
  problem(server: string, mode?: 'status'): string | null;
  /** A server's tools (a lent server's from the app that lends it). Throws when it has none to give. */
  tools(server: string, artifact?: MediaToolArtifact): Promise<{ tools: Array<{ name: string; description?: string }>; lender?: string }>;
  /** One call of a bound tool: no question, no confirmation; counted for the artifact as a connector's calls are. */
  call(server: string, tool: string, args: Record<string, unknown>, options: { artifact?: MediaToolArtifact; signal: AbortSignal; timeoutMs: number }): Promise<MediaToolResultLike>;
  /** Every server a source can bind, with its tools. */
  servers(only?: string): Promise<MediaToolServerView[]>;
}

/** How long listing voices may take, ms. */
const VOICES_TIMEOUT_MS = 30_000;
/** How long one call of the tool may take at most, ms (the connectors' own limit). */
const CALL_MAX_MS = MEDIA_TOOL_CALL_MAX_MS;

/** A length of time in words: `10 minutes`, `90 seconds`. */
export function durationWords(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} minute${ms === 60_000 ? '' : 's'}`;
  const seconds = ms / 1000;
  return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} second${seconds === 1 ? '' : 's'}`;
}

/** What one request of a kind is, in a sentence ("the time this … may take"). */
const KIND_WORDS: Record<string, string> = { speech: 'line of speech', transcript: 'transcript', image: 'picture', music: 'music', sfx: 'sound effect', video: 'video' };

/** Said whenever a call is given up for its time: the service may have gone on with it. */
const MAY_HAVE_MADE = 'The service may already have made it, and charged for it.';

/**
 * Why a binding to a server an agent app lends may not finish some of its kinds: one call of that server is waited for
 * {@link MEDIA_TOOL_LENT_CALL_MAX_MS} at most, and a piece of music or a video made in one call may take longer.
 * Empty when it is not lent, or makes none of them in one call. Lists, `media add` and the doctor say it.
 */
export function toolSourceLentLimit(config: Pick<MediaSourceConfig, 'tool' | 'preset' | 'map' | 'kinds'>, kind?: string): string {
  if (!config.tool || hostServerName(config.tool.server) === null) return '';
  const resolved = mediaToolResolve({ ...config, kinds: config.kinds });
  if ('problem' in resolved) return '';
  const slow = mediaToolLentSlowKinds(kind ? config.kinds.filter((k) => k === kind) : config.kinds, resolved.map);
  if (!slow.length) return '';
  return `an agent app waits at most ${durationWords(MEDIA_TOOL_LENT_CALL_MAX_MS)} for one call of a server it lends, so ${slow.map((k) => KIND_WORDS[k] ?? k).join(' or ')} that takes longer fails there (the service may still make it and charge for it); a connector of connectors.json is waited for up to ${durationWords(CALL_MAX_MS)} a call`;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** The mapping a source uses, or a failure saying why it has none. */
export function toolMapOf(config: MediaSourceConfig): MediaToolResolved {
  const resolved = mediaToolResolve({ ...config, kinds: config.kinds });
  if ('problem' in resolved) throw new MediaFailure('upstream_error', resolved.problem, { fix: 'Ask the person to fix the source in Settings → Models.' });
  return resolved;
}

/** Why a tool source cannot answer now, from its entry and the connectors' configuration alone (nothing started); null: it may. */
export function toolSourceProblem(config: MediaSourceConfig, host: MediaToolHost | undefined, mode?: 'status'): string | null {
  const resolved = mediaToolResolve({ ...config, kinds: config.kinds });
  if ('problem' in resolved) return resolved.problem;
  if (!host) return 'Connectors are not reached from here.';
  return host.problem(config.tool!.server, mode);
}

/** What a tool source is, in words (lists, the doctor, the audit line); with a kind, the tool it waits on for it too. */
export function toolSourceWords(config: Pick<MediaSourceConfig, 'tool' | 'preset' | 'map'> & { kinds?: readonly string[] }, kind?: string): string {
  const tool = config.tool;
  if (!tool) return 'a tool';
  const how = config.preset ? (config.map ? `mapping ${config.preset} and its own` : `mapping ${config.preset}`) : 'its own mapping';
  let waits = '';
  if (kind && config.kinds) {
    const resolved = mediaToolResolve({ ...config, kinds: config.kinds });
    const asked = 'problem' in resolved ? undefined : resolved.map[kind]?.wait?.tool;
    if (asked) waits = `, then ${asked} until done`;
  }
  return `tool ${tool.name} of ${tool.server}${waits}, ${how}`;
}

/**
 * What the doctor says of a tool source, read from `connectors.json` (nothing started): set up, turned off, missing,
 * or lent by an app (while one is connected).
 */
export function toolSourceDoctor(config: MediaSourceConfig, file: string = connectorsFile()): { ok: boolean; message: string } {
  const resolved = mediaToolResolve({ ...config, kinds: config.kinds });
  if ('problem' in resolved) return { ok: false, message: resolved.problem };
  const server = config.tool!.server;
  const lent = hostServerName(server);
  if (lent) return { ok: true, message: `the agent app that lends ${lent} answers it (while one is connected)` };
  try {
    const entry = parseConnectors(readFileSync(file, 'utf8')).get(server);
    if (!entry) return { ok: false, message: `${file} sets up no connector named "${server}"` };
    if (entry.error !== undefined) return { ok: false, message: `${server}: ${entry.error}` };
    if (entry.config.disabled) return { ok: false, message: `${server} is turned off in ${file}` };
    return { ok: true, message: `${server} is set up in ${file}` };
  } catch {
    return { ok: false, message: `${file} is missing or cannot be read, so ${server} is not set up` };
  }
}

/** A connector's failure as the call's. */
function hostFailure(error: unknown, label: string, signal: AbortSignal): MediaFailure {
  if (error instanceof MediaFailure) return error;
  if (signal.aborted) return new MediaFailure('cancelled', 'The call was cancelled.');
  const code = (error as { code?: unknown })?.code;
  const message = String((error as Error)?.message ?? error).slice(0, 600);
  if (code === 'cancelled') return new MediaFailure('cancelled', 'The call was cancelled.');
  if (code === 'rate_limited') return new MediaFailure('rate_limited', `${label}: ${message}`);
  if (code === 'needs_reauth') return new MediaFailure('upstream_error', `${label}: ${message}`, { fix: 'Ask the person to sign in to the connector again.' });
  if (code === 'server_not_found' || code === 'server_not_connected' || code === 'server_unavailable') {
    return new MediaFailure('upstream_error', `${label}: ${message}`, { fix: "Ask the person to check the connector (connectors.json), or to open the agent app that lends it, or to choose another source in Settings → Models." });
  }
  return new MediaFailure('upstream_error', `${label}: ${message}`);
}

/** A tool's error answer in a few words (never its arguments: the tool's own text, cut). */
const errorText = (result: MediaToolResultLike): string => mediaToolTexts(result).join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);

/** The settings a source keeps for a kind, as values a mapping may use (only plain ones). */
function settingsValues(settings: MediaKindSettings | undefined, quality: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings ?? {})) if (value !== null && ['string', 'number', 'boolean'].includes(typeof value)) out[key] = value;
  const tier = typeof quality === 'string' ? settings?.models?.[quality as 'draft' | 'standard' | 'high'] : undefined;
  if (tier) out.model = tier;
  return out;
}

/** A request's own values a mapping may use: its plain fields and `size`, not its files, lines or options. */
function requestValues(request: MediaRequest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(request)) {
    // A video's `audio` is whether it has sound, not a file; its first frame, as its references, goes by its path.
    if (key === 'audio' && request.kind === 'video' && typeof value === 'boolean') out.audio = value;
    if (['kind', 'options', 'lines', 'audio', 'references', 'firstFrame'].includes(key)) continue;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) out[key] = value;
    else if (key === 'size' && isRecord(value)) out[key] = { ...value };
    else if (Array.isArray(value) && value.every((v) => typeof v === 'string')) out[key] = [...value];
  }
  return out;
}

/** A length range a mapping's caps give, checked; undefined: none. */
function secondsRangeOf(value: unknown): MediaSecondsRange | undefined {
  if (!isRecord(value)) return undefined;
  const { min, max } = value;
  return typeof min === 'number' && typeof max === 'number' && Number.isFinite(min) && Number.isFinite(max) && min > 0 && min <= max ? { min, max } : undefined;
}

/**
 * The most clips one call of a music or sound-effect mapping makes when it says `perCall` (more than one only when the
 * arguments tell the tool how many, `{count}`); null: it does not say, and one call makes them all.
 */
function perCallOf(entry: MediaToolKindMap): number | null {
  if (typeof entry.perCall !== 'number' || !Number.isInteger(entry.perCall) || entry.perCall < 1) return null;
  return entry.perCall > 1 && mediaToolUses(entry.args, 'count') ? Math.min(entry.perCall, MEDIA_MAX_CLIPS) : 1;
}

/**
 * The most music or sound-effect clips a request may ask of a mapping: with `perCall`, its `caps.maxCount` (up to the
 * kind's most), made in as many calls as needed; without, what one call makes: more than one only when the arguments
 * tell the tool how many.
 */
function clipsMostOf(entry: MediaToolKindMap): number {
  const said = typeof entry.caps?.maxCount === 'number' && entry.caps.maxCount >= 1 ? Math.min(Math.floor(entry.caps.maxCount), MEDIA_MAX_CLIPS) : undefined;
  if (perCallOf(entry) !== null) return said ?? MEDIA_MAX_CLIPS;
  return said && said > 1 && mediaToolUses(entry.args, 'count') ? said : 1;
}

/** What a kind's mapping says it can do, the least where it says nothing. */
function capsOf(kind: string, entry: MediaToolKindMap): Record<string, unknown> {
  const caps = { ...(entry.caps ?? {}) };
  const args = entry.args;
  if (kind === 'speech') {
    // Word times are not read from a tool's answer.
    caps.timestamps = false;
    caps.instructions = caps.instructions === true || (caps.instructions === undefined && mediaToolUses(args, 'instructions'));
    return caps;
  }
  if (kind === 'transcript') {
    caps.words = false;
    if (!entry.result?.segments) caps.segments = false;
    return caps;
  }
  if (kind === 'image') {
    caps.references = caps.references === true && (mediaToolUses(args, 'references') || mediaToolUses(args, 'reference'));
    caps.transparent = caps.transparent === true && mediaToolUses(args, 'background');
    caps.maxCount = typeof caps.maxCount === 'number' && caps.maxCount >= 1 ? Math.floor(caps.maxCount) : 1;
    return caps;
  }
  // Music, sound effects and video: what a request must have is promised only when the mapping says so and hands the
  // tool that value; a length is a range the request's is brought into.
  if (kind === 'music' || kind === 'sfx' || kind === 'video') {
    const range = secondsRangeOf(caps.seconds);
    if (range) caps.seconds = range;
    else delete caps.seconds;
  }
  if (kind === 'music' || kind === 'sfx') caps.maxCount = clipsMostOf(entry);
  if (kind === 'music') caps.instrumental = caps.instrumental === true && mediaToolUses(args, 'instrumental');
  if (kind === 'sfx') caps.loop = caps.loop === true && mediaToolUses(args, 'loop');
  if (kind === 'video') {
    delete caps.maxCount;
    caps.firstFrame = caps.firstFrame === true && mediaToolUses(args, 'firstFrame');
    caps.references = caps.references === true && (mediaToolUses(args, 'references') || mediaToolUses(args, 'reference'));
    if (caps.references) caps.maxReferences = typeof caps.maxReferences === 'number' && caps.maxReferences >= 1 ? Math.floor(caps.maxReferences) : 1;
    else delete caps.maxReferences;
    caps.audio = caps.audio === true;
    caps.silent = caps.silent === true && mediaToolUses(args, 'audio');
  }
  return caps;
}

/** A voices list in a mapping's caps, checked. */
const voicesIn = (value: unknown): MediaVoice[] => (Array.isArray(value) ? value.filter((v): v is MediaVoice => isRecord(v) && typeof v.id === 'string' && !!v.id).slice(0, 500) : []);

/**
 * What a tool source can do: its mapping's caps (the least where they say nothing), with the voices its list tool
 * names. Fails when its server cannot answer or does not list the bound tool.
 */
export async function describeToolSource(
  name: string,
  config: MediaSourceConfig,
  host: MediaToolHost | undefined,
  options: { signal?: AbortSignal; log?: (line: string) => void; cached?: MediaSourceDescription } = {},
): Promise<MediaSourceDescription> {
  const resolved = toolMapOf(config);
  const tool = config.tool!;
  const label = config.label ?? resolved.label ?? name;
  if (!host) throw new MediaFailure('upstream_error', `${label}: connectors are not reached from here.`);
  const quick = host.problem(tool.server);
  if (quick) throw new MediaFailure('upstream_error', quick);
  let listed: Awaited<ReturnType<MediaToolHost['tools']>>;
  try {
    listed = await host.tools(tool.server);
  } catch (error) {
    throw hostFailure(error, label, options.signal ?? new AbortController().signal);
  }
  const names = new Set(listed.tools.map((t) => t.name));
  if (!names.has(tool.name)) throw new MediaFailure('upstream_error', `${tool.server} has no tool named ${tool.name}.`, { fix: 'Ask the person to bind another tool in Settings → Models.' });
  for (const kind of config.kinds) {
    const asked = resolved.map[kind]?.wait?.tool;
    if (asked && !names.has(asked)) throw new MediaFailure('upstream_error', `${tool.server} has no tool named ${asked}, which its mapping asks how a ${kind} job is going.`, { fix: 'Ask the person to update the connector, or to bind another tool in Settings → Models.' });
  }
  // App listings have a shorter lifetime than descriptions. Avoid calling a voices tool again on a cache hit.
  if (options.cached) return options.cached;
  const description: MediaSourceDescription = { kinds: MEDIA_KINDS.filter((k) => config.kinds.includes(k)), label, remote: resolved.remote };
  for (const kind of description.kinds) {
    const entry = resolved.map[kind]!;
    const caps = capsOf(kind, entry);
    if (kind === 'speech') {
      let voices = voicesIn(caps.voices);
      const list = entry.voices;
      if (list && names.has(list.tool)) {
        try {
          const signal = AbortSignal.any([options.signal ?? new AbortController().signal, AbortSignal.timeout(VOICES_TIMEOUT_MS)]);
          const answer = await host.call(tool.server, list.tool, mediaToolArgs(list.args, settingsValues(config.speech, undefined)), { signal, timeoutMs: VOICES_TIMEOUT_MS });
          if (answer.isError !== true) {
            const found = mediaToolVoicesOf(answer, list);
            if (found.length) voices = found;
          }
        } catch (error) {
          options.log?.(`media ${name}: ${list.tool} of ${tool.server} did not list voices (${(error as { code?: string })?.code ?? 'failed'})`);
        }
      }
      if (voices.length) caps.voices = voices;
      else delete caps.voices;
    }
    (description as unknown as Record<string, unknown>)[kind] = caps;
  }
  return description;
}

/** The kind of file a kind's call makes, by MIME family. */
const familyOf = (kind: string): 'audio' | 'image' | 'video' | null => (kind === 'speech' || kind === 'music' || kind === 'sfx' ? 'audio' : kind === 'image' ? 'image' : kind === 'video' ? 'video' : null);

/** Whether a path is inside a folder (both as they are on disk, links followed). */
function inside(folder: string, path: string): boolean {
  const rel = relative(folder, path);
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Every plain file under a folder (no links followed), two levels deep, by name. */
function filesUnder(folder: string, depth = 0): string[] {
  let names: string[];
  try {
    names = readdirSync(folder).sort();
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of names) {
    const path = join(folder, name);
    const stat = lstatSync(path);
    if (stat.isFile() && stat.size > 0) out.push(path);
    else if (stat.isDirectory() && depth < 2) out.push(...filesUnder(path, depth + 1));
  }
  return out;
}

/** One call's context: where it writes, what it wants. */
interface Collect {
  kind: string;
  entry: MediaToolKindMap;
  /** The run folder (as on disk); files kept go in `files/` of it. */
  dir: string;
  /** The folder made for this call (`{outDir}`), as on disk. */
  outDir: string;
  /** Names its files take. */
  prefix: string;
  most: number;
  label: string;
  signal: AbortSignal;
  fetch?: MediaFetchOptions;
}

/** The files a result's blocks carry (`audio`, `image`, a `resource` with a `blob`), written in the run folder. */
function fromContent(result: MediaToolResultLike, c: Collect, family: string): string[] {
  const out: string[] = [];
  for (const block of Array.isArray(result.content) ? result.content : []) {
    if (!isRecord(block) || out.length >= c.most) continue;
    let data: unknown;
    let mime: unknown;
    if (block.type === 'audio' || block.type === 'image') {
      data = block.data;
      mime = block.mimeType;
    } else if (block.type === 'resource' && isRecord(block.resource)) {
      data = block.resource.blob;
      mime = block.resource.mimeType;
    } else continue;
    if (typeof data !== 'string' || !data) continue;
    if (typeof mime === 'string' && mime && !mime.startsWith(`${family}/`)) continue;
    if (data.length > (MEDIA_TOOL_FETCH_MAX_BYTES / 3) * 4 + 4) throw new MediaFailure('upstream_error', `${c.label} answered a file of more than ${MEDIA_TOOL_FETCH_MAX_BYTES >> 20} MB.`);
    const bytes = Buffer.from(data, 'base64');
    if (!bytes.length) continue;
    const path = join(c.dir, 'files', `${c.prefix}-${out.length + 1}.${mediaExtension(typeof mime === 'string' ? mime : '')}`);
    writeFileSync(path, bytes);
    out.push(path);
  }
  return out;
}

/** The files the tool wrote in the folder made for its call: those the result names (each checked), else every one. */
function fromDir(result: MediaToolResultLike, c: Collect): string[] {
  const places = c.entry.result?.paths;
  if (!places?.length) return filesUnder(c.outDir).slice(0, c.most);
  const out: string[] = [];
  for (const value of mediaToolPick(result, places)) {
    if (typeof value !== 'string' || !value.trim() || out.length >= c.most) continue;
    const named = resolve(c.outDir, value.trim());
    let real: string;
    try {
      real = realpathSync(named);
    } catch {
      throw new MediaFailure('upstream_error', `${c.label} answered a file that is not there (${basename(named)}).`);
    }
    if (!inside(c.outDir, real)) throw new MediaFailure('upstream_error', `${c.label} answered a file outside the folder made for its call (${basename(named)}); it is not used.`);
    if (!statSync(real).isFile()) throw new MediaFailure('upstream_error', `${c.label} answered something that is not a file (${basename(named)}).`);
    out.push(real);
  }
  return out;
}

/** The `https` addresses a result names (where the mapping says, else anywhere in its text and structured content). */
function addressesOf(result: MediaToolResultLike, c: Collect): string[] {
  const places = c.entry.result?.urls;
  const found = places?.length
    ? mediaToolPick(result, places).filter((v): v is string => typeof v === 'string').flatMap((v) => (v.startsWith('https://') ? [v.trim()] : mediaToolUrlsIn(v)))
    : [
        ...mediaToolTexts(result).flatMap(mediaToolUrlsIn),
        ...mediaToolStrings(result.structuredContent).flatMap(mediaToolUrlsIn),
        ...(Array.isArray(result.content) ? result.content : []).flatMap((b) => (isRecord(b) && b.type === 'resource_link' && typeof b.uri === 'string' && b.uri.startsWith('https://') ? [b.uri] : [])),
      ];
  return [...new Set(found)];
}

/** The files at the addresses a result names, fetched (tool-fetch.ts) into the run folder. */
async function fromUrls(result: MediaToolResultLike, c: Collect): Promise<string[]> {
  const out: string[] = [];
  for (const address of addressesOf(result, c)) {
    if (out.length >= c.most) break;
    let got: Awaited<ReturnType<typeof fetchToolFile>>;
    try {
      got = await fetchToolFile(address, c.signal, c.fetch);
    } catch (error) {
      if (c.signal.aborted) throw new MediaFailure('cancelled', 'The call was cancelled.');
      const why = error instanceof MediaFetchRefused ? error.message : 'It could not be fetched.';
      throw new MediaFetchRefusal(`${c.label} answered an address that was not fetched: ${why}`);
    }
    const ext = extname(new URL(got.url).pathname).slice(1).toLowerCase();
    const path = join(c.dir, 'files', `${c.prefix}-${out.length + 1}.${/^[a-z0-9]{1,5}$/.test(ext) ? ext : mediaExtension(got.type ?? '')}`);
    writeFileSync(path, got.bytes);
    out.push(path);
  }
  return out;
}

/** An address that was refused or failed: the call fails with it, unless another place has the files. */
class MediaFetchRefusal extends MediaFailure {
  constructor(message: string) {
    super('upstream_error', message);
  }
}

/** The files one call made, from the first place of the mapping's `from` that has some. */
async function filesOf(result: MediaToolResultLike, c: Collect): Promise<string[]> {
  const family = familyOf(c.kind);
  const from: MediaToolOrigin[] = c.entry.result?.from ?? ['content', 'dir'];
  let refused: MediaFailure | null = null;
  for (const origin of from) {
    let found: string[] = [];
    if (origin === 'content') found = family ? fromContent(result, c, family) : [];
    else if (origin === 'dir') found = fromDir(result, c);
    else {
      try {
        found = await fromUrls(result, c);
      } catch (error) {
        if (!(error instanceof MediaFetchRefusal)) throw error;
        refused = error;
      }
    }
    if (found.length) return found;
  }
  if (refused) throw refused;
  return [];
}

/** The parameters of one call of a tool source. */
export interface ToolRunParams {
  name: string;
  config: MediaSourceConfig;
  /** The request (its `options` taken out). */
  request: MediaRequest;
  /** Its files, as a command is handed them. */
  inputs: MediaCommandInput[];
  /** The run folder (as on disk): the files the call keeps end up in it. */
  dir: string;
  host: MediaToolHost | undefined;
  artifact?: MediaToolArtifact;
  signal: AbortSignal;
  /** How long one call of the tool may take, ms. */
  timeoutMs: number;
  label: string;
  onProgress?(progress: { done: number; total?: number }): void;
  fetch?: MediaFetchOptions;
  /** Waits between two questions about a long job (tests give a quicker one; the length asked is never under 5 s). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The most one call takes, ms: a connector's and a lent server's (tests give shorter ones). */
  limits?: { call?: number; lent?: number };
}

/**
 * One call of a tool source: the request made the tool's arguments (once a line for speech), the tool called, and its
 * files left in the run folder, named in the result as a command names its own. Throws a {@link MediaFailure}.
 */
export async function runToolSource(p: ToolRunParams): Promise<MediaCommandResult> {
  const resolved = toolMapOf(p.config);
  const tool = p.config.tool!;
  const kind = p.request.kind as MediaKind;
  const entry = resolved.map[kind];
  if (!entry) throw new MediaFailure('unsupported', `${p.label} has no mapping for ${kind}.`);
  if (!p.host) throw new MediaFailure('upstream_error', `${p.label}: connectors are not reached from here.`);
  const quick = p.host.problem(tool.server);
  if (quick) throw new MediaFailure('upstream_error', quick, { fix: 'Ask the person to check the connector, or to open the agent app that lends it, or to choose another source in Settings → Models.' });
  mkdirSync(join(p.dir, 'files'), { recursive: true });
  // The request's files, copied into the run folder: the tool is handed those paths, never the artifact's.
  const inputs: Record<string, unknown> = {};
  if (p.inputs.length) {
    mkdirSync(join(p.dir, 'in'), { recursive: true });
    const references: string[] = [];
    for (const input of p.inputs) {
      const path = join(p.dir, 'in', `${input.name}.${mediaExtension(input.mime) === 'bin' ? (extname(input.path).slice(1) || 'bin') : mediaExtension(input.mime)}`);
      copyFileSync(input.path, path);
      if (input.name === 'audio') {
        inputs.audio = path;
        inputs.audioMime = input.mime;
      } else if (input.name === 'first-frame') inputs.firstFrame = path;
      else references.push(path);
    }
    if (references.length) {
      inputs.references = references;
      inputs.reference = references[0];
    }
  }
  const settings = (p.config as unknown as Record<string, MediaKindSettings | undefined>)[kind];
  const base: Record<string, unknown> = { ...settingsValues(settings, (p.request as { quality?: unknown }).quality), ...requestValues(p.request), ...inputs };
  if (kind === 'speech' && base.voice === undefined && typeof settings?.voice === 'string') base.voice = settings.voice;
  const caps = capsOf(kind, entry);
  // A length is brought into the range the mapping says the tool takes (a wish, not a must), and given in ms too.
  if (typeof base.seconds === 'number' && Number.isFinite(base.seconds)) {
    const range = secondsRangeOf(caps.seconds);
    if (range) base.seconds = Math.min(range.max, Math.max(range.min, base.seconds));
    base.ms = Math.round((base.seconds as number) * 1000);
  }
  // The whole call, its waiting for a long job included, ends within the kind's time limit (speech's lines excepted:
  // each has its own).
  const deadline = Date.now() + p.timeoutMs;
  const runWords = `${durationWords(p.timeoutMs)}, the time this ${KIND_WORDS[kind] ?? kind} may take`;
  const late = (): MediaFailure => new MediaFailure('upstream_error', `${p.label} took longer than ${runWords}; it was stopped.`);
  // One call ends at the least of what is left of the run and what the server is waited for: a connector of
  // connectors.json 10 minutes (its client's limit), a server an agent app lends 2 minutes (the app's).
  const lent = hostServerName(tool.server) !== null;
  const callMax = p.limits?.call ?? CALL_MAX_MS;
  const cap = lent ? (p.limits?.lent ?? MEDIA_TOOL_LENT_CALL_MAX_MS) : callMax;
  const timeoutMs = Math.min(p.timeoutMs, callMax);
  /** A call given up for its time, saying which limit ended it. */
  const timedOut = (limit: number, byRun: boolean): MediaFailure => {
    if (byRun) return new MediaFailure('upstream_error', `${p.label} took longer than ${runWords}; it was stopped. ${MAY_HAVE_MADE}`);
    if (lent) {
      return new MediaFailure('upstream_error', `${p.label} did not answer within ${durationWords(limit)}, the most an agent app waits for one call of a server it lends. ${MAY_HAVE_MADE}`, {
        fix: `Tell the person: a connector of connectors.json is waited for up to ${durationWords(callMax)} a call, and a mapping that starts the job and asks after it (wait) keeps each call short.`,
      });
    }
    return new MediaFailure('upstream_error', `${p.label} did not answer within ${durationWords(limit)}, the most one call to a connector may take. ${MAY_HAVE_MADE}`, {
      fix: 'Tell the person: a tool that takes longer needs a mapping that starts the job and asks after it (wait).',
    });
  };
  const through = async (server: string, name: string, args: Record<string, unknown>, ms: number): Promise<MediaToolResultLike> => {
    const limit = Math.max(1, Math.min(ms, cap));
    // The connector's client ends the call at `limit`; a lent server's app does not hear it, so the call is also
    // given up here a moment after.
    const timer = new AbortController();
    const clock = setTimeout(() => timer.abort(), limit + 2000);
    clock.unref?.();
    const started = Date.now();
    try {
      return await p.host!.call(server, name, args, { ...(p.artifact ? { artifact: p.artifact } : {}), signal: AbortSignal.any([p.signal, timer.signal]), timeoutMs: limit });
    } catch (error) {
      if (p.signal.aborted) throw new MediaFailure('cancelled', 'The call was cancelled.');
      if (timer.signal.aborted || Date.now() - started >= limit - Math.min(1000, limit / 10)) throw timedOut(limit, ms < cap);
      // A server or proxy may time out before the call's own deadline.
      if (/\b(?:Headers|Body) Timeout Error\b|UND_ERR_(?:HEADERS|BODY)_TIMEOUT/.test(String((error as Error)?.message ?? error))) {
        throw new MediaFailure('upstream_error', `The HTTP connection to ${p.label} timed out. ${MAY_HAVE_MADE}`, {
          fix: 'Tell the person: a tool that takes longer needs a mapping that starts the job and asks after it (wait).',
        });
      }
      throw hostFailure(error, p.label, p.signal);
    } finally {
      clearTimeout(clock);
    }
  };
  const call = (values: Record<string, unknown>, ms = timeoutMs): Promise<MediaToolResultLike> => through(tool.server, tool.name, mediaToolArgs(entry.args, values), ms);
  /** One call of the bound tool and, when the mapping says it starts a long job, the wait for its end. */
  const ask = async (values: Record<string, unknown>, bounded: boolean): Promise<MediaToolResultLike> => {
    const left = deadline - Date.now();
    if (bounded && left <= 0) throw late();
    const first = await call(values, bounded ? Math.min(timeoutMs, left) : timeoutMs);
    if (!entry.wait || first.isError === true) return first;
    const wait = entry.wait;
    return waitForJob({
      wait,
      first,
      values,
      ask: (args, ms) => through(tool.server, wait.tool, args, ms),
      callMaxMs: callMax,
      deadline,
      signal: p.signal,
      label: p.label,
      limit: runWords,
      ...(p.sleep ? { sleep: p.sleep } : {}),
    });
  };
  const modelOf = (result: MediaToolResultLike): string | undefined => {
    const found = mediaToolPick(result, entry.result?.model).find((v) => typeof v === 'string' && v);
    return typeof found === 'string' ? found.slice(0, 120) : typeof base.model === 'string' ? base.model : undefined;
  };
  const folder = (name: string): string => {
    const path = join(p.dir, 'out', name);
    mkdirSync(path, { recursive: true });
    return realpathSync(path);
  };
  const collect = (outDir: string, prefix: string, most: number): Collect => ({ kind, entry, dir: p.dir, outDir, prefix, most, label: p.label, signal: p.signal, ...(p.fetch ? { fetch: p.fetch } : {}) });

  if (p.request.kind === 'speech') {
    const lines = p.request.lines;
    const files: MediaCommandFile[] = [];
    const failed: NonNullable<MediaCommandResult['failed']> = [];
    let model: string | undefined;
    for (const [i, line] of lines.entries()) {
      const n = i + 1;
      if (p.signal.aborted) throw new MediaFailure('cancelled', 'The call was cancelled.');
      const outDir = folder(`line-${String(n).padStart(3, '0')}`);
      let result: MediaToolResultLike;
      try {
        result = await ask({ ...base, text: line.say ?? line.text, line: line.text, n, outDir }, false);
      } catch (error) {
        const failure = error as MediaFailure;
        // The connector is down or the call was stopped: the lines left are not tried.
        if (failure.code === 'cancelled' || !files.length) throw failure;
        for (let rest = n; rest <= lines.length; rest++) failed.push({ n: rest, code: failure.code, message: failure.message });
        break;
      }
      if (result.isError === true) {
        failed.push({ n, code: 'upstream_error', message: errorText(result) || `${p.label} could not say line ${n}.` });
      } else {
        const made = await filesOf(result, collect(outDir, `line-${String(n).padStart(3, '0')}`, 1));
        if (made.length) {
          files.push({ path: relative(p.dir, made[0]!), mime: mediaTypeOf(made[0]!), n });
          model ??= modelOf(result);
        } else failed.push({ n, code: 'upstream_error', message: `${p.label} made no audio${errorText(result) ? `: ${errorText(result)}` : '.'}` });
      }
      p.onProgress?.({ done: n, total: lines.length });
    }
    return { files, ...(failed.length ? { failed } : {}), ...(model ? { model } : {}), ...(typeof base.voice === 'string' ? { voice: base.voice } : {}) };
  }

  if (kind === 'music' || kind === 'sfx') return await clipCalls(p, entry, caps, base, { ask, folder, collect, modelOf });

  const outDir = folder('call');
  const result = await ask({ ...base, outDir }, true);
  if (result.isError === true) throw new MediaFailure('upstream_error', `${p.label}: ${errorText(result) || 'the tool answered an error.'}`);
  const model = modelOf(result);
  if (p.request.kind === 'transcript') {
    const text = mediaToolPick(result, entry.result?.text ?? ['structuredContent.text', 'text']).find((v): v is string => typeof v === 'string');
    if (text === undefined) throw new MediaFailure('upstream_error', `${p.label} answered no text.`);
    const segments = entry.result?.segments
      ? mediaToolPick(result, entry.result.segments).filter((s): s is TranscriptSegment => isRecord(s) && typeof s.text === 'string' && typeof s.start === 'number' && typeof s.end === 'number').map((s) => ({ start: s.start, end: s.end, text: s.text }))
      : [];
    const language = mediaToolPick(result, entry.result?.language).find((v): v is string => typeof v === 'string');
    return { text, ...(segments.length ? { segments } : {}), ...(language ? { language: language.slice(0, 40) } : {}), ...(model ? { model } : {}) };
  }
  const most = typeof caps.maxCount === 'number' ? Math.max(1, Math.min(caps.maxCount, (p.request as { count?: number }).count ?? caps.maxCount)) : 1;
  const made = await filesOf(result, collect(outDir, kind, most));
  if (!made.length) throw new MediaFailure('upstream_error', `${p.label} made no ${kind === 'image' ? 'picture' : kind === 'video' ? 'video' : 'file'}${errorText(result) ? `: ${errorText(result)}` : '.'}`);
  const revised = mediaToolPick(result, entry.result?.revisedPrompt).find((v): v is string => typeof v === 'string' && !!v.trim());
  return { files: made.map((path) => ({ path: relative(p.dir, path), mime: mediaTypeOf(path) })), ...(model ? { model } : {}), ...(revised ? { revisedPrompt: revised.slice(0, 4000) } : {}) };
}

/** What {@link clipCalls} takes of the call it is part of. */
interface ClipCallParts {
  ask(values: Record<string, unknown>, bounded: boolean): Promise<MediaToolResultLike>;
  folder(name: string): string;
  collect(outDir: string, prefix: string, most: number): Collect;
  modelOf(result: MediaToolResultLike): string | undefined;
}

/**
 * Music or sound effects: the clips asked for, in as many calls as the mapping's `perCall` needs (one call when it does
 * not say), each call's files numbered as its result says (`result.n`, counted in the call) or in order. A clip that
 * fails (`result.failed`, an error answer, no file) is named in `failed` and leaves the others; a connector that stops
 * answering ends the calls, the clips left failing with it. No clip at all: the call fails.
 */
async function clipCalls(p: ToolRunParams, entry: MediaToolKindMap, caps: Record<string, unknown>, base: Record<string, unknown>, parts: ClipCallParts): Promise<MediaCommandResult> {
  const most = typeof caps.maxCount === 'number' ? caps.maxCount : 1;
  const count = Math.max(1, Math.min(most, Math.floor(Number((p.request as { count?: number }).count ?? 1)) || 1));
  const per = perCallOf(entry) ?? count;
  const files: MediaCommandFile[] = [];
  const failed: NonNullable<MediaCommandResult['failed']> = [];
  let model: string | undefined;
  let first: MediaFailure | null = null;
  const fail = (from: number, to: number, code: string, message: string): void => {
    for (let n = from; n <= to; n++) failed.push({ n, code, message: message.slice(0, 500) });
  };
  for (let start = 1; start <= count; start += per) {
    if (p.signal.aborted) throw new MediaFailure('cancelled', 'The call was cancelled.');
    const asked = Math.min(per, count - start + 1);
    const end = start + asked - 1;
    const name = `clips-${start}`;
    const outDir = parts.folder(name);
    let result: MediaToolResultLike;
    try {
      result = await parts.ask({ ...base, count: asked, n: start, outDir }, true);
    } catch (error) {
      const failure = error instanceof MediaFailure ? error : hostFailure(error, p.label, p.signal);
      // The connector is down, the time is up or the call was stopped: the clips left are not tried.
      if (failure.code === 'cancelled' || !files.length) throw failure;
      fail(start, count, failure.code, failure.message);
      break;
    }
    if (result.isError === true) {
      first ??= new MediaFailure('upstream_error', `${p.label}: ${errorText(result) || 'the tool answered an error.'}`);
      fail(start, end, 'upstream_error', errorText(result) || 'The tool answered an error.');
      continue;
    }
    let made: string[];
    try {
      made = await filesOf(result, parts.collect(outDir, `${p.request.kind}-${start}`, asked));
    } catch (error) {
      const failure = error instanceof MediaFailure ? error : new MediaFailure('upstream_error', String((error as Error)?.message ?? error));
      if (failure.code === 'cancelled') throw failure;
      first ??= failure;
      fail(start, end, failure.code, failure.message);
      continue;
    }
    // The clips the result says failed, and each file's number, both counted in this call.
    const said = new Map<number, string>();
    for (const value of entry.result?.failed ? mediaToolPick(result, entry.result.failed) : []) {
      const local = typeof value === 'number' ? value : isRecord(value) && typeof value.n === 'number' ? value.n : NaN;
      if (!Number.isInteger(local) || local < 1 || local > asked || said.has(local)) continue;
      const why = isRecord(value) ? (typeof value.message === 'string' ? value.message : typeof value.error === 'string' ? value.error : '') : '';
      said.set(local, why.trim() || 'The tool could not make it.');
    }
    const numbers = entry.result?.n ? mediaToolPick(result, entry.result.n) : [];
    const used = new Set<number>();
    for (const [i, path] of made.entries()) {
      const wanted = Number(numbers[i]);
      const free = (k: number): boolean => k >= 1 && k <= asked && !used.has(k) && !said.has(k);
      let local = Number.isInteger(wanted) && free(wanted) ? wanted : 0;
      for (let k = 1; !local && k <= asked; k++) if (free(k)) local = k;
      if (!local) continue;
      used.add(local);
      files.push({ path: relative(p.dir, path), mime: mediaTypeOf(path), n: start + local - 1 });
    }
    for (let local = 1; local <= asked; local++) {
      if (used.has(local)) continue;
      const why = said.get(local) ?? (made.length ? 'No file came back for it.' : errorText(result) || 'No file came back for it.');
      first ??= new MediaFailure('upstream_error', `${p.label} made no ${p.request.kind === 'music' ? 'music' : 'sound'}: ${why}`);
      fail(start + local - 1, start + local - 1, 'upstream_error', why);
    }
    if (made.length) model ??= parts.modelOf(result);
    p.onProgress?.({ done: end, total: count });
  }
  if (!files.length) throw first ?? new MediaFailure('upstream_error', `${p.label} made no ${p.request.kind === 'music' ? 'music' : 'sound'}.`);
  failed.sort((a, b) => a.n - b.n);
  return { files, ...(failed.length ? { failed } : {}), ...(model ? { model } : {}) };
}

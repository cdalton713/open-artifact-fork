/** What a provider (one vendor) implements, and what a run hands it. */

import type {
  ImageRequest,
  MediaCommandInput,
  MediaCommandLine,
  MediaCommandResult,
  MediaKind,
  MediaProviderInfo,
  MediaSourceDescription,
  MediaSourceSettings,
  MediaWord,
  MusicRequest,
  SfxRequest,
  SpeechRequest,
  TranscriptRequest,
  VideoRequest,
} from '@openartifactsai/protocol';

/** The environment the command runs in (`process.env`). */
export type Env = Record<string, string | undefined>;

/** What a provider is handed for one run. */
export interface RunContext {
  /** The key ({@link MEDIA_KEY_ENV}), or undefined when none is set. */
  key: string | undefined;
  config: MediaSourceSettings;
  /** The vendor's address: `config.baseUrl`, else the provider's own, without trailing slashes. */
  baseUrl: string;
  /** What messages call the source. */
  label: string;
  /** The request's group for this source, as it is. */
  options: Record<string, unknown>;
  inputs: readonly MediaCommandInput[];
  /** Where the files it makes go. */
  outDir: string;
  env: Env;
  /** Sends a progress line. */
  progress(line: Extract<MediaCommandLine, { progress: unknown }>['progress']): void;
  /** Writes a line for the daemon's log (standard error), the key taken out. */
  log(text: string): void;
  /** Aborted when the run is stopped (the daemon's cancel or time limit: SIGTERM, SIGINT). */
  signal: AbortSignal;
}

/** One line's audio, as a provider makes it. */
export interface SpokenLine {
  bytes: Uint8Array;
  format: 'wav' | 'mp3';
  words?: MediaWord[];
}

/** A speech run made ready: the model and voice chosen, and how to say one line. */
export interface SpeechPlan {
  model: string;
  voice: string;
  /** One line's audio; rejects with a `MediaFailure`. */
  say(text: string, n: number): Promise<SpokenLine>;
  /** Ends what the plan keeps open (a connection), once every line is said. */
  close?(): void;
}

/** A vendor the package knows. */
export interface MediaProvider {
  /** Its entry in the catalog. */
  info: MediaProviderInfo;
  /** Its address when `config.baseUrl` says none. */
  defaultBaseUrl: string;
  /** It needs a key (a loopback `baseUrl` never does). */
  needsKey: boolean;
  /** What it can do from its settings alone: no network. */
  caps(config: MediaSourceSettings): MediaSourceDescription;
  /**
   * Why it cannot answer `kind` with these settings from a web page (on a site the viewer's browser calls the vendor:
   * `browser.ts`), or null when it can. Absent: every kind it answers, it answers there too.
   */
  browser?(config: MediaSourceSettings, kind: MediaKind): string | null;
  /** What it can do, with what only the vendor knows (the account's voices); never fails for want of the network. */
  describe?(config: MediaSourceSettings, ctx: DescribeContext): Promise<MediaSourceDescription>;
  speech?(request: SpeechRequest, ctx: RunContext): Promise<SpeechPlan>;
  transcript?(request: TranscriptRequest, ctx: RunContext): Promise<MediaCommandResult>;
  image?(request: ImageRequest, ctx: RunContext): Promise<MediaCommandResult>;
  music?(request: MusicRequest, ctx: RunContext): Promise<MediaCommandResult>;
  sfx?(request: SfxRequest, ctx: RunContext): Promise<MediaCommandResult>;
  video?(request: VideoRequest, ctx: RunContext): Promise<MediaCommandResult>;
}

/** What `describe` is handed. */
export interface DescribeContext {
  key: string | undefined;
  baseUrl: string;
  label: string;
  env: Env;
}

import type { FrameDatabase } from './page-db.ts';
import type { FrameServices } from './page-services.ts';
import type { FrameComments } from './page-comments.ts';
import type { Json } from './page-values.ts';
import type { SampleFunction } from '@openartifactsai/protocol/sample';
import type {
  ArtifactOutline,
  ImageRequest,
  ImageResult,
  MediaOffers,
  MediaProvenance,
  MusicRequest,
  MusicResult,
  SfxRequest,
  SfxResult,
  SpeechRequest,
  SpeechResult,
  TranscriptRequest,
  TranscriptResult,
  VideoRequest,
  VideoResult,
} from '@openartifactsai/protocol';

/** Namespaces the page host can supply. Each viewer's grants determine availability. */
export interface PageCapabilities extends FrameServices {
  db: FrameDatabase;
  comments: FrameComments;
  /** Asks a model, the person's choice of source (the `sample` declaration): a function, with `json` and `limits`. */
  sample: SampleFunction;
  /** What the page keeps across a reload after its files change, and how it takes a change in place. */
  hot: PageHot;
  /**
   * Another artifact, live in one of the page's elements (on this computer, or on a site, where the Shell draws it over
   * the element); and this page, when another shows it.
   */
  embed: PageEmbed;
  /**
   * Speech, transcripts, pictures, music, sound effects and video from the person's media sources (the `media` declaration; the owner's, on this
   * computer). The first call of a kind asks the person.
   */
  media: PageMedia;
  /**
   * What the page may know of the person's other artifacts without showing them (the `artifacts` declaration; the
   * owner's, on this computer): a doc's tabs and the words in each.
   */
  artifacts: PageArtifacts;
}

/**
 * `use("artifacts")`. `info` rejects with an `Error` named `ArtifactsError` whose `code` is `invalid_argument` (no
 * link), `not_found` (the link names no artifact here), `unsupported` or `upstream_error`.
 */
export interface PageArtifacts {
  /** What is known of the artifact `link` names: any address of it, or its id. A part after `#` is not read. */
  info(link: string): Promise<ArtifactOutline>;
  /**
   * Calls `handler` with the artifact's outline now, and again whenever it has changed: looked at every `every`
   * milliseconds (3000 unless given; 1000 at least) while the page is in sight, and once when it comes back in sight.
   * A look that fails is tried again at the next; the handler hears nothing of it. `onError` hears it, with the
   * `ArtifactsError` `info` rejects with (`not_found` once the artifact is deleted), once for as long as the looks
   * fail the same way; the first look that works again calls `handler`. The result stops the watching.
   */
  watch(link: string, handler: (info: ArtifactOutline) => void, options?: { every?: number; onError?: (error: Error & { code: string }) => void }): () => void;
  /**
   * Opens the artifact `link` names in a new tab, at the part after `#` when the link has one: what a link to
   * another artifact does, which the page cannot write itself (it knows no web address of it). Call it from a click
   * or a key press. Rejects `not_found`, `not_permitted` (no click behind it, or the page of a type that opens no
   * links) or `unsupported` (no Shell around the page, or a snapshot).
   */
  open(link: string): Promise<{ id: string }>;
}

/** Options of one media call. */
export interface PageMediaOptions {
  /** Aborting it cancels the call (it rejects `cancelled`). */
  signal?: AbortSignal;
  /** How far the call is, as the source says. */
  onProgress?(progress: { done: number; total?: number; note?: string }): void;
}

/**
 * `use("media")`: each call rejects with an `Error` whose `code` is a media error code (`no_source`, `not_granted`,
 * `unsupported`, `rate_limited`, `cancelled`, `upstream_error`, `invalid_request`, ...). Files are the artifact's
 * uploads (`/_blob/<id>`): a transcript's `audio`, a picture's `references`, and what the calls make.
 */
export interface PageMedia {
  /** Each kind's source for this artifact and what it can do (null: none set up); asks nobody. */
  limits(): Promise<MediaOffers>;
  speech(request: Omit<SpeechRequest, 'kind'>, options?: PageMediaOptions): Promise<SpeechResult>;
  transcript(request: Omit<TranscriptRequest, 'kind'>, options?: PageMediaOptions): Promise<TranscriptResult>;
  image(request: Omit<ImageRequest, 'kind'>, options?: PageMediaOptions): Promise<ImageResult>;
  /** Music from a prompt: `clips`, the artifact's uploads. */
  music(request: Omit<MusicRequest, 'kind'>, options?: PageMediaOptions): Promise<MusicResult>;
  /** A sound effect from a prompt. */
  sfx(request: Omit<SfxRequest, 'kind'>, options?: PageMediaOptions): Promise<SfxResult>;
  /** A video clip from a prompt (a `firstFrame` or `references` are uploads of the artifact); it takes minutes. */
  video(request: Omit<VideoRequest, 'kind'>, options?: PageMediaOptions): Promise<VideoResult>;
  /** How a file the media calls (or the agent) stored was made, or null. */
  provenance(ref: string): Promise<MediaProvenance | null>;
}

/**
 * Where an embed is: `loading` until the artifact's Shell answers, then `live`. `blocked`: embeds run here, but not this
 * one; `fallback`: none runs in the element now. In both the element's own children show.
 */
export type PageEmbedStatus = 'loading' | 'live' | 'blocked' | 'fallback';

/**
 * Why an embed is `blocked` or `fallback`. `blocked`: `not_found` (no such artifact, or none this viewer may open),
 * `self`, `nested` (this page is itself embedded), `element`, `bad_call`, `timeout` (no answer within 30 seconds),
 * `unsupported` (a call for a tool without its connector), `needs_allow` (the person did not let the page use the
 * connector), or another error's code. `fallback`: `unsupported` (no Open Artifacts Shell around this view, no
 * connectors in it, or with the cause `csp` the page's own policy blocks the frame), `snapshot`, `failed` (the
 * connector's tool has no app, or it did not start), `over_cap` (out of view
 * with many others: it runs when it comes near), `removed` after `remove()`, or `replaced` after another `render` on the
 * same element.
 *
 * `blocked` with `part_missing`: the artifact is shown but has no part by the name the link gave. A line and Open stand
 * in for it, and it goes back to `live` when the part is there.
 */
export type PageEmbedReason =
  | 'not_found' | 'self' | 'nested' | 'element' | 'bad_call' | 'timeout' | 'unsupported' | 'snapshot' | 'over_cap' | 'removed' | 'replaced'
  | 'part_missing' | 'needs_allow' | 'failed'
  | (string & {});

/** What `onStatus` hears; `reason` only with `blocked` and `fallback`. */
export interface PageEmbedState {
  readonly status: PageEmbedStatus;
  readonly reason?: PageEmbedReason;
  /** With `unsupported`: the page's own `frame-src` policy blocks the frame. */
  readonly cause?: 'csp';
}

/** What `render` shows: an artifact by its id or link (on a site, its address there too), a `#part` included. */
export interface PageEmbedArtifactCall {
  slug: string;
  /** `false`: view-only. Default `true`. */
  editable?: boolean;
  /** The embed's colour scheme; absent: the background behind the element, else the viewer's. */
  theme?: 'light' | 'dark';
  /** What the embedded page reads as `embed.input()`: JSON of at most 256 KB. */
  input?: Json;
}

/** The same call in the tool-call form a page made elsewhere may use (`server` is not read). */
export interface PageEmbedToolCall {
  server?: string;
  tool: 'render_artifact';
  input: { slug: string; input?: Json };
  editable?: boolean;
  theme?: 'light' | 'dark';
}

/**
 * A connector's tool that shows its answer in an app of its own: the tool runs for the viewer each time the embed
 * starts, so only name one that changes nothing. The page declares it, and what its app calls, under `mcp`.
 */
export interface PageEmbedAppCall {
  server: string;
  tool: string;
  input?: Record<string, unknown>;
  theme?: 'light' | 'dark';
}

export type PageEmbedCall = PageEmbedArtifactCall | PageEmbedToolCall | PageEmbedAppCall;

/** One element's embed, as `render` resolves it. */
export interface PageEmbedView {
  readonly status: PageEmbedStatus;
  /** Why it is `blocked` or `fallback`; absent while `loading` or `live`. */
  readonly reason: PageEmbedReason | undefined;
  readonly cause: PageEmbedState['cause'];
  /** Takes a whole call, as `render` does: another artifact loads again, another theme or input is passed on. */
  update(call: PageEmbedCall | (() => PageEmbedCall | Promise<PageEmbedCall>)): Promise<void>;
  /** Takes the embed away; the element's own children show again. */
  remove(): void;
  /** Hears the status now and each change of it; returns the function that stops it. */
  onStatus(listener: (state: PageEmbedState) => void): () => void;
  /** Hears what the embedded page emits (untrusted JSON); returns the function that stops it. */
  onMessage(listener: (data: Json) => void): () => void;
}

export interface PageEmbed {
  /**
   * Shows the artifact inside `element`, in a closed shadow root (on a site the Shell draws it over an empty box of the
   * same size there); resolves once the artifact is looked up. A function gives the call each time the embed starts,
   * as when it comes back into view. The element has a `load` event each time the embedded page says its height.
   */
  render(element: Element, call: PageEmbedCall | (() => PageEmbedCall | Promise<PageEmbedCall>)): Promise<PageEmbedView>;
  /** Whether a page shows this one in an embed. */
  readonly embedded: boolean;
  /** The page artifact that shows this one, or null when none does (or it is not known). */
  host(): { id: string } | null;
  /** The input the embedding page gave (untrusted), or null. */
  input(): Json | null;
  /** Hears each new input, the one this page started with included; returns the function that stops it. */
  onInput(listener: (input: Json | null) => void): () => void;
  /**
   * Has the embedding element follow this page's height with an input too (it does without one), or be as high as the
   * number says (px); `false`: neither.
   */
  fit(to: boolean | number): void;
  /** Sends JSON of at most 64 KB to the embedding page: true when sent, false when no page embeds this one. */
  emit(data: Json): boolean;
}

/** How the state a view handed over came through: `ok`, or why there is none. */
export type PageHotHandoff = 'ok' | 'empty' | 'snapshot_error' | 'snapshot_timeout' | 'unclonable' | 'oversize' | 'unavailable';

/** The view this one replaced, after a reload for a change of the artifact's files. */
export interface PageHotOrigin {
  /** The version the replaced view showed. */
  readonly ver: string;
  readonly handoff: PageHotHandoff;
  /** A short reason the replaced view gave for the reload (`hot.restart({ note })`). */
  readonly note?: string;
}

export interface PageHotRestart {
  /** Lowercase letters, digits and `._:-`, at most 64. */
  note?: string;
  /** `hard-reload`: start fresh, with nothing handed over. */
  required?: 'hard-reload';
}

/** A change of the artifact's files, offered to a page that registered `hot.accept`. */
export interface PageHotUpdate {
  readonly from: { readonly ver: string };
  readonly to: { readonly ver: string };
  /** The files that changed, relative to the artifact's root, or null when not known. */
  readonly changed: readonly string[] | null;
  /** The page took the change itself: it stays, and its relative URLs now load the new version's files. */
  adopt(): void;
  /** Keep this view as it is for now; call `hot.restart()` when it is a good time to reload. */
  defer(): void;
  /** Reload now (the default when the handler decides nothing). */
  restart(options?: PageHotRestart): void;
}

export interface PageHot {
  /** The plain JSON the replaced view's `snapshot` returned, or `{}` on a fresh load. */
  readonly data: unknown;
  /** The view this one replaced, or null on a fresh load. */
  readonly from: PageHotOrigin | null;
  /** How many reloads in this tab handed state over (0 on a fresh load). */
  readonly gen: number;
  /** Aborted when this view is about to be replaced. */
  readonly signal: AbortSignal;
  /** Registers what to hand over: plain JSON, at most 256 KB, returned or resolved within `timeoutMs`. */
  snapshot(take: (options: { readonly timeoutMs: number }) => unknown): void;
  /** Runs `start` once with `data`; an async `start` holds the view back until it settles. */
  ready(start: (data: unknown) => unknown): void;
  /** Lets the page decide what a change of its files does, through the update's `adopt`, `defer` or `restart`. */
  accept(handle: (update: PageHotUpdate) => unknown): void;
  /** Reloads the page, handing its snapshot over unless `required` is `hard-reload`. */
  restart(options?: PageHotRestart): void;
}

/** Unknown names have no statically known operations. */
export type PageNamespace<Name extends string> =
  Name extends keyof PageCapabilities ? Namespaced<PageCapabilities[Name]> : Readonly<Record<string, unknown>>;

/** A namespace object is read-only; a callable one (`sample`) stays callable. */
type Namespaced<T> = T extends (...args: never[]) => unknown ? T : Readonly<T>;

type WaitingMember<Member> =
  Member extends (...args: infer Args) => infer Result
    ? Result extends (() => void) ? (...args: [...Args, onError?: (reason: unknown) => void]) => Result
      : Result extends Promise<unknown> ? Member : (...args: Args) => Promise<Awaited<Result>>
    : unknown;

type WaitingNamespace<Name extends string> = {
  readonly [Key in keyof PageNamespace<Name>]: WaitingMember<PageNamespace<Name>[Key]>;
};

/** A granted reference has synchronous builders. Before the grant, ordinary calls queue
 * and listeners return a cancellation function immediately. The same reference is updated in place. */
export type PageReference<Name extends string> =
  | (PageNamespace<Name> & { readonly available: true })
  | (WaitingNamespace<Name> & { readonly available: false });

export interface PageImportOptions { contract?: string }

/** The injected page API exposes initial grants directly and resolves missing grants to null. */
export type FramePageRuntime = Readonly<Partial<PageCapabilities>> & {
  readonly contract: string;
  readonly hot: Readonly<PageCapabilities['hot']>;
  use<Name extends string>(name: Name): Promise<PageNamespace<Name> | null>;
};

export type * from './page-db.ts';
export type * from './page-comments.ts';
export type * from './page-services.ts';

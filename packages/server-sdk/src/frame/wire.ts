/**
 * Types shared by the frame core (core.ts, local.ts), the inner shell
 * (client/shell.ts) and the Frame Runtime injected into the page
 * (client/runtime.ts). Types only: the client scripts are plain scripts with
 * no imports at run time.
 *
 * Page ⇄ inner shell messages follow the frame protocol (the
 * `__frame_*` envelope). Inner shell ⇄ server is this host's own HTTP API.
 */

/** The Frame Runtime contract this host reports in `__frame_init`. */
export type Contract = string;

/** What the server writes into the page as `window.__OPEN_ARTIFACTS_FRAME`, before the runtime loads. */
export interface FrameBoot {
  /** The inner shell's origin: the only window the runtime talks to. */
  shellOrigin: string;
  /** The artifact id. */
  id: string;
  /** The type key from the declaration. */
  key: string | null;
  /** Capabilities the page may use (backed here). */
  grants: string[];
  /** Declared capabilities this host cannot serve: they answer with an error code. */
  stubs: string[];
  contract: Contract;
  /** Relay the page's console errors to the inner shell (OPEN_ARTIFACTS_FRAME_DEBUG). */
  debug?: boolean;
}

/** What `window.__FRAME_PREAMBLE` carries. */
export interface FramePreamble {
  origins: string[];
}

/** A capability's config, as `__frame_init.capabilities[cap]` or a grant carries it. */
export interface CapGrant {
  config?: Record<string, unknown>;
}

/** `GET /api/frame/session`: what the inner shell needs to start. */
export interface FrameSession {
  id: string;
  title: string;
  key: string | null;
  /** The artifact files' manifest version (the `/_f/<ver>/` segment). */
  ver: string;
  contract: Contract;
  /** The page's origin for this viewer (on a site, it carries the page's read-only token). */
  contentOrigin: string;
  shellOrigin: string;
  /** The outer Shells besides a loopback one the inner shell may speak to (`FrameOrigins.outer`); absent: none. */
  outerOrigins?: string[];
  /** `shell`: the outer Shell answers `sample` with the viewer's own key (`FrameEnv.sampleBy`); absent: frame-host does. */
  sampleBy?: 'shell';
  /** `shell`: the outer Shell makes `media` in the browser (`FrameEnv.mediaBy`); `mediaEdits`: this viewer may store it. */
  mediaBy?: 'shell';
  mediaEdits?: boolean;
  /** The broker generation: calls stamped with another one are not run. */
  brokerGen: number;
  grants: string[];
  /** cap → error code. */
  stubs: Record<string, string>;
  /** cap → config, for `__frame_init.capabilities` and grants. */
  configs: Record<string, Record<string, unknown>>;
  /** The declaration's capabilities block, as written. */
  capabilities: Record<string, unknown>;
  flags: Record<string, boolean>;
  readyTimeoutS: number;
  /** The page frame's `sandbox`, for a restricted type (installed, or a project not trusted yet); absent: none. */
  sandbox?: string;
  /** false: the shell opens no link to another site for this page ({@link FrameEnv.outsideLinks}); absent: it does. */
  outsideLinks?: false;
  /**
   * The devices the page declares, each with the Permissions Policy features that give its frame it. The inner shell
   * gives the frame only those the person allowed; absent when the page declares none.
   */
  devices?: Record<string, readonly string[]>;
  me: LocalUser;
  comments: { available: boolean; count: number };
  /** Effective permission for this viewer, including the built-in print action. */
  canExport: boolean;
  /** wakesIdle false: an idle agent is not woken; what is sent waits for its next turn. */
  agent: { available: boolean; name: string | null; wakesIdle?: boolean };
  /**
   * An agent's look at the page (frame-host's headless Chrome on this computer, a site's snapshot address): it reads
   * only, shows no toast, and does not wait out the usual deadlines before it says what it shows is final. Absent: an
   * ordinary view.
   */
  snapshot?: boolean;
  /**
   * This page's address ended (a site signs one for some hours): what the open page saves is still taken for a while, but
   * its event stream does not open again, and the page loads again only from the site's address of the artifact.
   */
  ended?: true;
  /**
   * Someone the page is shared with on the local network: no Shell is around the inner shell to say that they lost their
   * access or that their role changed, so it loads itself again.
   */
  guest?: true;
}

export interface LocalUser {
  id: string;
  name: string;
  avatarUrl: string | null;
  color: string;
  email: string | null;
  isOwner: boolean;
  canEdit: boolean;
}


export interface CapRequest {
  cap: string;
  method: string;
  args: unknown[];
  /** The inner shell's client id (room sender, own-publish echo). */
  client: string;
  brokerGen?: number;
}

export interface CapErrorBody {
  code: string;
  message: string;
  [extra: string]: unknown;
}

/** `POST /api/frame/cap` answer (always HTTP 200 once the request was understood). */
export type CapReply = { result: unknown; error?: undefined } | { error: CapErrorBody; result?: undefined };

/** Events of the inner shell's stream (`/api/frame/events`). */
export type FrameEvent =
  | { t: 'hello'; ver: string; brokerGen: number; peers: Peer[]; count: number }
  | { t: 'db'; paths: string[] }
  | { t: 'room'; topic: string; data: unknown; from: string; by: string | null }
  | { t: 'peers'; peers: Peer[] }
  | { t: 'files'; ver: string; paths: string[]; from?: string }
  | { t: 'comments'; count: number }
  | { t: 'permissions' }
  /** The broker was rewired: a new generation, and the caps it now serves. */
  | { t: 'rewired'; brokerGen: number; caps: string[]; reason: 'type' | 'files' };

export interface Peer {
  peer: string;
  /** The viewer's id, when the declaration has `user`; else null. */
  by: string | null;
  /** The viewer's name under the `profile` scope; else ''. */
  name: string;
  presence: Record<string, unknown>;
  kind: 'user';
}

// ---- page ⇄ inner shell -------------------------------------------------------------------------

export interface CapCall {
  __frame_cap: true;
  cap: string;
  id: string;
  method: string;
  args: unknown[];
  brokerGen?: number;
  holds?: boolean;
}

export interface CapResult {
  __frame_cap_r: true;
  id: string;
  result?: unknown;
  error?: CapErrorBody;
}

export interface FrameInit {
  contract: Contract;
  changes: string[];
  flags: Record<string, boolean>;
  capabilities: Record<string, CapGrant>;
  usable: string[];
  theme: 'light' | 'dark' | 'system';
  hostVisible: boolean;
  /** False: the app around the artifact put it away and keeps it loaded, so it plays nothing. */
  hostShown: boolean;
  /** False: the version before this page is still the one shown; `{__frame_in_front: true}` follows. */
  inFront: boolean;
  /** The person's request that is being worked on, or null. Left out where the outer Shell does not say. */
  asked?: string | null;
  hostOverlays: unknown[];
  hostSides: Record<string, unknown>;
  hostKeys: unknown[];
  hot: { gen: number; phase: 'final' | 'pending'; from: string | null };
  capBudgets: Record<string, Record<string, number>>;
  capWants: true;
  brokerGen: number;
  /** This host's: the inner shell's client id, so room events can tell "me". */
  client: string;
  /**
   * Only when another page artifact shows this one in an embed: the input it gave so far (JSON, or null). Later inputs
   * come as `{__frame_embed_input: true, input}`. `host`: that artifact's id, when its Shell said it.
   */
  embed?: { embedded: boolean; input: unknown; host?: string };
}

/** A box in a window's viewport, px (the protocol's `EmbedRect`). */
export interface FrameEmbedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * On a site, the inner shell's answer to `embed.resolve`: a key for the embed, and nothing else. The page cannot frame
 * the site's Shell, so the outer Shell draws the artifact over the page where the page's placeholder is; the page
 * learns nothing of the artifact it did not pass in (not its id, not its title).
 */
export interface FrameEmbedOverlay {
  overlay: string;
}

/**
 * Page → inner shell, about an embed the outer Shell draws over the page (by the key of {@link FrameEmbedOverlay}):
 * what to draw it with (`__frame_embed_show`: the colour scheme and the input), where its placeholder is
 * (`__frame_embed_place`: its border box and the part of it that shows, `null` for none, in the page's viewport;
 * `inert` while the page is in comment mode), and that it is gone (`__frame_embed_drop`).
 */
export type FrameEmbedToShell =
  /** The person asked, on the page, to open the artifact a key stands for. */
  | { __frame_embed_open: true; key: string }
  | { __frame_embed_show: true; key: string; scheme: 'light' | 'dark'; input: unknown }
  | { __frame_embed_place: true; key: string; rect: FrameEmbedRect; clip: FrameEmbedRect | null; inert: boolean }
  | { __frame_embed_drop: true; key: string };

/**
 * Inner shell → page: what the outer Shell said of an embed it draws over the page (the protocol's `EmbedEvent`, under
 * the page's key): its Shell said hello, the embedded page's height and message, whether the part it was opened at is there, a refusal to draw it, and a wheel or
 * touch scroll over it for the page to scroll by.
 */
export type FrameEmbedEvent = { __frame_embed_event: true; key: string } & (
  | { event: 'hello' }
  | { event: 'size'; height: number | null; fills?: true }
  | { event: 'emit'; data: unknown }
  | { event: 'refused'; reason: string }
  | { event: 'scroll'; dx: number; dy: number }
  | { event: 'part'; found: boolean }
);


export const DEFAULT_CAP_BUDGETS: Record<string, Record<string, number>> = {
  mcp: { callTool: 130_000 },
  sample: { sample: 330_000 },
  endpoints: { fetch: 130_000 },
  assets: { upload: 270_000 },
};

/** Message of a call refused because it was stamped with an older broker generation. */
export const STALE_GEN_MESSAGE = 'not run: the artifact was updated';
/** Message of a pending call cut by `__frame_cap_rewired`. */
export const REWIRED_CUT_MESSAGE = 'may not have run: the artifact was updated before this call was answered';
/** Message of a call to a capability the running version does not declare. */
export const UNDECLARED_MESSAGE = 'the version this view runs does not declare it';

// Types of fake-share-server.mjs (a fake share service for tests).

export interface FakeShareOptions {
  /** Runtime versions with a viewer (default: 0.0.0 and 99.0.0, so any runtime fits). */
  viewers?: string[];
  /** Type ids that can be shared (default: the built-in ones). */
  types?: string[];
  limits?: Partial<{ share_bytes: number; file_bytes: number; files: number }>;
  accountLimits?: Partial<{ shares: number; total_bytes: number; share_bytes: number; file_bytes: number; files: number; new_shares_per_day: number }>;
  user?: { id: string; name: string };
  /** Device codes are approved at once. */
  autoApprove?: boolean;
  /** Seconds between polls the device start asks for (default 0.05). */
  interval?: number;
  /** Serve this as `/.well-known/open-artifacts` (a function is given the server's origin); none by default. */
  discovery?: unknown | ((origin: string) => unknown);
  /** Send this as `capabilities` in `GET /api/v1/me`; none by default (`setCapabilities` changes it). */
  capabilities?: unknown;
  /**
   * Send `live` in those capabilities only to a request whose `X-Open-Artifacts-Features` names `account-live`; to one
   * without it, the rest of them (an account without live artifacts). Off by default: every request gets them all.
   */
  accountLiveFeature?: boolean;
  /** `false`: an older service, without `live_url` (a PATCH with it is 400 `invalid_request`, answers lack it). Default true. */
  liveUrl?: boolean;
  /**
   * `false`: an older service: a revision does not say whether it has a preview (`content.preview` absent), and the live
   * revision's preview is refused (409 `conflict`). Default true: it says, and the live revision takes one.
   */
  livePreview?: boolean;
  /**
   * Keep shared folders (`/api/v1/folders*`), each share's `visibility`, the folder limit (`max`, default 50) and usage
   * in `/me`, and serve folder pages (`/f/<id>`, `/f/<id>/<share>`). Off by default: an older service.
   */
  folders?: boolean | { max?: number };
  /**
   * A share can end by itself after a time (`expires_in`, `expires_at`; `max`: the longest, in seconds, default 3650
   * days). Off by default: an older service, which ignores `expires_in` and says no `expires_at`. The discovery
   * document is the test's (`discovery`): it says `snapshot.expires` only when the test writes it.
   */
  expiry?: boolean | { max?: number };
}

/** A shared folder the fake keeps (`folders`). */
export interface FakeShareFolder {
  id: string;
  title: string;
  description: string | null;
  home: string | null;
  status: 'live' | 'revoked';
  folders: Array<{ key: string; name: string; parent: string | null }>;
  items: Array<{ share: string; folder: string | null }>;
  created_at: string;
  updated_at: string;
}

export interface FakeShareRequest {
  method: string;
  path: string;
  /** It carried a bearer token. */
  auth: boolean;
  /** Its `X-Open-Artifacts-Features` header, or null. */
  features: string | null;
}

/** A request to a content origin (the files a copy link names). */
export interface FakeContentRequest {
  content: string;
  method: string;
  path: string;
  /** Its `sec-fetch-dest` header, or null. */
  dest: string | null;
  /** It carried an `authorization` header. */
  auth: boolean;
  /** It carried a cookie. */
  cookie: boolean;
}

export interface FakeShareAnswer {
  status?: number;
  code?: string;
  message?: string;
  extra?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
  /** How many matching requests fail (default 1). */
  times?: number;
  /** Drop the connection instead of answering. */
  destroy?: boolean;
}

export interface FakeShareServer {
  /**
   * The API origin (`share.endpoint`), which also serves the share pages (`/a/<id>`), their copy links
   * (`/a/<id>/copy`, `/a/<id>/copy.json`) and `/device`.
   */
  origin: string;
  meta: { protocol: number; viewers: string[]; types: string[]; limits: { share_bytes: number; file_bytes: number; files: number }; share_origin: string; terms_url: string; privacy_url: string };
  requests: FakeShareRequest[];
  uploads: Array<{ share: string; content: string; path: string; bytes: number }>;
  /** Every preview taken, in order: of a new revision (`live: false`) or of the live one (`live: true`). */
  previews: Array<{ share: string; content: string; live: boolean; bytes: number; type: 'image/png' | 'image/jpeg' }>;
  /** Requests to the content origins a copy link names (each live revision has one, on 127.0.0.1). */
  contentRequests: FakeContentRequest[];
  shares: Map<string, { id: string; status: string; title: string; type: string; allow_copy: boolean; removed_reason?: string; live_url?: string | null; expires_at?: string | null; expired?: boolean; live: { id: string; viewer: string; type_release: string | null; files: Array<{ path: string; size: number; sha256: string; source?: string; content_type?: string }>; stored: Map<string, Uint8Array>; preview: Uint8Array | null; previewType?: 'image/png' | 'image/jpeg' } | null }>;
  tokens: Map<string, unknown>;
  /** Shared folders by id (with `folders`). */
  folders: Map<string, FakeShareFolder>;
  /** Each share's visibility, as it was made or last changed (with `folders`). */
  visibility: Map<string, 'link' | 'folder'>;
  /** Every folder call, in order (with `folders`). */
  folderCalls: Array<{ method: string; path: string; body: unknown }>;
  /** `capabilities` in `GET /api/v1/me` from now on (`undefined`: none). */
  setCapabilities(capabilities: unknown): void;
  /** The account a sign-in approved from now on is (another account on the same computer). */
  setUser(user: { id: string; name: string; email?: string }): void;
  /** Approves the sign-in waiting (false when none waits). */
  approve(): boolean;
  deny(): boolean;
  expire(): boolean;
  devices(): Array<{ user_code: string; state: string; client: unknown }>;
  /** The next request(s) of `method` whose path matches fail with `answer`. */
  failNext(method: string, path: RegExp, answer?: FakeShareAnswer): void;
  /** Every token stops working (as if revoked at the service). */
  revokeAll(): void;
  /** File uploads after the first `after` (default 0) wait until the returned function is called: an upload in progress. */
  holdUploads(options?: { after?: number }): () => void;
  /**
   * The service takes the share down (`removed`, with `reason`): nothing is served, its live revision's files are kept
   * aside and the rest deleted; false when there is none.
   */
  takeDown(id: string, reason?: string): boolean;
  /** The share's time is over now (with `expiry`): it ended a second ago; false when there is none. */
  runOut(id: string): boolean;
  /**
   * An admin restores a share taken down. `kept`: its files were still kept, so it is `live` again on the same revision
   * and link. Otherwise they are gone: `pending` again, with no files, until its owner shares it again.
   */
  restore(id: string, options?: { kept?: boolean }): boolean;
  close(): Promise<void>;
}

export function startFakeShareServer(options?: FakeShareOptions): Promise<FakeShareServer>;

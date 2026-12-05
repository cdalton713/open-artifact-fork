// Types of fake-share-server.mjs (a fake share service for tests).

export interface FakeShareOptions {
  /** Runtime versions with a viewer (default: 0.0.0 and 99.0.0, so any runtime fits). */
  viewers?: string[];
  /** Type ids that can be shared (default: the built-in ones). */
  types?: string[];
  limits?: Partial<{ share_bytes: number; file_bytes: number; files: number }>;
  accountLimits?: Partial<{ shares: number; total_bytes: number; share_bytes: number; file_bytes: number; files: number; new_shares_per_day: number; collections: number; new_collections_per_day: number }>;
  /** The most shares one collection lists (default 500): more is 413 `too_large` with `limit: "collection_items"`. */
  collectionItemsMax?: number;
  user?: { id: string; name: string };
  /** Device codes are approved at once. */
  autoApprove?: boolean;
  /** Seconds between polls the device start asks for (default 0.05). */
  interval?: number;
  /** Serve this as `/.well-known/open-artifacts` (a function is given the server's origin); none by default. */
  discovery?: unknown | ((origin: string) => unknown);
  /** Send this as `capabilities` in `GET /api/v1/me`; none by default (`setCapabilities` changes it). */
  capabilities?: unknown;
  /** `false`: an older service, without `live_url` (a PATCH with it is 400 `invalid_request`, answers lack it). Default true. */
  liveUrl?: boolean;
}

export interface FakeShareRequest {
  method: string;
  path: string;
  /** It carried a bearer token. */
  auth: boolean;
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
  /** Requests to the content origins a copy link names (each live revision has one, on 127.0.0.1). */
  contentRequests: FakeContentRequest[];
  shares: Map<string, { id: string; owner: string; status: string; title: string; type: string; allow_copy: boolean; visibility: 'link' | 'collection'; removed_reason?: string; live_url?: string | null; live: { id: string; viewer: string; type_release: string | null; files: Array<{ path: string; size: number; sha256: string; source?: string; content_type?: string }>; stored: Map<string, Uint8Array>; preview: Uint8Array | null; previewType?: 'image/png' | 'image/jpeg' } | null }>;
  /** The collections, by id; `items` holds every member listed (the answers show only the live ones). */
  collections: Map<string, { id: string; title: string; description: string | null; sections: string[]; cover: string | null; status: 'live' | 'revoked' | 'removed'; items: Array<{ share: string; section?: string }>; created_at: string; updated_at: string; removed_reason?: string }>;
  tokens: Map<string, unknown>;
  /** `capabilities` in `GET /api/v1/me` from now on (`undefined`: none). */
  setCapabilities(capabilities: unknown): void;
  /** Adds a live share of another person (which the caller can never list in a collection); returns its id. */
  addForeignShare(title?: string): string;
  /** The service takes a collection down (`removed`, with `reason`); false when there is none. */
  takeDownCollection(id: string, reason?: string): boolean;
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
  /** The service takes the share down (`removed`, with `reason`) and deletes its files; false when there is none. */
  takeDown(id: string, reason?: string): boolean;
  /** An admin restores a share taken down: `pending` again, with no files, until its owner shares it again. */
  restore(id: string): boolean;
  close(): Promise<void>;
}

export function startFakeShareServer(options?: FakeShareOptions): Promise<FakeShareServer>;

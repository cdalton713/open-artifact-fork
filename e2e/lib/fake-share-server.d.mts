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
}

export interface FakeShareRequest {
  method: string;
  path: string;
  /** It carried a bearer token. */
  auth: boolean;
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
  /** The API origin (`share.endpoint`), which also serves the share pages (`/a/<id>`) and `/device`. */
  origin: string;
  meta: { protocol: number; viewers: string[]; types: string[]; limits: { share_bytes: number; file_bytes: number; files: number }; share_origin: string; terms_url: string; privacy_url: string };
  requests: FakeShareRequest[];
  uploads: Array<{ share: string; content: string; path: string; bytes: number }>;
  shares: Map<string, { id: string; status: string; title: string; allow_copy: boolean; removed_reason?: string; live: { id: string; files: Array<{ path: string; size: number; sha256: string; source?: string; content_type?: string }>; preview: Uint8Array | null; previewType?: 'image/png' | 'image/jpeg' } | null }>;
  tokens: Map<string, unknown>;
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

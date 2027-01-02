// Types of fake-send-services.mjs (the services a doc is sent to, for tests).

/** A part of a multipart body: a text, or a file. */
export interface FakeSendPart {
  name: string;
  value?: string;
  filename?: string;
  type?: string;
  bytes?: Buffer;
}

export interface FakeSendRequest {
  method: string;
  /** Without the query. */
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | undefined>;
  bytes: Buffer;
  json?: any;
  form?: FakeSendPart[];
  fields?: Record<string, string>;
}

/** What every one of the fakes has. A `path` is the end of a request's path, or a pattern of it. */
export interface FakeSendServer {
  origin: string;
  requests: FakeSendRequest[];
  asked(path: string | RegExp, method?: string): FakeSendRequest[];
  /** The next request there (or the next `times`) is answered with `body` as JSON. */
  fail(path: string | RegExp, body: unknown, options?: { status?: number; times?: number; method?: string; headers?: Record<string, string> }): void;
  /** The next request there is read, does what it asks unless `made` is false (or a function, run instead), and is cut off. */
  drop(path: string | RegExp, options?: { made?: boolean | ((request: FakeSendRequest) => void); times?: number; method?: string }): void;
  /** The next request there waits to be released. */
  hold(path: string | RegExp, options?: { method?: string }): { arrived: Promise<FakeSendRequest>; release(): void };
  /** Every token it gave out, to look for in what the daemon says. */
  tokens(): string[];
  /** Every access token is over. */
  expireTokens(): void;
  close(): Promise<void>;
}

export interface FakeWechatOptions {
  appId?: string;
  appSecret?: string;
  /** The address it sees the caller at, and whether that is on the whitelist (default true). */
  ip?: string;
  allowed?: boolean;
  /** A draft takes only a cover uploaded as `thumb`. */
  thumbOnly?: boolean;
  /** Whether the account may open comments (default true). */
  comments?: boolean;
  /** Elements it takes out of a text without a word (`animate`). */
  removes?: string[];
  /** It writes SVG names in lower case. */
  lowers?: boolean;
}

export interface FakeWechat extends FakeSendServer {
  appId: string;
  appSecret: string;
  /** Drafts by `media_id`, as the service keeps them: pictures that are not its own are gone from `content`. */
  drafts: Map<string, Record<string, any>>;
  materials: Map<string, { type: 'image' | 'thumb'; bytes: Buffer; url: string }>;
  /** The text's pictures by their address. */
  pictures: Map<string, Buffer>;
  state: { ip: string; allowed: boolean; thumbOnly: boolean; comments: boolean; removes: string[]; lowers: boolean };
  /** Every token is unknown: 40001. */
  forgetTokens(): void;
  removeDraft(mediaId: string): boolean;
  removeMaterial(mediaId: string): boolean;
}

export interface FakeFeishuOptions {
  appId?: string;
  appSecret?: string;
  /** Who signs in. */
  name?: string;
  /** Redirect addresses that are registered; any `http://localhost:<port>/…` when not given. */
  redirects?: string[] | null;
  /** Folders the person may add to, besides their own space. */
  folders?: string[];
  /** How many times an import answers that it is at work (default 1). */
  polls?: number;
}

export interface FakeFeishu extends FakeSendServer {
  appId: string;
  appSecret: string;
  docs: Map<string, { name: string; folder: string; bytes: Buffer }>;
  files: Map<string, { name: string; bytes: Buffer }>;
  folders: Set<string>;
  /** `refuse`: the person says no at the sign-in. `jobStatus`, `jobError`, `extra`: how the next imports end. */
  state: { refuse: boolean; polls: number; jobStatus: number; jobError: string; extra: string[]; name: string; redirects: string[] | null };
  /** Neither kind of token works any more. */
  revokeAll(): void;
}

export interface FakeGoogleOptions {
  clientId?: string;
  clientSecret?: string;
  email?: string;
  /** Whether the project's Drive API is on (default true). */
  apiOn?: boolean;
  /** How many looks at a doc after an upload still see its time move (default 0). */
  settle?: number;
}

export interface FakeGoogleFile {
  name: string;
  bytes: Buffer;
  version: number;
  modifiedTime: string;
  trashed: boolean;
}

export interface FakeGoogle extends FakeSendServer {
  clientId: string;
  clientSecret: string;
  files: Map<string, FakeGoogleFile>;
  sessions: Map<string, { fileId?: string; total: number; received: Buffer; done: string | null }>;
  /** `refuse`: the person says no at the sign-in. `scope`: what they allow instead. `wrongSession`: an upload address elsewhere. */
  state: { refuse: boolean; scope: string | null; email: string; apiOn: boolean; settle: number; wrongSession: boolean };
  revokeAll(): void;
  /** Someone edits a doc in the browser. */
  changeDoc(id: string): void;
  /** Only its `version` moves: nobody changed it. */
  touchDoc(id: string): void;
  trash(id: string): void;
  remove(id: string): boolean;
  /** The next upload breaks off after so many bytes, which its session keeps. */
  cutUpload(bytes: number): void;
}

/** How a real kind of server behaves: only what the specification demands, WordPress, a static site's, or all of docs/integrating/blog-endpoint.md. */
export type FakeMicropubMode = 'plain' | 'wordpress' | 'static' | 'full';

export interface FakeMicropubOptions {
  /** `full` when not given. */
  mode?: FakeMicropubMode;
  token?: string;
  /** Where files go: this server, another one (another port, which is another host), or nowhere. */
  media?: 'same' | 'other' | 'none';
  /** Stands over the parts of the description `full` gives of itself (`open-artifacts`). */
  describe?: Record<string, unknown>;
}

export interface FakeMicropubPost {
  number: number;
  slug: string;
  draft: boolean;
  /** The `mp-destination` it was made with. */
  destination?: string;
  /** As sent, without `post-status` and the commands to the server (`mp-…`). */
  properties: Record<string, any[]>;
  made: string;
  updated: string;
  /** The key that opens it as a draft. */
  preview: string;
}

export interface FakeMicropub extends FakeSendServer {
  mode: FakeMicropubMode;
  token: string;
  /** What a target has as its `endpoint`. */
  endpoint: string;
  /** By number. */
  posts: Map<number, FakeMicropubPost>;
  /** By the end of their address; `name` is what the sender called the file. */
  files: Map<string, { name: string; type: string; bytes: Buffer }>;
  /** `scope`: false when the token allows nothing. `config`: parts over its answer to `q=config`. `location`: false when it forgets the header. `relative`: addresses without the host. */
  state: { token: string; scope: boolean; config: Record<string, unknown> | undefined; location: boolean; relative: boolean; source: boolean; update: boolean; videos: boolean; maxBytes: number };
  /** The server its files go to: itself, unless `media` is 'other'. */
  media: Pick<FakeSendServer, 'origin' | 'requests' | 'asked' | 'fail' | 'drop' | 'hold'>;
  postAt(address: string): FakeMicropubPost | undefined;
  addressOf(post: FakeMicropubPost): string;
  /** A person writes in the site's editor. */
  changePost(address: string, properties: Record<string, unknown[]>): void;
  /** A person publishes a draft; the address it has then. */
  publishPost(address: string): string;
  removePost(address: string): boolean;
}

export interface FakeSendServices {
  wechat: FakeWechat;
  feishu: FakeFeishu;
  google: FakeGoogle;
  micropub: FakeMicropub;
  /** The variables that point a daemon at Feishu and Google; WeChat's address is its target's `apiBase` setting, the site's its `endpoint`. */
  env: { OPEN_ARTIFACTS_SEND_FEISHU_URL: string; OPEN_ARTIFACTS_SEND_GOOGLE_URL: string };
  close(): Promise<void>;
}

export function startFakeWechat(options?: FakeWechatOptions): Promise<FakeWechat>;
export function startFakeFeishu(options?: FakeFeishuOptions): Promise<FakeFeishu>;
export function startFakeGoogle(options?: FakeGoogleOptions): Promise<FakeGoogle>;
export function startFakeMicropub(options?: FakeMicropubOptions): Promise<FakeMicropub>;
export function startFakeSendServices(options?: { wechat?: FakeWechatOptions; feishu?: FakeFeishuOptions; google?: FakeGoogleOptions; micropub?: FakeMicropubOptions }): Promise<FakeSendServices>;

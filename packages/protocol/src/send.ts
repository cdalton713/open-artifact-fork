/**
 * Sending an artifact to another service: a doc into the drafts of a WeChat Official Account, a Feishu doc or a Google
 * Doc, a post on a blog or website that speaks Micropub, or whatever a program of the person's own does with it.
 *
 * Two halves that know nothing of each other:
 *
 * - *conversion* is the type's: its `export` action writes the artifact in a format ({@link SendFormat}). A type can be
 *   sent to a target when its `export` action's `format` lists the target's format; nothing here names a type. The
 *   `article` format ({@link SendArticle}) is for services that take the text into an editor of their own;
 * - *delivery* is the daemon's: the targets the person set up ({@link SendTargetConfig}, kept in `send.json`, mode
 *   0600), their keys and sign-ins, the call to the service and the record of what was sent. No page and no agent sees
 *   a key.
 *
 * A target is a service the daemon knows ({@link SEND_PROVIDERS}) or a program of the person's ({@link SEND_COMMAND}).
 *
 * Sending is one way: what someone changes on the other side does not come back. (An app that embeds the Shell has
 * *destinations* of its own, {@link HostDestination}: those ask the agent to do something, and are not this.)
 *
 * Everything here is platform neutral: no Node or DOM APIs.
 */

import type { KeyStorageView } from './key-storage.ts';

// ---- formats --------------------------------------------------------------------------------------------------------

/** What a type's `export` action can write for a target. */
export type SendFormat = 'article' | 'docx' | 'markdown' | 'html' | 'pdf' | 'text';
/** Every {@link SendFormat}. */
export const SEND_FORMATS: readonly SendFormat[] = Object.freeze(['article', 'docx', 'markdown', 'html', 'pdf', 'text']);
export const isSendFormat = (value: unknown): value is SendFormat => typeof value === 'string' && (SEND_FORMATS as readonly string[]).includes(value);

/** What the pictures of an article must be, as the service takes them. */
export interface ArticlePictureLimits {
  /** The types it takes; a picture of another type (an SVG always) becomes a PNG or a JPEG. */
  types: string[];
  /** The largest file, bytes: a larger one is made smaller. */
  maxBytes?: number;
  /** The widest picture, pixels. */
  maxWidth?: number;
}

/** Which uploaded videos go along with an article as files: they are never converted, so one that does not fit stays behind. */
export interface ArticleVideoLimits {
  /** `video/mp4`, `video/webm`. */
  types: string[];
  /** The largest file, bytes. */
  maxBytes?: number;
}

/** What the `export` action takes besides `tab` when its `format` is `article`; `out` is then a folder. */
export interface ArticleOptions {
  pictures: ArticlePictureLimits;
  /** `notes`: links leave the text for a numbered list at the end (a service that takes them out); `keep`: they stay. */
  links: 'notes' | 'keep';
  /**
   * `styled` (the default): every tag carries its own style, for an editor that takes nothing else. `plain`: the tags
   * alone, for a site whose own pages say how a text looks.
   */
  look?: 'styled' | 'plain';
  /** Also the text as Markdown, {@link SendArticle.markdown}. */
  markdown?: boolean;
  /** Without it no video goes along: a line of text stands for each. */
  videos?: ArticleVideoLimits;
}

/** How an article's HTML and Markdown name a picture until it has an address: `<img src="oa-picture:p1">`. */
export const ARTICLE_PICTURE_SCHEME = 'oa-picture:';
/**
 * The same for a video. In HTML it is always exactly
 * `<video src="oa-video:v1" controls preload="metadata"><a href="oa-video:v1">▶ its name</a></video>`, in Markdown
 * `[▶ its name](oa-video:v1)`, so that whoever sends it can put the name alone where the video is not taken.
 */
export const ARTICLE_VIDEO_SCHEME = 'oa-video:';

/** A picture of an article, in its folder. */
export interface SendArticlePicture {
  /** `p1`, `p2`, …, as the HTML names it. */
  name: string;
  /** A fingerprint of what it shows: the same picture has the same key every time. */
  key: string;
  /** Its file, relative to the folder: `pictures/p1.png`. */
  file: string;
  mime: string;
  bytes: number;
  alt: string;
  w: number;
  h: number;
  /** A formula of the text: a picture that says nothing by itself, so not one for a cover. */
  formula?: boolean;
}

/** A video of an article, in its folder. */
export interface SendArticleVideo {
  /** `v1`, `v2`, …, as the text names it. */
  name: string;
  /** A fingerprint of the file. */
  key: string;
  /** Its file, relative to the folder: `videos/v1.mp4`. */
  file: string;
  mime: string;
  bytes: number;
  /** What the text calls it. */
  title: string;
}

/** Something that did not go along, or was simplified. */
export interface SendNote {
  code: 'dropped' | 'kept_as_text' | 'warning';
  /** `image`, `chart`, `video`, … or, for a warning, a sentence. */
  what: string;
  count: number;
}

/** `article.json` in the folder an `article` export writes, beside its pictures. */
export interface SendArticle {
  v: 1;
  title: string;
  /** The first words of the text, up to 120 characters. */
  digest: string;
  language: string;
  /**
   * The body, pictures as {@link ARTICLE_PICTURE_SCHEME}. `styled`: inline styles only, no `<style>`, `class`, `id` or
   * script. `plain`: no style at all; the only classes and ids are a code block's `language-…` and those of footnotes.
   * A page's article part has the look the page gave it, whichever was asked for: inline styles and SVG, whose
   * `<image href>` and `url(…)` name pictures too, and an `id` only where something refers to it.
   */
  html: string;
  /** With {@link ArticleOptions.markdown}: the same text as Markdown (CommonMark, GFM tables and task lists, `[^1]` footnotes), without any HTML. */
  markdown?: string;
  /** How many characters a reader sees. */
  characters: number;
  pictures: SendArticlePicture[];
  /** With {@link ArticleOptions.videos}: the videos that go along. */
  videos?: SendArticleVideo[];
  notes: SendNote[];
}

/** What the `export` action answers for `{facts: true}`: what a send form shows. No file is written. */
export interface SendDocFacts {
  title: string;
  digest: string;
  /** The parts that can be sent on their own (a doc's tabs), in order; empty when there is one. */
  tabs: { id: string; name: string }[];
  /** That one's id: what was sent of it is still its own once there are more parts, or no others any more. */
  only?: string;
  /** The uploaded pictures in the text, in order: what a cover can be picked from. */
  pictures: { ref: string; alt: string; w: number; h: number }[];
  /** What the doc says of itself (tags, a summary, where the original is), by name: {@link sendFieldFrom} fills fields with it. */
  properties?: Record<string, string>;
}

// ---- services -------------------------------------------------------------------------------------------------------

/** One choice of a setting or a field. */
export interface SendChoice {
  id: string;
  label: string;
}

/** What the person fills in once, when they set a target up. */
export interface SendSetting {
  name: string;
  label: string;
  /** Kept as a secret: shown by its last four characters, never answered. */
  secret?: boolean;
  required?: boolean;
  /** It says where the secrets go: changing it drops those already kept, unless they are given again. */
  binds?: boolean;
  help?: string;
  placeholder?: string;
  choices?: SendChoice[];
  /** Used when it is not given. */
  default?: string;
  /** It is a web address: `http(s)://…`. */
  address?: true;
}

/** What the person fills in for each send. `title` is not one of them: every send has it. */
export interface SendField {
  name: string;
  label: string;
  /** `picture`: a value of {@link SendPictureRef}. */
  type: 'text' | 'textarea' | 'picture' | 'switch' | 'choice';
  required?: boolean;
  /** Characters. */
  maxLength?: number;
  help?: string;
  choices?: SendChoice[];
  /** A `switch` that is on until someone turns it off. */
  default?: true;
  /** It counts only where a send makes something new: a form that updates does not show it, and what it says is ignored. */
  newOnly?: true;
  /** A `text` that has to be a web address. Anything else is refused before a file goes up. */
  format?: 'url';
}

/**
 * How a `picture` field names its picture: `blob/<id>` (an upload of the artifact), `file/<path>` (a file of its folder,
 * by relative path), `upload/<id>` (what `send.upload` answered) or, from an agent or the command line, the absolute
 * path of a file.
 */
export type SendPictureRef = string;

/** Whether a picture is the artifact's own, an upload or a file of its folder: there for the next send too. */
export const isOwnSendPicture = (ref: string): boolean => /^(?:\/?_?blob\/[0-9a-f]{32}|file\/.+)$/.test(ref);

/** A service the daemon can send to. Labels are English; the pages have their own words for the ones they know. */
export interface SendProviderInfo {
  id: string;
  label: string;
  format: SendFormat;
  /** `format` is `article`: how the article is made for it. */
  article?: ArticleOptions;
  /** The longest title, characters. */
  titleMax?: number;
  settings: SendSetting[];
  fields: SendField[];
  /** Whether a send can replace what an earlier one made; `none`: each makes a new one. */
  update: 'replace' | 'none';
  /** The person also signs in at the service, in a browser on this computer. */
  signIn?: boolean;
  /** What a send leaves there. */
  leaves: 'draft' | 'document';
  /** Where its keys come from. */
  consoleUrl?: string;
}

/** The services the daemon knows. */
export const SEND_PROVIDERS: readonly SendProviderInfo[] = Object.freeze([
  {
    id: 'wechat',
    label: 'WeChat Official Account',
    format: 'article',
    // `media/uploadimg` takes JPEG and PNG under 1 MB.
    article: { pictures: { types: ['image/png', 'image/jpeg'], maxBytes: 1_000_000, maxWidth: 2160 }, links: 'notes' },
    titleMax: 64,
    settings: [
      { name: 'appId', label: 'AppID', required: true, binds: true, placeholder: 'wx…' },
      { name: 'appSecret', label: 'AppSecret', required: true, secret: true },
      { name: 'apiBase', label: 'API address', binds: true, placeholder: 'https://api.weixin.qq.com', default: 'https://api.weixin.qq.com', help: 'Only for a proxy of your own with a fixed IP address.' },
    ],
    fields: [
      { name: 'author', label: 'Author', type: 'text', maxLength: 16 },
      { name: 'digest', label: 'Summary', type: 'textarea', maxLength: 120 },
      { name: 'cover', label: 'Cover', type: 'picture', help: 'The first picture of the text when none is chosen.' },
      { name: 'sourceUrl', label: 'Original link', type: 'text', maxLength: 1000, format: 'url' },
      { name: 'comments', label: 'Open comments', type: 'switch', default: true },
      { name: 'fansOnly', label: 'Only followers can comment', type: 'switch', help: 'Counts only while comments are open.' },
    ],
    update: 'replace',
    leaves: 'draft',
    consoleUrl: 'https://developers.weixin.qq.com/platform/',
  },
  {
    id: 'feishu',
    label: 'Feishu / Lark',
    format: 'docx',
    settings: [
      { name: 'region', label: 'Region', binds: true, default: 'feishu', choices: [{ id: 'feishu', label: 'Feishu (feishu.cn)' }, { id: 'lark', label: 'Lark (larksuite.com)' }] },
      { name: 'appId', label: 'App ID', required: true, binds: true, placeholder: 'cli_…' },
      { name: 'appSecret', label: 'App Secret', required: true, secret: true },
      { name: 'folder', label: 'Folder', help: 'The token at the end of a folder’s address. Your own space when empty.' },
    ],
    fields: [],
    update: 'none',
    signIn: true,
    leaves: 'document',
    consoleUrl: 'https://open.feishu.cn/app',
  },
  {
    id: 'google',
    label: 'Google Docs',
    format: 'docx',
    settings: [
      { name: 'clientId', label: 'OAuth client ID', required: true, binds: true, placeholder: '….apps.googleusercontent.com' },
      { name: 'clientSecret', label: 'OAuth client secret', required: true, secret: true },
    ],
    fields: [],
    update: 'replace',
    signIn: true,
    leaves: 'document',
    consoleUrl: 'https://console.cloud.google.com/apis/credentials',
  },
  {
    // A blog or a website that speaks Micropub (https://www.w3.org/TR/micropub/). What one takes besides this is in its
    // own answer to `q=config` ({@link SendSiteDescription}); these are the values for a site that does not say.
    id: 'micropub',
    label: 'Blog or website',
    format: 'article',
    article: {
      // 2 MB is the largest upload of a PHP server nobody has configured.
      pictures: { types: ['image/png', 'image/jpeg', 'image/gif'], maxBytes: 2_000_000, maxWidth: 2160 },
      links: 'keep',
      look: 'plain',
      markdown: true,
      videos: { types: ['video/mp4', 'video/webm'] },
    },
    settings: [
      { name: 'endpoint', label: 'Endpoint address', required: true, binds: true, address: true, placeholder: 'https://example.com/micropub', help: 'The address of the site’s Micropub endpoint.' },
      { name: 'token', label: 'Token', required: true, secret: true },
    ],
    fields: [
      { name: 'digest', label: 'Summary', type: 'textarea', maxLength: 500 },
      { name: 'tags', label: 'Tags', type: 'text', maxLength: 500, help: 'Separated by commas.' },
      { name: 'cover', label: 'Cover', type: 'picture' },
      { name: 'slug', label: 'Address name', type: 'text', maxLength: 200, help: 'The end of the post’s address. The site picks one when empty.' },
      { name: 'publish', label: 'Publish at once', type: 'switch', newOnly: true, help: 'Off: the site keeps it as a draft.' },
    ],
    update: 'replace',
    leaves: 'document',
  },
] satisfies SendProviderInfo[]);

export const sendProviderOf = (id: string | undefined): SendProviderInfo | undefined => SEND_PROVIDERS.find((provider) => provider.id === id);

/**
 * Whether a send to this target ends in a draft at a service the daemon knows, in the person's own account, for them to
 * publish. An agent the person asks may send there at every access level. What a program says of itself does not count.
 */
export const sendsDraftOnly = (target: Pick<SendTargetConfig, 'provider'>): boolean => sendProviderOf(target.provider)?.leaves === 'draft';

// ---- targets --------------------------------------------------------------------------------------------------------

/** The name a target may have. */
export const SEND_TARGET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A target as `send.json` keeps it: exactly one of `provider` and `command`. */
export interface SendTargetConfig {
  /** A service of {@link SEND_PROVIDERS}. */
  provider?: string;
  /** A program of the person's and its first arguments, never run through a shell. */
  command?: string[];
  /** What lists call it. */
  label?: string;
  /** With `command`: the format it takes; `markdown` by default. */
  format?: SendFormat;
  settings?: Record<string, string>;
  /** Literal values or `${NAME}`, read from the environment when it runs. A command has one, `key`. */
  secrets?: Record<string, string>;
  /**
   * The person lets agents send here when they ask one to, whatever `agentAccess` is. Written by `send.agent` only, never
   * from an agent's session; it goes when the target is changed to another account or program.
   */
  agentMaySend?: boolean;
  /**
   * The host a site takes files at, when that is not its endpoint's own: the token goes there too, so the person saw it
   * in a test first. Written by a test that passes, never by a request; it goes when the target is changed.
   */
  mediaHost?: string;
}

/**
 * Whether an agent may send to a target when the person asks it to, and why: a send there only makes a `draft` (at every
 * access level, {@link sendsDraftOnly}), the person's agent `access` lets agents share, or they `allowed` this target
 * ({@link SendTargetConfig.agentMaySend}). Otherwise it is `refused`.
 */
export type SendAgentLeave = 'draft' | 'access' | 'allowed' | 'refused';

/**
 * Whether a site keeps a post that is sent as a draft from being read. `unknown`: it does not say, so it may publish the
 * post at once (most do that when they do not know drafts); a form warns before the first send.
 */
export type SendDrafts = 'yes' | 'no' | 'unknown';

/** `send.json`. */
export interface SendConfig {
  targets: Record<string, SendTargetConfig>;
}

/** A secret as lists show it. */
export interface SendSecretView {
  /** Its last four characters, for a literal of twelve or more. */
  hint?: string;
  /** The variable it is read from, and whether that is set. */
  env?: { name: string; set: boolean };
}

/** A target as lists show it: never a secret. */
export interface SendTargetView {
  name: string;
  label: string;
  provider?: string;
  command?: string[];
  format: SendFormat;
  settings: Record<string, string>;
  secrets: Record<string, SendSecretView>;
  titleMax?: number;
  fields: SendField[];
  update: 'replace' | 'none';
  leaves: 'draft' | 'document';
  /** For a blog or website: whether it keeps drafts. */
  drafts?: SendDrafts;
  /** For a service the person signs in to. */
  signIn?: {
    state: 'out' | 'in' | 'expired';
    /** Who signed in, when the service says. */
    account?: string;
    /** The callback address, which some services want registered first. */
    callback: string;
  };
  /** Whether an agent may send here; absent where the daemon does not say. */
  agent?: SendAgentLeave;
  /** It can be sent to now; else {@link problem} says what is missing. */
  ready: boolean;
  problem?: string;
}

// ---- a program of the person's --------------------------------------------------------------------------------------

/**
 * How a program is run:
 *
 * ```text
 * <command> describe     standard input: {"v": 1, "config": {...}}
 *   → standard output: one SendCommandDescription as JSON
 *
 * <command> run          standard input: one SendCommandRequest
 *   → standard output, one JSON object a line (SendCommandLine):
 *       {"progress": {"step": "Uploading pictures", "done": 1, "total": 5}}
 *       {"result": {"id": "…", "url": "…", "state": "created"}}
 *     or {"error": {"code": "bad_credentials", "message": "…", "fix": "…"}}
 * ```
 *
 * The key is in the environment variable {@link SEND_KEY_ENV}: never an argument, never in standard input. As with a
 * media source's command, the program runs in a new empty folder with only the environment a command line needs, in a
 * process group of its own that a cancel or the time limit ends whole, never through a shell.
 */
export const SEND_COMMAND = Object.freeze({ describe: 'describe', run: 'run', version: 1 } as const);
export const SEND_KEY_ENV = 'OPEN_ARTIFACTS_SEND_KEY';

/** What `<command> describe` answers; all of it optional. */
export interface SendCommandDescription {
  label?: string;
  format?: SendFormat;
  article?: ArticleOptions;
  titleMax?: number;
  fields?: SendField[];
  update?: 'replace' | 'none';
  leaves?: 'draft' | 'document';
}

/** `<command> run`'s standard input. */
export interface SendCommandRequest {
  v: 1;
  config: Record<string, string>;
  doc: { title: string; language: string; artifact: string; tab?: string };
  /** For `article`, `path` is `article.json`, whose pictures are {@link pictures}. */
  file: { path: string; mime: string; format: SendFormat };
  pictures?: (Omit<SendArticlePicture, 'file'> & { path: string })[];
  /** A `picture` field's value is a file's path here. */
  fields: Record<string, string | boolean>;
  /** What an earlier send made, when this one is to replace it. */
  previous: { id: string; url?: string } | null;
}

export type SendCommandLine =
  | { progress: { step?: string; done?: number; total?: number } }
  | { result: { id?: string; url?: string; state: SendResult['state']; notes?: SendNote[] } }
  | { error: { code: string; message: string; fix?: string } };

// ---- a blog or website ----------------------------------------------------------------------------------------------

/** Where a site's answer to `q=config` holds its {@link SendSiteDescription}. */
export const SEND_SITE_KEY = 'open-artifacts';

/** The Micropub properties a site may say it honours ({@link SendSiteDescription.properties}): what the form then shows. */
export const SEND_SITE_PROPERTIES = Object.freeze(['summary', 'category', 'featured', 'mp-slug', 'post-status'] as const);

/** What a site says of itself; all of it optional but `v`. A version this one does not know is not read at all. */
export interface SendSiteDescription {
  v: 1;
  label?: string;
  /** Which of the two texts it uses. `html`: no Markdown is sent. `markdown`: both, and what Markdown cannot say is told. */
  body?: 'html' | 'markdown';
  pictures?: ArticlePictureLimits;
  /** `false`: it takes none. */
  videos?: ArticleVideoLimits | false;
  titleMax?: number;
  /** Of {@link SEND_SITE_PROPERTIES}, the ones it honours. Given without `post-status`, it keeps no drafts. */
  properties?: string[];
  update?: 'replace' | 'none';
  /** It honours `Idempotency-Key`: a post whose answer was lost may be sent again with the same key. */
  idempotency?: boolean;
  /** Its own fields; each goes into `properties` by its name. */
  fields?: SendField[];
}

/** What a test of a blog or website found, for the person. */
export interface SendSiteFacts {
  label?: string;
  drafts: SendDrafts;
  /** The host the files go to; absent when the site takes none. */
  mediaHost?: string;
}

/** One thing `send.check` tried at a site. `unsupported`: the site may leave it out. */
export interface SendCheckStep {
  id: 'config' | 'token' | 'picture' | 'video' | 'create' | 'draft' | 'source' | 'update' | 'address' | 'missing';
  state: 'pass' | 'unsupported' | 'fail';
  /** What was seen, in a sentence. */
  detail: string;
}

// ---- a send ---------------------------------------------------------------------------------------------------------

/** The action the agent calls (`Artifact {action: "call", url, name: "send"}`), answered by the daemon. */
export const SEND_ACTION = 'send';

/** `POST /api/open-artifacts.send.start`. The agent's `send` action takes the same without `artifact`. */
export interface SendRequest {
  artifact: string;
  /** The target's name. */
  to: string;
  /** A part by its id or name; `all` is the whole doc. Default: the only part, or the first. */
  tab?: string;
  title?: string;
  fields?: Record<string, string | boolean>;
  /** Default: `update` when the target can and this part was sent there before, else `new`. */
  mode?: 'new' | 'update';
  /** Replace it even though it was changed there since. */
  force?: boolean;
}

export const SEND_ERROR_CODES = Object.freeze([
  'invalid_request', 'missing_field', 'not_found', 'not_granted', 'unsupported', 'busy', 'needs_sign_in', 'bad_credentials', 'ip_not_allowed',
  'too_large', 'previous_gone', 'remote_changed', 'rate_limited', 'cancelled', 'timeout', 'uncertain', 'upstream_error',
] as const);
/** `uncertain`: the connection broke after the request went out, so the service may have made it all the same. */
export type SendErrorCode = (typeof SEND_ERROR_CODES)[number];

export interface SendError {
  code: SendErrorCode;
  /** What happened, for a person. English; pages say the ones they know in their own words, from `code` and `data`. */
  message: string;
  /** What to do about it. */
  fix?: string;
  data?: {
    /** `ip_not_allowed`: the address the service saw. */
    ip?: string;
    /** `missing_field`, `too_large`, `invalid_request`: which one (`title`, `text`, `pictures`, or a field's name). */
    field?: string;
    limit?: number;
    actual?: number;
    /** `invalid_request`: what the field has to be ({@link SendField.format}). */
    expected?: 'url';
    /** What the service itself answered. */
    upstream?: { code?: string | number; message?: string };
  };
}

export interface SendResult {
  state: 'draft' | 'created' | 'updated';
  /** Where to open it; for WeChat, the account's own site (a draft has no address). */
  url?: string;
  notes: SendNote[];
}

/** Where a send stands. `convert` is the type's part; the others are the service's. */
export type SendStep = 'convert' | 'check' | 'connect' | 'pictures' | 'upload' | 'create' | 'wait';

export interface SendRun {
  id: string;
  artifact: string;
  to: string;
  /** The target's label when it began. */
  label: string;
  state: 'running' | 'done' | 'failed' | 'cancelled';
  step?: SendStep;
  /** A program's own words for the step. */
  stepText?: string;
  done?: number;
  total?: number;
  startedAt: string;
  endedAt?: string;
  result?: SendResult;
  error?: SendError;
  /** Of one that did not end well: how many files it left at the service that the next send uses again. */
  kept?: number;
}

/** What a send left there, kept for the next one (outside the artifact's folder). */
export interface SendRecord {
  to: string;
  /** The part that was sent; absent for the whole. */
  tab?: string;
  /** The part the whole was then, when it had no other ({@link SendDocFacts.only}). */
  only?: string;
  remote: {
    id: string;
    url?: string;
    /** The service's own version of it, to tell whether someone changed it there. */
    version?: string;
    /** What a provider keeps for itself (a cover's id at the service, by its key). */
    keep?: Record<string, string>;
  };
  title: string;
  fields: Record<string, string | boolean>;
  at: string;
}

/** `Library` events. `send/changed`: the targets or a sign-in changed; read `send.list` again. */
export type SendLibraryEvent = { type: 'send/progress'; artifactId: string; run: SendRun } | { type: 'send/changed' };

// ---- the person's routes --------------------------------------------------------------------------------------------

/**
 * After `/api/open-artifacts.`, also in `LIBRARY_ROUTES`. Setting a target up, testing it, signing in and letting agents
 * send there are the person's at every agent access level: refused from another origin and inside an agent's session.
 * Starting a send is delegated as {@link SendAgentLeave} says. Each write is an `audit:` line, and no answer carries a
 * secret.
 */
export const SEND_LIBRARY_ROUTES = Object.freeze({
  /** `GET` → {@link SendListResponse}. */
  sendList: 'send.list',
  /** `POST` {@link SendSetRequest} → {@link SendListResponse}. */
  sendSet: 'send.set',
  /** `POST` {@link SendTargetRequest} → {@link SendListResponse}. */
  sendRemove: 'send.remove',
  /** `POST` {@link SendTestRequest} → {@link SendTestResult}. */
  sendTest: 'send.test',
  /** `POST` {@link SendCheckRequest} → {@link SendCheckResult}: tries a blog's or website's endpoint. It leaves a post there. */
  sendCheck: 'send.check',
  /** `POST` {@link SendTargetRequest} → {@link SendSignInResponse}: the address to open in a browser. */
  sendSignIn: 'send.signin',
  /** `POST` {@link SendTargetRequest} → {@link SendListResponse}. */
  sendSignOut: 'send.signout',
  /** `POST` {@link SendAgentRequest} → {@link SendListResponse}: lets agents send to a target, or no longer. */
  sendAgent: 'send.agent',
  /** `GET ?code&state` (a page): where the service sends the browser back. Its `state` works once. */
  sendCallback: 'send.callback',
  /**
   * `GET ?artifact=<id>&tab=<id>` → {@link SendFactsResponse}; refused with `unsupported` for an artifact that cannot be
   * sent. With `&probe=1` that is an answer too ({@link SendNowhere}, 200): a page asks it of every artifact, and a
   * refusal is an error in the browser's console.
   */
  sendFacts: 'send.facts',
  /** `GET ?artifact=<id>&ref=<SendPictureRef>` → the picture's bytes, for the form. */
  sendPicture: 'send.picture',
  /** `POST` (the picture's bytes, with its `content-type`; up to 10 MB) → {@link SendUploadResponse}. */
  sendUpload: 'send.upload',
  /** `POST` {@link SendRequest} → {@link SendRun}, at once; `send/progress` tells the rest. */
  sendStart: 'send.start',
  /** `GET ?id=<run>` → {@link SendRun}. */
  sendRun: 'send.run',
  /** `POST` {@link SendCancelRequest} → {@link SendRun}. */
  sendCancel: 'send.cancel',
} as const);

export interface SendListResponse {
  targets: SendTargetView[];
  providers: readonly SendProviderInfo[];
  /** Where this computer keeps the targets' keys. */
  keys?: KeyStorageView;
}

/** Adds a target or changes one. A secret left out is kept, unless a setting that `binds` it (or `command`) changed. */
export interface SendSetRequest {
  name: string;
  target: SendTargetConfig;
  /** Refuse when the name is taken. */
  add?: boolean;
}

export interface SendTargetRequest {
  name: string;
}

export interface SendAgentRequest {
  name: string;
  /** Whether agents may send there when the person asks them to. */
  allowed: boolean;
}

/** A saved target by name, or one as the form has it now (`name` too when it is being changed: its kept secrets are used). */
export interface SendTestRequest {
  name?: string;
  target?: SendTargetConfig;
}

export interface SendTestResult {
  ok: boolean;
  /** What a program says of itself. */
  description?: SendCommandDescription;
  /** What a blog or website says of itself. */
  site?: SendSiteFacts;
  error?: SendError;
}

export interface SendCheckRequest {
  name: string;
  /** Go on where the site does not say that it keeps drafts: the post of the check may then be read by anyone. */
  publish?: boolean;
}

export interface SendCheckResult {
  /** Nothing failed. */
  ok: boolean;
  steps: SendCheckStep[];
  /** The post it left there. */
  url?: string;
  error?: SendError;
}

export interface SendSignInResponse {
  url: string;
}

/** What `send.facts` answers with `probe=1` for an artifact that cannot be sent to another service. */
export interface SendNowhere {
  /** Why, in words. */
  unsupported: string;
}

export interface SendFactsResponse {
  facts: SendDocFacts;
  /** The targets this artifact can go to: its type exports their format. */
  targets: SendTargetView[];
  /** The last send of this part to each target, by the target's name. */
  last: Record<string, Pick<SendRecord, 'title' | 'fields' | 'at'> & { url?: string }>;
  /** The latest send of this artifact to each target since the daemon started, by the target's name. */
  runs: Record<string, SendRun>;
}

export interface SendUploadResponse {
  ref: SendPictureRef;
}

export interface SendCancelRequest {
  id: string;
}

// ---- checks ---------------------------------------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isLine = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value);

/** How long a title or a field is, as the services count it: in characters, not UTF-16 units. */
export const sendLength = (text: string): number => [...text].length;

/** What is wrong with a target a request gives, or null. */
export function sendTargetProblem(value: unknown): string | null {
  if (!isRecord(value)) return 'target: an object.';
  const { provider, command, label, format, settings, secrets } = value;
  if ((provider === undefined) === (command === undefined)) return 'target: give provider or command, one of them.';
  if (label !== undefined && !isLine(label, 80)) return 'target.label: one line of up to 80 characters.';
  for (const [field, map] of [['settings', settings], ['secrets', secrets]] as const) {
    if (map !== undefined && (!isRecord(map) || Object.values(map).some((v) => typeof v !== 'string' || v.length > 4096))) return `target.${field}: an object of texts.`;
  }
  if (command !== undefined) {
    if (!Array.isArray(command) || !command.length || command.length > 32 || command.some((word) => typeof word !== 'string' || !word || word.length > 4096)) return 'target.command: the program and its arguments, a list of texts.';
    if (format !== undefined && !isSendFormat(format)) return `target.format: ${SEND_FORMATS.join(', ')}.`;
    const other = Object.keys((secrets as Record<string, string>) ?? {}).find((name) => name !== 'key');
    return other ? `target.secrets.${other}: a program has one secret, key.` : null;
  }
  const info = typeof provider === 'string' ? sendProviderOf(provider) : undefined;
  if (!info) return `target.provider: ${SEND_PROVIDERS.map((p) => p.id).join(', ')}.`;
  if (format !== undefined) return 'target.format: only a program has one.';
  for (const [map, secret] of [[settings, false], [secrets, true]] as const) {
    for (const [name, text] of Object.entries((map as Record<string, string>) ?? {})) {
      const setting = info.settings.find((s) => s.name === name);
      const at = `target.${secret ? 'secrets' : 'settings'}.${name}`;
      if (!setting) return `${at}: ${info.label} has no such setting.`;
      if (!!setting.secret !== secret) return `${at}: ${secret ? 'it is not a secret, give it in settings' : 'it is a secret, give it in secrets'}.`;
      if (/[\u0000-\u001f\u007f]/.test(text)) return `${at}: one line.`;
      if (setting.choices && text && !setting.choices.some((choice) => choice.id === text)) return `${at}: ${setting.choices.map((choice) => choice.id).join(', ')}.`;
    }
  }
  return null;
}

/** Whether a text is a whole web address, `http://…` or `https://…`: what a person pastes, not what a browser would make of it. */
export const isSendAddress = (text: string): boolean => /^https?:\/\/[^\s/?#]/i.test(text) && URL.canParse(text);

const tooLong = (field: string, label: string, limit: number, actual: number): SendError => ({
  code: 'too_large',
  message: `${label} is ${actual} characters; at most ${limit} fit.`,
  data: { field, limit, actual },
});

/** What is wrong with one field's value, or null. */
export function sendFieldProblem(field: SendField, value: unknown): SendError | null {
  const data = { field: field.name };
  if (value === undefined || value === '') return field.required ? { code: 'missing_field', message: `${field.label} is needed.`, data } : null;
  if (field.type === 'switch' ? typeof value !== 'boolean' : typeof value !== 'string') return { code: 'invalid_request', message: `${field.label}: ${field.type === 'switch' ? 'true or false' : 'a text'}.`, data };
  if (typeof value !== 'string') return null;
  if (field.maxLength && sendLength(value) > field.maxLength) return tooLong(field.name, field.label, field.maxLength, sendLength(value));
  if (field.type === 'choice' && !field.choices?.some((choice) => choice.id === value)) return { code: 'invalid_request', message: `${field.label}: ${(field.choices ?? []).map((choice) => choice.id).join(', ')}.`, data };
  if (field.format === 'url' && value.trim() && !isSendAddress(value.trim())) {
    return { code: 'invalid_request', message: `${field.label} is not a web address.`, fix: `Give it as https://…${field.required ? '' : ', or leave it empty'}.`, data: { ...data, expected: 'url' } };
  }
  return null;
}

const plainName = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** What docs call a field besides its own name. */
const ALSO_CALLED: Readonly<Record<string, readonly string[]>> = {
  digest: ['summary', 'description', 'excerpt'],
  tags: ['keywords'],
  sourceurl: ['originalurl'],
  sourcetitle: ['originaltitle'],
};

/**
 * What a doc's own properties fill a field with: the one named as the field is (`source-url` is also `sourceUrl`), or as
 * its label. Undefined for none, and for one that the field would refuse. Never a switch: what a doc says of itself does
 * not publish it.
 */
export function sendFieldFrom(field: SendField, facts: Pick<SendDocFacts, 'pictures' | 'properties'>): string | undefined {
  if (field.type === 'switch' || !facts.properties) return undefined;
  const own = plainName(field.name);
  const properties = new Map(Object.entries(facts.properties).map(([name, value]) => [plainName(name), value]));
  const said = [own, ...(Object.hasOwn(ALSO_CALLED, own) ? ALSO_CALLED[own]! : []), plainName(field.label)].map((name) => properties.get(name)?.trim()).find(Boolean);
  if (!said) return undefined;
  if (field.type === 'picture') return facts.pictures.some(({ ref }) => ref === said) ? said : undefined;
  if (field.type === 'choice') return (field.choices?.find(({ id }) => id === said) ?? field.choices?.find(({ id, label }) => [id, label].some((name) => plainName(name) === plainName(said))))?.id;
  const text = field.type === 'text' ? said.replace(/\s+/g, ' ') : said;
  return sendFieldProblem(field, text) ? undefined : text;
}

/** What a send fills in from the doc when they are left out, by field: those that were sent before stay as they were (`last`). */
export const sendFilled = (fields: readonly SendField[], facts: Pick<SendDocFacts, 'pictures' | 'properties'>, last: Record<string, unknown> = {}): Record<string, string> =>
  Object.fromEntries(fields.flatMap((field) => { const own = Object.hasOwn(last, field.name) ? undefined : sendFieldFrom(field, facts); return own === undefined ? [] : [[field.name, own]]; }));

/** What is wrong with a send's title and fields for a target, or null. */
export function sendFieldsProblem(target: { fields: SendField[]; titleMax?: number }, title: string, fields: Record<string, unknown>): SendError | null {
  if (!title.trim()) return { code: 'missing_field', message: 'Give it a title.', data: { field: 'title' } };
  if (target.titleMax && sendLength(title) > target.titleMax) return tooLong('title', 'The title', target.titleMax, sendLength(title));
  for (const name of Object.keys(fields)) {
    if (!target.fields.some((field) => field.name === name)) return { code: 'invalid_request', message: `There is no field ${name} here.`, data: { field: name } };
  }
  for (const field of target.fields) {
    const problem = sendFieldProblem(field, fields[field.name]);
    if (problem) return problem;
  }
  return null;
}

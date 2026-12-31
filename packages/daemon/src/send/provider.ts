/**
 * What the send service (service.ts) asks of a service it can send to. A provider is plain calls to the service's API:
 * it reads the files it is handed, never the artifact, `send.json` or the environment, and it throws
 * {@link SendFailure} in the protocol's codes.
 *
 * Rules every provider keeps:
 *
 * - `check` looks at the job alone. It runs before anything is sent, so what would be refused there is said first.
 * - A request that makes something new at the service is sent once. When the connection breaks after it went out, the
 *   answer is `uncertain`, never a second try. Reads, uploads of a picture and a token may be tried again.
 * - Every request takes `ctx.signal`, follows no redirect with a secret in it, and reads a bounded answer.
 * - Nothing it throws or logs carries a secret, a token or an address with one in its query.
 */
import type {
  SendArticle,
  SendArticlePicture,
  SendArticleVideo,
  SendCheckStep,
  SendCommandDescription,
  SendDrafts,
  SendError,
  SendErrorCode,
  SendFormat,
  SendNote,
  SendProviderInfo,
  SendRecord,
  SendResult,
  SendSiteFacts,
  SendStep,
} from '@openartifactsai/protocol';

/** A send that failed, in the protocol's codes. `log` is for the daemon's log only. */
export class SendFailure extends Error {
  readonly code: SendErrorCode;
  readonly fix?: string;
  readonly data?: SendError['data'];
  readonly log?: string;
  constructor(code: SendErrorCode, message: string, options: { fix?: string; data?: SendError['data']; log?: string } = {}) {
    super(message);
    this.code = code;
    if (options.fix) this.fix = options.fix;
    if (options.data) this.data = options.data;
    if (options.log) this.log = options.log;
  }
  toError(): SendError {
    return { code: this.code, message: this.message, ...(this.fix ? { fix: this.fix } : {}), ...(this.data ? { data: this.data } : {}) };
  }
}

/** A picture on disk. */
export interface SendPictureFile {
  path: string;
  mime: string;
  bytes: number;
  /** A fingerprint of what it shows. */
  key: string;
}

/** What to send, converted and checked against the target's fields. */
export interface SendJob {
  title: string;
  language: string;
  format: SendFormat;
  /** The converted file; for `article`, `article.json`. */
  file: { path: string; mime: string; bytes: number; name: string };
  /** For `article`: what `article.json` holds, and its pictures and videos with their paths. */
  article?: Omit<SendArticle, 'pictures' | 'videos'> & { pictures: (SendArticlePicture & { path: string })[]; videos?: (SendArticleVideo & { path: string })[] };
  /** Texts and switches; a picture field is in {@link pictures}. */
  fields: Record<string, string | boolean>;
  pictures: Record<string, SendPictureFile>;
  /** What an earlier send made, when this one is to replace it. */
  previous?: SendRecord['remote'];
  /**
   * With {@link previous}: the title and the fields it was sent with, as a form can fill them in again. A picture that
   * was a file or an upload of the form is not among them, nor is a summary that was the document's first words.
   */
  last?: Pick<SendRecord, 'title' | 'fields'>;
  /** Replace it even though it was changed there since. */
  force: boolean;
}

/** The sign-in of one target, kept in `send-tokens.json` (mode 0600). */
export interface SendTokens {
  accessToken: string;
  /** Epoch ms. */
  expiresAt: number;
  refreshToken?: string;
  refreshExpiresAt?: number;
  account?: string;
}

export interface SendContext {
  /** The target's settings, defaults filled in. */
  settings: Record<string, string>;
  /** Its secrets, read from the environment where they name a variable. */
  secrets: Record<string, string>;
  /** The other host the target's files may go to, with the token (`mediaHost` in `send.json`). */
  mediaHost?: string;
  signal: AbortSignal;
  progress(step: SendStep, done?: number, total?: number): void;
  log(line: string): void;
  /** In a send: the files that earlier ones put there and that no post took, as they failed or were stopped. */
  left?: SendLeftFiles;
  /**
   * For a provider with `signIn`: a token that is good now. The service refreshes it through {@link SendSignIn.refresh}
   * one call at a time and keeps the answer before using it; `renew` asks for a new one after a refusal. Throws
   * `needs_sign_in`.
   */
  token(options?: { renew?: boolean }): Promise<string>;
}

/**
 * Files at the service by their fingerprint, each with what uses it again (an address, an id). A provider writes each one
 * down once it is there and takes those it finds in place of an upload; the service forgets them when the send ends well,
 * and when it cannot tell how it ended, since a post may have them then.
 */
export interface SendLeftFiles {
  get(key: string): string | undefined;
  put(key: string, is: string): void;
}

export interface SendOutcome {
  state: SendResult['state'];
  remote: SendRecord['remote'];
  /** Where to open it, when that is not `remote.url`. */
  url?: string;
  notes?: SendNote[];
}

/** An authorization-code sign-in with PKCE (S256). The service makes `state` and the verifier, and checks both. */
export interface SendSignIn {
  /** The host the service wants in the callback address: `http://<host>:<port>/api/open-artifacts.send.callback`. */
  callbackHost: 'localhost' | '127.0.0.1';
  authorizeUrl(input: { settings: Record<string, string>; redirectUri: string; state: string; challenge: string }): string;
  exchange(input: { settings: Record<string, string>; secrets: Record<string, string>; redirectUri: string; code: string; verifier: string; signal: AbortSignal }): Promise<SendTokens>;
  refresh(input: { settings: Record<string, string>; secrets: Record<string, string>; tokens: SendTokens; signal: AbortSignal }): Promise<SendTokens>;
  /** Tells the service the sign-in is over, when it has a way to; a failure is ignored. */
  revoke?(input: { settings: Record<string, string>; secrets: Record<string, string>; tokens: SendTokens; signal: AbortSignal }): Promise<void>;
}

/** What one target takes, where not every target of a service takes the same (a program, a site). */
export interface SendDescription extends SendCommandDescription {
  /** For a site: whether it keeps drafts. */
  drafts?: SendDrafts;
}

/** What {@link SendProvider.examine} tells while it goes on, so that a check that is cut short has said what it saw. */
export interface SendExamination {
  /** The person let it go on where a post may be public at once. */
  publish: boolean;
  found(step: SendCheckStep): void;
  /** The address of the post it made, which stays there. */
  left(url: string): void;
}

export interface SendProvider {
  info: SendProviderInfo;
  /** What a target is called while it has not said so itself (a site's host); without it, the service's name. */
  called?(settings: Record<string, string>): string | undefined;
  /**
   * What this one target takes; each part it answers stands in place of {@link info}'s. Asked for a list and before a
   * send, kept for a while, and asked again by a test. Throws when the target does not say: it is then listed with
   * what `info` says, and a send finds out what is wrong.
   */
  describe?(ctx: SendContext): Promise<SendDescription>;
  /** What is wrong with the settings beyond what the protocol checks (an address that is not https); throws `invalid_request`. */
  checkSettings?(settings: Record<string, string>): void;
  /** What is wrong with the job; throws. No network: `description` is what {@link describe} answered last, if it did. */
  check?(job: SendJob, description?: SendDescription): void;
  /** Whether the target works, leaving nothing behind; throws. A site answers what it says of itself. */
  test(ctx: SendContext): Promise<SendSiteFacts | void>;
  /** Tries everything a send may use, for someone who builds the other side. It leaves a post there. */
  examine?(ctx: SendContext, examination: SendExamination): Promise<void>;
  deliver(job: SendJob, ctx: SendContext): Promise<SendOutcome>;
  signIn?: SendSignIn;
}

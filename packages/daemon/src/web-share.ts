/**
 * Sharing artifacts to the web: the daemon's side of the share service (the protocol's `share.ts`,
 * `docs/spec/share-service.md`).
 *
 * - The account: device sign-in per endpoint (the daemon polls; the person approves in the browser), sign-out (the
 *   token is revoked there and forgotten here) and its status. Tokens live in `share-accounts.json` beside the settings
 *   (mode 0600), keyed by endpoint; no route, log line or event ever carries one.
 * - A share's life: start (create, upload what the service lacks, the preview when there is one, commit), update (a
 *   new revision under the same link: only `missing` is uploaded), stop, its settings, and reading it again. One
 *   upload per artifact at a time; its progress is kept and sent as `webshare/progress`. A first share that fails
 *   before its commit is deleted at the service; one cut short by the daemon stopping is deleted at the next start
 *   (`share-pending.json`), so no share the person never saw go live is left behind.
 * - Automatic updates, per share and off unless the person turns them on: 30 s after the folder goes quiet or the
 *   artifact's title changes, one share at a time, backing off after a failure. A new title alone goes up without a
 *   new revision. Armed again when the daemon starts.
 * - A preview picture the live revision lacks (shared before this computer had a current thumbnail): sent once this
 *   computer has one ({@link WebShareHub.previewSoon}), only while the share is not behind the folder, once per
 *   revision; a refusal (an older service takes a preview only with a new revision) is logged and not tried again.
 * - A share that ends by itself (`expires_at`): the service ends it, by its own clock, and says when. This computer
 *   sends a length of time, only to a service that says it takes one, and holds the service to its answer: a share
 *   asked to end that the service would keep open does not go live. When the time comes the share is read again, so it
 *   is shown as ended without anybody opening it.
 *
 * Every entry here is for the person: the daemon's routes refuse an agent's session and keep an audit line; the agent
 * tools have no way in.
 */

import { watch, type FSWatcher } from 'node:fs';
import { hostname } from 'node:os';
import {
  DEFAULT_SHARE_ENDPOINT,
  LEGACY_SHARE_ENDPOINTS,
  OpenArtifactsError,
  SHARE_EXPIRY_MAX,
  SHARE_EXPIRY_MIN,
  WEB_SHARE_DISABLED,
  WEB_SHARE_PREVIEW_MAX_BYTES,
  WEB_SHARE_UPLOADS_AT_ONCE,
  shareExpiryFits,
  shareExpiryWords,
  shareLapsed,
  webSharePreviewType,
  webShareViewerFor,
  type ArtifactRecord,
  type ArtifactWebShare,
  type LibraryEvent,
  type OpenArtifactsSettings,
  type SyncExpiryCaps,
  type WebShare,
  type WebShareAccountView,
  type WebShareAutoView,
  type WebShareDevice,
  type WebShareDeviceStart,
  type WebShareEnded,
  type WebShareErrorDetail,
  type WebShareFacts,
  type WebShareListed,
  type WebShareManifest,
  type WebShareMeta,
  type WebShareProgress,
  type WebShareSignInStart,
  type WebShareStatusView,
  type WebShareUser,
  type WebShareVisibility,
  sharingOf,
} from '@openartifactsai/protocol';
import { files, readJson, writeJson } from './paths.ts';
import { isSomeoneElses, ownersOnly } from './replica/mode.ts';
import { sleepFor } from './remote.ts';
import type { ArtifactStore } from './store.ts';
import { WebShareClient, checkShareEndpoint, notSignedIn, pollShareDevice, webShareDetail } from './web-share-client.ts';
import { listingDigest, manifestFiles, readShared, type HashCache, type SharedFile } from './web-share-files.ts';
import { flattenable, flattenedFacts, flattensFor, snapshotListing, snapshotPlan, type FlattenType, type SnapshotListing, type SnapshotPlan } from './web-share-flatten.ts';

/** How long after the folder goes quiet an automatic update runs (`OPEN_ARTIFACTS_SHARE_AUTO_MS` in tests). */
export const SHARE_AUTO_DELAY_MS = 30_000;

/**
 * The least time between the starts of two automatic updates of one artifact, however often its files change: the
 * service limits new revisions per account (`rate_limited`), and an artifact edited all day must not use them all.
 */
export const SHARE_AUTO_MIN_INTERVAL_MS = 60_000;

/** Automatic tries the service answers `rate_limited` in a row before the share's status shows it as a failure. */
const AUTO_RATE_LIMITS_QUIET = 3;

/** The longest wait between automatic tries after failures. */
const AUTO_BACKOFF_MAX_MS = 30 * 60_000;

/** How many times one file's upload is tried. */
const UPLOAD_TRIES = 4;

/** How long the service's `meta` is kept. */
const META_MS = 5 * 60_000;

/** How often progress is sent while files go up, at most. */
const PROGRESS_MS = 200;

/** How long after a new thumbnail (or a folder sent) a missing preview is sent: thumbnails come in bursts. */
export const SHARE_PREVIEW_DELAY_MS = 1500;

/** How long after a share's time the service is asked about it: this computer's clock may be a little ahead of its. */
const EXPIRY_GRACE_MS = 5000;

/** The longest wait for a share's time: a timer does not run while the computer sleeps, so it is looked at again. */
const EXPIRY_LOOK_MS = 60 * 60_000;

/** The first wait before a share whose time passed here, and that the service still has (or cannot be asked), is read again. */
const EXPIRY_RETRY_MS = 60_000;

/** The longest of these waits, each twice the one before. */
const EXPIRY_RETRY_MAX_MS = 12 * 60 * 60_000;

/** Failures an automatic update does not try again by itself: the person has to do something first. */
const AUTO_STOPS = new Set(['unauthorized', 'forbidden', 'suspended', 'not_found', 'conflict', 'unsupported_type', 'type_missing', 'too_large', 'quota_exceeded', 'invalid_manifest', WEB_SHARE_DISABLED]);

/** Answers to a manifest that a smaller one may not get: a revision goes again without the pictures made for it. */
const NO_ROOM = new Set(['too_large', 'quota_exceeded', 'invalid_manifest']);

/** Failures an upload tries again. */
const UPLOAD_RETRIES = new Set(['connect_failed', 'server_failed', 'rate_limited', 'checksum_mismatch', 'timeout']);

const message = (error: unknown): string => (error as Error)?.message ?? String(error);

/**
 * `expires_in` of a request, checked: seconds until the share ends by itself, `null` (never), or `undefined` (not
 * said). What the service takes at most is asked where it goes ({@link WebShareHubOptions.expiry}).
 */
export function readExpiresIn(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'number' || !shareExpiryFits(value)) {
    throw new OpenArtifactsError('invalid_argument', `expires_in: whole seconds, from ${SHARE_EXPIRY_MIN} (${shareExpiryWords(SHARE_EXPIRY_MIN)}) to ${SHARE_EXPIRY_MAX} (${shareExpiryWords(SHARE_EXPIRY_MAX)}), or null for a share that does not end by itself.`);
  }
  return value;
}

/** The title a share of the artifact goes up with: the artifact's, at most 200 characters, its id when it has none. */
const sharedTitle = (record: ArtifactRecord): string => (record.title ?? '').slice(0, 200) || record.id;

/**
 * The addresses one sign-in counts for: `endpoint` first, then, for the official service, its other addresses. The
 * service moved from `openartifact.net` (`LEGACY_SHARE_ENDPOINTS`) to {@link DEFAULT_SHARE_ENDPOINT} and still takes
 * the tokens it gave there, so a computer signed in before the move stays signed in. Shares made at the older address
 * keep it as their endpoint.
 */
export function sameService(endpoint: string): string[] {
  const official = [DEFAULT_SHARE_ENDPOINT, ...LEGACY_SHARE_ENDPOINTS];
  return official.includes(endpoint) ? [endpoint, ...official.filter((at) => at !== endpoint)] : [endpoint];
}

/** One signed-in computer, as `share-accounts.json` keeps it. */
interface StoredAccount {
  token: string;
  user: WebShareUser;
  device: WebShareDevice;
  signedInAt: string;
}

interface AccountsFile {
  version: 1;
  accounts: Record<string, StoredAccount>;
}

/**
 * A share that ended without this computer stopping it, as `share-ended.json` keeps it by artifact: what
 * {@link WebShareStatusView.ended} says, and which share at which endpoint, so the next share of the artifact can make
 * a share the service restored live again under its own link, and reading it again can take back one the service
 * restored live.
 */
interface EndedShare extends WebShareEnded {
  endpoint: string;
  share: string;
  /**
   * The share as the record kept it when it was found taken down (`removed` only): its revision, digest, title and
   * automatic updates, for taking it back once the service restores it live. Absent in endings kept before it was.
   */
  was?: ArtifactWebShare;
  /** The shared folders that left the artifact out when it was found taken down: they take it again when it is taken back. */
  folders?: SharedFolderAt[];
}

/** A library folder's share on a site, as {@link WebShareHubOptions.shareEnded} names it. */
export interface SharedFolderAt {
  folder: string;
  site: string;
}

/** A first share created at the service and not committed yet (`share-pending.json`). */
interface PendingStart {
  endpoint: string;
  share: string;
  startedAt: string;
}

/** A device sign-in under way. */
interface SignInFlow {
  start: WebShareDeviceStart;
  expiresAt: number;
  abort: AbortController;
  done: Promise<WebShareUser>;
  outcome: { user: WebShareUser } | { error: OpenArtifactsError } | null;
}

/** One upload under way. */
interface Operation {
  kind: 'start' | 'update';
  abort: AbortController;
  done: Promise<unknown>;
}

/** Automatic updates of one share (in memory). */
interface AutoState {
  watcher: FSWatcher | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  nextAt: number | null;
  failures: number;
  lastError: string | null;
  code: string | null;
  /** When the last automatic update started (ms), for {@link SHARE_AUTO_MIN_INTERVAL_MS}. */
  startedAt: number | null;
  /** No automatic try before this (ms): the service's `retry-after`. */
  notBefore: number;
  /** `rate_limited` answers in a row. */
  limited: number;
}

/** Options of {@link WebShareHub}. */
export interface WebShareHubOptions {
  store: ArtifactStore;
  settings: () => OpenArtifactsSettings;
  /** This runtime's version: the manifest's `runtime`, and the device's client version. */
  version: string;
  /** Opens the approval page in this computer's browser; `null` never does. */
  browse: ((url: string) => boolean) | null;
  log: (line: string) => void;
  fetch?: typeof fetch;
  /**
   * The artifact's preview picture when there is a current one (its thumbnail, taken since its last change), else
   * `null` (nothing is drawn for it). Sent when it is a PNG or a JPEG of at most 1 MiB, with the type its bytes have.
   */
  preview?: (record: ArtifactRecord) => Uint8Array | null;
  /**
   * The pictures that go up beside the artifact's own files (`web-share-pictures.ts`), made before a revision is
   * listed. Never rejects; unset: none.
   */
  pictures?: (record: ArtifactRecord) => Promise<SharedFile[]>;
  /** Sends an event to the Shell (record changes come as `artifacts/changed` from the store). */
  emit?: (event: Extract<LibraryEvent, { type: 'webshare/progress' | 'webshare/account' }>) => void;
  /** Ms after the folder goes quiet before an automatic update. Default {@link SHARE_AUTO_DELAY_MS}. */
  autoDelayMs?: number;
  /** Least ms between the starts of two automatic updates of one artifact. Default {@link SHARE_AUTO_MIN_INTERVAL_MS}. */
  autoMinIntervalMs?: number;
  /** Ms of the first wait after a failure (an automatic update's, an upload's); doubled each time. Default 1000. */
  retryMs?: number;
  /** Watches shared folders for automatic updates (tests call {@link WebShareHub.touched} instead). Default true. */
  watch?: boolean;
  /** Ms {@link WebShareHub.previewSoon} waits before it sends. Default {@link SHARE_PREVIEW_DELAY_MS}. */
  previewDelayMs?: number;
  /**
   * How the service at `endpoint` ends a share by itself (its site's `caps.snapshot.expires`), or `null` when it does
   * not. Asked before a share is given a time, so that an older service, which ignores what it does not know, is never
   * sent one. Unset: no service does.
   */
  expiry?: (endpoint: string) => Promise<SyncExpiryCaps | null>;
  /** Waits between polls of a sign-in (tests pass one that does not). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /**
   * The endpoint a sign-in or a first share goes to when none is named: the default site's (`sites.ts`). Unset:
   * `share.endpoint`, else the official service.
   */
  defaultEndpoint?: () => string;
  /**
   * Why nothing new may go to `endpoint` (its site is turned off), or `null`. Asked before a sign-in, a first share, an
   * update and a change; never before a stop, a refresh or a list, so what was shared there can still be seen and stopped.
   */
  refusal?: (endpoint: string) => OpenArtifactsError | null;
  /**
   * An artifact's share ended here: the person stopped it (`stopped`), or reading it again found that its time ran out
   * (`expired`), or that it was stopped elsewhere, taken down or gone. The shared folders it was in forget it (`folder-shares.ts` in the daemon), and say which left
   * it out: for one taken down, they take it again if the service restores it live ({@link shareBack}).
   */
  shareEnded?: (id: string, share: ArtifactWebShare, how: 'stopped' | WebShareEnded['status']) => SharedFolderAt[] | void;
  /**
   * An artifact's share taken down was taken back (the service restored it live): the shared folders that left it out
   * then ({@link shareEnded}) take it again.
   */
  shareBack?: (id: string, share: ArtifactWebShare, folders: SharedFolderAt[]) => void;
  /**
   * The artifact's type on this computer, or `null`: an artifact of a type with a page of its own goes to a service
   * that does not show that type as a page made with the type's page (`web-share-flatten.ts`). Unset: never.
   */
  typeOf?: (record: ArtifactRecord) => FlattenType | null;
}

/** Options of a first share ({@link WebShareHub.share}). */
export interface WebShareStartOptions {
  allow_copy?: boolean;
  title?: string;
  /** The endpoint to share at (a site's origin); unset: {@link WebShareHub.endpoint}. */
  endpoint?: string;
  /** `folder`: shared through shared folders (taken off when it leaves the last of them). Unset: shared on its own. */
  visibility?: WebShareVisibility;
  /** `false`: the share does not name the template the artifact was made with. Unset: it does. */
  template?: boolean;
  /** Seconds until the share ends by itself ({@link readExpiresIn}); unset or `null`: it does not. */
  expires_in?: number | null;
}

/** The daemon's share-service side. */
export class WebShareHub {
  private readonly o: WebShareHubOptions;
  private readonly flows = new Map<string, SignInFlow>();
  private readonly ops = new Map<string, Operation>();
  private readonly progress = new Map<string, WebShareProgress>();
  private readonly autos = new Map<string, AutoState>();
  private readonly caches = new Map<string, HashCache>();
  /** The sha256 caches of type folders whose page goes with a flattened share, by folder. */
  private readonly typeCaches = new Map<string, HashCache>();
  private readonly metas = new Map<string, { meta: WebShareMeta; at: number }>();
  private readonly lastSent = new Map<string, number>();
  private readonly queue: string[] = [];
  private draining = false;
  private closed = false;
  /** Missing previews waiting to be sent ({@link previewSoon}), by artifact. */
  private readonly previewTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly previewQueue = new Set<string>();
  private previewing = false;
  /** Revisions (`<endpoint> <share> <content>`) whose preview was sent, refused or asked about in this run: not again. */
  private readonly previewTried = new Set<string>();
  /** Waits for the next share whose time runs out ({@link watchExpiry}), once {@link start}ed. */
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private started = false;
  /** Shares whose time passed here and that were read again since, by id: when the next reading is, and how many there were. */
  private readonly lapsed = new Map<string, { at: number; reads: number }>();

  constructor(options: WebShareHubOptions) {
    this.o = options;
  }

  // ---- settings ------------------------------------------------------------------------------------------------------

  /** `sharing.enabled` (or the older `share.enabled`): true unless the person turned sharing off. */
  enabled(): boolean {
    return sharingOf(this.o.settings()).enabled;
  }

  /** The endpoint new shares and sign-ins go to: the default site's ({@link WebShareHubOptions.defaultEndpoint}). */
  endpoint(raw?: unknown): string {
    const sharing = sharingOf(this.o.settings());
    const chosen = sharing.defaultSite ? sharing.sites[sharing.defaultSite]?.url : undefined;
    const value = typeof raw === 'string' && raw.trim() ? raw : (this.o.defaultEndpoint?.() ?? chosen ?? DEFAULT_SHARE_ENDPOINT);
    return checkShareEndpoint(value);
  }

  /** Throws when sharing to the web is off, or when `endpoint`'s site is turned off. */
  private requireEnabled(endpoint?: string): void {
    if (!this.enabled()) {
      throw new OpenArtifactsError(WEB_SHARE_DISABLED, 'Sharing to the web is turned off on this computer (share.enabled is false).', {
        status: 403,
        fix: 'The person turns it on: open-artifacts config set share.enabled true.',
      });
    }
    const refused = endpoint ? this.o.refusal?.(endpoint) : null;
    if (refused) throw refused;
  }

  /** Who this computer is signed in as at `endpoint` (no token), or `null`. */
  signedInUser(endpoint: string): WebShareUser | null {
    return this.stored(endpoint)?.user ?? null;
  }

  /** A sign-in to `endpoint` waiting for the person's approval, or `null`. */
  pendingSignIn(endpoint: string): { user_code: string; verification_uri: string; verification_uri_complete: string; expires_at: string } | null {
    const flow = this.flows.get(endpoint);
    if (!flow || flow.outcome || flow.expiresAt <= Date.now()) return null;
    return {
      user_code: flow.start.user_code,
      verification_uri: flow.start.verification_uri,
      verification_uri_complete: flow.start.verification_uri_complete,
      expires_at: new Date(flow.expiresAt).toISOString(),
    };
  }

  /**
   * What the service says this account has (`capabilities` in `GET /api/v1/me`), `null` when it says nothing or this
   * computer is not signed in there.
   */
  async accountCapabilities(endpoint: string): Promise<unknown> {
    if (!this.stored(endpoint)) return null;
    const me = (await this.client(endpoint).me()) as unknown as { capabilities?: unknown };
    return me && typeof me === 'object' && 'capabilities' in me ? (me.capabilities ?? null) : null;
  }

  /** Where the artifact's share ended without this computer stopping it, with that share's endpoint, or `null`. */
  endedOn(id: string): { endpoint: string; ended: WebShareEnded } | null {
    const ended = this.endedOf(id);
    const view = endedView(ended);
    return ended && view ? { endpoint: ended.endpoint, ended: view } : null;
  }

  // ---- tokens --------------------------------------------------------------------------------------------------------

  private readAccounts(): AccountsFile {
    const raw = readJson<Partial<AccountsFile> | null>(files.shareAccounts(), null);
    return { version: 1, accounts: raw?.accounts && typeof raw.accounts === 'object' ? raw.accounts : {} };
  }

  private writeAccounts(data: AccountsFile): void {
    writeJson(files.shareAccounts(), data, 0o600);
  }

  /** The sign-in of `endpoint`: its own token, else one kept for another address of the same service. */
  private stored(endpoint: string): StoredAccount | null {
    const { accounts } = this.readAccounts();
    for (const at of sameService(endpoint)) {
      const account = accounts[at];
      if (account && typeof account.token === 'string' && account.token) return account;
    }
    return null;
  }

  /** Forgets the token of `endpoint`, and of every other address of the same service (signed out here, or the service no longer takes it). */
  private forget(endpoint: string, why: string): boolean {
    const data = this.readAccounts();
    const held = sameService(endpoint).filter((at) => data.accounts[at]);
    if (!held.length) return false;
    for (const at of held) delete data.accounts[at];
    this.writeAccounts(data);
    this.o.log(`share: forgot the sign-in to ${endpoint} (${why})`);
    this.o.emit?.({ type: 'webshare/account' });
    return true;
  }

  private client(endpoint: string): WebShareClient {
    return new WebShareClient({
      endpoint,
      token: () => this.stored(endpoint)?.token ?? null,
      signedOut: () => this.forget(endpoint, 'the service no longer takes its token'),
      ...(this.o.fetch ? { fetch: this.o.fetch } : {}),
    });
  }

  private async meta(endpoint: string, fresh = false): Promise<WebShareMeta> {
    const have = this.metas.get(endpoint);
    if (have && !fresh && Date.now() - have.at < META_MS) return have.meta;
    const meta = await this.client(endpoint).meta();
    this.metas.set(endpoint, { meta, at: Date.now() });
    return meta;
  }

  // ---- the account -----------------------------------------------------------------------------------------------------

  /** Whether this computer is signed in at `endpoint`, as whom; `fresh` asks the service for the limits and usage. */
  async account(rawEndpoint?: unknown, fresh = false): Promise<WebShareAccountView> {
    const endpoint = this.endpoint(rawEndpoint);
    const view: WebShareAccountView = { enabled: this.enabled(), endpoint, signedIn: false, user: null, device: null };
    const flow = this.flows.get(endpoint);
    if (flow && !flow.outcome) {
      view.signIn = {
        user_code: flow.start.user_code,
        verification_uri: flow.start.verification_uri,
        verification_uri_complete: flow.start.verification_uri_complete,
        expires_at: new Date(flow.expiresAt).toISOString(),
      };
    }
    const account = this.stored(endpoint);
    if (!account) return view;
    Object.assign(view, { signedIn: true, user: account.user, device: account.device });
    if (fresh && this.enabled()) {
      const me = await this.client(endpoint).me();
      // A 401 forgot the token on the way.
      if (!this.stored(endpoint)) return { ...view, signedIn: false, user: null, device: null };
      Object.assign(view, { user: me.user, device: me.device ?? account.device, limits: me.limits, usage: me.usage });
    }
    return view;
  }

  /**
   * Starts a device sign-in at `endpoint`; the daemon polls in the background. The approval page opens in this
   * computer's browser unless `browse` is false (the Shell shows the link itself).
   */
  async signIn(options: { endpoint?: unknown; browse?: boolean; app?: 'cli' | 'desktop' } = {}): Promise<WebShareSignInStart> {
    const endpoint = this.endpoint(options.endpoint);
    this.requireEnabled(endpoint);
    this.flows.get(endpoint)?.abort.abort();
    const client = this.client(endpoint);
    const start = await client.deviceStart({ client: { name: hostname() || 'Open Artifacts', app: options.app ?? 'cli', version: this.o.version } });
    if (this.closed) throw new OpenArtifactsError('timeout', 'The daemon is stopping.');
    const abort = new AbortController();
    const flow: SignInFlow = { start, expiresAt: Date.now() + start.expires_in * 1000, abort, outcome: null, done: Promise.resolve({ id: '', name: '' }) };
    flow.done = pollShareDevice(client, start, { signal: abort.signal, ...(this.o.sleep ? { sleep: this.o.sleep } : {}) }).then(
      (token) => {
        if (abort.signal.aborted) {
          flow.outcome = { error: new OpenArtifactsError('cancelled', 'The sign-in was given up.') };
          throw flow.outcome.error;
        }
        const data = this.readAccounts();
        data.accounts[endpoint] = { token: token.token, user: token.user, device: token.device, signedInAt: new Date().toISOString() };
        this.writeAccounts(data);
        this.o.log(`share: signed in to ${endpoint} as ${token.user?.name || token.user?.id || 'someone'}`);
        this.o.emit?.({ type: 'webshare/account' });
        flow.outcome = { user: token.user };
        return token.user;
      },
      (error: unknown) => {
        const failure = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
        flow.outcome = { error: failure };
        this.o.emit?.({ type: 'webshare/account' });
        throw failure;
      },
    );
    flow.done.catch(() => undefined);
    this.flows.set(endpoint, flow);
    this.o.emit?.({ type: 'webshare/account' });
    const opened = options.browse !== false && this.o.browse ? this.o.browse(start.verification_uri_complete) : false;
    return {
      endpoint,
      user_code: start.user_code,
      verification_uri: start.verification_uri,
      verification_uri_complete: start.verification_uri_complete,
      expires_in: start.expires_in,
      opened,
    };
  }

  /** Waits up to `ms` for a sign-in: `done` with the user, or `pending`; a refusal or a code that ran out is thrown. */
  async signInResult(rawEndpoint: unknown, ms: number): Promise<{ status: 'done'; user: WebShareUser } | { status: 'pending' }> {
    const endpoint = this.endpoint(rawEndpoint);
    const flow = this.flows.get(endpoint);
    if (!flow) throw new OpenArtifactsError('not_found', `No sign-in to ${endpoint} is under way.`, { fix: 'open-artifacts account login' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([flow.done.catch(() => undefined), new Promise((done) => (timer = setTimeout(done, Math.max(0, ms))))]);
    } finally {
      clearTimeout(timer);
    }
    if (!flow.outcome) return { status: 'pending' };
    if (this.flows.get(endpoint) === flow) this.flows.delete(endpoint);
    if ('error' in flow.outcome) throw flow.outcome.error;
    return { status: 'done', user: flow.outcome.user };
  }

  /** Stops a sign-in waiting for approval; `cancelled` is false when none was. */
  cancelSignIn(rawEndpoint?: unknown): { endpoint: string; cancelled: boolean } {
    const endpoint = this.endpoint(rawEndpoint);
    const flow = this.flows.get(endpoint);
    if (!flow) return { endpoint, cancelled: false };
    this.flows.delete(endpoint);
    flow.abort.abort();
    this.o.emit?.({ type: 'webshare/account' });
    return { endpoint, cancelled: !flow.outcome };
  }

  /**
   * Signs this computer out of `endpoint`: the token is revoked there (`revoked` false when the service could not be
   * reached; it is forgotten here all the same). Automatic updates of shares there stop trying until the next sign-in.
   */
  async signOut(rawEndpoint?: unknown): Promise<{ endpoint: string; signedOut: boolean; revoked: boolean }> {
    const endpoint = this.endpoint(rawEndpoint);
    this.cancelSignIn(endpoint);
    if (!this.stored(endpoint)) return { endpoint, signedOut: false, revoked: false };
    let revoked = true;
    try {
      await this.client(endpoint).revoke();
    } catch (error) {
      if ((error as OpenArtifactsError).code !== 'unauthorized') {
        revoked = false;
        this.o.log(`share: could not revoke the token at ${endpoint}: ${message(error)}`);
      }
    }
    this.forget(endpoint, 'signed out');
    return { endpoint, signedOut: true, revoked };
  }

  // ---- reading a share's state ------------------------------------------------------------------------------------------

  private record(id: unknown): ArtifactRecord {
    return this.o.store.require(id);
  }

  private autoView(id: string, record: ArtifactRecord | null): WebShareAutoView {
    const state = this.autos.get(id);
    return {
      on: record?.share?.auto === true,
      next_at: state?.nextAt ? new Date(state.nextAt).toISOString() : null,
      last_error: state?.lastError ?? null,
      code: state?.code ?? null,
    };
  }

  /** The artifact's share as kept here, its upload under way or last ended, its automatic updates, whether it is behind. */
  status(rawId: unknown): WebShareStatusView {
    const record = this.record(rawId);
    return {
      id: record.id,
      enabled: this.enabled(),
      share: record.share ?? null,
      progress: this.progress.get(record.id) ?? null,
      auto: this.autoView(record.id, record),
      behind: this.behind(record),
      ended: record.share ? null : endedView(this.endedOf(record.id)),
    };
  }

  /**
   * How the artifact goes up (`web-share-flatten.ts`): a share keeps the way it was started (flattened into a page with
   * its type's page, or not); a first share is flattened when the service (`meta`) does not show its type but shows
   * pages, and its type has a page of its own. `template`: whether it names its template (a first share's option; else
   * the share's setting).
   */
  private plan(record: ArtifactRecord, meta: WebShareMeta | null, template?: boolean): SnapshotPlan {
    const type = this.o.typeOf?.(record) ?? null;
    const flatten = record.share ? (record.share.flattened ? flattenable(record, type) : null) : meta ? flattensFor(record, type, meta.types) : null;
    return snapshotPlan(record, { type, flatten, template: template ?? record.share?.template !== false });
  }

  private listing(record: ArtifactRecord, plan: SnapshotPlan, pictures: readonly SharedFile[] = []): SnapshotListing {
    let own = this.caches.get(record.id);
    if (!own) this.caches.set(record.id, (own = new Map()));
    const dir = plan.flatten?.dir ?? '';
    let type = this.typeCaches.get(dir);
    if (!type) this.typeCaches.set(dir, (type = new Map()));
    return snapshotListing(this.o.store.authorizedRoot(record), plan, { own, type }, pictures);
  }

  /** The pictures made for a revision; none when there is nobody to make them, or the upload was stopped meanwhile. */
  private async picturesOf(record: ArtifactRecord, signal: AbortSignal): Promise<SharedFile[]> {
    if (!this.o.pictures || signal.aborted) return [];
    const stopped = new Promise<SharedFile[]>((resolve) => signal.addEventListener('abort', () => resolve([]), { once: true }));
    return Promise.race([this.o.pictures(record).catch(() => []), stopped]);
  }

  /** Why the service would refuse this listing before anything is sent, or `null`. */
  private refusal(record: ArtifactRecord, listing: SnapshotListing, meta: WebShareMeta, plan: SnapshotPlan): OpenArtifactsError | null {
    if (record.share?.flattened && !plan.flatten) {
      return new OpenArtifactsError(
        'type_missing',
        `${record.id} is shared as a page made with its type ${record.share.flattened}'s page, and that type is not on this computer now (or is another type of that id): install it again to update the share.`,
        { status: 409 },
      );
    }
    if (!meta.types.includes(plan.type)) {
      const flattens = !!flattenable(record, this.o.typeOf?.(record) ?? null);
      return new OpenArtifactsError(
        'unsupported_type',
        flattens
          ? `The share service cannot show ${record.type} artifacts, nor pages, which an artifact of a type with a page of its own is shared as.`
          : `The share service cannot show ${record.type} artifacts yet.`,
        { status: 422, current: { types: meta.types } satisfies WebShareErrorDetail },
      );
    }
    // A release newer than every viewer is shown with the newest one; only a service with no viewer at all is refused here.
    if (!webShareViewerFor(this.o.version, meta.viewers)) {
      return new OpenArtifactsError('viewer_too_new', `The share service has no viewer for this Open Artifacts (${this.o.version}) yet. Try again later.`, {
        status: 409,
        current: { viewers: meta.viewers } satisfies WebShareErrorDetail,
      });
    }
    const over = (limit: string, value: number, words: string): OpenArtifactsError =>
      new OpenArtifactsError('too_large', words, { status: 413, current: { limit, value } satisfies WebShareErrorDetail });
    // A flattened share counts its type's page too.
    const withType = plan.flatten ? ` (with its type ${plan.flatten.id}'s page: ${listing.typeFiles} files, ${listing.typeBytes} bytes)` : '';
    if (listing.files.length > meta.limits.files) return over('files', listing.files.length, `It has ${listing.files.length} files${withType}; a share takes at most ${meta.limits.files}.`);
    if (listing.bytes > meta.limits.share_bytes) return over('share_bytes', listing.bytes, `It is ${listing.bytes} bytes${withType}; a share takes at most ${meta.limits.share_bytes} bytes.`);
    const big = listing.files.find((f) => f.size > meta.limits.file_bytes);
    if (big) {
      const ofType = plan.flatten && big.file && big.file.startsWith(plan.flatten.dir) ? ` of its type ${plan.flatten.id}` : '';
      return over('file_bytes', big.size, `The file ${big.source ?? big.path}${ofType} is ${big.size} bytes; a shared file is at most ${meta.limits.file_bytes} bytes.`);
    }
    return null;
  }

  /** What a first share of the artifact would upload and leave out, and whether it can go (the confirmation's facts). */
  async facts(rawId: unknown, rawEndpoint?: unknown): Promise<WebShareFacts> {
    const record = this.record(rawId);
    const endpoint = record.share?.endpoint ?? this.endpoint(rawEndpoint);
    this.requireEnabled(endpoint);
    const account = this.stored(endpoint);
    let meta: WebShareMeta | null = null;
    let refusal: OpenArtifactsError | null = null;
    try {
      meta = await this.meta(endpoint);
    } catch (error) {
      refusal = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('connect_failed', message(error));
    }
    const plan = this.plan(record, meta);
    const listing = this.listing(record, plan);
    if (meta) refusal = this.refusal(record, listing, meta, plan);
    const flattened = flattenedFacts(plan, listing);
    const template = record.template ?? null;
    return {
      id: record.id,
      type: record.type,
      title: record.title,
      endpoint,
      signedIn: !!account,
      user: account?.user ?? null,
      files: listing.files.length,
      bytes: listing.bytes,
      left_out: listing.leftOut,
      can_share: !refusal,
      ...(refusal ? { refusal: { code: refusal.code, message: refusal.message, ...webShareDetail(refusal) } } : {}),
      viewer: meta ? webShareViewerFor(this.o.version, meta.viewers) : null,
      limits: meta?.limits ?? { share_bytes: 0, file_bytes: 0, files: 0 },
      terms_url: meta?.terms_url ?? '',
      privacy_url: meta?.privacy_url ?? '',
      ...(flattened ? { flattened } : {}),
      ...(template ? { template } : {}),
    };
  }

  // ---- starting, updating, stopping -------------------------------------------------------------------------------------

  /** Shares the artifact: create, upload, commit. Resolves once it is live. */
  async share(rawId: unknown, options: WebShareStartOptions = {}): Promise<WebShareStatusView> {
    const record = this.record(rawId);
    if (isSomeoneElses(record)) throw ownersOnly(record, 'share it');
    if (record.share) {
      throw new OpenArtifactsError('conflict', `${record.id} is shared already (${record.share.url}).`, { status: 409, fix: `Update it: open-artifacts share ${record.id} --update.` });
    }
    const endpoint = this.endpoint(options.endpoint);
    this.requireEnabled(endpoint);
    if (this.ops.has(record.id)) throw new OpenArtifactsError('conflict', `${record.id} is being uploaded to the share service already.`, { status: 409 });
    if (options.expires_in) await this.requireExpiry(endpoint, options.expires_in);
    // Taken down earlier and restored by the service since: shared again, it goes live at its own link.
    const restored = await this.restored(record.id, endpoint);
    if (restored?.remote.status === 'live') {
      // Its files were kept, so it is live again already, on its revision: taken back, and this is a new revision of it.
      this.takeBack(record.id, restored.ended, restored.remote);
      const change = changedFor(options, restored.remote);
      if (change) await this.settings(record.id, change);
      try {
        await this.run(this.record(record.id), 'update', options.title !== undefined ? { title: options.title } : {});
      } catch (error) {
        await this.gone(record.id, error);
        throw error;
      }
      return this.status(record.id);
    }
    // `pending`: its files were gone; the upload sends them again as a new revision of it.
    await this.run(record, 'start', { ...options, endpoint }, restored?.remote.id ?? null);
    return this.status(record.id);
  }

  /** A new revision of a shared artifact now: only what changed is uploaded. */
  async update(rawId: unknown): Promise<WebShareStatusView> {
    const record = this.record(rawId);
    this.requireEnabled(record.share?.endpoint);
    if (!record.share) throw notShared(record.id);
    try {
      await this.run(record, 'update', {});
    } catch (error) {
      await this.gone(record.id, error);
      throw this.saidExpired(record.id, error);
    }
    return this.status(record.id);
  }

  /** The refusal of a change to a share that turned out to have run out of time says so, and what to do. */
  private saidExpired(id: string, error: unknown): unknown {
    if (this.o.store.get(id)?.share || this.endedOf(id)?.status !== 'expired') return error;
    return new OpenArtifactsError('conflict', `The link of ${id} has expired: nothing was changed.`, { status: 409, fix: `Share it again, at a new link: open-artifacts share ${id}.` });
  }

  /** Refuses a time the service at `endpoint` cannot end a share after: it never does, or `seconds` is more than it takes. */
  private async requireExpiry(endpoint: string, seconds: number): Promise<void> {
    const caps = (await this.o.expiry?.(endpoint)) ?? null;
    if (!caps) throw noExpiry(endpoint);
    if (!shareExpiryFits(seconds, caps.max)) {
      throw new OpenArtifactsError('invalid_argument', `The share service at ${endpoint} ends a link by itself after ${shareExpiryWords(caps.max ?? SHARE_EXPIRY_MAX)} at most.`);
    }
  }

  /**
   * After a refusal that may mean the share is no longer there (stopped elsewhere, taken down by the service): reads it
   * again, so the record and `ended` say so. Quiet: the refusal itself is what the caller answers.
   */
  private async gone(id: string, error: unknown): Promise<void> {
    const code = (error as OpenArtifactsError)?.code;
    if (code !== 'not_found' && code !== 'conflict' && code !== 'forbidden') return;
    if (!this.o.store.get(id)?.share || this.ops.has(id)) return;
    await this.refresh(id).catch(() => undefined);
  }

  /**
   * Stops sharing: the link answers 404 from then on. An upload under way is stopped first. Works with sharing turned
   * off too: a link shared before can always be stopped.
   */
  async stop(rawId: unknown): Promise<WebShareStatusView> {
    const record = this.record(rawId);
    const op = this.ops.get(record.id);
    if (op) {
      op.abort.abort();
      await op.done.catch(() => undefined);
    }
    const share = this.o.store.get(record.id)?.share;
    if (!share) throw notShared(record.id);
    try {
      await this.client(share.endpoint).remove(share.id);
    } catch (error) {
      // Gone there already (stopped elsewhere, removed): nothing is left to stop.
      if ((error as OpenArtifactsError).code !== 'not_found') throw error;
    }
    this.disarm(record.id);
    this.progress.delete(record.id);
    this.setEnded(record.id, null);
    this.save(record.id, null);
    this.o.log(`share: stopped sharing ${record.id} (${share.url})`);
    this.o.shareEnded?.(record.id, share, 'stopped');
    return this.status(record.id);
  }

  /**
   * Forgets the artifact's share because a change of a shared folder here ended it at the service (the service's
   * `revoked`: an artifact shared through shared folders that is in no live one any more). Nothing is sent; nothing
   * "ended".
   */
  dropShare(id: string, shareId: string): boolean {
    const share = this.o.store.get(id)?.share;
    if (!share || share.id !== shareId) return false;
    this.disarm(id);
    this.progress.delete(id);
    this.save(id, null);
    this.o.log(`share: ${id} is no longer shared at ${share.endpoint}: it left its last shared folder there`);
    return true;
  }

  /** The service's discovery document (`/meta`): its terms, limits and types; kept a while. */
  serviceMeta(endpoint: string): Promise<WebShareMeta> {
    return this.meta(endpoint);
  }

  /** A client of `endpoint` for its shared folder calls, once this computer is signed in there. */
  folderClient(endpoint: string): WebShareClient {
    if (!this.stored(endpoint)) throw notSignedIn(endpoint);
    return this.client(endpoint);
  }

  /**
   * Changes a share: automatic updates (`auto`), the copy button (`allow_copy`), the title, when it ends by itself
   * (`expires_in`: seconds from now, `null`: it does not), and for an artifact made with a template whether the share
   * names it (`template`).
   */
  async settings(rawId: unknown, patch: { auto?: boolean; allow_copy?: boolean; title?: string; template?: boolean; expires_in?: number | null }): Promise<WebShareStatusView> {
    const record = this.record(rawId);
    this.requireEnabled(record.share?.endpoint);
    const share = record.share;
    if (!share) throw notShared(record.id);
    let next: ArtifactWebShare = { ...share };
    let expires = patch.expires_in;
    if (expires) await this.requireExpiry(share.endpoint, expires);
    // Already so, at a service that ends no share by itself: nothing to ask it.
    else if (expires === null && !share.expires_at && !(await this.o.expiry?.(share.endpoint))) expires = undefined;
    if (patch.allow_copy !== undefined || patch.title !== undefined || expires !== undefined) {
      const body = {
        ...(patch.allow_copy !== undefined ? { allow_copy: patch.allow_copy } : {}),
        ...(patch.title !== undefined ? { title: String(patch.title).slice(0, 200) } : {}),
        ...(expires !== undefined ? { expires_in: expires } : {}),
      };
      let answer: { share: WebShare };
      try {
        answer = await this.client(share.endpoint).patch(share.id, body);
      } catch (error) {
        await this.gone(record.id, error);
        throw this.saidExpired(record.id, error);
      }
      next = withExpiry({ ...next, allow_copy: answer.share.allow_copy, ...(body.title !== undefined ? { title: body.title } : {}) }, answer.share);
      if (expires !== undefined && !endsAsAsked(answer.share, expires)) {
        this.save(record.id, next);
        throw noExpiry(share.endpoint);
      }
    }
    if (patch.auto !== undefined) next.auto = patch.auto;
    // Whether it names its template: what goes up changes, so the share is behind until its next revision.
    if (patch.template === false) next.template = false;
    else if (patch.template === true) delete next.template;
    this.save(record.id, next);
    if (patch.auto === true) this.arm(record.id, true);
    if (patch.auto === false) this.disarm(record.id);
    return this.status(record.id);
  }

  /**
   * Tells the service the share moved to a live artifact on its site (`live_url`: its page redirects there), or no
   * longer did (`null`), and keeps it on the record. Moving it turns its automatic updates off: the live artifact is
   * the original from then on. A service from before `live_url` refuses it (or does not say it back): `unsupported`,
   * and nothing is kept.
   */
  async setLiveUrl(rawId: unknown, liveUrl: string | null): Promise<WebShareStatusView> {
    const record = this.record(rawId);
    const share = record.share;
    if (!share) throw notShared(record.id);
    let answer: { share: WebShare };
    try {
      answer = await this.client(share.endpoint).patch(share.id, { live_url: liveUrl });
    } catch (error) {
      const code = (error as OpenArtifactsError).code;
      if (code === 'invalid_request' || code === 'invalid_argument' || (error as OpenArtifactsError).status === 400) {
        throw new OpenArtifactsError('unsupported', `The share service at ${share.endpoint} cannot redirect a snapshot's link to a live artifact (it is older than that).`, { status: 422 });
      }
      throw error;
    }
    if (liveUrl && answer.share.live_url !== liveUrl) {
      throw new OpenArtifactsError('unsupported', `The share service at ${share.endpoint} did not take the live artifact's address (it is older than that).`, { status: 422 });
    }
    const next: ArtifactWebShare = withExpiry({ ...share, allow_copy: answer.share.allow_copy }, answer.share);
    if (liveUrl) {
      next.live_url = liveUrl;
      next.auto = false;
      this.disarm(record.id);
    } else delete next.live_url;
    this.save(record.id, next);
    this.o.log(`share: ${record.id}'s link ${liveUrl ? `redirects to ${liveUrl}` : 'no longer redirects'} (${share.url})`);
    return this.status(record.id);
  }

  /**
   * Reads the share from the service again. One whose time ran out, stopped elsewhere, removed by the service or gone
   * is no longer kept here (`ended` says which); so is one the service took down and restored `pending` since (its
   * files were gone): `removed`, shared again at its link. The answer's `remote` is the service's view of it. Works
   * with sharing turned off too.
   */
  async refresh(rawId: unknown): Promise<WebShareStatusView> {
    const record = this.record(rawId);
    const share = record.share;
    if (!share) {
      // Taken down earlier: the service may have restored it since. `pending`: its files were gone, and shared again it
      // goes live at its link. `live`: they were kept, and it is live again at its link: taken back here.
      const ended = this.endedOf(record.id);
      if (!ended || ended.status !== 'removed') throw notShared(record.id);
      let remote: WebShare | null = null;
      try {
        remote = (await this.client(ended.endpoint).get(ended.share)).share;
      } catch (error) {
        if ((error as OpenArtifactsError).code !== 'not_found') throw error;
      }
      if (!remote) {
        const { was: _was, folders: _folders, ...rest } = ended;
        this.setEnded(record.id, { ...rest, status: 'gone' });
      } else if (restoredLive(ended, remote)) this.takeBack(record.id, ended, remote);
      return { ...this.status(record.id), remote };
    }
    let remote: WebShare | null = null;
    try {
      remote = (await this.client(share.endpoint).get(share.id)).share;
    } catch (error) {
      if ((error as OpenArtifactsError).code !== 'not_found') throw error;
    }
    // A committed share is `pending` again only once the service took it down and restored it after its files were gone,
    // nobody here asking meanwhile: taken down, and restored (shared again, it goes live at its link).
    const restoredBare = remote?.status === 'pending';
    if (!remote || remote.status === 'revoked' || remote.status === 'removed' || restoredBare) {
      this.disarm(record.id);
      const ended: EndedShare = {
        status: remote?.status === 'removed' || restoredBare ? 'removed' : remote?.status === 'revoked' ? (remote.expired ? 'expired' : 'revoked') : 'gone',
        url: share.url,
        ...(remote?.removed_reason ? { reason: remote.removed_reason } : {}),
        at: new Date().toISOString(),
        endpoint: share.endpoint,
        share: share.id,
        // What is needed to take it back if the service restores it live (or another computer shares it again).
        ...(remote?.status === 'removed' || restoredBare ? { was: share } : {}),
      };
      this.setEnded(record.id, ended);
      this.save(record.id, null);
      this.o.log(`share: ${record.id} is no longer shared at ${share.endpoint} (${restoredBare ? 'removed, and restored without its files: shared again, it goes live at its link' : ended.status})`);
      const left = this.o.shareEnded?.(record.id, share, ended.status);
      if (ended.status === 'removed' && left?.length) this.setEnded(record.id, { ...ended, folders: left });
    } else {
      const next = reconcile(share, remote);
      if (next) this.save(record.id, next);
      // Its live revision has no preview picture: this computer's current one goes, once it has one.
      if (remote.content?.preview === false) this.previewSoon(record.id);
    }
    return { ...this.status(record.id), remote };
  }

  /** The signed-in person's shares at the endpoint, each with the artifact here shared as it (with sharing off too). */
  async list(options: { all?: boolean; endpoint?: unknown } = {}): Promise<{ endpoint: string; shares: WebShareListed[] }> {
    const endpoint = this.endpoint(options.endpoint);
    if (!this.stored(endpoint)) throw notSignedIn(endpoint);
    const { shares } = await this.client(endpoint).list(options.all === true);
    const mine = new Map<string, string>();
    for (const record of this.o.store.list()) if (record.share?.endpoint === endpoint) mine.set(record.share.id, record.id);
    return { endpoint, shares: shares.map((share) => ({ ...share, artifact: mine.get(share.id) ?? null })) };
  }

  /** Writes the record's share without moving its `updatedAt` (a share is not an edit of the artifact). */
  private save(id: string, share: ArtifactWebShare | null): void {
    const record = this.o.store.get(id);
    if (!record) return;
    this.o.store.update(id, { share, updatedAt: record.updatedAt });
    if (record.share?.expires_at !== share?.expires_at) this.watchExpiry();
  }

  // ---- shares that end by themselves ----------------------------------------------------------------------------------

  /** Waits for the next share whose time runs out, to read it again then ({@link readLapsed}). */
  private watchExpiry(): void {
    clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    if (!this.started || this.closed) return;
    let next = Number.POSITIVE_INFINITY;
    for (const record of this.o.store.list()) next = Math.min(next, this.expiryLook(record.share));
    if (next === Number.POSITIVE_INFINITY) return;
    this.expiryTimer = setTimeout(() => void this.readLapsed(), Math.min(Math.max(next - Date.now(), 0), EXPIRY_LOOK_MS));
    this.expiryTimer.unref?.();
  }

  /** When a share is next asked about because its time passed (ms); infinity: never. */
  private expiryLook(share: ArtifactWebShare | null | undefined): number {
    const at = share?.expires_at ? Date.parse(share.expires_at) : Number.NaN;
    if (!share || !Number.isFinite(at)) return Number.POSITIVE_INFINITY;
    return Math.max(at + EXPIRY_GRACE_MS, this.lapsed.get(share.id)?.at ?? 0);
  }

  /**
   * Reads the shares whose time passed by this computer's clock. The service's word counts: one it still has (its
   * clock is behind, or the time was moved from another computer) stays, and one it cannot be asked about is asked
   * about again later.
   */
  private async readLapsed(): Promise<void> {
    for (const { id, share } of this.o.store.list()) {
      if (this.closed) return;
      if (!share || !shareLapsed(share.expires_at) || this.expiryLook(share) > Date.now() || this.ops.has(id)) continue;
      const reads = (this.lapsed.get(share.id)?.reads ?? 0) + 1;
      this.lapsed.set(share.id, { reads, at: Date.now() + Math.min(EXPIRY_RETRY_MAX_MS, EXPIRY_RETRY_MS * 2 ** Math.min(reads - 1, 16)) });
      await this.refresh(id).catch((error: unknown) => this.o.log(`share: could not ask about ${id}, whose link's time is over: ${message(error)}`));
      const kept = this.o.store.get(id)?.share;
      if (kept?.id !== share.id || !shareLapsed(kept.expires_at)) this.lapsed.delete(share.id);
    }
    this.watchExpiry();
  }

  // ---- one upload ------------------------------------------------------------------------------------------------------

  private setProgress(id: string, progress: WebShareProgress, force = true): void {
    this.progress.set(id, progress);
    const now = Date.now();
    if (!force && now - (this.lastSent.get(id) ?? 0) < PROGRESS_MS) return;
    this.lastSent.set(id, now);
    this.o.emit?.({ type: 'webshare/progress', id, progress: { ...progress } });
  }

  /**
   * Runs one start or update of the artifact; one at a time per artifact (`conflict` while another runs). `restored`:
   * a start that is a new revision of that share, which the service restored `pending` after taking it down.
   */
  private async run(record: ArtifactRecord, kind: 'start' | 'update', options: WebShareStartOptions, restored: string | null = null): Promise<void> {
    if (this.ops.get(record.id)) throw new OpenArtifactsError('conflict', `${record.id} is being uploaded to the share service already.`, { status: 409 });
    const abort = new AbortController();
    const op: Operation = { kind, abort, done: Promise.resolve() };
    op.done = (async () => {
      const progress: WebShareProgress = { phase: 'listing', kind, files_done: 0, files_total: 0, bytes_done: 0, bytes_total: 0, files_kept: 0, error: null, code: null, at: new Date().toISOString() };
      this.setProgress(record.id, progress);
      try {
        // A file that changed while it went up starts the revision again, once.
        for (let attempt = 0; ; attempt++) {
          const changed = await this.upload(record.id, kind, options, restored, progress, abort.signal);
          if (!changed) break;
          if (attempt >= 1) throw new OpenArtifactsError('conflict', 'Files kept changing while they were uploaded. Try again once the artifact is quiet.', { status: 409 });
        }
        this.setProgress(record.id, { ...progress, phase: 'done', error: null, code: null, at: new Date().toISOString() });
      } catch (error) {
        const failure = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
        this.setProgress(record.id, { ...progress, phase: 'failed', error: failure.message, code: failure.code, at: new Date().toISOString() });
        this.o.log(`share: ${kind === 'start' ? 'sharing' : 'updating'} ${record.id} failed: ${failure.code}: ${failure.message}`);
        throw failure;
      }
    })();
    this.ops.set(record.id, op);
    try {
      await op.done;
    } finally {
      if (this.ops.get(record.id) === op) this.ops.delete(record.id);
    }
  }

  /**
   * One revision: list, create (the share, or a new content of it), upload `missing`, the preview, commit, keep.
   * `true` when a file changed between listing and upload (the caller starts again).
   */
  private async upload(id: string, kind: 'start' | 'update', options: WebShareStartOptions, restoredId: string | null, progress: WebShareProgress, signal: AbortSignal): Promise<boolean> {
    const stopped = (): void => {
      if (signal.aborted) throw new OpenArtifactsError('cancelled', 'The upload was stopped.', { status: 409 });
    };
    const record = this.record(id);
    const share = record.share ?? null;
    if (kind === 'update' && !share) throw notShared(id);
    const endpoint = share?.endpoint ?? this.endpoint(options.endpoint);
    if (!this.stored(endpoint)) throw notSignedIn(endpoint);
    const client = this.client(endpoint);
    const meta = await this.meta(endpoint);
    stopped();
    const plan = this.plan(record, meta, share ? undefined : options.template !== false);
    const refused = this.refusal(record, this.listing(record, plan), meta, plan);
    if (refused) throw refused;
    const pictures = await this.picturesOf(record, signal);
    let listing = this.listing(record, plan, pictures);
    // The pictures are an extra: a share that has no room for them goes without.
    if (pictures.length && this.refusal(record, listing, meta, plan)) listing = this.listing(record, plan);
    const title = options.title !== undefined ? options.title.slice(0, 200) || record.id : sharedTitle(record);
    // `title` is kept with the share below: the artifact's title differing from it later is a change to send.
    stopped();
    // A share the service took down and then restored `pending`: shared again, it goes live at its own link.
    const restored = share ? null : restoredId;
    const begin = () => {
      const manifest: WebShareManifest = { type: plan.type, type_release: plan.release, runtime: this.o.version, files: manifestFiles(listing.files) };
      const old = share?.id ?? restored;
      if (old) return client.newContent(old, { title, manifest });
      return client.create({ title, ...(options.allow_copy !== undefined ? { allow_copy: options.allow_copy } : {}), ...(options.visibility === 'folder' ? { visibility: 'folder' as const } : {}), ...(options.expires_in ? { expires_in: options.expires_in } : {}), manifest });
    };
    const started = await begin().catch((error: unknown) => {
      if (!pictures.length || !NO_ROOM.has((error as OpenArtifactsError).code)) throw error;
      listing = this.listing(record, plan);
      return begin();
    });
    if (!share && !restored) this.pending(id, { endpoint, share: started.share.id, startedAt: new Date().toISOString() });
    const forget = async (): Promise<void> => {
      // An update's revision runs out by itself; the live one stays. A restored share is the service's to remove.
      if (share || restored) return;
      try {
        await client.remove(started.share.id);
      } catch (error) {
        this.o.log(`share: could not delete the unfinished share ${started.share.id}: ${message(error)}`);
        return; // kept in share-pending.json: deleted at the next start
      }
      this.pending(id, null);
    };
    try {
      // Asked to end by itself, and the service does not say when it will: it would stay open, so it does not go live.
      if (!share && !restored && options.expires_in && !endsAsAsked(started.share, options.expires_in)) throw noExpiry(endpoint);
      const byPath = new Map(listing.files.map((f) => [f.path, f]));
      const send = (paths: readonly string[]): SharedFile[] => paths.map((p) => byPath.get(p)).filter((f): f is SharedFile => !!f);
      let todo = send(started.content.missing);
      Object.assign(progress, {
        phase: 'uploading',
        files_total: todo.length,
        bytes_total: todo.reduce((n, f) => n + f.size, 0),
        files_kept: listing.files.length - todo.length,
        at: new Date().toISOString(),
      } satisfies Partial<WebShareProgress>);
      this.setProgress(id, { ...progress });
      for (let round = 0; ; round++) {
        if (await this.sendFiles(id, client, started.content.upload_url, todo, progress, signal)) {
          // A first share is deleted and made again; an update's revision is left to run out.
          await forget();
          return true;
        }
        stopped();
        const picture = this.previewOf(record);
        const previewSent = picture
          ? await client.preview(started.share.id, started.content.id, picture.bytes, picture.type).then(
              () => true,
              (error) => {
                this.o.log(`share: the preview of ${id} was not taken: ${message(error)}`);
                return false;
              },
            )
          : false;
        Object.assign(progress, { phase: 'committing', at: new Date().toISOString() });
        this.setProgress(id, { ...progress });
        const change = restored ? changedFor(options, started.share) : null;
        if (restored && change) {
          const { share: changed } = await client.patch(restored, change);
          if (change.expires_in !== undefined && !endsAsAsked(changed, change.expires_in)) throw noExpiry(endpoint);
        }
        try {
          const { share: live } = await client.commit(started.share.id, started.content.id);
          this.pending(id, null);
          const kept: ArtifactWebShare = {
            id: live.id,
            url: live.url,
            endpoint,
            content_id: live.content?.id ?? started.content.id,
            updated_at: live.updated_at,
            allow_copy: live.allow_copy,
            auto: this.o.store.get(id)?.share?.auto ?? false,
            digest: listingDigest(listing.files),
            title,
            // Flattened into a page with its type's page: every update goes the same way.
            ...(plan.flatten ? { flattened: plan.flatten.id } : {}),
            // Its template left out: kept so (changed meanwhile: the next update sends that).
            ...((share ? this.o.store.get(id)?.share?.template === false : options.template === false) ? { template: false as const } : {}),
            // Whether the revision has a preview: the service's word when it says, else whether this computer's went up.
            preview: typeof live.content?.preview === 'boolean' ? live.content.preview : previewSent,
          };
          // An update keeps what the share was; a first share is what it was made as (the service's word when it says).
          const visibility = share ? share.visibility : (live.visibility ?? (restored ? undefined : options.visibility));
          if (visibility === 'folder') kept.visibility = 'folder';
          // An update of a snapshot whose link redirects to a live artifact keeps the redirect (the service's word first).
          const liveUrl = live.live_url === undefined ? share?.live_url : (live.live_url ?? undefined);
          if (share && liveUrl) kept.live_url = liveUrl;
          // When it ends by itself: the service's word, else as it was (a new revision never moves it).
          const expiresAt = live.expires_at === undefined ? (share ? this.o.store.get(id)?.share?.expires_at : (started.share.expires_at ?? undefined)) : (live.expires_at ?? undefined);
          if (expiresAt) kept.expires_at = expiresAt;
          this.save(id, kept);
          this.setEnded(id, null);
          this.o.log(`share: ${share ? 'updated' : restored ? 'shared again (restored)' : 'shared'} ${id} ${whereShared(kept)} (${todo.length} file(s) sent, ${progress.files_kept} kept)`);
          return false;
        } catch (error) {
          const missing = webShareDetail(error).missing;
          if ((error as OpenArtifactsError).code !== 'incomplete' || round >= 1 || !missing?.length) throw error;
          todo = send(missing);
        }
      }
    } catch (error) {
      await forget();
      throw error;
    }
  }

  /** The preview picture to send, with the type its bytes have: a PNG or a JPEG of at most 1 MiB, else `null`. */
  private previewOf(record: ArtifactRecord): { bytes: Uint8Array; type: 'image/png' | 'image/jpeg' } | null {
    try {
      const bytes = this.o.preview?.(record) ?? null;
      if (!bytes || bytes.length > WEB_SHARE_PREVIEW_MAX_BYTES) return null;
      const type = webSharePreviewType(bytes);
      return type ? { bytes, type } : null;
    } catch {
      return null;
    }
  }

  /**
   * Uploads `todo`, {@link WEB_SHARE_UPLOADS_AT_ONCE} at a time, each tried again after a failure the network or the
   * service may not repeat. `true` when a file is not what the manifest said any more (it changed on disk).
   */
  private async sendFiles(id: string, client: WebShareClient, uploadUrl: string, todo: readonly SharedFile[], progress: WebShareProgress, signal: AbortSignal): Promise<boolean> {
    let next = 0;
    let changed = false;
    const inner = new AbortController();
    const both = AbortSignal.any([signal, inner.signal]);
    const worker = async (): Promise<void> => {
      while (!changed && !both.aborted && next < todo.length) {
        const file = todo[next++]!;
        for (let attempt = 1; ; attempt++) {
          let bytes: Uint8Array;
          let sha256: string;
          try {
            ({ bytes, sha256 } = readShared(file));
          } catch {
            changed = true; // gone meanwhile
            inner.abort();
            return;
          }
          if (sha256 !== file.sha256 || bytes.length !== file.size) {
            changed = true;
            inner.abort();
            return;
          }
          try {
            await client.upload(uploadUrl, file.path, bytes, sha256, both);
            break;
          } catch (error) {
            const code = (error as OpenArtifactsError).code;
            if (both.aborted) {
              if (changed) return;
              throw new OpenArtifactsError('cancelled', 'The upload was stopped.', { status: 409 });
            }
            if (!UPLOAD_RETRIES.has(code) || attempt >= UPLOAD_TRIES) throw error;
            const retryAfter = webShareDetail(error).retry_after;
            const wait = retryAfter !== undefined ? retryAfter * 1000 : (this.o.retryMs ?? 1000) * 2 ** (attempt - 1);
            this.o.log(`share: ${file.path} of ${id}: ${code}, trying again (${attempt}/${UPLOAD_TRIES - 1})`);
            await sleepFor(wait, both);
          }
        }
        progress.files_done++;
        progress.bytes_done += file.size;
        this.setProgress(id, { ...progress }, false);
      }
    };
    const workers = Array.from({ length: Math.min(WEB_SHARE_UPLOADS_AT_ONCE, todo.length) }, worker);
    const results = await Promise.allSettled(workers);
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed && !changed) throw failed.reason;
    if (signal.aborted) throw new OpenArtifactsError('cancelled', 'The upload was stopped.', { status: 409 });
    return changed;
  }

  // ---- a missing preview ----------------------------------------------------------------------------------------------

  /**
   * The artifact may have a picture its share's live revision lacks (a thumbnail was just stored or chosen, its folder
   * was sent, the service said it has none): {@link sendPreview} runs a moment later, once for a burst, one artifact at
   * a time, never holding up the caller. Nothing when it is not shared or its revision has a preview.
   */
  previewSoon(id: string): void {
    const share = this.o.store.get(id)?.share;
    if (!share || share.preview === true || this.closed || this.previewTimers.has(id)) return;
    const timer = setTimeout(() => {
      this.previewTimers.delete(id);
      this.previewQueue.add(id);
      void this.drainPreviews();
    }, this.o.previewDelayMs ?? SHARE_PREVIEW_DELAY_MS);
    timer.unref?.();
    this.previewTimers.set(id, timer);
  }

  private async drainPreviews(): Promise<void> {
    if (this.previewing) return;
    this.previewing = true;
    try {
      for (let id = first(this.previewQueue); id !== undefined && !this.closed; id = first(this.previewQueue)) {
        this.previewQueue.delete(id);
        await this.sendPreview(id).catch((error) => this.o.log(`share: the preview of ${id} was not sent: ${message(error)}`));
      }
    } finally {
      this.previewing = false;
    }
  }

  /**
   * Sends the artifact's current picture to its share's live revision when that revision has none: shared to a share
   * service with sharing on there and this computer signed in, no upload under way, the share not behind the folder
   * (never a picture of changes not sent), and a picture to send ({@link previewOf}). A share kept without knowing
   * (`preview` absent) asks the service first; one that does not say (an older service) is left as it is. Once per
   * revision in a run: a refusal (an older service takes a preview only with a new revision) is logged and not tried
   * again. `true` when it went up; never throws.
   */
  async sendPreview(id: string): Promise<boolean> {
    const record = this.o.store.get(id);
    const share = record?.share;
    if (!record || !share || share.preview === true || this.closed) return false;
    if (!this.enabled() || this.o.refusal?.(share.endpoint) || !this.stored(share.endpoint) || this.ops.has(id)) return false;
    const key = `${share.endpoint} ${share.id} ${share.content_id}`;
    if (this.previewTried.has(key) || this.behind(record)) return false;
    const picture = this.previewOf(record);
    if (!picture) return false;
    this.previewTried.add(key);
    const client = this.client(share.endpoint);
    // Still the same share, on the same revision, nothing going up: a new revision carries its own preview.
    const same = (): ArtifactWebShare | null => {
      const now = this.o.store.get(id)?.share;
      return now && now.id === share.id && now.content_id === share.content_id && !this.ops.has(id) ? now : null;
    };
    if (share.preview === undefined) {
      let has: boolean | undefined;
      try {
        const { share: remote } = await client.get(share.id);
        has = remote.status === 'live' && remote.content?.id === share.content_id ? remote.content.preview : undefined;
      } catch (error) {
        this.o.log(`share: could not ask ${share.endpoint} whether ${id}'s share has a preview: ${message(error)}`);
        return false;
      }
      // An older service does not say: nothing is sent.
      if (has === undefined) return false;
      const now = same();
      if (!now) return false;
      this.save(id, { ...now, preview: has });
      if (has) return false;
    }
    if (!same()) return false;
    try {
      await client.preview(share.id, share.content_id, picture.bytes, picture.type);
    } catch (error) {
      const older = (error as OpenArtifactsError).code === 'conflict' ? ' (this share service takes a preview only with a new revision)' : '';
      this.o.log(`share: the preview of ${id} was not taken by ${share.endpoint}${older}: ${message(error)}`);
      return false;
    }
    const now = same();
    if (now) this.save(id, { ...now, preview: true });
    this.o.log(`share: sent the preview of ${id} to ${share.url}`);
    return true;
  }

  // ---- shares that ended elsewhere ------------------------------------------------------------------------------------

  private endedOf(id: string): EndedShare | null {
    const value = readJson<Record<string, EndedShare>>(files.shareEnded(), {})[id];
    return value && typeof value.share === 'string' && typeof value.endpoint === 'string' ? value : null;
  }

  /** Keeps (or forgets, `null`) how an artifact's share ended, across restarts. */
  private setEnded(id: string, value: EndedShare | null): void {
    const file = files.shareEnded();
    const all = readJson<Record<string, EndedShare>>(file, {});
    if (value) all[id] = value;
    else if (all[id]) delete all[id];
    else return;
    writeJson(file, all, 0o600);
  }

  /**
   * The artifact's share that was taken down at `endpoint`, as the service has it now that it restored it (`pending`:
   * its files were gone; `live`: they were kept), with its kept ending; `null` when it was not taken down there, or the
   * service has not restored it (or cannot be asked).
   */
  private async restored(id: string, endpoint: string): Promise<{ ended: EndedShare; remote: WebShare } | null> {
    const ended = this.endedOf(id);
    if (!ended || ended.status !== 'removed' || ended.endpoint !== endpoint) return null;
    if (!this.stored(endpoint)) return null;
    try {
      const { share: remote } = await this.client(endpoint).get(ended.share);
      return remote.status === 'pending' || restoredLive(ended, remote) ? { ended, remote } : null;
    } catch {
      return null;
    }
  }

  /**
   * Takes back a share the service took down and has restored live since (its files were kept): kept on the record
   * again as the service answers it, as {@link refresh} reads a share (its revision, title, copy button, page,
   * redirect); its ending forgotten; its automatic updates armed again when it had them. On the revision this computer
   * last sent, it keeps that revision's digest; on another one (sent from another computer), it is behind.
   */
  private takeBack(id: string, ended: EndedShare, remote: WebShare): ArtifactWebShare {
    // An ending kept before `was` was: what the service says, on a revision not known here.
    const was: ArtifactWebShare =
      ended.was && ended.was.id === remote.id
        ? ended.was
        : {
            id: remote.id,
            url: remote.url,
            endpoint: ended.endpoint,
            content_id: '',
            updated_at: remote.updated_at,
            allow_copy: remote.allow_copy,
            auto: false,
            // A page at the service of an artifact that is not one here: it was flattened from its type.
            ...(remote.type === 'page' && this.o.store.get(id)?.type !== 'page' ? { flattened: this.o.store.get(id)!.type } : {}),
          };
    const share: ArtifactWebShare = { ...(reconcile(was, remote) ?? was), url: remote.url, endpoint: ended.endpoint };
    this.save(id, share);
    this.setEnded(id, null);
    this.o.log(`share: ${id} is shared again ${whereShared(share)}: the share service restored it`);
    if (share.auto) this.arm(id, false);
    if (ended.folders?.length) this.o.shareBack?.(id, share, ended.folders);
    return share;
  }

  /**
   * Asks the service again about the artifacts whose shares it took down and that the shared folder `folder` left out
   * on `site` then: each one restored live since is taken back (and so goes back into its folders). Answers those
   * taken back. Quiet: one that cannot be asked stays as it was.
   */
  async recheckLeftOut(folder: string, site: string): Promise<string[]> {
    const back: string[] = [];
    for (const [id, ended] of Object.entries(readJson<Record<string, EndedShare>>(files.shareEnded(), {}))) {
      if (ended?.status !== 'removed' || !Array.isArray(ended.folders) || !ended.folders.some((at) => at.folder === folder && at.site === site)) continue;
      if (!this.o.store.get(id) || this.o.store.get(id)?.share) continue;
      try {
        await this.refresh(id);
        if (this.o.store.get(id)?.share) back.push(id);
      } catch (error) {
        this.o.log(`share: could not ask about ${id}, taken down at ${ended.endpoint}: ${message(error)}`);
      }
    }
    return back;
  }

  // ---- first shares cut short ---------------------------------------------------------------------------------------

  /** Keeps (or forgets, `null`) a first share created and not committed yet. */
  private pending(id: string, value: PendingStart | null): void {
    const file = files.sharePending();
    const all = readJson<Record<string, PendingStart>>(file, {});
    if (value) all[id] = value;
    else if (all[id]) delete all[id];
    else return;
    writeJson(file, all, 0o600);
  }

  /** Deletes the first shares a stopped daemon left uncommitted (they never went live). */
  private async cleanUp(): Promise<void> {
    const file = files.sharePending();
    const all = readJson<Record<string, PendingStart>>(file, {});
    for (const [id, left] of Object.entries(all)) {
      if (this.closed) return;
      if (this.o.store.get(id)?.share?.id === left.share) {
        this.pending(id, null);
        continue;
      }
      try {
        await this.client(left.endpoint).remove(left.share);
        this.o.log(`share: deleted the unfinished share ${left.share} of ${id}`);
      } catch (error) {
        const code = (error as OpenArtifactsError).code;
        if (code !== 'not_found' && code !== 'unauthorized' && code !== 'forbidden') {
          this.o.log(`share: could not delete the unfinished share ${left.share} yet: ${message(error)}`);
          continue;
        }
      }
      this.pending(id, null);
    }
  }

  // ---- automatic updates --------------------------------------------------------------------------------------------

  /**
   * Starts: deletes first shares left unfinished, and arms automatic updates of every share that has them on. A folder
   * changed since its share's last update gets one after the usual quiet time.
   */
  start(): void {
    void this.cleanUp().catch((error) => this.o.log(`share: ${message(error)}`));
    for (const record of this.o.store.list()) if (record.share?.auto) this.arm(record.id, false);
    this.started = true;
    this.watchExpiry();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.expiryTimer);
    for (const flow of this.flows.values()) flow.abort.abort();
    this.flows.clear();
    for (const op of this.ops.values()) op.abort.abort();
    for (const id of [...this.autos.keys()]) this.disarm(id);
    for (const timer of this.previewTimers.values()) clearTimeout(timer);
    this.previewTimers.clear();
    this.previewQueue.clear();
  }

  /**
   * The artifact was deleted here (its record went to the trash, its folder stays): its automatic updates stop. Its
   * share stays live at the service: deleting is undone by restoring the record, and only the person stops a share.
   */
  removed(id: string): void {
    this.disarm(id);
    this.caches.delete(id);
  }

  /**
   * A record changed (restored from the trash, renamed, among others): a share with automatic updates on is armed again,
   * and a new title goes up once it stops changing, like a file.
   */
  recordChanged(record: ArtifactRecord): void {
    if (!record.share?.auto) return;
    if (!this.autos.has(record.id)) this.arm(record.id, false);
    else if (this.titleBehind(record)) this.touched(record.id);
  }

  /** Whether an upload is under way (the daemon does not stop for idleness meanwhile). */
  busy(): boolean {
    return this.ops.size > 0 || this.draining || this.previewing;
  }

  /** Watches the folder of a share with automatic updates; `now` schedules one (it was just turned on). */
  private arm(id: string, now: boolean): void {
    const record = this.o.store.get(id);
    if (!record?.share?.auto || this.closed) return;
    let state = this.autos.get(id);
    if (!state) {
      state = { watcher: null, timer: undefined, nextAt: null, failures: 0, lastError: null, code: null, startedAt: null, notBefore: 0, limited: 0 };
      this.autos.set(id, state);
      if (this.o.watch !== false) {
        try {
          state.watcher = watch(this.o.store.authorizedRoot(record), { recursive: true }, (_event, name) => {
            const path = String(name ?? '').replaceAll('\\', '/');
            if (/^(history|_agent)(\/|$)|^comments\.json$|(^|\/)\./.test(path)) return;
            this.touched(id);
          });
          state.watcher.on('error', () => undefined);
        } catch (error) {
          this.o.log(`share: cannot watch ${record.root} for automatic updates: ${message(error)}`);
        }
      }
    }
    if (now) this.schedule(id, this.delay());
    else if (this.behind(record)) this.schedule(id, this.delay());
  }

  private disarm(id: string): void {
    const state = this.autos.get(id);
    if (!state) return;
    this.autos.delete(id);
    clearTimeout(state.timer);
    state.watcher?.close();
    const at = this.queue.indexOf(id);
    if (at >= 0) this.queue.splice(at, 1);
  }

  private delay(): number {
    return this.o.autoDelayMs ?? SHARE_AUTO_DELAY_MS;
  }

  private minInterval(): number {
    return this.o.autoMinIntervalMs ?? SHARE_AUTO_MIN_INTERVAL_MS;
  }

  /** The soonest an automatic update of `state`'s artifact may start: a minute after the last start, after `retry-after`. */
  private earliest(state: AutoState): number {
    return Math.max(state.notBefore, state.startedAt === null ? 0 : state.startedAt + this.minInterval());
  }

  /**
   * Whether the shared files of the folder are not those of the live revision: their digest differs from the one kept
   * with the share (a share kept without one counts as changed, once). File times and the service's clock are never
   * compared.
   */
  private changedSince(record: ArtifactRecord): boolean {
    const digest = record.share?.digest;
    if (!digest) return true;
    try {
      return listingDigest(this.listing(record, this.plan(record, null)).files) !== digest;
    } catch {
      return false;
    }
  }

  /**
   * Whether the artifact's title is not the one last sent to the service with its share (a share kept without one
   * counts as changed, once). Renaming the artifact changes no file, so the folder's digest does not see it.
   */
  private titleBehind(record: ArtifactRecord): boolean {
    return !!record.share && record.share.title !== sharedTitle(record);
  }

  /** Whether the web copy is behind the artifact: its shared files or its title changed since they last went up. */
  private behind(record: ArtifactRecord): boolean {
    return !!record.share && (this.changedSince(record) || this.titleBehind(record));
  }

  /** Sends the artifact's title alone (`PATCH`, no new revision): an automatic update when only the title changed. */
  private async retitle(record: ArtifactRecord): Promise<void> {
    const share = record.share;
    if (!share) return;
    if (!this.stored(share.endpoint)) throw notSignedIn(share.endpoint);
    const title = sharedTitle(record);
    await this.client(share.endpoint).patch(share.id, { title });
    const kept = this.o.store.get(record.id)?.share;
    if (kept?.id === share.id) this.save(record.id, { ...kept, title });
    this.o.log(`share: sent the new title of ${record.id} to ${share.url}`);
  }

  /** A file of the artifact changed: an automatic update, when it has them, runs once the folder is quiet. */
  touched(id: string): void {
    if (this.autos.has(id)) this.schedule(id, this.delay());
  }

  private schedule(id: string, ms: number): void {
    const state = this.autos.get(id);
    if (!state || this.closed) return;
    clearTimeout(state.timer);
    const at = Math.max(Date.now() + ms, this.earliest(state));
    ms = at - Date.now();
    state.nextAt = at;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (!this.queue.includes(id)) this.queue.push(id);
      void this.drain();
    }, ms);
    state.timer.unref?.();
  }

  /** Runs the waiting automatic updates, one at a time. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length && !this.closed) await this.auto(this.queue.shift()!);
    } finally {
      this.draining = false;
    }
  }

  /** One automatic update: a new revision when files changed, the title alone when only it did, else nothing. */
  private async auto(id: string): Promise<void> {
    const state = this.autos.get(id);
    if (!state) return;
    state.nextAt = null;
    const record = this.o.store.get(id);
    if (!record?.share?.auto) return this.disarm(id);
    if (!this.enabled()) {
      Object.assign(state, { lastError: 'Sharing to the web is turned off on this computer.', code: WEB_SHARE_DISABLED });
      return;
    }
    const refused = this.o.refusal?.(record.share.endpoint);
    if (refused) {
      Object.assign(state, { lastError: refused.message, code: refused.code });
      return;
    }
    if (this.ops.has(id)) return this.schedule(id, this.delay());
    // Too soon (a minute since the last start, or the service's retry-after): later, not now.
    if (Date.now() < this.earliest(state)) return this.schedule(id, 0);
    try {
      // A new revision carries the title too.
      const changed = this.changedSince(record);
      if (!changed && !this.titleBehind(record)) return;
      state.startedAt = Date.now();
      if (changed) await this.run(record, 'update', {});
      else await this.retitle(record);
      Object.assign(state, { failures: 0, lastError: null, code: null, notBefore: 0, limited: 0 });
    } catch (error) {
      const failure = error instanceof OpenArtifactsError ? error : new OpenArtifactsError('error', message(error));
      state.failures++;
      if (failure.code === 'cancelled' || AUTO_STOPS.has(failure.code)) {
        Object.assign(state, { lastError: failure.message, code: failure.code });
        await this.gone(id, failure);
        return;
      }
      const retryAfter = webShareDetail(failure).retry_after;
      const backoff = Math.min(AUTO_BACKOFF_MAX_MS, (this.o.retryMs ?? 1000) * 2 ** Math.min(state.failures, 16));
      if (failure.code === 'rate_limited') {
        // The service's limit on revisions: wait as long as it says (else back off), and say nothing until it keeps
        // happening; then the status names it, and next_at says when the next try is.
        state.limited++;
        state.notBefore = Date.now() + (retryAfter !== undefined ? retryAfter * 1000 : backoff);
        const quiet = state.limited < AUTO_RATE_LIMITS_QUIET;
        Object.assign(state, { lastError: quiet ? null : failure.message, code: quiet ? null : failure.code });
        this.o.log(`share: automatic update of ${id} is rate limited; next try ${new Date(this.earliest(state)).toISOString()}`);
        this.schedule(id, this.delay());
        return;
      }
      Object.assign(state, { lastError: failure.message, code: failure.code, limited: 0 });
      this.schedule(id, Math.max(retryAfter !== undefined ? retryAfter * 1000 : backoff, this.delay()));
    }
  }
}

/** The first item of a set, or `undefined`. */
function first<T>(set: ReadonlySet<T>): T | undefined {
  for (const item of set) return item;
  return undefined;
}

/** The refusal of a share action on an artifact that is not shared. */
function notShared(id: string): OpenArtifactsError {
  return new OpenArtifactsError('not_found', `${id} is not shared to the web.`, { status: 404, fix: `Share it: open-artifacts share ${id}.` });
}

/** The refusal of a time for a share at a service that does not end shares by themselves. */
function noExpiry(endpoint: string): OpenArtifactsError {
  return new OpenArtifactsError('unsupported', `The share service at ${endpoint} cannot end a link by itself after a time: the link would stay open.`, {
    status: 422,
    fix: 'Share it without a time, and stop it yourself when it is no longer needed.',
  });
}

/** Whether the service's answer says the share ends by itself (`seconds`), or that it does not (`null`), as it was asked. */
function endsAsAsked(remote: WebShare, seconds: number | null): boolean {
  return seconds === null ? !remote.expires_at : !!remote.expires_at && Number.isFinite(Date.parse(remote.expires_at));
}

/** `share` with the time the service says it ends at; a service that says nothing about it leaves it as it was. */
function withExpiry(share: ArtifactWebShare, remote: WebShare): ArtifactWebShare {
  if (remote.expires_at === undefined) return share;
  const { expires_at: _was, ...rest } = share;
  return remote.expires_at ? { ...rest, expires_at: remote.expires_at } : rest;
}

/**
 * What a share the service restored, shared again with `options`, has to change: copying, and when it ends (one that
 * had a time and is shared again without one no longer ends). `null`: nothing.
 */
function changedFor(options: WebShareStartOptions, remote: WebShare): { allow_copy?: boolean; expires_in?: number | null } | null {
  const change = {
    ...(options.allow_copy !== undefined && options.allow_copy !== remote.allow_copy ? { allow_copy: options.allow_copy } : {}),
    ...(options.expires_in || remote.expires_at ? { expires_in: options.expires_in ?? null } : {}),
  };
  return Object.keys(change).length ? change : null;
}

/** Where a share is, for the log: at its own link, and whether it is shared through shared folders. */
function whereShared(share: Pick<ArtifactWebShare, 'url' | 'visibility'>): string {
  return share.visibility === 'folder' ? `at ${share.url}, through shared folders` : `at ${share.url}`;
}

/** What {@link WebShareStatusView.ended} shows of a kept ending. */
function endedView(ended: EndedShare | null): WebShareEnded | null {
  if (!ended) return null;
  const { endpoint: _endpoint, share: _share, was: _was, folders: _folders, ...view } = ended;
  return view;
}

/** Whether the service restored a share taken down here and it is live again (its files were kept): its revision is given. */
function restoredLive(ended: EndedShare, remote: WebShare): boolean {
  return ended.status === 'removed' && remote.id === ended.share && remote.status === 'live' && !!remote.content;
}

/**
 * A live share as the service answers it, from the one kept here: its revision (another than the one made here, sent
 * from another computer, loses the digest and takes the service's title), its copy button, title, why it is shared,
 * redirect, when it ends by itself and whether its revision has a preview. `null` when nothing changed.
 */
function reconcile(share: ArtifactWebShare, remote: WebShare): ArtifactWebShare | null {
  // Another revision than the one made here (from another computer): what it holds is not known here.
  const other = !!remote.content && remote.content.id !== share.content_id;
  // Its title is the service's then, and so is that of a share kept without one (an older record).
  const title = other || share.title === undefined ? remote.title : share.title;
  // A service without shared folders says no visibility: the share is shared on its own.
  const visibility: WebShareVisibility = remote.visibility ?? 'link';
  // Where its page redirects, as the service says it (a service without `live_url` says nothing: kept as it is).
  const liveUrl = remote.live_url === undefined ? share.live_url : (remote.live_url ?? undefined);
  // Whether the revision has a preview, as the service says it (an older service says nothing: kept, unless another
  // revision, which is not known here).
  const preview = typeof remote.content?.preview === 'boolean' ? remote.content.preview : other ? undefined : share.preview;
  const expiresAt = remote.expires_at === undefined ? share.expires_at : (remote.expires_at ?? undefined);
  if (!other && expiresAt === share.expires_at && remote.allow_copy === share.allow_copy && title === share.title && visibility === (share.visibility ?? 'link') && liveUrl === share.live_url && preview === share.preview) {
    return null;
  }
  const { digest: _digest, ...kept } = share;
  const next: ArtifactWebShare = { ...(other ? kept : share), allow_copy: remote.allow_copy, title, ...(remote.content ? { content_id: remote.content.id, updated_at: remote.updated_at } : {}) };
  if (visibility === 'folder') next.visibility = 'folder';
  else delete next.visibility;
  if (liveUrl) next.live_url = liveUrl;
  else delete next.live_url;
  if (expiresAt) next.expires_at = expiresAt;
  else delete next.expires_at;
  if (preview === undefined) delete next.preview;
  else next.preview = preview;
  return next;
}

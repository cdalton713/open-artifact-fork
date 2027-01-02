/**
 * Google Docs: a Word file, which Google turns into a doc of the person's Drive, and turns again into the same doc for
 * an update. The sign-in is for the files this app made, no others (`drive.file`).
 *
 * Whether someone changed the doc since is told by its `modifiedTime`. Drive's `version` is not for that: it also
 * counts changes no person made, and `headRevisionId` is only there for files that are not Google's own kinds.
 *
 * The file goes up in a resumable session, which makes at most one doc: when the connection breaks, Google is asked
 * how much it has, and only what it lacks is sent again.
 */

import { readFile } from 'node:fs/promises';
import { sendProviderOf, type SendErrorCode } from '@openartifactsai/protocol';
import { SendFailure, type SendContext, type SendJob, type SendOutcome, type SendProvider, type SendSignIn, type SendTokens } from '../provider.ts';
import { ask, isObject, isWebAddress, objectOf, originOf, pause, said, textOf, uncertain, upstream, UPLOAD_MS, type Answer, type Ask } from './http.ts';

const LABEL = 'Google';
const info = sendProviderOf('google')!;
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DOC_TYPE = 'application/vnd.google-apps.document';
/** The largest Word file Google turns into a doc. */
const FILE_BYTES = 50 * 1024 * 1024;
/** In place of the service's own addresses, on this computer only. */
const TEST_URL = 'OPEN_ARTIFACTS_SEND_GOOGLE_URL';

const api = (): string => originOf('https://www.googleapis.com', TEST_URL);
const oauth = (): string => originOf('https://oauth2.googleapis.com', TEST_URL);
const accounts = (): string => originOf('https://accounts.google.com', TEST_URL);

const SIGN_IN = 'Sign in again in the target’s settings.';
const PERMISSION = 'Sign in again in the target’s settings, and leave the permission it asks for on.';

// ---- what Google refuses --------------------------------------------------------------------------------------------

const LIMITED = { code: 'rate_limited', message: 'Too many calls to Google in a short time.', fix: 'Try again in a few minutes.' } as const;
const API_OFF = { code: 'bad_credentials', message: 'The Google Drive API is not turned on for this client’s project.', fix: 'Turn on the Google Drive API in the Google Cloud project of the OAuth client, wait a minute and try again.' } as const;
const NO_PERMISSION = { code: 'needs_sign_in', message: 'The sign-in does not allow making files in Drive.', fix: PERMISSION } as const;

const REFUSALS: Record<string, { code: SendErrorCode; message: string; fix?: string }> = {
  rateLimitExceeded: LIMITED,
  userRateLimitExceeded: LIMITED,
  sharingRateLimitExceeded: LIMITED,
  quotaExceeded: LIMITED,
  RATE_LIMIT_EXCEEDED: LIMITED,
  dailyLimitExceeded: { code: 'rate_limited', message: 'This client has used up its calls to Google for today.', fix: 'Try again tomorrow, or raise the quota in the Google Cloud project.' },
  storageQuotaExceeded: { code: 'upstream_error', message: 'Your Google storage is full.', fix: 'Make room in Drive, Gmail or Google Photos, then try again.' },
  accessNotConfigured: API_OFF,
  SERVICE_DISABLED: API_OFF,
  insufficientPermissions: NO_PERMISSION,
  ACCESS_TOKEN_SCOPE_INSUFFICIENT: NO_PERMISSION,
  domainPolicy: { code: 'bad_credentials', message: 'Your organization does not let apps use Drive.', fix: 'Ask its administrator to allow this client.' },
  uploadTooLarge: { code: 'too_large', message: 'The file is too large for Google.', fix: 'Send it in parts (a tab at a time), or use smaller pictures.' },
};

/** Why Google refused, in its own short words: the first ones we know, else the first it gives. */
function reasonOf(error: Record<string, unknown>): string | undefined {
  const reasons = [error.details, error.errors].flatMap((list) => (Array.isArray(list) ? list : [])).map((item) => textOf(objectOf(item).reason));
  return reasons.find((reason) => reason && REFUSALS[reason]) ?? reasons.find((reason) => reason) ?? textOf(error.status);
}

function failureOf(what: string, answer: Answer, secrets: readonly (string | undefined)[]): SendFailure {
  const error = objectOf(answer.body.error);
  const reason = reasonOf(error);
  const message = said(error.message, secrets);
  const known = reason ? REFUSALS[reason] : undefined;
  const data = upstream(reason ?? answer.status, message);
  const log = `${LABEL}: ${what}: ${answer.status}${reason ? ` ${reason}` : ''}${message ? ` ${message}` : ''}`;
  if (known) return new SendFailure(known.code, known.message, { ...(known.fix ? { fix: known.fix } : {}), data, log });
  if (answer.status === 429) return new SendFailure(LIMITED.code, LIMITED.message, { fix: LIMITED.fix, data, log });
  if (answer.status === 413) return new SendFailure('too_large', REFUSALS.uploadTooLarge!.message, { fix: REFUSALS.uploadTooLarge!.fix!, data, log });
  return new SendFailure('upstream_error', `Google did not accept it${message ? `: ${message}` : ` (HTTP ${answer.status})`}.`, { data, log });
}

const unsigned = (answer: Answer): SendFailure => new SendFailure('needs_sign_in', 'Google did not accept the sign-in.', { fix: SIGN_IN, data: upstream(answer.status, undefined), log: `${LABEL}: 401 with a new token` });

/** One call with the person's token, which is asked for again once when it is refused; any other answer comes back. */
async function call(ctx: SendContext, path: string, request: Omit<Ask, 'label' | 'signal'>): Promise<{ answer: Answer; hidden: string[] }> {
  let token = await ctx.token();
  for (let again = false; ; again = true) {
    const answer = await ask(`${api()}${path}`, { ...request, label: LABEL, signal: ctx.signal, headers: { ...request.headers, authorization: `Bearer ${token}` } });
    if (answer.status !== 401) return { answer, hidden: [token, ...Object.values(ctx.secrets)] };
    if (again) throw unsigned(answer);
    token = await ctx.token({ renew: true });
  }
}

// ---- the sign-in ----------------------------------------------------------------------------------------------------

async function takeTokens(input: { settings: Record<string, string>; secrets: Record<string, string>; signal: AbortSignal }, grant: Record<string, string>): Promise<SendTokens> {
  const { settings, secrets, signal } = input;
  // A second try after a broken connection tells whether the first was heard: a code works once.
  const answer = await ask(`${oauth()}/token`, { label: LABEL, signal, method: 'POST', fields: { client_id: settings.clientId ?? '', client_secret: secrets.clientSecret ?? '', ...grant } });
  const { body } = answer;
  const accessToken = textOf(body.access_token);
  if (!answer.ok || !accessToken) {
    const reason = textOf(body.error);
    const message = said(body.error_description, [...Object.values(secrets), grant.code, grant.refresh_token, grant.code_verifier]);
    const data = upstream(reason ?? answer.status, message);
    const log = `${LABEL}: ${grant.grant_type}: ${reason ?? `HTTP ${answer.status}`}${message ? ` ${message}` : ''}`;
    if (reason === 'invalid_client' || reason === 'unauthorized_client' || reason === 'deleted_client') {
      throw new SendFailure('bad_credentials', 'Google did not accept the OAuth client ID or its secret.', { fix: 'Copy both again from the client’s page in the Google Cloud console.', data, log });
    }
    if (reason === 'admin_policy_enforced' || reason === 'org_internal') throw new SendFailure('bad_credentials', REFUSALS.domainPolicy!.message, { fix: REFUSALS.domainPolicy!.fix!, data, log });
    if (reason === 'invalid_grant') {
      throw grant.grant_type === 'refresh_token'
        ? new SendFailure('needs_sign_in', 'The sign-in at Google has ended.', { fix: `${SIGN_IN} When it ends every 7 days, the client’s project is still in testing: publish it.`, data, log })
        : new SendFailure('needs_sign_in', 'The sign-in at Google did not finish.', { fix: SIGN_IN, data, log });
    }
    if (answer.status === 429) throw new SendFailure(LIMITED.code, LIMITED.message, { fix: LIMITED.fix, data, log });
    throw new SendFailure('upstream_error', `Google could not sign you in just now${message ? `: ${message}` : ''}.`, { fix: 'Try again in a moment.', data, log });
  }
  const scope = textOf(body.scope);
  if (scope && !scope.split(' ').includes(SCOPE)) throw new SendFailure(NO_PERMISSION.code, NO_PERMISSION.message, { fix: NO_PERMISSION.fix });
  const now = Date.now();
  const refreshToken = textOf(body.refresh_token) ?? grant.refresh_token;
  const refreshSeconds = Number(body.refresh_token_expires_in);
  return {
    accessToken,
    expiresAt: now + (Number(body.expires_in) || 0) * 1000,
    ...(refreshToken ? { refreshToken } : {}),
    ...(refreshSeconds > 0 ? { refreshExpiresAt: now + refreshSeconds * 1000 } : {}),
  };
}

/** The address of who signed in; undefined when Google does not say. */
async function addressOf(accessToken: string, signal: AbortSignal): Promise<string | undefined> {
  try {
    const answer = await ask(`${api()}/drive/v3/about`, { label: LABEL, signal, query: { fields: 'user(emailAddress,displayName)' }, headers: { authorization: `Bearer ${accessToken}` } });
    const user = objectOf(answer.body.user);
    return textOf(user.emailAddress) ?? textOf(user.displayName);
  } catch {
    return undefined;
  }
}

const signIn: SendSignIn = {
  callbackHost: '127.0.0.1',
  authorizeUrl({ settings, redirectUri, state, challenge }) {
    const url = new URL('/o/oauth2/v2/auth', accounts());
    url.search = new URLSearchParams({
      client_id: settings.clientId ?? '',
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPE,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      // A refresh token, also when this person has signed in to this client before.
      access_type: 'offline',
      prompt: 'consent',
    }).toString();
    return url.href;
  },
  async exchange(input) {
    const tokens = await takeTokens(input, { grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier });
    const account = await addressOf(tokens.accessToken, input.signal);
    return { ...tokens, ...(account ? { account } : {}) };
  },
  async refresh(input) {
    const { refreshToken, refreshExpiresAt, account } = input.tokens;
    if (!refreshToken) throw new SendFailure('needs_sign_in', 'The sign-in at Google has ended.', { fix: SIGN_IN });
    const tokens = await takeTokens(input, { grant_type: 'refresh_token', refresh_token: refreshToken });
    return { ...tokens, ...(refreshExpiresAt && !tokens.refreshExpiresAt ? { refreshExpiresAt } : {}), ...(account ? { account } : {}) };
  },
  async revoke(input) {
    await ask(`${oauth()}/revoke`, { label: LABEL, signal: input.signal, method: 'POST', fields: { token: input.tokens.refreshToken ?? input.tokens.accessToken } });
  },
};

// ---- sending --------------------------------------------------------------------------------------------------------

function check(job: SendJob): void {
  if (job.format !== 'docx') throw new SendFailure('unsupported', 'Google Docs takes a Word file.');
  if (job.file.bytes > FILE_BYTES) {
    throw new SendFailure('too_large', `The file is ${(job.file.bytes / 1024 / 1024).toFixed(1)} MB; Google turns at most 50 MB into a doc.`, { fix: REFUSALS.uploadTooLarge!.fix!, data: { field: 'text', limit: FILE_BYTES, actual: job.file.bytes } });
  }
}

const FILE_FIELDS = 'id,name,modifiedTime,trashed,webViewLink';
/** Files in a shared drive too: the person may have moved the doc there. */
const ALL_DRIVES = { supportsAllDrives: 'true' };
const pathOf = (id: string): string => `/drive/v3/files/${encodeURIComponent(id)}`;

const gone = (message: string, answer?: Answer): SendFailure =>
  new SendFailure('previous_gone', message, { fix: 'Send it as a new doc.', ...(answer ? { data: upstream(reasonOf(objectOf(answer.body.error)) ?? answer.status, undefined) } : {}) });
const NOT_THERE = 'The doc from last time is not there any more.';

/** Refusals that say this sign-in cannot reach the doc any more. */
const OUT_OF_REACH = new Set(['appNotAuthorizedToFile', 'insufficientFilePermissions']);
const outOfReach = (answer: Answer): boolean => answer.status === 403 && OUT_OF_REACH.has(reasonOf(objectOf(answer.body.error)) ?? '');

/** Throws unless the doc from last time is there as it was left (or may be replaced all the same). */
async function checkPrevious(previous: NonNullable<SendJob['previous']>, force: boolean, ctx: SendContext): Promise<void> {
  const { answer, hidden } = await call(ctx, pathOf(previous.id), { query: { fields: FILE_FIELDS, ...ALL_DRIVES } });
  if (answer.status === 404 || outOfReach(answer)) throw gone(NOT_THERE, answer);
  if (!answer.ok) throw failureOf('files.get', answer, hidden);
  if (answer.body.trashed === true) throw gone('The doc from last time is in the trash.');
  const now = textOf(answer.body.modifiedTime);
  if (!force && previous.version && now && now !== previous.version) {
    throw new SendFailure('remote_changed', 'The doc was changed at Google since the last time. Sending again replaces all of it.', { fix: 'Look at it first. Then replace it all the same, or send this as a new doc.' });
  }
}

/** How long to wait between looks at a doc that was just written, and between tries of an upload that broke off. */
export interface GoogleTimes {
  settleMs: number;
}

export function googleProvider({ settleMs }: GoogleTimes = { settleMs: 1000 }): SendProvider {
  /**
   * Puts the file into its session. A break in the middle is no loss: Google is asked what it has (a `Content-Range` with no bytes), and is
   * sent the rest. `uncertain` when it cannot be asked.
   */
  async function upload(session: string, bytes: Buffer, type: string, ctx: SendContext): Promise<Answer> {
    const { signal } = ctx;
    const total = bytes.byteLength;
    // `creates`: http.ts does not send it twice, and a break is `uncertain` until Google has been asked.
    const put = (from: number): Promise<Answer> =>
      ask(session, {
        label: LABEL,
        signal,
        method: 'PUT',
        bytes: from ? bytes.subarray(from) : bytes,
        headers: { 'content-type': type, ...(from ? { 'content-range': `bytes ${from}-${total - 1}/${total}` } : {}) },
        timeoutMs: UPLOAD_MS,
        creates: true,
        accept: [308],
      });
    let from = 0;
    for (let tried = 0; ; tried++) {
      try {
        const answer = await put(from);
        if (answer.status !== 308 && answer.status < 500) return answer;
      } catch (error) {
        if (!(error instanceof SendFailure) || error.code !== 'uncertain' || signal.aborted || tried >= 2) throw error;
      }
      if (tried >= 2) throw uncertain(LABEL, `${LABEL}: the upload broke off again and again`);
      await pause(settleMs, signal, LABEL, true);
      const status = await ask(session, { label: LABEL, signal, method: 'PUT', headers: { 'content-range': `bytes */${total}` }, accept: [308] }).catch(() => null);
      if (status?.ok) return status;
      if (status?.status !== 308) throw uncertain(LABEL, `${LABEL}: the upload broke off, and its session does not answer (${status?.status ?? 'no answer'})`);
      from = Number(/^bytes=0-(\d+)$/.exec(status.headers.get('range') ?? '')?.[1] ?? -1) + 1;
      if (from >= total) from = 0;
    }
  }

  /**
   * The doc's `modifiedTime` once it stands still: Google may still be at work on a doc it has just answered for, and
   * a later update compares with this. Never a failure: the doc is there.
   */
  async function settled(id: string, first: string | undefined, ctx: SendContext): Promise<string | undefined> {
    let last = first;
    try {
      for (let look = 0; look < 5; look++) {
        await pause(settleMs, ctx.signal, LABEL);
        const { answer } = await call(ctx, pathOf(id), { query: { fields: 'modifiedTime', ...ALL_DRIVES } });
        const now = textOf(answer.body.modifiedTime);
        if (!answer.ok || !now) break;
        if (now === last) break;
        last = now;
      }
    } catch {
      // The time in hand has to do.
    }
    return last;
  }

  async function deliver(job: SendJob, ctx: SendContext): Promise<SendOutcome> {
    check(job);
    const { previous } = job;
    ctx.progress('connect');
    if (previous) await checkPrevious(previous, job.force, ctx);
    else await ctx.token();

    ctx.progress('upload');
    const bytes = await readFile(job.file.path);
    // Opening the session makes nothing yet, so it may be asked twice.
    const { answer: opened, hidden } = await call(ctx, `/upload${previous ? pathOf(previous.id) : '/drive/v3/files'}`, {
      method: previous ? 'PATCH' : 'POST',
      query: { uploadType: 'resumable', fields: FILE_FIELDS, ...ALL_DRIVES },
      json: { name: job.title, mimeType: DOC_TYPE },
      headers: { 'x-upload-content-type': job.file.mime, 'x-upload-content-length': String(bytes.byteLength) },
    });
    if (previous && (opened.status === 404 || outOfReach(opened))) throw gone(NOT_THERE, opened);
    if (!opened.ok) throw failureOf('upload', opened, hidden);
    const session = opened.headers.get('location') ?? '';
    // The file goes only to Google itself.
    if (!URL.canParse(session) || new URL(session).origin !== api()) throw new SendFailure('upstream_error', 'Google gave no address to upload to.', { fix: 'Try again.' });

    ctx.progress('create');
    const answer = await upload(session, bytes, job.file.mime, ctx);
    if (previous && answer.status === 404) throw gone(NOT_THERE, answer);
    if (!answer.ok) throw answer.status === 401 ? unsigned(answer) : failureOf('upload', answer, hidden);
    const id = textOf(answer.body.id) ?? previous?.id;
    if (!id) throw uncertain(LABEL, `${LABEL}: upload: an answer without an id`);

    const version = await settled(id, textOf(answer.body.modifiedTime), ctx);
    const url = isWebAddress(answer.body.webViewLink) ? answer.body.webViewLink : `https://docs.google.com/document/d/${encodeURIComponent(id)}/edit`;
    return { state: previous ? 'updated' : 'created', remote: { id, url, ...(version ? { version } : {}) } };
  }

  return {
    info,
    check,
    /** Asks Drive whose it is: a read, which also finds a project whose Drive API is off. */
    async test(ctx) {
      ctx.progress('connect');
      const { answer, hidden } = await call(ctx, '/drive/v3/about', { query: { fields: 'user(emailAddress)' } });
      if (!answer.ok || !isObject(answer.body.user)) throw failureOf('about', answer, hidden);
    },
    deliver,
    signIn,
  };
}

export const google: SendProvider = googleProvider();

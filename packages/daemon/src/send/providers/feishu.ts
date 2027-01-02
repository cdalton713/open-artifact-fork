/**
 * Feishu, and Lark, its service outside China: a Word file becomes a doc in the space of the person who signed in.
 *
 * With the person's identity, not the app's: a doc an app makes is the app's own, and the person would not see it. The
 * file is uploaded for an import, the import is started, and asked after until it ends. An import only makes new docs.
 *
 * Answers carry a `code`, 0 when it worked, whatever the HTTP status.
 */

import { readFile } from 'node:fs/promises';
import { sendProviderOf, type SendErrorCode, type SendNote } from '@openartifactsai/protocol';
import { SendFailure, type SendContext, type SendJob, type SendOutcome, type SendProvider, type SendSignIn, type SendTokens } from '../provider.ts';
import { ask, isWebAddress, objectOf, originOf, pause, said, stoppedFailure, textOf, uncertain, upstream, UPLOAD_MS, type Ask } from './http.ts';

const info = sendProviderOf('feishu')!;
/** What a sign-in asks for: to import a doc, to upload its file, and to stay signed in. */
const SCOPES = ['docs:document:import', 'docs:document.media:upload', 'offline_access'];
/** `medias/upload_all` takes up to 20 MB in one request. */
const FILE_BYTES = 20 * 1024 * 1024;
const NAME_LENGTH = 200;
/** In place of the services' own addresses, on this computer only. */
const TEST_URL = 'OPEN_ARTIFACTS_SEND_FEISHU_URL';

type Settings = Record<string, string>;

const isLark = (settings: Settings): boolean => settings.region === 'lark';
const labelOf = (settings: Settings): string => (isLark(settings) ? 'Lark' : 'Feishu');
const openApi = (settings: Settings): string => originOf(isLark(settings) ? 'https://open.larksuite.com' : 'https://open.feishu.cn', TEST_URL);
const accounts = (settings: Settings): string => originOf(isLark(settings) ? 'https://accounts.larksuite.com' : 'https://accounts.feishu.cn', TEST_URL);

/** The folder's token, from the setting: the token, or the folder's whole address with it at the end. */
function folderOf(settings: Settings): string {
  const text = settings.folder?.trim() ?? '';
  const token = URL.canParse(text) ? (new URL(text).pathname.split('/').filter(Boolean).at(-1) ?? '') : text;
  if (text && !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new SendFailure('invalid_request', 'That is not a folder’s token.', { fix: 'Copy the last part of the folder’s address, or leave it empty.', data: { field: 'folder' } });
  }
  return token;
}

// ---- what Feishu refuses --------------------------------------------------------------------------------------------

const SIGN_IN = 'Sign in again in the target’s settings.';
const FOLDER = { code: 'invalid_request', message: 'The folder is not there, or you may not add to it.', fix: 'Check the folder in the target’s settings, or leave it empty.', field: 'folder' } as const;
const FULL = { code: 'upstream_error', message: 'There is no space left for the doc.', fix: 'Make room there, or ask the administrator.' } as const;
const APP_OFF = { code: 'bad_credentials', message: 'The app is not in use there.', fix: 'Publish a version of the app in the developer console and have it approved.' } as const;
const SCOPE_MISSING = { code: 'bad_credentials', message: 'The app lacks a permission.', fix: `Add ${SCOPES.join(', ')} to the app in the developer console, publish a version, then sign in again.` } as const;
const TOO_LARGE = { code: 'too_large', message: 'The file is too large.', fix: 'Send it in parts (a tab at a time), or use smaller pictures.', field: 'text' } as const;
const LIMITED = { code: 'rate_limited', message: 'Too many calls in a short time.', fix: 'Try again in a minute.' } as const;

const REFUSALS: Record<number, { code: SendErrorCode; message: string; fix?: string; field?: string }> = {
  // any call
  99991400: LIMITED,
  1000004: LIMITED,
  1000005: LIMITED,
  1069923: LIMITED,
  99991401: { code: 'ip_not_allowed', message: 'The app does not take calls from this computer’s address.', fix: 'Add the address to the app’s IP whitelist in the developer console, or take the whitelist away.' },
  99991662: APP_OFF,
  99991673: APP_OFF,
  10014: APP_OFF,
  99991672: SCOPE_MISSING,
  99991676: SCOPE_MISSING,
  1061073: SCOPE_MISSING,
  99991679: { code: 'needs_sign_in', message: 'The sign-in does not allow this.', fix: `${SIGN_IN} Leave every permission it asks for on.` },
  // the upload
  1061043: TOO_LARGE,
  1061101: FULL,
  1061061: FULL,
  1061109: { code: 'upstream_error', message: 'The file’s name or content was refused by the content check there.' },
  1061113: { code: 'upstream_error', message: 'The file’s content was refused by the content check there.' },
  // the import
  1069908: FOLDER,
  1069912: FOLDER,
  1069909: TOO_LARGE,
};

/** A failed import's `job_status`. */
const JOB_FAILURES: Record<number, { code: SendErrorCode; message: string; fix?: string; field?: string }> = {
  104: FULL,
  105: { ...FOLDER, message: 'The folder holds as many files as it can.', fix: 'Choose another folder in the target’s settings.' },
  110: FOLDER,
  115: TOO_LARGE,
  116: FOLDER,
  117: FOLDER,
  119: FOLDER,
  7000: { ...TOO_LARGE, message: 'The doc has more blocks than fit in one.' },
  7001: { code: 'upstream_error', message: 'The doc has lists or tables nested deeper than it takes.' },
  7002: { ...TOO_LARGE, message: 'A part of the doc is larger than fits.' },
};

/** `extra` of an import that worked: what did not come along. */
const LEFT_OUT: Record<string, SendNote> = {
  1000: { code: 'warning', what: 'The doc has more blocks than fit in one; the rest was left out.', count: 1 },
  1001: { code: 'warning', what: 'A table has more cells than fit; the rest was left out.', count: 1 },
  1002: { code: 'warning', what: 'A table has more columns than fit; the rest was left out.', count: 1 },
  1003: { code: 'warning', what: 'A paragraph is longer than fits; the rest was left out.', count: 1 },
  1005: { code: 'warning', what: 'Some pictures did not arrive.', count: 1 },
  2003: { code: 'warning', what: 'There is not enough space there.', count: 1 },
};

/** Codes of a user token that is no good (any more): a new one is asked for once. */
const TOKEN_REFUSED = new Set([20005, 20006, 99991663, 99991668, 99991677, 1061005]);

function failureOf(label: string, what: string, status: number, body: Record<string, unknown>, secrets: readonly (string | undefined)[]): SendFailure {
  const code = typeof body.code === 'number' && body.code !== 0 ? body.code : undefined;
  const message = said(body.msg ?? body.error_description, secrets);
  const known = code === undefined ? undefined : REFUSALS[code];
  const ip = code === 99991401 ? /\d{1,3}(?:\.\d{1,3}){3}/.exec(message ?? '')?.[0] : undefined;
  const data = { ...(known?.field ? { field: known.field } : {}), ...(ip ? { ip } : {}), ...upstream(code ?? status, message) };
  const log = `${label}: ${what}: ${code ?? `HTTP ${status}`}${message ? ` ${message}` : ''}`;
  if (known) return new SendFailure(known.code, `${label}: ${known.message}`, { ...(known.fix ? { fix: known.fix } : {}), data, log });
  if (status === 429) return new SendFailure('rate_limited', `${label}: ${LIMITED.message}`, { fix: LIMITED.fix, data, log });
  return new SendFailure('upstream_error', `${label} did not accept it${message ? `: ${message}` : ` (HTTP ${status})`}.`, { data, log });
}

/** One call with the person's token, which is asked for again once when it is refused: a refused call did nothing. */
async function call(ctx: SendContext, path: string, request: Omit<Ask, 'label' | 'signal'>): Promise<Record<string, unknown>> {
  const label = labelOf(ctx.settings);
  let token = await ctx.token();
  for (let again = false; ; again = true) {
    const answer = await ask(`${openApi(ctx.settings)}/open-apis/${path}`, { ...request, label, signal: ctx.signal, headers: { authorization: `Bearer ${token}` } });
    if (answer.ok && answer.body.code === 0) return objectOf(answer.body.data);
    if (TOKEN_REFUSED.has(Number(answer.body.code)) || answer.status === 401) {
      if (again) throw new SendFailure('needs_sign_in', `${label} did not accept the sign-in.`, { fix: SIGN_IN, data: upstream(Number(answer.body.code) || answer.status, said(answer.body.msg, [token])) });
      token = await ctx.token({ renew: true });
      continue;
    }
    throw failureOf(label, path.replace(/(import_tasks)\/.+/, '$1/…'), answer.status, answer.body, [token, ...Object.values(ctx.secrets)]);
  }
}

// ---- the sign-in ----------------------------------------------------------------------------------------------------

/** What the token address refuses. */
const TOKEN_FAILURES: Record<number, { code: SendErrorCode; message: string; fix: string }> = {
  20002: { code: 'bad_credentials', message: 'did not accept the App ID or the App Secret.', fix: 'Copy both again from the app’s page in the developer console (Credentials and basic info).' },
  20048: { code: 'bad_credentials', message: 'does not know this app.', fix: 'Check the App ID, and whether the region is right.' },
  20009: { code: 'bad_credentials', message: 'says the app is not installed for your organization.', fix: APP_OFF.fix },
  20010: { code: 'bad_credentials', message: 'says you may not use this app.', fix: 'Add yourself to the people who can use the app in the developer console, and publish a version.' },
  20069: { code: 'bad_credentials', message: 'says the app is not in use.', fix: APP_OFF.fix },
  20074: { code: 'needs_sign_in', message: 'does not let this app stay signed in.', fix: 'Turn on refreshing user_access_token in the app’s security settings, publish a version, then sign in again.' },
  20071: { code: 'needs_sign_in', message: 'did not accept the redirect address.', fix: 'Add the address the target’s settings show to the app’s security settings (Redirect URLs), then sign in again.' },
};
/** The code or the refresh token is used, ended, taken back or another app's: only a new sign-in helps. */
const SIGN_IN_OVER = new Set([20003, 20004, 20008, 20024, 20026, 20037, 20049, 20064, 20065, 20066, 20068, 20073]);

async function takeTokens(input: { settings: Settings; secrets: Record<string, string>; signal: AbortSignal }, grant: Record<string, string>): Promise<SendTokens> {
  const { settings, secrets, signal } = input;
  const label = labelOf(settings);
  const hidden = [...Object.values(secrets), grant.code, grant.refresh_token, grant.code_verifier];
  // A second try after a broken connection tells whether the first was heard: a code or a refresh token works once.
  const answer = await ask(`${openApi(settings)}/open-apis/authen/v2/oauth/token`, {
    label,
    signal,
    json: { client_id: settings.appId ?? '', client_secret: secrets.appSecret ?? '', ...grant },
  });
  const accessToken = textOf(answer.body.access_token);
  if (!answer.ok || !accessToken) {
    const code = Number(answer.body.code) || undefined;
    const known = code === undefined ? undefined : TOKEN_FAILURES[code];
    const message = said(answer.body.error_description ?? answer.body.msg, hidden);
    const data = upstream(code ?? answer.status, message);
    const log = `${label}: ${grant.grant_type}: ${code ?? `HTTP ${answer.status}`}${message ? ` ${message}` : ''}`;
    if (known) throw new SendFailure(known.code, `${label} ${known.message}`, { fix: known.fix, data, log });
    if (answer.status === 429 || (code !== undefined && REFUSALS[code])) throw failureOf(label, 'token', answer.status, answer.body, hidden);
    // Anything else may pass, and does not end a sign-in that is kept.
    if (code === undefined || !SIGN_IN_OVER.has(code)) throw new SendFailure('upstream_error', `${label} could not sign you in just now.`, { fix: 'Try again in a moment.', data, log });
    throw new SendFailure('needs_sign_in', grant.grant_type === 'refresh_token' ? `The sign-in at ${label} has ended.` : `The sign-in at ${label} did not finish.`, { fix: SIGN_IN, data, log });
  }
  const now = Date.now();
  const refreshToken = textOf(answer.body.refresh_token);
  const refreshSeconds = Number(answer.body.refresh_token_expires_in);
  return {
    accessToken,
    expiresAt: now + (Number(answer.body.expires_in) || 0) * 1000,
    ...(refreshToken ? { refreshToken, ...(refreshSeconds > 0 ? { refreshExpiresAt: now + refreshSeconds * 1000 } : {}) } : {}),
  };
}

/** Who a token belongs to; undefined when Feishu does not say. */
async function nameOf(settings: Settings, accessToken: string, signal: AbortSignal): Promise<string | undefined> {
  try {
    const answer = await ask(`${openApi(settings)}/open-apis/authen/v1/user_info`, { label: labelOf(settings), signal, headers: { authorization: `Bearer ${accessToken}` } });
    return textOf(objectOf(answer.body.data).name);
  } catch {
    return undefined;
  }
}

const signIn: SendSignIn = {
  callbackHost: 'localhost',
  authorizeUrl({ settings, redirectUri, state, challenge }) {
    const url = new URL('/open-apis/authen/v1/authorize', accounts(settings));
    url.search = new URLSearchParams({
      client_id: settings.appId ?? '',
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: SCOPES.join(' '),
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }).toString();
    return url.href;
  },
  async exchange(input) {
    const tokens = await takeTokens(input, { grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier });
    const account = await nameOf(input.settings, tokens.accessToken, input.signal);
    return { ...tokens, ...(account ? { account } : {}) };
  },
  async refresh(input) {
    const { refreshToken, account } = input.tokens;
    if (!refreshToken) throw new SendFailure('needs_sign_in', `The sign-in at ${labelOf(input.settings)} has ended.`, { fix: SIGN_IN });
    return { ...(await takeTokens(input, { grant_type: 'refresh_token', refresh_token: refreshToken })), ...(account ? { account } : {}) };
  },
};

// ---- sending --------------------------------------------------------------------------------------------------------

function check(job: SendJob): void {
  if (job.format !== 'docx') throw new SendFailure('unsupported', 'Feishu takes a Word file.');
  if (job.file.bytes > FILE_BYTES) {
    throw new SendFailure('too_large', `The file is ${(job.file.bytes / 1024 / 1024).toFixed(1)} MB; at most 20 MB can be imported.`, { fix: TOO_LARGE.fix, data: { field: 'text', limit: FILE_BYTES, actual: job.file.bytes } });
  }
}

const cut = (text: string): string => [...text].slice(0, NAME_LENGTH).join('');

function notesOf(extra: unknown): SendNote[] {
  const codes = (Array.isArray(extra) ? extra : []).map(String).filter((code) => /^\d+$/.test(code));
  return [...new Set(codes)].map((code) => LEFT_OUT[code] ?? { code: 'warning', what: `Something did not come along (code ${code}).`, count: 1 });
}

/** How often an import is asked after, and for how long. */
export interface FeishuTimes {
  pollMs: number;
  waitMs: number;
}

export function feishuProvider({ pollMs, waitMs }: FeishuTimes = { pollMs: 1000, waitMs: 5 * 60_000 }): SendProvider {
  /** Asks after an import until it ends. From here on the doc may turn up whatever happens to us. */
  async function finished(ticket: string, ctx: SendContext): Promise<Record<string, unknown>> {
    const label = labelOf(ctx.settings);
    const until = Date.now() + waitMs;
    let missed = 0;
    ctx.progress('wait');
    for (;;) {
      await pause(pollMs, ctx.signal, label, true);
      try {
        const result = objectOf((await call(ctx, `drive/v1/import_tasks/${encodeURIComponent(ticket)}`, {})).result);
        missed = 0;
        if (result.job_status !== 1 && result.job_status !== 2) return result;
      } catch (error) {
        if (ctx.signal.aborted) throw stoppedFailure(ctx.signal, label, true);
        const passing = error instanceof SendFailure && (error.code === 'upstream_error' || error.code === 'timeout' || error.code === 'rate_limited');
        if (!passing || ++missed > 3) throw uncertain(label, error instanceof SendFailure ? error.log : undefined);
      }
      if (Date.now() >= until) throw uncertain(label, `${label}: import_tasks: still working after ${Math.round(waitMs / 1000)} s`);
    }
  }

  async function deliver(job: SendJob, ctx: SendContext): Promise<SendOutcome> {
    check(job);
    const label = labelOf(ctx.settings);
    const folder = folderOf(ctx.settings);
    ctx.progress('connect');
    await ctx.token();

    ctx.progress('upload');
    const bytes = await readFile(job.file.path);
    const form = new FormData();
    form.set('file_name', `${cut(job.file.name.replace(/\.docx$/i, '')) || 'doc'}.docx`);
    form.set('parent_type', 'ccm_import_open');
    form.set('size', String(bytes.byteLength));
    form.set('extra', JSON.stringify({ obj_type: 'docx', file_extension: 'docx' }));
    form.set('file', new Blob([bytes], { type: job.file.mime }), 'doc.docx');
    const fileToken = textOf((await call(ctx, 'drive/v1/medias/upload_all', { form, timeoutMs: UPLOAD_MS })).file_token);
    if (!fileToken) throw new SendFailure('upstream_error', `${label} took the file but gave no token for it.`, { fix: 'Try again.' });

    ctx.progress('create');
    const started = await call(ctx, 'drive/v1/import_tasks', {
      json: { file_extension: 'docx', file_token: fileToken, type: 'docx', file_name: cut(job.title), point: { mount_type: 1, mount_key: folder } },
      creates: true,
    });
    const ticket = textOf(started.ticket);
    if (!ticket) throw uncertain(label, `${label}: import_tasks: an answer without a ticket`);

    const result = await finished(ticket, ctx);
    if (result.job_status !== 0) {
      const status = Number(result.job_status);
      const known = JOB_FAILURES[status];
      const message = said(result.job_error_msg, Object.values(ctx.secrets));
      throw new SendFailure(known?.code ?? 'upstream_error', known ? `${label}: ${known.message}` : `${label} could not import the file${message && message !== 'success' ? `: ${message}` : ''}.`, {
        fix: known?.fix ?? 'Try again.',
        data: { ...(known?.field ? { field: known.field } : {}), ...upstream(Number.isFinite(status) ? status : undefined, message) },
        log: `${label}: import: job_status ${String(result.job_status)}${message ? ` ${message}` : ''}`,
      });
    }
    const url = isWebAddress(result.url) ? result.url : undefined;
    const notes = notesOf(result.extra);
    return { state: 'created', remote: { id: textOf(result.token) ?? ticket, ...(url ? { url } : {}) }, ...(notes.length ? { notes } : {}) };
  }

  return {
    info,
    checkSettings: (settings) => void folderOf(settings),
    check,
    /** Asks whose the sign-in is: a read any sign-in may do, which leaves nothing. */
    async test(ctx) {
      ctx.progress('connect');
      await call(ctx, 'authen/v1/user_info', {});
    },
    deliver,
    signIn,
  };
}

export const feishu: SendProvider = feishuProvider();

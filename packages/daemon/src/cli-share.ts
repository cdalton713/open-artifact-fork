/**
 * `open-artifact account …` and `open-artifact share …`: sharing artifacts to the web from the command line.
 *
 *   account login [--endpoint <url>] [--no-browser] [--json]   sign this computer in to the share service
 *   account logout [--endpoint <url>] [--json]                 sign it out (the token is revoked there)
 *   account status [--endpoint <url>] [--json]                 signed in or not, as whom, the limits and usage
 *   share <artifact id|url> [--yes] [--no-copy] [--auto on|off] [--json]
 *                                                              share it (asks first: what goes, what is left out)
 *   share <artifact id|url> --update | --stop | --refresh | --auto on|off | --copy | --no-copy
 *   share <artifact id|url> --status                           how its share stands
 *   share list [--all] [--json]                                the person's shares at the service
 *
 * Signing in, sharing, updating, stopping and changing a share are the person's decisions: inside an agent session they
 * are refused (`agent-session.ts`), and the daemon refuses them too. Every call goes through the daemon, which keeps the
 * token: nothing here ever sees it.
 */

import { OpenArtifactError, WEB_SHARE_ROUTES, type WebShareAccountView, type WebShareFacts, type WebShareListed, type WebShareSignInStart, type WebShareStatusView, type WebShareUser } from '@open-artifact/protocol';
import type { PersonAct } from './agent-session.ts';

/** What the command line gives this module. */
export interface ShareCommandIo {
  args: string[];
  out: (value: unknown) => void;
  /** Says how it goes, on stderr. */
  say: (line: string) => void;
  /** Ends the command when `act` is the person's and this runs inside an agent session. */
  personOnly: (act: PersonAct, command: string) => void;
  /** One daemon call: `body` makes it a POST; a failure is thrown as the daemon's error. */
  call: <T>(name: string, body?: unknown, query?: Record<string, string | undefined>) => Promise<T>;
  /** A terminal to ask at (stdin and stdout are one). */
  interactive: boolean;
  ask: (question: string) => Promise<string>;
}

const has = (args: string[], name: string): boolean => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};

const valueOf = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
};

const usage = (text: string): OpenArtifactError => new OpenArtifactError('invalid_argument', text);

/** Bytes for a person: `1.2 MB`. */
export function bytesText(n: number): string {
  if (n < 1000) return `${n} B`;
  const units = ['kB', 'MB', 'GB'];
  let v = n;
  let unit = 'B';
  for (const u of units) {
    if (v < 1000) break;
    v /= 1000;
    unit = u;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${unit}`;
}

/** `1 file`, `3 files`. */
export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const who = (user: WebShareUser | null | undefined): string => user?.name || user?.id || 'you';

/** `account status` as lines. */
export function accountText(view: WebShareAccountView): string {
  const lines = [`Share service: ${view.endpoint}${view.enabled ? '' : ' (sharing is turned off: open-artifact config set share.enabled true)'}`];
  if (!view.signedIn) lines.push(view.signIn ? `Signing in: open ${view.signIn.verification_uri_complete} and check the code ${view.signIn.user_code}.` : 'Not signed in: open-artifact account login');
  else {
    lines.push(`Signed in as ${who(view.user)}${view.device ? ` (this computer: ${view.device.name})` : ''}.`);
    if (view.usage && view.limits) lines.push(`Shares: ${view.usage.shares} of ${view.limits.shares}; ${bytesText(view.usage.bytes)} of ${bytesText(view.limits.total_bytes)}.`);
  }
  return lines.join('\n');
}

/** A share's state as lines. */
export function shareStatusText(view: WebShareStatusView): string {
  if (!view.share) {
    const failed = view.progress?.phase === 'failed' ? `\nThe last try failed: ${view.progress.error}` : '';
    const ended = view.ended
      ? view.ended.status === 'removed'
        ? `\nIts link ${view.ended.url} was taken down by the share service${view.ended.reason ? `: ${view.ended.reason}` : ''}${/[.!?]$/.test(view.ended.reason ?? '') ? '' : '.'}${view.remote?.status === 'pending' ? `\nThe share service has restored it: share it again (open-artifact share ${view.id}) to make the same link live.` : ''}`
        : `\nIts link ${view.ended.url} was stopped at the share service.`
      : '';
    return `${view.id} is not shared to the web.${ended}${failed}`;
  }
  const s = view.share;
  const lines = [
    `${view.id} is shared: ${s.url}`,
    `Anyone with the link can see it (read-only)${s.allow_copy ? ' and copy it into their own Open Artifact' : ''}.`,
    `Last updated ${s.updated_at}; ${s.auto ? 'updates by itself 30 s after you stop changing it' : 'updated only when you update it (open-artifact share <id> --update)'}.`,
  ];
  if (view.behind) lines.push('It changed since: the link shows the last update (open-artifact share <id> --update).');
  if (view.auto.last_error) lines.push(`The last automatic update failed: ${view.auto.last_error}`);
  if (view.progress && view.progress.phase !== 'done' && view.progress.phase !== 'failed') lines.push(`Uploading: ${bytesText(view.progress.bytes_done)} of ${bytesText(view.progress.bytes_total)} (${view.progress.files_done} of ${count(view.progress.files_total, 'file')}).`);
  if (view.remote === null) lines.push('It is no longer shared at the service.');
  return lines.join('\n');
}

/** What a first share will send and leave out, for the question before it. */
export function factsText(facts: WebShareFacts): string {
  const left: string[] = [];
  if (facts.left_out.history) left.push(`its version history (${count(facts.left_out.history, 'file')})`);
  if (facts.left_out.comments) left.push('its comments');
  if (facts.left_out.agent) left.push("the agent's working files (_agent/)");
  if (facts.left_out.hidden) left.push(count(facts.left_out.hidden, 'hidden or temporary file'));
  if (facts.left_out.unservable.length) left.push(`${count(facts.left_out.unservable.length, 'file')} whose names the web cannot serve (${facts.left_out.unservable.slice(0, 3).join(', ')}${facts.left_out.unservable.length > 3 ? ', …' : ''})`);
  return [
    `Share "${facts.title}" (${facts.type}) to the web, read-only, for anyone with the link?`,
    `  ${count(facts.files, 'file')}, ${bytesText(facts.bytes)}, to ${facts.endpoint}${facts.user ? ` as ${who(facts.user)}` : ''}.`,
    ...(left.length ? [`  Left out: ${left.join('; ')}.`] : []),
    ...(facts.terms_url ? [`  Terms: ${facts.terms_url}`] : []),
  ].join('\n');
}

/** Says how an upload goes while `run` waits for it. */
async function withProgress<T>(io: ShareCommandIo, id: string, run: Promise<T>): Promise<T> {
  let last = '';
  const timer = setInterval(() => {
    io.call<WebShareStatusView>(WEB_SHARE_ROUTES.status, undefined, { id })
      .then((view) => {
        const p = view.progress;
        if (!p || p.phase === 'done' || p.phase === 'failed') return;
        const line = p.phase === 'uploading' ? `Uploading ${bytesText(p.bytes_done)} of ${bytesText(p.bytes_total)} (${p.files_done} of ${count(p.files_total, 'file')})…` : `${p.phase === 'listing' ? 'Reading the folder' : 'Making it live'}…`;
        if (line !== last) io.say((last = line));
      })
      .catch(() => undefined);
  }, 1000);
  timer.unref?.();
  try {
    return await run;
  } finally {
    clearInterval(timer);
  }
}

/** Runs `open-artifact account <sub>`. Throws the daemon's error on a failure. */
export async function accountCommand(sub: string | undefined, io: ShareCommandIo): Promise<void> {
  const { args, out } = io;
  const json = has(args, 'json');
  const endpoint = valueOf(args, 'endpoint');
  const at = endpoint ? ` --endpoint ${endpoint}` : '';
  switch (sub ?? 'status') {
    case 'login': {
      const noBrowser = has(args, 'no-browser');
      io.personOnly('share-login', `open-artifact account login${at}${noBrowser ? ' --no-browser' : ''}`);
      const started = await io.call<WebShareSignInStart>(WEB_SHARE_ROUTES.signIn, { ...(endpoint ? { endpoint } : {}), app: 'cli', ...(noBrowser ? { browse: false } : {}) });
      io.say(
        started.opened
          ? `Opened ${started.verification_uri_complete} in your browser: check that it shows the code ${started.user_code}, then approve.\nWaiting for the approval...`
          : `Open ${started.verification_uri_complete} in a browser, check that it shows the code ${started.user_code}, then approve.\nWaiting for the approval...`,
      );
      for (;;) {
        const result = await io.call<{ status: 'done' | 'pending'; user?: WebShareUser }>(WEB_SHARE_ROUTES.signInWait, { ...(endpoint ? { endpoint } : {}), ms: 25_000 });
        if (result.status === 'done') return out(json ? { endpoint: started.endpoint, signedIn: true, user: result.user ?? null } : `Signed in to ${started.endpoint} as ${who(result.user)}.`);
      }
    }
    case 'logout': {
      const done = await io.call<{ endpoint: string; signedOut: boolean; revoked: boolean }>(WEB_SHARE_ROUTES.signOut, { ...(endpoint ? { endpoint } : {}) });
      if (json) return out(done);
      if (!done.signedOut) return out(`This computer was not signed in to ${done.endpoint}.`);
      return out(`Signed out of ${done.endpoint}.${done.revoked ? '' : ' The service could not be reached: the sign-in was forgotten here, and you can remove this computer on the service’s account page.'}`);
    }
    case 'status': {
      let view: WebShareAccountView;
      try {
        view = await io.call<WebShareAccountView>(WEB_SHARE_ROUTES.account, undefined, { endpoint, fresh: '1' });
      } catch {
        // The service cannot be reached: what this computer knows.
        view = await io.call<WebShareAccountView>(WEB_SHARE_ROUTES.account, undefined, { endpoint });
      }
      return out(json ? view : accountText(view));
    }
    default:
      throw usage('account login | logout | status [--endpoint <url>] [--json]');
  }
}

/** Runs `open-artifact share <artifact | list>`. Throws the daemon's error on a failure. */
export async function shareCommand(target: string | undefined, io: ShareCommandIo): Promise<void> {
  const { args, out } = io;
  const json = has(args, 'json');
  if (target === 'list') {
    const all = has(args, 'all');
    const endpoint = valueOf(args, 'endpoint');
    const { endpoint: at, shares } = await io.call<{ endpoint: string; shares: WebShareListed[] }>(WEB_SHARE_ROUTES.list, undefined, { all: all ? '1' : undefined, endpoint });
    if (json) return out({ endpoint: at, shares });
    if (!shares.length) return out(`No shares at ${at}.`);
    return out(shares.map((s) => `${s.url}\t${s.status}\t${s.title}\t${s.artifact ?? '(not on this computer)'}`).join('\n'));
  }
  const usageLine = 'share <artifact id | url> [--update | --stop | --refresh | --status] [--auto on|off] [--copy | --no-copy] [--yes] [--json] | share list [--all]';
  if (!target || target.startsWith('--')) throw usage(usageLine);
  const update = has(args, 'update');
  const stop = has(args, 'stop');
  const refresh = has(args, 'refresh');
  const statusOnly = has(args, 'status');
  const yes = has(args, 'yes');
  const auto = valueOf(args, 'auto');
  const copy = has(args, 'copy');
  const noCopy = has(args, 'no-copy');
  if (auto !== undefined && auto !== 'on' && auto !== 'off') throw usage('--auto on|off');
  if (copy && noCopy) throw usage('--copy or --no-copy, not both');
  if ([update, stop, refresh, statusOnly].filter(Boolean).length > 1) throw usage(usageLine);
  if (args.length) throw usage(`What is ${args.join(' ')}? ${usageLine}`);
  const allowCopy = copy ? true : noCopy ? false : undefined;
  const show = (view: WebShareStatusView, said?: string): void => out(json ? view : `${said ? `${said}\n` : ''}${shareStatusText(view)}`);

  if (statusOnly) {
    // As the service has it (stopped elsewhere, taken down, restored), else as this computer last knew it.
    const local = await io.call<WebShareStatusView>(WEB_SHARE_ROUTES.status, undefined, { id: target });
    if (!local.share && local.ended?.status !== 'removed') return show(local);
    return show(await io.call<WebShareStatusView>(WEB_SHARE_ROUTES.refresh, { id: target }).catch(() => local));
  }
  if (refresh) return show(await io.call<WebShareStatusView>(WEB_SHARE_ROUTES.refresh, { id: target }));
  if (stop) {
    io.personOnly('share-stop', `open-artifact share ${target} --stop`);
    const view = await io.call<WebShareStatusView>(WEB_SHARE_ROUTES.stop, { id: target });
    return out(json ? view : `Stopped sharing ${view.id}: its link no longer opens.`);
  }
  const current = await io.call<WebShareStatusView>(WEB_SHARE_ROUTES.status, undefined, { id: target });
  const settings = async (view: WebShareStatusView): Promise<WebShareStatusView> => {
    if (auto === undefined && (allowCopy === undefined || !view.share)) return view;
    if (auto !== undefined) io.personOnly('share-auto', `open-artifact share ${target} --auto ${auto}`);
    if (allowCopy !== undefined) io.personOnly('share-settings', `open-artifact share ${target} --${allowCopy ? 'copy' : 'no-copy'}`);
    return io.call<WebShareStatusView>(WEB_SHARE_ROUTES.settings, { id: target, ...(auto !== undefined ? { auto: auto === 'on' } : {}), ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}) });
  };
  if (update) {
    io.personOnly('share-update', `open-artifact share ${target} --update`);
    if (!current.share) throw new OpenArtifactError('not_found', `${current.id} is not shared to the web.`, { fix: `Share it: open-artifact share ${target}.` });
    const view = await settings(await withProgress(io, current.id, io.call<WebShareStatusView>(WEB_SHARE_ROUTES.update, { id: target })));
    return show(view, json ? undefined : 'Updated.');
  }
  if (current.share) {
    // Shared already: only its settings change, or it is shown.
    if (auto === undefined && allowCopy === undefined) return show(current);
    return show(await settings(current));
  }
  if (!current.enabled) throw new OpenArtifactError('share_disabled', 'Sharing to the web is turned off on this computer.', { fix: 'Turn it on: open-artifact config set share.enabled true.' });
  // A first share: the person sees what goes and says yes.
  io.personOnly('share-start', `open-artifact share ${target}${noCopy ? ' --no-copy' : ''}${auto ? ` --auto ${auto}` : ''}`);
  const facts = await io.call<WebShareFacts>(WEB_SHARE_ROUTES.facts, undefined, { id: target });
  if (!facts.signedIn) throw new OpenArtifactError('unauthorized', `This computer is not signed in to the share service (${facts.endpoint}).`, { fix: 'Sign in first: open-artifact account login.' });
  if (!facts.can_share && facts.refusal) throw new OpenArtifactError(facts.refusal.code, facts.refusal.message);
  if (!yes) {
    if (!io.interactive) throw new OpenArtifactError('invalid_argument', `Nothing was shared: there is no terminal to ask at.\n${factsText(facts)}`, { fix: `Read the above, then run open-artifact share ${target} --yes.` });
    io.say(factsText(facts));
    const answer = (await io.ask('Share it? [y/N] ')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') return out('Nothing was shared.');
  }
  const started = await withProgress(io, current.id, io.call<WebShareStatusView>(WEB_SHARE_ROUTES.start, { id: target, ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}) }));
  const view = auto === 'on' ? await settings(started) : started;
  return show(view, json ? undefined : 'Shared.');
}

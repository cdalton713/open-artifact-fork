/**
 * `open-artifacts account …` and `open-artifacts share …`: sharing artifacts to the web from the command line.
 *
 *   account login [--endpoint <url>] [--no-browser] [--json]   sign this computer in to the share service
 *   account logout [--endpoint <url>] [--json]                 sign it out (the token is revoked there)
 *   account status [--endpoint <url>] [--json]                 signed in or not, as whom, the limits and usage
 *   share <artifact id|url> [--yes] [--no-copy] [--expires <n>h|<n>d|never] [--auto on|off] [--template on|off] [--json]
 *                                                              share it (asks first: what goes, what is left out)
 *   share <artifact id|url> --update | --stop | --refresh | --auto on|off | --copy | --no-copy | --template on|off
 *   share <artifact id|url> --expires <n>h|<n>d|never          when its link ends by itself, from now
 *   share <artifact id|url> --status                           how its share stands
 *   share list [--all] [--json]                                the person's shares at the service
 *
 * And on any site (`sites.ts`, `shares.ts`):
 *
 *   site list [--fresh] [--json] | status [<site>] [--json]   the sites: this network, the official site, the added ones
 *   site add <url> [--name <name>] [--no-browser] [--insecure-http]   add a site and sign in to it
 *   site remove <site> [--force] | default <site>|--clear | enable <site> | disable <site> [--stop-shares]
 *   site login <site> [--sync snapshot|live] [--no-browser] | logout <site>
 *   site <site> --agent-may-publish on|off                       whether an agent's session may share there
 *   share <artifact> --site <site> [--sync snapshot|live] [--access link|restricted|public] [--role viewer|commenter|editor] [--yes]
 *                                                              the other --sync than it is shared there turns it into that
 *   share <artifact> --update | --status | --stop | --refresh [--site <site>]
 *   share <artifact> --site <site> --auto on|off | --copy | --no-copy | --template on|off | --expires <n>h|<n>d|never
 *                                                              a snapshot's settings
 *   share list --site <site> [--json]
 *
 * The older spellings (`share <id>` with no site, `account`, `remote`, `publish`) do what they did.
 *
 * Both the command line and the daemon check the person's delegation for requests from agent sessions. Every call goes through the daemon, which keeps the
 * token: nothing here ever sees it.
 */

import {
  LOCAL_SITE,
  type ShareConvertFacts,
  OpenArtifactsError,
  SHARE_ROLES_WIDEST_FIRST,
  SHARES_ROUTES,
  SHARE_EXPIRY_MAX,
  SHARE_EXPIRY_MIN,
  SITES_ROUTES,
  SITE_UNKNOWN,
  WEB_SHARE_ROUTES,
  parseShareExpiry,
  shareExpiryAmount,
  shareExpiryFits,
  shareExpiryWords,
  shareLapsed,
  type ShareFacts,
  type ShareListed,
  type ShareRole,
  type ShareSiteView,
  type SharesView,
  type SiteSignInResult,
  type SiteSignInStart,
  type SiteView,
  type SitesView,
  type WebShareAccountView,
  type WebShareFacts,
  type WebShareListed,
  type WebShareSignInStart,
  type WebShareStatusView,
  type WebShareUser,
} from '@openartifactsai/protocol';
import type { PersonAct } from './agent-session.ts';

/** What the command line gives this module. */
export interface ShareCommandIo {
  args: string[];
  out: (value: unknown) => void;
  /** Says how it goes, on stderr. */
  say: (line: string) => void;
  /**
   * Ends the command when `act` is the person's and this runs inside an agent session; `remote`: the site a publish or
   * unpublish goes to (the person may have let agents do that there).
   */
  personOnly: (act: PersonAct, command: string, remote?: string | null) => void;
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

const usage = (text: string): OpenArtifactsError => new OpenArtifactsError('invalid_argument', text);

const EXPIRES = '--expires <n>h|<n>d|never';

/** `--expires` taken out of `args`: seconds until the link ends by itself, `null` (never), or `undefined` (not said). */
function takeExpiry(args: string[]): number | null | undefined {
  if (!args.includes('--expires')) return undefined;
  const text = valueOf(args, 'expires') ?? '';
  const seconds = parseShareExpiry(text);
  if (seconds === undefined) throw usage(`${EXPIRES}: a number of hours (12h) or days (7d) from now, or never${text ? `, not ${text}` : ''}.`);
  if (seconds !== null && !shareExpiryFits(seconds)) throw usage(`${EXPIRES}: from ${shareExpiryWords(SHARE_EXPIRY_MIN)} to ${shareExpiryWords(SHARE_EXPIRY_MAX)}, or never.`);
  return seconds;
}

/** `--expires` as it is written in a command: ` --expires 7d`. */
function expiryOption(seconds: number | null | undefined): string {
  if (seconds === undefined) return '';
  if (seconds === null) return ' --expires never';
  const { amount, unit } = shareExpiryAmount(seconds);
  return ` --expires ${amount}${unit === 'days' ? 'd' : 'h'}`;
}

/** A time the service gave, in this computer's own: `2027-01-07 09:30`. */
function localTime(iso: string): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}

/** What a first share given a time says of it, in the question before it. */
const expiryLine = (seconds: number): string => `  Its link ends by itself ${shareExpiryWords(seconds)} after it is shared. Copies people made by then stay theirs.`;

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
  const lines = [`Share service: ${view.endpoint}${view.enabled ? '' : ' (sharing is turned off: open-artifacts config set share.enabled true)'}`];
  if (!view.signedIn) lines.push(view.signIn ? `Signing in: open ${view.signIn.verification_uri_complete} and check the code ${view.signIn.user_code}.` : 'Not signed in: open-artifacts account login');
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
        ? `\nIts link ${view.ended.url} was taken down by the share service${view.ended.reason ? `: ${view.ended.reason}` : ''}${/[.!?]$/.test(view.ended.reason ?? '') ? '' : '.'}${view.remote?.status === 'pending' ? `\nThe share service has restored it: share it again (open-artifacts share ${view.id}) to make the same link live.` : ''}`
        : view.ended.status === 'expired'
          ? `\nIts link ${view.ended.url} has expired. Sharing it again gives a new link.`
          : `\nIts link ${view.ended.url} was stopped at the share service.`
      : '';
    return `${view.id} is not shared to the web.${ended}${failed}`;
  }
  const s = view.share;
  const lines = [
    `${view.id} is shared: ${s.url}`,
    `Anyone with the link can see it (read-only)${s.allow_copy ? ' and copy it into their own Open Artifacts' : ''}.`,
    `Last updated ${s.updated_at}; ${s.auto ? 'updates by itself 30 s after you stop changing it' : 'updated only when you update it (open-artifacts share <id> --update)'}.`,
  ];
  if (s.expires_at) lines.push(shareLapsed(s.expires_at) ? `Its link's time is over (${localTime(s.expires_at)}).` : `Its link ends by itself at ${localTime(s.expires_at)} (${EXPIRES} changes that).`);
  if (s.flattened) lines.push(`It is shared as a page made with its type ${s.flattened}'s page, as the type was at its last update.`);
  if (s.template === false) lines.push('It does not name the template it was made with.');
  if (view.behind) lines.push('It changed since: the link shows the last update (open-artifacts share <id> --update).');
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
    ...(facts.flattened
      ? [
          `  The share service does not show ${facts.type} artifacts, so it goes as a page with its type's page (${count(facts.flattened.files, 'file')}, ${bytesText(facts.flattened.bytes)}), as the type is now: the share does not follow the type's updates.${facts.flattened.network.length ? ' On the web the page reaches none of the sites its type may reach.' : ''}`,
        ]
      : []),
    ...(facts.template ? [`  Made with the template ${facts.template.slug}: the share names it (--template off leaves it out).`] : []),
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

/** Runs `open-artifacts account <sub>`. Throws the daemon's error on a failure. */
export async function accountCommand(sub: string | undefined, io: ShareCommandIo): Promise<void> {
  const { args, out } = io;
  const json = has(args, 'json');
  const endpoint = valueOf(args, 'endpoint');
  const at = endpoint ? ` --endpoint ${endpoint}` : '';
  switch (sub ?? 'status') {
    case 'login': {
      const noBrowser = has(args, 'no-browser');
      io.personOnly('share-login', `open-artifacts account login${at}${noBrowser ? ' --no-browser' : ''}`);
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
      io.personOnly('share-logout', `open-artifacts account logout${at}`);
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

/** Runs `open-artifacts share <artifact | list>`. Throws the daemon's error on a failure. */
export async function shareCommand(target: string | undefined, io: ShareCommandIo): Promise<void> {
  const { args, out } = io;
  const json = has(args, 'json');
  const site = valueOf(args, 'site');
  // A site named, or an option only sites have: the shares of any site. Without: the share service, as before.
  if (site !== undefined || ['sync', 'access', 'role', 'with-type', 'data'].some((name) => args.includes(`--${name}`))) {
    return siteShareCommand(target, site, json, io);
  }
  if (target === 'list') {
    const all = has(args, 'all');
    const endpoint = valueOf(args, 'endpoint');
    const { endpoint: at, shares } = await io.call<{ endpoint: string; shares: WebShareListed[] }>(WEB_SHARE_ROUTES.list, undefined, { all: all ? '1' : undefined, endpoint });
    if (json) return out({ endpoint: at, shares });
    if (!shares.length) return out(`No shares at ${at}.`);
    const state = (s: WebShareListed): string => (s.expired ? 'expired' : s.status === 'live' && s.expires_at ? `live until ${localTime(s.expires_at)}` : s.status);
    return out(shares.map((s) => `${s.url}\t${state(s)}\t${s.title}\t${s.artifact ?? '(not on this computer)'}`).join('\n'));
  }
  const usageLine = 'share <artifact id | url> [--update | --stop | --refresh | --status] [--auto on|off] [--copy | --no-copy] [--expires <n>h|<n>d|never] [--template on|off] [--yes] [--json] | share list [--all]';
  if (!target || target.startsWith('--')) throw usage(usageLine);
  const update = has(args, 'update');
  const stop = has(args, 'stop');
  const refresh = has(args, 'refresh');
  const statusOnly = has(args, 'status');
  const yes = has(args, 'yes');
  const auto = valueOf(args, 'auto');
  const copy = has(args, 'copy');
  const noCopy = has(args, 'no-copy');
  const template = valueOf(args, 'template');
  const expires = takeExpiry(args);
  if (auto !== undefined && auto !== 'on' && auto !== 'off') throw usage('--auto on|off');
  if (template !== undefined && template !== 'on' && template !== 'off') throw usage('--template on|off');
  if (copy && noCopy) throw usage('--copy or --no-copy, not both');
  if ([update, stop, refresh, statusOnly].filter(Boolean).length > 1) throw usage(usageLine);
  if (args.length) throw usage(`What is ${args.join(' ')}? ${usageLine}`);
  if (expires !== undefined && (stop || refresh || statusOnly)) throw usage(usageLine);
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
    io.personOnly('share-stop', `open-artifacts share ${target} --stop`);
    const view = await io.call<WebShareStatusView>(WEB_SHARE_ROUTES.stop, { id: target });
    return out(json ? view : `Stopped sharing ${view.id}: its link no longer opens.`);
  }
  const current = await io.call<WebShareStatusView>(WEB_SHARE_ROUTES.status, undefined, { id: target });
  const settings = async (view: WebShareStatusView): Promise<WebShareStatusView> => {
    if (auto === undefined && ((allowCopy === undefined && template === undefined && expires === undefined) || !view.share)) return view;
    if (auto !== undefined) io.personOnly('share-auto', `open-artifacts share ${target} --auto ${auto}`);
    if (allowCopy !== undefined) io.personOnly('share-settings', `open-artifacts share ${target} --${allowCopy ? 'copy' : 'no-copy'}`);
    if (template !== undefined) io.personOnly('share-settings', `open-artifacts share ${target} --template ${template}`);
    if (expires !== undefined) io.personOnly('share-settings', `open-artifacts share ${target}${expiryOption(expires)}`);
    return io.call<WebShareStatusView>(WEB_SHARE_ROUTES.settings, {
      id: target,
      ...(auto !== undefined ? { auto: auto === 'on' } : {}),
      ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}),
      ...(template !== undefined && view.share ? { template: template === 'on' } : {}),
      ...(expires !== undefined && view.share ? { expires_in: expires } : {}),
    });
  };
  if (update) {
    io.personOnly('share-update', `open-artifacts share ${target} --update`);
    if (!current.share) throw new OpenArtifactsError('not_found', `${current.id} is not shared to the web.`, { fix: `Share it: open-artifacts share ${target}.` });
    const view = await settings(await withProgress(io, current.id, io.call<WebShareStatusView>(WEB_SHARE_ROUTES.update, { id: target })));
    return show(view, json ? undefined : 'Updated.');
  }
  if (current.share) {
    // Shared already: only its settings change, or it is shown.
    if (auto === undefined && allowCopy === undefined && template === undefined && expires === undefined) return show(current);
    return show(await settings(current));
  }
  if (!current.enabled) throw new OpenArtifactsError('share_disabled', 'Sharing to the web is turned off on this computer.', { fix: 'Turn it on: open-artifacts config set share.enabled true.' });
  // A first share: the person sees what goes and says yes.
  io.personOnly('share-start', `open-artifacts share ${target}${noCopy ? ' --no-copy' : ''}${expiryOption(expires)}${auto ? ` --auto ${auto}` : ''}${template ? ` --template ${template}` : ''}`);
  const facts = await io.call<WebShareFacts>(WEB_SHARE_ROUTES.facts, undefined, { id: target });
  if (!facts.signedIn) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to the share service (${facts.endpoint}).`, { fix: 'Sign in first: open-artifacts account login.' });
  if (!facts.can_share && facts.refusal) throw new OpenArtifactsError(facts.refusal.code, facts.refusal.message);
  if (!yes) {
    const question = `${factsText(facts)}${expires ? `\n${expiryLine(expires)}` : ''}`;
    if (!io.interactive) throw new OpenArtifactsError('invalid_argument', `Nothing was shared: there is no terminal to ask at.\n${question}`, { fix: `Read the above, then run open-artifacts share ${target}${expiryOption(expires)} --yes.` });
    io.say(question);
    const answer = (await io.ask('Share it? [y/N] ')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') return out('Nothing was shared.');
  }
  const started = await withProgress(io, current.id, io.call<WebShareStatusView>(WEB_SHARE_ROUTES.start, { id: target, ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}), ...(template ? { template: template === 'on' } : {}), ...(expires !== undefined ? { expires_in: expires } : {}) }));
  const view = auto === 'on' ? await settings(started) : started;
  return show(view, json ? undefined : 'Shared.');
}

// ---- sites ----------------------------------------------------------------------------------------------------------

/** One site as a line of `site list`. */
export function siteLine(site: SiteView): string {
  const who = site.account ? (site.account.email ?? site.account.name) : site.url ? 'not signed in' : '';
  const ways = site.caps.live && site.caps.snapshot ? 'live, snapshot' : site.caps.live ? 'live' : site.caps.snapshot ? 'snapshot' : '-';
  return [
    site.id,
    site.name,
    site.url ?? '(this computer)',
    site.enabled ? site.state.replace('_', ' ') : 'off',
    ways,
    who,
    `${count(site.shared, 'artifact')} ${site.id === LOCAL_SITE ? 'shared' : 'published'}`,
    ...(site.isDefault ? ['default'] : []),
    ...(site.agentMayPublish ? ['agents may publish in protected mode'] : []),
  ]
    .filter(Boolean)
    .join('\t');
}

/** One site as lines of `site status`. */
export function siteText(site: SiteView): string {
  const lines = [`${site.id}: ${site.name}${site.url ? ` (${site.url})` : ''}${site.isDefault ? ', the default site' : ''}`];
  if (!site.enabled) lines.push('  Turned off on this computer.');
  if (site.url) {
    lines.push(`  ${site.state === 'offline' ? 'Offline' : site.state === 'unsupported' ? 'Offers nothing Open Artifacts can share to' : site.state === 'ready' ? 'Ready' : 'Not signed in'}${site.problem ? `: ${site.problem}` : '.'}`);
    if (site.accounts && Object.keys(site.accounts).length > 1) {
      for (const [sync, account] of Object.entries(site.accounts)) if (account) lines.push(`  Signed in for ${sync} as ${account.email ?? account.name}.`);
    } else if (site.account) lines.push(`  Signed in as ${site.account.email ?? site.account.name} (${site.signedIn.join(', ')}).`);
    if (site.liveUrl && site.liveUrl !== site.url) lines.push(`  Live artifacts are at ${site.liveUrl}.`);
  }
  const ways: string[] = [];
  if (site.caps.live) ways.push(`live (${site.caps.live.access.join(', ')}; ${site.caps.live.roles.join(', ')})`);
  if (site.caps.snapshot) ways.push(`snapshot (${site.caps.snapshot.access.join(', ')}; ${site.caps.snapshot.roles.join(', ')})`);
  if (ways.length) lines.push(`  Shares as ${ways.join(' or ')}.`);
  if (site.caps.live?.guests === false) lines.push('  A live artifact’s link works only for people signed in to the site.');
  if (!site.caps.live && site.caps.upgrade?.live) lines.push(`  Live artifacts: paid feature (upgrade at ${site.caps.upgrade.url}).`);
  lines.push(`  ${count(site.shared, 'artifact')} ${site.id === LOCAL_SITE ? 'shared on this network' : 'published here from this computer'}.`);
  if (site.url) lines.push(`  In protected mode agents ${site.agentMayPublish ? 'may' : 'may not'} publish there (open-artifacts site ${site.id} --agent-may-publish ${site.agentMayPublish ? 'off' : 'on'}).`);
  if (site.signIn) lines.push(`  Signing in: open ${site.signIn.verification_uri_complete} and check the code ${site.signIn.user_code}.`);
  if (site.insecure) lines.push('  Plain http: what is sent there can be read on the way.');
  return lines.join('\n');
}

/** Waits for a sign-in started by `sites.add` or `sites.signin`, saying where to approve it. */
async function signedIn(io: ShareCommandIo, started: SiteSignInStart): Promise<SiteView> {
  io.say(
    started.opened
      ? `Opened ${started.verification_uri_complete} in your browser: check that it shows the code ${started.user_code}, then approve.\nWaiting for the approval...`
      : `Open ${started.verification_uri_complete} in a browser, check that it shows the code ${started.user_code}, then approve.\nWaiting for the approval...`,
  );
  for (;;) {
    const result = await io.call<SiteSignInResult>(SITES_ROUTES.addWait, { site: started.site, ms: 25_000 });
    if (result.status === 'done') return result.site;
  }
}

/** Runs `open-artifacts site <sub>`. Throws the daemon's error on a failure. */
export async function siteCommand(sub: string | undefined, io: ShareCommandIo): Promise<void> {
  const { args, out } = io;
  const json = has(args, 'json');
  const usageLine =
    'site list [--fresh] [--json] | status|show [<site>] [--json] | add <url> [--name <name>] [--no-browser] [--insecure-http] | remove <site> [--force] | default <site>|--clear | login <site> [--sync snapshot|live] [--no-browser] | logout <site> | enable <site> | disable <site> [--stop-shares] | <site> --agent-may-publish on|off';
  const agentMay = valueOf(args, 'agent-may-publish');
  if (agentMay !== undefined) {
    // `site <site> --agent-may-publish on|off`: whether an agent's session may share an artifact there.
    if (agentMay !== 'on' && agentMay !== 'off') throw usage('--agent-may-publish on|off');
    if (!sub || sub.startsWith('--') || args.length) throw usage('site <site> --agent-may-publish on|off');
    io.personOnly('agent-access', `open-artifacts site ${sub} --agent-may-publish ${agentMay}`);
    const view = await io.call<SitesView>(SITES_ROUTES.settings, { site: sub, agentMayPublish: agentMay === 'on' });
    if (json) return out(view);
    return out(`In protected mode, agents ${agentMay === 'on' ? 'may' : 'may not'} publish to ${sub}.`);
  }
  switch (sub ?? 'list') {
    case 'list': {
      const fresh = has(args, 'fresh');
      const view = await io.call<SitesView>(SITES_ROUTES.list, undefined, fresh ? { fresh: '1' } : undefined);
      if (json) return out(view);
      const lines = view.sites.map(siteLine);
      if (!view.enabled) lines.push('Sharing to the web is turned off on this computer (open-artifacts config set sharing.enabled true).');
      if (view.presetProblem) lines.push(`Install preset: ${view.presetProblem}`);
      return out(lines.join('\n'));
    }
    case 'show':
    case 'status': {
      const [name] = args;
      const view = await io.call<SitesView>(SITES_ROUTES.list, undefined, { fresh: '1' });
      const sites = name ? view.sites.filter((s) => s.id === name) : view.sites;
      if (name && !sites.length) throw new OpenArtifactsError(SITE_UNKNOWN, `No site ${name} on this computer.`, { fix: 'open-artifacts site list shows the sites.' });
      if (json) return out(name ? sites[0] : view);
      return out(sites.map(siteText).join('\n'));
    }
    case 'add': {
      const name = valueOf(args, 'name');
      const noBrowser = has(args, 'no-browser');
      const insecureHttp = has(args, 'insecure-http');
      const [url] = args;
      if (!url) throw usage('site add <url> [--name <name>] [--no-browser] [--insecure-http]');
      io.personOnly('remote-add', `open-artifacts site add ${url}${name ? ` --name ${name}` : ''}${noBrowser ? ' --no-browser' : ''}${insecureHttp ? ' --insecure-http' : ''}`);
      const started = await io.call<SiteSignInStart>(SITES_ROUTES.add, { url, ...(name ? { name } : {}), ...(noBrowser ? { browse: false } : {}), ...(insecureHttp ? { insecureHttp: true } : {}) });
      const site = await signedIn(io, started);
      return out(json ? site : `Added ${site.id} (${site.url})${site.account ? ` as ${site.account.email ?? site.account.name}` : ''}.`);
    }
    case 'login': {
      const sync = valueOf(args, 'sync');
      const noBrowser = has(args, 'no-browser');
      const [name] = args;
      if (!name) throw usage('site login <site> [--sync snapshot|live] [--no-browser]');
      if (sync !== undefined && sync !== 'snapshot' && sync !== 'live') throw usage('--sync snapshot|live');
      io.personOnly('share-login', `open-artifacts site login ${name}${sync ? ` --sync ${sync}` : ''}${noBrowser ? ' --no-browser' : ''}`);
      const started = await io.call<SiteSignInStart>(SITES_ROUTES.signIn, { site: name, ...(sync ? { sync } : {}), ...(noBrowser ? { browse: false } : {}) });
      // Signed in already, before the site let a computer change sharing: the approval asks again for that.
      if (started.reconnect === 'share') {
        io.say(`${started.site} now lets this computer change who may open your artifacts there; it asks you to approve this computer again so it can. Until you do, nothing changes: what you published stays linked and keeps syncing.`);
      }
      const site = await signedIn(io, started);
      return out(json ? site : `Signed in to ${site.id}${site.account ? ` as ${site.account.email ?? site.account.name}` : ''}${started.reconnect === 'share' ? ': sharing can be changed from this computer now' : ''}.`);
    }
    case 'logout': {
      const [name] = args;
      if (!name) throw usage('site logout <site>');
      io.personOnly('share-login', `open-artifacts site logout ${name}`);
      const view = await io.call<SitesView>(SITES_ROUTES.signOut, { site: name });
      return out(json ? view : `Signed out of ${name}.`);
    }
    case 'remove': {
      const force = has(args, 'force');
      const [name] = args;
      if (!name) throw usage('site remove <site> [--force]');
      io.personOnly('remote-remove', `open-artifacts site remove ${name}${force ? ' --force' : ''}`);
      const view = await io.call<SitesView & { unlinked: string[]; autoShareOff?: true }>(SITES_ROUTES.remove, { site: name, ...(force ? { force: true } : {}) });
      if (json) return out(view);
      const lines = [`Removed ${name}.${view.unlinked.length ? ` Local only now: ${view.unlinked.join(', ')}.` : ''}`];
      if (view.autoShareOff) lines.push(`Automatic publishing is off now: it published to ${name}, the default site (open-artifacts config set sharing.autoShare auto turns it on again once another site is the default).`);
      return out(lines.join('\n'));
    }
    case 'default': {
      const clear = has(args, 'clear');
      const [name] = args;
      if (!clear && !name) throw usage('site default <site> | --clear');
      io.personOnly('remote-default', `open-artifacts site default ${clear ? '--clear' : name}`);
      const view = await io.call<SitesView>(SITES_ROUTES.setDefault, { site: clear ? null : name });
      if (json) return out(view);
      return out(view.defaultSite ? `The default site is ${view.defaultSite}.` : 'No default site: share asks which one (--site <site>).');
    }
    case 'enable':
    case 'disable': {
      const stopShares = has(args, 'stop-shares');
      const [name] = args;
      if (!name) throw usage(`site ${sub} <site>${sub === 'disable' ? ' [--stop-shares]' : ''}`);
      if (stopShares && sub === 'enable') throw usage('--stop-shares goes with site disable');
      io.personOnly('config-set', `open-artifacts site ${sub} ${name}${stopShares ? ' --stop-shares' : ''}`);
      const view = await io.call<SitesView & { stopped?: string[]; failed?: { id: string; message: string }[] }>(SITES_ROUTES.settings, { site: name, enabled: sub === 'enable', ...(stopShares ? { stopShares: true } : {}) });
      if (json) return out(view);
      const lines = [`${name} is turned ${sub === 'enable' ? 'on' : 'off'}.`];
      if (view.stopped?.length) lines.push(`Stopped sharing ${view.stopped.join(', ')} there.`);
      for (const failed of view.failed ?? []) lines.push(`Could not stop ${failed.id}: ${failed.message}`);
      if (sub === 'disable' && !stopShares) lines.push('What is shared there stays shared: open-artifacts share <id> --stop --site ' + name + ' stops it.');
      return out(lines.join('\n'));
    }
    default:
      throw usage(usageLine);
  }
}

/** Only the role explicitly requested, or a viewer invitation for status. Never fall back to the widest role. */
function invitation(card: ShareSiteView, role?: ShareRole): string | null {
  if (!role || !card.site.enabled || card.site.state !== 'ready' || card.target?.access !== 'link') return null;
  const link = card.target.links?.[role];
  return link?.on ? link.url || null : null;
}

/** The JSON output retains the switches but omits all other invitation URLs, including copies in the panel data. */
function commandCard(card: ShareSiteView, role?: ShareRole): ShareSiteView {
  const target = card.target;
  if (target?.sync === 'snapshot') return card;
  const invite = invitation(card, role);
  const links = Object.fromEntries(Object.entries(target?.links ?? card.local?.links ?? {}).map(([key, link]) =>
    [key, { on: link.on, ...(invite && role === key ? { url: invite } : {}) }],
  ));
  return {
    ...card,
    target: target && { ...target, url: invite ?? card.live?.view_url ?? null, ...(target.links ? { links } : {}) },
    ...(card.local ? { local: { ...card.local, links, tailnet: undefined } } : {}),
    ...(card.sharing ? { sharing: { ...card.sharing, links } } : {}),
  };
}

/** One share as a line. */
function cardLine(card: ShareSiteView, lingering = false, role?: ShareRole): string {
  const t = card.target;
  if (!t) return `${card.site.id}\tnot shared${card.offers.length ? ` (can share: ${card.offers.join(', ')})` : card.refusal ? ` (${card.refusal.message})` : ''}`;
  let state = 'shared';
  if (t.state === 'failed') state = `failed${t.error ? `: ${t.error.message}` : ''}`;
  else if (t.state === 'working') state = 'working';
  else if (t.owner) state = `shared by ${t.owner.name || 'its owner'}`;
  else if (t.shared === null) state = 'sharing unconfirmed (check on site)';
  else if (t.shared === false) state = t.site === LOCAL_SITE ? 'links off' : 'sync only';
  const invite = lingering ? null : invitation(card, role);
  const live: string[] = [];
  if (card.live?.view_url) live.push(`address: ${card.live.view_url}`);
  if (t.links && !lingering) {
    const states = SHARE_ROLES_WIDEST_FIRST.filter((key) => t.links?.[key]).map((key) => `${key} ${t.links![key]?.on ? 'on' : 'off'}`);
    if (states.length) live.push(`links: ${states.join(', ')}`);
  }
  if (invite) live.push(`${role} invitation: ${invite}`);
  return [
    card.site.id,
    t.sync,
    state,
    ...(t.sync === 'live' ? live : [t.url ?? '(links off)']),
    ...((t.shared === null || t.owner) && !t.links ? [] : [t.access + (t.role && t.sync === 'snapshot' ? ` ${t.role}` : '')]),
    ...(t.guests === false && t.access === 'link' ? ['anyone signed in with the link'] : []),
    ...(t.redirectedFrom ? [`was the snapshot ${t.redirectedFrom}, which redirects here`] : []),
    ...(t.expires_at && !lingering ? [shareLapsed(t.expires_at) ? 'expired' : `ends ${localTime(t.expires_at)}`] : []),
    ...(t.behind ? ['changed since'] : []),
    ...(lingering ? ['site turned off'] : []),
  ].join('\t');
}

/** What is said under a share's line: a live artifact the site made read-only, and what to do. */
function cardNotes(card: ShareSiteView): string[] {
  const locked = card.target?.locked;
  return locked ? [`    ${locked.message}`, `    ${locked.fix}`] : [];
}

/** An artifact's shares as lines. */
export function sharesText(view: SharesView, role: ShareRole = 'viewer'): string {
  const lines = [`${view.id}:`, ...view.sites.flatMap((card) => [`  ${cardLine(card, false, role)}`, ...cardNotes(card)]), ...view.lingering.flatMap((card) => [`  ${cardLine(card, true)}`, ...cardNotes(card)])];
  for (const [site, ended] of Object.entries(view.ended ?? {})) lines.push(`  ${site}\tended (${ended.status})\t${ended.url}`);
  if (!view.enabled) lines.push('Sharing to the web is turned off on this computer.');
  for (const warning of view.warnings ?? []) lines.push(`Note: ${warning}`);
  return lines.join('\n');
}

/** The question before turning a share into the other way on the same site. */
function convertText(convert: ShareConvertFacts, title: string, site: string): string {
  return [
    `Turn "${title}" on ${site} from ${convert.from === 'live' ? 'a live artifact' : 'a snapshot'} into ${convert.to === 'live' ? 'a live artifact' : 'a snapshot'}? Its link stays ${convert.url}.`,
    ...convert.steps.map((step) => `  ${step}`),
  ].join('\n');
}

/** The refusal of a time for a share that is not a snapshot. */
const onlySnapshots = (): OpenArtifactsError =>
  new OpenArtifactsError('unsupported', 'Only the link of a snapshot can end by itself after a time. Nothing was shared.', { fix: 'Share it as a snapshot (--sync snapshot), or without --expires.' });

/** What a live share on an added site will do, for the question before it. */
function liveFactsText(facts: ShareFacts, title: string): string {
  const live = facts.live!;
  return [
    `Share "${title}" live on ${facts.site} (${live.host})${live.user ? ` as ${live.user.email ?? live.user.name}` : ''}?`,
    '  The site keeps a copy that follows this computer’s; it opens for those the site lets in.',
    ...(live.guests === false ? ['  A link works only for people signed in to the site (anyone signed in with the link).'] : []),
    ...(live.sendsType ? ['  Its type is not a built-in one: the site needs it too (--with-type sends it).'] : []),
  ].join('\n');
}

/** `share <artifact> --site <site> …`, `share list --site <site>`: shares on any site, through the daemon's `shares.*`. */
async function siteShareCommand(target: string | undefined, rawSite: string | undefined, json: boolean, io: ShareCommandIo): Promise<void> {
  const { args, out } = io;
  const site = rawSite || undefined;
  if (target === 'list') {
    if (args.length) throw usage(`What is ${args.join(' ')}? share list --site <site> [--json]`);
    const { shares } = await io.call<{ shares: ShareListed[] }>(SHARES_ROUTES.list, undefined, { site });
    if (json) return out({ shares });
    if (!shares.length) return out(site ? `Nothing shared on ${site}.` : 'Nothing shared.');
    const where = (t: ShareListed['target']): string => {
      if (t.site === LOCAL_SITE) return t.shared === false ? '(links off)' : '(on this network)';
      const address = `${t.url ?? '(no link yet)'}${t.expires_at ? ` (ends ${localTime(t.expires_at)})` : ''}`;
      return t.shared === false ? `${address} (sync only)` : t.shared === null ? `${address} (sharing unconfirmed)` : address;
    };
    return out(shares.map((s) => `${s.target.site}\t${s.target.sync}\t${where(s.target)}\t${s.title}\t${s.artifact ?? '(not on this computer)'}`).join('\n'));
  }
  const usageLine =
    'share <artifact id | url> --site <site> [--sync snapshot|live] [--access link|restricted|public] [--role viewer|commenter|editor] [--no-copy] [--expires <n>h|<n>d|never] [--auto on|off] [--template on|off] [--with-type] [--data] [--yes] | --update | --status | --refresh | --stop | --auto on|off | --copy | --no-copy | --template on|off | --expires <n>h|<n>d|never [--site <site>] | share list --site <site>';
  if (!target || target.startsWith('--')) throw usage(usageLine);
  const update = has(args, 'update');
  const stop = has(args, 'stop');
  const refresh = has(args, 'refresh');
  const copy = has(args, 'copy');
  const auto = valueOf(args, 'auto');
  if (auto !== undefined && auto !== 'on' && auto !== 'off') throw usage('--auto on|off');
  const template = valueOf(args, 'template');
  if (template !== undefined && template !== 'on' && template !== 'off') throw usage('--template on|off');
  // Gone: every snapshot has its own link, also in a shared folder, and stopping it stops it everywhere on the site.
  if (args.includes('--keep-in-folders') || args.some((arg) => arg === '--own-link' || arg.startsWith('--own-link='))) {
    throw usage('--keep-in-folders and --own-link are gone: every snapshot has its own link, also in a shared folder. --stop stops it everywhere on the site; moving it out of a shared folder takes it off there.');
  }
  const statusOnly = has(args, 'status');
  const yes = has(args, 'yes');
  const noCopy = has(args, 'no-copy');
  const withType = has(args, 'with-type');
  const data = has(args, 'data');
  const sync = valueOf(args, 'sync');
  const access = valueOf(args, 'access');
  const role = valueOf(args, 'role');
  const expires = takeExpiry(args);
  if (sync !== undefined && sync !== 'snapshot' && sync !== 'live') throw usage('--sync snapshot|live');
  if (access !== undefined && access !== 'link' && access !== 'restricted' && access !== 'public') throw usage('--access link|restricted|public');
  if (role !== undefined && role !== 'viewer' && role !== 'commenter' && role !== 'editor') throw usage('--role viewer|commenter|editor');
  if (copy && noCopy) throw usage('--copy or --no-copy, not both');
  if ([update, stop, statusOnly, refresh].filter(Boolean).length > 1) throw usage(usageLine);
  if ((update || stop || statusOnly || refresh) && (sync || access || role || noCopy || copy || auto || template || withType || data || expires !== undefined)) throw usage(usageLine);
  if (args.length) throw usage(`What is ${args.join(' ')}? ${usageLine}`);
  const at = site ? ` --site ${site}` : '';
  const show = (view: SharesView, said?: string, requested: ShareRole = 'viewer'): void => out(json
    ? { ...view, sites: view.sites.map((card) => commandCard(card, requested)), lingering: view.lingering.map((card) => commandCard(card)) }
    : `${said ? `${said}\n` : ''}${sharesText(view, requested)}`);
  // `--site`: that site only (a turned-off one included); without it, every site.
  const only = (view: SharesView): SharesView => (site ? { ...view, sites: view.sites.filter((c) => c.site.id === site), lingering: view.lingering.filter((c) => c.site.id === site) } : view);

  if (statusOnly) {
    const view = await io.call<SharesView>(SHARES_ROUTES.get, undefined, { id: target, fresh: '1' });
    if (site && ![...view.sites, ...view.lingering].some((c) => c.site.id === site)) throw new OpenArtifactsError(SITE_UNKNOWN, `No site ${site} on this computer.`, { fix: 'open-artifacts site list shows the sites.' });
    return show(only(view));
  }
  if (refresh) {
    // As the site has it now (a snapshot stopped elsewhere, taken down, restored).
    const view = await io.call<SharesView>(SHARES_ROUTES.refresh, { id: target, ...(site ? { site } : {}) });
    return show(only(view));
  }
  // How it is shared on the site now: a live share on an added site is a publish, whose agent rule the person may have set.
  const sharedOn = async (): Promise<{ view: SharesView; card: ShareSiteView | undefined }> => {
    const view = await io.call<SharesView>(SHARES_ROUTES.get, undefined, { id: target });
    const cards = [...view.sites, ...view.lingering];
    const card = site ? cards.find((c) => c.site.id === site) : cards.filter((c) => c.target && c.site.id !== LOCAL_SITE).length === 1 ? cards.find((c) => c.target && c.site.id !== LOCAL_SITE) : undefined;
    return { view, card };
  };
  if (stop) {
    const { card } = await sharedOn();
    const live = card?.target?.sync === 'live' && card.site.id !== LOCAL_SITE;
    io.personOnly(live ? 'unpublish' : 'share-stop', `open-artifacts share ${target} --stop${at}`, live ? card!.site.id : null);
    const view = await io.call<SharesView>(SHARES_ROUTES.stop, { id: target, ...(site ? { site } : {}) });
    return show(view, json ? undefined : `Stopped sharing ${view.id}${site ? ` on ${site}` : ''}.`);
  }
  const allowCopy = copy ? true : noCopy ? false : undefined;
  /** A snapshot's automatic updates, copy button and when it ends, through `shares.settings`. */
  const settings = async (on: string): Promise<SharesView> => {
    if (auto !== undefined) io.personOnly('share-auto', `open-artifacts share ${target} --auto ${auto} --site ${on}`);
    if (allowCopy !== undefined) io.personOnly('share-settings', `open-artifacts share ${target} --${allowCopy ? 'copy' : 'no-copy'} --site ${on}`);
    if (template !== undefined) io.personOnly('share-settings', `open-artifacts share ${target} --template ${template} --site ${on}`);
    if (expires !== undefined) io.personOnly('share-settings', `open-artifacts share ${target}${expiryOption(expires)} --site ${on}`);
    return io.call<SharesView>(SHARES_ROUTES.settings, {
      id: target,
      site: on,
      ...(auto !== undefined ? { auto: auto === 'on' } : {}),
      ...(allowCopy !== undefined ? { allow_copy: allowCopy } : {}),
      ...(template !== undefined ? { template: template === 'on' } : {}),
      ...(expires !== undefined ? { expires_in: expires } : {}),
    });
  };
  const settingsSaid = (): string =>
    [
      auto !== undefined ? `Automatic updates ${auto}.` : '',
      allowCopy !== undefined ? `Copying ${allowCopy ? 'allowed' : 'not allowed'}.` : '',
      template !== undefined ? `Its template ${template === 'on' ? 'named' : 'not named'} from its next update.` : '',
      expires !== undefined ? (expires === null ? 'Its link does not end by itself.' : `Its link ends by itself ${shareExpiryWords(expires)} from now.`) : '',
    ]
      .filter(Boolean)
      .join(' ');
  if (update) {
    io.personOnly('share-update', `open-artifacts share ${target} --update${at}`);
    const view = await io.call<SharesView>(SHARES_ROUTES.update, { id: target, ...(site ? { site } : {}) });
    return show(view, json ? undefined : 'Updated.');
  }
  if ((auto !== undefined || allowCopy !== undefined || template !== undefined || expires !== undefined) && !sync && !access && !role && !withType && !data) {
    // Shared there already: only its settings change. Not shared: a first share with them (below).
    const { card } = await sharedOn();
    if (card?.target) {
      const view = await settings(card.site.id);
      return show(view, json ? undefined : settingsSaid());
    }
  }
  // A first share. The site, and the way, as the daemon will choose them, to ask the right question.
  const sites = await io.call<SitesView>(SITES_ROUTES.list);
  const chosen = site ?? sites.defaultSite ?? undefined;
  if (!chosen) throw new OpenArtifactsError('invalid_argument', 'No site to share to: name one.', { fix: 'open-artifacts site list shows the sites; pass --site <site>.' });
  const started = (view: SharesView, said: string): void => {
    const selected = view.sites.filter((card) => card.site.id === chosen);
    const card = selected[0];
    if ((role || access === 'link' || chosen === LOCAL_SITE) && card?.target?.sync !== 'snapshot' && (!card || !invitation(card, role ?? 'viewer'))) {
      throw new OpenArtifactsError('conflict', `No confirmed ${role ?? 'viewer'} invitation on ${chosen}. Check sharing there before sending a link.`);
    }
    return show({ ...view, sites: selected, lingering: [] }, said, role ?? 'viewer');
  };
  const command = `open-artifacts share ${target} --site ${chosen}${sync ? ` --sync ${sync}` : ''}${access ? ` --access ${access}` : ''}${role ? ` --role ${role}` : ''}${noCopy ? ' --no-copy' : ''}${expiryOption(expires)}${auto ? ` --auto ${auto}` : ''}${template ? ` --template ${template}` : ''}${withType ? ' --with-type' : ''}${data ? ' --data' : ''}`;
  if (withType) io.personOnly('type-publish', command);
  if (data) io.personOnly('data', command);
  if (chosen === LOCAL_SITE) {
    if (expires) throw onlySnapshots();
    io.personOnly('share-start', command);
    const view = await io.call<SharesView>(SHARES_ROUTES.start, { id: target, site: chosen, ...(access ? { access } : {}), ...(role ? { role } : {}) });
    return started(view, 'Shared on this network.');
  }
  const facts = await io.call<ShareFacts>(SHARES_ROUTES.facts, undefined, { id: target, site: chosen, sync });
  if (expires && facts.sync !== 'snapshot') throw onlySnapshots();
  if (facts.convert) {
    // Turning its share there into the other way: the person's, whatever an agent may publish.
    io.personOnly('share-start', command);
    if (facts.sync === 'live' && !facts.live?.signedIn) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${chosen} for live artifacts.`, { fix: `Sign in first: open-artifacts site login ${chosen} --sync live.` });
  } else if (facts.sync === 'live') {
    // A site-specific grant covers a live publish without invitation changes.
    io.personOnly(access || role ? 'share-start' : 'publish', command, chosen);
    if (!facts.live?.signedIn) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${chosen}.`, { fix: `Sign in first: open-artifacts site login ${chosen}.` });
  } else {
    io.personOnly('share-start', command);
    const snapshot = facts.snapshot!;
    if (!snapshot.signedIn) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${chosen} (${snapshot.endpoint}).`, { fix: `Sign in first: open-artifacts site login ${chosen}.` });
    if (!snapshot.can_share && snapshot.refusal) throw new OpenArtifactsError(snapshot.refusal.code, snapshot.refusal.message);
  }
  if (!yes) {
    const asked = facts.convert ? convertText(facts.convert, target, chosen) : facts.sync === 'live' ? liveFactsText(facts, target) : factsText(facts.snapshot!);
    const question = `${asked}${expires ? `\n${expiryLine(expires)}` : ''}`;
    const nothing = facts.convert ? 'Nothing was changed' : 'Nothing was shared';
    if (!io.interactive) throw new OpenArtifactsError('invalid_argument', `${nothing}: there is no terminal to ask at.\n${question}`, { fix: `Read the above, then run ${command} --yes.` });
    io.say(question);
    const answer = (await io.ask(facts.convert ? 'Turn it? [y/N] ' : 'Share it? [y/N] ')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') return out(`${nothing}.`);
  }
  const run = io.call<SharesView>(SHARES_ROUTES.start, {
    id: target,
    site: chosen,
    ...(sync ? { sync } : {}),
    ...(access ? { access } : {}),
    ...(role ? { role } : {}),
    ...(noCopy ? { allow_copy: false } : {}),
    ...(template ? { template: template === 'on' } : {}),
    ...(expires !== undefined ? { expires_in: expires } : {}),
    ...(withType ? { withType: true } : {}),
    ...(data ? { data: true } : {}),
  });
  let view = facts.sync === 'snapshot' ? await withProgress(io, facts.id, run) : await run;
  if (facts.live?.asksForData && !data && !json) io.say(`Its live data did not go with it: ${command} --data, or the Share panel, sends it.`);
  if (auto === 'on' && facts.sync === 'snapshot' && !facts.convert) view = await settings(chosen);
  return started(view, facts.convert ? `Turned into ${facts.sync === 'live' ? 'a live artifact' : 'a snapshot'} on ${chosen}.` : `${facts.sync === 'live' ? 'Published' : 'Shared'} on ${chosen}.`);
}

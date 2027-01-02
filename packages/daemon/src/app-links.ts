/**
 * Opening an agent app with a new conversation whose first message is filled in: the way to hand an artifact to an
 * app that cannot be started from outside (Claude Desktop, Claude Code in a terminal, Codex). The person picks the app
 * (`artifacts.start` with a `link:<harness>:<link>` id), the daemon opens the app's own link
 * (`claude://code/new?q=<text>`), and the person sends the message there. The link sends nothing by itself.
 *
 * The links are read only from a profile file on disk that ships with the daemon or is the person's own (`linksOf` in
 * `harness-profiles.ts`), never from what an adapter reports. One is offered only while this computer has an app for its
 * scheme, which is asked of the system and kept {@link LINK_STARTERS_TTL_MS}:
 *
 * - macOS: Launch Services, through `osascript` (part of the system; no developer tools needed);
 * - Windows: the scheme's key under `HKEY_CLASSES_ROOT`;
 * - Linux: `xdg-mime query default x-scheme-handler/<scheme>`, where there is a display.
 *
 * `$OPEN_ARTIFACTS_APP_LINKS` is `off` (also `none`, `0`, `false`) to offer none, or the path of a program that is run
 * with the link instead of the system's opener (tests): every scheme then counts as one with an app.
 */

import { execFile, spawn } from 'node:child_process';
import {
  HARNESS_LINK_MAX_CHARS,
  LINK_STARTERS_TTL_MS,
  LINK_STARTERS_WAIT_MS,
  LINK_STARTER_PREFIX,
  hasScreen,
  type HarnessLink,
  type SessionStarterInfo,
} from '@openartifactsai/protocol';
import { hasOpenArtifacts } from './agent-apps/ready.ts';
import { linkScheme, linksOf, profiledHarnesses } from './harness-profiles.ts';

/** Which of `schemes` this computer has an app for. */
export type SchemeCheck = (schemes: string[]) => Promise<ReadonlySet<string>>;

/** Opens a link in the app of its scheme: true once the system took it. */
export type LinkOpener = (url: string) => Promise<boolean>;

/** {@link AppLinks}' options. */
export interface AppLinksOptions {
  handled?: SchemeCheck;
  open?: LinkOpener;
  /** The harnesses to look at (default: those with a profile file). */
  harnesses?: () => string[];
  linksOf?: (harness: string) => HarnessLink[];
  /** Whether a harness's app has Open Artifacts, `null` when that cannot be told (default: {@link hasOpenArtifacts}). */
  ready?: (harness: string) => boolean | null;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  log?: (line: string) => void;
}

/** A link that can be opened, with the harness whose profile names it. */
export interface OfferedLink extends HarnessLink {
  harness: string;
}

/** How long a look-up of the schemes, or the opener, may take, ms. An opener still running then has taken the link. */
const SYSTEM_TIMEOUT_MS = 10_000;
const OPENER_WAIT_MS = 5_000;

/** The value of `$OPEN_ARTIFACTS_APP_LINKS`: `off`, the program to open links with, or `null` for the system's. */
export function appLinksSetting(env: NodeJS.ProcessEnv): { off: true } | { program: string | null; off?: undefined } {
  const set = (env.OPEN_ARTIFACTS_APP_LINKS ?? '').trim();
  return /^(off|none|0|false|no)$/i.test(set) ? { off: true } : { program: set || null };
}

const output = (command: string, args: string[]): Promise<string | null> =>
  new Promise((done) => {
    execFile(command, args, { timeout: SYSTEM_TIMEOUT_MS, windowsHide: true, shell: false }, (error, stdout) => done(error ? null : String(stdout)));
  });

/** Prints the schemes, of the ones it is given, that Launch Services has an app for, one per line. */
const MAC_HANDLERS = `ObjC.import('AppKit');
function run(schemes) {
  return schemes.filter((s) => !$.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString(s + '://x')).isNil()).join('\\n');
}`;

/** {@link SchemeCheck} of this computer. */
export const systemHandled: SchemeCheck = async (schemes) => {
  if (!schemes.length) return new Set();
  if (process.platform === 'darwin') {
    const said = await output('osascript', ['-l', 'JavaScript', '-e', MAC_HANDLERS, ...schemes]);
    const found = new Set((said ?? '').split(/\s+/));
    return new Set(schemes.filter((scheme) => found.has(scheme)));
  }
  const asks = schemes.map(async (scheme) => {
    const said = process.platform === 'win32' ? await output('reg', ['query', `HKCR\\${scheme}`, '/v', 'URL Protocol']) : await output('xdg-mime', ['query', 'default', `x-scheme-handler/${scheme}`]);
    return said?.trim() ? scheme : null;
  });
  return new Set((await Promise.all(asks)).filter((scheme): scheme is string => !!scheme));
};

/**
 * Opens `url` with the system's opener (or `program`), never through a shell: a link's message is full of `%`, which
 * `cmd` would read as variables, so Windows gets the handler Explorer itself uses.
 */
export function systemOpenLink(url: string, program: string | null = null): Promise<boolean> {
  const [command, args] = program
    ? [program, [url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  return new Promise((done) => {
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false });
      const waited = setTimeout(() => done(true), OPENER_WAIT_MS);
      waited.unref();
      child.on('error', () => {
        clearTimeout(waited);
        done(false);
      });
      child.on('exit', (code) => {
        clearTimeout(waited);
        done(code === 0);
      });
      child.unref();
    } catch {
      done(false);
    }
  });
}

/** `link:<harness>:<link>`: the harness and the link's name, or `null` for any other id. */
export function linkStarterOf(id: string): { harness: string; link: string } | null {
  const parts = id.startsWith(LINK_STARTER_PREFIX) ? id.slice(LINK_STARTER_PREFIX.length).split(':') : [];
  return parts.length === 2 && parts[0] && parts[1] ? { harness: parts[0], link: parts[1] } : null;
}

/** The address `link` opens with `text` as its message. */
export const linkUrl = (link: Pick<HarnessLink, 'url'>, text: string): string => link.url.replace('${text}', () => encodeURIComponent(text));

/** One line of plain text: no control characters or line breaks, at most `max` characters. */
const oneLine = (text: string, max: number): string => {
  const line = Array.from(text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim());
  return line.length > max ? `${line.slice(0, max - 1).join('').trimEnd()}…` : line.join('');
};

/**
 * What the person finds filled in: first a line that says what it is, in names they know (the template's or type's,
 * then the artifact's title), then `parts`. The names come from a marketplace or a page, so each is cut to one short
 * line; and a message that starts with this line never starts with `/`, which one app refuses in a link.
 */
export function linkMessage(names: { type: string; title: string }, parts: Array<string | null | undefined>): string {
  const type = oneLine(names.type, 60);
  const title = oneLine(names.title, 80);
  const lead = ['Open Artifacts', type, title === type ? '' : title].filter(Boolean).join(' · ');
  return [lead, ...parts.filter((part): part is string => !!part?.trim())].join('\n\n');
}

/** The apps this computer can open with a message filled in. */
export class AppLinks {
  readonly #options: AppLinksOptions;
  #kept: { at: number; schemes: string; handled: ReadonlySet<string> } | null = null;
  #asking: { schemes: string; answer: Promise<ReadonlySet<string>> } | null = null;

  constructor(options: AppLinksOptions = {}) {
    this.#options = options;
  }

  get #env(): NodeJS.ProcessEnv {
    return this.#options.env ?? process.env;
  }

  /** Every link the profiles name, whether or not an app for it is here. */
  #all(): OfferedLink[] {
    return (this.#options.harnesses ?? profiledHarnesses)().flatMap((harness) => (this.#options.linksOf ?? ((name: string) => linksOf(name, this.#options.log)))(harness).map((link) => ({ ...link, harness })));
  }

  /** The schemes that have an app: what is kept while it is fresh and about the same ones, else asked, once at a time. */
  #handled(schemes: string[]): Promise<ReadonlySet<string>> {
    const setting = appLinksSetting(this.#env);
    if (setting.off || !schemes.length) return Promise.resolve(new Set());
    if (!this.#options.handled && setting.program) return Promise.resolve(new Set(schemes));
    if (!this.#options.handled && !hasScreen(process.platform, this.#env)) return Promise.resolve(new Set());
    const now = this.#options.now ?? Date.now;
    const key = schemes.join(' ');
    if (this.#kept && this.#kept.schemes === key && now() - this.#kept.at < LINK_STARTERS_TTL_MS) return Promise.resolve(this.#kept.handled);
    if (this.#asking?.schemes === key) return this.#asking.answer;
    const answer = (this.#options.handled ?? systemHandled)(schemes)
      .catch((error: unknown) => {
        this.#options.log?.(`app links: could not look up which apps are here: ${String(error)}`);
        return new Set<string>() as ReadonlySet<string>;
      })
      .then((handled) => {
        this.#kept = { at: now(), schemes: key, handled };
        if (this.#asking?.answer === answer) this.#asking = null;
        return handled;
      });
    this.#asking = { schemes: key, answer };
    return answer;
  }

  async #offered(): Promise<OfferedLink[]> {
    const all = this.#all();
    const handled = await this.#handled([...new Set(all.map((link) => linkScheme(link.url)!))].sort());
    return all.filter((link) => handled.has(linkScheme(link.url)!));
  }

  /**
   * The apps that can be opened now, as `GET harnesses` lists them. `skip`: harnesses that start a session by
   * themselves, which is better. `connected`: ones a session was heard from, which have the plugin whatever their files
   * say; another found without it is marked `pluginMissing`. Waits at most `waitMs` for the system's first answer: later ones show next time.
   */
  async starters(skip: ReadonlySet<string> = new Set(), connected: ReadonlySet<string> = new Set(), waitMs = LINK_STARTERS_WAIT_MS): Promise<SessionStarterInfo[]> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<OfferedLink[]>((done) => {
      timer = setTimeout(() => done([]), waitMs);
    });
    const links = await Promise.race([this.#offered(), late]).finally(() => clearTimeout(timer));
    const offered = links.filter((link) => !skip.has(link.harness));
    const ready = this.#options.ready ?? hasOpenArtifacts;
    const missing = new Set([...new Set(offered.map((link) => link.harness))].filter((harness) => !connected.has(harness) && ready(harness) === false));
    return offered.map((link) => ({
      id: `${LINK_STARTER_PREFIX}${link.harness}:${link.id}`,
      harness: link.harness,
      title: link.title,
      models: false,
      mode: 'link',
      ...(missing.has(link.harness) ? { pluginMissing: true as const } : {}),
    }));
  }

  /** The link a `link:` id names, while an app for it is here; else `null`. */
  async find(id: string): Promise<OfferedLink | null> {
    const named = linkStarterOf(id);
    return named ? ((await this.#offered()).find((link) => link.harness === named.harness && link.id === named.link) ?? null) : null;
  }

  /**
   * The link to open a new session with, while an app for it is here: the first of `harness`'s; with no harness, the
   * first of an app that has Open Artifacts as far as can be told. `connected` as in {@link starters}.
   */
  async first(harness: string | null, connected: ReadonlySet<string> = new Set()): Promise<OfferedLink | null> {
    const links = await this.#offered();
    if (harness) return links.find((link) => link.harness === harness) ?? null;
    const ready = this.#options.ready ?? hasOpenArtifacts;
    return links.find((link) => connected.has(link.harness) || ready(link.harness) === true) ?? null;
  }

  /** The longest message `link` takes, characters. */
  static maxChars(link: HarnessLink): number {
    return link.maxChars ?? HARNESS_LINK_MAX_CHARS;
  }

  /** Opens `link` with `text` filled in: true once the system took it. The caller checked its length. */
  open(link: HarnessLink, text: string): Promise<boolean> {
    const setting = appLinksSetting(this.#env);
    if (setting.off) return Promise.resolve(false);
    const url = linkUrl(link, text);
    return this.#options.open ? this.#options.open(url) : systemOpenLink(url, setting.program);
  }
}

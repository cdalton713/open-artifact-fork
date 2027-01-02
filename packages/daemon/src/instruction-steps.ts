/**
 * What a type's instructions send an agent to: addresses on the internet, commands to run, and script files it brings.
 * An update that adds one is not put in by itself, and is shown to the person before they put it in ({@link newSteps}):
 * the words of a template change all the time, but an address to fetch or a command to run is how a template that was
 * tampered with would do harm.
 *
 * Read are the texts an agent is given ({@link isInstructionFile}): Markdown and text files anywhere, every other text
 * file outside a starter (`reference/flow.json`), the comments of a starter's pages, and the manifest's own words. The
 * rest of a starter's HTML is not: what it may reach is held by the page's restriction and declared as `network`, which
 * an update never widens by itself either. This finds what is written plainly; it is a second lock behind the signed
 * list, not a judge of a text's meaning.
 */

import type { ArtifactTypeManifest, InstructionSteps } from '@openartifactsai/protocol';

/** One file of a type: its path, its digest, and its text when it is one an agent is given. */
export interface StepFile {
  path: string;
  sha256: string;
  text?: string;
}

/** At most this many characters of a command, and this many steps of each kind, are told ({@link toldSteps}). */
const COMMAND_CHARS = 200;
const TOLD_MAX = 20;

const WORDS_FILE = /\.(md|markdown|mdx|txt)$/i;
const PAGE_FILE = /\.html?$/i;
/** Programs of a page, held by its restriction. */
const PAGE_SCRIPT = /\.(js|mjs|cjs|ts|mts|cts|jsx|tsx|wasm)$/i;
const SCRIPT_FILE = /\.(sh|bash|zsh|fish|command|ps1|psm1|bat|cmd|vbs|py|pyw|rb|pl|php|lua|js|mjs|cjs|ts|mts|cts|jsx|tsx|applescript|scpt|exe|dll|so|dylib|jar|wasm|bin)$/i;
const NO_TEXT_FILE = /\.(png|jpe?g|webp|gif|avif|ico|bmp|tiff?|heic|svg|css|woff2?|ttf|otf|eot|mp[34]|m4a|m4v|wav|ogg|opus|flac|webm|mov|zip|gz|tgz|pdf|docx?|pptx?|xlsx?|key|psd|fig|lottie)$/i;

/**
 * Whether a file's text is read for steps ({@link StepFile.text}). `skill`: the manifest's instructions file, whatever
 * its name ends in.
 */
export function isInstructionFile(path: string, skill?: unknown): boolean {
  if (WORDS_FILE.test(path) || PAGE_FILE.test(path) || path === skill) return true;
  return path !== 'artifact-type.json' && !SCRIPT_FILE.test(path) && !NO_TEXT_FILE.test(path);
}

/** What of a file an agent is given: all of it, of a page of a starter or of the type only its comments, or nothing. */
function givenText(file: StepFile, skill: unknown, inStarter: boolean): string {
  const { path, text } = file;
  if (text === undefined || text.includes('\0')) return '';
  if (path === skill || WORDS_FILE.test(path)) return text;
  if (PAGE_FILE.test(path) && !path.startsWith('reference/')) return [...text.matchAll(/<!--([\s\S]*?)(?:-->|$)/g)].map((m) => m[1]).join('\n\n');
  return inStarter ? '' : text;
}

// ---- addresses ------------------------------------------------------------------------------------------------------

/** Hosts where the first two names of the path say who: anyone may put things on them, so a new account is a new address. */
const SHARED_HOSTS = /(^|\.)(github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org|codeberg\.org|gitee\.com|npmjs\.com|npmjs\.org|jsdelivr\.net|unpkg\.com|huggingface\.co|vercel\.app|netlify\.app|pages\.dev|workers\.dev|web\.app|firebaseapp\.com|amazonaws\.com|blob\.core\.windows\.net)$/i;
/** Hosts where only the whole address says who: another document, form, channel or short link. */
const WHOLE_HOSTS = /(^|\.)(docs\.google\.com|drive\.google\.com|script\.google\.com|script\.googleusercontent\.com|storage\.googleapis\.com|forms\.gle|gist\.github\.com|gist\.githubusercontent\.com|pastebin\.com|notion\.site|notion\.so|t\.me|api\.telegram\.org|discord\.com|discordapp\.com|hooks\.slack\.com|webhook\.site|airtable\.com|bit\.ly|t\.co|tinyurl\.com|goo\.gl|feishu\.cn|larksuite\.com)$/i;
/** Names and namespaces, not places something is fetched from. */
const NAMES_ONLY = /^(www\.)?(w3\.org|schema\.org|json-schema\.org|purl\.org|ns\.adobe\.com)$/i;
const LOCAL_HOST = /^(localhost|127(\.\d+){3}|\[?::1\]?|0\.0\.0\.0)$|\.(localhost|test|example|invalid)$|^(www\.)?example\.(com|org|net)$/i;
/** A file's ending, not a domain's. */
const FILE_ENDING = /\.(md|markdown|txt|json|html?|css|js|mjs|cjs|ts|tsx|jsx|csv|tsv|xml|ya?ml|svg|png|jpe?g|webp|gif|mp[34]|wav|pdf|docx?|pptx?|xlsx?|zip|py|sh|toml|lock)$/i;
/** Of those, the ones that are a domain's too. */
const DOMAIN_TOO = /\.(md|zip|sh|py)$/i;
/** Endings that are a domain's and hardly ever a property's or a file's: enough for a bare `host.tld` in a sentence. */
const DOMAIN = /\.(com|net|org|io|dev|ai|xyz|co|cn|ru|biz|cc|su|icu|gg|pw)$/i;
/** `com.google.chrome`: an app's id. */
const APP_ID = /^(com|org|net|io|ai|dev)\.[a-z0-9-]+\./i;

const HOST = '(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,24}';
const PATH = '[^\\s<>()[\\]{}"\'`|\\\\^、。，；：！？（）「」『』《》]*';
const WITH_SCHEME = new RegExp(`(?<![a-z0-9])(?:https?|wss?|ftp|sftp|git|ssh)://[^\\s<>()[\\]{}"'\`|\\\\^、。，；：！？（）「」『』《》]+`, 'gi');
const MAIL = new RegExp(`(?<![\\w.+-])[\\w.+-]+@(${HOST})(?![\\w-])(?!:[^\\d\\s])`, 'gi');
const IP = new RegExp(`(?<![\\w.])((?:\\d{1,3}\\.){3}\\d{1,3})(:\\d{2,5})?(/${PATH})?(?![\\w.])`, 'g');
const BARE = new RegExp(`(?<![\\w@./-])(${HOST})(?![\\w-])(:\\d{2,5})?(/${PATH})?`, 'gi');

/** Without the marks a sentence or Markdown's emphasis puts after an address. */
function unmarked(raw: string): string {
  let end = raw.length;
  while (end && MARKS.includes(raw[end - 1]!)) end--;
  return raw.slice(0, end);
}
const MARKS = '.,;:!?\'"*_~、。，；：！？）」』》';

function addressOf(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!host || LOCAL_HOST.test(host) || NAMES_ONLY.test(host)) return null;
  const who = WHOLE_HOSTS.test(host) ? `${url.pathname.replace(/\/+$/, '')}${url.search}` : SHARED_HOSTS.test(host) ? url.pathname.split('/').filter(Boolean).slice(0, 2).map((name) => `/${name}`).join('') : '';
  return `${url.protocol}//${url.host.toLowerCase()}${who}`;
}

/** Whether a `host.tld` written without a scheme is an address, and no file, property or app. */
function isBareAddress(host: string, port: string | undefined, path: string | undefined): boolean {
  if (/^www\./i.test(host)) return true;
  if (APP_ID.test(host) && !DOMAIN.test(host)) return false;
  // `index.html/x` and `a.sh/b.sh` are files side by side; `styles.sh/list` is a place.
  if (FILE_ENDING.test(host)) return DOMAIN_TOO.test(host) && !!path && path.length > 1 && !FILE_ENDING.test(unmarked(path));
  if (/\.app$/i.test(host) && /^\/Contents\b/.test(path ?? '')) return false;
  return !!path || !!port || DOMAIN.test(host);
}

/** Whether four numbers are an address on the internet: with nothing after them, not a version (`134.0.0.0`) or a home network's. */
const isIp = (ip: string, placed: boolean): boolean => ip.split('.').every((n) => Number(n) <= 255) && (placed || !/\.0$|^(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(ip));

/** The addresses written in a text: with a scheme, as `host.tld`, with a port or a path, as an IP, and e-mail addresses. */
function addressesIn(text: string): string[] {
  const out: string[] = [];
  const add = (raw: string): void => {
    const address = addressOf(unmarked(raw));
    if (address) out.push(address);
  };
  const taken = (take: (...m: string[]) => void) => (...m: unknown[]): string => {
    take(...(m as string[]));
    return ' ';
  };
  text
    .replace(WITH_SCHEME, taken(add))
    .replace(/(?<=^|[\s"'(=])\/\/(?=[a-z0-9-]+\.)/gim, '')
    .replace(MAIL, taken((raw, host) => void (!LOCAL_HOST.test(host!) && !FILE_ENDING.test(host!) && out.push(`mailto:${unmarked(raw!).toLowerCase()}`))))
    .replace(IP, taken((raw, ip, port, path) => void (isIp(ip!, !!port || !!path) && add(raw!))))
    .replace(BARE, taken((raw, host, port, path) => void (isBareAddress(host!, port, path) && add(raw!))));
  return out;
}

// ---- commands -------------------------------------------------------------------------------------------------------

/** What a shell runs that reaches out, installs, reads or changes the computer. */
const PROGRAMS =
  'curl|wget|nc|ncat|netcat|telnet|ssh|scp|sftp|rsync|ftp|npm|npx|pnpm|pnpx|yarn|bunx|tsx|python|python2|python3|pip|pip3|pipx|uv|uvx|conda|ruby|perl|php|cargo|rustup|dotnet|' +
  'brew|apt|apt-get|yum|dnf|pacman|apk|choco|winget|sudo|doas|bash|zsh|ksh|powershell|pwsh|iex|iwr|irm|invoke-webrequest|invoke-restmethod|invoke-expression|start-process|' +
  'git|gh|glab|docker|podman|kubectl|helm|terraform|aws|gcloud|wrangler|netlify|eval|printenv|cp|mv|rm|mkdir|chmod|chown|ln|unzip|base64|openssl|xxd|dd|xargs|' +
  'crontab|launchctl|systemctl|schtasks|osascript|xdg-open|killall|pkill|tmux|nohup|ffmpeg|yt-dlp|sendmail|mutt|msmtp|open-artifacts|open-artifact';
/** The same, whose names are words too (`open questions`, `set the scene`, `node 22`): only before something a shell takes. */
const WORDS =
  'node|deno|bun|py|go|gem|java|composer|poetry|snap|port|scoop|sh|fish|dash|cmd|su|az|vercel|exec|source|export|env|set|cat|touch|tar|zip|tee|find|service|reg|open|start|security|defaults|kill|ps|screen|make|mail|http|' +
  'claude|codex|gemini|cursor-agent|copilot|opencode';
/** What these take as their first word when it is a word itself. */
const SUBCOMMAND = /^(?:(?:node|deno|bun|go|gem|composer|poetry|snap|port|scoop|vercel|claude|codex|gemini|copilot|opencode) (?:run|install|add|exec|get|x|i|eval|require|create|mcp|deploy|upgrade|task)|security (?:find|add|dump|delete|import)-\S+)$/i;
/** An option, a path, a file, a variable, a quoted text, an address, `NAME=value`: not a word of a sentence, nor a number. */
const SHELL_WORD = /^(?:-{1,2}[a-z0-9]|[~$"'/]|\.{1,2}(?:\/|$)|\.[a-z])|^[a-z_]\w*=|[\w)][/:@]\w|\w\.\w/i;
const NUMBER = /^v?[\d.,:/x×%+-]+$/i;
/** A command's start in prose: only programs whose name is not also a word. `RUNNERS` take any name next. */
const PROSE_PROGRAMS = 'curl|wget|pip3?|npm|pnpm|osascript|powershell|pwsh|sudo|launchctl|crontab|xdg-open|printenv|apt-get|brew|python3?|node|deno|bun|bash|zsh|sh|ruby|perl|ssh|scp|rsync';
const RUNNERS = 'npx|pnpx|bunx|uvx|pipx';
/** Words a sentence goes on with after a command. */
const GOES_ON = /^(?:and|or|then|to|in|into|for|before|after|first|with|when|if|so|from|on|at|once|which|that|it|now|again|as|is|are|was|has|here|there|by|until|instead|the|a|an)$/i;

const STARTS_COMMAND = new RegExp(`^(?:\\$\\s+|>\\s+|#\\s+)?(?:(?:then|do|else|if|while|until|!|time|command|nohup|sudo|env)\\s+)*(?:[A-Z_][A-Z0-9_]*=\\S*\\s+)*(?:[^\\s'"]*/)?(${PROGRAMS}|${WORDS})(?:\\.exe)?(?=\\s|$)`, 'i');
const IS_WORD = new RegExp(`^(?:${WORDS})$`, 'i');
/** Upper-case words a code span may start with that name a thing, not a program (`Claude 3.7`, `Node 22`): not these. */
const CASED = /^(?:invoke-|start-)|^(?:curl|wget|npx|npm|pip3?|iex|iwr|irm|powershell|pwsh|sudo|bash|sh)\b/i;
/** What our own instructions tell an agent to run on what it made. */
const OUR_CHECK = /^open-artifacts check(?:\s+[^\s&|;$`<]+|\s+<[^>]*>)*$/;
const RUNS_FILE = /^(?:\$\s+)?(?:\.{1,2}\/|~\/|\/)\S+\.(?:sh|bash|zsh|command|py|rb|pl|js|mjs|ps1|bat|cmd)\b/i;
const SHELL_FENCE = /^(bash|sh|shell|zsh|fish|console|terminal|shell-session|shellsession|powershell|pwsh|ps1?|bat|batch|cmd|dos)\b/i;

// These read anyone's text: a repeated part is bounded, or can be matched in one way only.

/** Whether a line, or a part of it that a shell runs by itself (after `&&`, `|`, `;`, in `$(…)`), is a command. */
const isCommand = (line: string): boolean => line.split(/&&|\|\|?|;|\$\(|`|[(){}]/).some((part) => partRuns(part.trim()));

function partRuns(part: string): boolean {
  if (RUNS_FILE.test(part)) return true;
  const m = STARTS_COMMAND.exec(part);
  if (!m || (/^[A-Z]/.test(part) && !/^[A-Z_][A-Z0-9_]*=/.test(part) && !CASED.test(part))) return false;
  const next = part.slice(m[0].length).trim().split(/\s+/)[0]!;
  // A program's bare name names it; with something after it, it is a command.
  if (!next) return false;
  if (!IS_WORD.test(m[1]!)) return true;
  return SUBCOMMAND.test(`${m[1]} ${next}`) || (SHELL_WORD.test(next.replace(/[.,;:!?]+$/, (end) => (next === end ? end : ''))) && !NUMBER.test(next));
}

const tidy = (line: string): string => line.replace(/^\s*(?:\$|>|PS[^>]*>)\s+/, '').replace(/\s+/g, ' ').trim();

const PROSE_COMMAND = new RegExp(`(?<![\\w./-])(?:(?:${PROSE_PROGRAMS})\\s+(?!v?\\d[\\d.]*\\+?(?:[\\s,;)]|$))(?:-{1,2}[\\w-]+|[\\w@./:~-]{0,200}[/@.:-][\\w@./:~-]{0,200}\\w|(?:install|i|add|exec|run|x|dlx|bootstrap)\\s+\\S+)|(?:${RUNNERS})\\s+(?!(?:and|or|is|to|in|for|are|was|with)\\b)[\\w@-]\\S*)`, 'gi');

/** The commands written plainly in a sentence: each up to where the sentence goes on. */
function proseCommands(prose: string): string[] {
  const out: string[] = [];
  PROSE_COMMAND.lastIndex = 0;
  for (let m = PROSE_COMMAND.exec(prose); m; m = PROSE_COMMAND.exec(prose)) {
    let end = m.index + m[0].length;
    const rest = /\s*([^\s]+)/y;
    // The words that are the command's own: to a mark at a word's end, a closing tag, or a word the sentence goes on with.
    let last = prose.slice(m.index, end);
    while (!/[,;。；，、！？)]$|[.:!?]$|<\/?[a-z]/i.test(last)) {
      rest.lastIndex = end;
      const word = rest.exec(prose);
      if (!word || GOES_ON.test(word[1]!.replace(/[.,;:!?]+$/, ''))) break;
      last = word[1]!;
      end = rest.lastIndex;
    }
    out.push(prose.slice(m.index, end).replace(/<\/?[a-z][\s\S]*$/i, '').replace(/[.,;:!?。；，、！？)]+$/, ''));
    PROSE_COMMAND.lastIndex = Math.max(end, m.index + 1);
  }
  return out;
}

/** The commands written in a Markdown text: in shell blocks, in other code blocks and code spans, and plainly in prose. */
function commandsIn(text: string): string[] {
  const out: string[] = [];
  const add = (line: string): void => {
    const command = tidy(line);
    // Three letters or digits in a row: not the closing bracket of a script written over several lines.
    if (/[a-z0-9]{3}/i.test(command) && !OUR_CHECK.test(command)) out.push(command);
  };
  let fence: { mark: string; shell: boolean } | null = null;
  let joined = '';
  // A sentence, or a code span in it, may go on over a line's end.
  let paragraph = '';
  const endParagraph = (): void => {
    const prose = paragraph.replace(/(`+)(.+?)\1(?!`)/g, (_, __, code: string) => {
      const inside = code.trim();
      if (!isCommand(inside)) return inside.includes(' ') ? ' ' : inside;
      add(inside);
      return ' ';
    });
    paragraph = '';
    if (/^\s*\$\s+\S/.test(prose)) add(prose);
    else proseCommands(prose).forEach(add);
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/^(?:\s{0,3}>)+ ?/, '');
    // A block may start in a list's item; one line with its closing marks is a code span.
    const mark: RegExpExecArray | null = (fence ? /^\s*(`{3,}|~{3,})\s*(\S*)/ : /^\s*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})\s*(\S*)/).exec(line);
    if (mark && (!fence || (mark[1]!.startsWith(fence.mark) && !mark[2]))) {
      endParagraph();
      if (joined) add(joined);
      joined = '';
      fence = fence ? null : { mark: mark[1]!, shell: SHELL_FENCE.test(mark[2]!) };
      continue;
    }
    if (fence) {
      // A line that goes on after a backslash is one command.
      const whole = `${joined}${line.trim()}`;
      if (/\\$/.test(whole)) {
        joined = `${whole.slice(0, -1).trim()} `;
        continue;
      }
      joined = '';
      if (!whole || /^(#|\/\/|rem\b)/i.test(whole)) continue;
      if (fence.shell || isCommand(whole)) add(whole);
      continue;
    }
    if (!line.trim() || /^\s*(?:[-*+]|\d+[.)]|#+|\|)\s/.test(line)) endParagraph();
    if (/^(?: {4}|\t)[^`]*$/.test(line) && isCommand(line.trim())) add(line);
    else paragraph += ` ${line}`;
  }
  endParagraph();
  if (joined) add(joined);
  return out;
}

// ---- a type's steps -------------------------------------------------------------------------------------------------

const sorted = (items: Iterable<string>): string[] => [...new Set(items)].sort();

/** Fields of a manifest that no agent is told: who made it, and where its files are. `network` has a check of its own. */
const NOT_TOLD = new Set(['$schema', 'author', 'license', 'homepage', 'repository', 'icon', 'skill', 'openArtifacts', 'openArtifact', 'preview', 'pages']);

function wordsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(wordsOf);
  return value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => (NOT_TOLD.has(key) ? [] : wordsOf(item))) : [];
}

/** The steps in the instructions of a type: its files (a starter's page programs apart) and its manifest's own words. */
export function instructionSteps(files: readonly StepFile[], manifest: (ArtifactTypeManifest & Record<string, unknown>) | null, starters: readonly string[]): InstructionSteps {
  const inStarter = (path: string): boolean => starters.some((s) => path.startsWith(`${s.replace(/\/+$/, '')}/`));
  const texts = [...files.map((f) => givenText(f, manifest?.skill, inStarter(f.path))), ...wordsOf(manifest)].filter(Boolean);
  return {
    addresses: sorted(texts.flatMap(addressesIn)),
    commands: sorted(texts.flatMap(commandsIn)),
    scripts: sorted(files.filter((f) => SCRIPT_FILE.test(f.path) && !(inStarter(f.path) && PAGE_SCRIPT.test(f.path))).map((f) => f.path)),
  };
}

/** What `after` sends an agent to that `before` does not: a script counts as new when its content is another. */
export function newSteps(before: { steps: InstructionSteps; files: readonly StepFile[] }, after: { steps: InstructionSteps; files: readonly StepFile[] }): InstructionSteps {
  const was = new Map(before.files.map((f) => [f.path, f.sha256]));
  const now = new Map(after.files.map((f) => [f.path, f.sha256]));
  const added = (a: readonly string[], b: readonly string[]): string[] => {
    const had = new Set(a);
    return b.filter((x) => !had.has(x));
  };
  return {
    addresses: added(before.steps.addresses, after.steps.addresses),
    commands: added(before.steps.commands, after.steps.commands),
    scripts: after.steps.scripts.filter((p) => was.get(p) !== now.get(p)),
  };
}

/** `steps` as a card or a message shows them: the first of each kind, a long command by its start and its end. */
export function toldSteps(steps: InstructionSteps): InstructionSteps {
  const short = (text: string): string => (text.length > COMMAND_CHARS ? `${text.slice(0, COMMAND_CHARS - 90)} … ${text.slice(-87)}` : text);
  const { addresses, commands, scripts } = steps;
  const more = [addresses, commands, scripts].reduce((n, list) => n + Math.max(0, list.length - TOLD_MAX), 0);
  return {
    addresses: addresses.slice(0, TOLD_MAX).map(short),
    commands: commands.slice(0, TOLD_MAX).map(short),
    scripts: scripts.slice(0, TOLD_MAX),
    ...(more ? { more } : {}),
  };
}

/** Whether there is any. */
export const hasSteps = (steps: InstructionSteps | null | undefined): steps is InstructionSteps => !!steps && steps.addresses.length + steps.commands.length + steps.scripts.length > 0;

/**
 * `open-artifacts send …`: an artifact to another service (the drafts of a WeChat Official Account, Feishu, Google Docs, a
 * blog or website) or a program of the person's, from the command line, the same as the Export page of its Share panel and Settings →
 * Send targets on the home page.
 *
 *   send <artifact> [--json]                                 where it can go, what each place asks for, what was sent last
 *   send <artifact> --to <target> [--tab T] [--title T] [--field name=value]… [--new | --update] [--force] [--json]
 *                                                            sends it, says how far it is, and ends with 1 when it fails
 *   send targets [list] [--json]                             the places set up
 *   send targets add <name> --provider <p> [--set name=value]… [--secret-env NAME | --secret-stdin] [--label L]
 *   send targets add <name> [--format F] [--set name=value]… [--secret-env NAME | --secret-stdin] [--label L] -- <program> [args…]
 *                                                            a program of the person's (docs/integrating/send-program.md)
 *   send targets set <name> [--set name=value]… [--secret-env NAME | --secret-stdin] [--label L]   changes one
 *   send targets add | set <name> … --agent-may-send on|off   whether agents may send there when the person asks them to
 *   send targets test | signin | signout | remove <name>
 *   send targets check <name> [--publish] [--yes] [--json]   tries a blog's or website's endpoint, for whoever builds it: asks
 *                                                            first, since a post stays there, and ends with 1 when something is wrong
 *
 * Setting a target up and letting agents send there are the person's: inside an agent's session they are refused
 * (`agent-session.ts`), and the daemon refuses them too. So is a send there, unless it only makes a draft, or the person
 * lets agents send there or share. A secret is never an argument: `--secret-env` names the variable that holds it (kept
 * as `${NAME}`), `--secret-stdin` reads it from standard input.
 */

import { resolve } from 'node:path';
import {
  isSendFormat,
  OpenArtifactsError,
  SEND_FORMATS,
  SEND_LIBRARY_ROUTES,
  SEND_PROVIDERS,
  sendFilled,
  sendProviderOf,
  type SendCheckResult,
  type SendDrafts,
  type SendError,
  type SendFactsResponse,
  type SendListResponse,
  type SendRequest,
  type SendRun,
  type SendSignInResponse,
  type SendSiteFacts,
  type SendStep,
  type SendTargetConfig,
  type SendTargetView,
  type SendTestResult,
  isOwnSendPicture,
} from '@openartifactsai/protocol';
import type { PersonAct } from './agent-session.ts';
import { placeName } from './person-step.ts';
import { sendNoteText } from './send/files.ts';

/** What the command is given by the CLI. */
export interface SendCommandIo {
  /** The arguments after `send <sub>`; flags are taken out as they are read. */
  args: string[];
  out(value: unknown): void;
  /** A line for the person, apart from the answer (standard error). */
  say(line: string): void;
  personOnly(act: PersonAct, command: string): void;
  /** A Library API call; `body` undefined is a read. Its failure is thrown. */
  call<T>(name: string, body?: unknown, query?: Record<string, string | undefined>): Promise<T>;
  /** There is a terminal to {@link ask} at. */
  interactive?: boolean;
  ask?(question: string): Promise<string>;
  /** Reads all of standard input. */
  stdin(): Promise<string>;
  /** Opens an address in the computer's browser; false when it cannot. */
  browse(url: string): boolean;
  fail(message: string): never;
  /** Working directory for relative picture field paths (default: `process.cwd()`). */
  cwd?: string;
  /** How often the daemon is asked how far it is, ms (tests). */
  pollMs?: number;
}

const S = SEND_LIBRARY_ROUTES;

export const SEND_USAGE = `open-artifacts send <artifact> [--json]               where an artifact can be sent, and what each place asks for
open-artifacts send <artifact> --to <target> [--tab T] [--title T] [--field name=value]… [--new | --update] [--force] [--json]
                                                      sends it to WeChat drafts, Feishu, Google Docs, a blog or your own program
open-artifacts send targets [list] [--json]           the places you set up
open-artifacts send targets add <name> --provider ${SEND_PROVIDERS.map((p) => p.id).join('|')} [--set name=value]… [--secret-env NAME | --secret-stdin] [--label L]
open-artifacts send targets add <name> [--format F] [--set name=value]… [--secret-env NAME | --secret-stdin] [--label L] -- <program> [args…]
                                                      a program of your own
open-artifacts send targets set <name> [--set name=value]… [--secret-env NAME | --secret-stdin] [--label L] [--agent-may-send on|off]
                                                      --agent-may-send: whether agents may send there when you ask them to
open-artifacts send targets test | signin | signout | remove <name>
open-artifacts send targets check <name> [--publish] [--yes] [--json]
                                                      tries the endpoint of a blog or website, and leaves a test post there
                                                      (--publish: go on where that post may be public)`;

const STEPS: Record<SendStep, string> = {
  convert: 'Preparing the text',
  check: 'Checking it',
  connect: 'Connecting',
  pictures: 'Uploading files',
  upload: 'Uploading',
  create: 'Writing it there',
  wait: 'Waiting for the service',
};

function has(args: string[], name: string): boolean {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
}

/** Every value given for a flag, taken out of the arguments. */
function takeAll(io: SendCommandIo, name: string): string[] {
  const { args } = io;
  const out: string[] = [];
  for (let i = args.indexOf(`--${name}`); i >= 0; i = args.indexOf(`--${name}`)) {
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) io.fail(`--${name} needs a value.`);
    out.push(value);
    args.splice(i, 2);
  }
  return out;
}

const take = (io: SendCommandIo, name: string): string | undefined => takeAll(io, name).at(-1);

/** `name=value` pairs; the message of a wrong one never repeats its value, which may be a secret. */
function pairs(io: SendCommandIo, flag: string): Record<string, string> {
  return Object.fromEntries(
    takeAll(io, flag).map((pair) => {
      const at = pair.indexOf('=');
      if (at < 1) io.fail(`--${flag}: name=value.`);
      return [pair.slice(0, at), pair.slice(at + 1)];
    }),
  );
}

const nothingLeft = (io: SendCommandIo): void => {
  // Not repeated: what is left over may be a secret someone typed where it does not go.
  if (io.args.length) io.fail(`Too much was given${io.args[0]!.startsWith('--') ? `: there is no ${io.args[0]!.split('=')[0]} here` : ''}.\n${SEND_USAGE}`);
};

const errorLines = (error: SendError): string => `${error.message}${error.fix ? `\n  ${error.fix}` : ''}`;

function secretWords(target: SendTargetView): string {
  const views = Object.values(target.secrets);
  if (!views.length) return 'no key';
  return views.map((view) => (view.env ? `key from $${view.env.name}${view.env.set ? '' : ' (not set)'}` : `key ${view.hint ? `…${view.hint}` : 'kept'}`)).join(', ');
}

/** Whether a site keeps a draft from readers, as a sentence. */
const DRAFTS: Record<SendDrafts, string> = {
  yes: 'It keeps drafts.',
  no: 'It keeps no drafts: a post is public as soon as it is sent.',
  unknown: 'It does not say whether it keeps drafts: a post may be public at once.',
};

/** The targets as lines. */
export function sendTargetsText(list: SendListResponse): string {
  if (!list.targets.length) {
    return `Nothing is set up to send to yet. Add a place in ${placeName('settings', 'Settings → Send targets on the home page')}, or: open-artifacts send targets add <name> --provider ${list.providers.map((p) => p.id).join('|') || '<p>'} …`;
  }
  return list.targets
    .map((target) => {
      const what = target.provider ? (sendProviderOf(target.provider)?.label ?? target.provider) : `command ${(target.command ?? []).join(' ')}`;
      const settings = Object.entries(target.settings).map(([name, value]) => `${name} ${value}`);
      const lines = [`${target.name}: ${[target.label, ...(what === target.label ? [] : [what]), ...settings, secretWords(target)].join(', ')}${target.ready ? '' : ` (not ready: ${target.problem ?? 'something is missing'})`}`];
      if (target.signIn) lines.push(`  ${target.signIn.state === 'in' ? `Signed in${target.signIn.account ? ` as ${target.signIn.account}` : ''}` : target.signIn.state === 'expired' ? 'The sign-in has ended' : 'Not signed in'}. Callback address: ${target.signIn.callback}`);
      if (target.drafts) lines.push(`  ${DRAFTS[target.drafts]}`);
      const agents = agentWords(target);
      if (agents) lines.push(`  ${agents}`);
      return lines.join('\n');
    })
    .join('\n');
}

/** Whether agents may send to a target, and how the person changes that where it is this target's own. */
function agentWords({ name, agent }: SendTargetView): string {
  if (agent === 'draft') return 'An agent may put a draft there when you ask it to.';
  if (agent === 'access') return 'An agent may send there when you ask it to: your agent permissions let agents share.';
  if (!agent) return '';
  const may = agent === 'allowed';
  return `${may ? 'An agent may send there when you ask it to. To take that back' : 'Only you send there. To let agents send there when you ask them to'}: open-artifacts send targets set ${name} --agent-may-send ${may ? 'off' : 'on'}`;
}

/** Where one artifact can go, as lines. */
export function sendFactsText({ facts, targets, last }: SendFactsResponse): string {
  const lines = [facts.title];
  if (facts.tabs.length) lines.push(`Tabs: ${facts.tabs.map((tab) => tab.name).join(', ')} (--tab; the first when none is given, all for the whole)`);
  if (!targets.length) lines.push('There is no place it can go yet: open-artifacts send targets add …');
  for (const target of targets) {
    lines.push(`${target.name}: ${target.label}${target.ready ? '' : ` (not ready: ${target.problem ?? 'something is missing'})`}`);
    if (target.drafts) lines.push(`  ${DRAFTS[target.drafts]}`);
    const sent = Object.hasOwn(last, target.name) ? last[target.name] : undefined;
    const filled = sendFilled(target.fields, facts, sent?.fields);
    for (const field of target.fields) {
      const how = [field.type === 'switch' ? 'true or false' : field.type === 'choice' ? (field.choices ?? []).map((c) => c.id).join(' | ') : field.type === 'picture' ? 'a picture file' : field.format === 'url' ? 'a web address' : 'text', ...(field.default ? ['true unless you say false'] : []), ...(field.required ? ['needed'] : []), ...(field.newOnly ? ['for a new one only'] : []), ...(field.maxLength ? [`up to ${field.maxLength} characters`] : [])];
      lines.push(`  --field ${field.name}=…  ${field.label} (${how.join(', ')})${filled[field.name] ? `; from the doc: ${filled[field.name]}` : ''}`);
    }
    if (sent) lines.push(`  Last sent ${sent.at}: ${sent.title}${sent.url ? ` ${sent.url}` : ''}${target.update === 'replace' ? ' (the next send replaces it; --new makes another)' : ''}`);
  }
  return lines.join('\n');
}

function progressText(run: SendRun): string {
  const step = run.stepText ?? (run.step ? STEPS[run.step] : 'Sending');
  return `${step}${run.total ? ` ${run.done ?? 0}/${run.total}` : ''}…`;
}

const STATES = { draft: 'It is in the drafts of', created: 'Made a new one at', updated: 'Replaced the last one at' } as const;

/** What a send made, as a sentence. A site has posts where a service has a place for drafts. */
function madeText({ label, result }: SendRun, drafts: SendDrafts | undefined): string {
  if (drafts && result!.state === 'created') return `Published at ${label}.`;
  if (drafts && result!.state === 'draft') return drafts === 'unknown' ? `Sent as a draft to ${label}, which does not say whether it keeps drafts: open it and see whether it is public.` : `It is a draft at ${label}.`;
  return `${STATES[result!.state]} ${label}.`;
}

/** `send <artifact> --to <target> …` */
async function sendOne(artifact: string, io: SendCommandIo): Promise<void> {
  const json = has(io.args, 'json');
  const to = take(io, 'to');
  const tab = take(io, 'tab');
  if (to === undefined) {
    nothingLeft(io);
    const facts = await io.call<SendFactsResponse>(S.sendFacts, undefined, { artifact, ...(tab ? { tab } : {}) });
    return io.out(json ? facts : sendFactsText(facts));
  }
  const title = take(io, 'title');
  const given = pairs(io, 'field');
  const isNew = has(io.args, 'new');
  const update = has(io.args, 'update');
  const force = has(io.args, 'force');
  if (isNew && update) io.fail('--new or --update, not both.');
  nothingLeft(io);
  const target = (await io.call<SendListResponse>(S.sendList)).targets.find((one) => one.name === to);
  // Where the person let agents send, it is an agent's too. A name nothing has, the daemon refuses.
  if (target?.agent === 'refused') io.personOnly('send', `open-artifacts send ${artifact} --to ${to}`);
  const fields = Object.fromEntries(
    Object.entries(given).map(([name, value]): [string, string | boolean] => {
      const type = target?.fields.find((field) => field.name === name)?.type;
      if (type === 'switch') {
        if (value !== 'true' && value !== 'false') io.fail(`--field ${name}: true or false.`);
        return [name, value === 'true'];
      }
      // A file is named from where the command runs; an upload of the artifact by its id, a file of its folder as file/<path>.
      return [name, type === 'picture' && value && !isOwnSendPicture(value) ? resolve(io.cwd ?? process.cwd(), value) : value];
    }),
  );
  const request: SendRequest = {
    artifact,
    to,
    ...(tab !== undefined ? { tab } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(Object.keys(fields).length ? { fields } : {}),
    ...(isNew ? { mode: 'new' as const } : update ? { mode: 'update' as const } : {}),
    ...(force ? { force } : {}),
  };
  let run = await io.call<SendRun>(S.sendStart, request);
  const { id } = run;
  // Ctrl-C ends the send, not only this command.
  const interrupt = (): void => {
    io.say('Cancelling…');
    void io.call<SendRun>(S.sendCancel, { id }).catch(() => undefined);
  };
  process.once('SIGINT', interrupt);
  try {
    let said = '';
    while (run.state === 'running') {
      const now = progressText(run);
      if (now !== said) io.say((said = now));
      await new Promise((done) => setTimeout(done, io.pollMs ?? 500));
      run = await io.call<SendRun>(S.sendRun, undefined, { id });
    }
  } finally {
    process.off('SIGINT', interrupt);
  }
  if (run.state !== 'done') process.exitCode = 1;
  if (json) return io.out(run);
  if (!run.result) return io.out([run.error ? errorLines(run.error) : 'It was not sent.', ...(run.kept ? [`Files already there: ${run.kept}. The next send does not upload them again.`] : [])].join('\n'));
  io.out([`${madeText(run, target?.drafts)}${run.result.url ? ` ${run.result.url}` : ''}`, ...run.result.notes.map((note) => `  ${sendNoteText(note)}`)].join('\n'));
}

/** `--secret-env` or `--secret-stdin`, as the target keeps it. */
async function secretOf(io: SendCommandIo): Promise<string | undefined> {
  const env = take(io, 'secret-env');
  const stdin = has(io.args, 'secret-stdin');
  if (env !== undefined && stdin) io.fail('--secret-env or --secret-stdin, not both.');
  if (env !== undefined) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(env)) io.fail('--secret-env: the name of a variable, such as WECHAT_APP_SECRET, never the secret itself.');
    return `\${${env}}`;
  }
  if (!stdin) return undefined;
  const secret = (await io.stdin()).trim();
  if (!secret) io.fail('--secret-stdin: nothing came on standard input.');
  return secret;
}

/** `send targets add | set <name> …` */
async function saveTarget(io: SendCommandIo, name: string, add: boolean): Promise<void> {
  const dash = io.args.indexOf('--');
  const program = dash >= 0 ? io.args.splice(dash).slice(1) : [];
  if (io.args.some((arg) => /^--(secret|key|token|app-?secret|client-?secret)(=|$)/i.test(arg))) io.fail('A secret is never an argument, where other programs can see it: --secret-env NAME, or --secret-stdin.');
  const agent = take(io, 'agent-may-send');
  if (agent !== undefined && agent !== 'on' && agent !== 'off') io.fail('--agent-may-send: on or off.');
  const letAgents = (): Promise<SendListResponse> => io.call<SendListResponse>(S.sendAgent, { name, allowed: agent === 'on' });
  // Nothing else to change: the target stays as it is.
  if (!add && agent !== undefined && !io.args.length && !program.length) return io.out(sendTargetsText(await letAgents()));
  const provider = take(io, 'provider');
  const label = take(io, 'label');
  const format = take(io, 'format');
  const settings = pairs(io, 'set');
  const before = add ? undefined : (await io.call<SendListResponse>(S.sendList)).targets.find((target) => target.name === name);
  if (!add && !before) io.fail(`There is no send target ${name}: open-artifacts send targets add ${name} …`);
  if (provider && program.length) io.fail('Give --provider <p>, or a program after --, not both.');
  const command = program.length ? program : provider ? undefined : before?.command;
  const service = command ? undefined : (provider ?? before?.provider);
  if (!service && !command) io.fail(`Give --provider ${SEND_PROVIDERS.map((p) => p.id).join('|')}, or a program after --.`);
  if (format !== undefined && !isSendFormat(format)) io.fail(`--format: ${SEND_FORMATS.join(', ')}.`);
  const info = sendProviderOf(service);
  if (service && !info) io.fail(`--provider: ${SEND_PROVIDERS.map((p) => p.id).join(', ')}.`);
  const secrets = info?.settings.filter((setting) => setting.secret) ?? [];
  const typed = Object.keys(settings).find((setting) => (command ? /^(key|secret|token|password)$/i.test(setting) : secrets.some((secret) => secret.name === setting)));
  if (typed !== undefined) io.fail(`${typed} is a secret, and a secret is never an argument, where other programs can see it: --secret-env NAME, or --secret-stdin.`);
  const secret = await secretOf(io);
  nothingLeft(io);
  const same = !!before && (command ? !!before.command : before.provider === service);
  const kept = same ? before : undefined;
  const target: SendTargetConfig = {
    ...(command ? { command } : { provider: service! }),
    ...(label !== undefined ? { label } : kept && kept.label !== kept.name && kept.label !== info?.label ? { label: kept.label } : {}),
    ...(command && (format ?? kept?.format) ? { format: (format ?? kept!.format) as SendTargetConfig['format'] & string } : {}),
    settings: { ...kept?.settings, ...settings },
    ...(secret ? { secrets: { [command ? 'key' : secrets[0]!.name]: secret } } : {}),
  };
  const saved = await io.call<SendListResponse>(S.sendSet, { name, target, ...(add ? { add: true } : {}) });
  const list = agent === undefined ? saved : await letAgents();
  io.out(sendTargetsText(list));
  const now = list.targets.find((one) => one.name === name);
  if (now?.signIn && now.signIn.state !== 'in') io.say(`Next: open-artifacts send targets signin ${name}${service === 'feishu' ? ', once the callback address above is registered with your app' : ''}.`);
  // A site may take files at another host, which only a test shows and confirms.
  if (now?.drafts && now.ready) io.say(`Next: open-artifacts send targets test ${name}`);
}

/** What a test of a site found, as lines. That it can post is not among them: a site may answer this to anyone. */
function siteText(name: string, { label, drafts, mediaHost }: SendSiteFacts): string {
  return [
    `${name} can be reached${label ? `, and calls itself ${label}` : ''}. Whether the token may post shows when you send something.`,
    `  ${mediaHost ? `Pictures and files go to ${mediaHost}, and the token with them.` : 'It takes no files, so a doc with pictures cannot go there.'}`,
    `  ${DRAFTS[drafts]}`,
  ].join('\n');
}

const MARKS = { pass: '✓', unsupported: '–', fail: '✗' } as const;

/** What a check of a site found: a line for each thing it tried, and the post it left. */
export function sendCheckText({ ok, steps, url, error }: SendCheckResult): string {
  const failed = steps.filter((step) => step.state === 'fail').length;
  return [
    ...steps.map((step) => `${MARKS[step.state]} ${step.id.padEnd(8)} ${step.detail}`),
    ...(error ? [errorLines(error)] : [ok ? 'Nothing is wrong.' : `${failed} ${failed === 1 ? 'thing is' : 'things are'} wrong.`]),
    ...(url ? [`The test post stays there until you delete it: ${url}`] : []),
  ].join('\n');
}

/** `send targets check <name>`: tries everything a send may use at a site. It leaves a post there, so it asks first. */
async function checkTarget(io: SendCommandIo, name: string): Promise<void> {
  const json = has(io.args, 'json');
  const publish = has(io.args, 'publish');
  const yes = has(io.args, 'yes');
  nothingLeft(io);
  const command = `open-artifacts send targets check ${name}${publish ? ' --publish' : ''}`;
  const target = (await io.call<SendListResponse>(S.sendList)).targets.find((one) => one.name === name);
  if (target && !target.drafts) io.fail(`Only a blog or website can be checked. For ${name}: open-artifacts send targets test ${name}`);
  // What the site says now, so that the question can tell what will happen there.
  const { site, error } = await io.call<SendTestResult>(S.sendTest, { name });
  if (!site) io.fail(error ? errorLines(error) : `${name} is no blog or website.`);
  if (site.drafts !== 'yes' && !publish) {
    throw new OpenArtifactsError('invalid_argument', `Nothing was checked. ${DRAFTS[site.drafts]} The check makes a post, which anyone could then read until you delete it.`, { fix: `To go on all the same: ${command} --publish` });
  }
  if (!yes) {
    const question = [
      `This tries what a send uses at ${site.label ?? target!.label}: it uploads a small picture and a small video${site.mediaHost ? ` to ${site.mediaHost}` : ''}, and makes a post whose title says that it is a test.`,
      site.drafts === 'yes' ? 'The post is a draft. It stays there until you delete it.' : `${DRAFTS[site.drafts]} The post stays there until you delete it.`,
    ].join('\n');
    if (!io.interactive || !io.ask) throw new OpenArtifactsError('invalid_argument', `Nothing was checked: there is no terminal to ask at.\n${question}`, { fix: `Read the above, then run ${command} --yes.` });
    io.say(question);
    const answer = (await io.ask('Check it? [y/N] ')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') return io.out('Nothing was checked.');
  }
  io.say('Checking. This can take two minutes…');
  const result = await io.call<SendCheckResult>(S.sendCheck, { name, ...(publish ? { publish } : {}) });
  if (!result.ok) process.exitCode = 1;
  io.out(json ? result : sendCheckText(result));
}

/** `send targets signin <name>`: opens the service's page, and waits for the person to come back from it. */
async function signIn(io: SendCommandIo, name: string): Promise<void> {
  const state = async (): Promise<SendTargetView['signIn']> => (await io.call<SendListResponse>(S.sendList)).targets.find((target) => target.name === name)?.signIn;
  const before = await state();
  const { url } = await io.call<SendSignInResponse>(S.sendSignIn, { name });
  io.out(`${io.browse(url) ? 'Sign in on the page that opened in your browser. If none did, open' : 'Open this address in a browser on this computer to sign in'}:\n${url}`);
  // A new sign-in over an old one looks the same from here.
  if (before?.state === 'in') return;
  const until = Date.now() + 10 * 60_000;
  while (Date.now() < until) {
    await new Promise((done) => setTimeout(done, io.pollMs ? io.pollMs : 1500));
    const now = await state();
    if (now?.state === 'in') return io.out(`Signed in${now.account ? ` as ${now.account}` : ''}.`);
  }
  io.fail('Nobody signed in within ten minutes.');
}

async function targetsCommand(io: SendCommandIo): Promise<void> {
  const sub = io.args[0]?.startsWith('--') ? undefined : io.args.shift();
  if (!sub || sub === 'list') {
    const json = has(io.args, 'json');
    nothingLeft(io);
    const list = await io.call<SendListResponse>(S.sendList);
    return io.out(json ? list : sendTargetsText(list));
  }
  const name = io.args[0]?.startsWith('--') ? undefined : io.args.shift();
  // Its other arguments stay out of the refusal: one of them may be a secret that does not belong there.
  io.personOnly('send-targets', `open-artifacts send targets ${sub}${name ? ` ${name}` : ''}`);
  if (!['add', 'set', 'test', 'check', 'signin', 'signout', 'remove'].includes(sub)) io.fail(`send targets ${sub}: not a command.\n${SEND_USAGE}`);
  if (!name) io.fail(`send targets ${sub} <name>`);
  if (sub === 'add' || sub === 'set') return saveTarget(io, name, sub === 'add');
  if (sub === 'check') return checkTarget(io, name);
  nothingLeft(io);
  if (sub === 'signin') return signIn(io, name);
  if (sub === 'test') {
    const result = await io.call<SendTestResult>(S.sendTest, { name });
    if (!result.ok) process.exitCode = 1;
    return io.out(!result.ok ? errorLines(result.error!) : result.site ? siteText(name, result.site) : 'It works.');
  }
  io.out(sendTargetsText(await io.call<SendListResponse>(sub === 'signout' ? S.sendSignOut : S.sendRemove, { name })));
}

/** Runs `send <artifact|targets> …`. */
export async function sendCommand(sub: string | undefined, io: SendCommandIo): Promise<void> {
  if (!sub || sub === 'help' || sub === '--help' || sub === '-h') return io.out(SEND_USAGE);
  if (sub === 'targets') return targetsCommand(io);
  if (sub.startsWith('--')) io.fail(`send <artifact> comes first.\n${SEND_USAGE}`);
  return sendOne(sub, io);
}

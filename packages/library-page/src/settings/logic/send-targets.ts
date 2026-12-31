/**
 * Settings → Send targets without the DOM: how a target stands, the add-a-target steps' draft with what is wrong with
 * it, the `send.*` calls the section makes with their bodies, and what went wrong with a service in the person's
 * words. The Shell's "Send to" uses the names, the states and the error words as they are.
 *
 * The form is drawn from what the service asks for (`SendProviderInfo.settings`): a service this page has no words for
 * shows its own English labels. A secret typed into the steps leaves only in the bodies of `send.set` and `send.test`,
 * to the daemon; a saved one never comes back (its last four characters, or the variable it is read from, at most).
 */

import {
  SEND_FORMATS,
  SEND_LIBRARY_ROUTES,
  SEND_PROVIDERS,
  SEND_TARGET_NAME,
  isLoopbackHostName,
  sendProviderOf,
  sendTargetProblem,
  type SendCommandDescription,
  type SendDrafts,
  type SendError,
  type SendErrorCode,
  type SendFormat,
  type SendListResponse,
  type SendProviderInfo,
  type SendSecretView,
  type SendSetRequest,
  type SendSetting,
  type SendSignInResponse,
  type SendSiteFacts,
  type SendTargetConfig,
  type SendTargetView,
  type SendTestRequest,
  type SendTestResult,
} from '@openartifactsai/protocol';
import type { SettingsApi } from '../../api.ts';
import type { SettingsKey } from '../words.ts';
import { freeMediaName, joinCommandLine, splitCommandLine } from './media-sources.ts';
import { isHttpAddress } from './model-sources.ts';

/** Words by key, with what goes in them; or a text that is shown as it came (`text`). */
export type SendWords = { key: SettingsKey; params?: Record<string, string>; text?: undefined } | { text: string; key?: undefined };

/** The words as a text. */
export const sendText = (words: SendWords, t: (key: SettingsKey, params?: Record<string, string>) => string): string => (words.key ? t(words.key, words.params) : (words.text ?? ''));

/** Targets are kept by this computer's daemon: a site's page has none. */
export const sendShown = (api: Pick<SettingsApi, 'browserKeys'>): boolean => !api.browserKeys;

// ---- the services' words --------------------------------------------------------------------------------------------

/** What this page says of a service it knows. */
interface ServiceWords {
  label: SettingsKey;
  /** What a send leaves there. */
  about: SettingsKey;
  /** Where the keys are found, a line each. */
  help: readonly SettingsKey[];
  /** What to read about it: a page of `docs/`, without `.md`, and what the link says. */
  docs?: { page: string; label: SettingsKey };
  /** The hint of the name a list shows, where the general one does not fit. */
  labelHint?: SettingsKey;
  settings?: Readonly<Record<string, { label?: SettingsKey; help?: SettingsKey; choices?: Readonly<Record<string, SettingsKey>> }>>;
  /** Where the address of `ip_not_allowed` is added. */
  ip?: SettingsKey;
  /** Where the callback address is registered; a service without it takes the address as it is. */
  callback?: SettingsKey;
  /** What its own codes for `bad_credentials` mean, with what to do: a frozen key, a permission the account lacks. */
  codes?: Readonly<Record<string, SettingsKey>>;
  /** The codes whose general words would be wrong for it. */
  errors?: Readonly<Partial<Record<SendErrorCode, SettingsKey>>>;
}

const SERVICES: Readonly<Record<string, ServiceWords>> = Object.freeze({
  wechat: {
    label: 'sendServiceWechat',
    about: 'sendAboutWechat',
    help: ['sendHelpWechatKeys', 'sendHelpWechatIp'],
    settings: { apiBase: { label: 'sendSettingApiBase', help: 'sendSettingApiBaseHint' } },
    ip: 'sendIpWhereWechat',
    codes: { 40013: 'sendErrorWechatAppId', 40125: 'sendErrorWechatSecret', 40243: 'sendErrorWechatFrozen', 48001: 'sendErrorWechatApi', 48004: 'sendErrorWechatBlocked' },
  },
  feishu: {
    label: 'sendServiceFeishu',
    about: 'sendAboutFeishu',
    help: ['sendHelpFeishuKeys', 'sendHelpFeishuScopes', 'sendHelpFeishuCallback'],
    settings: {
      region: { label: 'sendSettingRegion', choices: { feishu: 'sendRegionFeishu', lark: 'sendRegionLark' } },
      folder: { label: 'sendSettingFolder', help: 'sendSettingFolderHint' },
    },
    callback: 'sendCallbackWhereFeishu',
    codes: { 99991672: 'sendErrorFeishuScope', 20009: 'sendErrorFeishuOff', 20069: 'sendErrorFeishuOff', 20010: 'sendErrorFeishuPeople' },
  },
  google: {
    label: 'sendServiceGoogle',
    about: 'sendAboutGoogle',
    help: ['sendHelpGoogleKeys', 'sendHelpGoogleTest'],
    settings: { clientId: { label: 'sendSettingClientId' }, clientSecret: { label: 'sendSettingClientSecret' } },
    codes: {
      accessNotConfigured: 'sendErrorGoogleApi',
      SERVICE_DISABLED: 'sendErrorGoogleApi',
      domainPolicy: 'sendErrorGooglePolicy',
      admin_policy_enforced: 'sendErrorGooglePolicy',
      org_internal: 'sendErrorGooglePolicy',
    },
  },
  micropub: {
    label: 'sendServiceMicropub',
    about: 'sendAboutMicropub',
    help: ['sendHelpMicropub'],
    docs: { page: 'integrating/blog-endpoint', label: 'sendHelpMicropubDocs' },
    labelHint: 'sendLabelHintMicropub',
    settings: { endpoint: { label: 'sendSettingEndpoint', help: 'sendSettingEndpointHint' }, token: { label: 'sendSettingToken', help: 'sendSettingTokenHint' } },
    codes: { insufficient_scope: 'sendErrorMicropubScope' },
    // Its key is a token, a post that is gone was not "published", and an answer nobody understands is no broken connection.
    errors: { bad_credentials: 'sendErrorMicropubToken', previous_gone: 'sendErrorMicropubGone', remote_changed: 'sendErrorMicropubChanged', uncertain: 'sendErrorMicropubUncertain' },
  },
});

const servicesWords = (id: string | undefined): ServiceWords | undefined => (id !== undefined && Object.hasOwn(SERVICES, id) ? SERVICES[id] : undefined);

/** A service's name. */
export const sendServiceName = (info: Pick<SendProviderInfo, 'id' | 'label'>): SendWords => {
  const words = servicesWords(info.id);
  return words ? { key: words.label } : { text: info.label };
};

/** What a send to it leaves there; null for a service without words here. */
export const sendServiceAbout = (id: string): SettingsKey | null => servicesWords(id)?.about ?? null;
/** Where its keys are found, a line each. */
export const sendServiceHelp = (id: string): readonly SettingsKey[] => servicesWords(id)?.help ?? [];
/** What to read about it, in the page's language; null when there is nothing. */
export const sendServiceDocs = (id: string, lang: string): { url: string; label: SettingsKey } | null => {
  const docs = servicesWords(id)?.docs;
  return docs ? { url: `https://github.com/openartifactsai/open-artifacts/blob/main/docs/${docs.page}${lang.toLowerCase().startsWith('zh') ? '.zh-CN' : ''}.md`, label: docs.label } : null;
};
/** The hint of the name a list shows. */
export const sendLabelHint = (id: string): SettingsKey => servicesWords(id)?.labelHint ?? 'sendLabelHint';
/** The page its keys come from (https only); '' when none is known. */
export const sendConsoleUrl = (info: Pick<SendProviderInfo, 'id' | 'consoleUrl'>, settings: Readonly<Record<string, string>> = {}): string => {
  // Lark's apps are made on its own site.
  if (info.id === 'feishu' && settings['region'] === 'lark') return 'https://open.larksuite.com/app';
  const url = info.consoleUrl ?? '';
  return /^https:\/\//i.test(url) ? url : '';
};

/** A setting's label, its help and its choices in words. */
export function sendSettingWords(provider: string, setting: SendSetting): { label: SendWords; help: SendWords | null; choice(id: string, label: string): SendWords } {
  const words = servicesWords(provider)?.settings?.[setting.name];
  return {
    label: words?.label ? { key: words.label } : { text: setting.label },
    help: words?.help ? { key: words.help } : setting.help ? { text: setting.help } : null,
    choice: (id, label) => {
      const key = words?.choices?.[id];
      return key ? { key } : { text: label };
    },
  };
}

/** The words of a format a program takes. */
export const SEND_FORMAT_WORDS: Readonly<Record<SendFormat, SettingsKey>> = Object.freeze({
  article: 'sendFormatArticle',
  docx: 'sendFormatDocx',
  markdown: 'sendFormatMarkdown',
  html: 'sendFormatHtml',
  pdf: 'sendFormatPdf',
  text: 'sendFormatText',
});

/**
 * The host of the address a service is reached at, where the person gives that address (a blog's endpoint): what tells
 * two targets of the same service apart. '' for a service that has one place for everyone, and for no address yet.
 */
export function sendSiteHost(info: Pick<SendProviderInfo, 'settings'> | undefined, settings: Readonly<Record<string, string>> = {}): string {
  const text = settings[info?.settings.find((setting) => setting.address)?.name ?? '']?.trim() ?? '';
  return isHttpAddress(text) ? new URL(text).host.replace(/^www\./, '') : '';
}

/** What a list calls a target: the name the person gave it, else its site, else the service's in the page's language. */
export function sendTargetTitle(view: Pick<SendTargetView, 'label' | 'provider' | 'name'> & Partial<Pick<SendTargetView, 'settings'>>): SendWords {
  const info = sendProviderOf(view.provider);
  if (!info || (view.label && view.label !== info.label)) return { text: view.label || view.name };
  const host = sendSiteHost(info, view.settings);
  return host ? { text: host } : sendServiceName(info);
}

/** What a target is: its service, or a program of the person's. */
export const sendTargetKind = (view: Pick<SendTargetView, 'provider'>, providers: readonly SendProviderInfo[] = SEND_PROVIDERS): SendWords => {
  if (view.provider === undefined) return { key: 'sendServiceProgram' };
  const info = providers.find((p) => p.id === view.provider);
  return info ? sendServiceName(info) : { text: view.provider };
};

// ---- how a target stands --------------------------------------------------------------------------------------------

/** How a target stands, and what the person does about it. */
export interface SendTargetState {
  state: 'ready' | 'sign_in' | 'expired' | 'incomplete';
  words: SendWords;
}

/** The first thing between a target and a send; `ready` when there is none. */
export function sendTargetState(view: SendTargetView, t: (key: SettingsKey, params?: Record<string, string>) => string, providers: readonly SendProviderInfo[] = SEND_PROVIDERS): SendTargetState {
  const info = view.provider === undefined ? undefined : providers.find((p) => p.id === view.provider);
  const missing = (info?.settings ?? []).filter((s) => s.required && !(s.secret ? view.secrets[s.name] : view.settings[s.name]?.trim() || s.default));
  if (missing.length) {
    const what = missing.map((s) => sendText(sendSettingWords(info!.id, s).label, t)).join(t('sharingListSep'));
    return { state: 'incomplete', words: { key: 'sendStateMissing', params: { what } } };
  }
  const unset = Object.values(view.secrets).find((secret) => secret.env && !secret.env.set)?.env;
  if (unset) return { state: 'incomplete', words: { key: 'sendStateEnvUnset', params: { variable: `$${unset.name}` } } };
  if (view.signIn?.state === 'out') return { state: 'sign_in', words: { key: 'sendStateSignedOut' } };
  if (view.signIn?.state === 'expired') return { state: 'expired', words: { key: 'sendStateExpired' } };
  if (!view.ready) return { state: 'incomplete', words: view.problem ? { text: view.problem } : { key: 'sendStateNotReady' } };
  if (view.signIn) return { state: 'ready', words: view.signIn.account ? { key: 'sendStateSignedInAs', params: { account: view.signIn.account } } : { key: 'sendStateSignedIn' } };
  return { state: 'ready', words: { key: 'sendStateReady' } };
}

/** A saved secret as a line says it: `$NAME`, `…1234`, or that it is saved; '' when there is none. */
export function sendSecretWords(secret: SendSecretView | undefined): SendWords | null {
  if (!secret) return null;
  if (secret.env) return { text: `$${secret.env.name}` };
  return secret.hint ? { text: `…${secret.hint.slice(-4)}` } : { key: 'sendSecretSaved' };
}

/** The secrets of a target in one line's parts: each with its label, but for a service that has only one. */
export function sendSecretLines(view: SendTargetView, t: (key: SettingsKey, params?: Record<string, string>) => string, providers: readonly SendProviderInfo[] = SEND_PROVIDERS): string[] {
  const info = view.provider === undefined ? undefined : providers.find((p) => p.id === view.provider);
  return Object.entries(view.secrets).flatMap(([name, secret]) => {
    const said = sendSecretWords(secret);
    if (!said) return [];
    const setting = info?.settings.find((s) => s.name === name);
    const label = info && setting ? sendText(sendSettingWords(info.id, setting).label, t) : t('sendProgramKey');
    return [t('sendSecretLine', { label, value: sendText(said, t) })];
  });
}

/** Where the callback address is registered, for a target whose service wants that and that is not signed in; else null. */
export function sendCallbackOf(view: SendTargetView): { address: string; where: SettingsKey } | null {
  if (!view.signIn || view.signIn.state === 'in') return null;
  const known = servicesWords(view.provider);
  // A loopback address needs no registering at Google; a service without words here may want it.
  if (known && !known.callback) return null;
  return { address: view.signIn.callback, where: known?.callback ?? 'sendCallbackWhere' };
}

// ---- a blog or website -----------------------------------------------------------------------------------------------

/**
 * Whether the site a target posts to keeps drafts; null for a target that is no site. One that was not asked yet counts
 * as one that does not say.
 */
export const sendDraftsOf = (view: Pick<SendTargetView, 'provider' | 'drafts'>): SendDrafts | null => view.drafts ?? (view.provider === 'micropub' ? 'unknown' : null);

/** What the switch that lets agents send to a target says, a sentence each: also that a post may be public, where no draft is certain. */
export function sendAgentHints(view: Pick<SendTargetView, 'provider' | 'drafts' | 'agent'>): SettingsKey[] {
  const drafts = sendDraftsOf(view);
  return [view.agent === 'access' ? 'sendAgentAccess' : 'sendAgentHint', ...(drafts === null || drafts === 'yes' ? [] : [drafts === 'no' ? ('sendAgentPublic' as const) : ('sendAgentMayBePublic' as const)])];
}

/**
 * What a test of a site found, a line each: that it answered (a site may answer that to anyone, so not that it takes a
 * post), where the files go, and whether it keeps drafts (`care`: a post may be public at once). `host` names a site
 * that says no name of its own.
 */
export function sendSiteSays(site: SendSiteFacts | undefined, host: string): { words: SendWords; care?: true }[] {
  const name = site?.label?.trim();
  const answered: SendWords = name ? { key: 'sendTestSiteNamed', params: { site: name } } : { key: 'sendTestSite', params: { site: host } };
  if (!site) return [{ words: answered }];
  const drafts = ({ yes: 'sendTestDraftsYes', no: 'sendTestDraftsNo', unknown: 'sendTestDraftsUnknown' } as const)[site.drafts] ?? 'sendTestDraftsUnknown';
  return [
    { words: answered },
    { words: site.mediaHost ? { key: 'sendTestFiles', params: { host: site.mediaHost } } : { key: 'sendTestNoFiles' } },
    { words: { key: drafts }, ...(drafts === 'sendTestDraftsYes' ? {} : { care: true as const }) },
  ];
}

// ---- the steps ------------------------------------------------------------------------------------------------------

/** The service select's value for a program of the person's. */
export const SEND_PROGRAM = 'program:';

/** What the steps hold. */
export interface SendTargetDraft {
  /** A service's id, or {@link SEND_PROGRAM}. */
  service: string;
  /** With a program: its command line, the format it takes, and its settings, one `name=value` a line. */
  command: string;
  format: SendFormat;
  config: string;
  name: string;
  /** What lists call it; empty: the service's name. */
  label: string;
  settings: Record<string, string>;
  /** As typed; empty: none given (a saved one is kept). */
  secrets: Record<string, string>;
}

/** A program's one secret. */
export const PROGRAM_SECRET = 'key';

const isProgram = (draft: Pick<SendTargetDraft, 'service'>): boolean => draft.service === SEND_PROGRAM;
const infoOf = (draft: Pick<SendTargetDraft, 'service'>, providers: readonly SendProviderInfo[]): SendProviderInfo | undefined => providers.find((p) => p.id === draft.service);

/** The name a new target gets: the site it is at (`blog.example.com`), the service's id (`wechat`, then `wechat-2`), or `my-program`. */
export function sendDefaultName(service: string, taken: readonly string[], host = ''): string {
  // `localhost:4321` is no name a target may have.
  const site = host.replace(/:(?=\d+$)/, '-');
  return freeMediaName(service === SEND_PROGRAM ? 'my-program' : SEND_TARGET_NAME.test(site) ? site : service, taken);
}

/** The draft with another service: its settings start at their defaults, and nothing typed for the one before goes along. */
export function withSendService(draft: SendTargetDraft, service: string, providers: readonly SendProviderInfo[]): SendTargetDraft {
  const settings: Record<string, string> = {};
  for (const setting of infoOf({ service }, providers)?.settings ?? []) if (!setting.secret && setting.choices) settings[setting.name] = setting.default ?? setting.choices[0]?.id ?? '';
  return { ...draft, service, settings, secrets: {} };
}

/** The steps as they open for a new target: at `asked`, when it is a service of the list, else at the first one. */
export function newSendDraft(list: SendListResponse, asked?: string): SendTargetDraft {
  const service = (list.providers.find((one) => one.id === asked) ?? list.providers[0])?.id ?? SEND_PROGRAM;
  const names = list.targets.map((target) => target.name);
  return withSendService({ service, command: '', format: 'markdown', config: '', name: sendDefaultName(service, names), label: '', settings: {}, secrets: {} }, service, list.providers);
}

/** `name=value` lines of a program's settings. */
export const configLines = (settings: Readonly<Record<string, string>>): string =>
  Object.entries(settings)
    .map(([name, value]) => `${name}=${value}`)
    .join('\n');

/** The settings of `name=value` lines, or the first line that is not one. */
export function readConfigLines(text: string): { settings: Record<string, string> } | { bad: string } {
  const settings: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    const name = line.slice(0, at).trim();
    if (at < 1 || !name) return { bad: line.trim() };
    settings[name] = line.slice(at + 1).trim();
  }
  return { settings };
}

/** The steps as they open for a saved target: its secrets are not in it, so none is typed. */
export function sendDraftOfView(view: SendTargetView, providers: readonly SendProviderInfo[]): SendTargetDraft {
  const service = view.provider ?? SEND_PROGRAM;
  const info = providers.find((p) => p.id === view.provider);
  const draft = withSendService({ service, command: '', format: view.format, config: '', name: view.name, label: '', settings: {}, secrets: {} }, service, providers);
  return {
    ...draft,
    // The service's own English name, or the site's address, is what the list says without a label of the person's.
    label: [view.name, info?.label, sendSiteHost(info, view.settings)].includes(view.label) ? '' : view.label,
    command: view.command ? joinCommandLine(view.command) : '',
    config: view.command ? configLines(view.settings) : '',
    settings: view.command ? {} : { ...draft.settings, ...view.settings },
  };
}

/** A service setting's value as it counts: what is typed, else its default. */
const valueOf = (settings: Readonly<Record<string, string>>, setting: SendSetting): string => settings[setting.name]?.trim() || setting.default || '';

/** What is wrong with an address, or null. */
function addressProblem(setting: SendSetting, text: string): SettingsKey | null {
  // A setting that only has an address for its default takes any web address here; the daemon says what else is wrong.
  if (!setting.address) return /^https?:\/\//i.test(setting.default ?? '') && !isHttpAddress(text) ? 'mediaBaseUrlBad' : null;
  if (!isHttpAddress(text)) return 'sendAddressBad';
  const url = new URL(text.trim());
  // The secret goes there: never in the clear, but to this computer.
  if (url.protocol !== 'https:' && !isLoopbackHostName(url.hostname)) return 'sendAddressBad';
  return url.username || url.password ? 'sendAddressLogin' : null;
}

/** The settings (or the program) that say where the secrets go are as saved, so a secret left empty is kept. */
export function sendSecretsStay(draft: SendTargetDraft, editing: SendTargetView, providers: readonly SendProviderInfo[]): boolean {
  if (isProgram(draft)) return !!editing.command && joinCommandLine(splitCommandLine(draft.command)) === joinCommandLine(editing.command);
  if (editing.provider !== draft.service) return false;
  return (infoOf(draft, providers)?.settings ?? []).every((s) => !s.binds || valueOf(draft.settings, s) === valueOf(editing.settings, s));
}

/** A problem with the draft, and the field it is at (a setting's own name after `setting:`). */
export interface SendDraftProblem {
  at: 'service' | 'command' | 'config' | 'name' | 'label' | `setting:${string}`;
  words: SendWords;
}

/** What keeps the first step from going on, or null. */
export function sendStepOneProblem(draft: SendTargetDraft): SendDraftProblem | null {
  if (!draft.service) return { at: 'service', words: { key: 'sendServiceMissing' } };
  if (isProgram(draft) && !splitCommandLine(draft.command).length) return { at: 'command', words: { key: 'mediaCommandMissing' } };
  return null;
}

/** What keeps the draft from being saved (or, `forTest`, from being tried), or null. */
export function sendDraftProblem(
  draft: SendTargetDraft,
  options: { providers: readonly SendProviderInfo[]; taken: readonly string[]; editing?: SendTargetView | null; forTest?: boolean },
): SendDraftProblem | null {
  const { providers, taken, editing = null, forTest = false } = options;
  const first = sendStepOneProblem(draft);
  if (first) return first;
  if (!forTest) {
    if ([...draft.label.trim()].length > 80) return { at: 'label', words: { key: 'sendLabelLong' } };
    const name = draft.name.trim();
    if (!name) return { at: 'name', words: { key: 'sourceNameMissing' } };
    if (!SEND_TARGET_NAME.test(name)) return { at: 'name', words: { key: 'mediaNameBad' } };
    if (!editing && taken.includes(name)) return { at: 'name', words: { key: 'sendNameTaken' } };
  }
  if (isProgram(draft)) {
    const config = readConfigLines(draft.config);
    if ('bad' in config) return { at: 'config', words: { key: 'sendProgramSettingsBad', params: { line: config.bad } } };
  }
  const stay = !!editing && sendSecretsStay(draft, editing, providers);
  for (const setting of infoOf(draft, providers)?.settings ?? []) {
    const at = `setting:${setting.name}` as const;
    if (setting.secret) {
      const given = !!draft.secrets[setting.name]?.trim();
      const kept = !!editing?.secrets[setting.name];
      if (setting.required && !given && !(kept && stay)) return { at, words: { key: kept ? 'sendSecretAgain' : 'sendSettingMissing' } };
    } else if (setting.required && !valueOf(draft.settings, setting)) return { at, words: { key: 'sendSettingMissing' } };
    else {
      const typed = draft.settings[setting.name]?.trim();
      const wrong = typed ? addressProblem(setting, typed) : null;
      if (wrong) return { at, words: { key: wrong } };
    }
  }
  const refused = sendTargetProblem(sendTargetOf(draft, providers));
  return refused ? { at: isProgram(draft) ? 'command' : 'service', words: { text: refused } } : null;
}

/** The draft as `send.set` and `send.test` take it: what is empty is left out, a secret above all (it is then kept). */
export function sendTargetOf(draft: SendTargetDraft, providers: readonly SendProviderInfo[]): SendTargetConfig {
  const filled = (map: Record<string, string>, names?: readonly string[]): Record<string, string> =>
    Object.fromEntries(
      Object.entries(map)
        .map(([name, value]) => [name, value.trim()] as const)
        .filter(([name, value]) => value && (!names || names.includes(name))),
    );
  const label = draft.label.trim();
  const base = { ...(label ? { label } : {}) };
  const withMaps = (settings: Record<string, string>, secrets: Record<string, string>) => ({
    ...(Object.keys(settings).length ? { settings } : {}),
    ...(Object.keys(secrets).length ? { secrets } : {}),
  });
  if (isProgram(draft)) {
    const config = readConfigLines(draft.config);
    return { command: splitCommandLine(draft.command), ...base, format: draft.format, ...withMaps('settings' in config ? config.settings : {}, filled(draft.secrets, [PROGRAM_SECRET])) };
  }
  const settings = infoOf(draft, providers)?.settings ?? [];
  return {
    provider: draft.service,
    ...base,
    ...withMaps(
      filled(draft.settings, settings.filter((s) => !s.secret).map((s) => s.name)),
      filled(draft.secrets, settings.filter((s) => s.secret).map((s) => s.name)),
    ),
  };
}

/** `send.set`'s body. */
export const sendSaveRequest = (draft: SendTargetDraft, editing: SendTargetView | null, providers: readonly SendProviderInfo[]): SendSetRequest => ({
  name: editing?.name ?? draft.name.trim(),
  target: sendTargetOf(draft, providers),
  ...(editing ? {} : { add: true }),
});

/** `send.test`'s body for the draft; the saved target's name goes along, so its kept secrets are used. */
export const sendTestRequest = (draft: SendTargetDraft, editing: SendTargetView | null, providers: readonly SendProviderInfo[]): SendTestRequest => ({
  ...(editing ? { name: editing.name } : {}),
  target: sendTargetOf(draft, providers),
});

/** The draft with no secret in it: what is left of it once they are saved. */
export const withoutSecrets = (draft: SendTargetDraft): SendTargetDraft => ({ ...draft, secrets: {} });

/** What a program said of itself when it was tried, in one line; '' for one that said nothing. */
export function sendProgramSays(description: SendCommandDescription | undefined, t: (key: SettingsKey) => string): string {
  if (!description) return '';
  const format = description.format && (SEND_FORMATS as readonly string[]).includes(description.format) ? t(SEND_FORMAT_WORDS[description.format]) : '';
  return [description.label, format, ...(description.fields ?? []).map((field) => field.label)].filter(Boolean).join(' · ');
}

/** The section's calls. */
export function sendActions(api: Pick<SettingsApi, 'call'>) {
  return {
    list: () => api.call<SendListResponse>(SEND_LIBRARY_ROUTES.sendList),
    save: (body: SendSetRequest) => api.call<SendListResponse>(SEND_LIBRARY_ROUTES.sendSet, { body }),
    remove: (name: string) => api.call<SendListResponse>(SEND_LIBRARY_ROUTES.sendRemove, { body: { name } }),
    test: (body: SendTestRequest) => api.call<SendTestResult>(SEND_LIBRARY_ROUTES.sendTest, { body }),
    signIn: (name: string) => api.call<SendSignInResponse>(SEND_LIBRARY_ROUTES.sendSignIn, { body: { name } }),
    signOut: (name: string) => api.call<SendListResponse>(SEND_LIBRARY_ROUTES.sendSignOut, { body: { name } }),
    letAgents: (name: string, allowed: boolean) => api.call<SendListResponse>(SEND_LIBRARY_ROUTES.sendAgent, { body: { name, allowed } }),
  };
}

/**
 * What to say of a sign-in the daemon did not begin, by its code; null for one said as it came. Whoever opened the
 * page from another device is refused: the service sends the browser back to the daemon's own computer.
 */
export const sendSignInRefusal = (code: string | undefined): SettingsKey | null => (code === 'not_granted' ? 'sendSignInHere' : null);

/** An address a sign-in may open: http or https, nothing else. */
export const sendSignInAddress = (url: unknown): string => (typeof url === 'string' && isHttpAddress(url) ? url : '');

// ---- what went wrong ------------------------------------------------------------------------------------------------

/** The words for what the service's own code says, for a service this page knows. */
function exactWords(error: SendError, provider: string | undefined): SettingsKey | undefined {
  const code = error.data?.upstream?.code;
  const codes = servicesWords(provider)?.codes;
  return error.code === 'bad_credentials' && code !== undefined && codes && Object.hasOwn(codes, String(code)) ? codes[String(code)] : undefined;
}

/** The label of the target's setting `data.field` names (`folder`, `apiBase`); null when it names none. */
export function sendErrorSetting(error: SendError, provider: string | undefined): SendWords | null {
  const setting = sendProviderOf(provider)?.settings.find((s) => s.name === error.data?.field);
  return setting ? sendSettingWords(provider!, setting).label : null;
}

/** What a failure is about: what the target is called and its service, and the label of the form's field it names. */
export interface SendErrorAbout {
  target: string;
  provider?: string | undefined;
  /** The label of the field `data.field` names, when the form has it. */
  field?: string | undefined;
  /** The label of the setting it names instead ({@link sendErrorSetting}): the place to change it is Settings. */
  setting?: string | undefined;
}

/**
 * A failure in the person's words, from its `code` and `data`. A code without words here (a newer daemon's) is shown
 * with the daemon's own.
 */
export function sendErrorWords(error: SendError, about: SendErrorAbout): SendWords {
  const { target, field, setting } = about;
  const exact = exactWords(error, about.provider);
  if (exact) return { key: exact };
  if (setting && !field) return { key: 'sendErrorSetting', params: { setting, target } };
  const own = field ? undefined : servicesWords(about.provider)?.errors?.[error.code];
  if (own) return { key: own, params: { target } };
  const { ip, limit, actual, field: at } = error.data ?? {};
  switch (error.code) {
    case 'missing_field':
      return field ? { key: 'sendErrorFieldMissing', params: { field } } : at === 'pictures' ? { key: 'sendErrorNoPictures', params: { target } } : { key: 'sendErrorMissing', params: { target } };
    case 'too_large': {
      if (field) return limit === undefined || actual === undefined ? { key: 'sendErrorFieldLarge', params: { field, target } } : { key: 'sendErrorFieldLong', params: { field, limit: String(limit), actual: String(actual) } };
      return { key: at === 'pictures' ? 'sendErrorPicturesLarge' : at === 'text' ? 'sendErrorTextLong' : 'sendErrorLarge', params: { target } };
    }
    case 'ip_not_allowed':
      return ip ? { key: 'sendErrorIp', params: { target, ip } } : { key: 'sendErrorIpUnknown', params: { target } };
    case 'invalid_request':
      return field ? { key: error.data?.expected === 'url' ? 'sendErrorFieldAddress' : 'sendErrorFieldInvalid', params: { field } } : { key: 'sendErrorInvalid', params: { target } };
    case 'not_found':
      return { key: 'sendErrorNotFound' };
    case 'not_granted':
      return { key: 'sendErrorNotGranted' };
    case 'unsupported':
      return { key: 'sendErrorUnsupported', params: { target } };
    case 'busy':
      return { key: 'sendErrorBusy', params: { target } };
    case 'needs_sign_in':
      return { key: 'sendErrorSignIn', params: { target } };
    case 'bad_credentials':
      return { key: 'sendErrorCredentials', params: { target } };
    case 'previous_gone':
      return { key: 'sendErrorGone', params: { target } };
    case 'remote_changed':
      return { key: 'sendErrorChanged', params: { target } };
    case 'rate_limited':
      return { key: 'sendErrorRate', params: { target } };
    case 'cancelled':
      // It was under way: the daemon says to look there first.
      return error.fix ? { key: 'sendErrorCancelledLate', params: { target } } : { key: 'sendErrorCancelled' };
    case 'timeout':
      return { key: 'sendErrorTimeout', params: { target } };
    case 'uncertain':
      return { key: 'sendErrorUncertain', params: { target } };
    case 'upstream_error':
      return { key: 'sendErrorUpstream', params: { target } };
    default: {
      const { message, fix } = error as SendError;
      return { text: [message, fix].filter(Boolean).join(' ') };
    }
  }
}

/** Codes that stand for several things, which only the daemon's sentence and its advice tell apart. */
const TOLD_BY_MESSAGE = new Set<string>(['invalid_request', 'unsupported', 'upstream_error', 'missing_field', 'not_found', 'too_large', 'bad_credentials']);

/**
 * The small line under the words: the daemon's own sentence with its advice for a failure the words only name, else
 * what the service itself answered; with the service's code. '' when there is nothing to add.
 */
export function sendErrorDetail(error: SendError, about: Pick<SendErrorAbout, 'provider' | 'field'> = {}): string {
  const { code, message } = error.data?.upstream ?? {};
  const number = code === undefined || code === '' ? '' : `(${code})`;
  // A form's field says all of it, but for what is wrong with a value; so does a code with words of its own.
  const told = (!about.field || (error.code === 'invalid_request' && !error.data?.expected)) && !exactWords(error, about.provider) && (TOLD_BY_MESSAGE.has(error.code) || (error.code === 'needs_sign_in' && !!number));
  // What a site answers is anyone's text: in quotation marks, so that it does not read as ours.
  const answered = message?.trim() && about.provider === 'micropub' ? `“${message.trim()}”` : message?.trim();
  const said = told ? [error.message, error.fix] : [answered];
  return [...said, number].filter(Boolean).join(' ');
}

/** Where the address of `ip_not_allowed` is added. */
export const sendIpWhere = (provider: string | undefined): SettingsKey => servicesWords(provider)?.ip ?? 'sendIpWhere';

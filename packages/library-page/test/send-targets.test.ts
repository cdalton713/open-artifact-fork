/**
 * Settings → Send targets: the routes it calls and the bodies it sends, how a target stands, the add-a-target steps'
 * draft with its problems and what becomes of a saved secret, the callback address, the words for every failure in
 * every language, that a site's page shows none of it, and that the home page does not read its list again while
 * something is being sent. The section is also drawn (React on the server) from a fake `send.list` answer: the test
 * runner does not load .tsx files, so esbuild compiles them as they are loaded. No secret in here is real.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SEND_ERROR_CODES, SEND_LIBRARY_ROUTES, SEND_PROVIDERS, sendProviderOf, sendTargetProblem, type SendError, type SendErrorCode, type SendListResponse, type SendProviderInfo, type SendTargetView } from '@openartifactsai/protocol';
import { transformSync } from 'esbuild';
import type { PageApi, SettingsApi, SettingsCall } from '../src/api.ts';
import { en, ko, ptBR, translator, zh } from '../src/i18n.ts';
import { SETTINGS_ROUTES, settingsRouteOf } from '../src/library/index.ts';
import {
  newSendDraft,
  readConfigLines,
  SEND_PROGRAM,
  sendActions,
  sendAgentHints,
  sendCallbackOf,
  sendConsoleUrl,
  sendDefaultName,
  sendDraftOfView,
  sendDraftProblem,
  sendErrorDetail,
  sendErrorSetting,
  sendErrorWords,
  sendIpWhere,
  sendLabelHint,
  sendProgramSays,
  sendSaveRequest,
  sendSecretLines,
  sendSecretsStay,
  sendServiceAbout,
  sendServiceDocs,
  sendServiceHelp,
  sendServiceName,
  sendSettingWords,
  sendShown,
  sendSignInAddress,
  sendSignInRefusal,
  sendSiteHost,
  sendSiteSays,
  sendStepOneProblem,
  sendTargetOf,
  sendTargetState,
  sendTargetTitle,
  sendTestRequest,
  sendText,
  withoutSecrets,
  withSendService,
  type SendTargetDraft,
} from '../src/settings/logic/index.ts';
import { createPageStore } from '../src/store.ts';

registerHooks({
  load(url, context, next) {
    if (!url.startsWith('file:') || !url.endsWith('.tsx')) return next(url, context);
    const path = fileURLToPath(url);
    const { code } = transformSync(readFileSync(path, 'utf8'), { loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2022', sourcefile: path });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

const t = translator((key) => (en as Record<string, string>)[key] ?? key);
const DICTIONARIES = { en, zh, ptBR, ko } as const;
/** A text of every language's dictionary, with what goes in it. */
const inEach = (key: string, params?: Record<string, string>): [language: string, said: string][] =>
  Object.entries(DICTIONARIES).map(([language, dictionary]) => {
    assert.ok((dictionary as Record<string, string>)[key], `${language}: ${key}`);
    return [language, translator((name) => (dictionary as Record<string, string>)[name] ?? name)(key as never, params)];
  });

/** A target as `send.list` lists it, of a service the daemon knows. */
const target = (provider: string, more: Partial<SendTargetView> = {}): SendTargetView => {
  const info = sendProviderOf(provider)!;
  return { name: provider, label: info.label, provider, format: info.format, settings: {}, secrets: {}, fields: info.fields, update: info.update, leaves: info.leaves, ready: true, ...more };
};
const CALLBACK = 'http://localhost:4800/api/open-artifacts.send.callback';
const WECHAT = target('wechat', { name: 'my-mp', label: 'Field Notes', settings: { appId: 'wx0123' }, secrets: { appSecret: { hint: '9f2c' } } });
const FEISHU = target('feishu', { settings: { region: 'feishu', appId: 'cli_1' }, secrets: { appSecret: {} }, signIn: { state: 'out', callback: CALLBACK }, ready: false, problem: 'Sign in first.' });
const GOOGLE = target('google', { settings: { clientId: 'x.apps.googleusercontent.com' }, secrets: { clientSecret: { env: { name: 'DOCS_SECRET', set: true } } }, signIn: { state: 'in', account: 'ana@example.com', callback: CALLBACK } });
const PROGRAM: SendTargetView = {
  name: 'my-blog',
  label: 'Blog',
  command: ['/opt/bin/post', '--to', 'my blog'],
  format: 'markdown',
  settings: { section: 'notes' },
  secrets: { key: { hint: 'wxyz' } },
  fields: [],
  update: 'none',
  leaves: 'document',
  ready: true,
};
const SITE = target('micropub', { name: 'example.com', label: 'Blog or website', settings: { endpoint: 'https://example.com/micropub' }, secrets: { token: { hint: 'ab12' } }, drafts: 'unknown', agent: 'refused' });
const LIST: SendListResponse = { targets: [WECHAT, FEISHU, GOOGLE, PROGRAM], providers: SEND_PROVIDERS };

/** A settings API that answers every route with the answer given and keeps what it was asked. */
function fakeApi(answers: Record<string, unknown> = {}, browserKeys?: SettingsApi['browserKeys']) {
  const calls: { route: string; init?: SettingsCall }[] = [];
  const api = {
    call: async (route: string, init?: SettingsCall) => {
      calls.push(init ? { route, init } : { route });
      return answers[route] ?? {};
    },
    ...(browserKeys ? { browserKeys } : {}),
  } as unknown as SettingsApi;
  return { api, calls };
}

const draftFor = (service: string, more: Partial<SendTargetDraft> = {}): SendTargetDraft => ({ ...withSendService(newSendDraft({ targets: [], providers: SEND_PROVIDERS }), service, SEND_PROVIDERS), name: 'new-one', ...more });
const problemOf = (draft: SendTargetDraft, more: Partial<Parameters<typeof sendDraftProblem>[1]> = {}) => sendDraftProblem(draft, { providers: SEND_PROVIDERS, taken: [], ...more });

describe('the send targets routes', () => {
  it('are in the settings table: the list a read, the rest writes; a send itself is not the settings view’s', () => {
    const { sendList, sendSet, sendRemove, sendTest, sendSignIn, sendSignOut, sendAgent, ...others } = SEND_LIBRARY_ROUTES;
    assert.equal(SETTINGS_ROUTES[sendList], 'GET');
    for (const name of [sendSet, sendRemove, sendTest, sendSignIn, sendSignOut, sendAgent]) assert.equal(SETTINGS_ROUTES[name], 'POST', name);
    for (const name of Object.values(others)) assert.equal(settingsRouteOf(name), null, name);
    // It leaves a post at the site: the person's command line only.
    assert.ok('sendCheck' in others);
  });

  it('are called with the bodies the daemon takes', async () => {
    const { api, calls } = fakeApi();
    const actions = sendActions(api);
    await actions.list();
    await actions.save({ name: 'a', target: { provider: 'wechat' }, add: true });
    await actions.test({ name: 'a' });
    await actions.signIn('a');
    await actions.signOut('a');
    await actions.letAgents('a', true);
    await actions.remove('a');
    assert.deepEqual(calls, [
      { route: 'send.list' },
      { route: 'send.set', init: { body: { name: 'a', target: { provider: 'wechat' }, add: true } } },
      { route: 'send.test', init: { body: { name: 'a' } } },
      { route: 'send.signin', init: { body: { name: 'a' } } },
      { route: 'send.signout', init: { body: { name: 'a' } } },
      { route: 'send.agent', init: { body: { name: 'a', allowed: true } } },
      { route: 'send.remove', init: { body: { name: 'a' } } },
    ]);
  });
});

describe('a target in the list', () => {
  const state = (view: SendTargetView) => {
    const found = sendTargetState(view, t);
    return [found.state, sendText(found.words, t)];
  };

  it('is called what the person called it, else its service in the page’s language', () => {
    assert.deepEqual(sendTargetTitle(WECHAT), { text: 'Field Notes' });
    assert.deepEqual(sendTargetTitle(FEISHU), { key: 'sendServiceFeishu' });
    assert.deepEqual(sendTargetTitle({ name: 'x', label: '', provider: 'wechat' }), { key: 'sendServiceWechat' });
    assert.deepEqual(sendTargetTitle(PROGRAM), { text: 'Blog' });
  });

  it('says how it stands: ready, signed in as someone, and the first thing that is missing', () => {
    assert.deepEqual(state(WECHAT), ['ready', 'Ready']);
    assert.deepEqual(state(GOOGLE), ['ready', 'Signed in as ana@example.com']);
    assert.deepEqual(state(FEISHU), ['sign_in', 'Not signed in']);
    assert.deepEqual(state({ ...FEISHU, signIn: { state: 'expired', callback: CALLBACK } }), ['expired', 'The sign-in has ended: sign in again']);
    // The keys come before the sign-in.
    assert.deepEqual(state({ ...FEISHU, settings: { region: 'feishu' }, secrets: {} }), ['incomplete', 'Missing: App ID, App Secret']);
    assert.deepEqual(state({ ...WECHAT, ready: false, secrets: { appSecret: { env: { name: 'MP_SECRET', set: false } } } }), ['incomplete', 'Reads $MP_SECRET, which is not set']);
    assert.deepEqual(state({ ...PROGRAM, ready: false, problem: 'The program is not there.' }), ['incomplete', 'The program is not there.']);
    assert.deepEqual(state({ ...PROGRAM, ready: false }), ['incomplete', 'Not ready yet']);
  });

  it('shows a secret by its last four characters, its variable, or that it is saved', () => {
    assert.deepEqual(sendSecretLines(WECHAT, t), ['AppSecret: …9f2c']);
    assert.deepEqual(sendSecretLines(FEISHU, t), ['App Secret: saved']);
    assert.deepEqual(sendSecretLines(GOOGLE, t), ['OAuth client secret: $DOCS_SECRET']);
    assert.deepEqual(sendSecretLines(PROGRAM, t), ['Key: …wxyz']);
  });

  it('gives the callback address to register while it is not signed in, where the service wants one', () => {
    assert.deepEqual(sendCallbackOf(FEISHU), { address: CALLBACK, where: 'sendCallbackWhereFeishu' });
    assert.equal(sendCallbackOf({ ...FEISHU, signIn: { state: 'in', callback: CALLBACK } }), null);
    assert.equal(sendCallbackOf({ ...GOOGLE, signIn: { state: 'out', callback: CALLBACK } }), null);
    assert.equal(sendCallbackOf(WECHAT), null);
    assert.equal(sendCallbackOf({ ...FEISHU, provider: 'someone-new' })?.where, 'sendCallbackWhere');
  });

  it('opens web addresses only', () => {
    assert.equal(sendSignInAddress('https://accounts.example.com/auth?x=1'), 'https://accounts.example.com/auth?x=1');
    for (const bad of ['javascript:alert(1)', 'file:///etc/hosts', '', null, 7]) assert.equal(sendSignInAddress(bad), '');
    // From another device: said in the person's words, not as a failure.
    assert.equal(sendSignInRefusal('not_granted'), 'sendSignInHere');
    assert.equal(sendSignInRefusal('bad_credentials'), null);
    assert.equal(sendSignInRefusal(undefined), null);
    assert.equal(sendConsoleUrl({ id: 'new', consoleUrl: 'javascript:alert(1)' }), '');
    assert.equal(sendConsoleUrl({ id: 'feishu' }, { region: 'lark' }), 'https://open.larksuite.com/app');
  });
});

describe('the add-a-target steps', () => {
  it('start with the first service, named for it, its choices at their defaults', () => {
    const draft = newSendDraft(LIST);
    assert.equal(draft.service, 'wechat');
    assert.equal(draft.name, 'wechat');
    assert.equal(newSendDraft({ targets: [target('wechat')], providers: SEND_PROVIDERS }).name, 'wechat-2');
    assert.deepEqual([newSendDraft(LIST, 'google').service, newSendDraft(LIST, 'google').name], ['google', 'google-2']);
    assert.equal(newSendDraft(LIST, 'fax').service, 'wechat', 'a service there is none of');
    assert.deepEqual(withSendService(draft, 'feishu', SEND_PROVIDERS).settings, { region: 'feishu' });
    assert.equal(sendDefaultName(SEND_PROGRAM, []), 'my-program');
  });

  it('forget what was typed for another service', () => {
    const draft = draftFor('wechat', { settings: { appId: 'wx1' }, secrets: { appSecret: 'not-a-real-secret' } });
    const next = withSendService(draft, 'google', SEND_PROVIDERS);
    assert.deepEqual([next.settings, next.secrets], [{}, {}]);
  });

  it('say what is missing at its field', () => {
    assert.deepEqual(problemOf(draftFor('wechat')), { at: 'setting:appId', words: { key: 'sendSettingMissing' } });
    assert.deepEqual(problemOf(draftFor('wechat', { settings: { appId: 'wx1' } })), { at: 'setting:appSecret', words: { key: 'sendSettingMissing' } });
    const full = draftFor('wechat', { settings: { appId: 'wx1' }, secrets: { appSecret: '${MP_SECRET}' } });
    assert.equal(problemOf(full), null);
    assert.equal(problemOf({ ...full, settings: { ...full.settings, apiBase: 'my proxy' } })?.at, 'setting:apiBase');
    assert.equal(problemOf({ ...full, name: '' })?.at, 'name');
    assert.equal(problemOf({ ...full, name: 'has space' })?.at, 'name');
    assert.deepEqual(problemOf(full, { taken: ['new-one'] }), { at: 'name', words: { key: 'sendNameTaken' } });
    // A test needs no name.
    assert.equal(problemOf({ ...full, name: '' }, { forTest: true }), null);
    assert.equal(problemOf({ ...full, label: 'x'.repeat(81) })?.at, 'label');
    assert.equal(sendStepOneProblem(draftFor(SEND_PROGRAM))?.at, 'command');
    assert.deepEqual(problemOf(draftFor(SEND_PROGRAM, { command: 'post', config: 'a=1\nnonsense' })), { at: 'config', words: { key: 'sendProgramSettingsBad', params: { line: 'nonsense' } } });
  });

  it('send what is filled in, secrets apart, and the daemon’s own check takes it', () => {
    const wechat = draftFor('wechat', { label: ' Field Notes ', settings: { appId: ' wx1 ', apiBase: '' }, secrets: { appSecret: '${MP_SECRET}' } });
    assert.deepEqual(sendSaveRequest(wechat, null, SEND_PROVIDERS), { name: 'new-one', target: { provider: 'wechat', label: 'Field Notes', settings: { appId: 'wx1' }, secrets: { appSecret: '${MP_SECRET}' } }, add: true });
    const program = draftFor(SEND_PROGRAM, { command: '/opt/bin/post --to "my blog"', format: 'html', config: 'section = notes\n\nquery=a=b' });
    assert.deepEqual(sendTargetOf(program, SEND_PROVIDERS), { command: ['/opt/bin/post', '--to', 'my blog'], format: 'html', settings: { section: 'notes', query: 'a=b' } });
    for (const draft of [wechat, program]) assert.equal(sendTargetProblem(sendTargetOf(draft, SEND_PROVIDERS)), null);
    assert.deepEqual(readConfigLines('=x'), { bad: '=x' });
  });

  it('draw a service this page has no words for from what it asks', () => {
    const info: SendProviderInfo = { id: 'someone-new', label: 'Someone New', format: 'html', settings: [{ name: 'token', label: 'Token', secret: true, required: true, help: 'From their site.' }], fields: [], update: 'none', leaves: 'document' };
    const words = sendSettingWords(info.id, info.settings[0]!);
    assert.deepEqual([words.label, words.help], [{ text: 'Token' }, { text: 'From their site.' }]);
    const draft = withSendService(draftFor('wechat'), info.id, [info]);
    assert.equal(sendDraftProblem(draft, { providers: [info], taken: [] })?.at, 'setting:token');
  });
});

describe('changing a saved target', () => {
  it('opens with what is saved, and no secret', () => {
    const draft = sendDraftOfView(WECHAT, SEND_PROVIDERS);
    assert.deepEqual([draft.service, draft.name, draft.label, draft.settings, draft.secrets], ['wechat', 'my-mp', 'Field Notes', { appId: 'wx0123' }, {}]);
    // The service's own name is not a label of the person's.
    assert.equal(sendDraftOfView(FEISHU, SEND_PROVIDERS).label, '');
    const program = sendDraftOfView(PROGRAM, SEND_PROVIDERS);
    assert.deepEqual([program.service, program.command, program.config], [SEND_PROGRAM, '/opt/bin/post --to "my blog"', 'section=notes']);
  });

  it('keeps the secret when it is left empty: the request does not name it', () => {
    const draft = { ...sendDraftOfView(WECHAT, SEND_PROVIDERS), label: 'Notes' };
    assert.equal(problemOf(draft, { editing: WECHAT, taken: ['my-mp'] }), null);
    assert.deepEqual(sendSaveRequest(draft, WECHAT, SEND_PROVIDERS), { name: 'my-mp', target: { provider: 'wechat', label: 'Notes', settings: { appId: 'wx0123' } } });
    assert.deepEqual(sendTestRequest(draft, WECHAT, SEND_PROVIDERS).name, 'my-mp');
  });

  it('asks for the secret again once a setting that says where it goes changed', () => {
    const draft = sendDraftOfView(WECHAT, SEND_PROVIDERS);
    // The default address given in words is the same address.
    assert.ok(sendSecretsStay({ ...draft, settings: { ...draft.settings, apiBase: 'https://api.weixin.qq.com' } }, WECHAT, SEND_PROVIDERS));
    const moved = { ...draft, settings: { ...draft.settings, apiBase: 'https://proxy.example.com' } };
    assert.ok(!sendSecretsStay(moved, WECHAT, SEND_PROVIDERS));
    assert.deepEqual(problemOf(moved, { editing: WECHAT }), { at: 'setting:appSecret', words: { key: 'sendSecretAgain' } });
    assert.equal(problemOf({ ...moved, secrets: { appSecret: '${MP_SECRET}' } }, { editing: WECHAT }), null);
    // A folder does not say where a secret goes.
    const folder = sendDraftOfView(FEISHU, SEND_PROVIDERS);
    assert.ok(sendSecretsStay({ ...folder, settings: { ...folder.settings, folder: 'fld1' } }, FEISHU, SEND_PROVIDERS));
    const program = sendDraftOfView(PROGRAM, SEND_PROVIDERS);
    assert.ok(sendSecretsStay({ ...program, command: "/opt/bin/post  --to 'my blog'" }, PROGRAM, SEND_PROVIDERS));
    assert.ok(!sendSecretsStay({ ...program, command: '/opt/bin/other' }, PROGRAM, SEND_PROVIDERS));
  });

  it('holds no secret after a save', () => {
    const draft = withoutSecrets(draftFor('wechat', { settings: { appId: 'wx1' }, secrets: { appSecret: 'not-a-real-secret' } }));
    assert.ok(!JSON.stringify(draft).includes('not-a-real-secret'));
    assert.equal(draft.settings['appId'], 'wx1');
  });
});

describe('a blog or website', () => {
  const draft = (endpoint: string, token = 'a-token'): SendTargetDraft => draftFor('micropub', { settings: { endpoint }, secrets: { token } });

  it('is explained in every language, with its interface document in the page’s', () => {
    const keys = [sendServiceName(sendProviderOf('micropub')!).key, sendServiceAbout('micropub'), ...sendServiceHelp('micropub'), sendLabelHint('micropub'), sendServiceDocs('micropub', 'en')?.label];
    for (const setting of sendProviderOf('micropub')!.settings) {
      const { label, help } = sendSettingWords('micropub', setting);
      keys.push(label.key, help?.key);
    }
    assert.equal(keys.length, 9);
    for (const key of keys) assert.ok(inEach(key!));
    assert.match(sendServiceDocs('micropub', 'en')!.url, /^https:.*\/docs\/integrating\/blog-endpoint\.md$/);
    assert.match(sendServiceDocs('micropub', 'zh-CN')!.url, /\/docs\/integrating\/blog-endpoint\.zh-CN\.md$/);
    assert.match(sendServiceDocs('micropub', 'pt-BR')!.url, /\/docs\/integrating\/blog-endpoint\.md$/);
    assert.deepEqual([sendServiceDocs('wechat', 'en'), sendLabelHint('wechat')], [null, 'sendLabelHint']);
  });

  it('is at an https address, or at this computer', () => {
    for (const good of ['https://example.com/micropub', ' https://example.com/?rest_route=/micropub/1.0/endpoint ', 'http://localhost:4321/micropub', 'http://127.0.0.1/micropub', 'http://[::1]:8080/micropub']) assert.equal(problemOf(draft(good)), null, good);
    for (const bad of ['http://example.com/micropub', 'http://192.168.1.20/micropub', 'example.com/micropub', 'ftp://example.com/', 'javascript:alert(1)']) assert.deepEqual(problemOf(draft(bad)), { at: 'setting:endpoint', words: { key: 'sendAddressBad' } }, bad);
    assert.deepEqual(problemOf(draft('https://ana:pass@example.com/micropub')), { at: 'setting:endpoint', words: { key: 'sendAddressLogin' } });
    // Before a test as before a save.
    assert.equal(problemOf(draft('http://example.com/'), { forTest: true })?.words.key, 'sendAddressBad');
    assert.deepEqual([problemOf(draft(''))?.words.key, problemOf(draft('https://example.com/', ''))?.at], ['sendSettingMissing', 'setting:token']);
    for (const key of ['sendAddressBad', 'sendAddressLogin']) assert.ok(inEach(key));
    // WeChat's proxy: any web address here, as before; the daemon says the rest.
    const wechat = (apiBase: string) => problemOf(draftFor('wechat', { settings: { appId: 'wx1', apiBase }, secrets: { appSecret: 'x' } }));
    assert.equal(wechat('http://proxy.example.com'), null);
    assert.deepEqual(wechat('my proxy'), { at: 'setting:apiBase', words: { key: 'mediaBaseUrlBad' } });
  });

  it('gives its target a name, so that a second blog has another', () => {
    const { settings } = sendProviderOf('micropub')!;
    const host = (endpoint: string): string => sendSiteHost({ settings }, { endpoint });
    assert.deepEqual(['https://www.example.com/micropub', 'http://localhost:4321/x', 'https://', ''].map(host), ['example.com', 'localhost:4321', '', '']);
    assert.equal(sendSiteHost(sendProviderOf('wechat'), { apiBase: 'https://proxy.example.com' }), '', 'a service that is one place for everyone');
    assert.equal(sendDefaultName('micropub', [], host('https://blog.example.com/micropub')), 'blog.example.com');
    assert.equal(sendDefaultName('micropub', ['blog.example.com'], 'blog.example.com'), 'blog.example.com-2');
    assert.equal(sendDefaultName('micropub', [], 'localhost:4321'), 'localhost-4321');
    // Nothing to name it for yet, or nothing a name can be.
    for (const none of ['', '[::1]:8080']) assert.equal(sendDefaultName('micropub', [], none), 'micropub');
    for (const name of ['blog.example.com', 'localhost-4321', 'blog.example.com-2']) assert.equal(problemOf({ ...draft('https://example.com/'), name }), null, name);
  });

  it('is listed under its address, which is no name the person gave it', () => {
    assert.deepEqual(sendTargetTitle(SITE), { text: 'example.com' });
    assert.deepEqual(sendTargetTitle({ ...SITE, label: 'My blog' }), { text: 'My blog' });
    for (const label of ['Blog or website', 'example.com']) assert.equal(sendDraftOfView({ ...SITE, name: 'other', label }, SEND_PROVIDERS).label, '', label);
    assert.equal(sendDraftOfView({ ...SITE, label: 'My blog' }, SEND_PROVIDERS).label, 'My blog');
    assert.deepEqual(sendSecretLines(SITE, t), ['Token: …ab12']);
  });

  it('asks for the token again when it goes to another address', () => {
    const saved = sendDraftOfView(SITE, SEND_PROVIDERS);
    assert.equal(problemOf(saved, { editing: SITE }), null);
    assert.deepEqual(problemOf({ ...saved, settings: { endpoint: 'https://example.com/other' } }, { editing: SITE }), { at: 'setting:token', words: { key: 'sendSecretAgain' } });
  });

  it('says what a test found: that it answers, where files go and whether it keeps drafts, not that sending works', () => {
    const says = (site: Parameters<typeof sendSiteSays>[0]) => sendSiteSays(site, 'example.com').map(({ words, care }) => [sendText(words, t), !!care]);
    assert.deepEqual(says({ label: 'My blog', drafts: 'yes', mediaHost: 'media.example.com' }), [
      ['The site “My blog” can be reached. Whether it takes a post shows when you send one.', false],
      ['Pictures and files go to media.example.com; the token is sent there too.', false],
      ['It keeps drafts.', false],
    ]);
    assert.deepEqual(says({ drafts: 'unknown' }), [
      ['example.com can be reached. Whether it takes a post shows when you send one.', false],
      ['It takes no files, so pictures cannot go along.', false],
      ['It does not say whether it keeps drafts, so a post may be public at once.', true],
    ]);
    assert.deepEqual(says({ drafts: 'no', mediaHost: 'example.com' }).at(-1), ['It keeps no drafts: every post is public at once.', true]);
    assert.equal(says(undefined).length, 1, 'a daemon that says nothing of it');
    for (const drafts of ['yes', 'no', 'unknown'] as const) for (const site of [{ drafts }, { drafts, label: 'x', mediaHost: 'y' }]) {
      for (const { words } of sendSiteSays(site, 'z')) {
        assert.ok(words.key);
        for (const [language, said] of inEach(words.key, words.params)) assert.doesNotMatch(said, /\{\w+\}/, `${language}: ${words.key}`);
      }
    }
  });

  it('says that a post an agent sends may be public, unless the site keeps drafts', () => {
    assert.deepEqual(sendAgentHints(SITE), ['sendAgentHint', 'sendAgentMayBePublic']);
    assert.deepEqual(sendAgentHints({ ...SITE, drafts: 'no' }), ['sendAgentHint', 'sendAgentPublic']);
    assert.deepEqual(sendAgentHints({ ...SITE, drafts: 'yes' }), ['sendAgentHint']);
    assert.deepEqual(sendAgentHints({ ...GOOGLE, agent: 'access' }), ['sendAgentAccess']);
    for (const key of ['sendAgentPublic', 'sendAgentMayBePublic']) assert.ok(inEach(key));
  });

  it('has its own words for the failures that others would say wrong', () => {
    const failure = (code: SendErrorCode, data?: SendError['data']): SendError => ({ code, message: 'The site refused.', ...(data ? { data } : {}) });
    const about = { target: 'My blog', provider: 'micropub' };
    const key = (error: SendError, more = {}) => sendErrorWords(error, { ...about, ...more }).key;
    assert.deepEqual((['bad_credentials', 'previous_gone', 'remote_changed', 'uncertain'] as const).map((code) => key(failure(code))), ['sendErrorMicropubToken', 'sendErrorMicropubGone', 'sendErrorMicropubChanged', 'sendErrorMicropubUncertain']);
    assert.deepEqual((['rate_limited', 'timeout', 'upstream_error'] as const).map((code) => key(failure(code))), ['sendErrorRate', 'sendErrorTimeout', 'sendErrorUpstream']);
    assert.equal(key(failure('too_large', { field: 'pictures' })), 'sendErrorPicturesLarge');
    assert.equal(key(failure('bad_credentials', { upstream: { code: 'insufficient_scope' } })), 'sendErrorMicropubScope');
    // A setting is named as one, and other services keep theirs.
    assert.equal(key(failure('bad_credentials', { field: 'token' }), { setting: 'Token' }), 'sendErrorSetting');
    assert.equal(sendErrorWords(failure('previous_gone'), { target: 'x', provider: 'google' }).key, 'sendErrorGone');
    for (const words of ['sendErrorMicropubToken', 'sendErrorMicropubScope', 'sendErrorMicropubGone', 'sendErrorMicropubChanged', 'sendErrorMicropubUncertain']) {
      for (const [language, said] of inEach(words, { target: 'My blog' })) assert.doesNotMatch(said, /\{\w+\}/, `${language}: ${words}`);
    }
  });

  it('quotes what the site answered: it is not ours', () => {
    const error: SendError = { code: 'rate_limited', message: 'x', data: { upstream: { code: 429, message: ' Come back tomorrow. ' } } };
    assert.equal(sendErrorDetail(error, { provider: 'micropub' }), '“Come back tomorrow.” (429)');
    assert.equal(sendErrorDetail(error, { provider: 'wechat' }), 'Come back tomorrow. (429)');
  });
});

describe('a failure in words', () => {
  const failure = (code: SendErrorCode, data?: SendError['data']): SendError => ({ code, message: 'The daemon’s own sentence.', fix: 'Do this.', ...(data ? { data } : {}) });

  it('has words of its own for every code, in every language', () => {
    for (const code of SEND_ERROR_CODES) {
      for (const data of [undefined, { ip: '203.0.113.9' }, { field: 'text', limit: 5, actual: 9 }, { field: 'pictures' }, { field: 'title', limit: 5, actual: 9 }]) {
        for (const field of [undefined, 'Title']) {
          const words = sendErrorWords(failure(code, data), { target: 'Field Notes', ...(field ? { field } : {}) });
          assert.ok(words.key, `${code} has no words`);
          for (const [language, said] of inEach(words.key, words.params)) assert.doesNotMatch(said, /\{\w+\}/, `${language}: ${words.key}`);
        }
      }
    }
  });

  it('names the address, the field and how much too long it is', () => {
    const said = (error: SendError, field?: string) => sendText(sendErrorWords(error, { target: 'Field Notes', ...(field ? { field } : {}) }), t);
    assert.match(said(failure('ip_not_allowed', { ip: '203.0.113.9' })), /203\.0\.113\.9/);
    assert.equal(said(failure('too_large', { field: 'title', limit: 32, actual: 40 }), 'Title'), 'Title is 40 characters; at most 32 fit.');
    assert.equal(said(failure('missing_field', { field: 'cover' }), 'Cover'), 'Cover is needed.');
    assert.equal(sendIpWhere('wechat'), 'sendIpWhereWechat');
    assert.equal(sendIpWhere(undefined), 'sendIpWhere');
  });

  it('adds what only the daemon’s sentence says, else what the service itself answered', () => {
    assert.equal(sendErrorDetail(failure('ip_not_allowed', { ip: '203.0.113.9', upstream: { code: 40164, message: 'invalid ip' } })), 'invalid ip (40164)');
    assert.equal(sendErrorDetail(failure('upstream_error', { upstream: { code: 1061109, message: 'forbidden' } })), 'The daemon’s own sentence. Do this. (1061109)');
    assert.equal(sendErrorDetail(failure('busy')), '');
    assert.equal(sendErrorDetail(failure('missing_field', { field: 'title' }), { field: 'Title' }), '');
  });

  it('says what the service’s own code means, where that is more exact', () => {
    const frozen = failure('bad_credentials', { upstream: { code: 40243, message: 'AppSecret is frozen' } });
    assert.deepEqual(sendErrorWords(frozen, { target: 'x', provider: 'wechat' }), { key: 'sendErrorWechatFrozen' });
    assert.equal(sendErrorDetail(frozen, { provider: 'wechat' }), 'AppSecret is frozen (40243)');
    assert.equal(sendErrorWords(frozen, { target: 'x', provider: 'feishu' }).key, 'sendErrorCredentials');
  });

  it('does not blame the keys when the account or the app lacks a permission', () => {
    const lacks = [['wechat', 48001], ['wechat', 48004], ['feishu', 99991672], ['feishu', 20010], ['google', 'accessNotConfigured'], ['google', 'SERVICE_DISABLED'], ['google', 'domainPolicy']] as const;
    for (const [provider, code] of lacks) {
      const words = sendErrorWords(failure('bad_credentials', { upstream: { code } }), { target: 'x', provider });
      assert.ok(words.key && words.key !== 'sendErrorCredentials', `${provider} ${code}`);
    }
  });

  it('names the setting a failure is at, where it is no field of the form', () => {
    const folder = failure('invalid_request', { field: 'folder' });
    assert.deepEqual(sendErrorSetting(folder, 'feishu'), { key: 'sendSettingFolder' });
    assert.equal(sendErrorSetting(folder, 'wechat'), null);
    assert.equal(sendErrorSetting(failure('invalid_request', { field: 'cover' }), 'wechat'), null);
    assert.deepEqual(sendErrorWords(folder, { target: 'Feishu', provider: 'feishu', setting: 'Folder' }), { key: 'sendErrorSetting', params: { setting: 'Folder', target: 'Feishu' } });
    assert.equal(sendErrorDetail(folder, { provider: 'feishu' }), 'The daemon’s own sentence. Do this.');
  });

  it('says to look there first when a cancelled send may have arrived', () => {
    const { fix: _none, ...early } = failure('cancelled');
    assert.deepEqual(sendErrorWords(early, { target: 'x' }), { key: 'sendErrorCancelled' });
    assert.deepEqual(sendErrorWords(failure('cancelled'), { target: 'x' }), { key: 'sendErrorCancelledLate', params: { target: 'x' } });
  });

  it('shows a code of a newer daemon with the daemon’s words', () => {
    assert.deepEqual(sendErrorWords({ ...failure('busy'), code: 'something_new' as SendErrorCode }, { target: 'x' }), { text: 'The daemon’s own sentence. Do this.' });
  });

  it('says what a program told of itself', () => {
    assert.equal(sendProgramSays({ label: 'Blog', format: 'html', fields: [{ name: 'tag', label: 'Tag', type: 'text' }] }, t), 'Blog · Web page (HTML) · Tag');
    assert.equal(sendProgramSays(undefined, t), '');
  });
});

describe('the home page while something is being sent', () => {
  it('does not read its list again for a send’s progress, and does for a target that changed', async () => {
    let listed = 0;
    let tell: (event: unknown) => void = () => {};
    const store = createPageStore({
      api: {
        list: async () => {
          listed++;
          return { artifacts: [], types: [] };
        },
        events: (on: (event: unknown) => void) => {
          tell = on;
          return () => {};
        },
      } as unknown as PageApi,
      host: { canCreate: () => false, visible: () => true } as never,
      t: (key) => key,
      eventDelayMs: 0,
    });
    const stop = store.getState().watchEvents();
    tell({ type: 'send/progress', artifactId: 'a', run: {} });
    await new Promise((done) => setTimeout(done, 15));
    assert.deepEqual([store.getState().changes, listed], [0, 0]);
    tell({ type: 'send/changed' });
    await new Promise((done) => setTimeout(done, 15));
    assert.deepEqual([store.getState().changes, listed], [1, 1]);
    stop();
  });
});

describe('the section, drawn', () => {
  let render: (api: SettingsApi, element: unknown) => string;
  let draw: (type: unknown, props: unknown) => unknown;
  let page: typeof import('../src/settings/SendTargets.tsx');
  let view: typeof import('../src/settings/SettingsView.tsx');

  before(async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { EnvProvider, EMPTY_SESSIONS } = await import('../src/env.tsx');
    const { StoreProvider } = await import('../src/store.ts');
    page = await import('../src/settings/SendTargets.tsx');
    view = await import('../src/settings/SettingsView.tsx');
    const store = createPageStore({
      api: { list: async () => ({ artifacts: [], types: [] }), events: () => () => {} } as unknown as PageApi,
      host: { canCreate: () => false, visible: () => true } as never,
      t: (key) => key,
      eventDelayMs: 0,
    });
    draw = (type, props) => createElement(type as never, props as never);
    render = (api, element) => {
      const env = createElement(EnvProvider, { env: { t: translator(undefined), api: {} as PageApi, sessions: EMPTY_SESSIONS, settings: api }, children: element as never });
      return renderToStaticMarkup(createElement(StoreProvider, { store, children: env }));
    };
  });
  const nothing = () => {};

  it('lists the targets with what each still needs', () => {
    const html = render(fakeApi().api, draw(page.SendTargetsView, { list: LIST, reload: nothing }));
    assert.match(html, /data-send-target="my-mp" data-state="ready"/);
    assert.match(html, /Field Notes/);
    assert.match(html, /…9f2c/);
    assert.match(html, /data-send-target="feishu" data-state="sign_in"/);
    // Sign in for the one that is signed out, Sign out for the one that is in.
    assert.equal(html.match(/data-send-signin/g)?.length, 1);
    assert.equal(html.match(/data-send-signout/g)?.length, 1);
    // One callback address: Google's needs no registering.
    assert.equal(html.match(/data-send-callback/g)?.length, 1);
    assert.ok(html.includes(CALLBACK));
    assert.match(html, /data-send-add/);
  });

  it('says there is none yet', () => {
    assert.match(render(fakeApi().api, draw(page.SendTargetsView, { list: { targets: [], providers: SEND_PROVIDERS }, reload: nothing })), /No send targets yet\./);
  });

  it('draws a service’s settings from what it asks, its secret in a password field', () => {
    const html = render(fakeApi().api, draw(page.SendTargetForm, { list: LIST, editing: WECHAT, onDone: nothing }));
    assert.match(html, /<input[^>]*type="password"[^>]*>/);
    assert.equal(html.match(/type="password"/g)?.length, 1);
    assert.match(html, /placeholder="…9f2c"/);
    assert.match(html, /Leave it empty to keep it\./);
    assert.match(html, /Changing this asks for the secret again\./);
    assert.match(html, /\$\{NAME\}/);
    assert.match(html, /value="wx0123"/);
    assert.match(html, /readOnly=""/);
  });

  it('shows the address the service refused, to copy, and where it is added', () => {
    const html = render(fakeApi().api, draw(page.SendFailure, { error: { code: 'ip_not_allowed', message: 'x', data: { ip: '203.0.113.9' } }, title: 'Field Notes', provider: 'wechat' }));
    assert.match(html, /<code>203\.0\.113\.9<\/code>/);
    assert.match(html, /role="alert"/);
    assert.match(html, /API IP allow-list/);
  });

  it('draws a blog’s form with its help, the interface document and its two settings', () => {
    const html = render(fakeApi().api, draw(page.SendTargetForm, { list: LIST, editing: SITE, onDone: nothing }));
    assert.match(html, /speaks Micropub/);
    assert.match(html, /<a[^>]*href="https:[^"]*\/docs\/integrating\/blog-endpoint\.md"[^>]*data-send-docs=""/);
    assert.match(html, /value="https:\/\/example\.com\/micropub"/);
    assert.equal(html.match(/type="password"/g)?.length, 1);
    // What lists call it when the name is left empty.
    assert.match(html, /placeholder="example\.com"/);
    assert.doesNotMatch(render(fakeApi().api, draw(page.SendTargetForm, { list: LIST, editing: WECHAT, onDone: nothing })), /data-send-docs/);
  });

  it('lists two blogs apart, and says what an agent’s post there may become', () => {
    const other = { ...SITE, name: 'notes.example.com', settings: { endpoint: 'https://notes.example.com/micropub' }, drafts: 'yes' as const };
    const html = render(fakeApi().api, draw(page.SendTargetsView, { list: { targets: [SITE, other], providers: SEND_PROVIDERS }, reload: nothing }));
    assert.equal(html.match(/data-service-logo="micropub"/g)?.length, 2);
    assert.match(html, /aria-label="Edit: example\.com"/);
    assert.match(html, /aria-label="Edit: notes\.example\.com"/);
    assert.equal(html.match(/may be public at once/g)?.length, 1);
  });

  it('says what a test of a blog found, the drafts that are not certain as a warning', () => {
    const outcome = (site: unknown, provider = 'micropub', host = 'example.com') => render(fakeApi().api, draw(page.TestOutcome, { result: { ok: true, site }, title: 'x', provider, host }));
    const html = outcome({ drafts: 'unknown', mediaHost: 'media.example.com' });
    assert.match(html, /role="status"[^>]*data-drafts="unknown"/);
    assert.match(html, /data-tone="warning"[^>]*>It does not say whether it keeps drafts/);
    assert.doesNotMatch(outcome({ drafts: 'yes' }), /data-tone="warning"/);
    assert.doesNotMatch(html, /It works/);
    assert.match(outcome(undefined, 'wechat', ''), /It works: the keys were accepted\./);
  });

  it('is a section of the settings, but not of a site’s page', () => {
    assert.ok(sendShown({}));
    assert.ok(!sendShown({ browserKeys: {} }));
    assert.match(render(fakeApi().api, draw(view.SettingsView, { canCreate: false })), /data-section="send"/);
    assert.doesNotMatch(render(fakeApi({}, {}).api, draw(view.SettingsView, { canCreate: false })), /data-section="send"/);
  });
});

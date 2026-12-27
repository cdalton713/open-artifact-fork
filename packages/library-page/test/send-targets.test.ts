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
import { en, ptBR, translator, zh } from '../src/i18n.ts';
import { SETTINGS_ROUTES, settingsRouteOf } from '../src/library/index.ts';
import {
  newSendDraft,
  readConfigLines,
  SEND_PROGRAM,
  sendActions,
  sendCallbackOf,
  sendConsoleUrl,
  sendDefaultName,
  sendDraftOfView,
  sendDraftProblem,
  sendErrorDetail,
  sendErrorSetting,
  sendErrorWords,
  sendIpWhere,
  sendProgramSays,
  sendSaveRequest,
  sendSecretLines,
  sendSecretsStay,
  sendSettingWords,
  sendShown,
  sendSignInAddress,
  sendSignInRefusal,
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
const DICTIONARIES = { en, zh, ptBR } as const;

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

describe('a failure in words', () => {
  const failure = (code: SendErrorCode, data?: SendError['data']): SendError => ({ code, message: 'The daemon’s own sentence.', fix: 'Do this.', ...(data ? { data } : {}) });

  it('has words of its own for every code, in every language', () => {
    for (const code of SEND_ERROR_CODES) {
      for (const data of [undefined, { ip: '203.0.113.9' }, { field: 'text', limit: 5, actual: 9 }, { field: 'pictures' }, { field: 'title', limit: 5, actual: 9 }]) {
        for (const field of [undefined, 'Title']) {
          const words = sendErrorWords(failure(code, data), { target: 'Field Notes', ...(field ? { field } : {}) });
          assert.ok(words.key, `${code} has no words`);
          for (const [language, dictionary] of Object.entries(DICTIONARIES)) {
            const raw = (dictionary as Record<string, string>)[words.key];
            assert.ok(raw, `${language}: ${words.key}`);
            const said = translator((key) => (dictionary as Record<string, string>)[key] ?? key)(words.key, words.params);
            assert.doesNotMatch(said, /\{\w+\}/, `${language}: ${words.key}`);
          }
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

  it('is a section of the settings, but not of a site’s page', () => {
    assert.ok(sendShown({}));
    assert.ok(!sendShown({ browserKeys: {} }));
    assert.match(render(fakeApi().api, draw(view.SettingsView, { canCreate: false })), /data-section="send"/);
    assert.doesNotMatch(render(fakeApi({}, {}).api, draw(view.SettingsView, { canCreate: false })), /data-section="send"/);
  });
});

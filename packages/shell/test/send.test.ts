/**
 * The Export page's "Send to": where it shows, a form's defaults and checks, how a send and its failures are said, and
 * what the store keeps of it (`shell/send.ts`); then the calls behind the buttons, on a daemon that is not there
 * (`shell/send-actions.ts`).
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { after, afterEach, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SEND_ERROR_CODES, SEND_PROVIDERS, sendProviderOf, type SendError, type SendErrorCode, type SendFactsResponse, type SendRun, type SendStep, type SendTargetView, type ShellBoot } from '@openartifactsai/protocol';
import { sendAgentHints, sendErrorDetail, sendErrorWords, sendTargetTitle, sendText } from '@openartifactsai/library-page/settings';
import { transformSync } from 'esbuild';
import { translate, type MessageKey } from '../src/lib/i18n.ts';
import shellKo from '../src/lib/locales/ko.json' with { type: 'json' };
import {
  canUpdate,
  changeForm,
  closePage,
  draftRisk,
  draftUnsure,
  earlyProblem,
  editForm,
  EMPTY_SEND,
  ENDED_SHOWN_MS,
  errorField,
  fieldWords,
  formProblem,
  fromDoc,
  keptFiles,
  leavePage,
  lookAt,
  maySend,
  newForm,
  noteGroups,
  openPage,
  openWords,
  partOf,
  partsOf,
  refreshForm,
  remediesOf,
  requestOf,
  resultLink,
  resultWords,
  sendErrorOf,
  sendView,
  shownFields,
  shownRun,
  stepShare,
  stepWords,
  tabOfHash,
  UPLOAD_MAX,
  uploadProblem,
  WHOLE_DOC,
  withFacts,
  withRun,
  type SendForm,
  type SendState,
} from '../src/shell/send.ts';

registerHooks({
  load(url, context, next) {
    if (!url.startsWith('file:') || !url.endsWith('.tsx')) return next(url, context);
    const path = fileURLToPath(url);
    const { code } = transformSync(readFileSync(path, 'utf8'), { loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2022', sourcefile: path });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

/** Every step; a new one does not compile until it is here. */
const STEPS = Object.keys({ convert: 1, check: 1, connect: 1, pictures: 1, upload: 1, create: 1, wait: 1 } satisfies Record<SendStep, 1>) as SendStep[];
const LANGS = ['en', 'zh-CN', 'pt-BR'] as const;
const t = (key: MessageKey, vars?: Record<string, string>): string => translate('en', key, vars);

const targetOfService = (provider: string, more: Partial<SendTargetView> = {}): SendTargetView => {
  const info = sendProviderOf(provider)!;
  return { name: provider, label: info.label, provider, format: info.format, settings: {}, secrets: {}, ...(info.titleMax ? { titleMax: info.titleMax } : {}), fields: info.fields, update: info.update, leaves: info.leaves, ready: true, ...more };
};
const WECHAT = targetOfService('wechat', { name: 'mp', label: 'Field Notes', settings: { appId: 'wx0123' }, secrets: { appSecret: { hint: '9f2c' } } });
const FEISHU = targetOfService('feishu', { settings: { region: 'feishu', appId: 'cli_1' }, secrets: { appSecret: {} }, signIn: { state: 'in', callback: 'http://localhost:4800/api/open-artifacts.send.callback' } });
const GOOGLE = targetOfService('google', { settings: { clientId: 'x' }, secrets: { clientSecret: {} }, signIn: { state: 'in', callback: 'http://localhost:4800/api/open-artifacts.send.callback' } });
const PROGRAM: SendTargetView = { name: 'blog', label: 'My blog', command: ['node', 'send.mjs'], format: 'markdown', settings: {}, secrets: {}, fields: [{ name: 'section', label: 'Section', type: 'choice', required: true, choices: [{ id: 'notes', label: 'Notes' }, { id: 'essays', label: 'Essays' }] }], update: 'none', leaves: 'document', ready: true };

/** A blog that says it keeps drafts, with a field of its own; `drafts` for one that says otherwise. */
const SITE = targetOfService('micropub', {
  name: 'my-blog',
  label: 'My blog',
  settings: { endpoint: 'https://example.com/micropub' },
  secrets: { token: { hint: 'ab12' } },
  fields: [
    ...sendProviderOf('micropub')!.fields,
    { name: 'destination', label: 'Destination', type: 'choice', choices: [{ id: 'https://notes.example.com/', label: 'Notes' }] },
    { name: 'series', label: 'Series', type: 'text', required: true, newOnly: true, help: 'The series it belongs to.' },
  ],
  drafts: 'yes',
});
const siteWith = (drafts: SendTargetView['drafts']): SendTargetView => ({ ...SITE, drafts });

const ONE = '1a2b3c4d-0001';
const TWO = '1a2b3c4d-0002';
const TABS = [{ id: ONE, name: 'Plan' }, { id: TWO, name: 'Notes' }];
const AT = '2026-12-20T08:00:00.000Z';
const answer = (more: Partial<SendFactsResponse['facts']> = {}, rest: Partial<SendFactsResponse> = {}): SendFactsResponse => ({
  facts: { title: 'A field guide', digest: 'What to look for.', tabs: [], pictures: [{ ref: 'blob:one', alt: 'A heron', w: 800, h: 600 }], ...more },
  targets: [WECHAT, FEISHU, GOOGLE, PROGRAM],
  last: {},
  runs: {},
  ...rest,
});
const run = (more: Partial<SendRun> = {}): SendRun => ({ id: 'run_1', artifact: 'art_1', to: 'mp', label: 'Field Notes', state: 'running', startedAt: AT, ...more });
const failure = (code: string, data?: SendError['data'], fix?: string): SendError => ({ code: code as SendErrorCode, message: 'The daemon’s sentence.', ...(data ? { data } : {}), ...(fix ? { fix } : {}) });
const read = (given: SendFactsResponse = answer(), from: SendState = EMPTY_SEND, asked = ''): SendState => withFacts(from, asked, given);

describe('where "Send to" shows', () => {
  const local = { cloud: undefined, typeServer: undefined, snapshot: undefined } as unknown as ShellBoot;
  it('only for the person’s own artifact on this computer', () => {
    assert.equal(maySend(local, {}), true);
    assert.equal(maySend(null, {}), false);
    assert.equal(maySend({ ...local, cloud: {} } as unknown as ShellBoot, {}), false);
    assert.equal(maySend({ ...local, typeServer: { role: 'edit' } } as unknown as ShellBoot, {}), false);
    assert.equal(maySend({ ...local, snapshot: {} } as unknown as ShellBoot, {}), false);
    assert.equal(maySend(local, { saved: 'readonly' }), false);
  });

  it('starts from the tab the address names', () => {
    assert.equal(tabOfHash(`#${ONE}`), ONE);
    assert.equal(tabOfHash(`#${ONE}.b-7`), ONE);
    for (const other of ['', '#', '#slide-3', `#${ONE}x`]) assert.equal(tabOfHash(other), '', other);
    assert.equal(partOf({ tabs: TABS }, TWO), TWO);
    assert.equal(partOf({ tabs: TABS }, 'gone'), ONE);
    assert.equal(partOf({ tabs: TABS }, WHOLE_DOC), WHOLE_DOC);
    assert.equal(partOf({ tabs: [] }, ONE), '');
  });

  it('offers the whole doc where the format takes it, and no choice for one part', () => {
    assert.deepEqual(partsOf(TABS, WECHAT).map((part) => part.id), [ONE, TWO]);
    assert.deepEqual(partsOf(TABS, GOOGLE).map((part) => part.id), [ONE, TWO, WHOLE_DOC]);
    assert.deepEqual(partsOf([], GOOGLE), []);
  });
});

describe('the form', () => {
  it('starts with the doc’s own title and summary', () => {
    assert.deepEqual(newForm(WECHAT, answer(), ''), { tab: '', title: 'A field guide', fields: { author: '', digest: 'What to look for.', cover: '', sourceUrl: '', comments: true, fansOnly: false }, mode: 'new', touched: [] });
    assert.equal((newForm(WECHAT, answer({ digest: '字'.repeat(300) }), '').fields.digest as string).length, 120);
    assert.deepEqual(newForm(PROGRAM, answer(), '').fields, { section: 'notes' });
  });

  it('starts with what was sent last time, and with updating that where it can be', () => {
    const last = { mp: { title: 'Shorter', fields: { author: 'Ana', digest: '', comments: true, cover: 'upload/1' }, at: AT }, feishu: { title: 'Shorter', fields: {}, at: AT } };
    const form = newForm(WECHAT, answer({}, { last }), '');
    assert.deepEqual(form, { tab: '', title: 'Shorter', fields: { author: 'Ana', digest: '', cover: 'upload/1', sourceUrl: '', comments: true, fansOnly: false }, mode: 'update', touched: [] });
    // A default is for what was never said: comments turned off last time stay off.
    const off = { mp: { title: 'Shorter', fields: { comments: false }, at: AT } };
    assert.equal(newForm(WECHAT, answer({}, { last: off }), '').fields.comments, false);
    // Feishu makes a new one every time.
    assert.equal(canUpdate(FEISHU, { last }), false);
    assert.equal(newForm(FEISHU, answer({}, { last }), '').mode, 'new');
  });

  it('takes another tab’s defaults, but for what the person changed', () => {
    const form = changeForm(newForm(WECHAT, answer(), ONE), 'author', 'Ana');
    const next = refreshForm({ ...form, tab: TWO }, WECHAT, answer({ title: 'Notes', digest: 'More.' }));
    assert.deepEqual([next.tab, next.title, next.fields.digest, next.fields.author], [TWO, 'Notes', 'More.', 'Ana']);
    const titled = refreshForm(changeForm(form, 'title', 'Mine'), WECHAT, answer({ title: 'Notes' }));
    assert.equal(titled.title, 'Mine');
    // Nothing to update in that tab: the choice goes with it.
    assert.equal(refreshForm(changeForm(form, 'mode', 'update'), WECHAT, answer()).mode, 'new');
  });

  it('is checked before it is sent, by the field that is wrong', () => {
    const form = newForm(WECHAT, answer(), '');
    assert.equal(formProblem(WECHAT, form), null);
    const long = formProblem(WECHAT, changeForm(form, 'title', '长'.repeat(65)));
    assert.deepEqual([long?.code, long?.data?.field, long?.data?.limit, long?.data?.actual], ['too_large', 'title', 64, 65]);
    assert.equal(errorField(long, WECHAT), 'title');
    assert.equal(errorField(formProblem(WECHAT, changeForm(form, 'author', 'a'.repeat(17))), WECHAT), 'author');
    assert.equal(errorField(failure('invalid_request', { field: 'folder' }), FEISHU), '');
  });

  it('says that a text is no web address before Send is pressed, and nothing else that early', () => {
    const [url, author] = ['sourceUrl', 'author'].map((name) => WECHAT.fields.find((field) => field.name === name)!);
    const form = newForm(WECHAT, answer(), '');
    assert.equal(earlyProblem(url!, form), null);
    assert.equal(earlyProblem(url!, changeForm(form, 'sourceUrl', ' https://example.com/a ')), null);
    const wrong = changeForm(form, 'sourceUrl', 'The title of the original');
    const problem = earlyProblem(url!, wrong)!;
    assert.deepEqual(problem.data, { field: 'sourceUrl', expected: 'url' });
    assert.equal(errorField(formProblem(WECHAT, wrong), WECHAT), 'sourceUrl', 'Send says it too');
    const about = { target: 'Field Notes', provider: 'wechat', field: 'Original link' };
    assert.equal(sendText(sendErrorWords(problem, about), t), 'Original link has to be a web address, such as https://example.com.');
    assert.equal(sendErrorDetail(problem, about), '', 'the words say all of it');
    assert.equal(earlyProblem(author!, changeForm(form, 'author', 'a'.repeat(17))), null);
    assert.equal(earlyProblem({ ...url!, required: true }, form), null, 'one that is missing is said when it is sent');
  });

  it('fills a field with what the doc says of itself, and says so until the person changes it', () => {
    const own = answer({ properties: { 'source-url': 'https://example.com/original', summary: 'Said itself.', fansOnly: 'true' } });
    const field = WECHAT.fields.find((one) => one.name === 'sourceUrl')!;
    const form = newForm(WECHAT, own, '');
    assert.deepEqual([form.fields.sourceUrl, form.fields.digest, form.fields.fansOnly], ['https://example.com/original', 'Said itself.', false]);
    assert.equal(fromDoc(field, WECHAT, form, own), true);
    assert.equal(fromDoc(WECHAT.fields[0]!, WECHAT, form, own), false);
    assert.equal(fromDoc(field, WECHAT, changeForm(form, 'sourceUrl', ''), own), false);
    // What was sent last time stands, also when that was nothing.
    const sent = { ...own, last: { mp: { title: 'x', fields: { sourceUrl: '' }, at: AT } } };
    assert.equal(newForm(WECHAT, sent, '').fields.sourceUrl, '');
    assert.equal(fromDoc(field, WECHAT, newForm(WECHAT, sent, ''), sent), false);
  });

  it('sends emptied fields as empty, and names a tab only when there are several', () => {
    const form = changeForm(changeForm(newForm(WECHAT, answer(), ''), 'digest', ''), 'title', '  Trimmed ');
    assert.deepEqual(requestOf('art_1', WECHAT, form), { artifact: 'art_1', to: 'mp', title: 'Trimmed', fields: { author: '', digest: '', cover: '', sourceUrl: '', comments: true, fansOnly: false }, mode: 'new' });
    assert.deepEqual(requestOf('art_1', GOOGLE, newForm(GOOGLE, answer(), WHOLE_DOC), { force: true }), { artifact: 'art_1', to: 'google', tab: 'all', title: 'A field guide', fields: {}, mode: 'new', force: true });
  });

  it('asks who can comment only while comments are open', () => {
    const names = (form: SendForm): string[] => shownFields(WECHAT, form).map((field) => field.name);
    const form = newForm(WECHAT, answer(), '');
    assert.deepEqual(names(form).slice(-2), ['comments', 'fansOnly']);
    assert.equal(names(changeForm(form, 'comments', false)).at(-1), 'comments');
    assert.deepEqual(shownFields(PROGRAM, newForm(PROGRAM, answer(), '')), PROGRAM.fields);
  });

  it('refuses a cover the daemon would not take', () => {
    assert.equal(uploadProblem({ type: 'image/png', size: UPLOAD_MAX }), null);
    assert.equal(uploadProblem({ type: 'image/png', size: UPLOAD_MAX + 1 }), 'sendOutCoverLarge');
    assert.equal(uploadProblem({ type: 'application/pdf', size: 10 }), 'sendOutCoverType');
  });

  it('has words of its own for every field of a service it knows, and a program’s as it gives them', () => {
    const form = newForm(PROGRAM, answer(), '');
    for (const info of SEND_PROVIDERS) for (const field of info.fields) assert.ok('key' in fieldWords({ provider: info.id }, field, form).label, `${info.id} ${field.name}`);
    assert.deepEqual(fieldWords({}, { ...PROGRAM.fields[0]!, help: 'Where it goes.' }, form), { label: { text: 'Section' }, hint: { text: 'Where it goes.' }, none: 'sendOutCoverNone' });
  });
});

describe('the form for a blog or website', () => {
  const last = { 'my-blog': { title: 'Shorter', fields: { digest: 'Before.', publish: true, series: 'field' }, at: AT, url: 'https://example.com/notes/a' } };
  const names = (target: SendTargetView, form: SendForm): string[] => shownFields(target, form).map((field) => field.name);
  const hintOf = (target: SendTargetView, form: SendForm, name = 'publish') => fieldWords(target, target.fields.find((field) => field.name === name)!, form).hint;

  it('has words for its fields in every language, and the site’s own for those the site asks for', () => {
    const form = newForm(SITE, answer(), '');
    const words = SITE.fields.filter((field) => field.name !== 'series').map((field) => fieldWords(SITE, field, form));
    const keys = words.flatMap(({ label, hint }) => [label, ...(hint ? [hint] : [])]).map((said) => ('key' in said ? said.key : assert.fail(said.text)));
    assert.equal(keys.length, 9);
    for (const key of keys) {
      for (const lang of LANGS) assert.ok(translate(lang, key), `${lang} ${key}`);
      assert.ok(Object.hasOwn(shellKo, key), `ko ${key}`);
    }
    assert.deepEqual(fieldWords(SITE, SITE.fields.at(-1)!, form), { label: { text: 'Series' }, hint: { text: 'The series it belongs to.' }, none: 'sendOutCoverNone' });
    // Without a cover it has none: not the first picture of the text, as at WeChat.
    assert.equal(fieldWords(SITE, SITE.fields.find((field) => field.name === 'cover')!, form).none, 'sendOutCoverNone');
  });

  it('shows and sends what is for a new post only when it makes one', () => {
    const form = newForm(SITE, answer({}, { last }), '');
    assert.equal(form.mode, 'update');
    assert.deepEqual(names(SITE, form), ['digest', 'tags', 'cover', 'slug', 'destination']);
    assert.deepEqual(Object.keys(requestOf('art_1', SITE, form).fields!), ['digest', 'tags', 'cover', 'slug', 'destination']);
    // Left empty, the address of a post that is there stays; only a new one gets its address from the site.
    assert.deepEqual([hintOf(SITE, form, 'slug'), hintOf(SITE, changeForm(form, 'mode', 'new'), 'slug')], [{ key: 'sendOutSlugKeep' }, { key: 'sendOutSlugHint' }]);
    // Not asked for, so not missing either.
    assert.equal(formProblem(SITE, changeForm(form, 'series', '')), null);

    const anew = changeForm(changeForm(form, 'mode', 'new'), 'publish', true);
    assert.deepEqual(names(SITE, anew).filter((name) => name === 'publish' || name === 'series'), ['publish', 'series']);
    assert.equal(requestOf('art_1', SITE, anew).fields!.publish, true);
    assert.deepEqual([formProblem(SITE, changeForm(anew, 'series', ''))?.code, formProblem(SITE, anew)], ['missing_field', null]);
    // Back to the update and here again: as the person left it.
    const again = changeForm(changeForm(anew, 'mode', 'update'), 'mode', 'new');
    assert.deepEqual([names(SITE, again), again.fields.publish], [names(SITE, anew), true]);
  });

  it('starts as a draft each time, also after one that was published at once', () => {
    const form = newForm(SITE, answer({}, { last }), '');
    assert.deepEqual([form.fields.publish, form.fields.series, form.fields.digest], [false, 'field', 'Before.']);
    let state = editForm(editForm(openPage(read(answer({}, { targets: [SITE] })), 'my-blog'), 'my-blog', 'publish', true), 'my-blog', 'series', 'field');
    state = withRun(withRun(state, run({ to: 'my-blog' })), run({ to: 'my-blog', state: 'done', endedAt: AT, result: { state: 'created', notes: [] } }));
    state = withFacts(state, '', answer({}, { targets: [SITE], last }));
    assert.deepEqual([state.forms['my-blog']?.mode, state.forms['my-blog']?.fields.publish], ['update', false]);
  });

  it('says what may become of a draft before it is sent', () => {
    const draft = newForm(SITE, answer(), '');
    const published = changeForm(draft, 'publish', true);
    const update = newForm(SITE, answer({}, { last }), '');
    const risks = (drafts: SendTargetView['drafts']) => [draft, published, update].map((form) => draftRisk(siteWith(drafts), form));
    assert.deepEqual(risks('yes'), [null, null, null]);
    assert.deepEqual(risks('unknown'), ['unknown', null, null]);
    assert.deepEqual(risks('no'), ['no', null, null]);
    const { drafts: _none, ...silent } = SITE;
    assert.equal(draftRisk(silent, draft), 'unknown', 'a site nobody asked yet');
    for (const other of [WECHAT, GOOGLE, PROGRAM]) assert.equal(draftRisk(other, newForm(other, answer(), '')), null, other.name);

    assert.deepEqual(hintOf(SITE, draft), { key: 'sendOutPublishHint' });
    // Not "the site keeps it as a draft" where that is not known.
    assert.deepEqual(hintOf(siteWith('unknown'), draft), { key: 'sendOutPublishAsk' });
    assert.deepEqual(hintOf(siteWith('no'), draft), { key: 'sendOutPublishNeeded' });
    assert.equal(hintOf(siteWith('no'), published), null);
  });

  it('says that a post an agent sends may be public where no draft is certain', () => {
    const hints = (view: SendTargetView): string[] => sendAgentHints(view);
    assert.deepEqual(hints({ ...SITE, agent: 'refused' }), ['sendAgentHint']);
    assert.deepEqual(hints({ ...siteWith('unknown'), agent: 'refused' }), ['sendAgentHint', 'sendAgentMayBePublic']);
    assert.deepEqual(hints({ ...siteWith('no'), agent: 'access' }), ['sendAgentAccess', 'sendAgentPublic']);
    assert.deepEqual(hints({ ...GOOGLE, agent: 'allowed' }), ['sendAgentHint']);
  });

  it('is called by its address when nobody gave it a name, so that two blogs can be told apart', () => {
    const { label } = sendProviderOf('micropub')!;
    assert.deepEqual(sendTargetTitle({ ...SITE, label }), { text: 'example.com' });
    assert.deepEqual(sendTargetTitle(SITE), { text: 'My blog' });
    assert.deepEqual(sendTargetTitle({ ...SITE, label, settings: {} }), { key: 'sendServiceMicropub' });
  });
});

describe('what a target’s page shows', () => {
  const now = Date.parse(AT) + 1000;
  it('is the form, or what is missing before it can be sent to', () => {
    assert.deepEqual(sendView(read(), WECHAT, t, now), { view: 'form', error: null });
    const out = { ...GOOGLE, ready: false, signIn: { ...GOOGLE.signIn!, state: 'out' as const } };
    const view = sendView({ ...read(), errors: { google: failure('needs_sign_in') } }, out, t, now);
    assert.equal(view.view, 'blocked');
    assert.equal(view.view === 'blocked' && view.state.state, 'sign_in');
    assert.equal(view.view === 'blocked' && view.error, null);
  });

  it('is the send while it runs, and what it made until that is put away', () => {
    let state = withRun(openPage(read(), 'mp'), run());
    assert.equal(sendView(state, WECHAT, t, now).view, 'running');
    state = withRun(state, run({ state: 'done', endedAt: AT, result: { state: 'draft', notes: [] } }));
    assert.equal(sendView(state, WECHAT, t, now + ENDED_SHOWN_MS * 2).view, 'done');
    state = openPage(leavePage(state), 'mp');
    assert.equal(sendView(state, WECHAT, t, now).view, 'form');
  });

  it('is the form with what went wrong after a send that failed or was cancelled', () => {
    const error = failure('rate_limited');
    const failed = withRun(read(), run({ state: 'failed', endedAt: AT, error }));
    assert.deepEqual(sendView(failed, WECHAT, t, now), { view: 'form', error });
    const cancelled = sendView(withRun(read(), run({ state: 'cancelled', endedAt: AT })), WECHAT, t, now);
    assert.equal(cancelled.view === 'form' && cancelled.error?.code, 'cancelled');
    // Long ago, and not seen here: nothing to say any more.
    assert.equal(shownRun(failed, 'mp', now + ENDED_SHOWN_MS * 2), null);
  });

  it('says how many files a send that failed left there, also after the form was mended, until one ends well', () => {
    const failed = { state: 'failed', endedAt: AT, error: failure('invalid_request', { field: 'author' }), kept: 12 } as const;
    let state = withRun(openPage(read(), 'mp'), run(failed));
    assert.equal(keptFiles(state, 'mp'), 12);
    state = editForm(state, 'mp', 'author', 'Ana');
    assert.equal(keptFiles(state, 'mp'), 12);
    assert.equal(keptFiles(state, 'feishu'), 0);
    const later = '2026-12-20T08:05:00.000Z';
    assert.equal(keptFiles(withRun(state, run({ id: 'run_2', startedAt: later })), 'mp'), 0);
    assert.equal(keptFiles(withRun(state, run({ id: 'run_2', startedAt: later, state: 'done', endedAt: later })), 'mp'), 0);
  });

  it('does not bring an ended send back to life with an older answer', () => {
    const done = withRun(read(), run({ state: 'done', endedAt: AT, result: { state: 'draft', notes: [] } }));
    assert.equal(withRun(done, run()), done);
    assert.equal(withRun(done, run({ id: 'run_0', startedAt: '2026-12-20T07:00:00.000Z' })), done);
    assert.equal(withRun(done, run({ id: 'run_2', startedAt: '2026-12-20T09:00:00.000Z' })).runs.mp?.id, 'run_2');
  });
});

describe('what the store keeps', () => {
  it('keeps a form that was filled in over a closed panel, and forgets a page nothing was done on', () => {
    const open = openPage(read(), 'mp');
    assert.equal(closePage(open).page, null);
    const filled = editForm(open, 'mp', 'author', 'Ana');
    assert.equal(closePage(filled).page, 'mp');
    assert.equal(openPage(leavePage(filled), 'mp').forms.mp?.fields.author, 'Ana');
    assert.equal(closePage(withRun(open, run())).page, 'mp');
  });

  it('comes back after a reload during a send: the runs come with the facts', () => {
    const state = openPage(read(answer({}, { runs: { mp: run({ step: 'pictures', done: 2, total: 5 }) } })), 'mp');
    assert.equal(sendView(state, WECHAT, t).view, 'running');
    assert.deepEqual(state.followed, ['run_1']);
  });

  it('gives the row the keyboard back', () => {
    assert.equal(leavePage(openPage(read(), 'feishu')).left, 'feishu');
  });

  it('drops an error when what caused it changes', () => {
    const open = openPage(read(), 'mp');
    const wrong = { ...open, errors: { mp: failure('too_large', { field: 'title', limit: 64, actual: 70 }) } };
    assert.ok(editForm(wrong, 'mp', 'author', 'Ana').errors.mp);
    assert.equal(editForm(wrong, 'mp', 'title', 'Short').errors.mp, undefined);
    const gone = withRun(open, run({ state: 'failed', endedAt: new Date().toISOString(), error: failure('previous_gone') }));
    assert.equal(shownRun(editForm(gone, 'mp', 'mode', 'new'), 'mp'), null);
  });

  it('follows the doc: tabs that are gone, targets that are gone', () => {
    const two = answer({ tabs: TABS });
    let state = withFacts({ ...withFacts(EMPTY_SEND, TWO, two), tab: TWO }, ONE, two);
    state = editForm(openPage(state, 'mp'), 'mp', 'tab', ONE);
    assert.deepEqual([state.tab, state.forms.mp?.tab], [TWO, ONE]);
    const less = withFacts(state, '', answer({}, { targets: [GOOGLE] }));
    assert.deepEqual([less.tab, less.page, Object.keys(less.parts), Object.keys(less.forms)], ['', null, [''], []]);
  });

  it('forgets "not signed in" once the person signed in', () => {
    const out = { ...GOOGLE, ready: false, signIn: { ...GOOGLE.signIn!, state: 'expired' as const } };
    const before = { ...read(answer({}, { targets: [out] })), errors: { google: failure('needs_sign_in') }, signIns: { google: 'https://accounts.example/x' } };
    const after = withFacts(before, '', answer({}, { targets: [GOOGLE] }), { changed: true });
    assert.deepEqual([after.errors, after.signIns], [{}, {}]);
    // The daemon had not noticed that the sign-in ended: another read alone does not end the new one.
    const still = { ...read(), signIns: { google: 'https://accounts.example/x' } };
    assert.ok(withFacts(still, '', answer()).signIns.google);
    assert.equal(withFacts(still, '', answer(), { changed: true }).signIns.google, undefined);
  });

  it('starts the next send with what was sent', () => {
    const filled = editForm(openPage(read(), 'mp'), 'mp', 'title', 'Mine');
    const done = withRun(withRun(filled, run()), run({ state: 'done', endedAt: AT, result: { state: 'draft', notes: [] } }));
    const after = withFacts(done, '', answer({}, { last: { mp: { title: 'Mine', fields: {}, at: AT } } }));
    assert.deepEqual([after.forms.mp?.title, after.forms.mp?.mode], ['Mine', 'update']);
  });

  it('keeps the picture uploaded here for the next send, which the daemon does not name', () => {
    const picked = editForm(editForm(openPage(read(), 'mp'), 'mp', 'author', 'Ana'), 'mp', 'cover', 'upload/1');
    const done = withRun(withRun(picked, run()), run({ state: 'done', endedAt: AT, result: { state: 'draft', notes: [] } }));
    const after = withFacts(done, '', answer({}, { last: { mp: { title: 'Mine', fields: { author: 'Ana' }, at: AT } } }));
    assert.deepEqual([after.forms.mp?.fields.cover, after.forms.mp?.touched, after.forms.mp?.mode], ['upload/1', ['cover'], 'update']);
  });
});

describe('a send in words', () => {
  it('has words for every step, and shows a program’s own', () => {
    for (const lang of LANGS) for (const step of STEPS) {
      const words = stepWords({ step });
      assert.ok('key' in words && words.key !== 'sendOutStepStart' && translate(lang, words.key), `${lang} ${step}`);
    }
    assert.deepEqual(stepWords({ step: 'upload', stepText: 'Building the site' }), { text: 'Building the site' });
    assert.equal(stepShare({ done: 2, total: 8 }), 0.25);
    assert.equal(stepShare({ done: 2 }), null);
  });

  it('says what it made and where to look at it', () => {
    const draft = run({ state: 'done', result: { state: 'draft', notes: [] } });
    assert.equal(resultWords(draft, WECHAT), 'sendOutDrafted');
    assert.equal(resultLink(draft, WECHAT), 'https://mp.weixin.qq.com/');
    assert.equal(resultWords(run({ result: { state: 'updated', notes: [] } }), GOOGLE), 'sendOutUpdated');
    assert.equal(resultLink(run({ result: { state: 'created', url: 'https://docs.google.com/document/d/1', notes: [] } }), GOOGLE), 'https://docs.google.com/document/d/1');
    assert.equal(resultLink(run({ result: { state: 'created', url: 'javascript:alert(1)', notes: [] } }), PROGRAM), '');
    assert.deepEqual([openWords(draft, WECHAT), openWords(run({ result: { state: 'created', notes: [] } }), GOOGLE)], ['sendOutOpenDrafts', 'sendOutOpen']);
  });

  it('says of a site’s post whether it is a draft or published, and asks to look when that is not certain', () => {
    const made = (state: 'draft' | 'created' | 'updated', url?: string): SendRun => run({ to: 'my-blog', state: 'done', result: { state, ...(url ? { url } : {}), notes: [] } });
    const words = (drafts: SendTargetView['drafts']) => (['draft', 'created', 'updated'] as const).map((state) => resultWords(made(state), siteWith(drafts)));
    assert.deepEqual(words('yes'), ['sendOutSiteDrafted', 'sendOutPublished', 'sendOutUpdated']);
    assert.deepEqual(words('unknown'), ['sendOutSiteDraftSent', 'sendOutPublished', 'sendOutUpdated']);
    assert.equal(translate('en', 'sendOutSiteDrafted', { target: 'My blog' }), 'Saved as a draft at My blog.');
    assert.deepEqual((['draft', 'created', 'updated'] as const).map((state) => draftUnsure(made(state), siteWith('unknown'))), [true, false, false]);
    assert.deepEqual([draftUnsure(made('draft'), SITE), draftUnsure(made('draft'), WECHAT)], [false, false]);
    // The draft itself is opened, not a place where drafts are.
    assert.equal(openWords(made('draft'), SITE), 'sendOutOpen');
    assert.equal(resultLink(made('draft', 'https://example.com/?p=12'), SITE), 'https://example.com/?p=12');
    assert.equal(resultLink(made('draft'), SITE), 'https://example.com/');
  });

  it('counts what was left out in the person’s words, and shows what it does not know as it came', () => {
    const groups = noteGroups([{ code: 'dropped', what: 'image', count: 1 }, { code: 'dropped', what: 'image (not available here)', count: 2 }, { code: 'kept_as_text', what: 'video', count: 1 }, { code: 'warning', what: 'Mind the gap.', count: 1 }]);
    assert.deepEqual(groups, [
      { code: 'dropped', title: 'sendOutLeftOut', lines: [{ what: { key: 'sendOutNoteImage' }, count: 3 }] },
      { code: 'kept_as_text', title: 'sendOutSimplified', lines: [{ what: { key: 'sendOutNoteVideo' }, count: 1 }] },
      { code: 'warning', title: 'sendOutCheck', lines: [{ what: { text: 'Mind the gap.' }, count: 1 }] },
    ]);
    const source = noteGroups([{ code: 'kept_as_text', what: 'diagram (its source)', count: 2 }, { code: 'kept_as_text', what: 'formula (its source)', count: 1 }]);
    assert.deepEqual(source.flatMap(({ lines }) => lines), [{ what: { key: 'sendOutNoteDiagram' }, count: 2 }, { what: { key: 'sendOutNoteFormula' }, count: 1 }]);
    const site = noteGroups([{ code: 'kept_as_text', what: 'video (the site did not take the file)', count: 1 }, { code: 'kept_as_text', what: 'merged cells (Markdown)', count: 3 }]);
    assert.deepEqual(site.flatMap(({ lines }) => lines), [{ what: { key: 'sendOutNoteVideoRefused' }, count: 1 }, { what: { key: 'sendOutNoteMergedCells' }, count: 3 }]);
  });
});

describe('a failure', () => {
  it('has words in every language for every code', () => {
    for (const provider of ['wechat', 'micropub']) for (const lang of LANGS) for (const code of SEND_ERROR_CODES) {
      const words = sendErrorWords(failure(code, { limit: 64, actual: 70, ip: '203.0.113.7' }), { target: 'Field Notes', provider });
      const text = sendText(words, (key, params) => translate(lang, key, params));
      assert.ok(words.key && text && !text.includes('{'), `${lang} ${code}: ${text}`);
      if (lang !== 'en') assert.notEqual(text, sendText(words, (key, params) => translate('en', key, params)), `${lang} ${code}`);
    }
  });

  it('offers what helps with it', () => {
    const there = 'https://docs.google.com/document/d/1';
    const of = (error: SendError, setting = false): string[] => remediesOf(error, { there, setting });
    assert.deepEqual(of(failure('needs_sign_in')), ['signin', 'settings']);
    assert.deepEqual(of(failure('bad_credentials')), ['settings']);
    assert.deepEqual(of(failure('ip_not_allowed', { ip: '203.0.113.7' })), ['ip', 'settings']);
    assert.deepEqual(of(failure('ip_not_allowed')), ['settings']);
    assert.deepEqual(of(failure('remote_changed')), ['force', 'look']);
    assert.deepEqual(of(failure('previous_gone')), ['new']);
    assert.deepEqual(of(failure('uncertain')), ['look']);
    assert.deepEqual(of(failure('rate_limited')), []);
    // A setting of the target is wrong: Settings, whatever the code.
    assert.deepEqual(of(failure('invalid_request', { field: 'folder' }), true), ['settings']);
    // Cancelled before it reached the service, or perhaps after.
    assert.deepEqual(of(failure('cancelled')), []);
    assert.deepEqual(of(failure('cancelled', undefined, 'Look there first.')), ['look']);
  });

  it('looks at the last one, or at the list when another may have been made', () => {
    const last = { last: { google: { title: 'x', fields: {}, at: AT, url: 'https://docs.google.com/document/d/1' } } };
    assert.equal(lookAt(GOOGLE, last, failure('remote_changed')), 'https://docs.google.com/document/d/1');
    assert.equal(lookAt(GOOGLE, last, failure('uncertain')), 'https://docs.google.com/document/');
    assert.equal(lookAt({ ...FEISHU, settings: { region: 'lark' } }, null), 'https://www.larksuite.com/drive/');
    assert.equal(lookAt(PROGRAM, null, failure('uncertain')), '');
    // A site: the last post, else its front page, wherever its endpoint is.
    const post = { last: { 'my-blog': { title: 'x', fields: {}, at: AT, url: 'https://example.com/notes/a' } } };
    assert.equal(lookAt(SITE, post, failure('remote_changed')), 'https://example.com/notes/a');
    assert.equal(lookAt(SITE, post, failure('uncertain')), 'https://example.com/');
    assert.equal(lookAt({ ...SITE, settings: { endpoint: 'http://localhost:4321/api/micropub?x=1' } }, null), 'http://localhost:4321/');
    assert.equal(lookAt({ ...SITE, settings: { endpoint: 'javascript:alert(1)' } }, null), '');
  });

  it('keeps the daemon’s code, words and data', () => {
    assert.deepEqual(sendErrorOf({ code: 'busy', message: 'm', fix: 'f', current: { field: 'title' } }), { code: 'busy', message: 'm', fix: 'f', data: { field: 'title' } });
    assert.deepEqual(sendErrorOf(new Error('broken')), { code: 'error', message: 'broken' });
  });
});

describe('the calls behind it', () => {
  type Answer = { status?: number; body: unknown };
  const calls: { route: string; query: URLSearchParams; body: unknown }[] = [];
  let answers: (route: string, query: URLSearchParams) => Answer;
  let actions: typeof import('../src/shell/send-actions.ts');
  let useShell: typeof import('../src/shell/store.ts')['useShell'];
  const place = { hash: '', origin: 'http://127.0.0.1:4999' };
  const realFetch = globalThis.fetch;

  before(async () => {
    Object.defineProperty(globalThis, 'location', { value: place, configurable: true, writable: true });
    const page = Object.assign(new EventTarget(), { location: place, open: () => null });
    Object.defineProperty(globalThis, 'window', { value: Object.assign(page, { parent: page, top: page }), configurable: true, writable: true });
    globalThis.fetch = (async (input: string, init?: RequestInit) => {
      const url = new URL(input, place.origin);
      const route = url.pathname.replace('/api/open-artifacts.', '');
      calls.push({ route, query: url.searchParams, body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body });
      const { status = 200, body } = answers(route, url.searchParams);
      return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    actions = await import('../src/shell/send-actions.ts');
    ({ useShell } = await import('../src/shell/store.ts'));
  });
  afterEach(() => {
    calls.length = 0;
    place.hash = '';
    // A send of the last test is not asked about any more.
    useShell.setState({ boot: null, send: EMPTY_SEND, shareOpen: false });
  });
  after(() => {
    globalThis.fetch = realFetch;
  });
  const open = (): void => useShell.setState({ boot: { id: 'art_1', type: 'docs' } as ShellBoot, report: {}, send: EMPTY_SEND, shareOpen: true, sharePage: 'export' });
  const state = (): SendState => useShell.getState().send;

  it('reads the tab the doc shows, and the first one when that is gone', async () => {
    open();
    place.hash = `#${TWO}.b-1`;
    let tabs = TABS;
    answers = (_route, query) => {
      const tab = query.get('tab') ?? tabs[0]!.id;
      return tabs.some((entry) => entry.id === tab) ? { body: answer({ title: tab, tabs }) } : { status: 404, body: { code: 'not_found', message: 'no such tab' } };
    };
    await actions.loadSend();
    assert.deepEqual(calls.map((call) => call.query.get('tab')), [null, TWO]);
    assert.deepEqual([state().tab, state().parts[TWO]?.facts.title, state().targets?.length], [TWO, TWO, 4]);
    // The doc is known now: one call, until the tab is gone.
    calls.length = 0;
    await actions.loadSend();
    assert.deepEqual(calls.map((call) => call.query.get('tab')), [TWO]);
    tabs = [TABS[0]!, { id: '1a2b3c4d-0003', name: 'New' }];
    await actions.loadSend();
    assert.equal(state().tab, ONE);
    assert.equal(state().targets?.length, 4);
  });

  it('has no group for a type that cannot be sent, an older daemon, or a page that is not the person’s', async () => {
    for (const refusal of [{ status: 400, body: { code: 'unsupported', message: 'no' } }, { status: 404, body: { code: 'not_found', message: 'no' } }]) {
      open();
      answers = () => refusal;
      await actions.loadSend();
      assert.equal(state().targets, null);
    }
    calls.length = 0;
    useShell.setState({ boot: { id: 'art_1', type: 'docs', cloud: {} } as ShellBoot });
    await actions.loadSend();
    assert.equal(calls.length, 0);
  });

  it('checks the form first, then sends it and follows the send to its end', async () => {
    open();
    answers = (route) => (route === 'send.start' ? { body: run() } : { body: answer() });
    await actions.loadSend();
    actions.openSendPage('mp');
    await actions.changeSend('mp', 'title', '长'.repeat(70));
    calls.length = 0;
    await actions.startSend('mp');
    assert.equal(calls.length, 0);
    assert.equal(state().errors.mp?.data?.field, 'title');

    await actions.changeSend('mp', 'title', 'Short');
    await actions.startSend('mp');
    assert.equal(calls[0]?.route, 'send.start');
    assert.equal((calls[0]?.body as { title?: string }).title, 'Short');
    assert.equal(state().runs.mp?.state, 'running');
    assert.deepEqual(state().busy, {});
    actions.onSendProgress(run({ state: 'done', endedAt: AT, result: { state: 'draft', notes: [] } }));
    assert.equal(sendView(state(), WECHAT, t).view, 'done');
  });

  it('sends a site nothing new before the person has seen that it may be public', async () => {
    let drafts: SendTargetView['drafts'] = 'unknown';
    const last = { 'my-blog': { title: 'Shorter', fields: { series: 'field' }, at: AT, url: 'https://example.com/notes/a' } };
    answers = (route) => (route === 'send.start' ? { status: 409, body: { code: 'previous_gone', message: 'gone' } } : { body: answer({}, { targets: [siteWith(drafts)], last }) });
    const sent = (): string[] => calls.filter((call) => call.route === 'send.start').map((call) => (call.body as { mode: string }).mode);
    const gone = async (): Promise<void> => {
      open();
      await actions.loadSend();
      actions.openSendPage('my-blog');
      await actions.startSend('my-blog');
      assert.equal(state().errors['my-blog']?.code, 'previous_gone');
      calls.length = 0;
      actions.sendAsNew('my-blog');
      assert.deepEqual([state().forms['my-blog']?.mode, state().errors['my-blog']], ['new', undefined]);
    };
    await gone();
    assert.deepEqual(sent(), [], 'the form shows the notice first');
    await actions.startSend('my-blog');
    assert.deepEqual(sent(), ['new'], 'and is no obstacle');

    drafts = 'no';
    await gone();
    await actions.startSend('my-blog');
    assert.deepEqual(sent(), [], 'it keeps no drafts');
    await actions.changeSend('my-blog', 'publish', true);
    await actions.startSend('my-blog');
    assert.deepEqual(sent(), ['new']);

    // Nothing to say: sent at once, as anywhere else.
    drafts = 'yes';
    await gone();
    assert.deepEqual(sent(), ['new']);
  });

  it('starts the next send of another tab with what was sent from it, with the panel closed meanwhile', async () => {
    open();
    place.hash = `#${ONE}`;
    const last: Record<string, SendFactsResponse['last']> = {};
    answers = (route, query) => (route === 'send.start' ? { body: run({ id: 'run_5' }) } : { body: answer({ tabs: TABS }, { last: last[query.get('tab') ?? ONE] ?? {} }) });
    await actions.loadSend();
    actions.openSendPage('mp');
    await actions.changeSend('mp', 'tab', TWO);
    await actions.startSend('mp');
    useShell.getState().closeShare();
    actions.leaveSendPage();
    last[TWO] = { mp: { title: 'A field guide', fields: {}, at: AT } };
    calls.length = 0;
    actions.onSendProgress(run({ id: 'run_5', state: 'done', endedAt: AT, result: { state: 'draft', notes: [] } }));
    for (let i = 0; i < 20 && state().forms.mp?.mode !== 'update'; i++) await new Promise((done) => setImmediate(done));
    assert.deepEqual([state().forms.mp?.tab, state().forms.mp?.mode], [TWO, 'update']);
    actions.openSendPage('mp');
    assert.deepEqual([state().forms.mp?.tab, sendView(state(), WECHAT, t).view], [TWO, 'done']);
    // Closed on its result: that was read.
    useShell.getState().closeShare();
    assert.deepEqual([state().page, state().putAway.mp], [null, 'run_5']);
  });

  it('shows a refusal where it is, with the daemon’s data', async () => {
    open();
    answers = (route) => (route === 'send.start' ? { status: 409, body: { code: 'missing_field', message: 'A cover is needed.', data: { field: 'cover' } } } : { body: answer() });
    await actions.loadSend();
    actions.openSendPage('mp');
    await actions.startSend('mp');
    assert.equal(errorField(state().errors.mp ?? null, WECHAT), 'cover');
  });

  it('has no "Send to" once the daemon says this cannot be sent, and no error for it', async () => {
    open();
    let sendable = true;
    const no = { status: 409, body: { code: 'unsupported', message: 'This artifact cannot be sent.' } };
    answers = (route) => (route === 'send.start' || !sendable ? no : { body: answer() });
    await actions.loadSend();
    actions.openSendPage('mp');
    sendable = false;
    await actions.startSend('mp');
    assert.deepEqual([state().targets, state().page, state().errors], [null, null, {}]);
    // Refused although it is offered: said on its page.
    sendable = true;
    await actions.loadSend();
    actions.openSendPage('mp');
    await actions.startSend('mp');
    assert.equal(state().errors.mp?.code, 'unsupported');
  });

  it('says that signing in happens on the computer itself when the page is open on another device', async () => {
    open();
    answers = (route) => (route === 'send.signin' ? { status: 403, body: { code: 'not_granted', message: 'Sign in on the computer Open Artifacts runs on.' } } : { body: answer() });
    await actions.loadSend();
    await actions.signInSend('google');
    const error = state().errors.google!;
    assert.deepEqual([sendErrorWords(error, { target: 'Google Docs', provider: 'google' }), state().signIns], [{ text: t('sendSignInHere') }, {}]);
  });

  it('lets agents send to one target from its page, and says why when that is refused', async () => {
    open();
    const with_ = (agent: SendTargetView['agent']): SendTargetView[] => [{ ...WECHAT, agent: 'draft' }, { ...GOOGLE, agent }];
    answers = (route) => ({ body: route === 'send.agent' ? { targets: with_('allowed'), providers: [] } : answer({}, { targets: with_('refused') }) });
    await actions.loadSend();
    const agentOf = (name: string): SendTargetView['agent'] => state().targets?.find((target) => target.name === name)?.agent;
    await actions.letAgentsSend('google', true);
    assert.deepEqual(calls.at(-1), { route: 'send.agent', query: calls.at(-1)!.query, body: { name: 'google', allowed: true } });
    assert.deepEqual([agentOf('google'), agentOf('mp'), state().busy], ['allowed', 'draft', {}]);
    answers = () => ({ status: 403, body: { code: 'not_granted', message: 'Not from here.' } });
    await actions.letAgentsSend('google', false);
    assert.deepEqual([agentOf('google'), state().errors.google?.message], ['allowed', 'Not from here.']);
  });

  it('asks about a send whose events do not come, and says that it may have arrived when nobody knows', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    open();
    answers = (route) => (route === 'send.run' ? { status: 404, body: { code: 'not_found', message: 'no such send' } } : { body: answer({}, { runs: { mp: run({ id: 'run_9' }) } }) });
    await actions.loadSend();
    actions.openSendPage('mp');
    context.mock.timers.tick(4000);
    for (let i = 0; i < 20 && state().runs.mp?.state === 'running'; i++) await new Promise((done) => setImmediate(done));
    assert.equal(state().runs.mp?.error?.code, 'uncertain');
  });

  it('keeps nothing of one artifact for the next', async () => {
    open();
    answers = () => ({ body: answer() });
    await actions.loadSend();
    useShell.getState().setBoot({ id: 'art_2', type: 'docs' } as ShellBoot);
    assert.equal(state(), EMPTY_SEND);
  });
});

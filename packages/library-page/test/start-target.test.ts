/**
 * Who a template's start form hands the new artifact to: what its picker lists, which one it opens on, what it keeps of
 * the choice, and what the host is told; and the line a person can type in a conversation instead, as the form fills in.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { handOverPick, type HandOverChoices } from '../src/hand-over.ts';
import { en, fill, zh, type Key, type Translate } from '../src/i18n.ts';
import { cardTypeUrl, tileTypeUrl } from '../src/gallery/template-prompt.ts';
import { commandName, startCommand } from '../src/start-command.ts';
import { initialStartForm, startFormView, type StartFormState } from '../src/start-form.ts';
import { HERE, pickTarget, readTarget, saveTarget, startTargets, startTo, type StartTarget } from '../src/start-target.ts';
import type { TypeTile } from '../src/library/index.ts';

const choices = (over: Partial<HandOverChoices> = {}): HandOverChoices => ({ sessions: [], apps: [], links: [], recent: [], idle: [], ...over });
const session = { key: 'claude-code:a', label: 'Claude Code · Site', app: 'Claude Code', name: 'Site', running: false };
const recent = { key: 'codex:b', label: 'Codex · Header', app: 'Codex', name: 'Header', running: false, seenAt: '2026-12-24T08:00:00.000Z' };
const auto = { adapter: 'profile:antigravity', harness: 'antigravity', label: 'Antigravity', models: true };
const link = { adapter: 'link:claude-code:desktop', harness: 'claude-code', label: 'Claude' };
const terminal = { adapter: 'link:claude-code:terminal', harness: 'claude-code', label: 'Claude Code' };

describe('who a start form hands the artifact to', () => {
  it('lists open sessions, apps that start by themselves, apps to open, and copy last; an empty group is left out', () => {
    const groups = startTargets(choices({ sessions: [session], recent: [recent], apps: [auto], links: [link, terminal] }));
    assert.deepEqual(
      groups.map((g) => [g.kind, g.targets.map((x) => x.id)]),
      [
        ['session', ['session:claude-code:a', 'session:codex:b']],
        ['app', ['app:antigravity']],
        ['link', ['link:claude-code:desktop', 'link:claude-code:terminal']],
        ['copy', ['copy']],
      ],
    );
    assert.deepEqual(groups[0]!.targets[1], { kind: 'session', id: 'session:codex:b', ...recent });
    assert.deepEqual(startTargets(null).map((g) => g.kind), ['copy']);
    assert.deepEqual(startTargets(choices()).map((g) => g.kind), ['copy']);
  });

  it('opens on the one used last, else an app that starts by itself, else one to open, else copy; never on a session', () => {
    const all = startTargets(choices({ sessions: [session], apps: [auto], links: [link, terminal] }));
    assert.equal(pickTarget(all, '', null)?.id, 'app:antigravity');
    assert.equal(pickTarget(all, '', 'link:claude-code:terminal')?.id, 'link:claude-code:terminal');
    assert.equal(pickTarget(all, '', 'copy')?.id, 'copy');
    assert.equal(pickTarget(all, '', 'link:gone:x')?.id, 'app:antigravity', 'the one used last is not offered any more');
    assert.equal(pickTarget(all, '', 'session:claude-code:a')?.id, 'app:antigravity', 'a session is never picked by itself');
    assert.equal(pickTarget(startTargets(choices({ sessions: [session], links: [link] })), '', null)?.id, link.adapter);
    assert.equal(pickTarget(startTargets(choices({ sessions: [session] })), '', null)?.id, 'copy');
  });

  it('an app without the plugin is offered, marked, and never picked by itself unless it was used last', () => {
    const bare = { ...link, pluginMissing: true as const };
    const groups = startTargets(choices({ links: [bare, terminal] }));
    assert.deepEqual(groups[0]!.targets.map((target) => target.kind === 'link' && target.pluginMissing), [true, undefined]);
    assert.equal(pickTarget(groups, '', null)?.id, terminal.adapter);
    assert.equal(pickTarget(startTargets(choices({ links: [bare] })), '', null)?.id, 'copy');
    assert.equal(pickTarget(groups, '', bare.adapter)?.id, bare.adapter);
    assert.equal(pickTarget(groups, bare.adapter, null)?.id, bare.adapter);
    // The artifact's page: after everyone else.
    assert.equal(handOverPick(choices({ links: [bare], recent: [recent] }), ''), `session:${recent.key}`);
    assert.equal(handOverPick(choices({ links: [bare] }), ''), `app:${bare.adapter}`);
  });

  it('keeps to the one picked in this form, and to none once it is gone', () => {
    const all = startTargets(choices({ sessions: [session], apps: [auto] }));
    assert.equal(pickTarget(all, 'session:claude-code:a', 'copy')?.id, 'session:claude-code:a');
    assert.equal(pickTarget(startTargets(choices({ apps: [auto] })), 'session:claude-code:a', 'copy'), null);
  });

  it('in the side panel of a conversation there is that conversation alone, and it is not kept for other forms', () => {
    const kept = new Map<string, string>();
    saveTarget({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }, HERE);
    assert.equal(kept.size, 0);
    assert.deepEqual(startTo(HERE, { model: 'm1', effort: 'high' }), { kind: 'here' });
    assert.equal(zh['start.submitHere'], '在这个对话里开始');
  });

  it('keeps the choice, never a session, and stands a storage that does not answer', () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const groups = startTargets(choices({ sessions: [session], links: [link] }));
    const [one, two] = groups.flatMap((g) => g.targets) as [StartTarget, StartTarget];
    assert.equal(readTarget(storage), null);
    saveTarget(storage, two);
    assert.equal(readTarget(storage), link.adapter);
    saveTarget(storage, one);
    assert.equal(readTarget(storage), link.adapter);
    const closed = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    assert.equal(readTarget(closed), null);
    assert.doesNotThrow(() => saveTarget(closed, two));
    assert.equal(readTarget(null), null);
  });

  it('tells the host who, with the model only for a new session it starts', () => {
    const by = Object.fromEntries(startTargets(choices({ sessions: [session], apps: [auto], links: [link] })).flatMap((g) => g.targets).map((x) => [x.kind, x])) as Record<StartTarget['kind'], StartTarget>;
    assert.deepEqual(startTo(by.session, { model: 'm', effort: 'high' }), { kind: 'session', key: session.key, label: session.label });
    assert.deepEqual(startTo(by.app, { model: 'm', effort: 'high' }), { kind: 'app', adapter: auto.adapter, label: 'Antigravity', model: 'm', effort: 'high' });
    assert.deepEqual(startTo(by.app, { model: '', effort: '' }), { kind: 'app', adapter: auto.adapter, label: 'Antigravity' });
    assert.deepEqual(startTo(by.link), { kind: 'link', adapter: link.adapter, label: 'Claude' });
    assert.deepEqual(startTo(by.copy), { kind: 'copy' });
  });
});

describe('the line to type in a conversation', () => {
  const words = (table: Record<Key, string>): Translate => (key, params) => fill(table[key], params);
  const tile: TypeTile = {
    id: 'podcast-digest',
    title: 'Podcast digest',
    description: '',
    base: ['docs', 'slides'],
    inputs: [
      { id: 'source', label: 'Link or transcript', type: 'source', required: true },
      { id: 'language', label: 'Output language', type: 'select', options: ['Match my language', 'Simplified Chinese', 'English'], default: 'Match my language' },
      { id: 'length', label: 'Length', type: 'select', options: ['short', 'long'], default: 'short' },
      { id: 'shots', label: 'Screenshots', type: 'boolean', default: true },
      { id: 'notes', label: 'Notes', type: 'text' },
    ],
    templates: [
      { id: 'both', name: 'Digest and transcript', prompt: 'x' },
      { id: 'one', name: 'Digest only', prompt: 'y' },
    ],
    i18n: { 'zh-CN': { name: '播客精华与文稿', inputs: { source: { label: '链接或逐字稿' }, language: { label: '输出语言', options: { English: '英文' } }, length: { label: '长短', options: { long: '长' } }, shots: { label: '视频截图' } }, templates: { one: { name: '只要精华' } } } },
  };
  const made = (table: Record<Key, string>, over: Partial<StartFormState> = {}, type = 'podcast-digest') => {
    const view = startFormView(tile, table === zh ? 'zh-CN' : 'en');
    const state = initialStartForm(view);
    return startCommand(words(table), view, { ...state, ...over, values: { ...state.values, language: 'Match my language', ...over.values } }, type);
  };

  it('starts as the template and where the material goes, with nothing the template does by itself', () => {
    assert.deepEqual(made(zh), { text: '/open-artifacts podcast-digest <链接或逐字稿>', files: [] });
    assert.equal(made(en, {}, 'podcast-digest@open-artifacts').text, '/open-artifacts podcast-digest@open-artifacts <Link or transcript>');
  });

  it("names a marketplace's template by its entry, installed or not, and any other by its id here", () => {
    const entry = 'podcast-digest@open-artifacts';
    const listed = { key: entry, source: { kind: 'marketplace' }, local: null } as Parameters<typeof cardTypeUrl>[0];
    assert.equal(commandName(cardTypeUrl(listed)!), entry, 'not installed: its card');
    assert.equal(commandName(tileTypeUrl({ id: 'podcast-digest', entry })), entry, 'installed: its tile');
    assert.equal(commandName(tileTypeUrl({ id: 'my-digest', entry })), entry, 'installed under another id');
    assert.equal(commandName(tileTypeUrl({ id: 'my-template' })), 'my-template', "the person's own");
  });

  it('follows the form: the material, then only what was changed, then what else they want', () => {
    const over = { prompt: 'one', base: 'slides', values: { source: ' https://youtu.be/x ', language: 'English', length: 'long', shots: false }, note: '给销售看' };
    assert.equal(made(zh, over).text, '/open-artifacts podcast-digest https://youtu.be/x 做什么：只要精华；做成：幻灯片；输出语言：英文；长短：长；视频截图：否；给销售看');
    assert.equal(made(en, { ...over, note: 'for sales' }).text, '/open-artifacts podcast-digest https://youtu.be/x What to make: Digest only; Make it as: Slides; Output language: English; Length: long; Screenshots: no; for sales');
    // Picking the first concrete start prompt away from Auto is also included.
    assert.equal(made(en, { prompt: 'both', values: { source: 'https://youtu.be/x' } }).text, '/open-artifacts podcast-digest https://youtu.be/x What to make: Digest and transcript');
    // Clearing a concrete select default back to Auto says Auto.
    assert.equal(made(en, { values: { source: 'https://youtu.be/x', length: '' } }).text, '/open-artifacts podcast-digest https://youtu.be/x Length: Auto');
  });

  it('puts a long text after the line, and says so; several are told apart', () => {
    const transcript = 'A: hi\nB: hello';
    assert.equal(made(zh, { values: { source: transcript } }).text, `/open-artifacts podcast-digest 链接或逐字稿：见下面\n\n${transcript}`);
    assert.equal(made(en, { values: { source: transcript }, note: 'One\nTwo' }).text, `/open-artifacts podcast-digest Link or transcript: below; Also: below\n\nLink or transcript:\n${transcript}\n\nAlso:\nOne\nTwo`);
  });

  it('names the files it cannot carry, and then asks for no material', () => {
    assert.deepEqual(made(zh, { files: { source: [new File(['x'], 'talk.srt')] } }), { text: '/open-artifacts podcast-digest 另附文件：talk.srt', files: ['talk.srt'] });
  });

  it('asks a template with no fields what to make', () => {
    const view = startFormView({ id: 'blank', title: 'Blank', description: '' }, 'en');
    const state = initialStartForm(view);
    assert.equal(startCommand(words(en), view, state, 'blank').text, '/open-artifacts blank <What to make>');
    assert.equal(startCommand(words(en), view, { ...state, note: 'A poster' }, 'blank').text, '/open-artifacts blank A poster');
  });
});

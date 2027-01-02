/**
 * Making and sharing templates on the home page, the parts that run without a DOM: "Make a template"'s prompt in each
 * language, a template's "Copy prompt" (its address and output language),
 * which types Export offers and what it asks the daemon, and the zip it downloads.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AUTHORING_GUIDE_URL, LIBRARY_ROUTES } from '@openartifactsai/protocol';
import { makeTemplatePrompt } from '../src/gallery/make-template.ts';
import { cardTypeUrl, changePromptLanguage, entryOfInstall, templatePrompt, tileTypeUrl } from '../src/gallery/template-prompt.ts';
import { typeTiles } from '../src/library/shape.ts';
import { en, fill, ptBR, zh, type Key, type Translate } from '../src/i18n.ts';
import { SETTINGS_ROUTES } from '../src/library/settings-routes.ts';
import { canExport, packBody, zipBytes } from '../src/settings/type-export.ts';

const translate =
  (words: Record<Key, string>): Translate =>
  (key, params) =>
    fill(words[key], params);

describe('Make a template', () => {
  for (const [lang, words] of [['en', en], ['zh', zh], ['pt-BR', ptBR]] as const) {
    it(`asks the agent for the whole template, in ${lang}`, () => {
      const prompt = makeTemplatePrompt(translate(words as Record<Key, string>), '  A weekly report deck from my notes.  \n');
      assert.ok(prompt.includes('A weekly report deck from my notes.'), prompt);
      assert.ok(!prompt.includes('notes.  '), 'the sentence is trimmed');
      assert.ok(prompt.includes('/open-artifacts new-template'));
      assert.ok(prompt.includes('reference/new-template.md'));
      assert.ok(prompt.includes(AUTHORING_GUIDE_URL['new-template']));
      assert.ok(prompt.includes('open-artifacts types check <id> --for-share'));
      // Nothing left for the person to fill in.
      assert.doesNotMatch(prompt, /\{\w+\}/);
      assert.ok(prompt.includes('\n\n'), 'the sentence stands on its own line');
    });
  }

  it('links the guide in the page’s language', () => {
    assert.equal(en['makeTemplate.guideUrl'], 'https://open-artifacts.ai/docs/templates/');
    assert.equal(zh['makeTemplate.guideUrl'], 'https://open-artifacts.ai/zh/docs/templates/');
  });
});

describe('Copy prompt', () => {
  const official = { kind: 'marketplace', name: 'open-artifacts', official: true } as const;

  it('names a marketplace template by its entry, installed or not, and any other by its id here', () => {
    assert.equal(cardTypeUrl({ key: 'xhs-book-cards@open-artifacts', source: official, local: null }), 'open-artifacts://type/xhs-book-cards@open-artifacts');
    // Installed under another id: still its entry, which the daemon finds whatever the id.
    assert.equal(
      cardTypeUrl({ key: 'translate@baoyu', source: { kind: 'marketplace', name: 'baoyu', official: false }, local: { id: 'translate-2', version: '1.0.0', scope: 'installed' } }),
      'open-artifacts://type/translate@baoyu',
    );
    // A type of this computer: the entry it was installed from, else its id.
    const local = { kind: 'local' } as const;
    assert.equal(cardTypeUrl({ key: 'local:digest', source: local, local: { id: 'digest', version: null, scope: 'user' } }), 'open-artifacts://type/digest');
    assert.equal(
      cardTypeUrl({ key: 'local:translate', source: local, local: { id: 'translate', version: '1.0.0', scope: 'installed', installedFrom: 'baoyu:translate@0123abcd' } }),
      'open-artifacts://type/translate@baoyu',
    );
    assert.equal(cardTypeUrl({ key: 'local:kit', source: local, local: { id: 'kit', version: '1.0.0', scope: 'installed', installedFrom: '/Users/me/kit-1.0.0.zip' } }), 'open-artifacts://type/kit');
    // A site's type not installed here: nothing names it.
    assert.equal(cardTypeUrl({ key: 'site:team/kit', source: { kind: 'site', remote: 'team', host: 'https://team.example' }, local: null }), null);
    assert.equal(entryOfInstall('open-artifacts:podcast-digest@9f8e7d6c5b4a'), 'podcast-digest@open-artifacts');
    assert.equal(entryOfInstall('https://example.com/kit.zip'), null);
  });

  it('an installed tile carries the entry it came from', () => {
    const [fromMarket, own] = typeTiles([
      { id: 'translate', title: 'Translate', installedFrom: 'baoyu:translate@0123abcd' },
      { id: 'notes', title: 'Notes' },
    ]);
    assert.equal(fromMarket!.entry, 'translate@baoyu');
    assert.equal(tileTypeUrl(fromMarket!), 'open-artifacts://type/translate@baoyu');
    assert.equal(own!.entry, undefined);
    assert.equal(tileTypeUrl(own!), 'open-artifacts://type/notes');
  });

  for (const [lang, words, preference, source] of [
    ['en', en, /preferred language/, /prompt.*source/],
    ['zh', zh, /偏好语言/, /提示词.*素材/],
    ['pt-BR', ptBR, /idioma de minha preferência/, /prompt.*material/],
  ] as const) {
    it(`keeps the template's name and address and asks for the person's language, in ${lang}`, () => {
      const prompt = templatePrompt(translate(words as Record<Key, string>), ' Book cards\n for  Xiaohongshu ', 'open-artifacts://type/xhs-book-cards@open-artifacts');
      assert.ok(prompt.includes('Book cards for Xiaohongshu'), prompt);
      assert.ok(prompt.includes('(open-artifacts://type/xhs-book-cards@open-artifacts)') || prompt.includes('（open-artifacts://type/xhs-book-cards@open-artifacts）'), prompt);
      assert.ok(prompt.includes('Open Artifacts'));
      assert.doesNotMatch(prompt, /\{\w+\}/);
      assert.match(prompt, preference);
      assert.match(prompt, source);
      // The person says what to make after it.
      assert.match(prompt, /[:：]$/);
    });
  }

  it('an English page and a video URL give no language signal, but a saved choice is explicit', () => {
    const t = translate(en);
    const name = 'Podcast digest & structured transcript';
    const url = 'open-artifacts://type/podcast-digest@open-artifacts';
    const auto = templatePrompt(t, name, url);
    assert.match(auto, /entire artifact and your reply/);
    assert.match(auto, /preferences.*conversation/);
    assert.match(auto, /ask me/i);
    assert.doesNotMatch(auto, /English/);
    const chinese = templatePrompt(t, name, url, 'zh-CN');
    assert.ok(chinese.includes(url));
    assert.match(chinese, /简体中文/);
    assert.match(chinese, /另有指定/);
    assert.match(templatePrompt(translate(zh), name, url, 'en'), /in English/);
    assert.match(templatePrompt(t, name, url, 'ja'), /日本語/);
  });

  it('switches language without losing links, newlines or edits to the generated prompt', () => {
    const t = translate(en);
    const card = { name: 'Podcast digest', url: 'open-artifacts://type/podcast-digest@open-artifacts' };
    const auto = templatePrompt(t, card.name, card.url);
    const chinese = templatePrompt(t, card.name, card.url, 'zh-CN');
    const material = '\nhttps://example.org/watch?v=talk\n请保留原文引语。';
    const select = (text: string) => changePromptLanguage(t, card, text, '', 'zh-CN');
    assert.equal(select('   '), chinese);
    assert.equal(select(auto + material), chinese + material);
    assert.equal(changePromptLanguage(t, card, chinese + material, 'zh-CN', ''), auto + material);
    const custom = select(auto.replace('Podcast digest', 'Interview') + material);
    assert.match(custom, /Interview/);
    assert.match(custom, /简体中文/);
    assert.doesNotMatch(custom, /preferred language/);
    assert.ok(custom.endsWith(material));
    assert.ok(select(material).endsWith(material));
  });
});

describe('Export', () => {
  it('is offered for the person’s own types only', () => {
    assert.equal(canExport({ scope: 'user', source: 'local' }), true);
    assert.equal(canExport({ scope: 'project', source: 'local' }), true);
    assert.equal(canExport({ scope: 'user' }), true);
    assert.equal(canExport({ scope: 'installed', source: 'installed' }), false);
    assert.equal(canExport({ scope: 'builtin', source: 'builtin' }), false);
  });

  it('asks types.pack for JSON, naming a project’s folder for its type', () => {
    assert.equal(SETTINGS_ROUTES['types.pack'], 'POST');
    assert.equal(LIBRARY_ROUTES.typesPack, 'types.pack');
    assert.deepEqual(packBody({ id: 'weekly', title: 'Weekly', scope: 'user' }), { id: 'weekly', as: 'json', scope: 'user' });
    assert.deepEqual(packBody({ id: 'weekly', title: 'Weekly', scope: 'project', project: '/work/site' }), {
      id: 'weekly',
      as: 'json',
      scope: 'project',
      project: '/work/site',
    });
  });

  it('downloads the zip’s bytes as they were sent', () => {
    const bytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 255, 128, 7]);
    assert.deepEqual([...zipBytes(Buffer.from(bytes).toString('base64'))], [...bytes]);
  });
});

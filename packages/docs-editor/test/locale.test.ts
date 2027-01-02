// The Chinese, Korean and Portuguese packs against everything the editor can say: its own words and the shared controls', by their English.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import ts from 'typescript';
import { ANNOTATE_WORDS } from '@openartifactsai/editor-kit';
import { dictionaryFor, formatLabel, matchLanguage } from '@openartifactsai/ui/language';
import { DOCS_LANGUAGES } from '../src/i18n/locale.ts';

const here = join(import.meta.dirname, '..');
const pack = JSON.parse(readFileSync(join(here, 'public/locales/zh-Hans.json'), 'utf8')) as Record<string, string>;
const korean = JSON.parse(readFileSync(join(here, 'public/locales/ko-KR.json'), 'utf8')) as Record<string, string>;
const portuguese = JSON.parse(readFileSync(join(here, 'public/locales/pt-BR.json'), 'utf8')) as Record<string, string>;

/** The English words the editor's sources and the shared controls look up. */
function declared(): Set<string> {
  const words = new Set<string>(Object.values(ANNOTATE_WORDS));
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'uiText') {
      const first = node.arguments[0];
      if (first && ts.isStringLiteralLike(first)) words.add(first.text);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'uiSense') {
      const [word, sense] = node.arguments.map((a) => (ts.isStringLiteralLike(a) ? a.text : undefined));
      assert.ok(word && sense, 'uiSense takes two literals');
      words.add(`${word}|${sense}`);
    }
    if (ts.isTaggedTemplateExpression(node) && ts.isIdentifier(node.tag) && node.tag.text === 'uiFormat') {
      const t = node.template;
      words.add(ts.isTemplateExpression(t) ? t.templateSpans.reduce((text, span, i) => `${text}{${i + 1}}${span.literal.text}`, t.head.text) : t.text);
    }
    ts.forEachChild(node, visit);
  };
  for (const folder of ['src', '../editor-kit/src', '../ui/src']) {
    for (const file of readdirSync(join(here, folder), { recursive: true })) {
      if (typeof file !== 'string' || !/\.tsx?$/.test(file)) continue;
      visit(ts.createSourceFile(file, readFileSync(join(here, folder, file), 'utf8'), ts.ScriptTarget.Latest, true));
    }
  }
  return words;
}

it('translates every word the editor looks up, with the same numbered fields', () => {
  const words = declared();
  const slots = (text: string): string[] => (text.match(/\{\w+\}/g) ?? []).sort();
  for (const said of [pack, korean, portuguese]) {
    assert.deepEqual(Object.keys(said).sort(), [...words].sort());
    for (const word of words) {
      assert.ok(said[word]!.trim() && !/[\uFFFD\u0000-\u0008]/.test(said[word]!), word);
      assert.deepEqual(slots(said[word]!), slots(word), word);
    }
  }
});

it('is picked for Simplified Chinese, Korean and Portuguese only, and keeps the reader’s own words as they are', async () => {
  for (const [asked, pick] of [['zh', 'zh-Hans'], ['zh-CN', 'zh-Hans'], ['ko', 'ko-KR'], ['pt', 'pt-BR'], ['pt-PT', 'pt-BR'], ['zh-TW', undefined], ['fr-FR', undefined], ['en-US', undefined]] as const) {
    assert.equal(matchLanguage(asked, DOCS_LANGUAGES), pick, asked);
  }
  const active = await dictionaryFor<string>({ search: '?lang=zh-CN' }, async () => pack, 3000, DOCS_LANGUAGES);
  assert.equal(active.lang, 'zh-Hans');
  assert.ok(formatLabel(active.messages, 'Delete {1}', ['{2} $1']).includes('{2} $1'));
  const activeKo = await dictionaryFor<string>({ search: '?lang=ko' }, async () => korean, 3000, DOCS_LANGUAGES);
  assert.equal(activeKo.lang, 'ko-KR');
  assert.equal(formatLabel(activeKo.messages, 'Format'), '서식');
  const activePt = await dictionaryFor<string>({ search: '?lang=pt-BR' }, async () => portuguese, 3000, DOCS_LANGUAGES);
  assert.equal(activePt.lang, 'pt-BR');
  assert.equal(formatLabel(activePt.messages, 'Format'), 'Formato');
});

it('says a word as the thing beside it needs, where Portuguese has more than one word for the English', () => {
  // A priority and a width are feminine, as Baixa, Alta, Estreita and Larga are; an image's size and a weight are not.
  assert.deepEqual(['Low', 'Medium|priority', 'High'].map(word => portuguese[word]), ['Baixa', 'Média', 'Alta']);
  assert.deepEqual(['Narrow', 'Medium|column width', 'Wide'].map(word => portuguese[word]), ['Estreita', 'Média', 'Larga']);
  assert.equal(portuguese.Medium, 'Médio');
  assert.deepEqual(['none', 'none|borders', 'none|code language'].map(word => portuguese[word]), ['nenhum', 'nenhuma', 'nenhuma']);
  // The button is the verb, the thread's name the noun; a report's section is not a color.
  assert.deepEqual(['Comment', 'Comment|thread'].map(word => portuguese[word]), ['Comentar', 'Comentário']);
  assert.deepEqual(['Background', 'Background|section'].map(word => portuguese[word]), ['Fundo', 'Contexto']);
});

// The Chinese and Korean packs against everything the editor can say: its own messages by id, the shared controls' words and the
// function list's by their English words.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import ts from 'typescript';
import { IntlMessageFormat } from 'intl-messageformat';
import { ANNOTATE_WORDS } from '@openartifactsai/editor-kit';
import { dictionaryFor, matchLanguage } from '@openartifactsai/ui/language';
import { FUNCTION_CATALOG } from '../src/formulas/function-catalog.ts';
import { SHEETS_LANGUAGES } from '../src/i18n/locale.ts';
import { functionArgumentNamesOf, setActiveSheetLocale, translateMessage } from '../src/i18n/messages.ts';

const here = join(import.meta.dirname, '..');
const pack = JSON.parse(readFileSync(join(here, 'public/locales/zh-Hans.json'), 'utf8')) as Record<string, string>;
const korean = JSON.parse(readFileSync(join(here, 'public/locales/ko-KR.json'), 'utf8')) as Record<string, string>;

/** Word tables the page reads through a variable, so no call names them. */
const WORD_TABLES = new Set(['COLOR_PICKER_WORDS', 'COLOR_FIELD_LABELS']);

/** What the editor's sources declare: messages by id, and the English words looked up as they are. */
function declared(): { messages: Map<string, string>; words: Set<string> } {
  const messages = new Map<string, string>();
  const words = new Set<string>(Object.values(ANNOTATE_WORDS));
  for (const word of FUNCTION_CATALOG) {
    words.add(word.description);
    for (const argument of word.arguments) {
      words.add(argument.name);
      // A name that means something else in this function (`rate|EXPON.DIST`).
      if (`${argument.name}|${word.name}` in pack) words.add(`${argument.name}|${word.name}`);
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const props = new Map(node.properties.filter(ts.isPropertyAssignment).map((p) => [p.name.getText(), p.initializer]));
      const [message, id] = [props.get('defaultMessage'), props.get('id')];
      if (message && ts.isStringLiteralLike(message)) {
        assert.ok(id && ts.isStringLiteralLike(id), `a message without an id cannot be translated: ${message.text}`);
        assert.equal(messages.get(id.text) ?? message.text, message.text, `one id, two messages: ${id.text}`);
        messages.set(id.text, message.text);
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && WORD_TABLES.has(node.name.text)
      && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      for (const p of node.initializer.properties) {
        if (ts.isPropertyAssignment(p) && ts.isStringLiteralLike(p.initializer)) words.add(p.initializer.text);
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'uiText') {
      const first = node.arguments[0];
      if (first && ts.isStringLiteralLike(first)) words.add(first.text);
    }
    // A control's fallback words are looked up too.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'useLabel') {
      const fallback = node.arguments[1];
      if (fallback && ts.isStringLiteralLike(fallback)) words.add(fallback.text);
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
  return { messages, words };
}

/** The names and kinds of a message's arguments, however deep. */
function argumentsOf(message: string): string[] {
  const found = new Set<string>();
  const walk = (parts: ReturnType<IntlMessageFormat['getAst']>): void => {
    for (const part of parts) {
      if (part.type === 0 || part.type === 7) continue;
      found.add(`${part.value}:${part.type}`);
      if ('options' in part) for (const option of Object.values(part.options)) walk(option.value);
      if ('children' in part) walk(part.children);
    }
  };
  walk(new IntlMessageFormat(message, 'en', undefined, { ignoreTag: true }).getAst());
  return [...found].sort();
}

const slots = (text: string): string[] => (text.match(/\{\w+\}/g) ?? []).sort();

it('translates every message, shared word and function, with the same arguments', () => {
  const { messages, words } = declared();
  for (const said of [pack, korean]) {
    assert.deepEqual(Object.keys(said).sort(), [...new Set([...messages.keys(), ...words])].sort());
    for (const [id, english] of messages) assert.deepEqual(argumentsOf(said[id]!), argumentsOf(english), `${id}: ${english}`);
    for (const word of words) assert.deepEqual(slots(said[word]!), slots(word), word);
    for (const [key, text] of Object.entries(said)) assert.ok(text.trim() && !/[\uFFFD\u0000-\u0008]/.test(text), key);
  }
});

it('is picked for Simplified Chinese and Korean only', () => {
  for (const [asked, pick] of [['zh', 'zh-Hans'], ['zh-CN', 'zh-Hans'], ['zh-SG', 'zh-Hans'], ['ko', 'ko-KR'], ['ko-KR', 'ko-KR'], ['zh-TW', undefined], ['ja-JP', undefined], ['en-US', undefined]] as const) {
    assert.equal(matchLanguage(asked, SHEETS_LANGUAGES), pick, asked);
  }
});

it('says its messages in Chinese once the pack is in, and in English without it', async () => {
  const active = await dictionaryFor<string>({ search: '?lang=zh-CN' }, async () => pack, 3000, SHEETS_LANGUAGES);
  assert.equal(active.lang, 'zh-Hans');
  const message = { defaultMessage: 'Sheet', id: '5oHo/izHhB' };
  assert.equal(translateMessage(message), 'Sheet');
  setActiveSheetLocale({ tag: active.lang, translations: new Map(Object.entries(active.messages)) });
  try {
    assert.equal(translateMessage(message), pack['5oHo/izHhB']);
    assert.notEqual(translateMessage(message), 'Sheet');
    // `rate` is an interest rate in the financial functions, and λ in the exponential distribution.
    assert.equal(functionArgumentNamesOf('rate', 'PMT'), '利率');
    assert.equal(functionArgumentNamesOf('rate', 'EXPON.DIST'), 'λ');
  } finally {
    setActiveSheetLocale(null);
  }
});

it('says its messages in Korean once the Korean pack is in', async () => {
  const active = await dictionaryFor<string>({ search: '?lang=ko' }, async () => korean, 3000, SHEETS_LANGUAGES);
  assert.equal(active.lang, 'ko-KR');
  const message = { defaultMessage: 'Sheet', id: '5oHo/izHhB' };
  setActiveSheetLocale({ tag: active.lang, translations: new Map(Object.entries(active.messages)) });
  try {
    assert.equal(translateMessage(message), korean['5oHo/izHhB']);
    assert.equal(functionArgumentNamesOf('rate', 'PMT'), '이율');
    assert.equal(functionArgumentNamesOf('rate', 'EXPON.DIST'), '발생률');
  } finally {
    setActiveSheetLocale(null);
  }
});

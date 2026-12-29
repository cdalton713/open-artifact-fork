// The `/` and `@` menus in a language written with accents: words are taken as the modules load, so the language is set first.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { setUiLanguage } from '@openartifactsai/ui/language';

const messages = JSON.parse(readFileSync(join(import.meta.dirname, '../public/locales/pt-BR.json'), 'utf8')) as Record<string, string>;
setUiLanguage({ lang: 'pt-BR', messages });
const { dateFromWords } = await import('../src/insert/dates.ts');
const { languagesFor } = await import('../src/insert/languages.ts');
const { mentionOptions } = await import('../src/insert/mentions.ts');
const { searchWords } = await import('../src/insert/search-words.ts');
const { slashItems } = await import('../src/insert/slash-items.ts');

const place = { inTable: false, inQuoteOrItem: false, canPickImage: true, canFootnote: true, canStartFormula: true };
const slash = (query: string) => slashItems(query, place).map(item => item.label);
const wednesday = new Date(2026, 10, 18);
const at = (query: string, names: { people?: string[]; tabs?: string[]; dropdowns?: string[] } = {}) =>
  mentionOptions(query, {
    people: (names.people ?? []).map((name, index) => ({ id: `p${index}`, name })),
    files: (names.tabs ?? []).map((name, index) => ({ id: `t${index}`, name })) as never,
    enums: (names.dropdowns ?? []).map((name, index) => ({ id: `d${index}`, name, options: [] })) as never,
    today: wednesday,
  }).map(option => option.id);

describe('the slash menu in Portuguese', () => {
  it('finds the same rows with and without accents', () => {
    for (const [accented, plain, first] of [
      ['título', 'titulo', 'Título 1'],
      ['código', 'codigo', 'Bloco de código'],
      ['citação', 'citacao', 'Citação'],
      ['fórmula', 'formula', 'Fórmula na linha'],
      ['sumário', 'sumario', 'Sumário'],
      ['vídeo', 'video', 'Imagem ou vídeo'],
    ] as const) {
      assert.ok(slash(accented).includes(first), `${accented}: ${slash(accented)}`);
      assert.deepEqual(slash(plain), slash(accented), plain);
    }
  });

  it('finds an accented word however it is encoded and capitalized', () => {
    assert.deepEqual(slash('título'.normalize('NFD')), slash('título'));
    assert.deepEqual(slash('TÍTULO'), slash('título'));
  });

  it('finds a language after the word for code, and a diagram or formula block, without accents', () => {
    assert.deepEqual(slash('código py'), ['Bloco de código · Python']);
    assert.deepEqual(slash('codigo py'), ['Bloco de código · Python']);
    assert.deepEqual(languagesFor('matematica').map(language => language.key), ['latex']);
    assert.deepEqual(languagesFor('equação').map(language => language.key), ['latex']);
  });

  it('still finds rows by their English names, and nothing for other words', () => {
    assert.deepEqual(slash('heading'), slash('título'));
    assert.deepEqual(slash('zzzz'), []);
  });
});

describe('dates in Portuguese', () => {
  it('names a day with and without accents', () => {
    for (const [word, day] of [['amanhã', '2026-11-19'], ['amanha', '2026-11-19'], ['sábado', '2026-11-21'], ['sabado', '2026-11-21'], ['terça', '2026-11-24'], ['terca', '2026-11-24'], ['terca-feira', '2026-11-24'], ['Saturday', '2026-11-21']] as const)
      assert.equal(dateFromWords(word, wednesday), day, word);
    assert.equal(dateFromWords('depois', wednesday), null);
  });

  it('offers them after @, from the first letters on', () => {
    for (const query of ['amanhã', 'amanha', 'amanh']) assert.deepEqual(at(query), ['date-tomorrow'], query);
    for (const query of ['sábado', 'sabado']) assert.deepEqual(at(query), ['date-2026-11-21'], query);
  });
});

describe('names after @', () => {
  it('finds people, tabs and dropdowns with and without their accents', () => {
    const names = { people: ['João Lima', 'Ana'], tabs: ['Orçamento', 'Notas'], dropdowns: ['Situação'] };
    for (const query of ['João', 'joao']) assert.deepEqual(at(query, names), ['person-p0'], query);
    for (const query of ['orçamento', 'orcamento']) assert.deepEqual(at(query, names), ['tab-t0'], query);
    for (const query of ['situação', 'situacao']) assert.deepEqual(at(query, names), ['dropdown-d0'], query);
  });
});

it('drops accents only: Korean syllables and Japanese voiced kana stay what they are', () => {
  assert.equal(searchWords('Über Ação'), 'uber acao');
  assert.equal(searchWords('İstanbul'), 'istanbul');
  assert.equal(searchWords('제목 がぎ 标题'), '제목 がぎ 标题');
  assert.ok(!searchWords('한').startsWith(searchWords('하')));
});

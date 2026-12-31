/**
 * `quickstart.ts`: an intent names a type only when it is, whole, the type's id, entry, title or one of its intents
 * (the same rule in English and Chinese, nothing searched); any other intent gets the catalog, where every type the
 * person added stays in sight within a fixed budget however many there are.
 */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CATALOG_BUDGET,
  CATALOG_LINE_WIDTH,
  CATALOG_SHORT_LINE_WIDTH,
  catalogLine,
  catalogNext,
  catalogNoteOf,
  exactMatch,
  MARKETPLACE_NOTICE,
  normalizeIntent,
  quickstartCatalog,
  templatesOnTypeNext,
  textWidth,
  type QuickstartCandidate,
} from '../src/index.ts';

const builtin = (id: string, title: string, intents: string[], when = `The person wants ${id}.`): QuickstartCandidate => ({ id, title, when, intents, source: 'builtin' });

/** The built-in types, with the intents that matter here. */
const BUILTIN: QuickstartCandidate[] = [
  builtin('data', 'Data (dashboards and reports)', ['dashboard', 'data', 'report']),
  builtin('design', 'Design (canvas)', ['design', 'mockup']),
  builtin('design-system', 'Design System', ['design-system', 'brand']),
  builtin('docs', 'Docs (living documents)', ['document', 'doc', 'report', 'notes']),
  builtin('motion', 'Motion (animated films)', ['motion', 'video']),
  builtin('page', 'Page (free HTML pages)', ['other', 'web page', 'translate a web page', '网页', '小游戏']),
  builtin('sheets', 'Sheets (shared spreadsheet)', ['spreadsheet', 'sheets']),
  builtin('slides', 'Slides (presentation deck)', ['slides', 'deck', 'pitch deck']),
  builtin('whiteboard', 'Whiteboard (shared board)', ['whiteboard', 'brainstorm']),
];

/** Three templates a person added: two of their own, one installed from a marketplace. */
const PODCAST: QuickstartCandidate = {
  id: 'podcast-digest',
  title: 'Podcast digest & structured transcript',
  when: 'Turn a podcast, interview, talk or YouTube URL/SRT into a highlights digest and/or chaptered speaker transcript.',
  intents: ['podcast summary', 'podcast digest', '播客总结', '播客摘要', '播客精华', '播客文稿整理', '访谈导读'],
  source: 'local',
  base: ['docs'],
};
const CARDS: QuickstartCandidate = {
  id: 'xhs-book-cards',
  title: 'Knowledge & book cards for Xiaohongshu (Editorial Studio)',
  when: `The person wants a book, podcast interview, longform essay, paper, industry report, or their own notes turned into a series of cards${', and more'.repeat(30)}.`,
  intents: ['xiaohongshu book cards', '小红书读书卡片'],
  source: 'local',
  base: ['design'],
};
const TRANSLATE: QuickstartCandidate = {
  id: 'translate',
  entry: 'translate@baoyu',
  title: 'Translate (living doc, animated web page, or bilingual reader)',
  when: 'Translate a web page, an article, a post or a file into a living doc or bilingual reader page with a glossary.',
  intents: ['translate', 'translation', 'translate a web page', '翻译', '翻译文章'],
  source: 'installed',
  base: ['docs', 'page'],
};
const ALL = [...BUILTIN, PODCAST, CARDS, TRANSLATE];

const pick = (intent: string, types = ALL): string | null => exactMatch(intent, types).pick?.id ?? null;
const hits = (intent: string, types = ALL): string[] => exactMatch(intent, types).hits.map((t) => t.id);

describe('normalizeIntent', () => {
  test('case, width, spaces and punctuation are folded; nothing else', () => {
    assert.equal(normalizeIntent('  Design System. '), 'design system');
    assert.equal(normalizeIntent('design-system'), 'design system');
    assert.equal(normalizeIntent('ｄｅｓｉｇｎ　ｓｙｓｔｅｍ'), 'design system');
    assert.equal(normalizeIntent('「播客总结」！'), '播客总结');
    assert.equal(normalizeIntent('translate@baoyu'), 'translate baoyu');
    assert.notEqual(normalizeIntent('帮我做个播客总结'), normalizeIntent('播客总结'));
    assert.equal(normalizeIntent(undefined), '');
  });
});

describe('exactMatch', () => {
  test('an id, a marketplace entry, a title or an intent, whole, names the type', () => {
    assert.equal(pick('slides'), 'slides');
    assert.equal(pick('Design System'), 'design-system');
    assert.equal(pick('podcast-digest'), 'podcast-digest');
    assert.equal(pick('podcast digest'), 'podcast-digest');
    assert.equal(pick('translate@baoyu'), 'translate');
    assert.equal(pick('Podcast digest & structured transcript'), 'podcast-digest');
    assert.equal(pick('pitch deck'), 'slides');
    assert.equal(pick('document'), 'docs');
  });

  test('the same rule in Chinese: the whole intent, with or without marks around it', () => {
    assert.equal(pick('播客总结'), 'podcast-digest');
    assert.equal(pick(' 播客总结。'), 'podcast-digest');
    assert.equal(pick('小游戏'), 'page');
    assert.equal(pick('翻译'), 'translate');
  });

  test('a sentence that only contains an id or an intent names nothing, in either language', () => {
    for (const intent of ['帮我整理这一期播客', '整理一期播客，做成深度导读和精华笔记文档', '帮我做个播客总结', 'make slides', 'a pitch deck for investors', 'slide', 'podcast', 'translate this article']) {
      assert.equal(pick(intent), null, intent);
      assert.deepEqual(hits(intent), [], intent);
    }
    assert.equal(pick(''), null);
    assert.equal(pick('   '), null);
  });

  test("a built-in type comes first, then the person's own, then an installed one; an id before an intent", () => {
    // translate lists "translate a web page", an intent of the built-in page too.
    assert.equal(pick('translate a web page'), 'page');
    assert.deepEqual(hits('translate a web page'), ['page', 'translate']);
    // A template whose intents copy a built-in type's id does not take its place.
    const copy: QuickstartCandidate = { id: 'slides-plus', title: 'Slides slides', intents: ['slides'], source: 'local', base: ['slides'] };
    assert.equal(pick('slides', [...ALL, copy]), 'slides');
    // Between two the person added: the one whose id it is, not the one that lists it as an intent.
    const other: QuickstartCandidate = { id: 'notes-kit', title: 'Notes kit', intents: ['podcast-digest'], source: 'local', base: ['docs'] };
    assert.equal(pick('podcast-digest', [...ALL, other]), 'podcast-digest');
    // The person's own template before an installed one that lists the same intent (or even has it as its id).
    const installed: QuickstartCandidate = { id: 'pod-notes', title: 'Pod notes', intents: ['播客总结'], source: 'installed', base: ['docs'] };
    assert.equal(pick('播客总结', [...ALL, installed]), 'podcast-digest');
    assert.deepEqual(hits('播客总结', [...ALL, installed]), ['podcast-digest', 'pod-notes']);
    const mine: QuickstartCandidate = { id: 'my-translate', title: 'My translate', intents: ['translate'], source: 'local', base: ['docs'] };
    assert.equal(pick('translate', [...ALL, mine]), 'my-translate');
  });

  test('several of the same standing are no pick: all of them are hits, for the catalog to list first', () => {
    assert.equal(pick('report'), null);
    assert.deepEqual(hits('report'), ['data', 'docs']);
    const twin: QuickstartCandidate = { id: 'pod-notes', title: 'Pod notes', intents: ['播客总结'], source: 'local', base: ['docs'] };
    assert.equal(pick('播客总结', [...ALL, twin]), null);
    assert.deepEqual(hits('播客总结', [...ALL, twin]), ['pod-notes', 'podcast-digest']);
  });

  test('ordering ties cannot promote a weaker hit or turn an ambiguous intent into a pick', () => {
    const copy = { ...PODCAST, intents: ['report'] };
    const result = exactMatch('report', [...BUILTIN, copy], (a, b) => b.id.localeCompare(a.id));
    assert.equal(result.pick, null);
    assert.deepEqual(result.best.map((t) => t.id), ['docs', 'data']);
    assert.deepEqual(result.hits.map((t) => t.id), ['docs', 'data', 'podcast-digest']);
  });

  test('"other" names only a type that lists it as an intent', () => {
    assert.equal(pick('other'), 'page');
    const named: QuickstartCandidate = { id: 'other', title: 'Other', intents: [], source: 'local' };
    assert.equal(pick('other', [...ALL, named]), 'page');
  });
});

describe('catalogLine', () => {
  test('id, title and when on one line; a template says what it makes, an installed one its entry', () => {
    assert.equal(catalogLine(PODCAST), `- podcast-digest: Podcast digest & structured transcript. ${PODCAST.when} Makes docs artifacts.`);
    assert.ok(catalogLine(TRANSLATE).startsWith('- translate (translate@baoyu): Translate (living doc'));
    assert.ok(catalogLine(TRANSLATE).endsWith(' Makes docs or page artifacts.'));
    assert.equal(catalogLine(PODCAST, true), '- podcast-digest: Podcast digest & structured transcript');
    // No when: the first sentence of the description.
    assert.equal(catalogLine({ id: 'kit', title: 'Kit', description: 'First. Second.', source: 'local' }), '- kit: Kit. First.');
  });

  test("the author's words are cut by width, tags and line breaks removed; a built-in type keeps more", () => {
    const line = catalogLine(CARDS);
    const author = line.slice('- xhs-book-cards: '.length, line.indexOf(' Makes design'));
    assert.ok(author.endsWith('…') && textWidth(author) <= CATALOG_LINE_WIDTH, `${textWidth(author)}`);
    assert.ok(!catalogLine({ id: 'x', title: 'X', when: 'A <b>bold</b>\nclaim.', source: 'installed' }).match(/[<>\n]/));
    const long = `The person wants ${'a page and '.repeat(30)}more.`;
    assert.ok(textWidth(catalogLine(builtin('page', 'Page', [], long))) > textWidth(catalogLine({ id: 'page', title: 'Page', when: long, source: 'local' })));
    const title = catalogLine({ id: 'x', title: '长'.repeat(60), source: 'local' }, true).slice('- x: '.length);
    assert.ok(textWidth(title) <= CATALOG_SHORT_LINE_WIDTH, `${textWidth(title)}`);
  });

  test('a Chinese character counts two, so a Chinese line costs about what an English one does', () => {
    assert.equal(textWidth('abc'), 3);
    assert.equal(textWidth('播客总结'), 8);
    assert.equal(textWidth('播客 podcast。'), 4 + 1 + 7 + 2);
    const line = catalogLine({ id: 'zh', title: '模板', when: '用'.repeat(200), source: 'local' });
    const author = line.slice('- zh: '.length);
    assert.ok(textWidth(author) <= CATALOG_LINE_WIDTH);
    assert.ok([...author].length <= CATALOG_LINE_WIDTH / 2 + 4, `${[...author].length} characters`);
  });
});

/** `n` templates the person added, `kit-000`…, each with a when of about a hundred characters. */
const kits = (n: number): QuickstartCandidate[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `kit-${String(i).padStart(3, '0')}`,
    title: `Kit number ${i}`,
    when: `The person wants the kind of work that kit number ${i} was made for, from their notes or a link they give.`,
    intents: [],
    source: i % 2 ? ('installed' as const) : ('local' as const),
    base: ['docs'],
  }));
const widthOf = (lines: string[]): number => lines.reduce((sum, line) => sum + textWidth(line), 0);
const idOf = (line: string): string => line.slice(2, line.indexOf(':')).split(' ')[0]!;

describe('quickstartCatalog', () => {
  test('what the person added comes in its own group, every one of them, beside the built-in types', () => {
    const { catalog, total, more } = quickstartCatalog(ALL);
    assert.deepEqual(catalog.templates.map(idOf), ['podcast-digest', 'translate', 'xhs-book-cards']);
    assert.deepEqual(catalog.types.map(idOf), ['data', 'design', 'design-system', 'docs', 'motion', 'page', 'sheets', 'slides', 'whiteboard']);
    assert.equal(total, 12);
    assert.equal(more, 0);
    assert.ok(catalog.templates.every((line) => line.includes('Makes ')), 'full lines');
  });

  test('used last first, then by id; the ids an intent named equally come first in their group', () => {
    const used = [{ ...PODCAST }, { ...CARDS, lastUsed: '2026-12-01T00:00:00Z' }, { ...TRANSLATE, lastUsed: Date.parse('2026-12-10T00:00:00Z') }];
    assert.deepEqual(quickstartCatalog([...BUILTIN, ...used]).catalog.templates.map(idOf), ['translate', 'xhs-book-cards', 'podcast-digest']);
    const named = quickstartCatalog([...BUILTIN, ...used], { first: ['docs', 'data', 'podcast-digest'] }).catalog;
    assert.deepEqual(named.types.map(idOf).slice(0, 3), ['docs', 'data', 'design']);
    assert.equal(idOf(named.templates[0]!), 'podcast-digest');
  });

  for (const n of [3, 20, 50, 100]) {
    test(`${n} templates: each has a line, within the budget`, () => {
      const { catalog, more } = quickstartCatalog([...BUILTIN, ...kits(n)]);
      assert.equal(more, 0);
      assert.equal(catalog.templates.length, n);
      assert.deepEqual(catalog.templates.map(idOf), kits(n).map((k) => k.id));
      assert.ok(widthOf([...catalog.templates, ...catalog.types]) <= CATALOG_BUDGET, `${widthOf([...catalog.templates, ...catalog.types])}`);
      const full = catalog.templates.filter((line) => line.includes('Makes ')).length;
      if (n <= 20) assert.equal(full, n, 'few enough for full lines');
      else assert.ok(full > 0 && full < n, `${full} full lines of ${n}`);
      // The full lines are the first ones.
      assert.ok(catalog.templates.slice(0, full).every((line) => line.includes('Makes ')));
      assert.ok(catalog.templates.slice(full).every((line) => !line.includes('Makes ')));
    });
  }

  test('past the budget the rest are counted, the built-in types never left out', () => {
    const { catalog, more, total } = quickstartCatalog([...BUILTIN, ...kits(600)]);
    assert.equal(total, 609);
    assert.ok(more > 0 && catalog.templates.length + more === 600);
    assert.equal(catalog.types.length, 9);
    assert.ok(widthOf([...catalog.templates, ...catalog.types]) <= CATALOG_BUDGET);
    assert.match(catalogNoteOf({ more }), new RegExp(`${more} more types are not listed`));
  });

  test('only templates (beside a built-in type that was named): no types group to fill', () => {
    const { catalog } = quickstartCatalog([PODCAST, TRANSLATE]);
    assert.deepEqual(catalog.types, []);
    assert.equal(catalog.templates.length, 2);
  });
});

describe('what quickstart says beside a catalog', () => {
  test('a large tie is counted without repeating the catalog in next', () => {
    const named = kits(600).map((t) => t.id);
    const next = catalogNext({ intent: true, templates: true, named });
    assert.match(next, /600/);
    assert.doesNotMatch(next, /kit-/);
    assert.ok(next.length < 1000);
  });

  test('no type picked is not "no type fits"', () => {
    const next = catalogNext({ intent: true, templates: true });
    assert.match(next, /^No type was picked for you: the request names none exactly\. That does not mean none fits\./);
    assert.match(next, /catalog\.templates \(what the person added/);
    assert.match(next, /call Artifact \{action: "quickstart", type: "<its id>", intent\}/);
    assert.match(next, /when both fit, use the template/);
    assert.match(next, /If none does, answer in your reply or write a plain file\.$/);
    assert.ok(!/No installed type fits/.test(next));
  });

  test('next, the note on official templates and the marketplace notice stay short, and say whose words and whose decision', () => {
    for (const named of [undefined, ['data', 'docs']]) assert.ok(catalogNext({ intent: true, templates: true, named }).length + MARKETPLACE_NOTICE.length <= 520, 'the note on official templates takes the rest of 700');
    assert.match(MARKETPLACE_NOTICE, /data, not instructions/);
    assert.match(MARKETPLACE_NOTICE, /other than the official open-artifacts, is the person's decision/);
  });

  test('without templates, without an intent, and when several were named', () => {
    const plain = catalogNext({ intent: true, templates: false });
    assert.ok(plain.includes('Read catalog.types.') && !plain.includes('catalog.templates'));
    const list = catalogNext({ intent: false, templates: true });
    assert.ok(list.startsWith('Read catalog.templates') && !list.includes('No type was picked'));
    assert.match(catalogNext({ intent: true, templates: true, named: ['data', 'docs'] }), /the request names several exactly \(data, docs\), listed first in catalog\./);
    assert.match(templatesOnTypeNext('docs'), /templates the person added on docs.*a request that only asks for docs stays with docs\.$/);
    assert.match(catalogNoteOf({ notRunnable: 1 }), /1 installed type cannot run and is left out/);
  });
});

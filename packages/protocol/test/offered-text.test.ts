import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AGENT_PROMPT,
  BUILTIN_TYPE_IDS,
  TOOL_DEFINITIONS,
  agentPrompt,
  delegationInstructions,
  HELP_TOPICS,
  helpTopic,
  helpTopicsLine,
  offeredBuiltins,
  offeredText,
  quickstartSteps,
  renderSkill,
  toolDefinitions,
  type SkillOptions,
} from '../src/index.ts';

const without = (...ids: string[]): string[] => BUILTIN_TYPE_IDS.filter((id) => !ids.includes(id));

/** Every text an agent gets, for these built-in types. */
function texts(builtins?: readonly string[], more: Partial<SkillOptions> = {}): Record<string, string> {
  const o = { ...more, builtins };
  return {
    skill: renderSkill(o),
    entry: renderSkill({ ...o, form: 'entry' }),
    'skill, native tools': renderSkill({ ...o, tools: 'native', opens: 'host' }),
    'skill, command line': renderSkill({ ...o, tools: 'cli', opens: 'link' }),
    steps: quickstartSteps(o),
    topics: [helpTopicsLine(o), ...HELP_TOPICS.map((name) => helpTopic(name, o))].join('\n\n'),
    prompt: agentPrompt({ builtins, cards: more.cards === true }),
    access: ['protected', 'ask', 'full'].map((access) => delegationInstructions(access as 'full', undefined, builtins)).join('\n'),
    tools: JSON.stringify(toolDefinitions({ any: true, actions: true, media: true, send: true, networkSharing: true }, builtins)),
  };
}

test('the marks: conditions, lists and nothing left when all is offered', () => {
  const text = 'Make{{#slides|docs}} ({{, slides:a deck|docs: a doc|*: …}}){{/}}{{^motion}}, no films{{/}}.{{#docs}} Send it{{#slides}} or present it{{/}}.{{/}}';
  assert.equal(offeredText(text), 'Make (a deck, a doc, …). Send it or present it.');
  assert.equal(offeredText(text, ['docs']), 'Make (a doc, …), no films. Send it.');
  assert.equal(offeredText(text, ['motion']), 'Make.');
  // The first item left takes the place, the space and the capital of the one written first; "and" stays before the last.
  assert.equal(offeredText('It is {{and design: `design`|slides: `slides`|page: `page`}}.', ['slides', 'page']), 'It is  `slides` and `page`.');
  assert.equal(offeredText('{{or design:A design|slides: a deck}} is copied.', ['slides']), 'A deck is copied.');
  assert.equal(offeredText('Words like{{; slides: "deck"|docs:\n  "doc"}}.', ['docs']), 'Words like "doc".');
  assert.equal(offeredText('{{command}} {{agent}} {{cli}}'), '{{command}} {{agent}} {{cli}}', "the skill's own placeholders are not marks");
});

test('with every built-in type offered, the texts are what they are without limits', () => {
  assert.deepEqual(texts([...BUILTIN_TYPE_IDS]), texts());
  assert.equal(agentPrompt(), AGENT_PROMPT);
  assert.deepEqual(toolDefinitions(undefined, [...BUILTIN_TYPE_IDS]), TOOL_DEFINITIONS);
  for (const [name, text] of Object.entries(texts())) assert.doesNotMatch(text, /\{\{/, name);
});

const MARK = /\{\{[#^,;]|\{\{(and|or) |\{\{\//;
/** What a list or an example that lost all it had would leave: "()", "( ", ", )", "; ." (not the ", ..." of a list that goes on). */
const HOLE = /\(\)|\( |[,;:]\s*(?:\.(?!\.\.)(?!\w)|[;)])|\bare\.|like\./g;
const holes = (text: string): number => (text.match(HOLE) ?? []).length;

/** What only one type is called by, in any of the texts. */
const WORDS: Record<string, RegExp> = {
  slides: /`slides`|\bin slides\b|pitch deck|slides-pitch|#slide-2|make slides|, slides,|slides for/,
  design: /`design`|design canvas|"mockup"|landing page|\(design,/,
  'design-system': /`design-system`|"design-system"|design_system|brand book|design-system,|default design system/i,
  whiteboard: /`whiteboard`|on a whiteboard|move a sticky|, whiteboard,|a whiteboard,/,
  sheets: /`sheets`|a Sheet keeps|, sheets,|a spreadsheet,/,
  data: /`data` \(a|→ `data`|mean `data`|KPI|data dashboard|For Data,|, data,/,
  docs: /`docs`|WeChat|微信|Docs follow-up|send: \{\}|document, data/,
  motion: /`motion`|\bmotion\b|animated|\bfilm\b|source ZIP/i,
  page: /`page`|mini game|page artifact|free HTML page|, page,|"capabilities"/,
};

test('a built-in type that is not offered is in none of the texts', () => {
  const whole = texts();
  for (const id of BUILTIN_TYPE_IDS) {
    const word = WORDS[id];
    assert.ok(word, `${id}: say here what only it is called by`);
    assert.match(Object.values(texts()).join('\n'), word, `${id} is there when it is offered`);
    for (const [name, text] of Object.entries(texts(without(id)))) {
      assert.equal(word.exec(text)?.[0], undefined, `${name} without ${id}`);
      assert.ok(!MARK.test(text), `${name} without ${id}: a mark is left`);
      assert.ok(holes(text) <= holes(whole[name]!), `${name} without ${id}: a hole is left: ${text.match(HOLE)}`);
    }
  }
});

test('one type alone, and none: no list is left empty', () => {
  const whole = texts();
  for (const builtins of [...BUILTIN_TYPE_IDS.map((id) => [id]), []]) {
    for (const [name, text] of Object.entries(texts(builtins))) {
      assert.ok(!MARK.test(text), `${name} with ${builtins.join() || 'none'}: a mark is left`);
      assert.ok(holes(text) <= holes(whole[name]!), `${name} with ${builtins.join() || 'none'}: a hole is left: ${text.match(HOLE)}`);
      for (const id of BUILTIN_TYPE_IDS) if (!builtins.includes(id)) assert.doesNotMatch(text, new RegExp(`→ \`${id}\`|\`${id}\` \\(a`), `${name} with ${builtins.join() || 'none'}`);
    }
  }
});

test('capabilities is a field of page artifacts: the tool has it only where they are offered', () => {
  const artifact = (builtins?: string[]) => toolDefinitions(undefined, builtins).find((tool) => tool.name === 'Artifact')!;
  assert.ok(artifact().inputSchema.properties.capabilities);
  assert.equal(artifact(without('page')).inputSchema.properties.capabilities, undefined);
  assert.ok(artifact(without('motion')).inputSchema.properties.capabilities);
});

test('offeredBuiltins: some of them, else no limit', () => {
  const types = (ids: readonly string[]) => ids.map((id) => ({ id }));
  assert.deepEqual(offeredBuiltins(types([...without('motion'), 'my-template'])), without('motion'));
  assert.equal(offeredBuiltins(types([...BUILTIN_TYPE_IDS, 'my-template'])), undefined);
  assert.equal(offeredBuiltins(types(['my-template'])), undefined, 'a registry that could not be read limits nothing');
});

test('an app that shows cards: the agent names the artifact and gives no address', () => {
  const cards = texts(undefined, { cards: true });
  for (const name of ['skill', 'entry', 'skill, command line', 'steps', 'prompt']) {
    assert.match(cards[name]!, /[Yy]our app shows a card/, name);
    assert.doesNotMatch(cards[name]!, /always include its view_url|Include\s+`view_url`|give the person `view_url`|`view_url` as a link/, name);
  }
  // Asked for a link and nothing else: the card is the way in here too.
  assert.match(renderSkill({ cards: true, opens: 'link' }), /Nothing opens by itself: your app shows a card/);
});

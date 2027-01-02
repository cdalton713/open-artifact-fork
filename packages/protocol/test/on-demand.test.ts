import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AGENT_PROMPT, agentPrompt, ENTRY_TOOL, ENTRY_TOOL_DEFINITION, entryToolAnswer, needsArtifactTools, onDemandPrompt, type TypeSummary } from '../src/index.ts';

describe('the tools on demand', () => {
  it('knows the words that cannot be answered without the tools', () => {
    for (const text of ['/open-artifacts slides about Q3', '/open-artifacts', 'Please use\n/open-artifacts docs', '/skill:open-artifacts slides', 'Take over open-artifacts://artifact/a1', '(open-artifacts://type/slides)']) {
      assert.equal(needsArtifactTools(text), true, text);
    }
    for (const text of ['', 'What is 2 + 2?', 'see packages/open-artifacts/README.md', '/open-artifacts-old', '/open-artifacts_x', 'https://github.com/openartifactsai/open-artifacts', 'make a deck']) {
      assert.equal(needsArtifactTools(text), false, text);
    }
  });

  it('answers the entry tool with what the session has now, and the instructions where they cannot come another way', () => {
    assert.match(entryToolAnswer(['Artifact', 'ArtifactData']), /now \(Artifact, ArtifactData\), and their instructions\. Go on with the request\.$/);
    assert.ok(entryToolAnswer(['Artifact'], AGENT_PROMPT).endsWith(`\n\n${AGENT_PROMPT}`));
    assert.match(entryToolAnswer(['Artifact'], 'given'), /given earlier in this conversation/);
    // Never the text about tools the session may not use.
    assert.equal(entryToolAnswer([], AGENT_PROMPT), 'This session may not use the Open Artifacts tools.');
  });

  it('is small beside what it stands for, and says when to make one and with what', () => {
    const short = onDemandPrompt(AGENT_PROMPT, ENTRY_TOOL);
    assert.ok(short.includes(ENTRY_TOOL));
    assert.ok(short.length + JSON.stringify(ENTRY_TOOL_DEFINITION).length < 1_300, `${short.length} and the tool`);
    // What it decides by before the call: the types, when to make one, the command.
    for (const said of [/slides/, /whiteboard/, /always means one, however small/, /asking for a deck, design,/, /\/open-artifacts <type or template>/, /in your reply/]) assert.match(short, said);
  });

  it('names the templates the person installed, which the model cannot know of otherwise', () => {
    const types: TypeSummary[] = [
      { id: 'slides', title: 'Slides', source: 'builtin' },
      { id: 'translate', title: 'Translate', source: 'installed', base: ['docs'] },
      { id: 'weekly', entry: 'weekly@team', title: 'Weekly: report', source: 'installed', base: ['page'] },
    ];
    const short = onDemandPrompt(agentPrompt({ types }), ENTRY_TOOL);
    const line = short.split('\n').find((text) => text.startsWith('- Templates the person installed'));
    assert.match(short, /export \(slides\)\.\n/, 'only what is installed');
    assert.doesNotMatch(short, /a board|\{\{/);
    assert.deepEqual(line?.match(/: ([^:]*)\.$/)?.[1]?.split(', ').sort(), ['translate', 'weekly']);
    assert.doesNotMatch(onDemandPrompt(agentPrompt({ types: types.slice(0, 1) }), ENTRY_TOOL), /Templates the person installed/);
    // By id, whichever was used last: using one leaves the text, and an app's prompt cache, as it was.
    const used = (id: string) => onDemandPrompt(agentPrompt({ types: types.map((type) => (type.id === id ? { ...type, lastUsed: 1 } : type)) }), ENTRY_TOOL);
    assert.match(used('weekly'), /: translate, weekly\.\n/);
    assert.equal(used('weekly'), used('translate'));
  });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentResultMessage, draftedText, unownedText } from '../src/agent.ts';
import { setKitLanguage } from '../src/language.ts';

test('a request put in the conversation for the person to send says so, in the Shell’s words', () => {
  assert.deepEqual(agentResultMessage({ status: 'delivered', drafted: true }, 'this board', { name: 'Codex' }), { title: 'It is in the Codex conversation now: send it there.' });
  assert.deepEqual(agentResultMessage({ status: 'delivered' }, 'this board', { name: 'Codex' }), { title: 'Sent to the agent' });
  assert.equal(draftedText('', false).sent, 'It is in the agent conversation now: send it there.');
  assert.deepEqual(draftedText('Codex', false), {
    sent: 'It is in the Codex conversation now: send it there.',
    via: 'in the conversation, for you to send',
    label: 'In the conversation, for you to send',
  });
  assert.deepEqual(draftedText('Codex', true), { sent: '已放进 Codex 的对话：到那里发出去。', via: '在对话里，等你发出', label: '在对话里，等你发出' });
});

test('uses the supplied notices for each delivery state and keeps a specific failure reason', () => {
  const status = { name: 'Kai', wakesIdle: false };
  const notices = {
    delivered: 'sent',
    drafted: (name?: string) => `drafted in ${name}`,
    queued: { title: 'queued' },
    waiting: (name: string) => ({ title: `waiting for ${name}` }),
    staged: { title: 'confirm' },
    failed: { title: 'failed', description: 'retry' },
  };
  assert.deepEqual(agentResultMessage({ status: 'delivered', drafted: true }, '', status, notices), { title: 'drafted in Kai' });
  assert.deepEqual(agentResultMessage({ status: 'delivered' }, '', status, notices), { title: 'sent' });
  assert.deepEqual(agentResultMessage({ status: 'queued' }, '', status, notices), { title: 'waiting for Kai' });
  assert.deepEqual(agentResultMessage({ status: 'queued' }, '', undefined, notices), notices.queued);
  assert.deepEqual(agentResultMessage({ status: 'staged' }, '', status, notices), notices.staged);
  assert.deepEqual(agentResultMessage({ status: 'failed' }, '', status, notices), notices.failed);
  assert.deepEqual(agentResultMessage({ status: 'failed', reason: 'offline' }, '', status, notices), { title: 'failed', description: 'offline' });
});

test('these words follow the language the page is shown in, over the browser’s', () => {
  const kept = (['navigator', 'location'] as const).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  const page = (browser: string, search: string) => {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: browser } });
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { search } });
  };
  const said = () => [draftedText('Codex').label, unownedText().title];
  const english = ['In the conversation, for you to send', 'Saved for an agent'];
  const chinese = ['在对话里，等你发出', '已暂存给智能体'];
  try {
    page('zh-CN', '');
    assert.deepEqual(said(), chinese, 'the browser’s, when the address names none');
    page('zh-CN', '?lang=en');
    assert.deepEqual(said(), english);
    page('zh-CN', '?lang=ja-JP');
    assert.deepEqual(said(), english, 'a language these words are not in');
    page('en-US', '?lang=zh-CN');
    assert.deepEqual(said(), chinese);
    // The words an editor loaded, which a host may hand it with no `lang` in the address.
    page('en-US', '');
    setKitLanguage({ uiText: text => text, uiFormat: parts => parts.join(''), uiLocale: () => 'zh-Hans' });
    assert.deepEqual(said(), chinese);
  } finally {
    setKitLanguage(undefined);
    for (const [name, descriptor] of kept) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  }
});

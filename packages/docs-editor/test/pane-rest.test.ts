import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { watchPaneRest } from '../src/embeds/pane-rest.ts';

test('a new height of the text waits until the pane has stopped, and is drawn once', () => {
  let now = 10_000;
  mock.timers.enable({ apis: ['setTimeout'] });
  mock.method(performance, 'now', () => now);
  const had = globalThis.window;
  Object.assign(globalThis, { window: globalThis });
  try {
    const pane = new EventTarget();
    const rest = watchPaneRest(pane);
    const pass = (ms: number) => {
      now += ms;
      mock.timers.tick(ms);
    };
    const drawn: string[] = [];
    rest.whenAtRest(() => drawn.push('at rest'));
    assert.deepEqual(drawn, ['at rest']);
    for (const step of ['a', 'b', 'c']) {
      pane.dispatchEvent(new Event('scroll'));
      rest.whenAtRest(() => drawn.push(step));
      pass(60);
    }
    pass(59);
    assert.deepEqual(drawn, ['at rest']);
    pass(1);
    assert.deepEqual(drawn, ['at rest', 'c']);
    pane.dispatchEvent(new Event('scroll'));
    rest.whenAtRest(() => drawn.push('gone'));
    rest.stop();
    pass(1000);
    assert.deepEqual(drawn, ['at rest', 'c']);
  } finally {
    mock.timers.reset();
    mock.restoreAll();
    Object.assign(globalThis, { window: had });
  }
});

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { dropHeldEnter } from '../src/lib/held-enter.ts';

function press(target: { tagName: string; isContentEditable?: boolean }, { key = 'Enter', repeat = true } = {}): boolean {
  let prevented = false;
  let stopped = false;
  dropHeldEnter({ key, repeat, target, preventDefault: () => (prevented = true), stopPropagation: () => (stopped = true) });
  assert.equal(prevented, stopped);
  return prevented;
}

it('a held Enter counts once on a one-line field, a check box and a button', () => {
  for (const tagName of ['INPUT', 'SPAN', 'BUTTON']) {
    assert.equal(press({ tagName }), true);
    assert.equal(press({ tagName }, { repeat: false }), false);
    assert.equal(press({ tagName }, { key: 'a' }), false);
  }
});

it('it goes on making lines where text has several', () => {
  assert.equal(press({ tagName: 'TEXTAREA' }), false);
  assert.equal(press({ tagName: 'DIV', isContentEditable: true }), false);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportVisibility, visiblePart } from '../src/lib/export-visibility.ts';
import { withAuthoredMotion } from '../src/lib/reduced-motion.ts';
import { savedPreview } from '../src/lib/saved-preview.ts';
import { useExportNotes } from '../src/state/export-notes.ts';
import type { BoardBoot } from '@openartifactsai/dc';

function previewClock() {
  let clock = 0, focused = false;
  const doc = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => focused });
  let frame: FrameRequestCallback | undefined;
  let alarm: (() => void) | undefined;
  let budget = 0;
  const view = Object.assign(new EventTarget(), {
    document: doc,
    performance: { now: () => clock },
    requestAnimationFrame(fn: FrameRequestCallback) { frame = fn; return 4; },
    cancelAnimationFrame() { frame = undefined; },
    setTimeout(fn: () => void, ms: number) { alarm = fn; budget = ms; return 5; },
    clearTimeout() { alarm = undefined; },
  });
  return {
    view,
    budget: () => budget,
    tick(delta: number) { clock += delta; frame?.(clock); },
    expire() { clock += budget; alarm?.(); },
    focus() { focused = true; },
    visibility(hidden: boolean) { doc.hidden = hidden; doc.dispatchEvent(new Event('visibilitychange')); },
  };
}

test('a visible unfocused page can keep drawing after an uninterrupted quarter second', async () => {
  const clock = previewClock();
  const gate = exportVisibility(new AbortController().signal, false, clock.view);
  const answer = gate.ready();
  assert.equal(clock.budget(), 60_000);
  for (const ms of [16, 500, 125, 125]) clock.tick(ms);
  assert.equal(await answer, false);
  const again = gate.ready();
  assert.equal(clock.budget(), 60_000);
  clock.tick(1600);
  clock.focus();
  clock.tick(16);
  assert.equal(await again, true);
  assert.equal(gate.expired(), false);
});

test('leaving the tab pauses the PDF deadline and an aborted render never waits for a new frame', async () => {
  const clock = previewClock();
  const gate = exportVisibility(new AbortController().signal, true, clock.view);
  const answer = gate.ready();
  assert.equal(clock.budget(), 1000);
  clock.tick(250);
  clock.visibility(true);
  clock.tick(7000);
  clock.visibility(false);
  assert.equal(clock.budget(), 750);
  clock.expire();
  assert.equal(await answer, true);
  assert.equal(gate.expired(), true);
  assert.equal(await gate.ready(), false);

  const controller = new AbortController();
  clock.visibility(true);
  const second = exportVisibility(controller.signal, false, clock.view);
  const waiting = second.ready();
  controller.abort();
  assert.equal(await waiting, false);
  assert.equal(await second.ready(), false);
});

test('settles again after the page disappears during a load', async () => {
  const clock = previewClock();
  const gate = exportVisibility(new AbortController().signal, false, clock.view);
  clock.focus();
  let draws = 0;
  await gate.stable(async () => {
    if (++draws === 1) {
      clock.visibility(true);
      clock.visibility(false);
    }
  });
  assert.equal(draws, 2);
});

test('frame clipping follows the visible viewport at the current zoom', () => {
  const frame = Object.assign(documentStub(), {
    offsetWidth: 400, offsetHeight: 200,
    ownerDocument: { defaultView: { innerWidth: 1000, innerHeight: 800 } },
    getBoundingClientRect: () => ({ left: -15, right: 185, top: -10, bottom: 90, width: 200 }),
  });
  assert.deepEqual(visiblePart(frame), { width: 400, height: 200, inset: [20, 0, 0, 30], scale: 0.5, visible: true });
});

function documentStub(): HTMLIFrameElement {
  return Object.assign(new EventTarget(), { style: {} }) as HTMLIFrameElement;
}

test('a static version sends an empty file intact and dismisses on a second navigation only', () => {
  const frame = documentStub();
  const boot: BoardBoot = { path: 'History.dc.html', source: '', props: {}, mode: 'static', load: async () => null, report: () => {} };
  let closed = 0;
  const dispose = savedPreview(frame, boot, '<main></main>', () => closed++);
  assert.equal(frame.__dcBoot?.source, '');
  assert.equal(frame.style.pointerEvents, 'none');
  frame.dispatchEvent(new Event('load'));
  assert.equal(frame.__dcBoot, undefined);
  assert.equal(closed, 0);
  frame.dispatchEvent(new Event('load'));
  dispose();
  frame.dispatchEvent(new Event('load'));
  assert.equal(closed, 1);
});

test('export dialogs hold the latest nonempty result and forget dismissed or empty notes', () => {
  const state = useExportNotes.getState;
  const { hold, result, show, close } = state();
  show(['small']);
  hold(true);
  assert.equal(state().notes, null);
  hold(false);
  assert.deepEqual(state().notes, ['small']);
  hold(true);
  const seen: string[] = [];
  result(['one'], () => { seen.push('one'); });
  result(['two'], () => { seen.push('two'); });
  assert.equal(seen.length, 0);
  hold(false);
  assert.equal(seen.join(','), 'two');
  hold(true);
  show(['old']);
  close();
  hold(false);
  assert.equal(state().notes, null);
  hold(true);
  show(['old']);
  result([], () => { seen.push('empty'); });
  hold(false);
  assert.equal(state().notes, null);
  assert.equal(seen.join(','), 'two');
  let dismiss = () => {};
  result(['three'], closeToast => {
    seen.push('show');
    dismiss = closeToast;
    return () => { seen.push('hide'); };
  });
  hold(true);
  const old = dismiss;
  hold(false);
  old();
  dismiss();
  hold(true);
  hold(false);
  assert.deepEqual(seen, ['two', 'show', 'hide', 'show']);
});

test('failure and a zero-size return both restore exactly the enabled preview sheets', async () => {
  const sheets = [{ disabled: false }, { disabled: true }];
  const doc = Object.assign(new EventTarget() as Document, { querySelectorAll: () => sheets });
  await assert.rejects(withAuthoredMotion(doc, async () => {
    assert.equal(sheets[0]?.disabled, true);
    throw new Error('No drawing');
  }));
  assert.equal(await withAuthoredMotion(doc, async () => 0), 0);
  assert.deepEqual(sheets, [{ disabled: false }, { disabled: true }]);
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ChromeCommand } from '@openartifactsai/protocol';
import { createEarlyGoto, EARLY_GOTO_MS } from '../src/shell/early-goto.ts';
import { gotoCommand } from '../src/shell/place.ts';

const slide = (hash: string): ChromeCommand => gotoCommand('slides', hash)!;
const element = gotoCommand('whiteboard', '#element=e1')!;

function early() {
  const sent: ChromeCommand[] = [];
  let time = 1000;
  return { sent, pass: (ms: number) => (time += ms), places: createEarlyGoto((command) => sent.push(command), () => time) };
}

describe('a goto that comes before the page can follow it', () => {
  it('is sent again once a page that says its place says one, and only once', () => {
    const { sent, places } = early();
    places.coming();
    places.go(slide('#slide-~7'));
    // The page can report before its slides are there.
    places.reported('slides', true);
    assert.equal(sent.length, 1);
    places.placed('slides', '#slide-~1');
    assert.deepEqual(sent, [slide('#slide-~7'), slide('#slide-~7')]);
    places.placed('slides', '#slide-~1');
    assert.equal(sent.length, 2);
  });

  it('is not sent again when the page is there already, however the place is written', () => {
    const { sent, places } = early();
    places.go(slide('#slide-~7'));
    places.placed('slides', '#slide-~7');
    assert.equal(sent.length, 1);
    const sheets = early();
    sheets.places.go(gotoCommand('sheets', '#sheet-s2')!);
    sheets.places.placed('sheets', '#page=s2');
    assert.equal(sheets.sent.length, 1);
  });

  it('follows the first ready report of a page that says no place on its own', () => {
    for (const type of ['whiteboard', 'data', 'page'] as const) {
      const { sent, places } = early();
      places.go(element);
      // A board asks to stay covered until it is loaded, and hears nothing before.
      places.reported(type, false);
      assert.equal(sent.length, 1, type);
      places.reported(type, true);
      places.reported(type, true);
      assert.equal(sent.length, 2, type);
    }
  });

  it('keeps only the last one', () => {
    const { sent, places } = early();
    places.go(slide('#slide-~2'));
    places.go(slide('#slide-~3'));
    places.placed('slides', '#slide-~1');
    assert.deepEqual(sent.slice(2), [slide('#slide-~3')]);
  });

  it('goes once to a page that listens, and is kept again when a new document comes', () => {
    const { sent, places } = early();
    places.placed('slides', '#slide-~1');
    places.go(slide('#slide-~2'));
    places.placed('slides', '#slide-~1');
    assert.equal(sent.length, 1);
    places.coming();
    places.go(slide('#slide-~3'));
    places.placed('slides', '#slide-~1');
    assert.equal(sent.length, 3);
  });

  it('survives the page loading again before it could go anywhere', () => {
    const { sent, places } = early();
    places.go(slide('#slide-~7'));
    places.coming();
    places.placed('slides', '#slide-~1');
    assert.equal(sent.length, 2);
  });

  it('is given up a while after the page shows: a place reported then is one the person went to', () => {
    const { sent, pass, places } = early();
    places.go(slide('#slide-~7'));
    // A slow page: the wait starts anew when it shows.
    pass(EARLY_GOTO_MS * 2);
    places.shown();
    pass(EARLY_GOTO_MS);
    places.placed('slides', '#slide-~1');
    assert.equal(sent.length, 2);
    const late = early();
    late.places.go(slide('#slide-~7'));
    late.places.shown();
    late.pass(EARLY_GOTO_MS + 1);
    late.places.placed('slides', '#slide-~1');
    assert.equal(late.sent.length, 1);
  });
});

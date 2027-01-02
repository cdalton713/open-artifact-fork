import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide } from '@openartifactsai/slides-core';
import { swipeTurn } from '../src/lib/swipe.ts';
import { waitingClip } from '../src/lib/waiting-clip.ts';
import { playedNumber } from '../src/services/present.ts';
import { waysOn } from '../src/services/export/page-bar.ts';
import { watchName } from '../src/services/export/page-media.ts';
import { spokenWords, type SpokenPart } from '../src/services/export/page-speech.ts';
import { pageName } from '../src/services/export/page-tools.ts';
import { PLAYER_CSS, PLAYER_SCRIPT } from '../src/services/export/player.ts';

const alone = <T>(shared: T): T => new Function(`return (${String(shared)})`)() as T;

describe('the presenter in an HTML export', () => {
  it('is a script that parses', () => {
    assert.doesNotThrow(() => new Function(PLAYER_SCRIPT));
  });

  it('carries what it shares with the show as text that runs alone', () => {
    assert.equal(alone(playedNumber)([{ order: 2, enter: [0], exit: [], auto: false }], 0), 1);
    assert.equal(alone(playedNumber)([], 0), Infinity);
    assert.equal(alone(swipeTurn)(-80, 10, 200), 1);
    assert.equal(alone(waitingClip)([{ after: 'none' }, { after: '2' }, {}], 1), 2);
  });

  it('knows clips that come after a step, and parts that come in one by one', () => {
    assert.match(PLAYER_SCRIPT, /openArtifactsAfter|data-open-artifacts-after/);
    assert.equal(PLAYER_CSS.split('{').length, PLAYER_CSS.split('}').length);
  });
});

describe('what a page of the file is called', () => {
  const page = (html: string): string => pageName(compileSlide(`<section class="slide">${html}</section>`, { id: 'one', lints: false }).slide, 2, 5);

  it('has its place and its title', () => {
    assert.equal(page('<p>Before</p><h2>Results</h2>'), 'Slide 2 of 5: Results');
    assert.equal(page('<p>Only a line</p>'), 'Slide 2 of 5: Only a line');
  });

  it('is its place alone without words', () => {
    assert.equal(page('<div style="position:absolute;left:0;top:0;width:100px;height:100px;background:#f00"></div>'), 'Slide 2 of 5');
  });

  it('keeps a long title short', () => {
    const name = page(`<h1>${'word '.repeat(60)}</h1>`);
    assert.ok(name.endsWith('\u2026'));
    assert.ok(name.length <= 'Slide 2 of 5: '.length + 80);
  });
});

it('names the link to a hosted video by its description, or by the site it is on', () => {
  assert.equal(watchName(undefined, 'https://www.youtube.com/watch?v=x'), 'youtube.com');
  assert.equal(watchName(' ', 'https://vimeo.com/1'), 'vimeo.com');
  assert.equal(watchName('The launch', 'https://www.youtube.com/watch?v=x'), 'The launch');
});

describe('the bar under the slide', () => {
  const place = { slide: 0, slides: 3, done: 0, steps: 2, lead: 0, repeat: false, clipWaits: false };
  const ways = alone(waysOn);

  it('leads nowhere back from the start, and nowhere on from the end', () => {
    assert.deepEqual(ways(place), { back: false, forward: true });
    assert.deepEqual(ways({ ...place, slide: 2, done: 1 }), { back: true, forward: true });
    assert.deepEqual(ways({ ...place, slide: 2, done: 2 }), { back: true, forward: false });
  });

  it('goes back over the steps of the first slide, but not over those that played by themselves', () => {
    assert.equal(ways({ ...place, done: 1 }).back, true);
    assert.equal(ways({ ...place, done: 1, lead: 1 }).back, false);
  });

  it('goes on from the end of a deck that repeats, and to a clip still waiting there', () => {
    const end = { ...place, slide: 2, done: 2 };
    assert.equal(ways({ ...end, repeat: true }).forward, true);
    assert.equal(ways({ ...end, clipWaits: true }).forward, true);
  });
});

describe('what a step says to a screen reader', () => {
  const said = (part: SpokenPart): string => alone(spokenWords)(part, 'empty').replace(/\s+/g, ' ').trim();

  it('is its words, apart from line to line and unbroken within one', () => {
    const line = { parts: [{ text: 'Rev' }, { inline: true, parts: [{ text: 'enue' }] }] };
    assert.equal(said({ parts: [line, { parts: [{ text: 'doubled' }] }] }), 'Revenue doubled');
  });

  it('is the description of a picture', () => {
    assert.equal(said({ parts: [{ name: 'A lighthouse' }, { text: 'At dusk' }] }), 'A lighthouse At dusk');
  });

  it('is a table row by row, with its empty cells', () => {
    const cells = (...texts: string[]): SpokenPart => ({ cells: texts.map((text) => ({ parts: [{ text }] })) });
    assert.equal(said({ parts: [cells('Year', 'Sales'), cells('2025', ' ')] }), 'Year, Sales. 2025, empty.');
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALL_SKIPPED,
  PRESENT_TIP,
  awaitsShow,
  isPhone,
  notesUnavailable,
  playMode,
  readNotesChoice,
  showWindowSize,
  startsWaitingShow,
  touchPresentTip,
  windowBlockedToast,
  writeNotesChoice,
} from '../src/lib/present-start.ts';
import { draftHereAnnouncement } from '../src/lib/draft-here.ts';

describe('starting a show', () => {
  it('plays "This window" full screen only where the browser has no full screen', () => {
    assert.equal(playMode('page', true), 'page');
    assert.equal(playMode('page', false), 'screen');
    assert.equal(playMode('screen', true), 'screen');
    assert.equal(playMode('window', false), 'window');
  });

  it('words the Present button', () => {
    assert.equal(PRESENT_TIP, 'Present from the current slide');
    assert.equal(ALL_SKIPPED, 'Every slide is skipped — unskip one to present');
  });

  it('words the touch Play button by full screen and notes', () => {
    assert.equal(touchPresentTip(true, true), 'Present full screen from the current slide, speaker notes below it');
    assert.equal(touchPresentTip(true, false), 'Present full screen from the current slide');
    assert.equal(touchPresentTip(false, true), 'Present from the current slide, speaker notes below it');
    assert.equal(touchPresentTip(false, false), 'Present from the current slide');
  });

  it('says how to add notes, unless the deck is read-only', () => {
    assert.equal(notesUnavailable(false), 'No speaker notes in this presentation yet—to add them, open the View menu and choose Speaker notes');
    assert.equal(notesUnavailable(true), 'No speaker notes in this presentation');
  });

  it('says the show stays here when its window cannot open', () => {
    assert.equal(windowBlockedToast(false), 'Couldn’t open a new window, so the presentation is playing in this one. Pop-ups are blocked or not supported here.');
    assert.equal(
      windowBlockedToast(true),
      'Couldn’t open a new window, so the presentation is playing in this one without speaker notes. Pop-ups are blocked or not supported here.',
    );
  });

  it('sizes the show window 1280 wide in the slide’s proportions', () => {
    assert.deepEqual(showWindowSize(1920, 1080), { width: 1280, height: 720 });
    assert.deepEqual(showWindowSize(1024, 768), { width: 1280, height: 960 });
    assert.deepEqual(showWindowSize(1000, 333), { width: 1280, height: 426 });
  });

  it('remembers the notes choice as 1 or 0, off by default', () => {
    assert.equal(readNotesChoice(null), false);
    assert.equal(readNotesChoice('1'), true);
    assert.equal(readNotesChoice('0'), false);
    assert.equal(readNotesChoice('yes'), false);
    assert.equal(writeNotesChoice(true), '1');
    assert.equal(writeNotesChoice(false), '0');
  });
});

describe('a deck opened on a phone', () => {
  const opening = { phone: true, hash: '', seen: false, left: false };
  const quiet = { writing: false, acted: false, recovery: false, commenting: false };

  it('tells a phone by a finger and a screen under 600 px on its shorter side', () => {
    assert.equal(isPhone(true, { width: 390, height: 844 }), true);
    assert.equal(isPhone(true, { width: 844, height: 390 }), true);
    assert.equal(isPhone(true, { width: 599, height: 960 }), true);
    assert.equal(isPhone(true, { width: 600, height: 960 }), false);
    assert.equal(isPhone(false, { width: 390, height: 844 }), false);
  });

  it('waits for the show, unless a link, this tab or this device says otherwise', () => {
    assert.equal(awaitsShow(opening), true);
    assert.equal(awaitsShow({ ...opening, phone: false }), false);
    assert.equal(awaitsShow({ ...opening, hash: '#slide-2' }), false);
    assert.equal(awaitsShow({ ...opening, hash: '#comment-7' }), false);
    assert.equal(awaitsShow({ ...opening, seen: true }), false);
    assert.equal(awaitsShow({ ...opening, left: true }), false);
  });

  it('starts the show only when nothing in the editor comes first', () => {
    assert.equal(startsWaitingShow(quiet), true);
    for (const first of ['writing', 'acted', 'recovery', 'commenting'] as const) {
      assert.equal(startsWaitingShow({ ...quiet, [first]: true }), false, first);
    }
  });
});

describe('draft-here announcement', () => {
  it('names the slide, then the draft', () => {
    assert.equal(draftHereAnnouncement(2, 9, 'Pricing'), 'Slide 3 of 9: Pricing. Your draft comment is here.');
    assert.equal(draftHereAnnouncement(0, 4, undefined), 'Slide 1 of 4. Your draft comment is here.');
    assert.equal(draftHereAnnouncement(0, 4, ''), 'Slide 1 of 4. Your draft comment is here.');
  });
});

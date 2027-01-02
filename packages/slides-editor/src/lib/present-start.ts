import { uiFormat, uiText } from '../i18n/locale.ts';

/**
 * Starting a show: the ways to present, the Present button's tips, the
 * remembered speaker-notes choice, what a pop-up that cannot open turns
 * into, and the size of a show window.
 */

/**
 * Where a show plays: full screen (`screen`), filling this browser window
 * (`page`), or in a window of its own (`window`) while this page shows the
 * speaker view.
 */
export type PresentMode = 'screen' | 'page' | 'window';

/** The Present button's tip. */
export const PRESENT_TIP = uiText('Present from the current slide');
/** Why the Present button is off when the deck has slides but none plays. */
export const ALL_SKIPPED = uiText('Every slide is skipped \u2014 unskip one to present');

/** A speaker-notes pop-up blocked in a show that is not full screen. */
export const NOTES_BLOCKED = uiText('Couldn\u2019t open speaker notes. Pop-ups are blocked or not supported here.');
/** A speaker-notes pop-up blocked as a full-screen show starts: the notes dock under the slide. */
export const NOTES_DOCKED = uiText('Couldn\u2019t open a notes window here (no pop-ups, or one was blocked), so the notes are below the slide.');

/** The mode a choice plays in: "This window" is full screen where the browser has no full screen to leave. */
export function playMode(mode: PresentMode, fullscreenAvailable: boolean): PresentMode {
  return mode === 'page' && !fullscreenAvailable ? 'screen' : mode;
}

/** The single Play button's tip on a touch screen (it presents full screen where it can, with notes when there are some). */
export function touchPresentTip(fullscreen: boolean, notes: boolean): string {
  const how = fullscreen ? uiText('Present full screen from the current slide') : uiText('Present from the current slide');
  return notes ? uiFormat`${how}, speaker notes below it` : how;
}

/** Why the "Speaker notes" box is off: no slide has notes. */
export function notesUnavailable(readOnly: boolean): string {
  return readOnly
    ? uiText('No speaker notes in this presentation')
    : uiText('No speaker notes in this presentation yet\u2014to add them, open the View menu and choose Speaker notes');
}

/** The toast when the show window could not open and the show plays in this one. */
export function windowBlockedToast(notes: boolean): string {
  return notes
    ? uiText('Couldn\u2019t open a new window, so the presentation is playing in this one without speaker notes. Pop-ups are blocked or not supported here.')
    : uiText('Couldn\u2019t open a new window, so the presentation is playing in this one. Pop-ups are blocked or not supported here.');
}

/** A screen with a shorter side than this is a phone's, px. */
const PHONE_SCREEN = 600;

/** A phone-sized screen, whichever way it is held. */
export function isPhoneSized(screen: { width: number; height: number }): boolean {
  return Math.min(screen.width, screen.height) < PHONE_SCREEN;
}

/** Used with a finger on a phone-sized screen. */
export function isPhone(coarse: boolean, screen: { width: number; height: number }): boolean {
  return coarse && isPhoneSized(screen);
}

/** The page as it opens, before the deck is read. */
export interface PageOpening {
  phone: boolean;
  /** `#…` of the address: a link to a slide or a comment. */
  hash: string;
  /** The deck was open in this tab before. */
  seen: boolean;
  /** A show of the deck was left on this device. */
  left: boolean;
}

/** On a phone a deck opens in the show, once: not from a link to a place in it, nor after its show was left for the editor. */
export function awaitsShow({ phone, hash, seen, left }: PageOpening): boolean {
  return phone && hash === '' && !seen && !left;
}

/** What is going on once the deck is read. */
export interface DeckOpening {
  /** The agent is writing the deck. */
  writing: boolean;
  /** The person moved to another slide, selected or focused something. */
  acted: boolean;
  /** Unsaved changes of an earlier visit wait for a choice. */
  recovery: boolean;
  commenting: boolean;
}

/** The show a phone waits for starts, unless something in the editor comes first. */
export function startsWaitingShow({ writing, acted, recovery, commenting }: DeckOpening): boolean {
  return !writing && !acted && !recovery && !commenting;
}

/** Width of a show window, px. */
export const SHOW_WINDOW_WIDTH = 1280;

/** A show window's size: {@link SHOW_WINDOW_WIDTH} wide, as tall as the slide's proportions make it. */
export function showWindowSize(slideWidth: number, slideHeight: number): { width: number; height: number } {
  return { width: SHOW_WINDOW_WIDTH, height: Math.round((SHOW_WINDOW_WIDTH * slideHeight) / slideWidth) };
}

/** Reads the remembered "Speaker notes" choice: on only when stored as `1`. */
export function readNotesChoice(stored: string | null): boolean {
  return stored === '1';
}

/** The stored form of the "Speaker notes" choice. */
export function writeNotesChoice(on: boolean): string {
  return on ? '1' : '0';
}

/**
 * The comma key of a phone's number pad, in a number field whose decimals the browser writes with a point: the browser
 * makes nothing of the comma, so the person cannot type 1.5 at all. Here the key types the point.
 */

import { decimalCommaIn, writesDecimalComma } from './decimal-region.ts';

/** A key on the screen is down and up again at once; one of a real keyboard takes longer. */
const SCREEN_KEY_MS = 2;
/** Regions looked at in one go, so that the search holds nothing up. */
const REGIONS_A_STEP = 20;

/** The number field an event is in, unless it takes whole numbers only. */
function decimalFieldOf(ev: Event): HTMLInputElement | null {
  const at = ev.composedPath()[0];
  if (!(at instanceof HTMLInputElement) || at.type !== 'number' || at.inputMode === 'numeric') return null;
  return at.step !== '' && Number.isInteger(Number(at.step)) ? null : at;
}

const searches = new Map<string, (count: number) => boolean | null>();
/** Whether numbers have a comma where the phone is now; null while that takes more than `count` regions to say. */
function commaHere(count: number): boolean | null {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  let look = searches.get(timeZone);
  if (!look) searches.set(timeZone, (look = decimalCommaIn(timeZone, navigator.languages)));
  return look(count);
}

/** Finds that out ahead, a step at a time, when the person first comes to such a field. */
function lookAhead(needed: () => boolean): void {
  const step = (): void => {
    if (commaHere(REGIONS_A_STEP) === null) setTimeout(step, 0);
  };
  const begin = (ev: Event): void => {
    if (!decimalFieldOf(ev)) return;
    removeEventListener('focusin', begin, true);
    removeEventListener('keydown', begin, true);
    setTimeout(() => needed() && step(), 0);
  };
  addEventListener('focusin', begin, true);
  addEventListener('keydown', begin, true);
}

/**
 * A number field keeps quiet about a point at its end ("1." reads as "1"), and its caret may stay in front of it: the
 * next key goes behind it, unless the person puts the caret somewhere else first.
 */
function typeBehindPoint(field: HTMLInputElement): void {
  const next = (ev: Event): void => {
    for (const type of ['keydown', 'pointerdown', 'blur']) field.removeEventListener(type, next);
    if (ev.type === 'keydown') getSelection()?.modify('move', 'forward', 'lineboundary');
  };
  for (const type of ['keydown', 'pointerdown', 'blur']) field.addEventListener(type, next);
}

function typePoint(field: HTMLInputElement): void {
  const { value } = field;
  document.execCommand('insertText', false, '.');
  if (field.value === value && /^-?\d+$/.test(value)) typeBehindPoint(field);
}

/** iPhone: the comma comes as an input with no text, between a key down and up. */
function onIPhone(): void {
  let comma: { target: EventTarget | null; at: number; lost: boolean } | null = null;
  lookAhead(() => true);
  addEventListener('keydown', (ev: KeyboardEvent) => (comma = ev.key === ',' && !ev.repeat ? { target: ev.target, at: ev.timeStamp, lost: false } : null), true);
  addEventListener('beforeinput', (ev: InputEvent) => {
    if (comma) comma.lost = ev.data === '';
  }, true);
  addEventListener('keyup', (ev: KeyboardEvent) => {
    if (!comma?.lost || ev.key !== ',' || ev.target !== comma.target || ev.timeStamp - comma.at >= SCREEN_KEY_MS) return;
    const field = decimalFieldOf(ev);
    if (field?.inputMode === 'decimal' && commaHere(Infinity)) typePoint(field);
  }, true);
}

/** The page's own listeners let a point into the field. */
function takesPoint(field: HTMLInputElement): boolean {
  const point = { data: '.', inputType: 'insertText', bubbles: true, cancelable: true, composed: true };
  return field.dispatchEvent(new InputEvent('beforeinput', point)) && field.dispatchEvent(new InputEvent('textInput', point));
}

/** Android: the browser drops the comma, or the page refuses it, where the phone's language has one and the browser's not. */
function onAndroid(): void {
  const differs = (): boolean => writesDecimalComma(navigator.language) && !writesDecimalComma();
  lookAhead(differs);
  let before: string | null = null;
  for (const type of ['beforeinput', 'textInput'] as const) {
    addEventListener(type, (ev: Event) => (before = decimalFieldOf(ev)?.value ?? null), true);
    addEventListener(type, (ev: Event) => {
      if (!('data' in ev) || ev.data !== ',' || (type === 'beforeinput' && !ev.defaultPrevented)) return;
      const field = decimalFieldOf(ev);
      if (!field?.matches(':focus') || field.value !== before || !differs() || !commaHere(Infinity) || !takesPoint(field)) return;
      ev.preventDefault();
      typePoint(field);
    });
  }
}

/** In a web view of an app, and in Chrome set to the Spanish of any region but Costa Rica. */
function dropsComma(): boolean {
  const { userAgent, language } = navigator;
  if (userAgent.includes('; wv)')) return true;
  return userAgent.includes('Android') && userAgent.includes(' Chrome/') && language.startsWith('es-') && language !== 'es-CR';
}

export function commaTypesPoint(): void {
  if (navigator.platform === 'iPhone') onIPhone();
  else if (dropsComma()) onAndroid();
}

/**
 * The page's own behaviors, loaded right after the Frame Runtime (client/runtime.ts) in every page the server sends.
 * The runtime carries the capabilities; this carries what the person feels while using the page in the shell:
 *
 * - the place the person was reading, kept per tab and per page of the artifact, and from one visit to the next;
 * - what a reload after a file change puts back (scroll boxes, focus, the selection, input typed meanwhile), when the
 *   new version can be looked at, and going to what it changed for the request the person waits for;
 * - style sheets and pictures that were lost while the server could not be reached;
 * - links, forms and downloads, which leave the frame through the shell;
 * - the host's keyboard shortcuts, the body's tab stop and its focus ring;
 * - a fragment that does not jump, the guard on focus while the shell is hidden, and taps on touch screens;
 * - whose the keyboard is: the focus the page gets back from the shell, an Escape nobody used, the way out of Tab;
 * - the print, review and translation modules, loaded when the shell first asks for them.
 *
 * What the behaviors share is in page/frame.ts; a behavior large enough for a file of its own is beside it. Served as
 * one classic script: esbuild bundles the files, or from source the server joins them (`clientScriptFromSource`).
 */

import { closesSomething } from '@openartifactsai/runtime/unused-keys';
import { typesLetter } from './letter-key.ts';
import { arriveAt, followFragment } from './page/arrival.ts';
import { passUnusedInput } from './page/card-input.ts';
import { commaTypesPoint } from './page/decimal-point.ts';
import { tellWhenDrawn } from './page/drawn.ts';
import { passEscapeOn } from './page/escape.ts';
import { giveFocusBack } from './page/focus-back.ts';
import { followChanges } from './page/follow-changes.ts';
import { find, fragmentTarget, framed, fromShell, hash, inFront, isRecord, listenToShell, loaded, named, nested, nextFrame, openedPath, pagePath, parsed, post, readStored, scrollBoxTo, store, tab, unstore } from './page/frame.ts';
import { followLinks, isChromium } from './page/links.ts';
import { loadLostFilesAgain } from './page/lost-files.ts';
import { keepEarlyErrors, onDemand } from './page/modules.ts';
import { setAway, watchPlayback } from './page/playback.ts';
import { followPrints } from './page/print-pass.ts';
import { keepReadingPlace } from './page/reading-place.ts';
import { setCommenting } from './page/reveal.ts';
import { letGoOfFocusInSafari } from './page/safari-focus.ts';
import { stopObserversOnLeave } from './page/safari-observers.ts';
import { stopAtScrollers, unhurried } from './page/scroller-stops.ts';
import { offerSelectedText } from './page/selected-text.ts';
import { shownInside } from './page/shown-inside.ts';
import { openTabWayOut } from './page/tab-way-out.ts';
import { keepTouchTextInside } from './page/touch-text.ts';
import { caretToEnd, typeInto } from './page/type-on.ts';
import { readAgainOnceShown } from './page/voice-over.ts';

(() => {
  'use strict';
  const w = window as Window & {
    __openArtifactsPage?: true;
    /** What init said, kept by the runtime for when init came before this script started. */
    __openArtifactsShellInit?: Record<string, unknown>;
  };
  if (w.__openArtifactsPage) return;
  w.__openArtifactsPage = true;
  listenToShell();
  shownInside();
  stopObserversOnLeave();

  // ---- the window's place, kept per tab and from one visit to the next -------------------------------------------------

  if (!nested) keepReadingPlace();

  // ---- what a reload after a file change puts back -------------------------------------------------------------------

  /**
   * The shell asks for this (`__frame_hot_capture`) just before it loads the page again for a file change. The new
   * page takes it at its start: only when it is the same page, and only for a few seconds.
   */
  interface ReloadState {
    gen: number;
    at: number;
    path: string;
    /** The last input recorded when this was taken: what came after is played into the new page. */
    seq: number;
    /** Scrolled elements with an id: id, top, left, and whether the page before never got to scroll it there. */
    boxes?: [string, number, number, true?][];
    /** Scrolled elements without one, above the fragment's target: how many steps up, its tag, top, left. */
    above?: [number, string, number, number][];
    focus?: { id: string; control?: ControlMark; value?: string; draftBase?: number; inactive?: true; sel?: [number, number] };
  }
  /** A focused control described by what the person sees of it, for an id the page generates anew on each load. */
  interface ControlMark {
    role: string;
    name: number;
    within: number[];
  }
  /** An input recorded between the capture and the new page. */
  interface RecordedInput {
    seq: number;
    type: string;
    id?: string;
    x?: number;
    y?: number;
    button?: number;
    key?: string;
    code?: string;
    shift?: true;
    checked?: boolean;
  }
  const RELOAD_KEY = 'open-artifacts:reload';
  const INPUT_KEY = 'open-artifacts:reload-input';
  const RELOAD_FRESH_MS = 10_000;
  const MAX_BOXES = 32;
  const MAX_UP = 64;
  const MAX_INPUTS = 256;
  const MAX_FIELD = 8192;
  const RESTORE_FRAMES = 30;
  const INPUT_TYPES = ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup'];
  /** Ids a framework makes up on each render (React's `useId` and the like): they may name another control after a reload. */
  const MADE_UP_ID = /(?:^|\W)(?::[rR][0-9a-zH]+:|«[rR][0-9a-zH]+»|_[rR]_[0-9a-zH]+_)(?:\W|$)/;
  const TEXT_TYPES = /^(?:text|search|url|tel|)$/;

  const isField = (el: unknown): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
  const isTextField = (el: unknown): el is HTMLInputElement | HTMLTextAreaElement =>
    el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_TYPES.test(el.type));

  // Keep a person's draft across edits, without treating a value the old page supplied as a draft.
  const edited = new WeakSet<Element>();
  const draftBase = (el: HTMLInputElement | HTMLTextAreaElement): number => hash(JSON.stringify([el.type, el.name, el.defaultValue]));
  // A draft restored in the background won't be the active element if another file change arrives.
  let backgroundDraft: HTMLInputElement | HTMLTextAreaElement | null = null;

  const SECRET_WORD = /^(?:pass(?:word|wd|code|phrase)?|pwd|secret|token|apikey|cv[vc]|ssn|iban|pin|(?:card|cc|account|acct|routing)(?:number|num|no))\d*$/;
  const SECRET_PAIR = /^(?:api key|(?:card|cc|account|acct|routing) (?:number|num|no))\d*$/;
  const SECRET_AUTOCOMPLETE = /\b(?:off|new-password|current-password|one-time-code|cc-[a-z-]+)\b/i;
  /** A field whose content is none of the shell's business: passwords, card numbers, autofilled values. */
  function isSecret(el: EventTarget | null | undefined): boolean {
    if (!isField(el)) return false;
    if ((el as Element & { __artifactSecret?: boolean }).__artifactSecret === true) return true;
    if (el instanceof HTMLInputElement && el.type === 'password') return true;
    for (const selector of [':autofill', ':-webkit-autofill']) {
      try {
        if (el.matches(selector)) return true;
      } catch {
        // not a selector this browser knows
      }
    }
    const named = [el.name, el.id].some((text) => {
      const words = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
      return words.some((word, i) => SECRET_WORD.test(word) || SECRET_PAIR.test(`${word} ${words[i + 1] ?? ''}`));
    });
    return named || SECRET_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '') || SECRET_AUTOCOMPLETE.test(el.form?.getAttribute('autocomplete') ?? '');
  }

  const ROLE_OF_TAG: Record<string, string> = {
    a: 'link', area: 'link', aside: 'complementary', dialog: 'dialog', fieldset: 'group', form: 'form', li: 'listitem',
    main: 'main', nav: 'navigation', section: 'region', table: 'table', td: 'cell', th: 'columnheader', tr: 'row',
  };
  const GROUP_ROLES = /^(?:toolbar|group|radiogroup|region|listbox|tree|treegrid|grid|table|tablist|tabpanel|menu|menubar|dialog|alertdialog|navigation|complementary|form|search|main)$/;
  const ITEM_ROLES = /^(?:row|option|treeitem|gridcell|cell|tab|listitem|menuitem)$/;
  const CONTENT_NAMED = /^(?:button|link|summary|checkbox|radio|switch|columnheader|rowheader|menuitemcheckbox|menuitemradio|row|option|treeitem|gridcell|cell|tab|listitem|menuitem)$/;

  function roleOf(el: Element): string {
    const given = el.getAttribute('role')?.trim().split(/\s+/, 1)[0]?.toLowerCase();
    return (given || (el instanceof HTMLInputElement ? `input:${el.type}` : ROLE_OF_TAG[el.localName]) || el.localName).slice(0, 32);
  }
  const squeeze = (text: string | null | undefined): string => (text ?? '').slice(0, 1000).trim().replace(/\s+/g, ' ');
  function textOf(el: Element | null | undefined): string {
    if (!el) return '';
    let text = '';
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = 0; n < 256 && text.length < 80 && walk.nextNode(); n++) {
      if (!walk.currentNode.parentElement?.closest('textarea,select,script,style')) text = squeeze(`${text} ${walk.currentNode.nodeValue ?? ''}`);
    }
    return text.slice(0, 80);
  }
  function nameOf(el: Element, fromContent: boolean): string {
    const labelledBy = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/, 8).map((id) => (id ? textOf(document.getElementById(id)) : '')).join(' ');
    return (
      squeeze(el.getAttribute('aria-label')) ||
      squeeze(labelledBy) ||
      textOf(isField(el) ? el.labels?.[0] : null) ||
      textOf(el.localName === 'fieldset' ? el.querySelector(':scope > legend') : null) ||
      (fromContent ? textOf(el) : '') ||
      squeeze(el.getAttribute('title')) ||
      squeeze(el.getAttribute('placeholder'))
    );
  }
  function markOf(el: Element): ControlMark {
    const role = roleOf(el);
    const within: number[] = [];
    let up = el.parentElement;
    for (let steps = 0; up && steps < MAX_UP && within.length < 8; up = up.parentElement, steps++) {
      const upRole = roleOf(up);
      const item = ITEM_ROLES.test(upRole);
      const label = item || GROUP_ROLES.test(upRole) ? nameOf(up, item) : '';
      if (label) within.push(hash(`${upRole} ${label}`));
    }
    return { role, name: hash(nameOf(el, CONTENT_NAMED.test(role))), within };
  }
  const sameMark = (a: ControlMark, b: ControlMark): boolean => a.role === b.role && a.name === b.name && a.within.join() === b.within.join();

  /** The element to focus again: by id, and for a made-up id only while it still names the same control. */
  function focusTargetOf(state: ReloadState): HTMLElement | SVGElement | null {
    const focus = state.focus;
    const el: Element | null = focus ? document.getElementById(focus.id) : null;
    if (!(el instanceof HTMLElement || el instanceof SVGElement) || isSecret(el)) return null;
    if (!MADE_UP_ID.test(focus!.id) || !focus!.control) return el;
    try {
      return sameMark(focus!.control, markOf(el)) ? el : null;
    } catch {
      return null;
    }
  }

  const scrolls = (el: Element, top: number, left: number): boolean => {
    const style = getComputedStyle(el);
    const can = /auto|scroll|overlay/;
    return (top === 0 || can.test(style.overflowY)) && (left === 0 || can.test(style.overflowX));
  };
  const isWindowScroller = (el: Element): boolean => el === document.body || el === document.documentElement || el === document.scrollingElement;

  function captureReload(gen: number, seq: number): ReloadState {
    const state: ReloadState = { gen, at: Date.now(), path: pagePath, seq };
    const offset = (el: Element): [number, number] => [Math.round(el.scrollTop), Math.round(el.scrollLeft)];
    const scrolled = [...document.querySelectorAll('[id]')].filter((el) => el.id.length <= 128 && offset(el).some(Boolean) && !isWindowScroller(el));
    const boxes: NonNullable<ReloadState['boxes']> = scrolled.map((el) => [el.id, ...offset(el)]);
    // A change right after another: what this page has not put back yet goes on to the next one, once.
    for (const [id, top, left] of notPutBack()) if (!boxes.some(([had]) => had === id)) boxes.push([id, top, left, true]);
    if (boxes.length) state.boxes = boxes.slice(0, MAX_BOXES);
    // Scrolled boxes without an id hold the fragment's target: found again by their steps up from it.
    const target = fragmentTarget();
    const above: [number, string, number, number][] = [];
    let up = target?.parentElement ?? null;
    for (let steps = 1; up && steps <= MAX_UP && above.length < MAX_BOXES; up = up.parentElement, steps++) {
      const top = Math.round(up.scrollTop);
      const left = Math.round(up.scrollLeft);
      if ((top || left) && (!up.id || up === document.body) && !isWindowScroller(up) && scrolls(up, top, left)) above.push([steps, up.localName, top, left]);
    }
    if (above.length) state.above = above;
    const focused = document.hasFocus();
    const active = !focused && document.activeElement === document.body && backgroundDraft?.isConnected ? backgroundDraft : document.activeElement;
    if (active instanceof HTMLElement && active.id && active !== document.body && (focused || edited.has(active)) && !isSecret(active)) {
      const focus: NonNullable<ReloadState['focus']> = { id: active.id };
      if (!focused) focus.inactive = true;
      if (MADE_UP_ID.test(active.id)) {
        try {
          focus.control = markOf(active);
        } catch {
          // described without it: focus only by id
        }
      }
      if (isTextField(active) && active.value.length <= MAX_FIELD) {
        focus.value = active.value;
        if (edited.has(active)) focus.draftBase = draftBase(active);
      }
      try {
        const field = active as HTMLInputElement;
        if (typeof field.selectionStart === 'number' && typeof field.selectionEnd === 'number') focus.sel = [field.selectionStart, field.selectionEnd];
      } catch {
        // a field type without a selection
      }
      state.focus = focus;
    }
    return state;
  }

  /** What a reload left has been put back, or is of no use any more. */
  function forgetReload(): void {
    unstore(RELOAD_KEY);
    unstore(INPUT_KEY);
  }
  /** Read only: a page whose files change once more before it is in front leaves it all to the version after it. */
  function readReload(): ReloadState | null {
    const value = readStored(RELOAD_KEY);
    if (!isRecord(value) || value.path !== pagePath || typeof value.at !== 'number' || Date.now() - value.at > RELOAD_FRESH_MS) {
      forgetReload();
      return null;
    }
    return value as unknown as ReloadState;
  }

  function readInputs(): RecordedInput[] {
    const value = readStored(INPUT_KEY);
    return Array.isArray(value)
      ? value.filter((e): e is RecordedInput => isRecord(e) && typeof e.seq === 'number' && typeof e.type === 'string' && INPUT_TYPES.includes(e.type)).slice(0, MAX_INPUTS)
      : [];
  }

  /** The scrolled boxes this page was handed and has not come to: none once the person has done something. */
  let notPutBack = (): NonNullable<ReloadState['boxes']> => [];
  /** Puts back what still waits for the page's load, for a page that is replaced before it. */
  let putBackNow = (): void => undefined;

  /** Puts the scrolled boxes back; true once every one is where it was (or gone from the page). */
  function restoreBoxes(state: ReloadState, done: WeakSet<Element>, force: boolean): boolean {
    let all = true;
    const wanted: [Element | null, number, number][] = (state.boxes ?? []).map(([id, top, left]) => [document.getElementById(id), top, left]);
    const target = fragmentTarget();
    for (const [steps, tag, top, left] of state.above ?? []) {
      let up: Element | null = target;
      for (let i = 0; up && i < Math.min(steps, MAX_UP); i++) up = up.parentElement;
      if (up && up.localName === tag && (!up.id || up === document.body) && !isWindowScroller(up) && scrolls(up, top, left)) wanted.push([up, top, left]);
    }
    for (const [el, top, left] of wanted) {
      if (!el) {
        all = false;
        continue;
      }
      if (done.has(el)) continue;
      // The page put it somewhere itself.
      if (el.scrollTop !== 0 || el.scrollLeft !== 0) {
        done.add(el);
        continue;
      }
      const fits = el.scrollHeight - el.clientHeight >= Math.abs(top) - 1 && el.scrollWidth - el.clientWidth >= Math.abs(left) - 1;
      if (fits || force) {
        scrollBoxTo(el, top, left);
        if (fits || el.scrollTop !== 0 || el.scrollLeft !== 0) done.add(el);
      }
      all &&= fits;
    }
    return all;
  }

  /**
   * Gives `el` the focus the person had there. The shell focuses the frame of a new page as it takes the last one's
   * place, and the browser tells the page a moment later, which may be after its first frame: until then `el` waits.
   */
  function focusAgain(el: HTMLElement | SVGElement): void {
    if (!document.hasFocus()) heldFocus = el;
    else if (document.activeElement !== el) el.focus({ preventScroll: true });
    caretToEnd(el);
  }

  function restoreFocus(state: ReloadState): void {
    const active = document.activeElement;
    const el = focusTargetOf(state);
    if (!el || !state.focus || (active && active !== document.body && active !== el)) return;
    const { value, draftBase: base, sel, inactive } = state.focus;
    // A field the new page's own script asked to focus meanwhile stays the one that waits.
    if (!inactive && !heldFocus) focusAgain(el);
    if (!isTextField(el) || isSecret(el)) return;
    // The new page wins if it changed the field's default, or set a value itself. Restore before replaying
    // later keystrokes so they continue at the saved selection in the draft.
    if (typeof value === 'string' && base !== undefined && !el.readOnly && !el.disabled && asMarkupHasIt(el) && draftBase(el) === base) {
      el.value = value;
      edited.add(el);
      if (!document.hasFocus()) backgroundDraft = el;
    }
    if (!sel) return;
    try {
      if (value === undefined || el.value === value) el.setSelectionRange(sel[0], sel[1]);
      // The page has another text there: only a caret nobody has placed yet goes where the person's was.
      else if (el.selectionEnd === 0) el.setSelectionRange(...caretIn(el.value, value, sel));
    } catch {
      // the field cannot select now
    }
  }

  /** The place in `text` of the caret `was` had: before the same ending, else after the same beginning, else the end. */
  function caretIn(text: string, was: string, [from, to]: [number, number]): [number, number] {
    const at = text.endsWith(was.slice(to)) ? text.length - (was.length - to) : text.startsWith(was.slice(0, from)) ? from : text.length;
    return [at, at];
  }

  /** A key of a person who was typing when the page was replaced, and has not turned to anything else since. */
  function typesOn(ev: KeyboardEvent, state: ReloadState): boolean {
    const field = focusTargetOf(state);
    if (ev.key === 'Escape' || !field || state.focus?.inactive) return false;
    if (document.activeElement !== field && (document.activeElement !== document.body || ev.target !== document.body)) return false;
    const press = readInputs().findLast((input) => input.type === 'pointerdown');
    return !press || press.id === field.id;
  }

  const CLICKABLE = 'a[href],area[href],button,input[type=submit],input[type=reset],input[type=image],input[type=file]';
  /** A click that may be played again: not one that would follow a link, submit, or open a file chooser. */
  const replayableClick = (el: Element): boolean =>
    el.closest(CLICKABLE) === null && el.closest('a')?.hasAttributeNS('http://www.w3.org/1999/xlink', 'href') !== true && (isField(el) || el.closest('label') === null);

  /** The new page's fields the page itself already set (not as the markup has them): input does not overwrite them. */
  function fieldsThePageSet(state: ReloadState): Set<string> {
    const set = new Set<string>();
    for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input[id],textarea[id],select[id]')) {
      if (field.id === state.focus?.id && state.focus.value !== undefined && isTextField(field)) {
        if (field.value !== state.focus.value) set.add(field.id);
      } else if (!(field instanceof HTMLInputElement && field.type === 'radio') && !asMarkupHasIt(field)) set.add(field.id);
    }
    return set;
  }
  function asMarkupHasIt(field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): boolean {
    if (field instanceof HTMLSelectElement) {
      const options = [...field.options];
      let i = options.length - 1;
      while (i >= 0 && !options[i]!.hasAttribute('selected')) i--;
      return field.selectedIndex === (i >= 0 ? i : options.length && !field.multiple ? 0 : -1);
    }
    if (field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')) return field.checked === field.defaultChecked;
    if (field instanceof HTMLInputElement && (field.type === 'range' || field.type === 'color')) {
      // Their value is cleaned up from the markup (clamped, stepped, lower-cased): an untouched twin shows what it was.
      const twin = field.cloneNode(false) as HTMLInputElement;
      twin.value = twin.defaultValue;
      return twin.value === field.value;
    }
    return field.value === field.defaultValue;
  }

  const replayed = new WeakSet<Event>();
  /** Plays one recorded input into the new page: the event itself, and for text fields the text it would have typed. */
  function replay(input: RecordedInput, pageSet: Set<string>, stopped: Set<Element>): void {
    const target = input.id ? document.getElementById(input.id) : null;
    const at = target ?? (typeof input.x === 'number' && typeof input.y === 'number' ? document.elementFromPoint(input.x, input.y) : null) ?? document.activeElement ?? document.body;
    if (!at) return;
    const toggle = input.type === 'click' && typeof input.checked === 'boolean' && target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio');
    if (toggle ? (target as HTMLInputElement).checked === input.checked : target !== null && pageSet.has(target.id)) return;
    if (input.type === 'click' && (!target || !replayableClick(target))) return;
    if ((input.type === 'keydown' || input.type === 'keyup') && input.key === 'Escape') return;
    const base = { bubbles: true, cancelable: true, composed: true };
    const key = input.type === 'keydown' || input.type === 'keyup';
    const event: Event = key
      ? new KeyboardEvent(input.type, { ...base, key: input.key, code: input.code, shiftKey: input.shift === true })
      : input.type !== 'click' && typeof PointerEvent === 'function'
        ? new PointerEvent(input.type, { ...base, clientX: input.x, clientY: input.y, button: input.button ?? 0 })
        : new MouseEvent(input.type, { ...base, clientX: input.x, clientY: input.y, button: input.button ?? 0 });
    replayed.add(event);
    at.dispatchEvent(event);
    if (input.type === 'pointerdown' && isTextField(target) && target.value !== '') stopped.add(target);
    if (input.type !== 'keydown' || typeof input.key !== 'string') return;
    if (!isTextField(target) || target.readOnly || target.disabled || isSecret(target)) return;
    const typed = input.key.length === 1;
    if (!typed && !/^(?:Backspace|Delete|Shift|CapsLock)$/.test(input.key)) {
      stopped.add(target);
      return;
    }
    if (event.defaultPrevented || stopped.has(target) || !(typed || input.key === 'Backspace' || input.key === 'Delete')) return;
    focusAgain(target);
    let from = target.selectionStart ?? target.value.length;
    let to = target.selectionEnd ?? target.value.length;
    if (!typed && from === to) {
      if (input.key === 'Backspace') from = Math.max(0, from - 1);
      else to = Math.min(target.value.length, to + 1);
    }
    target.setRangeText(typed ? input.key : '', from, to, 'end');
    const inputEvent = new InputEvent('input', {
      bubbles: true,
      data: typed ? input.key : null,
      inputType: typed ? 'insertText' : input.key === 'Backspace' ? 'deleteContentBackward' : 'deleteContentForward',
    });
    replayed.add(inputEvent);
    target.dispatchEvent(inputEvent);
  }

  const mac = ((): boolean => {
    try {
      return /^(?:Mac|iP)/.test(navigator.platform);
    } catch {
      return false;
    }
  })();
  let inputSeq = 0;
  let recording = false;
  const recorded: RecordedInput[] = [];
  /**
   * The modifier a shortcut or a composition is kept as (one keydown of it, which stops the text replay there), or null
   * for a key kept as it came out: a symbol typed with AltGr, or with Option on a Mac, is the symbol.
   */
  function standIn(k: KeyboardEvent, key: string): string | null {
    const typedWithOption = mac && k.altKey && !k.ctrlKey && !k.metaKey;
    const symbol = key.length === 1 && /[^\sA-Za-z0-9]/.test(key);
    if (symbol && (typedWithOption || k.getModifierState?.('AltGraph') === true)) return null;
    if (k.isComposing || key === 'Process' || key === 'Dead') return 'Process';
    for (const [held, name] of [
      [k.metaKey, 'Meta'],
      [k.ctrlKey, 'Control'],
      [k.altKey, 'AltGraph'],
    ] as const) {
      if (held) return name;
    }
    return null;
  }

  /** Inputs after a capture, kept for the new page: never what goes into a secret field. */
  function record(ev: Event): void {
    if (replayed.has(ev) || recorded.length >= MAX_INPUTS) return;
    const k = ev as KeyboardEvent;
    const p = ev as MouseEvent;
    let key = typeof k.key === 'string' ? k.key : undefined;
    let code = typeof k.code === 'string' ? k.code : undefined;
    if (key !== undefined && isSecret(ev.composedPath?.()[0] ?? ev.target)) return;
    const id = ev.target instanceof Element && ev.target.id ? ev.target.id : undefined;
    const stand = key === undefined ? null : standIn(k, key);
    if (stand !== null) {
      const last = recorded.at(-1);
      // Once, on its keydown.
      if (ev.type !== 'keydown' || (last && last.code === '' && last.key === stand && last.id === id)) return;
      key = stand;
      code = '';
    }
    const toggle = ev.type === 'click' && ev.target instanceof HTMLInputElement && /^(checkbox|radio)$/.test(ev.target.type) ? ev.target : null;
    const pressed = !ev.type.startsWith('key') && typeof p.clientX === 'number';
    recorded.push({
      seq: ++inputSeq,
      type: ev.type,
      ...(id === undefined ? {} : { id }),
      ...(pressed ? { x: Math.round(p.clientX), y: Math.round(p.clientY), button: p.button } : {}),
      ...(key === undefined ? {} : { key, code, ...(k.shiftKey && code !== '' ? { shift: true as const } : {}) }),
      ...(toggle ? { checked: toggle.checked } : {}),
    });
    store(INPUT_KEY, recorded);
  }
  function startRecording(): void {
    if (recording) return;
    recording = true;
    recorded.length = 0;
    unstore(INPUT_KEY);
    for (const type of INPUT_TYPES) addEventListener(type, record, { capture: true, passive: true });
    addEventListener(
      'pagehide',
      () => {
        for (const type of INPUT_TYPES) removeEventListener(type, record, true);
      },
      { once: true },
    );
  }

  /** Text an input method has not settled yet would be lost with the page: a reload waits for it, up to a second and a half. */
  const COMPOSING_MS = 1500;
  let composing = false;
  if (!nested) {
    addEventListener('compositionstart', () => (composing = true), true);
    addEventListener('compositionend', () => (composing = false), true);
  }

  fromShell.set('__frame_hot_capture', (m) => {
    const gen = typeof m.gen === 'number' ? m.gen : 0;
    let taken = false;
    const take = (): void => {
      if (taken) return;
      taken = true;
      if (!nested) {
        try {
          putBackNow();
          store(RELOAD_KEY, captureReload(gen, inputSeq));
        } catch {
          unstore(RELOAD_KEY);
        }
        startRecording();
      }
      post({ __frame_hot_state: true, gen });
    };
    if (!composing) return take();
    post({ __frame_hot_held: true, gen });
    // The field's own `input` event may still follow the end of the composition.
    addEventListener('compositionend', () => setTimeout(take), { capture: true, once: true });
    setTimeout(take, COMPOSING_MS);
  });

  if (!nested) {
    addEventListener('input', (ev) => {
      if ((ev.isTrusted || replayed.has(ev)) && isTextField(ev.target)) edited.add(ev.target);
    }, true);
    const state = readReload();
    if (state) putBack(state);
  }

  /** Puts back what the last version of the page left for this one, until the person acts here. */
  function putBack(state: ReloadState): void {
    let personActed = false;
    let played = state.seq;
    let pageSet: Set<string> | undefined;
    const stopped = new Set<Element>();
    /** Plays what the person did on the last page after its state was taken, each input once. */
    const playInputs = (): void => {
      const later = readInputs().filter((input) => input.seq > played);
      if (!later.length) return;
      played = later.at(-1)!.seq;
      pageSet ??= fieldsThePageSet(state);
      for (const input of later) {
        try {
          replay(input, pageSet, stopped);
        } catch {
          // one input that cannot play does not stop the rest
        }
      }
    };
    // This script came after the page was up (its first request failed): the person is at work there already.
    if (document.readyState === 'complete') {
      delete state.focus;
      forgetReload();
    }
    const catchUp = (): void => {
      restoreFocus(state);
      playInputs();
    };
    // The person acting on the new page first takes over: nothing is put back after that.
    for (const type of ['keydown', 'pointerdown']) addEventListener(type, (ev) => {
      if (!ev.isTrusted) return;
      if (!personActed) {
        // Someone who types on before the field is ready for them: it takes this key too, after what they typed so far.
        if (ev instanceof KeyboardEvent && typesOn(ev, state)) {
          if (document.activeElement === document.body) typeInto(ev, catchUp);
          else catchUp();
        }
        forgetReload();
      }
      personActed = true;
      backgroundDraft = null;
    }, { capture: true });
    const done = new WeakSet<Element>();
    notPutBack = () =>
      personActed || Date.now() - state.at > RELOAD_FRESH_MS
        ? []
        : (state.boxes ?? []).filter(([id, , , handedOn]) => {
            const box = document.getElementById(id);
            return !handedOn && !(box && done.has(box));
          });
    void parsed.then(() => {
      let frames = 0;
      const step = (): void => {
        if (personActed) return;
        if (restoreBoxes(state, done, false)) return;
        if (++frames < RESTORE_FRAMES) nextFrame(step);
        else void loaded.then(() => nextFrame(() => !personActed && restoreBoxes(state, done, true)));
      };
      step();
      // The field and its draft do not wait for the last picture of a page that takes long to load.
      if (!document.hidden) nextFrame(() => !personActed && restoreFocus(state));
    });
    putBackNow = () => {
      if (!personActed) catchUp();
    };
    // Hidden tabs may not get an animation frame until the person comes back.
    void loaded.then(() => {
      const restore = (): void => {
        if (personActed) return;
        putBackNow();
        // The last page writes on in this tab's storage for as long as it is the one in front.
        window.addEventListener('storage', (ev) => {
          if (ev.key === INPUT_KEY && !personActed) playInputs();
        });
        void inFront.then(forgetReload);
      };
      if (document.hidden) restore();
      else nextFrame(restore);
    });
  }

  // ---- the page's fragment, mirrored on the shell's address ------------------------------------------------------------

  /**
   * The page the shell's address opens names the view it shows in its fragment (`#costs-emea`, `#/orders/7`): it tells the
   * shell each time that changes, so the address there (and a link copied from it) opens the same view, and it goes to
   * the view the shell asks for (`__frame_anchor_goto`) when the address changes there.
   */
  const ANCHOR = /^(?:[A-Za-z0-9._~-]{1,128}|\/[^#\\]{0,1023})$/;
  if (!nested && pagePath === openedPath) {
    const anchorNow = (): string => {
      const fragment = location.hash.slice(1);
      return ANCHOR.test(fragment) ? fragment : '';
    };
    let reported: string | undefined;
    const reportAnchor = (): void => {
      const fragment = anchorNow();
      const element = fragment !== '' && document.getElementById(fragment) !== null;
      const said = `${fragment} ${element}`;
      if (said === reported) return;
      reported = said;
      post({ __frame_anchor: true, fragment, ...(element ? { element: true } : {}) });
    };
    addEventListener('hashchange', reportAnchor);
    addEventListener('popstate', reportAnchor);
    // A page that routes with `navigation.intercept` changes its address without either.
    const { navigation } = window as Window & { navigation?: EventTarget };
    if (navigation instanceof EventTarget) navigation.addEventListener('currententrychange', reportAnchor);
    void parsed.then(reportAnchor);
    // A page that routes with replaceState or pushState changes its fragment without a hashchange.
    for (const method of ['pushState', 'replaceState'] as const) {
      try {
        const original = History.prototype[method];
        history[method] = function (this: History, ...args: Parameters<History['pushState']>): void {
          try {
            original.apply(this, args);
          } finally {
            reportAnchor();
          }
        };
      } catch {
        // a page that froze history
      }
    }
    fromShell.set('__frame_anchor_goto', (m) => {
      const goto = isRecord(m.__frame_anchor_goto) ? m.__frame_anchor_goto : null;
      const fragment = typeof goto?.fragment === 'string' && ANCHOR.test(goto.fragment) ? goto.fragment : null;
      reported = undefined;
      if (fragment !== null && fragment !== anchorNow()) {
        try {
          location.replace(new URL(`#${fragment}`, location.href).href);
        } catch {
          // an address this page cannot take
        }
      }
      reportAnchor();
      if (fragment !== null) void arriveAt(fragment);
    });
  }

  if (framed && !nested) {
    followFragment();
    fromShell.set('__open_artifacts_comments', (m) => {
      if (m.op === 'mode') setCommenting(m.on === true);
    });
    followLinks();
  }

  // ---- the shell's shortcuts, the body's tab stop and its focus ring -------------------------------------------------

  /** A shortcut of the shell; `key` is a key name (`k`, `F6`) or, with Alt, a key code (`KeyC`). */
  interface HostKey {
    id: string;
    key: string;
    meta?: true;
    ctrl?: true;
    shift?: true;
    alt?: true;
    /** Not while the person types in a field (an empty waiting field aside, for Alt and a letter). */
    skipInEditable?: true;
  }
  const HOST_KEY_FLAGS = ['meta', 'ctrl', 'shift', 'alt', 'skipInEditable'] as const;
  /**
   * The shell may take Cmd or Ctrl shortcuts, a bare function key, or Alt and a letter kept out of fields: never
   * a key the page needs for typing.
   */
  function readHostKey(value: unknown): HostKey | null {
    if (!isRecord(value) || typeof value.id !== 'string' || !/^[a-z0-9_]{1,48}$/.test(value.id)) return null;
    if (typeof value.key !== 'string' || value.key.length < 1 || value.key.length > 32) return null;
    if (Object.keys(value).some((k) => k !== 'id' && k !== 'key' && !(HOST_KEY_FLAGS as readonly string[]).includes(k))) return null;
    const out: HostKey = { id: value.id, key: value.key };
    for (const flag of HOST_KEY_FLAGS) {
      if (value[flag] === true) out[flag] = true;
      else if (value[flag] !== undefined) return null;
    }
    const withCommand = out.meta === true || out.ctrl === true;
    const altLetter = out.alt === true && !out.shift && out.skipInEditable === true && /^Key[A-Z]$/.test(out.key);
    const functionKey = !out.shift && !out.alt && /^F([1-9]|1\d|2[0-4])$/.test(out.key);
    return withCommand || altLetter || functionKey ? out : null;
  }
  const onlyAlt = (k: HostKey): boolean => k.alt === true && !k.meta && !k.ctrl;

  /** The letter under the key, A to Z, also when Alt made another character of it (as on a Mac). */
  function letterOf(ev: KeyboardEvent): string | null {
    if (/^[ -~]$/.test(ev.key)) return /^[a-z]$/i.test(ev.key) ? ev.key.toUpperCase() : null;
    if (ev.keyCode >= 65 && ev.keyCode <= 90) return String.fromCharCode(ev.keyCode);
    return /^Key[A-Z]$/.test(ev.code) ? ev.code.slice(3) : null;
  }
  const TYPING_FIELD = 'input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit],[type=reset],[type=image]),textarea,select';
  /** The person is typing: in a text field, an editable region, or a page in design mode. */
  function typingIn(ev: Event): boolean {
    if (document.designMode === 'on') return true;
    const at = ev.composedPath()[0] ?? ev.target;
    return at instanceof Element && (at.closest(TYPING_FIELD) !== null || (at instanceof HTMLElement && at.isContentEditable));
  }
  /** An empty field marked `data-frame-waiting-field` leaves Alt and a letter to the shell. */
  function inWaitingField(ev: Event): boolean {
    const at = ev.composedPath()[0] ?? ev.target;
    return (at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) && at.hasAttribute('data-frame-waiting-field') && at.value === '';
  }
  function hostKeyPressed(ev: KeyboardEvent, keys: HostKey[]): HostKey | null {
    if (ev.isComposing || ev.keyCode === 229 || typeof ev.key !== 'string') return null;
    return (
      keys.find((k) => {
        if (ev.metaKey !== (k.meta === true) || ev.ctrlKey !== (k.ctrl === true) || ev.shiftKey !== (k.shift === true) || ev.altKey !== (k.alt === true)) return false;
        if (k.alt && k.ctrl && ev.getModifierState?.('AltGraph')) return false;
        const letter = /^Key([A-Z])$/.exec(k.key)?.[1];
        const plain = /^[a-z]$/i.test(k.key) ? typesLetter(ev, k.key) : ev.key.toLowerCase() === k.key.toLowerCase();
        const same = !k.alt ? plain : letter && !k.meta ? letterOf(ev) === letter : ev.code.toLowerCase() === k.key.toLowerCase();
        return same && (!k.skipInEditable || !typingIn(ev) || (onlyAlt(k) && inWaitingField(ev)));
      }) ?? null
    );
  }

  let hostKeys: HostKey[] = [];
  function takeHostKeys(value: unknown): void {
    hostKeys = Array.isArray(value) ? value.slice(0, 16).map(readHostKey).filter((k): k is HostKey => k !== null) : [];
  }
  const sendHostKey = (ev: KeyboardEvent, k: HostKey): void => {
    ev.preventDefault();
    if (!ev.repeat) setTimeout(() => post({ __frame_host_key: true, id: k.id }), 0);
  };
  /** Alt and a letter goes to the shell before the page sees it; a shortcut with Cmd or Ctrl only if the page lets it be. */
  function onHostKeyFirst(ev: KeyboardEvent): void {
    // Behind the listeners the page added since: one of them may use a shortcut with Cmd or Ctrl itself.
    removeEventListener('keydown', onHostKeyLast);
    addEventListener('keydown', onHostKeyLast);
    const k = hostKeyPressed(ev, hostKeys.filter(onlyAlt));
    if (!k || ev.defaultPrevented || document.fullscreenElement) return;
    ev.stopImmediatePropagation();
    sendHostKey(ev, k);
  }
  function onHostKeyLast(ev: KeyboardEvent): void {
    const k = hostKeyPressed(ev, hostKeys.filter((key) => !onlyAlt(key)));
    if (k && !ev.defaultPrevented && !document.fullscreenElement) sendHostKey(ev, k);
  }
  const focusedElement = (): Element | null => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  };
  /** The shell took the keyboard (comment mode turned on by its shortcut): the field the person was typing in lets go. */
  fromShell.set('__frame_leave_field', () => {
    heldFocus = null;
    forgetFocus();
    const el = focusedElement();
    if (el instanceof HTMLElement && (el.closest(TYPING_FIELD) !== null || el.isContentEditable)) el.blur();
  });

  const FOCUSABLE =
    'a[href],area[href],button,input:not([type=hidden]),select,textarea,iframe,object,embed,summary,audio[controls],video[controls],[contenteditable]:not([contenteditable=false]),[tabindex]:not(body)';
  const scroller = (): Element => document.scrollingElement ?? document.documentElement;
  const scrollsOwnBox = (el: Element): boolean => {
    const style = getComputedStyle(el);
    return (/auto|scroll/.test(style.overflowY) && el.scrollHeight > el.clientHeight) || (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth);
  };
  /** The window scrolls: there is something to reach with the arrow keys. */
  function windowScrolls(): boolean {
    const root = scroller();
    let style = getComputedStyle(root);
    // The window's overflow is the body's when the root says nothing of its own.
    if (style.overflowX === 'visible' && style.overflowY === 'visible' && document.body) style = getComputedStyle(document.body);
    const hidden = (axis: string): boolean => /hidden|clip/.test(axis);
    const down = root.scrollHeight > root.clientHeight && !hidden(style.overflowY);
    const across = root.scrollWidth > root.clientWidth && !hidden(style.overflowX);
    return down || across || (document.body !== null && scrollsOwnBox(document.body));
  }
  /** Tab already reaches something: a control, a scrolling box (the browser lets Tab stop there), a custom element. */
  function tabReachesSomething(): boolean {
    if (document.querySelector(FOCUSABLE)) return true;
    for (const el of document.body?.querySelectorAll('*') ?? []) {
      if (el.shadowRoot || el.localName.includes('-') || scrollsOwnBox(el)) return true;
    }
    return false;
  }

  /**
   * A page that scrolls but has nothing Tab can reach makes its body a tab stop (Chromium with a fine pointer), so the
   * keyboard can get into the page and scroll it; the shell draws the focus ring around the frame while the body has
   * it from the keyboard.
   */
  function keepTabStop(): void {
    if (matchMedia('(pointer: coarse)').matches) return;
    if (!isChromium) return stopAtScrollers(FOCUSABLE, scrollsOwnBox);
    let ours: HTMLElement | null = null;
    let ring = false;
    let done = false;
    let keptScroll: { top: number; left: number } | null = null;
    let pointing = false;
    const showRing = (on: boolean): void => {
      if (on === ring) return;
      ring = on;
      post({ __frame_page_ring: on });
    };
    const leave = (): void => {
      done = true;
      showRing(false);
      watcher.disconnect();
      sizes.disconnect();
    };
    const check = (): void => {
      const body = document.body;
      if (done || !body) return;
      if (body !== ours && body.hasAttribute('tabindex')) return leave();
      const want = windowScrolls() && !tabReachesSomething();
      if (want === (body === ours)) return;
      if (want) body.setAttribute('tabindex', '0');
      else {
        body.removeAttribute('tabindex');
        showRing(false);
      }
      ours = want ? body : null;
      watcher.takeRecords();
    };
    const later = unhurried(check);
    const watcher = new MutationObserver((records) => {
      // The page set the body's tabindex itself: it is the page's to manage.
      if (records.some((r) => r.target === document.body && r.attributeName === 'tabindex')) leave();
      else later();
    });
    const sizes = new ResizeObserver(later);
    watcher.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['tabindex', 'href', 'controls', 'contenteditable'] });
    sizes.observe(document.documentElement);
    const keepScroll = (): void => {
      if (pointing) return;
      const root = scroller();
      keptScroll = { top: root.scrollTop, left: root.scrollLeft };
      setTimeout(() => (keptScroll = null), 0);
    };
    addEventListener('resize', later);
    addEventListener('focus', keepScroll);
    addEventListener(
      'keydown',
      (ev: KeyboardEvent) => {
        if (done) return;
        if (ev.key === 'Tab') keepScroll();
        else if (ours?.matches(':focus-visible')) showRing(true);
      },
      true,
    );
    addEventListener(
      'pointerdown',
      () => {
        pointing = true;
        setTimeout(() => (pointing = false), 0);
      },
      true,
    );
    document.addEventListener('load', later, true);
    document.addEventListener(
      'focus',
      (ev) => {
        if (done) return;
        // Tab into the body must not move the page.
        if (keptScroll && ev.target === ours) scroller().scrollTo({ ...keptScroll, behavior: 'instant' });
        keptScroll = null;
        showRing(ev.target === ours && ours?.matches(':focus-visible') === true);
      },
      true,
    );
    document.addEventListener('blur', () => showRing(false), true);
    void document.fonts?.ready.then(later, () => {});
    later();
  }

  // ---- focus while the shell is hidden -------------------------------------------------------------------------------

  /** The shell is not on screen (its tab is in the background, or the app around it put it away). */
  let shellHidden = false;
  /**
   * What gets the focus when the window does: the field a script tried to focus while the shell was hidden, or what had
   * it before a reload ({@link focusAgain}).
   */
  let heldFocus: Element | null = null;
  /** Forgets what had the focus before the person turned to the Shell. */
  let forgetFocus: () => void = () => {};
  /** Asked before a script's focus(): the person may have left the page by its way out of Tab. */
  let mayTakeFocus: () => boolean = () => true;

  type FrameWindow = Window & typeof globalThis & { MathMLElement?: { prototype: object } };
  /** By document: a frame that loads another one keeps its window, with a focus() that is the browser's own again. */
  const guardedDocuments = new WeakSet<Document>();
  const guards = new WeakSet<object>();
  const isElement = (value: unknown): value is Element => isRecord(value) && (value as Partial<Node>).nodeType === 1;
  const takesTyping = (el: Element): boolean => el.matches(TYPING_FIELD) || (el as Partial<HTMLElement>).isContentEditable === true;

  /** A script's focus() or select() while the shell is hidden: remembered, and select() still selects the text. */
  function holdFocus(target: unknown, method: 'focus' | 'select'): void {
    heldFocus = isElement(target) && target.isConnected && target !== target.ownerDocument.body && takesTyping(target) ? target : null;
    const field = target as Partial<HTMLInputElement>;
    if (method === 'select' && typeof field.setSelectionRange === 'function') {
      try {
        field.setSelectionRange(0, (field.value ?? '').length);
      } catch {
        // a kind of input without a selection
      }
    }
  }

  const FOCUS_FEATURE = 'focus-without-user-activation';
  /**
   * Where the page around the Shell lets no frame take the focus by itself, the browser refuses a script's focus():
   * the element has it once the person's focus comes to the page, unless they have used the page by then.
   */
  function waitIfRefused(el: unknown): void {
    const { featurePolicy } = document as Document & { featurePolicy?: { features(): string[]; allowsFeature(name: string): boolean } };
    if (!isElement(el) || document.hasFocus() || !featurePolicy?.features().includes(FOCUS_FEATURE) || featurePolicy.allowsFeature(FOCUS_FEATURE)) return;
    if (el.isConnected && el.ownerDocument === document && document.activeElement !== el && navigator.userActivation?.hasBeenActive !== true) heldFocus = el;
  }

  /**
   * While the shell is hidden, a script cannot take the focus (it would take it from wherever the person is when they
   * come back): focus() and select() wait, unless the window has the focus or the person is acting on the page. In this
   * window and the artifact's frames inside it.
   */
  function guardFocus(win: FrameWindow): void {
    if (guardedDocuments.has(win.document)) return;
    guardedDocuments.add(win.document);
    const wrap = (owner: object | undefined, method: 'focus' | 'select'): void => {
      const original: unknown = owner ? Reflect.get(owner, method) : undefined;
      if (!owner || typeof original !== 'function' || guards.has(original)) return;
      const guard = function (this: unknown, ...args: unknown[]): unknown {
        if (method === 'focus' && !mayTakeFocus()) return undefined;
        if (!shellHidden || document.hasFocus() || navigator.userActivation?.isActive === true) {
          const answer: unknown = Reflect.apply(original, this, args);
          if (method === 'focus') waitIfRefused(this);
          return answer;
        }
        holdFocus(this, method);
        return undefined;
      };
      guards.add(guard);
      Reflect.set(owner, method, guard);
    };
    // window.focus() only while it is the browser's own.
    if (/\{\s*\[native code\]\s*\}$/.test(String(win.focus))) wrap(win, 'focus');
    for (const kind of [win.HTMLElement, win.SVGElement, win.MathMLElement]) wrap(kind?.prototype, 'focus');
    wrap(win.HTMLInputElement?.prototype, 'select');
    wrap(win.HTMLTextAreaElement?.prototype, 'select');
    const guardFrame = (el: Element): void => {
      try {
        const inner = el.localName === 'iframe' ? (el as HTMLIFrameElement).contentWindow : null;
        if (inner?.document) guardFocus(inner as FrameWindow);
      } catch {
        // another origin's frame guards itself
      }
    };
    win.document.addEventListener('load', (ev) => isElement(ev.target) && guardFrame(ev.target), true);
    for (const el of win.document.querySelectorAll('iframe')) guardFrame(el);
  }

  function keepHeldFocus(): void {
    // Anything taking the focus, or the person pressing on the page, settles where it goes. A press on the page before
    // a reload, played into this one, does not.
    document.addEventListener('focusin', () => (heldFocus = null), true);
    document.addEventListener('pointerdown', (ev) => {
      if (!replayed.has(ev)) heldFocus = null;
    }, true);
    addEventListener('focus', () => {
      const el = heldFocus;
      heldFocus = null;
      const active = document.activeElement;
      if (!el || (active && active !== document.body)) return;
      setTimeout(() => {
        const now = document.activeElement;
        if (!el.isConnected || (now && now !== document.body)) return;
        try {
          (el as HTMLElement).focus({ preventScroll: true });
        } catch {
          // gone meanwhile
        }
      }, 0);
    });
  }

  /** What init says: kept by the runtime when init came before this script started, then from each init. */
  function takeInit(init: unknown): void {
    if (!isRecord(init)) return;
    takeHostKeys(init.hostKeys);
    if (typeof init.hostVisible === 'boolean') shellHidden = !init.hostVisible;
    if (typeof init.hostShown === 'boolean') setAway(!init.hostShown);
    if (init.inFront === true) fromShell.get('__frame_in_front')?.({});
    if (init.asked !== undefined) fromShell.get('__frame_asked')?.({ id: init.asked });
  }
  if (framed && !nested) watchPlayback();
  takeInit(w.__openArtifactsShellInit);
  fromShell.set('__frame_init', (m) => takeInit(m.__frame_init));
  fromShell.set('__frame_host_keys', (m) => takeHostKeys(m.__frame_host_keys));
  fromShell.set('__frame_host_visible', (m) => {
    if (!isRecord(m.__frame_host_visible)) return;
    const { visible, shown } = m.__frame_host_visible;
    if (typeof visible === 'boolean') shellHidden = !visible;
    if (typeof shown === 'boolean') setAway(!shown);
  });

  // ---- taps on touch screens -----------------------------------------------------------------------------------------

  const TAP_RULES =
    'a[href],button,input,label,select,summary,textarea,[role=button],[role=checkbox],[role=link],[role=listbox],[role=menu],[role=radio],[role=switch],[role=tab]{touch-action:manipulation}';

  interface PageLayer {
    /** The full name, `a.b`. */
    name: string;
    /** Declared under a condition (`@media`, `@supports`, an import with either), or anonymous. */
    unsure: boolean;
  }

  /** The page's cascade layers in the order they are declared, nested ones after their parent. */
  function pageLayers(): PageLayer[] {
    const out: PageLayer[] = [];
    const walk = (rules: Iterable<CSSRule>, parent: string, unsure: boolean): void => {
      for (const rule of rules) {
        if (rule instanceof CSSStyleRule) continue;
        // An anonymous layer that says nothing about touch-action changes nothing for us.
        if (rule instanceof CSSLayerBlockRule && !rule.name && !rule.cssText.includes('touch-action')) continue;
        const conditional = unsure || rule instanceof CSSConditionRule || (rule instanceof CSSImportRule && (rule.media.length > 0 || !!rule.supportsText));
        let names: (string | null | undefined)[] = [];
        if (rule instanceof CSSLayerStatementRule) names = [...rule.nameList];
        else if (rule instanceof CSSLayerBlockRule) names = [rule.name];
        else if (rule instanceof CSSImportRule) names = [rule.layerName];
        let inside = parent;
        for (const name of names) {
          if (typeof name !== 'string') continue;
          out.push({ name: parent + name, unsure: conditional || !name });
          inside = `${parent}${name}.`;
        }
        let nested: CSSRuleList | undefined;
        try {
          nested = rule instanceof CSSImportRule ? rule.styleSheet?.cssRules : (rule as Partial<CSSGroupingRule>).cssRules;
        } catch {
          // another origin's sheet
        }
        if (nested) walk(Array.from(nested), inside, conditional);
      }
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets.filter((s) => s !== tapSheet)]) {
      const conditional = sheet.media.length > 0 || sheet.disabled;
      let rules: CSSRuleList | undefined;
      try {
        rules = sheet.cssRules;
      } catch {
        // another origin's sheet
      }
      if (rules) walk(Array.from(rules), '', conditional);
    }
    return out;
  }

  /**
   * Where our rules go: inside the page's first layer, inside its first layer, and so on, where they lose to nearly all
   * of the page's own rules; null when one of those sits under a condition (the order could change). '' when the page
   * has no layers: an anonymous layer, which all of its rules win over.
   */
  function tapLayerSpot(layers: PageLayer[]): string | null {
    let spot = '';
    for (;;) {
      const first = layers.find((l) => !spot || l.name.startsWith(`${spot}.`));
      if (!first) return spot;
      if (first.unsure) return null;
      spot = first.name;
    }
  }

  let tapSheet: CSSStyleSheet | null = null;

  /**
   * On a touch screen that is not iOS, controls answer a tap at once instead of waiting to see whether it is a
   * double-tap to zoom (`touch-action: manipulation`). The rules sit in a cascade layer the page's own rules win over,
   * and stay out when the page's layers could change order.
   */
  function tapsAtOnce(): void {
    const sheet = new CSSStyleSheet();
    tapSheet = sheet;
    let written: string | null = null;
    let queued = false;
    const update = (): void => {
      queued = false;
      const others = document.adoptedStyleSheets.filter((s) => s !== sheet);
      if (document.adoptedStyleSheets[others.length] !== sheet) document.adoptedStyleSheets = [...others, sheet];
      const spot = tapLayerSpot(pageLayers());
      const text = spot === null ? '' : `@layer ${spot ? `${spot}.frame-tap` : ''}{${TAP_RULES}}`;
      if (text !== written) {
        written = text;
        sheet.replaceSync(text);
      }
    };
    const later = (): void => {
      if (queued) return;
      queued = true;
      requestIdleCallback(update, { timeout: 500 });
    };
    for (const type of ['load', 'error', 'DOMContentLoaded', 'pointerdown']) document.addEventListener(type, later, true);
    later();
  }

  function tapsAtOnceOnTouch(): void {
    if (!matchMedia('(pointer: coarse), (hover: none)').matches || CSS.supports('-webkit-touch-callout', 'default')) return;
    if (!('CSSLayerBlockRule' in window) || !('requestIdleCallback' in window)) return;
    // Only once the page can be zoomed (laid out wider than the screen), or on a Linux desktop.
    const check = (): void => {
      if (innerWidth <= screen.width && !navigator.userAgent.includes('X11; Linux')) return;
      removeEventListener('resize', check);
      tapsAtOnce();
    };
    addEventListener('resize', check);
    check();
  }

  // ---- the print, review and translation modules ---------------------------------------------------------------------

  const print = onDemand('__openArtifactsPrint', '/_runtime/open-artifacts-print.js', false, framed && !nested ? followPrints() : {});
  // Print, the shell's own or one the page declared among its formats: either way the page is laid out as on paper.
  fromShell.set('__frame_chrome_cmd', (m) => {
    if (m.cmd === 'export' && m.format === 'print' && typeof m.request === 'string') print(m);
  });
  fromShell.set('__frame_print_done', (m) => print(m));
  const markdown = onDemand('__openArtifactsMarkdown', '/_runtime/open-artifacts-markdown.js');
  fromShell.set('__frame_markdown_ask', (m) => markdown({ request: m.request, isSecret }));

  const review = onDemand('__openArtifactsReview', '/_runtime/open-artifacts-review.js', true);
  fromShell.set('__fr_cmd', (m) => {
    if (isRecord(m.__fr_cmd)) review(m.__fr_cmd);
  });
  const translation = onDemand('__openArtifactsTranslate', '/_runtime/open-artifacts-translate.js');
  fromShell.set('__ft_cmd', (m) => {
    if (isRecord(m.__ft_cmd)) translation(m.__ft_cmd);
  });
  // The Shell's translator answering a text the page sent it: only ever after the module loaded.
  fromShell.set('__ft_xlr', (m) => {
    if (isRecord(m.__ft_xlr)) translation({ action: 'reply', reply: m.__ft_xlr });
  });

  if (framed && !nested) {
    addEventListener('keydown', onHostKeyFirst, true);
    addEventListener('keydown', onHostKeyLast);
    passEscapeOn((ev) => typingIn(ev) || closesSomething([document, ...ev.composedPath().filter((at) => at instanceof ShadowRoot)]));
    keepTabStop();
    const wayOut = openTabWayOut();
    mayTakeFocus = wayOut.mayTakeFocus;
    passUnusedInput(wayOut.leave);
    guardFocus(window as FrameWindow);
    forgetFocus = giveFocusBack({ wait: (el) => (heldFocus = el), takesTyping });
    keepHeldFocus();
    letGoOfFocusInSafari();
    offerSelectedText(takesTyping);
    commaTypesPoint();
    tapsAtOnceOnTouch();
    keepTouchTextInside();
    readAgainOnceShown();
    keepEarlyErrors();
    loadLostFilesAgain();
    followChanges(w.__openArtifactsShellInit?.asked);
    tellWhenDrawn();
  }
})();

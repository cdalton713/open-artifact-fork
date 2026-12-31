/**
 * Sound and video while the app around the artifact has put it away (a closed panel that stays loaded): what plays
 * pauses, what the page starts meanwhile waits, and both go on when the artifact is shown again. A browser tab in the
 * background is not that: music goes on there, as on any page.
 *
 * Counted in this window and the artifact's frames in it, from before the page's first script (client/page.ts).
 */

import { dropLateSounds, forgetQueuedSounds, noteQueuedSounds } from './queued-sounds.ts';

type PageWindow = Window & typeof globalThis;
type Player = HTMLMediaElement | AudioContext;

/** Plays asked for while away that may wait; one more is refused. */
const MAX_WAITING = 256;
/** A sound this short was for its moment (a click, a chime): it does not play late. */
const SHORT_SOUND_S = 3;
/** How often frames and shadow trees are looked through for what started by itself while away. */
const LOOK_MS = 1000;

let away = false;
let looking: ReturnType<typeof setInterval> | undefined;

/** What scripts started, also outside the document (`new Audio()`), and the audio contexts something is connected in. */
const players = new Set<Player>();
const wakeLocks = new Set<WakeLockSentinel>();

interface Paused {
  inDocument: boolean;
  /** It played when the artifact was put away, and did not start by itself since. */
  before: boolean;
}
const paused = new Map<Player, Paused>();

/** A `play()` or `resume()` the page called while away: one answer for however often it called. */
interface Waiting {
  inDocument: boolean;
  answer: Promise<void>;
  settle(outcome: Promise<void> | DOMException | undefined): void;
}
const waiting = new Map<Player, Waiting>();

const isMedia = (player: Player): player is HTMLMediaElement => 'currentSrc' in player;
const plays = (player: Player): boolean => (isMedia(player) ? !player.paused && !player.ended : player.state === 'running');
const aborted = (message: string): DOMException => new DOMException(message, 'AbortError');
const tooLate = (): DOMException => aborted('play() was not carried out because the artifact was hidden when it was called; call play() again if playback is still wanted');
const quiet = (): void => {};

/** The browser's own methods of a window, past the ones put in their place below. */
interface Natives {
  play(media: HTMLMediaElement): Promise<void>;
  pause(media: HTMLMediaElement): void;
  resume(context: AudioContext): Promise<void>;
  suspend(context: AudioContext): Promise<void>;
}
let natives: Natives | null = null;
const start = (player: Player): Promise<void> => (natives === null ? Promise.resolve() : isMedia(player) ? natives.play(player) : natives.resume(player));

function note(player: Player): void {
  for (const known of players) if (isMedia(known) ? known.paused : known.state === 'closed') players.delete(known);
  players.add(player);
}

function stop(player: Player, before: boolean): void {
  if (!natives || !plays(player)) return;
  if (!paused.has(player)) paused.set(player, { inDocument: isMedia(player) && player.isConnected, before });
  if (isMedia(player)) natives.pause(player);
  else natives.suspend(player).catch(quiet);
}

function wait(player: Player): Promise<void> {
  const inDocument = isMedia(player) && player.isConnected;
  const already = waiting.get(player);
  if (already) {
    already.inDocument = inDocument;
    return already.answer;
  }
  if (waiting.size >= MAX_WAITING) return Promise.reject(tooLate());
  let settle: Waiting['settle'] = quiet;
  const answer = new Promise<void>((resolve, reject) => {
    settle = (outcome) => (outcome instanceof DOMException ? reject(outcome) : resolve(outcome));
  });
  waiting.set(player, { inDocument, answer, settle });
  return answer;
}

/** The page itself stops a player: it does not go on by itself, and a play of it that waits is over. */
function stoppedByPage(player: Player): void {
  paused.delete(player);
  const asked = waiting.get(player);
  waiting.delete(player);
  asked?.settle(isMedia(player) ? aborted('The play() request was interrupted by a call to pause()') : undefined);
}

// ---- what the scripts of the page's windows start ----------------------------------------------------------------------

/** The windows whose methods are replaced, by a class of theirs: a frame that loads another page keeps its `Window`. */
const patched = new WeakSet<object>();

function patchMedia(win: PageWindow): void {
  const media = win.HTMLMediaElement.prototype;
  const { play, pause } = media;
  media.play = function () {
    note(this);
    if (!away) return play.call(this);
    stop(this, false);
    return wait(this);
  };
  media.pause = function () {
    stoppedByPage(this);
    pause.call(this);
  };
  // The page's own window is the first: its methods work on the elements of the others too.
  const context = win.AudioContext?.prototype;
  const resume = context?.resume;
  const suspend = context?.suspend;
  natives ??= {
    play: (el) => play.call(el),
    pause: (el) => pause.call(el),
    resume: (ctx) => resume?.call(ctx) ?? Promise.resolve(),
    suspend: (ctx) => suspend?.call(ctx) ?? Promise.resolve(),
  };
  if (!context || !win.AudioNode) return;
  const found = (ctx: BaseAudioContext): void => {
    // Not one that renders to a buffer.
    if (!(ctx instanceof win.AudioContext) || players.has(ctx)) return;
    note(ctx);
    // Made while away, it starts running by itself a moment later.
    ctx.addEventListener('statechange', () => away && stop(ctx, false));
    if (away) stop(ctx, false);
  };
  const { connect } = win.AudioNode.prototype;
  win.AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
    found(this.context);
    return Reflect.apply(connect, this, args);
  } as typeof connect;
  context.resume = function () {
    found(this);
    return away ? wait(this) : resume!.call(this);
  };
  context.suspend = function () {
    stoppedByPage(this);
    return suspend!.call(this);
  };
  noteQueuedSounds(win, () => away);
}

/** The page may not keep the screen on while nobody sees it. */
function patchWakeLock(win: PageWindow): void {
  const lock = win.WakeLock?.prototype;
  if (!lock) return;
  const { request } = lock;
  lock.request = async function (...args) {
    if (away) throw new DOMException('The requesting page is not visible: the panel showing it is closed.', 'NotAllowedError');
    const held = await request.apply(this, args);
    if (away) await held.release();
    else {
      for (const known of wakeLocks) if (known.released) wakeLocks.delete(known);
      wakeLocks.add(held);
    }
    return held;
  };
}

const documents = new Set<Document>();

/** Counts what a window's scripts start, and those of the artifact's frames in it; another origin's frame is its own. */
function watch(win: PageWindow): void {
  if (win.HTMLMediaElement && !patched.has(win.HTMLMediaElement)) {
    patched.add(win.HTMLMediaElement);
    patchMedia(win);
    patchWakeLock(win);
  }
  const doc = win.document;
  if (documents.has(doc)) return;
  for (const known of documents) if (known.defaultView === null) documents.delete(known);
  documents.add(doc);
  // Media that plays by itself (`autoplay`).
  doc.addEventListener('play', (ev) => away && ev.target instanceof win.HTMLMediaElement && stop(ev.target, false), true);
  const watchFrame = (el: EventTarget | null): void => {
    if (!(el instanceof win.HTMLIFrameElement)) return;
    try {
      const inner = el.contentWindow as PageWindow | null;
      if (inner?.document) watch(inner);
    } catch {
      // another origin's
    }
  };
  doc.addEventListener('load', (ev) => watchFrame(ev.target), true);
  for (const frame of doc.querySelectorAll('iframe')) watchFrame(frame);
}

// ---- putting it away and showing it again ------------------------------------------------------------------------------

/** The players in a document: its own, and those in shadow trees. */
function* playersIn(root: Document | ShadowRoot): Generator<HTMLMediaElement> {
  yield* root.querySelectorAll<HTMLMediaElement>('audio,video');
  for (const el of root.querySelectorAll('*')) if (el.shadowRoot) yield* playersIn(el.shadowRoot);
}

function stopAll(before: boolean): void {
  for (const player of [...players, ...[...documents].flatMap((doc) => [...playersIn(doc)])]) stop(player, before);
}

/** A short sound of its moment, which would be heard now. */
const isOver = (media: HTMLMediaElement): boolean => media.duration <= SHORT_SOUND_S && !media.loop && !media.muted && media.volume > 0;

/** What a player does now that the artifact is shown: undefined when it goes on, else why it does not. */
function staysStopped(player: Player, inDocument: boolean): DOMException | undefined {
  if (!isMedia(player)) return undefined;
  if (inDocument && !player.isConnected) return aborted('The play() request was interrupted because the media was removed from the document');
  return !paused.get(player)?.before && isOver(player) ? tooLate() : undefined;
}

function goOn(): void {
  dropLateSounds((context) => paused.has(context) || waiting.has(context), (context) => paused.get(context)?.before === true);
  for (const [player, asked] of waiting) asked.settle(staysStopped(player, asked.inDocument) ?? start(player));
  for (const [player, { inDocument }] of paused) {
    if (!waiting.has(player) && !staysStopped(player, inDocument) && (isMedia(player) || player.state !== 'closed')) start(player).catch(quiet);
  }
  waiting.clear();
  paused.clear();
  forgetQueuedSounds();
}

/** The app put the artifact away, or shows it again. */
export function setAway(on: boolean): void {
  if (on === away) return;
  away = on;
  clearInterval(looking);
  if (!on) return goOn();
  stopAll(true);
  looking = setInterval(() => stopAll(false), LOOK_MS);
  for (const lock of wakeLocks) lock.release().catch(quiet);
  wakeLocks.clear();
  for (const { defaultView } of documents) defaultView?.speechSynthesis?.cancel();
}

/** Starts counting. Called once, by client/page.ts, in the shell's own frame. */
export function watchPlayback(): void {
  watch(window);
}

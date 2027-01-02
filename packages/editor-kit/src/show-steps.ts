/**
 * A show whose slide is another deck walks that deck's steps before it turns its own slide. What the two pages say:
 *
 * - The page with the show gives the deck `{ show: { turns, fromEnd } }`, as the input of an embed (`embed_input`).
 *   `turns` counts the steps the show has taken in it, so back is one less; the deck takes as many steps as the count
 *   changed by. `fromEnd`: the show came to it backwards, and it starts at its last step.
 * - The deck answers `{ range: { taken, least, most } }` (`embed_emit`) to every such input, and whenever its place or
 *   the steps around it change: the count it is at, and the counts of its first and last step. Its first `taken` is the
 *   first `turns` it was given. A step it cannot take changes nothing but `taken`.
 *
 * The Shell between them passes both on only for an address with {@link WALKED_PARAM}. A deck that never answers, or
 * stops, has no steps, and the show turns its own slides.
 */

/** On a deck's address: the page that frames it speaks to it. */
export const WALKED_PARAM = 'open_artifacts_embed';

/** How long the deck may take over a step before the show stops counting on it. */
export const STEP_ANSWER_MS = 1000;

export interface ShowTurns { turns: number; fromEnd: boolean }
export interface StepRange { taken: number; least: number; most: number }

export const showInput = ({ turns, fromEnd }: ShowTurns): { show: ShowTurns } => ({ show: { turns, fromEnd } });

/** Reads what the page with the show said; undefined for an input about something else. */
export function showTurnsOf(input: unknown): ShowTurns | undefined {
  const show = field(input, 'show');
  const turns = field(show, 'turns');
  return isCount(turns) ? { turns, fromEnd: field(show, 'fromEnd') === true } : undefined;
}

/** The deck's answer, at `taken` with `before` steps behind it and `after` ahead. */
export const rangeAnswer = (taken: number, before: number, after: number): { range: StepRange } => ({
  range: { taken, least: taken - before, most: taken + after },
});

/** Reads the deck's answer; undefined for a message about something else, or one that makes no sense. */
export function stepRangeOf(data: unknown): StepRange | undefined {
  const range = field(data, 'range');
  const [taken, least, most] = [field(range, 'taken'), field(range, 'least'), field(range, 'most')];
  if (!isCount(taken) || !isCount(least) || !isCount(most) || least > taken || taken > most) return undefined;
  return { taken, least, most };
}

const field = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null ? (value as Readonly<Record<string, unknown>>)[key] : undefined;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value);

/** The steps of the deck as the show sees them. */
export interface DeckSteps { behind: number; left: number }
export const NO_STEPS: DeckSteps = { behind: 0, left: 0 };

export interface DeckWalkOptions {
  send(show: ShowTurns): void;
  changed(steps: DeckSteps): void;
  later(run: () => void, ms: number): () => void;
}

/** The show's end: how far it has walked one deck, for as long as that deck stays open. */
export interface DeckWalk {
  /** The deck comes on screen: at its start, or its end when the show came back to it. */
  enter(fromEnd: boolean): void;
  /** It goes off screen. It keeps its place, and the next visit starts over from there. */
  leave(): void;
  turn(by: 1 | -1): void;
}

export function createDeckWalk(options: DeckWalkOptions): DeckWalk & { opened(): void; answered(range: StepRange): void; stop(): void } {
  let asked: ShowTurns | null = null;
  let range: StepRange | null = null;
  let said = NO_STEPS;
  let cancel: (() => void) | null = null;
  /** `listening`: the deck's page runs and hears what it is told. */
  let [on, listening] = [false, false];

  const tell = (): void => {
    const steps = on && asked && range ? { behind: Math.max(0, asked.turns - range.least), left: Math.max(0, range.most - asked.turns) } : NO_STEPS;
    if (steps.behind === said.behind && steps.left === said.left) return;
    said = steps;
    options.changed(steps);
  };
  const settle = (): void => {
    cancel?.();
    cancel = null;
  };
  const wait = (): void => {
    settle();
    if (!on || !range || range.taken === asked?.turns) return;
    cancel = options.later(() => {
      cancel = null;
      range = null;
      tell();
    }, STEP_ANSWER_MS);
  };
  const ask = (next: ShowTurns): void => {
    asked = next;
    if (listening) options.send(next);
    wait();
    tell();
  };

  return {
    enter(fromEnd) {
      on = true;
      ask({ turns: range ? (fromEnd ? range.most : range.least) : asked?.turns ?? 0, fromEnd });
    },
    leave() {
      on = false;
      settle();
      tell();
    },
    turn(by) {
      if (on && asked) ask({ ...asked, turns: asked.turns + by });
    },
    opened() {
      listening = true;
      range = null;
      settle();
      if (asked) options.send(asked);
      tell();
    },
    answered(next) {
      range = next;
      wait();
      tell();
    },
    stop: settle,
  };
}

/** The part of an iframe a walk speaks to. */
export interface WalkedFrame {
  readonly contentWindow: { postMessage(message: unknown, origin: string): void } | null;
}

/** Walks the deck in `frame`, opened at `url` (an address with {@link WALKED_PARAM}). */
export function watchDeckWalk(frame: WalkedFrame, url: string, changed: (steps: DeckSteps) => void): DeckWalk & { stop(): void } {
  const origin = new URL(url).origin;
  const walk = createDeckWalk({
    send: (show) => frame.contentWindow?.postMessage({ openArtifacts: 'embed_input', input: showInput(show) }, origin),
    changed,
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    const kind = field(event.data, 'openArtifacts');
    if (kind === 'shell_hello') walk.opened();
    const range = kind === 'embed_emit' ? stepRangeOf(field(event.data, 'data')) : undefined;
    if (range) walk.answered(range);
  };
  window.addEventListener('message', onMessage);
  return {
    enter: walk.enter,
    leave: walk.leave,
    turn: walk.turn,
    stop: () => {
      walk.stop();
      window.removeEventListener('message', onMessage);
    },
  };
}

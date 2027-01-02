/**
 * The last two presses on the stage, for the double clicks that don't land
 * twice on the same thing: the second press slips a little, falls on a resize
 * handle the first one brought up, or (on a phone, when the keyboard moves the
 * slide) falls beside the text the first one opened.
 */

/** Screen px a repeated press may slip, or land away from the first, and still open what is under it. */
export const SLIP = 4;
/** The longest time between the presses of a double click, ms. */
export const DOUBLE_CLICK_MS = 500;

/** A press on the stage; `Edit` is what was being typed into when it began. */
export interface StagePress<Edit> {
  x: number;
  y: number;
  /** When it began, ms. */
  at: number;
  pointer: string;
  onHandle: boolean;
  editing: Edit | null;
}

/** Remembers the last two presses. */
export class StagePresses<Edit> {
  #first: StagePress<Edit> | null = null;
  #second: StagePress<Edit> | null = null;
  #opened = false;

  add(press: StagePress<Edit>): void {
    this.#first = this.#second;
    this.#second = press;
    this.#opened = false;
  }

  /** True for a mouse press on the spot of the one just before it: letting go within {@link SLIP} opens, only going further drags. */
  repeats(): boolean {
    const [first, second] = [this.#first, this.#second];
    if (!first || second?.pointer !== 'mouse') return false;
    return second.at - first.at <= DOUBLE_CLICK_MS && Math.hypot(second.x - first.x, second.y - first.y) <= SLIP;
  }

  /** The latest press opened something when it was let go: the double click that may still come has nothing left to do. */
  open(): void {
    this.#opened = true;
  }

  get opened(): boolean {
    return this.#opened;
  }

  /** How the latest press was made, for what it opens. */
  get latest(): { pointer: string; plain: boolean } {
    return { pointer: this.#second?.pointer ?? 'mouse', plain: true };
  }

  /** The point a double click is about: the first press when the second fell on a handle that wasn't there before. */
  origin(): { x: number; y: number } | null {
    return this.#second?.onHandle && this.#first && !this.#first.onHandle ? this.#first : null;
  }

  /** On a phone, what a tap beside it closed just before `now`, when it was the first tap since that opened. */
  closedByTap(phone: boolean, now: number): Edit | null {
    const tap = this.#second;
    return phone && tap?.pointer === 'touch' && now - tap.at <= DOUBLE_CLICK_MS && !this.#first?.editing ? tap.editing : null;
  }
}

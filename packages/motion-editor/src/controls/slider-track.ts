/** The thumb already owns its drag. An empty track may start a vertical scroll. */
export function touchTrack(pointer: string, touches: number, thumb: boolean): boolean {
  if (thumb) return false;
  return pointer === 'touch' || (pointer === 'pen' && touches > 0);
}

export interface SliderRange {
  min: number;
  max: number;
  step?: number;
}

/** Position by the centre of a thumb whose edges stay within the control. */
export function trackValue(x: number, width: number, thumb: number, range: SliderRange, rtl = false): number {
  const { min, max, step = 1 } = range;
  const ratio = Math.min(1, Math.max(0, (x - thumb / 2) / Math.max(1, width - thumb)));
  const offset = (rtl ? 1 - ratio : ratio) * (max - min);
  return Math.max(min, Math.min(max, Number((min + Math.round(offset / step) * step).toPrecision(12))));
}

type Point = Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerId'>;

export class TrackGesture {
  readonly #down: Point;
  readonly #mixed: boolean;
  #state: 'pending' | 'drag' | 'scroll' = 'pending';
  #moved = false;

  constructor(down: Point, mixed = false) {
    this.#down = down;
    this.#mixed = mixed;
  }

  get sliding(): boolean { return this.#state === 'drag'; }
  get dropped(): boolean { return this.#state === 'scroll'; }
  get id(): number { return this.#down.pointerId; }
  get tap(): boolean { return !this.#moved && this.#state === 'pending'; }

  move(point: Point): void {
    if (point.pointerId !== this.id || this.#state !== 'pending') return;
    this.#moved = true;
    const across = Math.abs(point.clientX - this.#down.clientX);
    const down = Math.abs(point.clientY - this.#down.clientY);
    if (down > (this.#mixed ? 9 : Math.max(across, 18))) this.#state = 'scroll';
    else if (across > 9 && across >= down * (this.#mixed ? 2 : 1)) this.#state = 'drag';
  }
}

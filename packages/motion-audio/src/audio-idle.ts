import { isAppleTouchDevice } from './keepalive.ts';

const QUIET_SECONDS = 5 * 60;
type Device = Pick<AudioContext, 'state' | 'currentTime' | 'suspend' | 'resume'>;

/** An idle device may still report running while the request to suspend it is in flight. */
export class AudioIdle {
  readonly #device: Device;
  readonly #end: () => number | null;
  readonly #events: EventTarget | undefined;
  readonly #keepRunning: boolean;
  #pending?: ReturnType<typeof setTimeout>;
  #asleep = false;

  constructor(device: Device, end: () => number | null, page: EventTarget | undefined = globalThis.document, keepRunning = isAppleTouchDevice()) {
    this.#device = device;
    this.#end = end;
    this.#events = page;
    this.#keepRunning = keepRunning;
  }

  get asleep(): boolean {
    return this.#asleep;
  }

  activate(): void {
    if (this.#device.state === 'closed') return;
    if (this.#asleep || this.#device.state !== 'running') void this.#device.resume().catch(() => undefined);
    this.#asleep = false;
    this.#detach();
    this.defer();
  }

  defer(): void {
    if (this.#keepRunning) return;
    clearTimeout(this.#pending);
    this.#pending = setTimeout(this.#rest, QUIET_SECONDS * 1000);
  }

  dispose(): void {
    clearTimeout(this.#pending);
    this.#detach();
  }

  readonly #rest = (): void => {
    const lastSound = this.#end();
    const { currentTime, state } = this.#device;
    if (state === 'closed') return;
    if (lastSound !== null && currentTime - lastSound < QUIET_SECONDS) {
      this.defer();
      return;
    }
    this.#asleep = true;
    void this.#device.suspend().catch(() => undefined);
    if (currentTime <= 0) return;
    this.#events?.addEventListener('focusin', this.#wake, { capture: true });
    this.#events?.addEventListener('pointermove', this.#wake, { capture: true });
  };

  readonly #wake = (): void => this.activate();

  #detach(): void {
    this.#events?.removeEventListener('focusin', this.#wake, { capture: true });
    this.#events?.removeEventListener('pointermove', this.#wake, { capture: true });
  }
}

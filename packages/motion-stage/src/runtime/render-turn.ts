/** A playback task for a frame where animation callbacks may run at half speed. */
export class RenderTurn {
  readonly #open: () => MessageChannel;
  readonly #draw: () => void;
  #channel: MessageChannel | null = null;
  #sent: number | null = null;
  #began: number | null = null;
  #number = 0;

  constructor(open: () => MessageChannel, draw: () => void) {
    this.#open = open;
    this.#draw = draw;
  }

  /** Preserve animation callbacks during the first second so a clip inherits the play gesture. */
  request(now: number, playing: boolean, blocked: boolean): boolean {
    if (!playing) this.#began = null;
    else this.#began ??= now;
    if (this.#began === null || blocked || now - this.#began < 1000) {
      this.#sent = null;
      return false;
    }
    if (this.#sent !== null && now - this.#sent <= 250) return true;
    if (this.#sent !== null) this.#discard();
    try {
      if (!this.#channel) {
        this.#channel = this.#open();
        this.#channel.port1.onmessage = ({ data }) => {
          if (data !== this.#number || this.#sent === null) return;
          this.#sent = null;
          this.#draw();
        };
      }
      this.#sent = now;
      this.#channel.port2.postMessage(++this.#number);
      return true;
    } catch {
      this.#discard();
      return false;
    }
  }

  #discard(): void {
    this.#sent = null;
    this.#channel?.port1.close();
    this.#channel?.port2.close();
    this.#channel = null;
  }
}

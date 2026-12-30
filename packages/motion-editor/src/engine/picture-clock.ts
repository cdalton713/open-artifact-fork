/** A coarse audio clock can report the same position on several consecutive animation frames. */
export class PictureClock {
  #start = Infinity;
  #frame = Infinity;
  #seconds = -Infinity;
  #speed = 1;

  reset(): void {
    this.#start = this.#frame = Infinity;
    this.#seconds = -Infinity;
  }

  read(frame: number, heard: number, speed: number, sampledAt = performance.now()): number {
    if (speed !== this.#speed) this.reset();
    this.#speed = speed;
    if (this.#start === Infinity) this.#start = heard;
    const elapsed = frame - this.#frame;
    this.#frame = Math.max(sampledAt, frame);
    let picture = heard;
    if (elapsed > 0 && this.#seconds > this.#start) {
      const lead = this.#seconds + (speed * elapsed) / 1000 - heard;
      const limit = speed / 10;
      if (lead >= -limit) {
        this.#frame = frame;
        picture += Math.min(limit, lead * Math.max(0, 1 - elapsed / 500));
      }
    }
    this.#seconds = Math.max(this.#seconds, picture);
    return this.#seconds;
  }
}

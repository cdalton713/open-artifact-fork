/**
 * A long contact sheet still needs every picture. Stop collecting extra diagnostics
 * when the remaining pictures would use up the time reserved for the final scan.
 */
export class StillChecks {
  readonly #limit: number;
  #count = 0;
  #measuredMs = 0;
  #stopped = false;

  constructor(scanFlashes: boolean) {
    this.#limit = scanFlashes ? 92_000 : 110_000;
  }

  record(durationMs: number): void {
    // Replace the cold start with the first warm sample as soon as one is available.
    if (this.#count === 1) this.#measuredMs = 0;
    this.#measuredMs += durationMs;
    this.#count++;
  }

  include(elapsedMs: number, picturesLeft: number): boolean {
    if (this.#stopped) return false;
    // The text reading pass costs up to 2.5 seconds once over the whole batch.
    const samples = Math.max(1, this.#count - 1);
    const perPicture = this.#count === 0 ? 1000 : Math.max(0, this.#measuredMs - 2500) / samples;
    this.#stopped = picturesLeft * perPicture > this.#limit - elapsedMs;
    return !this.#stopped;
  }
}

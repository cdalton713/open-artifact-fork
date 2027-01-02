import type { ConsoleLevel } from '../protocol.ts';

export class ScanLog {
  #seen = new Set<string>();
  #warnings = 0;
  #errors = 0;

  /** After twenty errors, reserve one further report per scene. */
  allows(level: ConsoleLevel, text: string): boolean {
    if (level !== 'warn' && level !== 'error') return false;
    if (level === 'warn' ? this.#warnings >= 8 : this.#errors >= 44) return false;
    const key = level === 'error' && this.#errors >= 20 ? text.match(/^scene [a-z][^ :]{0,79}: /)?.[0] : text;
    if (!key || this.#seen.has(key)) return false;
    this.#seen.add(key);
    if (level === 'error') this.#errors++;
    else this.#warnings++;
    return true;
  }
}

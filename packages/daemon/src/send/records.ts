/**
 * What was sent where: `<home>/send/<artifact id>.json`, a record per target and part (`SendRecord`). It says which
 * draft or document a later send replaces, and fills the form in. Kept here and not in the artifact's folder, which is
 * packed, shared and synced. It outlives a move to the trash (a restored artifact still updates its draft) and goes
 * when the artifact is gone for good, or with its target.
 *
 * Beside the records it keeps the files that a send put there before it failed or was stopped, by their fingerprint, so
 * that the next one does not send them again. They go once a send that used them ends well: its record has them then.
 */

import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACT_ID, type SendRecord } from '@openartifactsai/protocol';
import { files, readJson, writeJson } from '../paths.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const usable = (value: unknown): value is SendRecord =>
  isRecord(value) && typeof value.to === 'string' && isRecord(value.remote) && typeof value.remote.id === 'string' && typeof value.title === 'string' && isRecord(value.fields) && typeof value.at === 'string';

/** How long a file of a send that did not end well counts, ms: a service may clear away what nothing uses. */
const LEFT_MS = 7 * 24 * 60 * 60_000;

/** A file at the service: what the provider needs to use it again (its address or its id there), and since when. */
interface LeftFile {
  is: string;
  at: string;
}
type Left = Record<string, Record<string, LeftFile>>;

export class SendRecords {
  readonly #dir: () => string;

  constructor(dir?: string) {
    this.#dir = () => dir ?? files.sendRecords();
  }

  #file(artifact: string): string {
    if (!ARTIFACT_ID.test(artifact)) throw new TypeError(`Not an artifact id: ${artifact}`);
    return join(this.#dir(), `${artifact}.json`);
  }

  #read(artifact: string): { records: SendRecord[]; left: Left } {
    const read = readJson<unknown>(this.#file(artifact), null);
    const { records, left } = isRecord(read) ? read : {};
    const good = (file: unknown): file is LeftFile => isRecord(file) && typeof file.is === 'string' && typeof file.at === 'string' && Date.now() - Date.parse(file.at) < LEFT_MS;
    return {
      records: Array.isArray(records) ? records.filter(usable) : [],
      left: isRecord(left) ? Object.fromEntries(Object.entries(left).map(([to, of]) => [to, isRecord(of) ? (Object.fromEntries(Object.entries(of).filter(([, file]) => good(file))) as Record<string, LeftFile>) : {}])) : {},
    };
  }

  list(artifact: string): SendRecord[] {
    return this.#read(artifact).records;
  }

  /** The files that sends to a target left there without ending well, by their fingerprint. */
  left(artifact: string, to: string): Record<string, string> {
    return Object.fromEntries(Object.entries(this.#read(artifact).left[to] ?? {}).map(([key, { is }]) => [key, is]));
  }

  /** Writes one down as soon as it is there. */
  leave(artifact: string, to: string, key: string, is: string): void {
    const { records, left } = this.#read(artifact);
    this.#write(artifact, records, { ...left, [to]: { ...left[to], [key]: { is, at: new Date().toISOString() } } });
  }

  /** Forgets those of `keys`: a post has them now. */
  settle(artifact: string, to: string, keys: Iterable<string>): void {
    const { records, left } = this.#read(artifact);
    const settled = new Set(keys);
    if (!Object.keys(left[to] ?? {}).some((key) => settled.has(key))) return;
    this.#write(artifact, records, { ...left, [to]: Object.fromEntries(Object.entries(left[to]!).filter(([key]) => !settled.has(key))) });
  }

  /**
   * The last send of one part (none: the whole, whose one part is `only` when it has no other) to one target. A part
   * that was the whole when it was sent is found too, and so is one that is the whole by now.
   */
  get(artifact: string, to: string, tab?: string, only?: string): SendRecord | undefined {
    const sent = this.list(artifact).filter((record) => record.to === to);
    const same = sent.find((record) => record.tab === tab);
    if (same) return same;
    return tab === undefined ? (only === undefined ? undefined : sent.find((record) => record.tab === only)) : sent.find((record) => record.tab === undefined && record.only === tab);
  }

  /** Keeps what was sent: one record per target and part, and one per document there. */
  put(artifact: string, record: SendRecord): void {
    const replaced = (other: SendRecord): boolean => other.to === record.to && (other.tab === record.tab || (!!record.remote.id && other.remote.id === record.remote.id));
    this.#write(artifact, [...this.list(artifact).filter((other) => !replaced(other)), record]);
  }

  #write(artifact: string, records: SendRecord[], left: Left = this.#read(artifact).left): void {
    const some = Object.entries(left).filter(([, files]) => Object.keys(files).length);
    if (records.length || some.length) writeJson(this.#file(artifact), { records, ...(some.length ? { left: Object.fromEntries(some) } : {}) }, 0o600);
    else this.forget(artifact);
  }

  /** The artifact is gone for good. */
  forget(artifact: string): void {
    rmSync(this.#file(artifact), { force: true });
  }

  /** A target is gone, or is another service now: what was sent to it means nothing any more. */
  forgetTarget(to: string): void {
    for (const artifact of this.#artifacts()) {
      const { records, left } = this.#read(artifact);
      const { [to]: files, ...others } = left;
      const kept = records.filter((record) => record.to !== to);
      if (files || kept.length !== records.length) this.#write(artifact, kept, others);
    }
  }

  /** Takes out the records of artifacts that are neither in the library nor in its trash. */
  prune(known: (artifact: string) => boolean): void {
    for (const artifact of this.#artifacts()) if (!known(artifact)) this.forget(artifact);
  }

  #artifacts(): string[] {
    try {
      return readdirSync(this.#dir()).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length)).filter((id) => ARTIFACT_ID.test(id));
    } catch {
      return [];
    }
  }
}

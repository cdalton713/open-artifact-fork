/**
 * The last few versions of each file this tab sent, so that one read back from the host is known for what it is:
 * the answer to a save whose reply was lost, or a version this tab has replaced since.
 */

export interface SentCopy<Model> {
  /** What was written (null: the file was deleted). */
  text: string | null;
  model: Model;
  /** The host answered that it was written. */
  confirmed: boolean;
}

/** Versions remembered per file. */
const REMEMBERED = 5;

export interface SentCopies<Model> {
  sent(file: string, text: string | null, model: Model): void;
  /** The host has written `text`; whatever was sent before it is settled as well. */
  confirm(file: string, text: string | null): void;
  /** The copy with this text whose answer never came. */
  unanswered(file: string, text: string | null): SentCopy<Model> | undefined;
  /** True when `text` is a version this tab saved and has replaced since, up to `savedText`. */
  replaced(file: string, text: string, savedText: string | null): boolean;
  /** Someone else's version took the place of this tab's: none of them says anything about the file any more. */
  forget(file: string): void;
  clear(): void;
}

export function createSentCopies<Model>(): SentCopies<Model> {
  const byFile = new Map<string, SentCopy<Model>[]>();
  const latest = (file: string, text: string | null, confirmed: boolean): number =>
    byFile.get(file)?.findLastIndex((copy) => copy.text === text && copy.confirmed === confirmed) ?? -1;
  return {
    sent(file, text, model) {
      // The same save tried again is one version, sent with the model it has now.
      const others = (byFile.get(file) ?? []).filter((copy) => copy.confirmed || copy.text !== text);
      byFile.set(file, [...others, { text, model, confirmed: false }].slice(-REMEMBERED));
    },
    confirm(file, text) {
      const at = latest(file, text, false);
      if (at >= 0) byFile.set(file, byFile.get(file)!.map((copy, i) => (i <= at ? { ...copy, confirmed: true } : copy)));
    },
    unanswered: (file, text) => byFile.get(file)?.[latest(file, text, false)],
    replaced(file, text, savedText) {
      const at = latest(file, text, true);
      return at >= 0 && at < latest(file, savedText, true);
    },
    forget: (file) => void byFile.delete(file),
    clear: () => byFile.clear(),
  };
}

/**
 * What a site with little memory needs to put a doc's files in place: a Cloudflare object has 128 MB for everything. The
 * site refuses a request that takes more than it has (`too_large`), and a computer that knows the same numbers sends a
 * large doc in several requests instead (`STORE_ACTIONS.split`). A host that states no limit takes a doc of any size.
 *
 * Measured as the least heap with which the type server puts a doc in place. A tab in memory is a list of characters,
 * each an object with an id; one that was there before is held as it was and as it becomes. The file around the words
 * (blocks, cells, indentation) is parsed once and costs by its bytes.
 */

/** What a request's doc files may take together on Cloudflare. A site that says nothing and refuses a doc is one of those. */
export const STORE_MEMORY_BYTES = 80_000_000;

/** A byte of any file: its text in the request, decoded and parsed. */
const PER_BYTE = 10;
/** A character of a tab: in one that is new there, and in one that was there. */
const PER_CHARACTER = { new: 200, changed: 320 };
/** What marks on it (bold, a link) or a suggestion add to that. */
const PER_STYLED = { new: 120, changed: 200 };
/** A character of a tab's file, words or not: the rule before this one, too high for tables and too low for plain words. */
const PER_STORED_CHARACTER = 160;

const TAB = /^doc\/tabs\/[^/]+\.json$/;

export interface StoreFileSize {
  path: string;
  /** The file's text. */
  text: string;
  /** Its size in bytes. */
  bytes: number;
  /** The site has no file there yet. */
  isNew: boolean;
}

/** The characters of a tab's words, and how many of them have marks or a suggestion. */
function charactersOf(text: string): { all: number; styled: number } | null {
  let all = 0;
  let styled = 0;
  const visit = (blocks: unknown): void => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks as { inline?: unknown; children?: unknown }[]) {
      if (Array.isArray(block?.inline)) {
        for (const run of block.inline as { text?: unknown; marks?: unknown; suggest?: unknown }[]) {
          // An atom (a mention, a date) is one item too.
          const length = typeof run?.text === 'string' ? run.text.length : 1;
          all += length;
          if (run?.marks || run?.suggest) styled += length;
        }
      }
      visit(block?.children);
    }
  };
  try {
    visit((JSON.parse(text) as { blocks?: unknown }).blocks);
  } catch {
    return null;
  }
  return { all, styled };
}

/** What one file of a doc takes, bytes of memory: what a computer goes by when it fills a request. */
export function docFileMemory(file: StoreFileSize): number {
  if (!TAB.test(file.path)) return file.bytes * PER_BYTE;
  const characters = charactersOf(file.text);
  if (!characters) return docFileMemoryBefore(file);
  const kind = file.isNew ? 'new' : 'changed';
  return file.bytes * PER_BYTE + characters.all * PER_CHARACTER[kind] + characters.styled * PER_STYLED[kind];
}

/** What a site refuses a file by: it takes whatever it took before, too. */
export const docFileMemoryRefused = (file: StoreFileSize): number => Math.min(docFileMemory(file), docFileMemoryBefore(file));

/** The rule of a site that states no limit yet: every character of a tab's file counts. */
export const docFileMemoryBefore = ({ path, text, bytes }: StoreFileSize): number => bytes * PER_BYTE + (TAB.test(path) ? text.length * PER_STORED_CHARACTER : 0);

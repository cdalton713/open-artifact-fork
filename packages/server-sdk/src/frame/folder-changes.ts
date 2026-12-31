/**
 * What changed in an artifact folder since the last look, by each file's size, times and file number: the second way a
 * page hears of files written outside the server. `fs.watch` can say nothing at all of a write (one made while the
 * system still sets the watch up, or dropped when it has many to tell), and nothing would tell the open pages then.
 */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { COMMENTS_FILE } from './comments.ts';
import { WALK_MAX_FILES, reservedPath } from './files.ts';

/** Paths a page hears of: its files, its documents (`db/`) and its comments; not a store's temporary and lock files. */
function told(rel: string): boolean {
  if (rel === COMMENTS_FILE) return true;
  if (rel === 'db' || rel.startsWith('db/')) return !rel.endsWith('.lock') && !rel.split('/').some((s) => s.startsWith('.'));
  return !reservedPath(rel);
}

export class FolderChanges {
  private readonly root: string;
  /** Path → what its file was when last looked at. */
  private seen: Map<string, string>;

  constructor(root: string) {
    this.root = root;
    this.seen = this.look();
  }

  /** The watcher told of this path: what its file is now is known, and {@link next} does not tell it again. */
  heard(rel: string): void {
    if (!told(rel)) return;
    const now = this.stamp(rel);
    if (now === null) this.seen.delete(rel);
    else this.seen.set(rel, now);
  }

  /** The files made, changed or removed since the last look (paths relative to the folder, `/`-separated). */
  next(): string[] {
    const before = this.seen;
    this.seen = this.look();
    const changed: string[] = [];
    for (const [rel, stamp] of this.seen) if (before.get(rel) !== stamp) changed.push(rel);
    for (const rel of before.keys()) if (!this.seen.has(rel)) changed.push(rel);
    return changed;
  }

  private stamp(rel: string): string | null {
    try {
      const st = statSync(join(this.root, rel));
      return st.isFile() ? `${st.size} ${st.mtimeMs} ${st.ctimeMs} ${st.ino}` : null;
    } catch {
      return null;
    }
  }

  private look(): Map<string, string> {
    const found = new Map<string, string>();
    const walk = (folder: string): void => {
      let entries;
      try {
        entries = readdirSync(join(this.root, folder), { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (found.size >= WALK_MAX_FILES) return;
        const rel = folder ? `${folder}/${entry.name}` : entry.name;
        if (!told(rel)) continue;
        if (entry.isDirectory()) walk(rel);
        else if (entry.isFile()) {
          const stamp = this.stamp(rel);
          if (stamp !== null) found.set(rel, stamp);
        }
      }
    };
    walk('');
    return found;
  }
}

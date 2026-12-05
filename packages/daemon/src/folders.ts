/**
 * The library's folders (protocol `folders.ts`): how the person organizes the library, apart from where artifacts'
 * files are. Every folder is a record in `<open-artifacts home>/folders.json` (`{ version: 1, folders }`); an artifact
 * names the folder it is filed in by its own record's `folderId`.
 *
 * One file rather than a file per folder: deleting a folder moves its folders up a level, and the tree is written
 * whole, so it is never seen half changed. Each call reads the file, checks the rules and writes it before it returns
 * (nothing is awaited between), so two requests cannot interleave and leave the tree broken.
 */

import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, renameSync, statSync } from 'node:fs';
import {
  ARTIFACT_ID,
  FOLDER_ERRORS,
  FOLDER_ID,
  FOLDER_LIMITS,
  MOVE_REFUSAL_ERRORS,
  OpenArtifactsError,
  artifactIdOf,
  folderLevel,
  folderName,
  moveRefusal,
  type ArtifactRecord,
  type DeleteFolderResult,
  type FolderCan,
  type FolderRecord,
  type FolderView,
} from '@openartifactsai/protocol';
import { files, writeJson } from './paths.ts';
import { newIdSuffix, type ArtifactStore } from './store.ts';

/** What a folder of this computer's own library allows: everything but sharing. */
const LOCAL_CAN: readonly FolderCan[] = ['add_artifact', 'add_child', 'delete', 'delete_keeps', 'move', 'rename'];

/** A new folder id: `fld_` + the suffix an artifact id has. */
export function newFolderId(): string {
  return `fld_${newIdSuffix()}`;
}

/** The file as read: its folders, and whether it was there but could not be read (kept aside before the next write). */
interface Loaded {
  folders: readonly FolderRecord[];
  broken: boolean;
}

/** What identifies a version of the file: `null` when there is none. */
function stampOf(file: string): string | null {
  try {
    const stat = statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return null;
  }
}

function notFound(what: string): OpenArtifactsError {
  return new OpenArtifactsError(FOLDER_ERRORS.notFound, `No ${what}.`, { status: 404 });
}

function refused(code: string, message: string): OpenArtifactsError {
  return new OpenArtifactsError(code, message, { status: code === FOLDER_ERRORS.nameInvalid ? 400 : 409 });
}

/** The record's parent, or `null` at the top level, or when its parent is gone (or is itself). */
function parentIn(byId: Map<string, FolderRecord>, folder: FolderRecord): string | null {
  const parent = folder.parentId;
  return parent !== null && parent !== folder.id && byId.has(parent) ? parent : null;
}

function byIdOf(folders: readonly FolderRecord[]): Map<string, FolderRecord> {
  return new Map(folders.map((folder) => [folder.id, folder]));
}

/** A record from the file as far as it can be one; `null` for an entry without a folder id. */
function recordOf(raw: unknown): FolderRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !FOLDER_ID.test(r.id)) return null;
  const createdAt = typeof r.createdAt === 'string' ? r.createdAt : '';
  return {
    id: r.id,
    name: typeof r.name === 'string' ? r.name : '',
    parentId: typeof r.parentId === 'string' ? r.parentId : null,
    createdAt,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : createdAt,
    pinnedAt: typeof r.pinnedAt === 'string' ? r.pinnedAt : null,
    etag: typeof r.etag === 'number' && Number.isFinite(r.etag) ? r.etag : 0,
  };
}

/** Whether a request's `etag` (a string, or a number from a careless caller) is not the record's. */
function stale(record: FolderRecord, etag: unknown): boolean {
  return etag !== undefined && etag !== null && String(etag) !== String(record.etag);
}

/** The library's folders. Emits `changed` after each write of `folders.json`. */
export class FolderStore extends EventEmitter<{ changed: [] }> {
  private readonly artifacts: ArtifactStore;
  private readonly file: string;
  /**
   * The file as last read or written, and its stamp: a list of every artifact asks for each one's folder, so the file
   * is parsed again only when its time or size changed (an edit by hand or by another process shows).
   */
  private cache: { stamp: string | null; loaded: Loaded } | null = null;

  constructor(artifacts: ArtifactStore, file: string = files.folders()) {
    super();
    this.artifacts = artifacts;
    this.file = file;
  }

  /** Reads the file: none means no folders; one that cannot be read means none too, and is set aside, not overwritten. */
  private load(): Loaded {
    const stamp = stampOf(this.file);
    if (this.cache && this.cache.stamp === stamp) return this.cache.loaded;
    const loaded = this.read();
    this.cache = { stamp, loaded };
    return loaded;
  }

  private read(): Loaded {
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (error) {
      return { folders: [], broken: (error as NodeJS.ErrnoException).code !== 'ENOENT' };
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { folders: [], broken: true };
    }
    const list = (data as { folders?: unknown } | null)?.folders;
    if (!Array.isArray(list)) return { folders: [], broken: true };
    const folders: FolderRecord[] = [];
    const seen = new Set<string>();
    for (const raw of list) {
      const record = recordOf(raw);
      if (!record || seen.has(record.id)) continue;
      seen.add(record.id);
      folders.push(Object.freeze(record));
    }
    return { folders: Object.freeze(folders), broken: false };
  }

  /**
   * Writes the folders. A file that could not be read is renamed to `folders.json.broken-<time>` first, so what was
   * in it can still be recovered by hand.
   */
  private write(loaded: Loaded, folders: readonly FolderRecord[]): void {
    if (loaded.broken && existsSync(this.file)) renameSync(this.file, `${this.file}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    writeJson(this.file, { version: 1, folders });
    this.cache = { stamp: stampOf(this.file), loaded: { folders: Object.freeze(folders.map((folder) => Object.freeze({ ...folder }))), broken: false } };
    this.emit('changed');
  }

  /** Every folder, as the file has them. */
  list(): FolderRecord[] {
    return [...this.load().folders];
  }

  /** The folder of an id, or `null`. */
  get(id: string | null | undefined): FolderRecord | null {
    if (!id) return null;
    return this.load().folders.find((folder) => folder.id === id) ?? null;
  }

  /** `folderId` when that folder is there, else `null` (an artifact filed in a folder that is gone is at the top level). */
  liveId(folderId: string | null | undefined): string | null {
    return folderId && this.get(folderId) ? folderId : null;
  }

  /** One folder as lists show it; `all` is every folder (read once by a caller that shows many). */
  view(record: FolderRecord, all: readonly FolderRecord[] = this.list()): FolderView {
    const byId = byIdOf(all);
    const path: { id: string; name: string }[] = [];
    const seen = new Set<string>([record.id]);
    for (let at = parentIn(byId, record); at !== null && !seen.has(at); ) {
      seen.add(at);
      const parent = byId.get(at)!;
      path.unshift({ id: parent.id, name: parent.name });
      at = parentIn(byId, parent);
    }
    return {
      id: record.id,
      name: record.name,
      parentId: parentIn(byId, record),
      path,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      pinned: !!record.pinnedAt,
      etag: String(record.etag),
      shared: false,
      can: [...LOCAL_CAN],
    };
  }

  /** Every folder as lists show it. */
  views(): FolderView[] {
    const all = this.list();
    return all.map((folder) => this.view(folder, all));
  }

  /** A new folder named `name` in `parentId` (`null`: the top level). */
  create(name: unknown, parentId: string | null = null): FolderRecord {
    const checked = folderName(typeof name === 'string' ? name : '');
    if ('problem' in checked) throw refused(FOLDER_ERRORS.nameInvalid, `A folder name cannot be ${nameProblem(checked.problem)}.`);
    const loaded = this.load();
    const { folders } = loaded;
    const byId = byIdOf(folders);
    if (parentId !== null && !byId.has(parentId)) throw notFound(`folder ${JSON.stringify(parentId)} to make it in`);
    if (folders.length >= FOLDER_LIMITS.folders) throw refused(FOLDER_ERRORS.limit, `The library holds ${FOLDER_LIMITS.folders} folders, as many as it can.`);
    if (folders.filter((folder) => parentIn(byId, folder) === parentId).length >= FOLDER_LIMITS.children) {
      throw refused(FOLDER_ERRORS.full, `${parentId === null ? 'The top level' : 'That folder'} holds ${FOLDER_LIMITS.children} folders, as many as it can.`);
    }
    if (parentId !== null && folderLevel(folders, parentId) >= FOLDER_LIMITS.depth) {
      throw refused(FOLDER_ERRORS.depthLimit, `Folders go ${FOLDER_LIMITS.depth} levels deep at most.`);
    }
    const now = new Date().toISOString();
    const record: FolderRecord = { id: newFolderId(), name: checked.name, parentId, createdAt: now, updatedAt: now, pinnedAt: null, etag: 1 };
    this.write(loaded, [...folders, record]);
    return record;
  }

  /**
   * Renames, pins or unpins a folder. A rename moves `updatedAt`; pinning does not (it is not a change of the folder,
   * and the order by time stays put). Nothing to change answers the folder as it is, unwritten.
   */
  update(id: string, change: { name?: unknown; pinned?: unknown }, etag?: unknown): FolderRecord {
    const loaded = this.load();
    const record = loaded.folders.find((folder) => folder.id === id);
    if (!record) throw notFound(`folder ${JSON.stringify(id)}`);
    let name: string | undefined;
    if (change.name !== undefined) {
      const checked = folderName(typeof change.name === 'string' ? change.name : '');
      if ('problem' in checked) throw refused(FOLDER_ERRORS.nameInvalid, `A folder name cannot be ${nameProblem(checked.problem)}.`);
      name = checked.name;
    }
    if (stale(record, etag)) throw staleError(record);
    const renamed = name !== undefined && name !== record.name;
    const pin = typeof change.pinned === 'boolean' && change.pinned !== !!record.pinnedAt ? change.pinned : undefined;
    if (!renamed && pin === undefined) return record;
    const now = new Date().toISOString();
    const next: FolderRecord = {
      ...record,
      ...(renamed ? { name: name!, updatedAt: now } : {}),
      ...(pin !== undefined ? { pinnedAt: pin ? now : null } : {}),
      etag: record.etag + 1,
    };
    this.write(loaded, loaded.folders.map((folder) => (folder.id === id ? next : folder)));
    return next;
  }

  /**
   * Deletes a folder. Without `contents`, only one that holds no folder and no artifact (the trash aside); with
   * `'up'`, its folders and artifacts go to its parent (or the top level) first. Artifacts in the trash that name it
   * are left as they are: put back, they come to the top level.
   */
  remove(id: string, options: { etag?: unknown; contents?: unknown } = {}): DeleteFolderResult {
    const loaded = this.load();
    const { folders } = loaded;
    const byId = byIdOf(folders);
    const record = byId.get(id);
    if (!record) throw notFound(`folder ${JSON.stringify(id)}`);
    if (stale(record, options.etag)) throw staleError(record);
    const parent = parentIn(byId, record);
    const children = folders.filter((folder) => folder.id !== id && parentIn(byId, folder) === id);
    const filed = this.artifacts.list().filter((artifact) => artifact.folderId === id);
    if (options.contents !== 'up') {
      if (children.length || filed.length) {
        throw refused(FOLDER_ERRORS.notEmpty, `The folder holds ${children.length} folder(s) and ${filed.length} artifact(s).`);
      }
    } else if (children.length) {
      // The parent loses this folder and gains its folders.
      const there = folders.filter((folder) => folder.id !== id && parentIn(byId, folder) === parent).length;
      if (there + children.length > FOLDER_LIMITS.children) {
        throw refused(FOLDER_ERRORS.full, `${parent === null ? 'The top level' : 'Its parent'} cannot take ${children.length} more folders (${FOLDER_LIMITS.children} at most).`);
      }
    }
    const now = new Date().toISOString();
    const moved = new Set(children.map((folder) => folder.id));
    const next = folders
      .filter((folder) => folder.id !== id)
      .map((folder) => (moved.has(folder.id) ? { ...folder, parentId: parent, updatedAt: now, etag: folder.etag + 1 } : folder));
    // Artifacts first: stopped half way, the folder is still there and holds less, rather than gone with artifacts
    // naming it (which would put them at the top level). Filing is not a change of their content: their time stays.
    for (const artifact of filed) this.artifacts.update(artifact.id, { folderId: parent, updatedAt: artifact.updatedAt });
    this.write(loaded, next);
    return { moved: { artifacts: filed.length, folders: children.length } };
  }

  /**
   * Moves a folder into another (`to`; `null`: the top level). With `from`, refused when its parent now is another.
   * `moved` is false when it was there already (nothing written).
   */
  move(id: string, to: string | null, from?: string | null): { folder: FolderRecord; moved: boolean } {
    const loaded = this.load();
    const { folders } = loaded;
    const byId = byIdOf(folders);
    const record = byId.get(id);
    if (!record) throw notFound(`folder ${JSON.stringify(id)}`);
    if (to !== null && !byId.has(to)) throw notFound(`folder ${JSON.stringify(to)} to move it to`);
    const now = parentIn(byId, record);
    if (from !== undefined && from !== now) throw movedElsewhere(now);
    const refusal = moveRefusal(folders, FOLDER_LIMITS, { kind: 'folder', id }, to);
    if (refusal === 'here') return { folder: record, moved: false };
    if (refusal) throw refused(MOVE_REFUSAL_ERRORS[refusal], moveMessage(refusal));
    const next: FolderRecord = { ...record, parentId: to, updatedAt: new Date().toISOString(), etag: record.etag + 1 };
    this.write(loaded, folders.map((folder) => (folder.id === id ? next : folder)));
    return { folder: next, moved: true };
  }

  /**
   * Files an artifact in a folder (`to`; `null`: the top level). With `from`, refused when it is now in another. Only
   * its `folderId` changes: its `updatedAt` is its content's time. `moved` is false when it was there already.
   */
  moveArtifact(urlOrId: unknown, to: string | null, from?: string | null): { artifact: ArtifactRecord; moved: boolean } {
    const artifactId = artifactIdOf(urlOrId);
    const artifact = artifactId && ARTIFACT_ID.test(artifactId) ? this.artifacts.get(artifactId) : null;
    if (!artifact) throw notFound(`artifact ${JSON.stringify(urlOrId)}`);
    const { folders } = this.load();
    const byId = byIdOf(folders);
    if (to !== null && !byId.has(to)) throw notFound(`folder ${JSON.stringify(to)} to move it to`);
    const now = artifact.folderId && byId.has(artifact.folderId) ? artifact.folderId : null;
    if (from !== undefined && from !== now) throw movedElsewhere(now);
    const refusal = moveRefusal(folders, FOLDER_LIMITS, { kind: 'artifact', folderId: now }, to);
    if (refusal === 'here') return { artifact, moved: false };
    if (refusal) throw refused(MOVE_REFUSAL_ERRORS[refusal], moveMessage(refusal));
    return { artifact: this.artifacts.update(artifact.id, { folderId: to, updatedAt: artifact.updatedAt }), moved: true };
  }
}

function nameProblem(problem: string): string {
  if (problem === 'empty') return 'empty';
  if (problem === 'too_long') return `longer than ${FOLDER_LIMITS.name} characters`;
  return 'made with control or invisible characters';
}

function staleError(record: FolderRecord): OpenArtifactsError {
  return new OpenArtifactsError(FOLDER_ERRORS.stale, 'The folder changed since it was read: read it again.', { status: 409, current: { etag: String(record.etag) } });
}

function movedElsewhere(now: string | null): OpenArtifactsError {
  return new OpenArtifactsError(FOLDER_ERRORS.movedElsewhere, `It is not where the request says: it is ${now === null ? 'at the top level' : `in ${now}`} now.`, {
    status: 409,
    current: { folderId: now },
  });
}

function moveMessage(refusal: string): string {
  switch (refusal) {
    case 'self':
    case 'inside':
      return 'A folder cannot go into itself or a folder inside it.';
    case 'too_deep':
      return `Folders go ${FOLDER_LIMITS.depth} levels deep at most.`;
    case 'full':
      return `That folder holds ${FOLDER_LIMITS.children} folders, as many as it can.`;
    default:
      return 'That folder does not take it.';
  }
}

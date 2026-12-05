/**
 * The shapes the library page reads: what a host's routes answer with once they have asked the daemon's Library API
 * (shape.ts makes them). No Node or DOM code here, so both a host's server and the page can import it.
 */
import type { OwnerStatus } from '@openartifactsai/protocol';

/** Whether version `a` is later than version `b` (`x.y.z`, a prerelease coming before its release). */
export function isNewer(a: string, b: string): boolean {
  const parts = (version: string) => {
    const [core = '', pre] = version.split('+')[0]!.split(/-(.*)/s);
    return { numbers: core.split('.').map((n) => Number.parseInt(n, 10) || 0), pre };
  };
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < 3; i++) {
    const difference = (left.numbers[i] ?? 0) - (right.numbers[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  if (left.pre === undefined || right.pre === undefined) return left.pre === undefined && right.pre !== undefined;
  return left.pre.localeCompare(right.pre, 'en', { numeric: true }) > 0;
}

/** The latest version among a host's update offers; '' when there is none. */
export const latestOf = (updates: readonly { latest: string }[]): string =>
  updates.reduce((best, u) => (best === '' || isNewer(u.latest, best) ? u.latest : best), '');

/** One site an artifact is shared on, as a list shows it (the daemon's `ShareTargetSummary`). */
export interface PageShare {
  /** The site's id: `local` (this computer's network), `official` (the built-in site), or the name the person gave it. */
  site: string;
  /** `snapshot` (people see the revision last sent) or `live`. */
  sync: 'snapshot' | 'live';
  /** The link to give people; null when there is none (this network with its links off). */
  url: string | null;
}

/** One artifact as the list route answers with it. */
export interface PageArtifact {
  /** The artifact's id in the library (`open-artifacts://artifact/<id>`): what the routes take. */
  id: string;
  /** The artifact folder. */
  root: string;
  /**
   * The folder of the project it was made for (the daemon's `project`), wherever its own folder is. Empty or left out:
   * none (made on the home page, or by a host that keeps no projects).
   */
  project?: string;
  /** Its type's id (`design`, …). */
  type: string;
  /** Its type's title, for a type the page has no words of its own for. */
  typeTitle: string;
  /** The host's session that owns it; empty when it belongs to another harness, or to none. */
  sessionId: string;
  /** The owner session's agent, as its adapter reports it; null without an owner. */
  ownerStatus: OwnerStatus | null;
  title: string;
  /** When it was last opened, or made when it never was. */
  openedAt: string;
  /** When it was made. */
  createdAt: string;
  /** When a file of the artifact last changed (the daemon's `contentAt`). */
  updatedAt: string;
  pinned: boolean;
  /** Open to the local network. */
  shared: boolean;
  /**
   * Every site it is shared on now ({@link PageShare}), this computer's network among them, in the sites' fixed order;
   * empty when it is shared nowhere. Left out by a host that cannot say (an older daemon, a cloud host): then
   * {@link shared} and {@link webShare} are all there is.
   */
  shares?: PageShare[];
  /**
   * Shared to the web through the share service: its link, and the service's site where every share is managed. Left
   * out or null: not shared there (or a host that cannot).
   */
  webShare?: { url: string; manage: string } | null;
  /** The `updatedAt` its saved thumbnail was taken at; null when it has none. */
  thumbnail: string | null;
  /** Its thumbnail is one the person chose: the host does not take a picture of its page. */
  picked?: boolean;
  /** Its type is installed: the page can start. */
  openable: boolean;
  /** The Shell's address (`<daemon>/a/<id>`): the link to copy. */
  viewUrl: string;
}

/**
 * A copy made from a link (`PageApi.importLink`): the new artifact, and what the copy leaves out, in the daemon's
 * sentences (its `artifacts.import` answer's `notes`: an upload a claude.ai canvas no longer has). Left out when the
 * copy left nothing out.
 */
export interface ImportedArtifact extends PageArtifact {
  notes?: readonly string[];
}

/** A type a new session can make one of: every installed, runnable type. */
export interface TypeTile {
  id: string;
  title: string;
  description: string;
}

/** What the list route answers. */
export interface ArtifactList {
  artifacts: PageArtifact[];
  types: TypeTile[];
}

/** What the open route answers. */
export interface OpenAnswer {
  /** The Shell's address. */
  url: string;
  sessionId: string;
  title: string;
}

/** What the delete route answers. */
export interface DeleteAnswer {
  /** What the restore route takes to put it back. */
  trash: string;
  /** The folder, which stays where it is. */
  path: string;
}

/**
 * A route's failure with the daemon's error code (`not_found`, `copy_not_allowed`, …) beside its words: what a host
 * throws so the page can say what went wrong in its own words. The page reads `code` off any error ({@link errorCode}),
 * so a host's own error with a string `code` does as well.
 */
export class RouteError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'RouteError';
    this.code = code || undefined;
  }
}

/** The error code a failure carries (a string `code` on it); '' when it has none. */
export function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

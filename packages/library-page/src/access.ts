/**
 * Who may do what on the page, and what the page says of sharing: the actions an artifact's role and a folder's `can`
 * allow, a folder shared with the person (someone else's, `owner`), the Shared / Only you mark, and the words of the
 * dialog that asks before a move changes who can open something. A site's library sends roles, owners and shares;
 * this computer's own sends none of them, and then everything is allowed and nothing is said. Pure functions, no DOM
 * or React, so the tests run them in Node.
 */
import type { FolderMovePreview } from '@openartifactsai/protocol';
import { sitePreviewWords } from './folder-sharing.ts';
import type { Translate } from './i18n.ts';
import type { PageArtifact, PageFolder } from './library/routes.ts';

/** What the person may do with an artifact besides pinning it (anyone may) and copying its link. */
export interface ArtifactActs {
  rename: boolean;
  /** Move to, and dragging it onto a folder. */
  move: boolean;
  delete: boolean;
}

/**
 * The artifact's actions by its role: renaming takes `editor` or more, moving and deleting take `owner`. No role (this
 * computer's own library): the person owns it.
 */
export function artifactActs(artifact: Pick<PageArtifact, 'role'>): ArtifactActs {
  const role = artifact.role ?? 'owner';
  const owner = role === 'owner';
  return { rename: owner || role === 'editor', move: owner, delete: owner };
}

/** What the person may do with a folder besides pinning it (anyone may). */
export interface FolderActs {
  rename: boolean;
  /** Move to…, and dragging it onto another folder. */
  move: boolean;
  /** Share…: the host's own dialog. */
  share: boolean;
  /** Copy link. */
  copy: boolean;
  delete: boolean;
  /** Making an artifact in it, and moving or dragging one into it. */
  addArtifact: boolean;
  /** Making a folder in it. */
  addChild: boolean;
}

/**
 * A folder's actions by its `can`; Share needs the host's `shareFolder` (or, on this computer's library, the folder
 * routes that share one) and a folder the person may share (`share`) or one that is shared already (anyone it is
 * shared with sees who has it); Copy link needs the host's `folderLink`.
 */
export function folderActs(folder: Pick<PageFolder, 'can' | 'shared'>, host: { share: boolean; links: boolean }): FolderActs {
  const can = folder.can;
  return {
    rename: can.includes('rename'),
    move: can.includes('move'),
    share: host.share && (can.includes('share') || folder.shared),
    copy: host.links,
    delete: can.includes('delete') || can.includes('delete_keeps'),
    addArtifact: can.includes('add_artifact'),
    addChild: can.includes('add_child'),
  };
}

/** Someone else's folder, shared with the person (a site's library only). */
export const isTheirs = (folder: Pick<PageFolder, 'owner'>): boolean => folder.owner !== undefined;

/**
 * Whether the library says who can open its folders: a site's does (roles, or a folder shared), this computer's own
 * does not (no roles; a folder shared to a site from here is marked Shared, the others nothing), and then no folder is
 * marked Only you. This computer's folders always say `follow`.
 */
export const sharingKnown = (folders: readonly Pick<PageFolder, 'role' | 'shared' | 'follow'>[]): boolean =>
  folders.some((f) => f.role !== undefined || (f.shared && f.follow === undefined));

/** Who can open a folder, as its mark says: other people too (`shared`), or only the person (`private`). */
export type FolderAccess = 'shared' | 'private';

/** A folder's mark: Shared (shared, or someone else's), Only you (where the library says who can open), or none. */
export function folderAccess(folder: Pick<PageFolder, 'shared' | 'owner'>, known: boolean): FolderAccess | null {
  if (folder.shared || isTheirs(folder)) return 'shared';
  return known ? 'private' : null;
}

/** The words of a folder's mark. */
export const accessWords = (access: FolderAccess, t: Translate): string => t(access === 'shared' ? 'folder.access.shared' : 'folder.access.private');

/**
 * Where a folder is listed: on the home page with nothing searched (`home`), in a search or a filter's flat results
 * (`found`), or on a folder's page (`folder`).
 */
export type ListedIn = 'home' | 'found' | 'folder';

/**
 * What a folder's card says in place of its time when it is someone else's: Shared with you among the person's own on
 * the home page; By {name} in a search (Shared with you when the owner has no name). Nothing for the person's own, and
 * nothing for the folders inside a shared one on its page.
 */
export function folderStatus(folder: Pick<PageFolder, 'owner'>, view: ListedIn, t: Translate): string {
  if (!folder.owner || view === 'folder') return '';
  if (view === 'home' || !folder.owner.name) return t('folder.sharedWithYou');
  return t('folder.by', { name: folder.owner.name });
}

/** The words of the dialog that asks before a move changes who can open something. */
export interface PreviewWords {
  title: string;
  /** Sentences, one paragraph each. */
  body: string[];
  confirm: string;
  /**
   * This computer's library, when something joins a shared folder: `confirm` (Move and share) moves it and sends it
   * there now (`publish: true`). There is no moving it without sending: everything in a shared folder is shared.
   */
  publish?: true;
}

/** `1 person`, `{n} people`. */
const peopleWords = (count: number, t: Translate) => (count === 1 ? t('move.person') : t('move.people', { count: String(count) }));

/**
 * The dialog's words for a move's preview: `kind` and `what` (its name) of what moves. Who gains access (people, the
 * folder's link) through the folder it goes to, then who loses access through the folder it leaves, and that people
 * it is shared with directly keep theirs. `stale`: the preview changed while the person decided, said first.
 */
export function previewWords(preview: FolderMovePreview, kind: 'artifact' | 'folder', what: string, t: Translate, stale = false): PreviewWords {
  const body: string[] = [];
  if (stale) body.push(t('move.stale'));
  // This computer's library names the sites the move publishes it to, or takes it off.
  if (preview.sites !== undefined) {
    const words = sitePreviewWords(preview, t);
    body.push(...words.body);
    if (body.length === (stale ? 1 : 0)) body.push(t('move.changes'));
    const title = t('move.confirmTitle', { what });
    if (!words.joins) return { title, body, confirm: t(kind === 'artifact' ? 'move.confirmArtifact' : 'move.confirmFolder') };
    return { title, body, confirm: t('move.share'), publish: true };
  }
  const { gains, loses } = preview;
  if (gains.people > 0 || gains.link) {
    const who =
      gains.people > 0 && gains.link
        ? t('move.whoBoth', { people: peopleWords(gains.people, t) })
        : gains.people > 0
          ? peopleWords(gains.people, t)
          : t('move.whoLink');
    const to = preview.to === null ? null : t('move.named', { name: preview.to || t('folder.untitled') });
    body.push(to !== null ? t('move.gainsInto', { to, who }) : t('move.gains', { who }));
    if (to !== null) body.push(t(kind === 'artifact' ? 'move.inheritArtifact' : 'move.inheritFolder', { to }));
  }
  if (loses.people > 0 || loses.link) {
    const from = preview.from === null ? t('move.leaving') : t('move.named', { name: preview.from || t('folder.untitled') });
    body.push(
      loses.people > 0 && loses.link
        ? t('move.losesBoth', { people: peopleWords(loses.people, t), from })
        : loses.people > 0
          ? t('move.losesPeople', { people: peopleWords(loses.people, t), from })
          : t('move.losesLink', { from }),
    );
    body.push(t('move.keeps'));
  }
  if (body.length === (stale ? 1 : 0)) body.push(t('move.changes'));
  return { title: t('move.confirmTitle', { what }), body, confirm: t(kind === 'artifact' ? 'move.confirmArtifact' : 'move.confirmFolder') };
}

/**
 * The Collections tab as logic, with no DOM: a collection's artifacts grouped by section, the changes the page makes to
 * them (moving, hiding, sections) as the request bodies the daemon's `collections.items` and `collections.update` take,
 * which sites a collection can be shared to and how its card stands on each, the account's share places, and the words
 * for why an artifact is left out of a shared copy. It runs under `node --test`.
 */
import {
  accessStanding,
  LOCAL_SITE,
  roleStanding,
  type CollectionEnded,
  type CollectionItemView,
  type CollectionShare,
  type CollectionShareFacts,
  type CollectionShareProgress,
  type CollectionShareView,
  type CollectionView,
  type GeneralAccess,
  type OptionStanding,
  type ShareRequest,
  type ShareRole,
  type ShareView,
  type SitesView,
  type SiteView,
} from '@openartifactsai/protocol';
import type { Key, Translate } from '../i18n.ts';

/** One artifact of a collection as `collections.items` takes it in a whole list. */
export interface ItemInput {
  artifact: string;
  section?: string;
  hidden?: boolean;
}

/** What the grouping and moving below need of an item. */
export type Placed = Pick<CollectionItemView, 'artifact' | 'section' | 'hidden'>;

/** The artifacts of one section, in order; `section` null: before the first section ("No section"). */
export interface SectionGroup<T> {
  section: string | null;
  items: T[];
}

/** The section an item is shown under: its own when the collection has it, else none (the daemon's rule). */
const sectionOf = (item: Placed, sections: readonly string[]): string | null => (item.section !== undefined && sections.includes(item.section) ? item.section : null);

/**
 * The items grouped as the page shows them: those with no section first, then each section in the collection's order
 * (a section with no items too). Inside a group, the order of the list.
 */
export function groupBySection<T extends Placed>(items: readonly T[], sections: readonly string[] = []): SectionGroup<T>[] {
  const groups: SectionGroup<T>[] = [{ section: null, items: [] }, ...sections.map((section) => ({ section, items: [] as T[] }))];
  for (const item of items) groups.find((group) => group.section === sectionOf(item, sections))!.items.push(item);
  return groups;
}

/** The items in the order the page shows them (by group), each with the section it is shown under. */
export function inShownOrder<T extends Placed>(items: readonly T[], sections: readonly string[] = []): T[] {
  return groupBySection(items, sections).flatMap((group) =>
    group.items.map((item) => {
      const { section: _section, ...rest } = item;
      return (group.section === null ? rest : { ...rest, section: group.section }) as T;
    }),
  );
}

/** The whole list as `collections.items` takes it (`{ id, items }`): artifact, section and hidden only, in shown order. */
export function itemsBody(items: readonly Placed[], sections: readonly string[] = []): ItemInput[] {
  return inShownOrder(items, sections).map((item) => ({
    artifact: item.artifact,
    ...(item.section !== undefined ? { section: item.section } : {}),
    ...(item.hidden ? { hidden: true } : {}),
  }));
}

/**
 * Moves an artifact to `index` in the group of `section` (null: no section), counted without it; the list comes back
 * in shown order. An index past the end puts it last. Unknown artifact or section: the list as it was (shown order).
 */
export function moveItem<T extends Placed>(items: readonly T[], sections: readonly string[], artifact: string, section: string | null, index: number): T[] {
  const moving = items.find((item) => item.artifact === artifact);
  if (!moving || (section !== null && !sections.includes(section))) return inShownOrder(items, sections);
  const groups = groupBySection(
    items.filter((item) => item.artifact !== artifact),
    sections,
  );
  const { section: _old, ...rest } = moving;
  const moved = (section === null ? rest : { ...rest, section }) as T;
  const group = groups.find((g) => g.section === section)!;
  group.items.splice(Math.max(0, Math.min(index, group.items.length)), 0, moved);
  return inShownOrder(
    groups.flatMap((g) => g.items),
    sections,
  );
}

/** Where an artifact is in the shown order: its group's section and its index there; null when it is not in the list. */
export function placeOf(items: readonly Placed[], sections: readonly string[], artifact: string): { section: string | null; index: number } | null {
  for (const group of groupBySection(items, sections)) {
    const index = group.items.findIndex((item) => item.artifact === artifact);
    if (index >= 0) return { section: group.section, index };
  }
  return null;
}

/**
 * Moves an artifact one place up or down (Move up / Move down, the keyboard's way to reorder): inside its group, or past
 * the group's edge into the end of the group before it (up) or the start of the group after it (down), empty sections
 * included. Null when it cannot move (first of all, last of all, or not in the list).
 */
export function moveStep<T extends Placed>(items: readonly T[], sections: readonly string[], artifact: string, step: -1 | 1): T[] | null {
  const at = placeOf(items, sections, artifact);
  if (!at) return null;
  const groups = groupBySection(items, sections);
  const g = groups.findIndex((group) => group.section === at.section);
  const size = groups[g]!.items.length;
  if (step === -1 && at.index > 0) return moveItem(items, sections, artifact, at.section, at.index - 1);
  if (step === 1 && at.index < size - 1) return moveItem(items, sections, artifact, at.section, at.index + 1);
  const next = groups[g + step];
  if (!next) return null;
  return moveItem(items, sections, artifact, next.section, step === -1 ? next.items.length : 0);
}

/** Whether Move up and Move down can do anything for an artifact. */
export function canStep(items: readonly Placed[], sections: readonly string[], artifact: string): { up: boolean; down: boolean } {
  return { up: moveStep(items, sections, artifact, -1) !== null, down: moveStep(items, sections, artifact, 1) !== null };
}

/** An artifact hidden from shared copies, or shown in them again (its place kept). */
export function setHidden<T extends Placed>(items: readonly T[], artifact: string, hidden: boolean): T[] {
  return items.map((item) => {
    if (item.artifact !== artifact) return item;
    const { hidden: _hidden, ...rest } = item;
    return (hidden ? { ...rest, hidden: true } : rest) as T;
  });
}

/** An artifact moved to the end of a section (null: no section). */
export function toSection<T extends Placed>(items: readonly T[], sections: readonly string[], artifact: string, section: string | null): T[] {
  const group = groupBySection(items, sections).find((g) => g.section === section);
  return moveItem(items, sections, artifact, section, group?.items.length ?? 0);
}

/** A section name as the daemon keeps it (no control characters, trimmed, at most 200 characters). */
export const cleanSection = (name: string): string =>
  name
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, 200)
    .trim();

/** Why a section name cannot be used: empty, or one the collection has already. Null when it can. */
export function sectionProblem(name: string, sections: readonly string[], except: string | null = null): 'empty' | 'taken' | null {
  const clean = cleanSection(name);
  if (!clean) return 'empty';
  if (sections.some((s) => s === clean && s !== except)) return 'taken';
  return null;
}

/** The sections with one moved a place up or down; null when it cannot move. */
export function moveSection(sections: readonly string[], name: string, step: -1 | 1): string[] | null {
  const at = sections.indexOf(name);
  const to = at + step;
  if (at < 0 || to < 0 || to >= sections.length) return null;
  const next = [...sections];
  next.splice(at, 1);
  next.splice(to, 0, name);
  return next;
}

/**
 * Renaming a section, in two calls the daemon takes: the sections with the new name in the old one's place
 * (`collections.update`, which moves the old section's items to no section), then the whole list with those items in
 * the new section again (`collections.items`).
 */
export function renameSection<T extends Placed>(items: readonly T[], sections: readonly string[], from: string, to: string): { sections: string[]; items: T[] } {
  const name = cleanSection(to);
  const nextSections = sections.map((s) => (s === from ? name : s));
  const nextItems = items.map((item) => (item.section === from ? ({ ...item, section: name } as T) : item));
  return { sections: nextSections, items: inShownOrder(nextItems, nextSections) };
}

/** A section removed: its items go to no section (as the daemon does), keeping their order. */
export function removeSection<T extends Placed>(items: readonly T[], sections: readonly string[], name: string): { sections: string[]; items: T[] } {
  const nextSections = sections.filter((s) => s !== name);
  const nextItems = items.map((item) => {
    if (item.section !== name) return item;
    const { section: _section, ...rest } = item;
    return rest as T;
  });
  return { sections: nextSections, items: nextItems };
}

// ---- the library's view of collections ----------------------------------------------------------------------------

/** For each artifact, the collections it is in (id and title), from one `collections` answer. */
export function collectionsByArtifact(list: readonly Pick<CollectionView, 'id' | 'title' | 'items'>[]): Map<string, { id: string; title: string }[]> {
  const out = new Map<string, { id: string; title: string }[]>();
  for (const collection of list) {
    for (const item of collection.items) {
      const held = out.get(item.artifact) ?? [];
      if (!held.some((c) => c.id === collection.id)) held.push({ id: collection.id, title: collection.title });
      out.set(item.artifact, held);
    }
  }
  return out;
}

/**
 * The artifact whose picture stands for a collection: its cover, else the first of its artifacts that is there and not
 * hidden (a shared copy never shows a hidden one), else the first that is there.
 */
export function coverOf(collection: Pick<CollectionView, 'cover' | 'items' | 'sections'>): string | null {
  if (collection.cover && collection.items.some((item) => item.artifact === collection.cover && item.summary)) return collection.cover;
  const shown = inShownOrder(collection.items, collection.sections).filter((item) => item.summary);
  return (shown.find((item) => !item.hidden) ?? shown[0])?.artifact ?? null;
}

/** The sites a collection is shared on now, by id, in the order of its record. */
export const sharedSites = (collection: Pick<CollectionView, 'shares'>): string[] => Object.keys(collection.shares ?? {});

// ---- sharing ----------------------------------------------------------------------------------------------------------

/** Whether a site offers collections at all, by either way it shares. */
export const offersCollections = (site: Pick<SiteView, 'caps'>): boolean => !!(site.caps.snapshot?.collections || site.caps.live?.collections);

/** One sharing card of a collection page. */
export interface CollectionSiteCard {
  site: SiteView;
  /**
   * The site offers collections only for live artifacts, and the collection is not shared there: the card asks the
   * daemon (`collections.share.facts`) whether it shares collections there yet, and says "not offered yet" if not.
   */
  ask: boolean;
}

/**
 * The sites a collection's sharing cards are for, in the sites' fixed order (the official site, then the added ones;
 * this network does not share collections): each site turned on that offers collections, and any site the collection
 * is shared on or whose share ended, whatever it offers now.
 */
export function collectionSiteCards(view: Pick<SitesView, 'sites'>, collection: Pick<CollectionView, 'shares' | 'ended'>): CollectionSiteCard[] {
  const kept = new Set([...Object.keys(collection.shares ?? {}), ...Object.keys(collection.ended ?? {})]);
  return view.sites
    .filter((site) => site.id !== LOCAL_SITE)
    .filter((site) => kept.has(site.id) || (site.enabled && site.state !== 'unsupported' && offersCollections(site)))
    .map((site) => ({ site, ask: !site.caps.snapshot?.collections && !kept.has(site.id) }));
}

/** Where one member stands on one site, for the counts and lists of a card. */
export interface LeftOut {
  artifact: string;
  title: string;
  code: string;
  message: string;
}

/** How a collection's card on one site stands. */
export type ShareCardState =
  | { kind: 'off' }
  | { kind: 'ended'; ended: CollectionEnded }
  | { kind: 'working'; progress: CollectionShareProgress; share: CollectionShare | null }
  | {
      kind: 'on';
      share: CollectionShare;
      /** Artifacts that are on the site as members, and how many the collection holds. */
      on: number;
      total: number;
      leftOut: LeftOut[];
      /** Added here since the last send: an update sends them. */
      waiting: number;
      /** Something here is not on the site yet (members added or changed, the list changed). */
      behind: boolean;
      /**
       * What is behind, when the daemon says (`CollectionSiteShare.behindBy`): the list, and how many artifacts have a
       * revision here newer than the one people see. `null`: the daemon does not say.
       */
      behindBy: { list: boolean; members: number } | null;
      /** The last send ended with a failure (some artifacts left out, or the list not sent). */
      failed: CollectionShareProgress | null;
    };

/**
 * A card's state from the daemon's `collections.share.status` (or a share route's answer): a send under way, shared
 * (with its counts, what is left out and whether an update would send anything), ended by the site, or not shared.
 * `behind` is the daemon's (`CollectionSiteShare.behind`); from a daemon that does not say it, a member waiting or changed,
 * or the collection changed here after the list was last sent (its `updatedAt` past the share's `updated_at`).
 */
export function shareCardState(answer: Pick<CollectionShareView, 'collection' | 'progress'>, site: string): ShareCardState {
  const { collection } = answer;
  const progress = answer.progress?.[site] ?? null;
  const share = collection.shares?.[site] ?? null;
  if (progress && (progress.phase === 'uploading' || progress.phase === 'listing')) return { kind: 'working', progress, share };
  if (!share) {
    const ended = collection.ended?.[site];
    return ended ? { kind: 'ended', ended } : { kind: 'off' };
  }
  let on = 0;
  let waiting = 0;
  let changed = false;
  const leftOut: LeftOut[] = [];
  for (const item of collection.items) {
    const state = item.shared?.[site];
    const title = item.summary?.title ?? item.artifact;
    if (!state) continue;
    if (state.state === 'on') {
      on++;
      if (state.behind) changed = true;
    } else if (state.state === 'waiting') waiting++;
    else leftOut.push({ artifact: item.artifact, title, code: state.reason?.code ?? '', message: state.reason?.message ?? '' });
  }
  const said = (share as { behind?: unknown }).behind;
  const by = (share as { behindBy?: { list?: unknown; members?: unknown } }).behindBy;
  const behind = typeof said === 'boolean' ? said : waiting > 0 || changed || Date.parse(collection.updatedAt) > Date.parse(share.updated_at);
  return {
    kind: 'on',
    share,
    on,
    total: collection.items.length,
    leftOut,
    waiting,
    behind,
    behindBy: behind && by && typeof by === 'object' ? { list: by.list === true, members: Array.isArray(by.members) ? by.members.length : 0 } : null,
    failed: progress?.phase === 'failed' ? progress : null,
  };
}

/** What is behind, in words ("the list and 2 artifacts"); '' when the daemon does not say or it is nothing. */
export function behindText(t: Translate, by: { list: boolean; members: number } | null): string {
  if (!by) return '';
  const parts = [by.list ? t('col.share.behindList') : '', by.members === 1 ? t('col.share.behindOne') : by.members > 1 ? t('col.share.behindMany', { count: String(by.members) }) : ''].filter(Boolean);
  return parts.length ? t('col.share.behindWhat', { what: parts.join(t('col.share.and')) }) : '';
}

// ---- a live collection's sharing ----------------------------------------------------------------------------------------

/** How an option of a live collection's sharing stands on a site: offered, or why not (`upgrade`, `upcoming`, `unavailable`). */
export interface LiveChoice<T extends string> {
  value: T;
  standing: OptionStanding;
}

/** The general access a live collection on the site can have, each with its standing; those the site never names left out. */
export function liveAccessChoices(site: Pick<SiteView, 'caps'>): LiveChoice<GeneralAccess>[] {
  return (['restricted', 'link', 'public'] as const)
    .map((value) => ({ value, standing: accessStanding(site.caps, 'live', value) }))
    .filter((choice) => choice.standing === 'available' || choice.standing === 'upgrade' || choice.standing === 'upcoming');
}

/** The roles a live collection's link can give on the site, each with its standing; those the site never names left out. */
export function liveRoleChoices(site: Pick<SiteView, 'caps'>): LiveChoice<ShareRole>[] {
  return (['viewer', 'commenter', 'editor'] as const)
    .map((value) => ({ value, standing: roleStanding(site.caps, 'live', value) }))
    .filter((choice) => choice.standing === 'available' || choice.standing === 'upgrade' || choice.standing === 'upcoming');
}

/** The words for a general access: `link` reads "Anyone signed in with the link" where a link works only for people signed in. */
export function accessKey(access: GeneralAccess, site: Pick<SiteView, 'caps'>): Key {
  if (access === 'restricted') return 'col.access.restricted';
  if (access === 'public') return 'col.access.public';
  return site.caps.live?.guests === false ? 'col.access.linkSignedIn' : 'col.access.link';
}

/** A choice's label with why it cannot be picked: "· Paid feature · Upgrade", "· Coming soon". */
export function choiceLabel(t: Translate, label: string, standing: OptionStanding): string {
  if (standing === 'upgrade') return `${label} · ${t('col.lock.upgrade')}`;
  if (standing === 'upcoming') return `${label} · ${t('col.lock.upcoming')}`;
  return label;
}

/** The role the collection's link gives now: the highest whose link is on; `viewer` when none says. */
export function linkRoleOf(sharing: Pick<ShareView, 'links'> | null | undefined): ShareRole {
  for (const role of ['editor', 'commenter', 'viewer'] as const) if (sharing?.links?.[role]?.on) return role;
  return 'viewer';
}

/** The sharing change that makes the link give `role`: its link on, the other roles' links the site offers off. */
export function linkRoleChange(site: Pick<SiteView, 'caps'>, role: ShareRole): Pick<ShareRequest, 'links'> {
  const offered = site.caps.live?.roles ?? [];
  const links: Partial<Record<ShareRole, boolean>> = { [role]: true };
  for (const other of offered) if (other !== role) links[other] = false;
  return { links };
}

/** Whether the site lets a live collection be shared with people by email address (`SyncCaps.people`). */
export const sharesByEmail = (site: Pick<SiteView, 'caps'>): boolean => !!site.caps.live?.people?.includes('email');

const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

/** Email addresses typed into the people field (split at commas, semicolons and spaces), and what is not one. */
export function parseEmails(text: string): { emails: string[]; invalid: string[] } {
  const emails: string[] = [];
  const invalid: string[] = [];
  for (const entry of text.split(/[\s,;]+/).map((part) => part.trim()).filter(Boolean)) {
    if (EMAIL.test(entry)) {
      const email = entry.toLowerCase();
      if (!emails.includes(email)) emails.push(email);
    } else invalid.push(entry);
  }
  return { emails, invalid };
}

/** A failure of a send in the page's words: its title, and why (the page's sentence for a known code, else the daemon's). */
export function failureLines(t: Translate, progress: Pick<CollectionShareProgress, 'failures' | 'error' | 'code'> | null, titleOf: (id: string) => string): Array<{ artifact: string; text: string }> {
  if (!progress) return [];
  const failures = Array.isArray(progress.failures) ? progress.failures : [];
  if (failures.length) return failures.map((failure) => ({ artifact: failure.artifact, text: `${failure.title ?? titleOf(failure.artifact)} — ${leftOutReason(t, failure.code ?? '', failure.message)}` }));
  return progress.error ? [{ artifact: '', text: progress.error }] : [];
}

/** The account's share places a send would use, from the facts: whether it fits, and how many would be left after. */
export function placesOf(facts: Pick<CollectionShareFacts, 'places'>): { needed: number; left: number | null; fits: boolean; after: number | null } {
  const { needed, left } = facts.places;
  if (left === null) return { needed, left, fits: true, after: null };
  return { needed, left, fits: needed <= left, after: Math.max(0, left - needed) };
}

/** The bytes the uploads of a share send, all together. */
export const uploadBytes = (facts: Pick<CollectionShareFacts, 'uploads'>): number => facts.uploads.reduce((sum, upload) => sum + (Number.isFinite(upload.bytes) ? upload.bytes : 0), 0);

/** A size in the page's language: bytes, KB, MB or GB, one decimal under ten. */
export function sizeText(bytes: number, lang: string): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  let format: Intl.NumberFormat;
  try {
    format = new Intl.NumberFormat(lang, { maximumFractionDigits: unit === 0 || value >= 10 ? 0 : 1 });
  } catch {
    format = new Intl.NumberFormat('en', { maximumFractionDigits: unit === 0 || value >= 10 ? 0 : 1 });
  }
  return `${format.format(value)} ${units[unit]}`;
}

/** The page's words for why an artifact is left out of a shared copy, by the daemon's code. */
const REASONS: Record<string, Key> = {
  hidden: 'col.reason.hidden',
  quota_exceeded: 'col.reason.quota',
  upgrade_required: 'col.reason.upgrade',
  missing: 'col.reason.missing',
  conflict: 'col.reason.conflict',
  unsupported_type: 'col.reason.unsupportedType',
  unsupported: 'col.reason.unsupported',
  too_large: 'col.reason.tooLarge',
  viewer_too_new: 'col.reason.viewerTooNew',
  connect_failed: 'col.reason.connectFailed',
};

/** Why an artifact is left out, in the page's words; the daemon's own sentence for a code the page has no words for. */
export function leftOutReason(t: Translate, code: string, message: string): string {
  const key = REASONS[code];
  return key ? t(key) : message || code;
}

/** "1 artifact", "3 artifacts". */
export const countText = (t: Translate, count: number): string => (count === 1 ? t('col.count.one') : t('col.count.many', { count: String(count) }));

/**
 * The words under a new item when the collection is shared: it goes up at the next update, or in a moment where the
 * share updates by itself (`auto`: the daemon sends a person's change after a short delay). Empty when shared nowhere.
 */
export function addedNote(t: Translate, sites: readonly string[], label: (site: string) => string, auto: (site: string) => boolean = () => false): string {
  if (!sites.length) return '';
  const soon = sites.filter(auto);
  const later = sites.filter((site) => !auto(site));
  return [
    soon.length ? t('col.addedNoteSoon', { sites: soon.map(label).join(t('col.listSep')) }) : '',
    later.length ? t('col.addedNote', { sites: later.map(label).join(t('col.listSep')) }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

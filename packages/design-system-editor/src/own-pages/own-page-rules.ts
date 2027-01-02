/**
 * A design system's own pages: the HTML files the project publishes, and the
 * components that are written as pages. Each one gets a section of the page.
 */

import { fileRole, type ComponentInfo } from '@openartifactsai/design-system-core';

/** How tall a page is shown when it says nothing about it. */
export const OWN_PAGE_HEIGHT = 440;

/** How far into a page its card comment is looked for. */
const HEAD_CHARS = 2048;

/** A page found in the project, before it is read. */
export interface OwnPageEntry {
  /** Project path of its HTML. */
  path: string;
  /** The component it is, for a component written as a page. */
  component?: ComponentInfo;
}

/** A page with what its sidebar row and section show. */
export interface OwnPage extends OwnPageEntry {
  title: string;
  /** The group written in the page, or the folder a plain page sits in. */
  group?: string;
  subtitle?: string;
  width?: number;
  height: number;
  /** Null when the page could not be read; undefined while it is being read. */
  html: string | null | undefined;
}

export type OwnPageSection = `own:${string}`;

export const ownPageSection = (path: string): OwnPageSection => `own:${path}`;

/** The path of an own page's section, or null for any other section. */
export const sectionPagePath = (section: string): string | null => (section.startsWith('own:') ? section.slice(4) : null);

const ONLY_A_COMMENT = /^\s*<!--[^>]*>\s*$/;

/** The pages among a project's files and components. */
export function findOwnPages(files: ReadonlyMap<string, string>, components: readonly ComponentInfo[]): OwnPageEntry[] {
  const entries: OwnPageEntry[] = [];
  for (const path of files.keys()) {
    if (!/\.html?$/i.test(path) || path === 'index.html') continue;
    const role = fileRole(path);
    if (role === 'asset' || role === 'component-preview' || role === 'archived') continue;
    entries.push({ path });
  }
  for (const component of components) {
    if (!component.page) continue;
    const path = `components/${component.name}/preview.html`;
    const preview = files.get(path);
    if (preview && !ONLY_A_COMMENT.test(preview)) entries.push({ path, component });
  }
  return entries;
}

/** The components that stay under Components: those without a page of their own. */
export function unpagedComponents(components: readonly ComponentInfo[], pages: readonly OwnPageEntry[]): ComponentInfo[] {
  const paged = new Set(pages.map((page) => page.component?.name));
  return components.filter((component) => !paged.has(component.name));
}

/** Components is left out when every component has a page of its own; a system with none keeps it. */
export function listsComponents(components: readonly ComponentInfo[], pages: readonly OwnPageEntry[]): boolean {
  return !components.length || unpagedComponents(components, pages).length > 0;
}

function titled(name: string): string {
  const words = name.replace(/[-_]+/g, ' ').split(/(?<=[a-z])(?=[A-Z])/).join(' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A title made from a page's path: its file name without extensions, or its folder's name for an index or a preview. */
export function titleFromPath(path: string): string {
  const parts = path.split('/');
  const filename = parts.pop() ?? '';
  const useFolder = ['index.html', 'index.htm', 'preview.html', 'preview.htm'].includes(filename.toLowerCase());
  const label = useFolder ? parts.pop() ?? filename : filename;
  return titled(label.replace(/(\.[a-z]+)+$/i, ''));
}

/** What a page's card comment says about how to show it. */
export interface OwnPageCard {
  name?: string;
  group?: string;
  subtitle?: string;
  width?: number;
  height?: number;
}

function cardText(value: string, limit: number): string {
  const line = value.replace(/[\t\r\n]+/g, ' ').trim();
  return [...line].slice(0, limit).join('').trimEnd();
}

export function readOwnPageCard(html: string): OwnPageCard {
  // Only a comment written on one line counts.
  const comment = /<!--[^\S\r\n]*@dsCard\b.*?-->/.exec(html.slice(0, HEAD_CHARS))?.[0];
  if (!comment) return {};
  const card: OwnPageCard = {};
  const name = /\sname\s*=\s*"([^"]*)"/.exec(comment)?.[1]?.trim();
  if (name) card.name = name;
  const viewport = /\sviewport\s*=\s*"([1-9]\d{2,3})x(\d{2,4})"/.exec(comment);
  if (viewport) {
    card.width = Number(viewport[1]);
    card.height = Number(viewport[2]);
  }
  // A page may omit its dimensions; the component marker's fallback height would override the viewport.
  for (const match of comment.slice(0, -3).matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|([^\s"'<>]+))/g)) {
    const key = match[1]!.toLowerCase();
    const value = match[2] ?? match[3]!;
    if (key === 'group' || key === 'subtitle') {
      const label = cardText(value, key === 'group' ? 64 : 120);
      if (label && (key !== 'group' || !/[<>"]/.test(label))) card[key] = label;
    } else if ((key === 'width' || key === 'height') && value && Number.isFinite(Number(value))) {
      const minimum = key === 'width' ? 240 : 40;
      card[key] = Math.min(4000, Math.max(minimum, Math.round(Number(value))));
    }
  }
  return card;
}

// A tall sample at a phone or tablet viewport size keeps the author's layout.
const phoneHeights = new Set([736, 780, 812, 844, 852, 874, 896, 915, 926, 932, 956]);
const tabletHeights = new Set([1112, 1133, 1180, 1194, 1366]);

function showcaseWidth(component: ComponentInfo, card: OwnPageCard): number | undefined {
  if (component.marker?.width) return component.marker.width;
  const height = card.height ?? 0;
  if (height < 700 || phoneHeights.has(height) || tabletHeights.has(height)) return;
  if (['component', 'components'].includes(card.group?.toLowerCase() ?? '')) return;
  const words = component.name.split(/(?<=[a-z0-9])(?=[A-Z])/).join(' ');
  const label = [words, component.name, card.subtitle, card.group].join(' ').toLowerCase();
  if (/(?:^|[^a-z])(?:ios|phone)/.test(label)) return;
  const devices = ['android', 'ipad', 'iphone', 'mobile', 'smartphone', 'tablet'];
  return devices.some((device) => label.includes(device)) ? undefined : 1280;
}

export function describeOwnPage(entry: OwnPageEntry, html: string | null | undefined): OwnPage {
  const card = html ? readOwnPageCard(html) : {};
  const { component, path } = entry;
  const folder = !component && path.includes('/') ? titled(path.slice(0, path.indexOf('/'))) : undefined;
  const group = card.group ?? component?.group ?? folder;
  const width = card.width ?? (component && showcaseWidth(component, card));
  const subtitle = card.subtitle ?? component?.marker?.subtitle;
  return {
    ...entry,
    title: card.name ?? (component ? titled(component.name) : titleFromPath(path)),
    ...(group ? { group } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(width ? { width } : {}),
    height: card.height ?? OWN_PAGE_HEIGHT,
    html,
  };
}

const inOrder = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/** Pages with no group first, then by group, then by path. */
export function sortOwnPages(pages: readonly OwnPage[]): OwnPage[] {
  return [...pages].sort((a, b) => inOrder(a.group ?? '', b.group ?? '') || inOrder(a.path, b.path));
}

/**
 * Changes whenever a script, style or other file a page can pull in is
 * rewritten; the frames are keyed on it.
 */
export function pageAssetsStamp(listing: Readonly<Record<string, { hash: string }>>): string {
  return Object.keys(listing)
    // Saving rewrites the index and the manifest, whatever was changed.
    .filter((path) => !/\.(mdx?|html?)$/i.test(path) && path !== 'design-system.json' && path !== 'manifest.json')
    .sort()
    .map((path) => `${path}:${listing[path]!.hash}`)
    .join('\n');
}

/** At most this many pages are read at once. */
const READS = 6;
/** While a batch is still being read, what has arrived is shown this often. */
export const OWN_PAGE_PUBLISH_MS = 2000;
/** The first try at a page gives up after this, so its section can say it did not load. */
export const OWN_PAGE_TIMEOUT_MS = 18_000;
/** A changed page is read again after this, when writes that follow have landed. */
export const OWN_PAGE_REREAD_MS = 600;
/** How long after each failed try the pages still missing are read again. */
export const OWN_PAGE_RETRY_MS = [4000, 12_000, 36_000];

/** What was read of one page. */
export interface OwnPageRead {
  /** The content version read; empty when no read has succeeded. */
  version: string;
  html: string | null;
}

export interface WantedPage {
  path: string;
  version: string;
}

export interface OwnPageBatch {
  wanted: readonly WantedPage[];
  /** What was read before. */
  have: Readonly<Record<string, OwnPageRead>>;
  read: (path: string) => Promise<string>;
  publish: (reads: Record<string, OwnPageRead>) => void;
  signal: AbortSignal;
  /** Milliseconds a read may take; none when left out. */
  timeout?: number;
}

function within<T>(work: Promise<T>, timeout: number | undefined): Promise<T> {
  if (timeout === undefined) return work;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), timeout);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Reads the wanted pages that changed. Resolves to whether every one of them arrived. */
export async function readPageBatch({ wanted, have, read, publish, signal, timeout }: OwnPageBatch): Promise<boolean> {
  // The readers draw from one iterator, so each page is taken once.
  const changed = wanted.filter((page) => have[page.path]?.version !== page.version).values();
  const fresh = new Map<string, OwnPageRead>();
  let missed = 0;
  const hand = (): void => {
    if (signal.aborted || !fresh.size) return;
    publish(Object.fromEntries(fresh));
    fresh.clear();
  };
  const reader = async (): Promise<void> => {
    for (const { path, version } of changed) {
      if (signal.aborted) return;
      await within(read(path), timeout).then(
        (html) => fresh.set(path, { version, html }),
        () => {
          missed += 1;
          // A page that was read before stays as it was.
          if (have[path]?.html == null) fresh.set(path, { version: '', html: null });
        },
      );
    }
  };
  const showing = setInterval(hand, OWN_PAGE_PUBLISH_MS);
  try {
    await Promise.all(Array.from({ length: READS }, reader));
  } finally {
    clearInterval(showing);
  }
  hand();
  return missed === 0;
}

function pause(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    signal.addEventListener('abort', done);
  });
}

/** Runs a pass after `first` milliseconds, then again after each retry delay until one gets every page. */
export async function readUntilAllArrive(pass: (timeout: number | undefined) => Promise<boolean>, first: number, signal: AbortSignal): Promise<void> {
  for (const [round, delay] of [first, ...OWN_PAGE_RETRY_MS].entries()) {
    await pause(delay, signal);
    if (signal.aborted || (await pass(round === 0 ? OWN_PAGE_TIMEOUT_MS : undefined))) return;
  }
}

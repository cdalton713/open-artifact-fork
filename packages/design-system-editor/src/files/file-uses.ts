/** What on the page rests on a file, so that deleting it can be weighed first. */

import { fileRole } from '@openartifactsai/design-system-core';
import type { FilesState } from '../sync/files.ts';
import type { SectionId } from '../app/view.ts';
import type { OwnPageSection } from '../own-pages/own-page-rules.ts';

export interface ListedSection {
  id: SectionId | OwnPageSection;
  label: string;
}

const isTokenSection = (id: ListedSection['id']): boolean =>
  id === 'colors' || id === 'typography' || id === 'spacing' || id === 'radius' || id === 'shadow' || id.startsWith('family:');

/** Which of the listed sections show what `path` holds. A file with a page of its own shows there only. */
function showing(path: string, listed: readonly ListedSection[]): (id: ListedSection['id']) => boolean {
  const own = listed.find((section) => section.id === `own:${path}`);
  if (own) return (id) => id === own.id;
  switch (fileRole(path)) {
    case 'tokens': return isTokenSection;
    case 'readme':
    case 'section': return (id) => id === 'overview';
    case 'font': return (id) => id === 'typography';
    case 'asset': return (id) => id === 'assets';
    case 'bundle':
    case 'bundle-css':
    case 'types':
    case 'library':
    case 'component-preview':
    case 'component-readme':
    case 'component-types': {
      const home: SectionId = path.startsWith('components/Cover/') ? 'overview' : 'components';
      return (id) => id === home;
    }
    default: return () => false;
  }
}

export function fileSection(path: string, listed: readonly ListedSection[]): ListedSection | undefined {
  const displays = showing(path, listed);
  return listed.find((section) => displays(section.id));
}

export type DeletionUses =
  | { kind: 'none' }
  | { kind: 'one'; label: string }
  | { kind: 'many'; labels: string[] }
  /** Several files, or a folder, of which the page shows something. */
  | { kind: 'some' };

/** `listed` holds the sections with something in them, in the sidebar's order. */
export function deletionUses(paths: readonly string[], listed: readonly ListedSection[], several: boolean): DeletionUses {
  const matches = paths.map((path) => showing(path, listed));
  const labels = listed.filter((section) => matches.some((match) => match(section.id))).map((section) => section.label);
  const [first] = labels;
  if (first === undefined) return { kind: 'none' };
  if (several) return { kind: 'some' };
  return labels.length === 1 ? { kind: 'one', label: first } : { kind: 'many', labels };
}

/** The guide stays until setup is over; other files can already be removed. */
export function heldDuringSetup(path: string): boolean {
  return fileRole(path) === 'readme';
}

interface SetupRemoval {
  remove: string[];
  kept: string[];
}

/** Check both sources: the page can hear about a newer write before or after the listing returns. */
export function setupRemoval(
  paths: readonly string[],
  seen: FilesState['listing'],
  current: Pick<FilesState, 'listing' | 'preview' | 'readOnlyReason'>,
  onDisk: (path: string) => string | undefined,
): SetupRemoval | null {
  if (current.preview !== null || current.readOnlyReason !== 'off') return null;
  const index = 'design-system.json';
  const expected = seen[index]?.hash;
  if (!expected || expected !== current.listing[index]?.hash || expected !== onDisk(index)) return null;

  const plan: SetupRemoval = { remove: [], kept: [] };
  for (const path of paths) {
    const before = seen[path]?.hash;
    const live = onDisk(path);
    if (!before || !live) continue;
    if (live === before && current.listing[path]?.hash === before) plan.remove.push(path);
    else plan.kept.push(path);
  }
  return plan;
}

/**
 * The default design system new designs and decks start from on this computer: the one a library folder names
 * (`folders.ts`, inherited by the folders in it), else the person's own, kept in `<open-artifacts home>/design-systems.json`
 * (`{ version: 1, default }`). The local library has no site, so there is no third level.
 *
 * Only the choice is kept: whether it still applies (a design system, outside the trash) is read each time, so a
 * system that went to the trash stops being the default and is the default again if it is put back.
 */

import { ARTIFACT_ID, DESIGN_SYSTEM_TYPE, type ArtifactRecord, type DesignSystemDefault } from '@openartifactsai/protocol';
import type { FolderStore } from './folders.ts';
import { files, readJson, writeJson } from './paths.ts';
import type { ArtifactStore } from './store.ts';

/** The default design system that applies and where it comes from (a folder's names the folder that chose it). */
export interface DesignDefaultPick {
  record: ArtifactRecord;
  level: Exclude<DesignSystemDefault, 'site'>;
  from?: string;
}

/** The person's own default design system on this computer, and the folders' through {@link FolderStore}. */
export class DesignDefaults {
  private readonly store: ArtifactStore;
  private readonly folders: FolderStore;
  private readonly file: string;

  constructor(store: ArtifactStore, folders: FolderStore, file: string = files.designSystems()) {
    this.store = store;
    this.folders = folders;
    this.file = file;
  }

  /** The id the person chose (whether it still applies or not), or `null`. */
  chosen(): string | null {
    const id = readJson<{ default?: unknown } | null>(this.file, null)?.default;
    return typeof id === 'string' && ARTIFACT_ID.test(id) ? id : null;
  }

  /** Makes a design system the person's default, or (`null`) forgets it. */
  choose(id: string | null): void {
    writeJson(this.file, { version: 1, default: id });
  }

  /** The person's own default while it applies: a design system outside the trash. */
  personal(): ArtifactRecord | null {
    const record = this.store.get(this.chosen());
    return record && record.type === DESIGN_SYSTEM_TYPE ? record : null;
  }

  /** The default for a new artifact filed in `folderId` (`null`: the top level): the folder's, else the person's own. */
  for(folderId: string | null | undefined): DesignDefaultPick | null {
    const folder = this.folders.designSystemOf(folderId);
    if (folder) return { record: folder.record, level: 'folder', from: folder.from };
    const mine = this.personal();
    return mine ? { record: mine, level: 'you' } : null;
  }
}

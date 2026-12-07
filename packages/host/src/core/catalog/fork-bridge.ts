/**
 * Fork only (`FORK.md`): takes out the fork's old site-wide library folders before upstream's own folders migrate.
 *
 * The fork's migration 1001 (`fork-library-folders`) made the table `folders` and the column `artifacts.folder_id`
 * (with the index `artifacts_folder`). Upstream's migration 14 (`library-folders`) makes the same names with another
 * shape, so it fails on a catalog that has 1001. On such a catalog (1001 recorded, 14 not), this drops what 1001 made and
 * its record, in one batch. Then migration 14 runs as on any catalog. The fork's folder data is not kept: the one live
 * catalog had no folders and no filed artifacts when the fork took upstream's folders.
 */

import type { SqlDriver } from './driver.ts';

/** The fork's retired migration. */
export const FORK_FOLDERS_VERSION = 1001;
/** Upstream's migration that needs the names back. */
const UPSTREAM_FOLDERS_VERSION = 14;

/** Drops the fork's folders when `applied` has 1001 and not 14; true when it did. Removes 1001 from `applied`. */
export async function dropForkFolders(driver: SqlDriver, applied: Set<number>): Promise<boolean> {
  if (!applied.has(FORK_FOLDERS_VERSION) || applied.has(UPSTREAM_FOLDERS_VERSION)) return false;
  await driver.batch([
    { sql: 'DROP INDEX IF EXISTS artifacts_folder' },
    { sql: 'ALTER TABLE artifacts DROP COLUMN folder_id' },
    { sql: 'DROP TABLE IF EXISTS folders' },
    { sql: 'DELETE FROM schema_migrations WHERE version = ?', params: [FORK_FOLDERS_VERSION] },
  ]);
  applied.delete(FORK_FOLDERS_VERSION);
  return true;
}

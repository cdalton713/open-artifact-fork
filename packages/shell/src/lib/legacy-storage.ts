/**
 * Imported first by every Shell page (the Shell, the home page, the library page): moves what a version from before
 * the rename kept in this origin's storage (`open-artifact.tab`, `open-artifact-ask-closed`, …) to the new keys,
 * before any module reads its own.
 */

import { adoptLegacyBrowserStorage } from '@openartifactsai/protocol/legacy-wire';

adoptLegacyBrowserStorage();

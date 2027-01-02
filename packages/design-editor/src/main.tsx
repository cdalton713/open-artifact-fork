/** Entry point of the Design editor page. */

// First: values kept under the names from before the rename move to their new keys before any module reads them.
import '@openartifactsai/runtime/legacy-storage';
import { prepareBrowser } from '@openartifactsai/dc';
import { loadWithTaskQueue } from './lib/render-tasks.ts';
import { loadLanguage } from './i18n/locale.ts';

// Some control descriptions are built as their modules load.
prepareBrowser();
await loadLanguage();
await loadWithTaskQueue(() => import('./render.tsx'));

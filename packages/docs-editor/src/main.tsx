/** Entry point of the Docs editor page. */

// First: values kept under the names from before the rename move to their new keys before any module reads them.
import '@openartifactsai/runtime/legacy-storage';
import { keepEmbedInput } from '@openartifactsai/runtime';
import { inCard } from './app/embedded.ts';
import { loadLanguage } from './i18n/locale.ts';
import './styles.css';

// A page that shows this doc may name the tab to open, before the doc has loaded.
if (inCard) keepEmbedInput();

const root = document.getElementById('root');
if (root === null) throw new Error('missing #root');

await loadLanguage();
const { render } = await import('./render.tsx');
render(root);

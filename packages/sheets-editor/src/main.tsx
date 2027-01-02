// First: values kept under the names from before the rename move to their new keys before any module reads them.
import '@openartifactsai/runtime/legacy-storage';
import { loadLanguage } from './i18n/locale.ts';
import './styles.css';

const app = document.getElementById('app');
if (app === null) throw new Error('missing #app');

// The language first: the modules that draw the page make some of their words as they load.
await loadLanguage();
const [{ connectSheetsHost }, { bootSheetsPage }] = await Promise.all([
  import('./host/sheets-host.ts'),
  import('./app/boot.ts'),
]);
const host = await connectSheetsHost();
await bootSheetsPage({ host, app });

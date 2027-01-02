/**
 * Entry point of a site's home page (the Node and Cloudflare hosts serve it with a `HomeBoot` inlined): the library
 * page on the site's Library API (components/SiteHome.tsx), or a site type's page (components/TypePage.tsx). The local
 * daemon's home page is the same library page on its own API (`library/main.tsx`).
 */

import '../lib/legacy-storage.ts';
import { injectStyles, PAGE_CSS } from '@openartifactsai/library-page';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster, TooltipProvider } from '@openartifactsai/ui';
import { keepSaidLanguage } from '../lib/host-language.ts';
import { locale } from '../lib/i18n.ts';
import { registerPwaServiceWorker } from '../lib/pwa.ts';
import { siteName, SiteHome, SITE_CSS, startSiteLibrary } from './components/SiteHome.tsx';
import { TypePage, TYPE_PAGE_CSS } from './components/TypePage.tsx';
import { homeBoot, startHost } from './host.ts';
import { TOKEN_CSS } from './library/tokens.ts';
// The account menu and the folder Share dialog are the Shell's, drawn with its kit.
import '../styles.css';

document.documentElement.lang = locale;
keepSaidLanguage();
registerPwaServiceWorker();
// The site's own name (its plugins' brand, else `OA_SITE_NAME`) in the tab's title.
if (siteName) document.title = siteName;

// Before the first render: an address that names a settings section or a folder opens on it.
if (!homeBoot.typePage) startSiteLibrary();

function App() {
  useEffect(() => startHost(), []);
  return homeBoot.cloud && homeBoot.typePage ? <TypePage detail={homeBoot.typePage} /> : <SiteHome />;
}

injectStyles('open-artifacts-site/page.css', TOKEN_CSS + PAGE_CSS + SITE_CSS + TYPE_PAGE_CSS);
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>
      <Toaster>
        <App />
      </Toaster>
    </TooltipProvider>
  </StrictMode>,
);

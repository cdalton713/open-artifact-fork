/**
 * A cloud host's home page: the person's artifacts (with the trash, their uploads, the site's types and, on a site
 * whose pages ask models, Models), or a site type's page. The local daemon's home page is the library page
 * (`library/`).
 */

import { TriangleAlert } from 'lucide-react';
import { useEffect } from 'react';
import { t } from '../lib/i18n.ts';
import { loadArtifacts, startEvents } from './actions.ts';
import { CloudLibrary, PurgeDialog, UploadButton } from './components/CloudHome.tsx';
import { FolderShareDialog } from './components/FolderShareDialog.tsx';
import { SiteLibrary, startSiteLibrary } from './components/SiteLibrary.tsx';
import { TypePage } from './components/SiteTypes.tsx';
import { Account } from '../components/Account.tsx';
import { SiteBrand, SiteHomeLinks } from '../components/SiteBrand.tsx';
import { homeBoot, startHost } from './host.ts';
import { useHome } from './store.ts';

/** The home page. */
export function App() {
  const error = useHome((state) => state.error);
  const cloud = homeBoot.cloud;
  const brandName = cloud?.site?.brand?.name;
  useEffect(() => {
    // The site's own name (its plugins' brand) in the tab's title too.
    if (brandName) document.title = brandName;
  }, [brandName]);
  useEffect(() => {
    void loadArtifacts();
    const stopHost = startHost();
    const stopEvents = startEvents();
    const stopLibrary = startSiteLibrary();
    return () => {
      stopHost();
      stopEvents();
      stopLibrary();
    };
  }, []);
  return (
    <div className="h-full overflow-auto bg-canvas text-fg">
      <div className="mx-auto max-w-[1040px] px-4 pb-12 pt-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="mb-1 mt-0 text-xl font-semibold">{cloud?.site?.brand ? <SiteBrand site={cloud.site} /> : t('homeTitle')}</h1>
            <p className="mb-5 mt-0 text-fg-muted">{t('homeSubCloud')}</p>
            {cloud ? <SiteHomeLinks site={cloud.site} /> : null}
          </div>
          {cloud ? (
            <div className="flex shrink-0 items-center gap-2">
              {cloud.user ? <UploadButton /> : null}
              <Account cloud={cloud} />
            </div>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="mb-3 flex items-center gap-1.5 text-xs text-danger">
            <TriangleAlert className="size-3.5" />
            {error}
          </p>
        ) : null}
        {cloud && homeBoot.typePage ? <TypePage detail={homeBoot.typePage} /> : cloud?.user ? <CloudLibrary /> : <SiteLibrary />}
      </div>
      {cloud ? <PurgeDialog /> : null}
      {cloud?.user ? <FolderShareDialog /> : null}
    </div>
  );
}

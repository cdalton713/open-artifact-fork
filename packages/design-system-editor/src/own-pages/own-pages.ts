/**
 * The system's own pages: their text, read as they appear and again when they
 * change, and where their links lead.
 */

import { toast } from '@openartifactsai/ui';
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { uiFormat } from '../i18n/locale.ts';
import { projectUrl } from '../colors/color.ts';
import { linkName, linkedPage, pageMayOpen, type PageLinkMessage } from './own-page-links.ts';
import {
  OWN_PAGE_REREAD_MS,
  describeOwnPage,
  ownPageSection,
  readPageBatch,
  readUntilAllArrive,
  sortOwnPages,
  type OwnPage,
  type OwnPageRead,
  type WantedPage,
} from './own-page-rules.ts';
import { useFiles } from '../sync/files.ts';
import { useModel } from '../model/model.ts';
import { useView } from '../app/view.ts';
import { downloadFile } from '../files/downloads.ts';
import { artifactPath, session } from '../host/session.ts';

interface PageCache {
  preview: number | null;
  reads: Record<string, OwnPageRead>;
}

const empty: PageCache['reads'] = {};
const useOwnPageReads = create<PageCache>(() => ({ preview: null, reads: empty }));
const readsFor = (cache: PageCache, preview: number | null) => cache.preview === preview ? cache.reads : empty;

/** The system's own pages, in the order they are listed. */
export function useOwnPages(): OwnPage[] {
  const model = useModel();
  const texts = useFiles((s) => s.texts);
  const preview = useFiles((s) => s.preview);
  const reads = useOwnPageReads((s) => readsFor(s, preview));
  return useMemo(
    () =>
      sortOwnPages(
        model.ownPages.map((entry) =>
          // A preview is read with the rest of the system, and so is a page opened as a file.
          describeOwnPage(entry, texts[entry.path] ?? (entry.component ? model.files.get(entry.path) : reads[entry.path]?.html)),
        ),
      ),
    [model, texts, reads],
  );
}

/** Reads the pages that are not at hand. Used once, by the app. */
export function useReadOwnPages(): void {
  const model = useModel();
  const texts = useFiles((s) => s.texts);
  const listing = useFiles((s) => s.listing);
  const preview = useFiles((s) => s.preview);
  const wanted = JSON.stringify(
    model.ownPages
      .filter((entry) => !entry.component && typeof texts[entry.path] !== 'string' && listing[entry.path])
      .map((entry): WantedPage => ({ path: entry.path, version: `${preview ?? ''}:${listing[entry.path]!.hash}` })),
  );

  useEffect(() => {
    const pages = JSON.parse(wanted) as WantedPage[];
    if (!pages.length) return;
    const controller = new AbortController();
    const { history, artifact } = session();
    const read = (path: string): Promise<string> =>
      preview !== null && history ? history.read(preview, artifactPath(path)) : artifact.readText(artifactPath(path));
    const pass = (timeout: number | undefined): Promise<boolean> =>
      readPageBatch({
        wanted: pages,
        have: readsFor(useOwnPageReads.getState(), preview),
        read,
        publish: (arrived) => useOwnPageReads.setState((s) => ({ preview, reads: { ...readsFor(s, preview), ...arrived } })),
        signal: controller.signal,
        ...(timeout === undefined ? {} : { timeout }),
      });
    // Pages already on screen wait a moment before being read again.
    const again = Object.keys(readsFor(useOwnPageReads.getState(), preview)).length > 0;
    void readUntilAllArrive(pass, again ? OWN_PAGE_REREAD_MS : 0, controller.signal);
    return () => controller.abort();
  }, [wanted, preview]);
}

/** How long a saved file's object URL is kept for whatever is still taking it. */
const KEEP_URL_MS = 60_000;

/** Does what a press on a link in one of the pages asked for. `pages` are the system's page paths. */
export function followPageLink(link: PageLinkMessage, pages: readonly string[]): void {
  switch (link.kind) {
    case 'outside': {
      if (pageMayOpen(link.url, location.hostname)) window.open(link.url, '_blank', 'noopener,noreferrer');
      else toast.add({ title: uiFormat`Couldn\u2019t open ${link.url}` });
      return;
    }
    case 'page': {
      const path = linkedPage(link.url, projectUrl(), pages);
      if (path) useView.getState().go(ownPageSection(path));
      else toast.add({ title: uiFormat`Couldn\u2019t open ${linkName(link.url)}` });
      return;
    }
    case 'project': {
      const { preview, listing } = useFiles.getState();
      const path = linkedPage(link.url, projectUrl(), Object.keys(listing));
      if (!path || preview === null || link.version !== preview) {
        toast.add({ title: uiFormat`Couldn\u2019t download ${link.filename}` });
        return;
      }
      void downloadFile({ path, version: preview }, link.filename);
      return;
    }
    case 'save': {
      const url = URL.createObjectURL(link.file);
      void downloadFile(url, link.filename).finally(() => setTimeout(() => URL.revokeObjectURL(url), KEEP_URL_MS));
      return;
    }
    case 'unsaved':
      toast.add({ title: uiFormat`Couldn\u2019t download ${link.filename}` });
  }
}

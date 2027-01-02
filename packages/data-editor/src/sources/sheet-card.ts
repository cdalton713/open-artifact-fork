/** The card a source detail shows for a query that reads a Sheet: the tab, the cells and the way to open it. */

import { parseHttpsLink, readSheetCall, type Dataset } from '@openartifactsai/data-core';
import { uiFormat, uiText } from '../i18n/locale.ts';

export const OPEN_SHEET_LABEL = uiText('Open sheet');
export const REQUEST_ACCESS_LABEL = uiText('Request access');

export const describeSheetCells = (range: string): string => uiFormat`Cells ${range}`;

export interface SheetCard {
  /** Left out when there is no address a browser can open. */
  href?: string;
  tab: string;
  range: string;
}

/** The Sheet's address from the query, at the place the source's own link points to; else that link. */
function getSheetHref(url: string, link: string | undefined): string | undefined {
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) return parseHttpsLink(link);
  const address = new URL(url);
  const hash = link !== undefined && URL.canParse(link) ? new URL(link).hash : '';
  if (hash !== '') address.hash = hash;
  return address.href;
}

/** `null` for any other source, and when the card would have nothing to show. */
export function getSheetCard(dataset: Pick<Dataset, 'source' | 'link'>): SheetCard | null {
  const call = dataset.source.kind === 'query' ? readSheetCall(dataset.source) : null;
  if (call === null) return null;
  const href = getSheetHref(call.url, dataset.link);
  const { tab, range } = call;
  if (href === undefined && tab === '' && range === '') return null;
  return { ...(href === undefined ? {} : { href }), tab, range };
}

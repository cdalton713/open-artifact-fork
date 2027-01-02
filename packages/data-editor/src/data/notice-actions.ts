/** What the presses on a source failure notice do, apart from drawing it. */

import type { Dataset } from '@openartifactsai/data-core';
import type { SourcesFailureNotice } from './status.ts';

export type NoticeAction = 'fix' | 'requestAccess' | 'ask' | 'retry' | 'sources';

/** The one action the dashboard's notice offers. */
export function getNoticeAction(
  notice: SourcesFailureNotice,
  { canAsk, canOpenSources }: { canAsk: boolean; canOpenSources: boolean },
): NoticeAction | null {
  if (notice.fix !== undefined) return 'fix';
  if (notice.sheetUrl !== undefined) return 'requestAccess';
  if (notice.ask !== undefined && canAsk) return 'ask';
  if (notice.failed !== undefined && notice.failed.length > 0) return 'retry';
  return notice.quiet !== true && canOpenSources ? 'sources' : null;
}

/** Whether asking about these sources asks about everything the notice names. */
export function answersNotice(notice: SourcesFailureNotice, asked: readonly Dataset[]): boolean {
  return asked === notice.ask || notice.failed?.every((source) => asked.some((other) => other.id === source.id)) === true;
}

/** Hands the question to the agent, then closes the notice it answers; a request that didn't go leaves it. */
export async function askAboutFailures(
  send: (failed: Dataset[]) => Promise<boolean>,
  notice: SourcesFailureNotice | null,
  asked: Dataset[],
  close: (notice: SourcesFailureNotice) => void,
): Promise<void> {
  const sent = await send(asked);
  if (sent && notice !== null && answersNotice(notice, asked)) close(notice);
}

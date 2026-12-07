/**
 * How model use is said in words: moved to the library page's settings logic (`@openartifactsai/library-page/settings`),
 * which the settings view and the Shell share. Re-exported here so the Shell's imports stay as they were.
 */

import type { MessageKey } from './i18n.ts';

export {
  accuracyNotes,
  accuracyOf,
  changeSourceOf,
  compactNumber,
  csvField,
  DEFAULT_USAGE_SORT,
  durationText,
  exactNumber,
  harnessDetailOf,
  harnessNoteOf,
  harnessOf,
  hourText,
  isSubscription,
  NO_USAGE,
  notThisPageOf,
  recordTimeText,
  recordTokensText,
  sortUsageRows,
  sourceLabelOf,
  sourceOptions,
  stopAllowingOf,
  TIER_LABELS,
  tierOf,
  tokenCell,
  tokensText,
  typeNameOf,
  unreportedSourceOf,
  usageCsv,
  usageFileName,
  usageJson,
  usageRows,
  viaSentence,
  viaWords,
  type SourceOption,
  type StopAllowing,
  type TierState,
  type TokenAccuracy,
  type UsageRow,
  type UsageSort,
} from '@openartifactsai/library-page/settings';

/** The Shell's `t`, or `translate` bound to a locale in tests: any of its keys, numbers too. It passes for the settings' `Say`. */
export type Say = (key: MessageKey, vars?: Record<string, string | number>) => string;

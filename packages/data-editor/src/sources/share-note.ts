/** What is said after a saved query edit left the connector's share as it was. */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { joinSentences } from '../data/util.ts';

/** "Saved.", why the share didn't follow, and that the earlier query may still run with the owner's access. */
export function describeSavedWithShareNote(connector: string, failure: string | null): string {
  const stillRuns = uiFormat`${connector} may still run the earlier query with your access. To change that, click Share or pick Their access in the sources panel.`;
  return joinSentences(uiText('Saved.'), failure === null ? stillRuns : joinSentences(failure, stillRuns));
}

/** What the person is told when saving a hand edit fails. */

import { CANCEL_AND_ASK_MESSAGE, EDIT_ACCESS_LOST_MESSAGE, TRY_AGAIN_LABEL } from './words.ts';

/** `canWrite` is read when the save fails: a document turned read-only meanwhile explains any code. */
export function saveFailureMessage(code: string, canWrite: boolean): string {
  if (!canWrite || code === 'not_writer' || code === 'not_granted' || code === 'readonly') return EDIT_ACCESS_LOST_MESSAGE;
  return code === 'unavailable' || code === 'resource_exhausted' || code === 'conflict' ? TRY_AGAIN_LABEL : CANCEL_AND_ASK_MESSAGE;
}

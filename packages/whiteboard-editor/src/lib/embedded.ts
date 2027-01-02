/** Whether another artifact shows this page inside itself, read off the page's address. */

/** True for the address of a page another artifact shows: embedded in it (`open_artifacts_embed=1`), or in a card to read (`open_artifacts_card=read`). */
export function embeddedAt(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get('open_artifacts_embed') === '1' || params.get('open_artifacts_card') === 'read';
}

/** True as well for a board in a card that may be edited (`open_artifacts_card=edit`), which has its whole editor. */
export function insideAnotherAt(search: string): boolean {
  return embeddedAt(search) || new URLSearchParams(search).get('open_artifacts_card') === 'edit';
}

/** The one title the page, the show's window and every export go by. */

const PLACEHOLDER = /^(?:untitled(?:\s+(?:presentation|deck|slides))?|new\s+(?:presentation|deck|slides))$/i;

/**
 * The title shown above the editor: the host's, or the one written in the deck while the host has none but a
 * placeholder. Empty when neither has any.
 */
export function deckTitle({ title, index }: { title: string; index: { title: string } }): string {
  const titles = [title.trim(), index.title.trim()];
  return titles.find((each) => each !== '' && !PLACEHOLDER.test(each)) ?? titles.find((each) => each !== '') ?? '';
}

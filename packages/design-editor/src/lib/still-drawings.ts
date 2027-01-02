/**
 * A watched frame holds endless SVG animations under Reduce Motion by
 * aiming them at a placeholder. Markup read from such a frame to be saved or
 * copied goes through {@link writtenDrawingHrefs}.
 */

/** The `href` of a held animation; what was written follows a colon. */
const HELD_HREF = '#oa-inactive-smil';

const HELD_ATTRIBUTE = new RegExp(` href="${HELD_HREF}(?::([^"]*))?"`, 'g');

/** Markup read from a frame, with every animation aimed as it was written. */
export function writtenDrawingHrefs(markup: string): string {
  return markup.replace(HELD_ATTRIBUTE, (_all, written: string | undefined) => (written === undefined ? '' : ` href="${written}"`));
}

/** The ends of a line's strokes. Gaps the author measured stay as wide as written; every other line ends round. */
export function shaftCap(dash: readonly number[] | undefined): 'butt' | 'round' {
  return dash?.length ? 'butt' : 'round';
}

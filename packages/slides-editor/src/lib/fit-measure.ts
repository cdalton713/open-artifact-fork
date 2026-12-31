/** How shrink-to-fit (render/fit.ts) measures an element's free height, by where the element sits. */

/**
 * True for an item of a flex row. There `flex` sets the item's width and the row sets its height: the tallest item's,
 * to which the others stretch.
 */
export function isRowItem(parent: { display: string; flexDirection: string } | undefined, position: string): boolean {
  return !!parent && parent.display.endsWith('flex') && parent.flexDirection.startsWith('row') && position !== 'absolute' && position !== 'fixed';
}

/**
 * What an element is given while its free height is measured. In a row its `flex` is its width, so that stays (a width
 * of its own would wrap its neighbours, and their lines would count as its height), and it leaves the row's stretch.
 */
export function measuringStyle(row: boolean): Record<string, string> {
  return row
    ? { alignSelf: 'flex-start', height: 'auto', minHeight: '0', maxHeight: 'none' }
    : { flexGrow: '0', flexShrink: '0', flexBasis: 'auto', height: 'auto', minHeight: '0', maxHeight: 'none' };
}

/**
 * `@openartifactsai/editor-kit/react`: the views editors share. Every one is
 * driven by a controller from the pure entry (`@openartifactsai/editor-kit`)
 * plus props for what differs per editor. Include
 * `@openartifactsai/editor-kit/styles.css` so Tailwind sees their classes.
 */
export * from './collab/CommentViews.tsx';
export * from './collab/CommentList.tsx';
export { CommentsLayer, InLayer } from './collab/cds/layer.tsx';
export * from './collab/HistoryViews.tsx';
export * from './collab/PresenceViews.tsx';
export * from './Announcer.tsx';
export * from './chrome.tsx';
export { FoldDivider, FoldGroup, FoldToolbar, useFolded, type FoldBand, type FoldGroupProps, type FoldToolbarProps } from './FoldToolbar.tsx';
export { menuFit } from './menu-fit.ts';
export * from './FindBar.tsx';
export * from './PanelEdge.tsx';
export { useWheelZooms, WheelZoomMenuItem } from './WheelZoomItem.tsx';
/** Key labels for the chrome's shortcut chips (also in the pure entry). */
export { ALT, MOD, SHIFT } from './keys.ts';

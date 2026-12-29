/**
 * The Design Component (`.dc.html`) format, without React: parsing,
 * addressing, edits and checks. Safe to use in Node and in the editor.
 * The renderer (`./render`) and the board runtime (`./runtime`) are
 * separate entry points because they pull in React.
 */

export * from './html.ts';
export * from './props.ts';
export * from './holes.ts';
export * from './style.ts';
export * from './document.ts';
export { prepareBrowser } from './browser-features.ts';
export { writingBoard } from './preview.ts';
export { PREVIEW_CHANNEL, type PreviewInput, type PreviewStatus } from './preview-stream.ts';
export * from './template.ts';
export { lineSeparatesWords } from './word-spacing.ts';
export * from './edit.ts';
export * from './highlight.ts';
export * from './rich-text.ts';
export * from './stylesheet.ts';
export * from './check.ts';
export type * from './protocol.ts';
export * from './pseudo-style.ts';
export * from './mounts.ts';

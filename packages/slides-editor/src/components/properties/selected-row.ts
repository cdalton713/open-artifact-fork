import { cn } from '@openartifactsai/ui';

/** The look of a selected list row. Forced colors drop its tint, so there it is filled with the system's highlight. */
export const SELECTED_ROW = cn(
  'bg-chrome-accent/15 text-chrome-fg',
  'forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:outline-[HighlightText]! forced-colors:forced-color-adjust-none',
  'forced-colors:[&_*]:text-[HighlightText]! forced-colors:[&_*]:outline-[HighlightText]! forced-colors:[&_span]:bg-transparent!',
);

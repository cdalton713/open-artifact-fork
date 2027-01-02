/** What a widget is called in its menu, and the file a picture of it is saved as. */
import { visualKindOf } from './visual-change.ts';
import { uiText } from '@openartifactsai/ui/language';

/** A chart is a chart; anything else (a diagram, a drawing) is a widget. */
export type WidgetNoun = 'chart' | 'widget';

/** What a saved picture is of: a widget, or a diagram drawn from a code block. */
export type PictureNoun = WidgetNoun | 'diagram';

const PICTURE_WORDS: Record<PictureNoun, string> = { chart: uiText('chart'), widget: uiText('widget'), diagram: uiText('diagram') };

export const widgetNoun = (visual: unknown): WidgetNoun => (visualKindOf(visual) === 'chart' ? 'chart' : 'widget');

/** The tab's name and the noun, or the noun alone, as a PNG's file name. */
export function widgetPictureName(tabName: string | undefined, noun: PictureNoun): string {
  const base = (tabName ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const word = PICTURE_WORDS[noun];
  return `${base ? `${base} ${word}` : word}.png`;
}

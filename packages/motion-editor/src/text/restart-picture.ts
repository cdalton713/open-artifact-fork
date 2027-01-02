import { filmSizeNow } from '../layers/layer-actions.ts';
import { directEditing } from '../layers/reader.ts';
import { allTitlesNow, titleSceneAt, titlesOffered, useTitles } from '../titles/store.ts';
import { titleRect } from '../titles/title-rect.ts';
import { usePlayback } from '../stores/playback.ts';
import { matchingSelection, type FocusedText } from './restart-model.ts';
import { startTitleTyping, startTyping, useTyping } from './typing.ts';

/** Use a fresh stage measurement after the seek, never the old page's coordinates. */
export function restorePicture(edit: FocusedText): boolean {
  const { session, listed } = useTyping.getState();
  if (session !== null || !directEditing()) return true;
  if (edit.kind === 'word') {
    const word = listed.find((line) => line.id === edit.id);
    const box = word?.boxes[0];
    if (!word || !box) return false;
    const selection = matchingSelection(edit, word.text);
    if (selection) startTyping(word, box, selection);
  } else {
    if (!titlesOffered()) return true;
    const scene = titleSceneAt(usePlayback.getState().time);
    const title = allTitlesNow().find((item) => item.id === edit.id && item.scene === scene);
    const box = useTitles.getState().boxes.get(edit.id);
    if (!title || !box) return false;
    const selection = matchingSelection(edit, title.text);
    if (selection) startTitleTyping(title, titleRect(title, box, filmSizeNow()), selection);
  }
  return true;
}

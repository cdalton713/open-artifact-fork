/** Which of the files put on a slide at once go in. */

import { uiFormat, uiText } from '../i18n/locale.ts';
import { slideFullWords } from './paste-room.ts';

/** `refused`: a clip no browser here plays. It takes no place on the slide; adding it says why. */
export type DroppedKind = 'picture' | 'clip' | 'refused' | 'other';

export interface DropPlan<File> {
  place: File[];
  /** What to say about the files left out. */
  words?: string;
}

function leftOutWords(count: number): string {
  return count === 1
    ? uiFormat`Only image and video files (.mp4, .mov, .webm) can be dropped on a slide, so ${count} file was left out.`
    : uiFormat`Only image and video files (.mp4, .mov, .webm) can be dropped on a slide, so ${count} files were left out.`;
}

function cutWords(room: number, picturesOnly: boolean): string {
  if (room === 1) {
    return picturesOnly
      ? uiText('Placing only the first image. This slide will then be full. Remove an element, or drop the rest on another slide.')
      : uiText('Placing only one of the files. This slide will then be full. Remove an element, or drop the rest on another slide.');
  }
  return picturesOnly
    ? uiFormat`Placing the first ${room} images. This slide will then be full. Remove an element, or drop the rest on another slide.`
    : uiFormat`Placing ${room} of the files. This slide will then be full. Remove an element, or drop the rest on another slide.`;
}

/** The files that go on a slide with `room` for that many more elements: pictures first, then clips. */
export function planDrop<File>(files: readonly File[], kindOf: (file: File) => DroppedKind, room: number): DropPlan<File> {
  const of = (kind: DroppedKind): File[] => files.filter((file) => kindOf(file) === kind);
  const [pictures, clips, refused, others] = [of('picture'), of('clip'), of('refused'), of('other')];
  const said = others.length ? [leftOutWords(others.length)] : [];
  if (others.length === files.length) return { place: [], words: said[0] };
  if (room < 1) return { place: [], words: slideFullWords() };
  const fitting = [...pictures, ...clips].slice(0, room);
  if (fitting.length < pictures.length + clips.length) said.unshift(cutWords(room, pictures.length >= room));
  return { place: [...fitting, ...refused], words: said.join(' ') || undefined };
}

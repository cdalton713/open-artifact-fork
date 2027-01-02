/**
 * Pictures and videos from the insert menus: the file picker opens here, and what is chosen goes to the picture feature, which
 * sets itself as the picker. Without one, the menus offer no Image item.
 */
import type { EditorView } from 'prosemirror-view';
import { create } from 'zustand';

/** Puts the chosen picture files in at the view's caret. */
export type ImagePicker = (files: File[], view: EditorView) => void;

const useImagePickerStore = create<{ picker: ImagePicker | null; held: () => boolean; videoLink: (() => void) | null }>(() => ({ picker: null, held: () => false, videoLink: null }));

/** Sets (or, with null, clears) what the Image item hands its chosen files to; none are asked for while `held` answers true. */
export function setImagePicker(picker: ImagePicker | null, held: () => boolean = () => false): void {
  useImagePickerStore.setState({ picker, held });
}

/** Sets (or, with null, clears) what opens the dialog that adds a video by its link. */
export function setVideoLinkOpener(open: (() => void) | null): void {
  useImagePickerStore.setState({ videoLink: open });
}

/** Asks for a video's link; the video goes in at the caret. */
export const askVideoLink = (): void => useImagePickerStore.getState().videoLink?.();

export const canPickImage = (): boolean => useImagePickerStore.getState().picker !== null;

export const useCanPickImage = (): boolean => useImagePickerStore(state => state.picker !== null);

/** What each picker offers: any picture, the videos the page plays, or either. */
const ACCEPT = { image: 'image/*', video: 'video/mp4,video/webm', media: 'image/*,video/mp4,video/webm' } as const;

/** Opens the file picker for pictures (or videos); what is chosen is put in at the caret. */
export function chooseImage(view: EditorView, kind: keyof typeof ACCEPT = 'image'): void {
  const { picker, held } = useImagePickerStore.getState();
  if (!picker || held()) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = ACCEPT[kind];
  input.multiple = true;
  input.addEventListener(
    'change',
    () => {
      const files = [...(input.files ?? [])];
      if (files.length) picker(files, view);
    },
    { once: true },
  );
  input.click();
}

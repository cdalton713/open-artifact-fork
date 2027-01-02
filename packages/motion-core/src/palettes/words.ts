/** The hue names a palette is called by. */
export type HueName = 'Pink' | 'Red' | 'Orange' | 'Amber' | 'Yellow' | 'Lime' | 'Green' | 'Teal' | 'Sky' | 'Blue' | 'Violet' | 'Magenta' | 'Brown' | 'Olive' | 'Gray';

/** How a palette card is named: after its hue alone, or as its hue on a dark or light ground. */
export type PaletteNameForm = 'palette' | 'dark' | 'light';

export const PALETTE_WORDS = {
  section: 'Palette',
  own: 'This video\u2019s own palette',
  ownYours: 'Yours, this video\u2019s own palette',
  yours: 'Yours',
  yoursNumbered: (count: number): string => `Yours ${count}`,
  edited: 'Edited palette',
  editedTag: 'Edited',
  named: (hue: HueName, form: PaletteNameForm): string => {
    switch (form) {
      case 'palette':
        return `${hue} palette`;
      case 'dark':
        return `${hue} on dark`;
      case 'light':
        return `${hue} on light`;
    }
  },
  numbered: (name: string, count: number): string => `${name} ${count}`,
  couldNotPlayUndone: 'The video couldn\u2019t play in that palette, so the change was undone.',
  cannotPlay: 'The video can\u2019t play in that palette, so it shows its own.',
  cannotPlayPickAnother: 'The video can\u2019t play in that palette, so it shows its own. Pick another under Theme.',
  textChangedFirst: 'The video can\u2019t play with the text changed in Properties, so it shows the original. Reset the text, then pick a palette.',
  changeRedone: 'Palette change redone',
  changeUndone: 'Palette change undone',
} as const;

/**
 * The colours of a dropdown list's options. An option keeps the colour it was given. One without is coloured by what
 * its name says beside the other names in the list (Pass is green once the list has Fail), so a list the agent wrote
 * without colours and one made on the page look alike.
 */

export const DROPDOWN_COLORS = ['gray', 'sky', 'mineral', 'olive', 'pencil', 'orange', 'poppy', 'fig', 'plum'] as const;

export type DropdownColor = (typeof DROPDOWN_COLORS)[number];

/** How each colour is drawn (the same as the chips in the text). */
export const COLOR_VALUES: Record<DropdownColor, string> = {
  gray: '#6b7280',
  sky: '#0284c7',
  mineral: '#0f766e',
  olive: '#4d7c0f',
  pencil: '#b45309',
  orange: '#ea580c',
  poppy: '#dc2626',
  fig: '#be185d',
  plum: '#7c3aed',
};

/** Other names a stored colour may have. */
const OTHER_NAMES: Record<DropdownColor, readonly string[]> = {
  gray: ['neutral', 'grey', 'silver'],
  sky: ['blue', 'navy', 'accent'],
  mineral: ['aqua', 'teal', 'cyan', 'turquoise'],
  olive: ['green', 'lime', 'success'],
  pencil: ['yellow', 'amber', 'gold', 'warning'],
  orange: [],
  poppy: ['red', 'crimson', 'danger'],
  fig: ['magenta', 'pink', 'rose'],
  plum: ['violet', 'purple', 'indigo', 'lavender', 'pro'],
};

const colorsByName = new Map(DROPDOWN_COLORS.flatMap(color => [color, ...OTHER_NAMES[color]].map(name => [name, color] as const)));

const folded = (text: string | undefined) => (text ?? '').trim().toLowerCase();

/** The colour a stored name stands for, or null when it names none. */
export const colorNamed = (name: string | null | undefined): DropdownColor | null => colorsByName.get(folded(name ?? '')) ?? null;

const WORDS: ReadonlyArray<readonly [DropdownColor, readonly string[]]> = [
  [
    'poppy',
    [
      ...['blocked', 'off track', 'overdue', 'late', 'delayed', 'over budget', 'rejected', 'critical', 'urgent', 'high', 'red'],
      ...['fail', 'failed', 'failing', 'missed', 'no-go', 'no go', 'stop', 'not met', 'not supported', 'non-compliant'],
      ...['closed-lost', 'closed lost', 'no-hire', 'no hire'],
    ],
  ],
  ['pencil', ['at risk', 'needs attention', 'medium', 'amber', 'yellow']],
  [
    'olive',
    [
      ...['done', 'complete', 'completed', 'on track', 'approved', 'passed', 'passing', 'resolved', 'shipped', 'green'],
      ...['supported', 'compliant', 'closed-won', 'closed won'],
    ],
  ],
  ['sky', ['in progress']],
  ['plum', ['pending', 'waiting', 'in review']],
  ['fig', ['on hold', 'canceled', 'cancelled']],
  ['gray', ['not started', 'to do', 'todo', 'backlog']],
  ['mineral', ['low']],
];

const colorsByWord = new Map(WORDS.flatMap(([color, words]) => words.map(word => [word, color] as const)));

/** Signs a name may open with, whatever follows them. */
const SIGNS: ReadonlyArray<readonly [string, DropdownColor]> = [
  ['\u{1f534}', 'poppy'],
  ['\u274c', 'poppy'],
  ['\u{1f7e0}', 'orange'],
  ['\u{1f7e1}', 'pencil'],
  ['\u{1f7e2}', 'olive'],
  ['\u2705', 'olive'],
];

/** Words that are good news only in a list that also has one of their opposites. */
const OPPOSITES = new Map<string, readonly string[]>([
  ['pass', ['fail', 'failed', 'failing']],
  ['go', ['no-go', 'no go', 'stop']],
  ['hire', ['no-hire', 'no hire']],
  ['met', ['not met', 'missed']],
]);

/** The colour a name asks for by itself. */
const colorOfWord = (name: string): DropdownColor | null => colorsByWord.get(name) ?? SIGNS.find(([sign]) => name.startsWith(sign))?.[1] ?? null;

/** The colours by position, in turn. */
const BY_POSITION = DROPDOWN_COLORS.filter(color => color !== 'gray' && color !== 'orange');

/** What the options whose names say nothing take, beside ones that do. */
const SPARE: readonly DropdownColor[] = ['sky', 'plum', 'fig', 'gray', 'orange', 'mineral', 'pencil'];

/** What a second option of the same meaning takes before the spare ones. */
const NEXT_TO: Partial<Record<DropdownColor, DropdownColor>> = { poppy: 'orange', olive: 'mineral' };

/** The colour an option at this position gets when no name in its list says anything. */
export const colorAt = (index: number): DropdownColor => BY_POSITION[index % BY_POSITION.length]!;

export interface ColoredOption {
  name: string;
  color?: string | null;
  disabled?: boolean;
}

interface Uncolored {
  index: number;
  meaning: DropdownColor | null;
}

function colorsOf(options: readonly ColoredOption[]): DropdownColor[] {
  const names = options.map(option => folded(option.name));
  const inList = new Set(names);
  const meanings = names.map(name => (OPPOSITES.get(name)?.some(opposite => inList.has(opposite)) ? 'olive' : colorOfWord(name)));
  const colors = options.map((option, index) => colorNamed(option.color) ?? colorOfWord(names[index]!) ?? colorAt(index));

  const live = options.flatMap((option, index) => (option.disabled ? [] : [index]));
  if (!live.some(index => meanings[index])) return colors;

  const taken = new Set(live.flatMap(index => colorNamed(options[index]!.color) ?? []));
  const give = (index: number, color: DropdownColor) => {
    colors[index] = color;
    taken.add(color);
  };
  const uncolored: Uncolored[] = live.filter(index => !colorNamed(options[index]!.color)).map(index => ({ index, meaning: meanings[index]! }));
  // "High" picks last, so that it is orange beside a word that is a plainer red. The others may share the red.
  const isHigh = ({ index }: Uncolored) => names[index] === 'high';
  const waiting = [...uncolored.filter(entry => !isHigh(entry)), ...uncolored.filter(isHigh)].filter(entry => {
    const { index, meaning } = entry;
    if (!meaning || (taken.has(meaning) && (meaning !== 'poppy' || isHigh(entry)))) return true;
    give(index, meaning);
    return false;
  });
  for (const { index, meaning } of [...waiting.filter(entry => entry.meaning), ...waiting.filter(entry => !entry.meaning)]) {
    const near = meaning ? NEXT_TO[meaning] : undefined;
    give(index, [...(near ? [near] : []), ...SPARE].find(color => !taken.has(color)) ?? meaning ?? SPARE[index % SPARE.length]!);
  }
  return colors;
}

const known = new WeakMap<readonly ColoredOption[], DropdownColor[]>();

/** The colour each option of a list is drawn in. */
export function optionColors(options: readonly ColoredOption[]): readonly DropdownColor[] {
  const before = known.get(options);
  if (before) return before;
  const colors = colorsOf(options);
  known.set(options, colors);
  return colors;
}

/** What `@` finds: people, the agent, dates, the doc's tabs and its dropdowns. */
import type { DocEnum, DocFile } from '@openartifactsai/runtime/doc-api';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import type { EditorView } from 'prosemirror-view';
import { orderedTabs } from '../app/store.ts';
import { dateLocale } from '../i18n/dates.ts';
import { insertDate, insertDropdownChip, insertMention } from './chips.ts';
import { addDays, dateFromWords, isoDate, parseIsoDate, relativeDay, today } from './dates.ts';
import type { MenuOption } from './plugin.ts';
import { searchWords } from './search-words.ts';

export interface Person {
  id: string;
  name: string;
}

export interface MentionWorld {
  agentName?: string;
  people: readonly Person[];
  files: readonly DocFile[];
  enums: readonly DocEnum[];
  /** The day "today" is. */
  today?: Date;
  /** Opens the ask prompt where the @ was typed; offered first, in place of the plain Agent mention. */
  askAgent?: (view: EditorView, at: number) => void;
}

const DATE_WORDS = `date calendar due day when pick specific today tomorrow yesterday ${uiText('date calendar due day today tomorrow yesterday')}`;

/** What each date row is found by: its English name, then the reader's words. */
const DATE_ROW_WORDS: Readonly<Record<string, string>> = {
  date: `Date ${uiText('date')}`,
  'date-today': `Today's date ${uiText('today date')}`,
  'date-tomorrow': `Tomorrow's date ${uiText('tomorrow date')}`,
  'date-yesterday': `Yesterday's date ${uiText('yesterday date')}`,
};

const wordsStart = (text: string, query: string) =>
  searchWords(text)
    .split(/[\s'’]+/)
    .some(word => word.startsWith(query));

const MAX_PEOPLE = 6;
const MAX_TABS = 5;

export function mentionOptions(rawQuery: string, world: MentionWorld): MenuOption[] {
  const query = searchWords(rawQuery.trim());
  const day = world.today ?? today();
  const found = (name: string) => !query || searchWords(name).startsWith(query) || wordsStart(name, query);
  const out: MenuOption[] = [];
  const agent = world.agentName || 'Agent';
  const agentFound = found(agent) || 'agent'.startsWith(query) || wordsStart(`ask agent ${uiText('ask agent')}`, query);
  const askAgent = world.askAgent;

  if (agentFound && askAgent)
    out.push({
      id: 'ask-agent',
      label: uiFormat`Ask ${agent}`,
      detail: uiText('Write or edit here'),
      section: 'Agent',
      icon: 'agent',
      run: (view, range) => {
        view.dispatch(view.state.tr.delete(range.from, range.to));
        askAgent(view, range.from);
      },
    });

  for (const person of world.people.filter(person => found(person.name)).slice(0, MAX_PEOPLE))
    out.push({
      id: `person-${person.id}`,
      label: person.name,
      section: uiText('People'),
      icon: 'person',
      run: (view, range) => insertMention(view, { principal: person.id, name: person.name }, range),
    });

  if (agentFound && !askAgent)
    out.push({
      id: 'agent',
      label: agent,
      section: 'Agent',
      icon: 'agent',
      run: (view, range) => insertMention(view, { principal: 'agent', name: agent }, range),
    });

  const named = dateFromWords(query, day);
  const dates: MenuOption[] = [
    { id: 'date', label: uiText('Date'), section: uiText('Dates'), icon: 'date', run: (view, range) => insertDate(view, isoDate(day), { range, open: true }) },
    { id: 'date-today', label: uiText("Today's date"), section: uiText('Dates'), icon: 'date', run: (view, range) => insertDate(view, isoDate(day), { range }) },
    { id: 'date-tomorrow', label: uiText("Tomorrow's date"), section: uiText('Dates'), icon: 'date', run: (view, range) => insertDate(view, isoDate(addDays(day, 1)), { range }) },
    { id: 'date-yesterday', label: uiText("Yesterday's date"), section: uiText('Dates'), icon: 'date', run: (view, range) => insertDate(view, isoDate(addDays(day, -1)), { range }) },
  ];
  if (named && relativeDay(query) === null) {
    const date = parseIsoDate(named)!;
    out.push({
      id: `date-${named}`,
      label: date.toLocaleDateString(dateLocale(), { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
      section: uiText('Dates'),
      icon: 'date',
      run: (view, range) => insertDate(view, named, { range }),
    });
  } else if (!query || wordsStart(DATE_WORDS, query) || 'date'.startsWith(query)) {
    const matching = dates.filter(option => query !== '' && wordsStart(DATE_ROW_WORDS[option.id]!, query));
    out.push(...(matching.length ? matching : dates));
  }

  for (const file of orderedTabs(world.files).filter(file => found(file.name)).slice(0, MAX_TABS))
    out.push({
      id: `tab-${file.id}`,
      label: file.name,
      section: uiText('Tabs'),
      icon: 'tab',
      run: (view, range) => insertMention(view, { principal: null, ref: file.id, label: null }, range),
    });

  if (query)
    for (const list of world.enums.filter(list => list.name && wordsStart(list.name, query)))
      out.push({
        id: `dropdown-${list.id}`,
        label: list.name,
        section: uiText('Dropdowns'),
        icon: 'dropdown',
        run: (view, range) => {
          view.focus();
          insertDropdownChip(view, list.id, { range, open: true });
        },
      });

  if (!out.length && rawQuery.trim()) {
    const literal = `@${rawQuery.trim()}`;
    out.push({
      id: 'keep-text',
      label: uiFormat`Keep \u201c${literal}\u201d as text`,
      run: view => {
        view.focus();
      },
    });
  }

  return out;
}

/**
 * The layouts an empty doc can start from ("Start with a layout"): each is a title and the blocks under it. Hints are
 * not text: they are the grey words an empty line shows under a layout's heading until something is typed there.
 */
import { uiText } from '@openartifactsai/ui/language';
import type { Node as PMNode } from 'prosemirror-model';
import { type EditorState, Plugin, TextSelection, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { schema } from '../editor/schema.ts';
import { dateLocale } from '../i18n/dates.ts';
import { uiSense } from '../i18n/sense.ts';

const { nodes } = schema;

export type LayoutBlock =
  | { t: 'date' }
  | { t: 'h2'; text: string }
  | { t: 'hint'; text: string }
  | { t: 'bullets' | 'numbers' | 'checks'; hints: string[] }
  | { t: 'table'; head: string[]; rows: number };

export interface Layout {
  id: string;
  title: string;
  blocks: LayoutBlock[];
}

const date: LayoutBlock = { t: 'date' };
const h2 = (text: string): LayoutBlock => ({ t: 'h2', text });
const hint = (text: string): LayoutBlock => ({ t: 'hint', text });
const list = (t: 'bullets' | 'numbers' | 'checks', ...hints: string[]): LayoutBlock => ({ t, hints });

/** The layouts, with their words as `uiText` and `uiSense` give them. */
const layoutsIn = (uiText: (words: string) => string, uiSense: (words: string, sense: string) => string): readonly Layout[] => [
  {
    id: 'meeting_notes',
    title: uiText('Meeting notes'),
    blocks: [
      date,
      h2(uiText('Attendees')),
      hint(uiText('Who was there')),
      h2(uiText('Agenda')),
      list('bullets', uiText('First topic')),
      h2(uiText('Notes')),
      hint(uiText('Decisions, open questions, and anything worth remembering')),
      h2(uiText('Action items')),
      list('checks', uiText('What needs to be done, who owns it, and by when')),
    ],
  },
  {
    id: 'project_plan',
    title: uiText('Project plan'),
    blocks: [
      h2(uiText('Goal')),
      hint(uiText('What this project will achieve and why now')),
      h2(uiText('Scope')),
      list('bullets', uiText('What’s included'), uiText('What’s not')),
      h2(uiText('Timeline')),
      { t: 'table', head: [uiText('Milestone'), uiText('Owner'), uiText('Date')], rows: 3 },
      h2(uiText('Risks')),
      list('bullets', uiText('What could delay the project')),
    ],
  },
  {
    id: 'report',
    title: uiText('Report'),
    blocks: [
      h2(uiText('Summary')),
      hint(uiText('The main finding, in two or three sentences')),
      h2(uiSense('Background', 'section')),
      hint(uiText('What prompted this and what you looked at')),
      h2(uiText('Findings')),
      list('bullets', uiText('First finding')),
      h2(uiText('Recommendations')),
      list('numbers', uiText('What to do next')),
    ],
  },
  {
    id: 'proposal',
    title: uiText('Proposal'),
    blocks: [
      h2(uiText('Problem')),
      hint(uiText('The problem to solve and who has it')),
      h2(uiText('Proposed solution')),
      hint(uiText('What you want to do')),
      h2(uiText('Cost and timeline')),
      hint(uiText('What it costs and how long it takes')),
      h2(uiText('Next steps')),
      list('checks', uiText('The decision you need and from whom')),
    ],
  },
  {
    id: 'status_update',
    title: uiText('Status update'),
    blocks: [
      date,
      h2(uiText('Summary')),
      hint(uiText('The current status, in a sentence or two')),
      h2(uiSense('Done', 'state')),
      list('bullets', uiText('What’s finished since the last update')),
      h2(uiText('Up next')),
      list('bullets', uiText('What’s planned')),
      h2(uiText('Blockers')),
      list('bullets', uiText('What’s blocking progress and who can help')),
    ],
  },
  {
    id: 'spec',
    title: uiText('Spec'),
    blocks: [
      h2(uiText('Overview')),
      hint(uiText('What you’re building and why')),
      h2(uiText('Requirements')),
      list('bullets', uiText('What it must do')),
      h2(uiText('Design')),
      hint(uiText('How it works')),
      h2(uiText('Open questions')),
      list('numbers', uiText('What’s still undecided')),
    ],
  },
  {
    id: 'how_to_guide',
    title: uiText('How-to guide'),
    blocks: [
      h2(uiText('Before you start')),
      list('bullets', uiText('What you’ll need')),
      h2(uiText('Steps')),
      list('numbers', uiText('First step')),
      h2(uiText('Troubleshooting')),
      hint(uiText('Common problems and how to fix them')),
    ],
  },
  {
    id: 'process_doc',
    title: uiText('Process doc'),
    blocks: [
      h2(uiText('Purpose')),
      hint(uiText('What this process is for and when to use it')),
      h2(uiText('Who’s involved')),
      list('bullets', uiText('Role and what they’re responsible for')),
      h2(uiText('Steps')),
      list('numbers', uiText('First step')),
      h2(uiText('Exceptions')),
      hint(uiText('When the usual steps don’t apply')),
    ],
  },
  {
    id: 'project_brief',
    title: uiText('Project brief'),
    blocks: [
      h2(uiText('Objective')),
      hint(uiText('What this work should achieve')),
      h2(uiText('Audience')),
      hint(uiText('Who it’s for')),
      h2(uiText('Key message')),
      hint(uiText('The one thing they should remember')),
      h2(uiText('Deliverables')),
      list('checks', uiText('What’s due and when')),
    ],
  },
  {
    id: 'study_guide',
    title: uiText('Study guide'),
    blocks: [
      h2(uiText('Key concepts')),
      list('bullets', uiText('First concept')),
      h2(uiText('Terms to know')),
      { t: 'table', head: [uiText('Term'), uiText('Meaning')], rows: 3 },
      h2(uiText('Practice questions')),
      list('numbers', uiText('First question')),
    ],
  },
  {
    id: 'resume',
    title: uiText('Résumé'),
    blocks: [
      h2(uiText('Summary')),
      hint(uiText('Who you are and what you do, in two or three lines')),
      h2(uiText('Experience')),
      list('bullets', uiText('Role, company, and dates')),
      h2(uiText('Education')),
      list('bullets', uiText('Degree, school, and year')),
      h2(uiText('Skills')),
      hint(uiText('Your strongest skills')),
    ],
  },
  {
    id: 'project_recap',
    title: uiText('Project recap'),
    blocks: [
      h2(uiText('What we planned to do')),
      hint(uiText('The goal, in a sentence or two')),
      h2(uiText('What happened')),
      list('bullets', uiText('Key results')),
      h2(uiText('What we learned')),
      list('bullets', uiText('What worked and what didn’t')),
      h2(uiText('Next steps')),
      list('checks', uiText('What’s left to do and who owns it')),
    ],
  },
];

export const LAYOUTS = layoutsIn(uiText, uiSense);

export const layoutById = (id: string): Layout | undefined => LAYOUTS.find(layout => layout.id === id);

/** "November 18, 2026", in the reader's language: the date line a dated layout starts with. */
export const layoutDate = (now: Date): string => now.toLocaleDateString(dateLocale() ?? 'en-US', { month: 'long', day: 'numeric', year: 'numeric' });

/** A table column's width, so the columns fill the page's text width. */
export const columnWidth = (columns: number): number => Math.floor(672 / columns);

const LIST_KIND = { bullets: 'bullet', numbers: 'ordered', checks: 'check' } as const;

/** The layout's blocks as nodes, every hint an empty line. */
export function layoutNodes(layout: Layout, now: Date): PMNode[] {
  const paragraph = (text?: string, heading?: number) => nodes.paragraph!.create(heading ? { heading } : null, text ? schema.text(text) : null);
  return layout.blocks.map(block => {
    switch (block.t) {
      case 'date':
        return paragraph(layoutDate(now));
      case 'h2':
        return paragraph(block.text, 2);
      case 'hint':
        return paragraph();
      case 'table': {
        const colwidth = [columnWidth(block.head.length)];
        const row = (texts: (string | undefined)[], header: boolean) =>
          nodes.tableRow!.create(
            null,
            texts.map(text => nodes.cell!.create({ header, colwidth }, paragraph(text))),
          );
        return nodes.table!.create(null, [row(block.head, true), ...Array.from({ length: block.rows }, () => row(block.head.map(() => undefined), false))]);
      }
      default:
        return nodes.list!.create(
          { kind: LIST_KIND[block.t] },
          block.hints.map(() => nodes.listItem!.create(block.t === 'checks' ? { checked: false } : null, paragraph())),
        );
    }
  });
}

/** The doc has nothing under its title yet: the title, then at most one empty line. */
export function bodyIsEmpty(doc: PMNode): boolean {
  const title = doc.firstChild;
  if (!title || !title.isTextblock || doc.childCount > 2) return false;
  if (doc.childCount === 1) return true;
  const body = doc.child(1);
  return body.type === nodes.paragraph && body.content.size === 0 && !body.attrs.heading;
}

/** Everything under the title becomes the layout; an empty title takes the layout's name. The caret goes to the first empty line. */
export function applyLayout(state: EditorState, layout: Layout, now = new Date()): Transaction | null {
  const title = state.doc.firstChild;
  if (!title || !title.isTextblock) return null;
  const tr = state.tr.replaceWith(title.nodeSize, state.doc.content.size, layoutNodes(layout, now));
  if (title.content.size === 0) tr.insert(1, schema.text(layout.title));
  if (title.type !== nodes.paragraph || title.attrs.heading !== 1) tr.setNodeMarkup(0, nodes.paragraph, { ...title.attrs, heading: 1 });
  let caret: number | null = null;
  tr.doc.descendants((node, pos) => {
    if (caret !== null) return false;
    if (pos > 0 && node.isTextblock && node.content.size === 0) caret = pos + 1;
    return caret === null;
  });
  if (caret !== null) tr.setSelection(TextSelection.create(tr.doc, caret));
  return tr.scrollIntoView();
}

interface HintRun {
  kind: 'bullet' | 'ordered' | 'check' | null;
  hints: string[];
}

/** Each layout heading and the hints of the block under it. A heading written in English finds its hints too. */
const HINTS: ReadonlyMap<string, HintRun> = (() => {
  const map = new Map<string, HintRun>();
  const english = layoutsIn(words => words, words => words);
  LAYOUTS.forEach((layout, at) =>
    layout.blocks.forEach((block, index) => {
      const next = layout.blocks[index + 1];
      if (block.t !== 'h2' || !next) return;
      let run: HintRun;
      if (next.t === 'hint') run = { kind: null, hints: [next.text] };
      else if (next.t === 'bullets' || next.t === 'numbers' || next.t === 'checks') run = { kind: LIST_KIND[next.t], hints: next.hints };
      else return;
      const source = english[at]!.blocks[index] as { t: 'h2'; text: string };
      for (const heading of [block.text, source.text]) if (!map.has(heading)) map.set(heading, run);
    }),
  );
  return map;
})();

const emptyLine = (node: PMNode | null | undefined) => !!node && node.type === nodes.paragraph && node.content.size === 0 && !node.attrs.heading;

/** How far down the doc a layout's hints are looked for. */
const HINT_BLOCKS = 100;

export function layoutHintDecorations(doc: PMNode): Decoration[] {
  const out: Decoration[] = [];
  const hintAt = (node: PMNode, pos: number, text: string) => out.push(Decoration.node(pos, pos + node.nodeSize, { class: 'doc-empty-hint doc-layout-hint', 'data-layout-hint': text }));
  let pos = 0;
  for (let index = 0; index + 1 < doc.childCount && index < HINT_BLOCKS; index++) {
    const block = doc.child(index);
    pos += block.nodeSize;
    const run = block.type === nodes.paragraph && block.attrs.heading === 2 ? HINTS.get(block.textContent) : undefined;
    if (!run) continue;
    const next = doc.child(index + 1);
    if (run.kind === null) {
      if (emptyLine(next)) hintAt(next, pos, run.hints[0]!);
      continue;
    }
    if (next.type !== nodes.list || next.attrs.kind !== run.kind) continue;
    next.forEach((item, offset, itemIndex) => {
      const text = run.hints[itemIndex];
      if (text !== undefined && item.childCount === 1 && emptyLine(item.firstChild)) hintAt(item.firstChild!, pos + 1 + offset + 1, text);
    });
  }
  return out;
}

/** The grey hints under a layout's headings, while their lines are empty. */
export function layoutHints(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    state: {
      init: (_config, state) => DecorationSet.create(state.doc, layoutHintDecorations(state.doc)),
      apply: (tr, old, _oldState, state) => (tr.docChanged ? DecorationSet.create(state.doc, layoutHintDecorations(state.doc)) : old),
    },
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}

/**
 * The rows of a table's own menu that set how the whole table looks: full page width, its alignment and its borders.
 * Each row says whether it is on and why it is unavailable; its `run` sets the table's attribute and says so only when
 * the change landed.
 */
import { uiText } from '@openartifactsai/ui/language';
import { TableMap } from 'prosemirror-tables';
import { setColumnWidths } from './table-ops.ts';
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView } from 'prosemirror-view';

export type Say = (message: string) => void;

/** What a row needs of the editor: its state, and a way to change it. */
export type TableHost = Pick<EditorView, 'state' | 'dispatch'>;

/** The table a menu was opened on, found again when a row is chosen (it may have moved or gone). */
export type FindTable = (view: TableHost) => { node: PMNode; pos: number } | null;

export interface LookRow {
  key: string;
  label: string;
  checked: boolean;
  /** The heading of the group this row starts. */
  group?: string;
  /** A line goes before this row. */
  separated?: boolean;
  disabledReason?: string;
  run(view: TableHost): void;
}

export interface LookContext {
  /** Changes are suggestions now: the rows show but can't be used. */
  suggesting: boolean;
  /** The table sits in the text itself, not in a list, quote or cell. */
  topLevel: boolean;
  /** The table is as wide as the text or wider, so aligning it would do nothing. */
  fillsText: boolean;
  /** It is as wide as the text only because it has no alignment: with one it would be as wide as its contents ask. */
  stretched?: boolean;
  /** The table's text runs right to left, so it starts on the right. */
  startsRight: boolean;
  /** The table has explicit column widths, overflows the text or is aligned beside it, so "Fit to text" is offered. */
  canFitToText?: boolean;
  /** True when the table's minimum content width exceeds the text width and cannot fit. */
  tooWideToFit?: boolean;
}

export const LOOK_WORDS = {
  full: uiText('Full page width'),
  fullOn: uiText('Table set to full page width'),
  fullOff: uiText('Full page width removed'),
  fullRefused: uiText('Switch to Editing to change table width.'),
  fit: uiText('Fit to text'),
  fitDone: uiText('Table fitted to the text'),
  fitTooWide: uiText('This table is too wide to fit the text.'),
  alignGroup: uiText('Table alignment'),
  alignRefused: uiText('Switch to Editing to change table alignment.'),
  bordersGroup: uiText('Table borders'),
  bordersRefused: uiText('Switch to Editing to change table borders.'),
} as const;

const ALIGN_ROWS = [
  { value: 'left', label: uiText('Table left'), done: uiText('Table aligned left') },
  { value: 'center', label: uiText('Table center'), done: uiText('Table aligned center') },
  { value: 'right', label: uiText('Table right'), done: uiText('Table aligned right') },
] as const;

const BORDER_ROWS = [
  { value: null, label: uiText('All borders') },
  { value: 'horizontal', label: uiText('Row lines only') },
  { value: 'none', label: uiText('No borders') },
] as const;

/** The table's alignment as the menu shows it: unset is the side its text starts on. */
export function tableAlign(node: PMNode, startsRight: boolean): string {
  const align = node.attrs.align;
  return typeof align === 'string' ? align : startsRight ? 'right' : 'left';
}

const bordersOf = (node: PMNode): string | null => (node.attrs.borders === 'horizontal' || node.attrs.borders === 'none' ? node.attrs.borders : null);

/** Sets one attribute of the table; true when the document took it. */
export function layTable(view: TableHost, find: FindTable, key: 'align' | 'borders', value: string | null): boolean {
  const table = find(view);
  if (!table) return false;
  const before = view.state.doc;
  view.dispatch(view.state.tr.setNodeAttribute(table.pos, key, value));
  return view.state.doc !== before;
}

/** The look rows for `node`, as its menu opens. */
export function tableLookRows(node: PMNode, find: FindTable, context: LookContext, say: Say): LookRow[] {
  const refused = (row: LookRow, reason: string): LookRow => (context.suggesting ? { ...row, disabledReason: reason } : row);
  const rows: LookRow[] = [];
  const full = node.attrs.align === 'full';
  if (full || context.topLevel) {
    rows.push(
      refused(
        {
          key: 'full',
          label: LOOK_WORDS.full,
          checked: full,
          separated: true,
          run: view => {
            const now = find(view);
            if (!now) return;
            // Already changed by someone else: say what it is now.
            if ((now.node.attrs.align === 'full') !== full || layTable(view, find, 'align', full ? null : 'full')) say(full ? LOOK_WORDS.fullOff : LOOK_WORDS.fullOn);
          },
        },
        LOOK_WORDS.fullRefused,
      ),
    );
  }
  if (context.canFitToText) {
    rows.push(
      refused(
        {
          key: 'fit-to-text',
          label: LOOK_WORDS.fit,
          checked: false,
          run: view => {
            const now = find(view);
            if (!now) return;
            if (context.tooWideToFit) {
              say(LOOK_WORDS.fitTooWide);
              return;
            }
            const width = TableMap.get(now.node).width;
            const cols = Array.from({ length: width }, (_, index) => index);
            const tr = view.state.tr;
            if (now.node.attrs.align === 'full' || (context.topLevel && now.node.attrs.align)) tr.setNodeAttribute(now.pos, 'align', null);
            setColumnWidths(tr, now.pos, cols, null);
            const before = view.state.doc;
            if (tr.docChanged) view.dispatch(tr);
            if (view.state.doc !== before || !tr.docChanged) say(LOOK_WORDS.fitDone);
          },
        },
        LOOK_WORDS.fullRefused,
      ),
    );
  }
  if (!full && !context.fillsText) {
    const alignOf = (table: PMNode) => (context.stretched && !table.attrs.align ? null : tableAlign(table, context.startsRight));
    const current = alignOf(node);
    ALIGN_ROWS.forEach((item, index) => {
      const checked = current === item.value;
      rows.push(
        refused(
          {
            key: `align-${item.value}`,
            label: item.label,
            checked,
            ...(index === 0 ? { group: LOOK_WORDS.alignGroup, separated: true } : {}),
            run: view => {
              const now = find(view);
              if (!now) return;
              if (alignOf(now.node) === item.value ? !checked : layTable(view, find, 'align', item.value)) say(item.done);
            },
          },
          LOOK_WORDS.alignRefused,
        ),
      );
    });
  }
  const borders = bordersOf(node);
  BORDER_ROWS.forEach((item, index) => {
    const checked = borders === item.value;
    rows.push(
      refused(
        {
          key: `borders-${item.value ?? 'all'}`,
          label: item.label,
          checked,
          ...(index === 0 ? { group: LOOK_WORDS.bordersGroup, separated: true } : {}),
          run: view => {
            const now = find(view);
            if (!now) return;
            if (bordersOf(now.node) === item.value ? !checked : layTable(view, find, 'borders', item.value)) say(item.label);
          },
        },
        LOOK_WORDS.bordersRefused,
      ),
    );
  });
  return rows;
}

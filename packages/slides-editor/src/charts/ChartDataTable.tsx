/**
 * A chart's data as a table in the properties panel. A cell is written when it
 * is left, one undo step each. The empty last row and column add to the chart.
 */

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ArrowLeftRight, X } from 'lucide-react';
import {
  CHART_PALETTE,
  canTransposeChart,
  chartFitsLimits,
  chartToCells,
  pasteIntoChart,
  removeChartRow,
  removeChartSeries,
  seriesColor,
  transposeChart,
  typeIntoChart,
  withAutoLabels,
  type ChartCell,
  type ChartSpec,
} from '@openartifactsai/slides-core';
import { announce } from '@openartifactsai/editor-kit';
import { Button, cn, isComposingKey } from '@openartifactsai/ui';
import { notANumberMessage } from '@openartifactsai/ui/number-entry';
import { IconButton } from '../components/properties/kit.tsx';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { cellKey, drawnRows, drawsPartly, type CellKey } from '../lib/chart-grid.ts';
import { samePart, type ChartPart } from '../lib/chart-parts.ts';
import { SCRUBBED } from '../lib/number-scrub.ts';
import { pastedCells } from '../lib/table-paste.ts';
import { sayChartTooLarge, type ChartDataEdit } from '../services/chart-data.ts';
import { isCoarsePointer } from '../services/pointer.ts';
import { useChartFocus } from '../state/chart-focus.ts';

/** Undo in a cell with nothing typed takes back the slide's last change. */
const NOTHING_TYPED = { [SCRUBBED]: '' } as const;

const FIELD_CLASS =
  'h-7 w-full min-w-16 bg-transparent px-1.5 text-chrome-fg outline-none placeholder:text-chrome-muted focus:shadow-[inset_0_0_0_2px_var(--color-chrome-accent)] [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:text-base';

interface DataCellProps {
  at: ChartCell;
  name: string;
  /** What the chart holds, as the cell shows it. */
  text: string;
  placeholder?: string;
  className?: string;
  onFocus: () => void;
  /** Takes what was typed when the cell is left. */
  onSave: (text: string) => void;
  /** A move to the cell `rows` and `columns` away; none of either stays, with the cell selected whole. */
  onMove: (rows: number, columns: number) => void;
  /** True when the clipboard went into the chart. */
  onPaste: (event: ClipboardEvent<HTMLInputElement>) => boolean;
}

function DataCell({ at, name, text, placeholder, className, onFocus, onSave, onMove, onPaste }: DataCellProps): ReactNode {
  const [typed, setTyped] = useState<string | null>(null);

  const save = (): void => {
    if (typed === null) return;
    setTyped(null);
    onSave(typed);
  };

  const answer = (key: CellKey, event: KeyboardEvent<HTMLInputElement>): void => {
    // The save key goes on to the page, which saves this cell with the rest.
    if (key.do !== 'save') event.preventDefault();
    switch (key.do) {
      case 'edit':
        event.currentTarget.setSelectionRange(event.currentTarget.value.length, event.currentTarget.value.length);
        return;
      case 'revert':
        event.stopPropagation();
        setTyped(null);
        onMove(0, 0);
        return;
      case 'save':
        save();
        onMove(0, 0);
        return;
      case 'move':
        save();
        onMove(key.rows, key.columns);
    }
  };

  /** A single click takes the cell whole, unless it is being typed in; a double click is the field's own. */
  const takesWhole = (event: MouseEvent): boolean => typed === null && event.detail === 1;

  return (
    <input
      type="text"
      data-cell={`${at.row}-${at.column}`}
      {...(typed === null ? NOTHING_TYPED : {})}
      aria-label={name}
      placeholder={placeholder}
      value={typed ?? text}
      className={cn(FIELD_CLASS, className)}
      onChange={(event) => setTyped(event.target.value === text ? null : event.target.value)}
      onFocus={(event) => {
        event.currentTarget.select();
        onFocus();
      }}
      onBlur={save}
      onMouseUp={(event) => {
        // Releasing on selected text would place the caret in it.
        if (takesWhole(event)) event.preventDefault();
      }}
      onClick={(event) => {
        const field = event.currentTarget;
        if (takesWhole(event) && field.selectionStart === field.selectionEnd) field.select();
      }}
      onKeyDown={(event) => {
        if (isComposingKey(event.nativeEvent)) return;
        const { selectionStart, selectionEnd, value } = event.currentTarget;
        const key = cellKey(event, { start: selectionStart, end: selectionEnd, length: value.length }, typed !== null);
        if (key) answer(key, event);
      }}
      onPaste={(event) => {
        if (onPaste(event)) setTyped(null);
      }}
    />
  );
}

/** Shows while the pointer is over the row or heading it removes, on keyboard focus, and always on a touch screen. */
function RemoveButton({ name, className, onRemove }: { name: string; className?: string; onRemove: () => void }): ReactNode {
  return (
    <IconButton
      noTooltip
      label={uiFormat`Remove ${name}`}
      icon={<X />}
      className={cn('bg-chrome opacity-0 [&>svg]:size-3! focus-visible:opacity-100 group-hover/removable:opacity-100 [@media(pointer:coarse)]:opacity-100', className)}
      onClick={() => {
        onRemove();
        announce(uiFormat`${name} removed`);
      }}
    />
  );
}

interface ChartDataTableProps {
  chart: ChartSpec;
  /** The slide's language, for the decimal sign of the numbers. */
  locale?: string;
  /** Applies an edit. False when the chart would hold too much; `pasted` data says so every time. */
  onEdit: (edit: ChartDataEdit, pasted?: boolean) => boolean;
  /** The part selected on the canvas, which is the cell in use here. */
  picked: ChartPart | null;
  onPick: (part: ChartPart | null) => void;
}

/** Where the focus goes once the table shows the change it follows. */
interface Landing {
  to: ChartCell;
  /** Taken when the chart has no such cell. */
  otherwise: ChartCell;
}

const FIRST_VALUE: ChartCell = { row: 1, column: 1 };

export function ChartDataTable({ chart, locale, onEdit, picked, onPick }: ChartDataTableProps): ReactNode {
  const table = useRef<HTMLTableElement>(null);
  const [landing, setLanding] = useState<Landing | null>(null);
  const [rowInUse, setRowInUse] = useState(1);
  const [view, setView] = useState({ top: 0, rowHeight: 28 });

  const cells = useMemo(() => chartToCells(chart, locale), [chart, locale]);
  const lastRow = chart.categories.length;
  const lastColumn = chart.series.length;
  const round = chart.kind === 'pie' || chart.kind === 'doughnut';
  const rowCount = 1 + lastRow + (chartFitsLimits(lastRow + 1, lastColumn) ? 1 : 0);
  const columnCount = 1 + lastColumn + (chart.kind !== 'pie' && chartFitsLimits(lastRow, lastColumn + 1) ? 1 : 0);
  const { rows, skippedAfter } = drawsPartly(rowCount, columnCount)
    ? drawnRows(rowCount, view.top, rowInUse)
    : { rows: Array.from({ length: rowCount }, (_, row) => ({ row, skipped: 0 })), skippedAfter: 0 };

  useLayoutEffect(() => {
    if (!landing) return;
    const fieldAt = ({ row, column }: ChartCell) => table.current?.querySelector<HTMLInputElement>(`[data-cell="${row}-${column}"]`);
    const field = fieldAt(landing.to) ?? fieldAt(landing.otherwise);
    field?.focus();
    field?.select();
  }, [landing]);

  const asked = useChartFocus((focus) => focus.dataAsked);
  useEffect(() => {
    if (!asked) return;
    useChartFocus.setState({ dataAsked: false });
    // On a touch screen the field would bring up the keyboard over the chart.
    if (isCoarsePointer()) table.current?.scrollIntoView({ block: 'nearest' });
    else land(FIRST_VALUE);
  }, [asked]);

  const drop = useRef(onPick);
  drop.current = onPick;
  useEffect(() => () => drop.current(null), []);

  const partIn = ({ row, column }: ChartCell): ChartPart | null => {
    const series = column - 1;
    if (!chart.series[series] || row > lastRow) return null;
    return row > 0 ? { series, row: row - 1 } : round ? null : { series };
  };

  const land = (to: ChartCell, otherwise = to): void => {
    setRowInUse(to.row);
    setLanding({ to, otherwise });
  };

  const rowName = (row: number): string => cells[row]?.[0] || uiFormat`Row ${row}`;
  const columnName = (column: number): string => cells[0]?.[column] || uiFormat`Column ${column}`;
  const cellName = ({ row, column }: ChartCell): string => {
    if (row === 0) return column === 0 ? uiText('Label') : uiFormat`Name of ${columnName(column)}`;
    return column === 0 ? uiFormat`Name of ${rowName(row)}` : uiFormat`${rowName(row)}, ${columnName(column)}`;
  };

  const save = (at: ChartCell, text: string): void => {
    const type: ChartDataEdit = (current) => typeIntoChart(current, at, [[text]], locale);
    if (type(chart) === chart) announce(notANumberMessage(cellName(at), undefined, { uiText, uiFormat }));
    else onEdit(type);
  };

  const paste = (event: ClipboardEvent<HTMLInputElement>, at: ChartCell): boolean => {
    const block = pastedCells(event.clipboardData.getData('text/plain'), event.clipboardData.getData('text/html'));
    if (!block) return false;
    event.preventDefault();
    if (block === 'over') {
      sayChartTooLarge(true);
      return false;
    }
    const numbers = (one: ChartSpec): number => one.categories.length * one.series.length;
    const filled = onEdit((current) => {
      const next = pasteIntoChart(current, at, block);
      return next && numbers(next) !== numbers(current) ? withAutoLabels(next) : next;
    }, true);
    if (filled) land(at, FIRST_VALUE);
    return filled;
  };

  const dataCell = (row: number, column: number): ReactNode => {
    const at = { row, column };
    const adds = (row > lastRow && column === 0) || (row === 0 && column > lastColumn);
    return (
      <DataCell
        at={at}
        name={cellName(at)}
        text={cells[row]?.[column] ?? ''}
        placeholder={adds ? uiText('Add') : undefined}
        className={cn(column > 0 && 'text-end tabular-nums', row === 0 && 'font-medium', row === 0 && column > 0 && lastColumn > 1 && '[@media(pointer:coarse)]:ps-6')}
        onFocus={() => {
          setRowInUse(row);
          onPick(partIn(at));
        }}
        onSave={(text) => save(at, text)}
        onMove={(down, right) => land({ row: row + down, column: column + right }, at)}
        onPaste={(event) => paste(event, at)}
      />
    );
  };

  /** The cells of the part selected on the canvas: a series down its whole column, or one value. */
  const inUse = (row: number, column: number): string | false =>
    picked !== null && row <= lastRow && samePart(picked, { series: column - 1, row: picked.row === undefined ? undefined : row - 1 }) && 'bg-chrome-accent/10';

  const heading = (column: number): ReactNode => {
    const series = chart.series[column - 1];
    const line = series && !round && !series.sizes ? { boxShadow: `inset 0 -3px ${seriesColor(chart, column - 1)}` } : undefined;
    return (
      <td key={column} className={cn('group/removable relative p-0', inUse(0, column))} style={line}>
        {dataCell(0, column)}
        {series && lastColumn > 1 ? (
          <RemoveButton
            name={columnName(column)}
            className="absolute start-0 top-0.5"
            onRemove={() => {
              onEdit((current) => removeChartSeries(current, column - 1));
              land({ row: 0, column: Math.min(column, lastColumn - 1) });
            }}
          />
        ) : null}
      </td>
    );
  };

  const dataRow = (row: number): ReactNode => (
    <tr aria-rowindex={row + 1} className="group/removable border-t border-chrome-sep">
      <td className="p-0">
        <span className="flex items-center">
          {round && row <= lastRow ? (
            <span
              aria-hidden
              className="ms-1.5 size-2.5 shrink-0 rounded-[2px]"
              style={{ background: chart.series[0]?.points?.[row - 1]?.color ?? CHART_PALETTE[(row - 1) % CHART_PALETTE.length] }}
            />
          ) : null}
          {dataCell(row, 0)}
        </span>
      </td>
      {Array.from({ length: columnCount - 1 }, (_, index) => (
        <td key={index} className={cn('p-0', inUse(row, index + 1))}>
          {dataCell(row, index + 1)}
        </td>
      ))}
      <td className="sticky end-0 w-6 p-0">
        {row <= lastRow && lastRow > 1 ? (
          <RemoveButton
            name={rowName(row)}
            onRemove={() => {
              onEdit((current) => removeChartRow(current, row - 1));
              land({ row: Math.min(row, lastRow - 1), column: 0 });
            }}
          />
        ) : null}
      </td>
    </tr>
  );

  const leftOut = (count: number): ReactNode => (count > 0 ? <tr aria-hidden style={{ height: count * view.rowHeight }} /> : null);

  return (
    <>
      <div
        className="max-h-[32vh] overflow-auto ps-4 [scroll-padding:36px_24px_0_0]"
        onKeyDown={(event) => {
          // From a remove button Tab goes on through the table, not to the next object on the slide.
          if (event.key === 'Tab') event.stopPropagation();
        }}
        onScroll={(event) => {
          const rowHeight = table.current?.rows[0]?.offsetHeight || view.rowHeight;
          const top = Math.floor(event.currentTarget.scrollTop / rowHeight);
          // The rows around the last position reach further than this, so most scrolling draws nothing new.
          if (rowHeight !== view.rowHeight || Math.abs(top - view.top) >= 20) setView({ top, rowHeight });
        }}
      >
        <table ref={table} aria-label={uiText('Chart data')} aria-rowcount={rowCount} className="w-full border-collapse text-xs">
          <tbody>
            {rows.map(({ row, skipped }) =>
              row === 0 ? (
                <tr key={row} aria-rowindex={1} className="sticky top-0 z-1 bg-chrome">
                  {Array.from({ length: columnCount }, (_, column) => heading(column))}
                  <td />
                </tr>
              ) : (
                <Fragment key={row}>
                  {leftOut(skipped)}
                  {dataRow(row)}
                </Fragment>
              ),
            )}
            {leftOut(skippedAfter)}
          </tbody>
        </table>
      </div>
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2 pe-2 ps-4 text-xs text-chrome-muted">
        {uiText('Type or paste data')}
        {chart.kind !== 'pie' ? (
          <Button size="sm" variant="ghost" icon={<ArrowLeftRight className="size-3.5" />} disabled={!canTransposeChart(chart)} onClick={() => {
            onPick(null);
            onEdit(transposeChart);
          }}>
            {uiText('Switch rows and columns')}
          </Button>
        ) : null}
      </div>
    </>
  );
}

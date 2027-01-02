/**
 * The keyboard shortcuts sheet: a dialog of groups, each a list of what a key does and the keys that do it. The editor
 * writes the key labels (its own chord format) and may add a footer, such as a switch for single-key shortcuts.
 */

import { Dialog, hasMarkKey, onApplePlatform, shortcutAloud, useControlLabels, type DialogProps } from '@openartifactsai/ui';
import { Fragment, type ReactNode } from 'react';

/** One row of the sheet. */
export interface SheetRow {
  label: string;
  /** Where it works, shown muted after the label ("on a list line"). */
  where?: string;
  /** The keys as shown, any of which works (or the two ends of a range). */
  keys: readonly string[];
  /** The keys are the two ends of a range, not alternatives. */
  range?: boolean;
  /** The keys are characters typed in the text: shown in a fixed-width face. */
  typed?: boolean;
}

export interface SheetGroup {
  title: string;
  rows: readonly SheetRow[];
}

interface Joiners {
  or: string;
  to: string;
}

const ENGLISH_JOINERS: Joiners = { or: 'or', to: 'to' };

export interface ShortcutsSheetProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  groups: readonly SheetGroup[];
  title?: string;
  footer?: ReactNode;
  /** The words between two keys of a row, in the page's language. */
  joiners?: Joiners;
  /** What gets the focus as the sheet closes; by default what had it before. */
  finalFocus?: DialogProps['finalFocus'];
}

/** Keeps a screen reader from running the words on both sides together; the eye has the gap of the row. */
const PAUSE = <span className="sr-only">{'\u00a0'}</span>;

function SheetKeys({ row, joiners }: { row: SheetRow; joiners: Joiners }): ReactNode {
  const { uiText } = useControlLabels();
  const apple = onApplePlatform();
  return (
    <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
      {row.keys.map((key, index) => {
        const aloud = !row.typed && hasMarkKey(key, apple);
        return (
          <Fragment key={key}>
            {index > 0 ? (
              <>
                {PAUSE}
                <span className="text-[11px] text-fg-muted">{row.range ? joiners.to : joiners.or}</span>
              </>
            ) : null}
            {PAUSE}
            <kbd aria-hidden={aloud || undefined} className={`rounded-[4px] bg-hover px-1.5 py-0.5 text-[12px] leading-4 ${row.typed ? 'font-mono whitespace-pre' : 'font-sans'}`}>
              {key}
            </kbd>
            {aloud ? <span className="sr-only">{shortcutAloud(key, apple, uiText)}</span> : null}
          </Fragment>
        );
      })}
    </span>
  );
}

export function ShortcutsSheet({ open, onOpenChange, groups, title = 'Keyboard shortcuts', footer, finalFocus, joiners = ENGLISH_JOINERS }: ShortcutsSheetProps): ReactNode {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} className="w-[min(48rem,calc(100vw-2rem))]" finalFocus={finalFocus}>
      <div className="max-h-[min(70vh,40rem)] overflow-y-auto pr-1" data-shortcuts-sheet="">
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
          {groups.map((group) => (
            <section key={group.title}>
              <h3 className="mb-1.5 text-[12px] font-semibold text-fg-muted">{group.title}</h3>
              <dl className="flex flex-col">
                {group.rows.map((row) => (
                  <div key={`${row.label}${row.where ?? ''}`} className="flex items-start justify-between gap-3 py-1 text-[13px]">
                    <dt className="min-w-0">
                      {row.label}
                      {row.where ? <span className="text-fg-muted"> · {row.where}</span> : null}
                    </dt>
                    <dd>
                      <SheetKeys row={row} joiners={joiners} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
      {footer}
    </Dialog>
  );
}

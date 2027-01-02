/**
 * The version history panel: every kept version, newest first. Choosing a row
 * puts that version on the page with today's data (choosing it again goes
 * back) and lists what it changed under the row; its menu restores it, names
 * it or writes a note on it. With shared drafts, the open draft heads the
 * list and discarded drafts sit among the versions.
 */

import { uiFormat } from '../i18n/locale.ts';
import { Bookmark, Bot, ChevronRight, LoaderCircle, MoreHorizontal, NotebookPen, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { announce } from '@openartifactsai/editor-kit';
import type { HistoryFileDiff, HistoryVersion } from '@openartifactsai/runtime';
import {
  Button,
  ConfirmDialog,
  IconButton,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  cn,
  diffHunks,
  diffLines,
  diffStats,
  isComposingKey,
  preventRepeatedActivation,
  toast,
  useRenameField,
  type DiffHunk,
} from '@openartifactsai/ui';
import { AutoPublishItem } from '../drafts/AutoPublish.tsx';
import { usePersonName } from '../drafts/people.ts';
import { discardFromHistory, restoreSharedDraft, seeShared, useSharedDraft } from '../drafts/shared-flow.ts';
import { useDatasets } from '../state/datasets.ts';
import { useDocument } from '../state/document.ts';
import { useDrafts } from '../state/drafts.ts';
import {
  DISCARD_LABEL,
  OPEN_DRAFT_LABEL,
  PUBLISHED_LABEL,
  PUBLISHING_LABEL,
  discardedDraftTitle,
  restoreDraftLabel,
} from '../drafts/words.ts';
import { isDraftForArtifact, planSharedPublish, type PastDraftHead } from '@openartifactsai/data-core';
import {
  ADD_NOTE_LABEL,
  CANCEL_NOTE_LABEL,
  CURRENT_VERSION_LABEL,
  EDIT_NOTE_LABEL,
  HISTORY_UNREADABLE_MESSAGE,
  IS_NOW_MESSAGE,
  LOADING_VERSIONS_LABEL,
  MORE_ACTIONS_LABEL,
  NAME_FAILED_MESSAGE,
  NOTE_FAILED_MESSAGE,
  NOTE_REMOVED_MESSAGE,
  NOTE_SAVED_MESSAGE,
  NO_VERSIONS_MESSAGE,
  RENAME_LABEL,
  RESTORE_EARLIER_TITLE,
  RESTORE_THIS_LABEL,
  RESTORING_LABEL,
  SAVE_NOTE_LABEL,
  SAVING_NOTE_LABEL,
  SHOW_CHANGES_LABEL,
  SOMEONE_LABEL,
  TODAYS_DATA_LABEL,
  TOO_MUCH_CHANGED_MESSAGE,
  TRY_AGAIN_LABEL,
  VERSIONS_LABEL,
  VERSIONS_REMOVED_MESSAGE,
  VERSION_CHANGE_LABELS,
  VERSION_HISTORY_LABEL,
  VERSION_MARK_LABELS,
  VERSION_NAME_LABEL,
  datasetTitleOf,
  describeDataVersion,
  describeDraftChanges,
  describeVersionDiffChange,
  describeVersionRowLabel,
  formatVersionDay,
  hadPageBefore,
  historyPathOf,
  listDraftChanges,
  listVersionChanges,
  noteToSave,
  restoreEarlierDescription,
  versionByline,
  versionChangeName,
  versionDiffSides,
  versionsWereRemoved,
  type DraftChange,
  type VersionChange,
} from './describe.ts';
import { restoreAndTell, useRestoreHeld } from './restore.ts';
import { authorNames, nameMaxLength, nameToSave, orderRows, rowTime, rowTitle, rowTooltip, stepRow } from './rows.ts';
import {
  historyCapability,
  keepTypedNote,
  openDraftPage,
  openVersion,
  reloadVersions,
  returnToCurrent,
  setShowChanges,
  setVersionName,
  setVersionNote,
  useVersionHistory,
} from './store.ts';

/** Lines of context around a change. */
const DIFF_CONTEXT_LINES = 2;
/** The avatars a row shows. */
const AVATARS = 3;

/** Who made a row's change: up to three faces and their names, then when. */
function Authors({ people, agent, time }: { people: readonly string[]; agent: boolean; time: string | null }): ReactNode {
  const names = authorNames(people, agent);
  const line = time === null ? names : versionByline(names, time);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-chrome-muted">
      {people.length > 0 || agent ? (
        <span aria-hidden="true" className="flex flex-none -space-x-1">
          {people.slice(0, agent ? AVATARS - 1 : AVATARS).map((name, index) => (
            <span key={index} className="flex size-4 items-center justify-center rounded-full bg-chrome-hover text-[9px] font-semibold uppercase text-chrome-fg">
              {(name || SOMEONE_LABEL).slice(0, 1)}
            </span>
          ))}
          {agent ? <Bot className="size-4" /> : null}
        </span>
      ) : null}
      <span className="truncate" title={line}>
        {line}
      </span>
    </span>
  );
}

/** How far ahead of this clock a draft's change time may be and still be told (clocks differ), ms. */
const DRAFT_WHEN_MS = 600_000;

/** The names of the draft's editors, in the order they are listed. */
function useDraftPeople(editors: readonly string[] | undefined): string[] {
  const first = usePersonName(editors?.[0] ?? '');
  const second = usePersonName(editors?.[1] ?? '');
  return (editors ?? []).map((_, index) => (index === 0 ? first : index === 1 ? second : ''));
}

/** The discarded drafts version history lists (to people who can edit), newest first. */
function useDiscardedDrafts(): PastDraftHead[] {
  const heads = useDrafts((state) => state.heads);
  const on = useSharedDraft((state) => state.on);
  return useMemo(
    () =>
      on
        ? heads
            .filter((head): head is PastDraftHead => head.kind === 'past' && head.what === 'discarded' && isDraftForArtifact(head, null))
            .sort((left, right) => right.at - left.at)
        : [],
    [heads, on],
  );
}

/** A note's text: one line, or whole with its line breaks on the selected row. */
function VersionNote({ note, whole }: { note: string; whole: boolean }): ReactNode {
  return (
    <p dir="auto" className={cn('text-[12px] leading-[18px] text-chrome-muted', whole ? 'whitespace-pre-wrap break-words' : 'truncate')}>
      {note}
    </p>
  );
}

/** The tallest a note field grows before it scrolls, px (12rem). */
const NOTE_FIELD_MAX_PX = 192;

/** A field that grows with its text, up to {@link NOTE_FIELD_MAX_PX}; the caret starts at the end. */
function NoteField({ value, label, readOnly, focus, onChange }: { value: string; label: string; readOnly: boolean; focus: boolean; onChange(value: string): void }): ReactNode {
  const field = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const element = field.current;
    if (element === null) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight + element.offsetHeight - element.clientHeight, NOTE_FIELD_MAX_PX)}px`;
  }, [value]);
  return (
    <textarea
      ref={field}
      rows={2}
      autoFocus={focus}
      aria-label={label}
      placeholder={ADD_NOTE_LABEL}
      value={value}
      readOnly={readOnly}
      onChange={(event) => onChange(event.target.value)}
      onFocus={(event) => event.target.setSelectionRange(event.target.value.length, event.target.value.length)}
      style={{ maxHeight: NOTE_FIELD_MAX_PX }}
      className="w-full resize-none overflow-y-auto rounded-control border border-chrome-line bg-transparent px-2 py-1.5 text-[12px] leading-[18px] text-chrome-fg outline-none placeholder:text-chrome-muted focus-visible:ring-2 focus-visible:ring-chrome-focus"
    />
  );
}

/**
 * A version's note field, under its row: Save or Command/Ctrl+Enter writes it (an empty note removes it), Cancel or
 * Escape closes it unchanged. A note that did not save stays open, with a toast. What is typed is kept until the field closes, so
 * the field comes back with it (and without taking the focus) after the list redraws.
 */
function NoteEditor({ version, onDone }: { version: HistoryVersion; onDone(): void }): ReactNode {
  const [typed] = useState(() => useVersionHistory.getState().typedNotes.get(version.n));
  const [text, setText] = useState(typed ?? version.note ?? '');
  const type = (next: string): void => {
    setText(next);
    keepTypedNote(version.n, next);
  };
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const label = version.note === undefined ? ADD_NOTE_LABEL : EDIT_NOTE_LABEL;
  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (saving) return;
    const note = noteToSave(text, version.note);
    if (note === null) return onDone();
    setSaving(true);
    void setVersionNote(version.n, note).then((saved) => {
      setSaving(false);
      if (!saved) return void toast.add({ title: NOTE_FAILED_MESSAGE, type: 'error' });
      announce(note === '' ? NOTE_REMOVED_MESSAGE : NOTE_SAVED_MESSAGE);
      onDone();
    });
  };
  return (
    <div
      className="px-2 pb-2.5"
      onKeyDown={(event) => {
        if (event.key !== 'Tab' && event.key !== 'F6') event.stopPropagation();
        const saves = event.key === 'Enter' && (event.metaKey || event.ctrlKey);
        if (isComposingKey(event.nativeEvent) || !(saves || event.key === 'Escape')) return;
        event.preventDefault();
        if (saving) return;
        if (saves) form.current?.requestSubmit();
        else onDone();
      }}
    >
      <form ref={form} className="flex flex-col gap-1.5" onSubmit={save}>
        <NoteField value={text} label={label} readOnly={saving} focus={typed === undefined} onChange={type} />
        <div role="group" aria-label={label} className="flex gap-1">
          <Button type="submit" variant="primary" size="sm" aria-busy={saving || undefined} aria-disabled={saving || undefined}>
            {saving ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
            {saving ? SAVING_NOTE_LABEL : SAVE_NOTE_LABEL}
          </Button>
          <Button variant="ghost" size="sm" disabled={saving} onClick={onDone}>
            {CANCEL_NOTE_LABEL}
          </Button>
        </div>
      </form>
    </div>
  );
}

interface RowAction {
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  /** It puts the focus somewhere itself, so the menu does not give it back to its button. */
  takesFocus?: boolean;
  run(): void;
}

/** Where a row's menu is open: at its button, or at the point of a right-click. */
interface RowMenuState {
  open: boolean;
  at?: { x: number; y: number };
}

const CLOSED: RowMenuState = { open: false };

/** A row's menu button: shown on hover or focus, and always (`stays`) where nothing is hovered. */
function RowMenu({ menu, onMenu, actions, stays }: { menu: RowMenuState; onMenu(menu: RowMenuState): void; actions: readonly RowAction[]; stays: boolean }): ReactNode {
  const taken = useRef(false);
  if (actions.length === 0) return null;
  return (
    <span className="absolute end-1 top-1">
      <Menu
        align="end"
        open={menu.open}
        onOpenChange={(open) => {
          if (open) taken.current = false;
          onMenu({ open });
        }}
        finalFocus={() => !taken.current}
        {...(menu.at === undefined ? {} : { at: menu.at })}
        trigger={
          <IconButton
            size="sm"
            label={MORE_ACTIONS_LABEL}
            data-row-menu=""
            icon={<MoreHorizontal className="size-3.5" aria-hidden="true" />}
            className={cn(
              'opacity-0 group-hover/version:opacity-100 group-focus-within/version:opacity-100 aria-expanded:opacity-100',
              stays && '[@media(hover:none)]:opacity-100 [@media(pointer:coarse)]:opacity-100',
            )}
          />
        }
      >
        {actions.map((action) => (
          <MenuItem
            key={action.label}
            icon={action.icon}
            disabled={action.disabled}
            onSelect={() => {
              taken.current = action.takesFocus === true;
              action.run();
            }}
          >
            {action.label}
          </MenuItem>
        ))}
      </Menu>
    </span>
  );
}

const ROW_BUTTON_CLASS =
  'flex w-full min-w-0 flex-col gap-0.5 rounded-md py-1.5 ps-2 pe-9 text-start outline-none hover:bg-chrome-hover focus-visible:ring-2 focus-visible:ring-chrome-focus';

function Title({ text, named, tag }: { text: string; named?: boolean; tag: string | null }): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-2 text-[13px] text-chrome-fg">
      {named === true ? <Bookmark className="size-3 flex-none fill-current" aria-hidden="true" /> : null}
      <span className={cn('truncate', named === true && 'font-medium')}>{text}</span>
      {tag === null ? null : <span className="flex-none text-[11px] text-chrome-muted">{tag}</span>}
    </span>
  );
}

/** Keeps the selected row in sight, again when it grows a line of its own (`grown`). */
function useInSight(selected: boolean, grown = false): React.RefObject<HTMLLIElement | null> {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView({ block: 'nearest' });
  }, [selected, grown]);
  return row;
}

/** Whether a changed document's lines are compared, and the hunks then. */
function ChangeDiff({ change, name, diff }: { change: VersionChange; name: string; diff: HistoryFileDiff | undefined }): ReactNode {
  const [open, setOpen] = useState(false);
  const hunks = useMemo(() => {
    if (diff === undefined || diff.binary === true || diff.tooLarge === true) return null;
    const [was, now] = versionDiffSides(change.path, diff.before, diff.after);
    return diffHunks(diffLines(was, now), DIFF_CONTEXT_LINES);
  }, [change.path, diff]);
  const tally = hunks === null ? null : diffStats(hunks.flatMap((hunk) => hunk.lines));
  return (
    <div className="flex flex-col gap-1.5" data-version-change={change.path}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={describeVersionDiffChange(name, change.kind, tally)}
        onClick={() => setOpen(!open)}
        onKeyDown={preventRepeatedActivation}
        className="flex items-center justify-between gap-2 rounded-md text-[12px] text-chrome-muted outline-none focus-visible:ring-2 focus-visible:ring-chrome-focus"
      >
        <span className="flex min-w-0 items-center gap-1">
          <ChevronRight className={cn('size-3 flex-none transition-transform', open && 'rotate-90')} aria-hidden="true" />
          <span className="truncate">{name}</span>
        </span>
        <span aria-hidden="true" className="flex gap-1.5">
          {change.kind === 'edited' ? null : <span>{VERSION_CHANGE_LABELS[change.kind]}</span>}
          {tally !== null && tally.added > 0 ? <span className="text-success">+{tally.added}</span> : null}
          {tally !== null && tally.removed > 0 ? <span className="text-danger">{'\u2212'}{tally.removed}</span> : null}
        </span>
      </button>
      {!open || diff === undefined ? null : hunks === null ? <p className="text-[12px] text-chrome-muted">{TOO_MUCH_CHANGED_MESSAGE}</p> : <DiffLines hunks={hunks} />}
    </div>
  );
}

function DiffLines({ hunks }: { hunks: readonly DiffHunk[] }): ReactNode {
  return (
    <>
      {hunks.map((hunk, index) => (
        <pre key={index} className="overflow-x-auto rounded-md border border-chrome-line font-mono text-[11px] leading-[17px]">
          {hunk.lines.map((line, lineIndex) => {
            const mark = line.op === ' ' ? null : line.op;
            return (
              <span
                key={lineIndex}
                className={cn('block min-w-max whitespace-pre px-2', mark === '+' && 'bg-success/10', mark === '-' && 'bg-danger/10', mark === null && 'text-chrome-muted')}
              >
                {mark !== null ? (
                  <span className={cn('inline-block w-3 select-none', mark === '+' ? 'text-success' : 'text-danger')}>
                    <span aria-hidden="true">{mark === '+' ? '+' : '−'}</span>
                    <span className="sr-only">{VERSION_MARK_LABELS[mark]}</span>
                  </span>
                ) : (
                  <span className="inline-block w-3" />
                )}
                {line.text + '\n'}
              </span>
            );
          })}
        </pre>
      ))}
    </>
  );
}

interface VersionReads {
  diffs: Map<string, HistoryFileDiff>;
  pageBefore: boolean | undefined;
}

/** Reads each change's before and after, and what the dashboard held before the version. */
function useVersionReads(version: HistoryVersion, changes: readonly VersionChange[]): VersionReads | null {
  const [reads, setReads] = useState<VersionReads | null>(null);
  useEffect(() => {
    const history = historyCapability();
    if (history === null) return;
    let live = true;
    setReads(null);
    const diffs = Promise.all(
      changes.map((change) =>
        history.diff(version.n, historyPathOf(change.path)).then(
          (diff): [string, HistoryFileDiff] | null => [change.path, diff],
          () => null,
        ),
      ),
    );
    const files = history.files(version.n).then(
      (listing) => hadPageBefore(version, Object.keys(listing)),
      () => undefined,
    );
    void Promise.all([diffs, files]).then(([found, pageBefore]) => {
      if (live) setReads({ diffs: new Map(found.filter((entry): entry is [string, HistoryFileDiff] => entry !== null)), pageBefore });
    });
    return () => {
      live = false;
    };
  }, [version, changes]);
  return reads;
}

/** What a version changed, under its row. */
function VersionChanges({ version }: { version: HistoryVersion }): ReactNode {
  const changes = useMemo(() => listVersionChanges(version), [version]);
  const reads = useVersionReads(version, changes);
  const titles = useMemo(() => {
    const found: Record<string, string> = {};
    for (const [path, diff] of reads?.diffs ?? []) {
      const title = datasetTitleOf(diff.after) || datasetTitleOf(diff.before);
      if (title !== '') found[path] = title;
    }
    return found;
  }, [reads]);
  if (reads === null) return <LoaderCircle className="mx-2 mb-2 size-4 animate-spin text-chrome-muted" aria-hidden="true" />;
  return (
    <div className="flex flex-col gap-1.5 px-2 pb-2.5">
      {changes.map((change) => (
        <ChangeDiff key={change.path} change={change} name={versionChangeName(change, titles)} diff={reads.diffs.get(change.path)} />
      ))}
    </div>
  );
}

/** Restore under the selected row, with the note on its data: for a bar over the page too narrow to hold them. */
function RestoreInRow({ n }: { n: number }): ReactNode {
  const restoring = useVersionHistory((state) => state.restoring);
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
      <Button size="sm" data-version-restore={n} disabled={restoring} aria-busy={restoring || undefined} onClick={() => void restoreAndTell(n)}>
        {restoring ? RESTORING_LABEL : RESTORE_THIS_LABEL}
      </Button>
      <span className="text-[12px] text-chrome-muted">{TODAYS_DATA_LABEL}</span>
    </div>
  );
}

/** A version's name, typed over its title: Enter and leaving keep it, Escape does not. */
function NameField({ version, onEnd }: { version: HistoryVersion; onEnd(refocus: boolean): void }): ReactNode {
  const field = useRef<HTMLInputElement>(null);
  const ended = useRef(false);
  const current = version.name ?? '';
  const end = (keep: boolean, refocus = false): void => {
    if (ended.current) return;
    ended.current = true;
    const name = keep ? nameToSave(field.current?.value ?? current, version.name) : null;
    if (name !== null)
      void setVersionName(version.n, name).then((saved) => {
        if (!saved) toast.add({ title: NAME_FAILED_MESSAGE, type: 'error', timeout: 10_000 });
      });
    onEnd(refocus);
  };
  const renaming = useRenameField(field, current, end);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const key = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Tab' && event.key !== 'F6') event.stopPropagation();
    if (isComposingKey(event.nativeEvent) || (event.key !== 'Enter' && event.key !== 'Escape')) return;
    event.preventDefault();
    end(event.key === 'Enter', true);
  };
  return (
    <input
      ref={field}
      defaultValue={current}
      maxLength={nameMaxLength(version.name)}
      placeholder={VERSION_NAME_LABEL}
      aria-label={VERSION_NAME_LABEL}
      onKeyDown={key}
      {...renaming}
      className="mx-2 my-1.5 rounded-control border border-chrome-line bg-transparent px-2 py-1 text-[13px] text-chrome-fg outline-none focus-visible:ring-2 focus-visible:ring-chrome-focus"
    />
  );
}

interface VersionRowProps {
  version: HistoryVersion;
  versions: readonly HistoryVersion[];
  now: number;
  held: boolean;
}

function VersionRow({ version, versions, now, held }: VersionRowProps): ReactNode {
  const at = Date.parse(version.at);
  const when = formatVersionDay(at, now);
  const current = version.current === true;
  const restored = version.restoredFrom === undefined ? undefined : versions.find((item) => item.n === version.restoredFrom);
  const restoredAt = restored === undefined ? undefined : Date.parse(restored.at);
  const title = rowTitle(version, { restoredAt, now });
  const looked = usePersonName(version.author.kind === 'person' ? version.author.id : '');
  const people = version.author.kind === 'person' ? [version.author.name || looked] : [];
  const agent = version.author.kind === 'agent';
  const time = title.kind === 'time' ? null : rowTime(at, now);
  const selected = useVersionHistory((state) => state.opened === version.n);
  const shown = useVersionHistory((state) => (state.shown?.n === version.n ? state.shown : null));
  const renaming = useVersionHistory((state) => state.renaming === version.n);
  const showChanges = useVersionHistory((state) => state.showChanges);
  const canRestore = useVersionHistory((state) => state.canRestore);
  const restoring = useVersionHistory((state) => state.restoring);
  const draftWaits = useSharedDraft((state) => state.view.ready);
  const datasets = useDatasets((state) => state.datasets);
  const isNow = current || shown?.same === true;
  const offered = canRestore && !isNow && !held;
  const tooltip = rowTooltip(
    describeDataVersion(version, {
      restoredAt,
      titles: Object.fromEntries(datasets.map((dataset) => [`datasets/${dataset.id}`, dataset.title])),
      oldest: versions[versions.length - 1]?.n === version.n,
      now,
    }),
    isNow,
  );
  const restoreInBar = useVersionHistory((state) => state.restoreInBar);
  const restoresHere = selected && offered && !restoreInBar && shown?.loading === false;
  const row = useInSight(selected, restoresHere);
  const button = useRef<HTMLButtonElement>(null);
  // Leaving the version from the bar over the page takes the bar's focus with it: the row it was gets it.
  useEffect(() => {
    if (!selected) return;
    const main = button.current;
    return () => {
      if (document.hasFocus() && document.activeElement === document.body) main?.focus({ preventScroll: true });
    };
  }, [selected]);
  const refocus = useRef(false);
  const [menu, setMenu] = useState(CLOSED);
  const [editingNote, setEditingNote] = useState(() => useVersionHistory.getState().typedNotes.has(version.n));
  useEffect(() => {
    if (renaming || editingNote || !refocus.current) return;
    refocus.current = false;
    const nowhere = document.activeElement === null || document.activeElement === document.body;
    if (nowhere && document.hasFocus()) button.current?.focus();
  }, [renaming, editingNote]);
  const closeNote = (): void => {
    keepTypedNote(version.n, null);
    refocus.current = true;
    setEditingNote(false);
  };
  // The version on the page has been looked at: it restores without asking.
  const asksFirst = shown === null || shown.loading;
  const actions: RowAction[] = canRestore
    ? [
        ...(offered
          ? [
              {
                label: RESTORE_THIS_LABEL,
                icon: <RotateCcw className="size-3.5" />,
                disabled: restoring,
                takesFocus: asksFirst,
                run: () => {
                  if (asksFirst) useVersionHistory.setState({ confirming: version.n });
                  else void restoreAndTell(version.n);
                },
              },
            ]
          : []),
        { label: RENAME_LABEL, icon: <Pencil className="size-3.5" />, takesFocus: true, run: () => useVersionHistory.setState({ renaming: version.n }) },
        {
          label: version.note === undefined ? ADD_NOTE_LABEL : EDIT_NOTE_LABEL,
          icon: <NotebookPen className="size-3.5" />,
          takesFocus: true,
          run: () => setEditingNote(true),
        },
      ]
    : [];
  return (
    <li
      ref={row}
      className={cn('group/version relative flex flex-col rounded-md', selected && 'bg-chrome-hover')}
      onContextMenu={(event) => {
        if (actions.length === 0 || (event.target as Element).closest('input, textarea') !== null) return;
        event.preventDefault();
        setMenu({ open: true, at: { x: event.clientX, y: event.clientY } });
      }}
    >
      {renaming ? (
        <NameField
          version={version}
          onEnd={(back) => {
            refocus.current = back;
            useVersionHistory.setState({ renaming: null });
          }}
        />
      ) : (
        <>
          <button
            ref={button}
            type="button"
            data-version={version.n}
            data-row-main=""
            aria-pressed={selected}
            aria-label={describeVersionRowLabel(title.kind === 'time' ? when : `${title.text}, ${when}`, current, authorNames(people, agent))}
            title={tooltip}
            onClick={() => {
              if (selected) return returnToCurrent();
              // The artifact as it is now: the published one, not the draft.
              if (current) seeShared(false);
              openVersion(version.n);
            }}
            onKeyDown={preventRepeatedActivation}
            className={ROW_BUTTON_CLASS}
          >
            <Title text={title.text} named={title.kind === 'name'} tag={current ? (draftWaits ? PUBLISHED_LABEL : CURRENT_VERSION_LABEL) : null} />
            <Authors people={people} agent={agent} time={time} />
          </button>
          <RowMenu menu={menu} onMenu={setMenu} actions={actions} stays={selected || current} />
        </>
      )}
      {editingNote ? (
        <NoteEditor version={version} onDone={closeNote} />
      ) : version.note !== undefined ? (
        <div className="-mt-1 px-2 pb-1.5" data-version-note={version.n}>
          <VersionNote note={version.note} whole={selected} />
        </div>
      ) : null}
      {restoresHere ? <RestoreInRow n={version.n} /> : null}
      {selected && shown?.same === true ? <p className="px-2 pb-2 text-[12px] text-chrome-muted">{IS_NOW_MESSAGE}</p> : null}
      {selected && showChanges ? <VersionChanges version={version} /> : null}
    </li>
  );
}

/** What publishing the shared draft would change, against the published documents. */
function useDraftChanges(): { changes: DraftChange[]; titles: Record<string, string>; pageBefore: boolean } {
  const docs = useSharedDraft((state) => state.view.docs);
  const live = useDocument((state) => state.documents);
  const content = useDocument((state) => state.content);
  return useMemo(() => {
    const changes = listDraftChanges(planSharedPublish(docs).write, live);
    const titles: Record<string, string> = {};
    for (const change of changes) {
      const title = datasetTitleOf(change.after) || datasetTitleOf(change.before);
      if (title !== '') titles[change.path] = title;
    }
    return { changes, titles, pageBefore: content.files.length > 0 };
  }, [docs, live, content]);
}

/** What publishing the draft would change, under its row. */
function DraftChanges({ changes, titles }: { changes: readonly DraftChange[]; titles: Record<string, string> }): ReactNode {
  return (
    <div className="flex flex-col gap-1.5 px-2 pb-2.5">
      {changes.map((change) => (
        <ChangeDiff
          key={change.path}
          change={change}
          name={versionChangeName(change, titles)}
          diff={{ path: change.path, n: 0, op: change.kind === 'added' ? 'added' : 'edited', before: change.before, after: change.after }}
        />
      ))}
    </div>
  );
}

/** The shared draft's row at the top of the list: when it last changed and who changed it. */
function OpenDraftRow({ now }: { now: number }): ReactNode {
  const head = useSharedDraft((state) => state.view.head);
  const publishing = useSharedDraft((state) => state.publishing !== null);
  const looks = useSharedDraft((state) => state.looks);
  const selected = useVersionHistory((state) => state.draftOpened);
  const showChanges = useVersionHistory((state) => state.showChanges);
  const people = useDraftPeople(head?.editors);
  const { changes, titles, pageBefore } = useDraftChanges();
  const row = useInSight(selected);
  const [menu, setMenu] = useState(CLOSED);
  if (head === null) return null;
  const agent = head.agent === true;
  const changed = head.changed !== undefined && head.changed <= now + DRAFT_WHEN_MS ? formatVersionDay(head.changed, now) : null;
  const tag = publishing ? PUBLISHING_LABEL : changed !== null ? OPEN_DRAFT_LABEL : null;
  const who = people.length === 0 && !agent ? '' : authorNames(people, agent);
  const label = changed === null ? describeVersionRowLabel(OPEN_DRAFT_LABEL, false, who) : who === '' ? uiFormat`${changed}, draft` : uiFormat`${changed}, draft, ${who}`;
  const actions: RowAction[] = publishing || looks ? [] : [{ label: DISCARD_LABEL, icon: <Trash2 className="size-3.5" />, run: discardFromHistory }];
  return (
    <li
      ref={row}
      className={cn('group/version relative flex flex-col rounded-md', selected && 'bg-chrome-hover')}
      data-open-draft=""
      onContextMenu={(event) => {
        if (actions.length === 0) return;
        event.preventDefault();
        setMenu({ open: true, at: { x: event.clientX, y: event.clientY } });
      }}
    >
      <button
        type="button"
        data-row-main=""
        aria-pressed={selected}
        aria-label={label}
        title={describeDraftChanges(changes, { titles, pageBefore })}
        onClick={() => {
          if (publishing) return;
          openDraftPage(!selected);
          if (!selected) seeShared(true);
        }}
        onKeyDown={preventRepeatedActivation}
        className={ROW_BUTTON_CLASS}
      >
        <Title text={changed ?? OPEN_DRAFT_LABEL} tag={tag} />
        {who === '' ? null : <Authors people={people} agent={agent} time={null} />}
      </button>
      <RowMenu menu={menu} onMenu={setMenu} actions={actions} stays={selected} />
      {selected && showChanges ? <DraftChanges changes={changes} titles={titles} /> : null}
    </li>
  );
}

/** A discarded draft's row; its menu puts the draft back. */
function DiscardedDraftRow({ draft, now }: { draft: PastDraftHead; now: number }): ReactNode {
  const name = usePersonName(draft.by) || authorNames([], false);
  const restoring = useSharedDraft((state) => state.restoringIds.has(draft.id));
  const when = formatVersionDay(draft.at, now);
  const [menu, setMenu] = useState(CLOSED);
  const actions: RowAction[] = [{ label: restoreDraftLabel(when), icon: <RotateCcw className="size-3.5" />, disabled: restoring, run: () => void restoreSharedDraft(draft) }];
  return (
    <li
      className="group/version relative flex flex-col"
      data-draft={draft.id}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu({ open: true, at: { x: event.clientX, y: event.clientY } });
      }}
    >
      <button type="button" data-row-main="" aria-busy={restoring || undefined} onClick={() => setMenu({ open: true })} onKeyDown={preventRepeatedActivation} className={ROW_BUTTON_CLASS}>
        <Title text={discardedDraftTitle(name)} tag={restoring ? RESTORING_LABEL : null} />
        <span className="truncate text-[12px] text-chrome-muted">{when}</span>
      </button>
      <RowMenu menu={menu} onMenu={setMenu} actions={actions} stays={false} />
    </li>
  );
}

/** When the focused row leaves the list, the focus goes to the row now in its place. */
function useRowFocus(): { list: React.RefObject<HTMLUListElement | null>; onFocus(target: EventTarget): void; onKeyDown(event: KeyboardEvent): void } {
  const list = useRef<HTMLUListElement>(null);
  const last = useRef<{ row: HTMLElement; index: number } | null>(null);
  const rows = (): HTMLElement[] => [...(list.current?.querySelectorAll<HTMLElement>('[data-row-main]') ?? [])];
  useLayoutEffect(() => {
    const held = last.current;
    if (held === null || held.row.isConnected) return;
    last.current = null;
    if (document.activeElement !== document.body) return;
    const now = rows();
    now[Math.min(held.index, now.length - 1)]?.focus();
  });
  return {
    list,
    onFocus: (target) => {
      const index = rows().indexOf(target as HTMLElement);
      last.current = index < 0 ? null : { row: target as HTMLElement, index };
    },
    onKeyDown: (event) => {
      const all = rows();
      const next = stepRow(all.indexOf(event.target as HTMLElement), all.length, event.key);
      if (next === null) return;
      event.preventDefault();
      all[next]?.focus();
    },
  };
}

/** "Restore this earlier version?", asked for a row that is not the version on the page. */
function RestoreQuestion({ versions, now, held }: { versions: readonly HistoryVersion[]; now: number; held: boolean }): ReactNode {
  const confirming = useVersionHistory((state) => state.confirming);
  const asked = useRef<number | null>(null);
  const confirmed = useRef(false);
  if (confirming !== null) asked.current = confirming;
  const version = versions.find((item) => item.n === asked.current);
  const open = confirming !== null && !held && version !== undefined;
  // Something took hold of the page, or the version went: the question goes away unanswered.
  useEffect(() => {
    if (confirming !== null && !open) useVersionHistory.setState({ confirming: null });
  }, [confirming, open]);
  useEffect(() => {
    if (confirming !== null) confirmed.current = false;
  }, [confirming]);
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) useVersionHistory.setState({ confirming: null });
      }}
      title={RESTORE_EARLIER_TITLE}
      description={version === undefined ? '' : restoreEarlierDescription(formatVersionDay(Date.parse(version.at), now))}
      confirmLabel={RESTORE_THIS_LABEL}
      initialFocus="cancel"
      finalFocus={() => {
        const row = document.querySelector<HTMLElement>(`[data-version="${asked.current}"]`);
        return confirmed.current ? row : (row?.parentElement?.querySelector<HTMLElement>('[data-row-menu]') ?? row);
      }}
      onConfirm={() => {
        confirmed.current = true;
        if (asked.current !== null) void restoreAndTell(asked.current);
      }}
    />
  );
}

function VersionList({ versions, now }: { versions: readonly HistoryVersion[]; now: number }): ReactNode {
  const held = useRestoreHeld();
  const draftOpen = useSharedDraft((state) => state.view.ready);
  const discarded = useDiscardedDrafts();
  const rows = useMemo(() => orderRows(versions, discarded), [versions, discarded]);
  const focus = useRowFocus();
  const none = versions.length === 0 || (versions.length === 1 && versions[0]!.current === true);
  if (none && !draftOpen && discarded.length === 0)
    return (
      <p role="note" className="p-4 text-[12px] text-chrome-muted">
        {NO_VERSIONS_MESSAGE}
      </p>
    );
  return (
    <>
      <ul
        ref={focus.list}
        aria-label={VERSIONS_LABEL}
        className="flex flex-col gap-0.5 px-2 pb-2"
        onFocus={(event) => focus.onFocus(event.target)}
        onKeyDown={focus.onKeyDown}
      >
        {draftOpen ? <OpenDraftRow now={now} /> : null}
        {rows.map((row) =>
          row.kind === 'version' ? (
            <VersionRow key={row.version.n} version={row.version} versions={versions} now={now} held={held} />
          ) : (
            <DiscardedDraftRow key={row.draft.id} draft={row.draft} now={now} />
          ),
        )}
      </ul>
      {versionsWereRemoved(versions) ? <p className="px-4 pb-4 text-[11px] text-chrome-muted">{VERSIONS_REMOVED_MESSAGE}</p> : null}
      <RestoreQuestion versions={versions} now={now} held={held} />
    </>
  );
}

/** The panel's own menu: whether the selected row lists its changes, and Auto-publish. */
function PanelMenu(): ReactNode {
  const showChanges = useVersionHistory((state) => state.showChanges);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex justify-end px-2 pt-1">
      <Menu
        align="end"
        open={open}
        onOpenChange={setOpen}
        trigger={<IconButton ref={button} size="sm" label={MORE_ACTIONS_LABEL} data-history-menu="" icon={<MoreHorizontal className="size-4" aria-hidden="true" />} />}
      >
        <MenuCheckboxItem checked={showChanges} onCheckedChange={setShowChanges}>
          {SHOW_CHANGES_LABEL}
        </MenuCheckboxItem>
        <AutoPublishItem returnTo={() => button.current} close={() => setOpen(false)} />
      </Menu>
    </div>
  );
}

function Loading(): ReactNode {
  return (
    <div role="status" className="flex flex-col gap-3 px-4 py-2">
      <span className="sr-only">{LOADING_VERSIONS_LABEL}</span>
      {[0, 1, 2, 3].map((row) => (
        <span key={row} aria-hidden="true" className="flex animate-pulse flex-col gap-1.5">
          <span className="h-3 w-2/3 rounded bg-chrome-hover" />
          <span className="h-2.5 w-1/3 rounded bg-chrome-hover" />
        </span>
      ))}
    </div>
  );
}

export function HistoryPanel(): ReactNode {
  const versions = useVersionHistory((state) => state.versions);
  const failed = useVersionHistory((state) => state.failed);
  const now = Date.now();
  const escape = (event: KeyboardEvent<HTMLDivElement>): void => {
    // A menu or a question over the panel draws outside it: its Escape is its own.
    if (event.key !== 'Escape' || event.defaultPrevented || isComposingKey(event.nativeEvent) || !event.currentTarget.contains(event.target as Node)) return;
    if (useVersionHistory.getState().shown === null) return;
    event.preventDefault();
    returnToCurrent();
  };
  return (
    <div role="group" aria-label={VERSION_HISTORY_LABEL} className="@container flex min-h-0 flex-1 flex-col" onKeyDown={escape}>
      <PanelMenu />
      {versions !== null ? (
        <VersionList versions={versions} now={now} />
      ) : failed ? (
        <div role="alert" className="flex flex-col items-start gap-2 p-4">
          <p className="text-[12px] text-chrome-muted">{HISTORY_UNREADABLE_MESSAGE}</p>
          <Button
            size="sm"
            onClick={() => {
              useVersionHistory.setState({ failed: false });
              void reloadVersions();
            }}
          >
            {TRY_AGAIN_LABEL}
          </Button>
        </div>
      ) : (
        <Loading />
      )}
    </div>
  );
}

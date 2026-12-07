/**
 * The tabs card at the top left of the page: ☰ with the open tab's name, which opens the tab list with new tab, import,
 * deleted tabs and where the tabs show. While the tabs show beside the text the name is gone: "Tabs" folds out of ☰ on
 * hover or focus, and the menu only says where they show.
 */
import { ChromeButton, ChromeDivider, ChromePopover, PanelEdge, usePanelWidth } from '@openartifactsai/editor-kit/react';
import { cn, SwitchInput } from '@openartifactsai/ui';
import { ArchiveRestore, ChevronDown, FileUp, Menu, Plus } from 'lucide-react';
import { type ReactNode, useId, useMemo } from 'react';
import { MD_QUERY, useMedia } from '../app/media.ts';
import { useDisplay, useDocs } from '../app/store.ts';
import { writeDisplay } from '../page/display.ts';
import { createTab } from './actions.ts';
import { pickFilesToImport } from './import-file.ts';
import { setTabsUi, useTabsUi } from './state.ts';
import { TabList, useTabsFitOnPage } from './TabList.tsx';
import { displayNames, tabTree } from './tree.ts';

const close = () => setTabsUi({ pickerOpen: false });

const PANEL_WIDTH = 288;
const PANEL_MIN = 224;
const PANEL_MAX = 480;

/** What a doc of one unnamed tab calls it: not worth keeping on the card. */
const LONE_BLANK_TAB = 'Tab 1';

const FOLD_SHUT =
  'grid-cols-[0fr] opacity-0 delay-150 group-hover/readout:grid-cols-[1fr] group-hover/readout:opacity-100 group-hover/readout:delay-0 group-focus-visible/readout:grid-cols-[1fr] group-focus-visible/readout:opacity-100 group-focus-visible/readout:delay-0 group-data-[popup-open]/readout:grid-cols-[1fr] group-data-[popup-open]/readout:opacity-100 group-data-[popup-open]/readout:delay-0';

export function TabPicker(): ReactNode {
  const files = useDocs(state => state.project?.files);
  const activeTab = useDocs(state => state.activeTab);
  const writable = useDocs(state => state.writable);
  const open = useTabsUi(state => state.pickerOpen);
  const panel = usePanelWidth('docs.tabs.width', PANEL_WIDTH, PANEL_MIN, PANEL_MAX, typeof window === 'undefined' ? Infinity : window.innerWidth - 32);
  const names = useMemo(() => displayNames(tabTree(files ?? [])), [files]);
  // Someone who can't change where the tabs show still gets the list.
  const onPage = useTabsOnPage() && writable;
  const name = !onPage && activeTab ? names.get(activeTab) : undefined;
  const held = name !== undefined && (names.size > 1 || name !== LONE_BLANK_TAB);

  const trigger = (
    <ChromeButton
      aria-label={name ? `${name}, tabs` : 'Tabs'}
      title="Document tabs"
      data-testid="tabs-trigger"
      className="group/readout min-w-0 max-w-64 shrink gap-0 px-2 data-[popup-open]:bg-chrome-hover"
    >
      <Menu className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
      <span
        data-card-fold={held ? 'held-open' : 'shut-at-rest'}
        className={cn('-mr-1.5 grid transition-[grid-template-columns,opacity] duration-150 ease-out motion-reduce:transition-none', held ? 'grid-cols-[1fr]' : FOLD_SHUT)}
      >
        <span className="min-w-0 overflow-hidden">
          <span className="flex w-max items-center gap-1 pl-1.5 pr-0.5">
            <span className="min-w-0 max-w-40 truncate font-medium">{name ?? 'Tabs'}</span>
            <ChevronDown className="size-3.5 shrink-0 text-chrome-muted" strokeWidth={2} />
          </span>
        </span>
      </span>
    </ChromeButton>
  );

  return (
    <ChromePopover
      trigger={trigger}
      side="bottom"
      align="start"
      gap={6}
      label="Tabs panel"
      open={open}
      onOpenChange={next => {
        setTabsUi(state => ({ pickerOpen: next, ...(next ? { error: null } : { renaming: null }) }));
      }}
      className="relative flex max-h-[min(32rem,calc(100vh-8rem))] max-w-[calc(100vw-2rem)] flex-col"
      style={onPage ? undefined : { width: panel.width }}
    >
      {onPage ? <ShowOnPageRow /> : <TabsMenu writable={writable} />}
      {onPage ? null : <PanelEdge label="Resize tabs panel" side="right" width={panel.width} min={PANEL_MIN} max={PANEL_MAX} onResize={panel.resize} onReset={panel.reset} />}
    </ChromePopover>
  );
}

/** The tabs show beside the text (TabsAside). */
function useTabsOnPage(): boolean {
  const display = useDisplay();
  const fits = useTabsFitOnPage();
  const wide = useMedia(MD_QUERY);
  return display.tabsLocation === 'left' && fits && wide;
}

/** The tab list and what can be done with tabs. */
function TabsMenu({ writable }: { writable: boolean }): ReactNode {
  return (
    <>
      <TabList onOpened={close} className="min-h-0 overflow-y-auto overscroll-contain" />
      <TabsError />
      {writable ? (
        <>
          <ChromeButton className="w-full justify-start gap-2 px-2 text-chrome-muted" onClick={() => void createTab()}>
            <Plus className="size-4" strokeWidth={1.75} />
            New tab…
          </ChromeButton>
          <ChromeButton
            className="w-full justify-start gap-2 px-2 text-chrome-muted"
            onClick={() => {
              close();
              pickFilesToImport();
            }}
          >
            <FileUp className="size-4" strokeWidth={1.75} />
            Import file…
          </ChromeButton>
          <ChromeButton
            className="w-full justify-start gap-2 px-2 text-chrome-muted"
            data-testid="tabs-deleted-row"
            onClick={() => setTabsUi({ pickerOpen: false, renaming: null, deletedOpen: true })}
          >
            <ArchiveRestore className="size-4" strokeWidth={1.75} />
            Deleted tabs
          </ChromeButton>
          <ChromeDivider vertical={false} />
          <ShowOnPageRow />
        </>
      ) : null}
    </>
  );
}

/** The last tab write that failed, under the list. */
export function TabsError(): ReactNode {
  const error = useTabsUi(state => state.error);
  if (!error) return null;
  return (
    <div role="alert" className="px-2 pt-1 text-[12px] leading-4 text-danger">
      {error}
    </div>
  );
}

/** "Show on page": the tabs as a list beside the text instead of in this menu. */
function ShowOnPageRow(): ReactNode {
  const display = useDisplay();
  const fits = useTabsFitOnPage();
  const labelId = useId();
  const noteId = useId();
  const on = display.tabsLocation === 'left';
  const note = on && !fits ? 'Tabs show beside the text once this Doc has two tabs or two headings.' : null;
  return (
    <div>
      <label className="flex h-8 cursor-default items-center justify-between gap-3 rounded-[8px] px-2.5 text-[14px] hover:bg-chrome-hover">
        <span id={labelId} className="min-w-0 truncate">
          Show on page
        </span>
        <SwitchInput aria-label="Show on page" checked={on} onChange={next => void writeDisplay('tabsLocation', next ? 'left' : 'menu')} />
      </label>
      {note ? (
        <p id={noteId} className={cn('px-2.5 pb-1 text-[12px] leading-4 text-chrome-muted')}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** The same "New tab…" row under the list beside the text. */
export function NewTabButton(): ReactNode {
  const busy = useTabsUi(state => state.busy);
  return (
    <ChromeButton className="mt-1 w-full justify-start gap-2 px-2 text-chrome-muted" aria-disabled={busy || undefined} onClick={() => void createTab()}>
      <Plus className="size-4" strokeWidth={1.75} />
      New tab…
    </ChromeButton>
  );
}

/**
 * The insert tools at the foot of the page: a table, a picture, a checklist and a dropdown, then More with the doc's
 * word count, the rest of the slash menu's blocks, and the page's width.
 */
import { announce } from '@openartifactsai/editor-kit';
import { ChromeButton, ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, ToolButton } from '@openartifactsai/editor-kit/react';
import { ImagePlus, ListChecks, MoreHorizontal, SquareChevronDown, Table2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useDisplay, useDocs } from '../app/store.ts';
import { currentView, useEditor } from '../editor/format.ts';
import { writeDisplay } from '../page/display.ts';
import { WordCount } from '../topbar/MoreMenu.tsx';
import { ItemIcon } from './icons.tsx';
import { useCanPickImage } from './image.ts';
import { canWrite } from './plugin.ts';
import { ORDERED_ITEMS, type SlashItem, fitsPlace, slashPlace } from './slash-items.ts';

const itemById = (id: string) => ORDERED_ITEMS.find(item => item.id === id)!;

/** The blocks More offers, in its order; the others have their own button. */
const MORE_ITEMS = ['bullet-list', 'ordered-list', 'quote', 'code', 'divider', 'toc', 'date'];

/** Runs an item at the caret of the editor shown now. */
function runItem(item: SlashItem): void {
  const view = currentView();
  if (!view || !canWrite(view)) return;
  view.focus();
  const at = view.state.selection.from;
  item.run(view, { from: at, to: at });
}

export function InsertBar(): ReactNode {
  const writable = useDocs(state => state.writable);
  const view = useEditor(state => state.view);
  const inTable = useEditor(state => (state.state ? slashPlace(state.state).inTable : false));
  const canImage = useCanPickImage();
  if (!writable) return null;
  const off = !view;
  return (
    <div className="flex shrink-0 items-center gap-0.5" role="group" aria-label="Insert">
      <ToolButton size="md" tipSide="top" label="Table" icon={<Table2 />} disabled={off || inTable} onClick={() => runItem(itemById('table'))} />
      {canImage ? <ToolButton size="md" tipSide="top" label="Image" icon={<ImagePlus />} disabled={off} onClick={() => runItem(itemById('image'))} /> : null}
      <ToolButton size="md" tipSide="top" label="Checklist" icon={<ListChecks />} disabled={off} onClick={() => runItem(itemById('checkbox'))} />
      <ToolButton size="md" tipSide="top" label="Dropdown" icon={<SquareChevronDown />} disabled={off} onClick={() => runItem(itemById('dropdown'))} />
      <ChromeMenu
        side="top"
        align="end"
        tip={{ label: 'More', side: 'top' }}
        trigger={
          <ChromeButton square aria-label="More" disabled={off} data-testid="doc-foot-more">
            <MoreHorizontal className="size-4" strokeWidth={1.5} />
          </ChromeButton>
        }
      >
        <WordCount />
        <MoreItems />
        <ChromeMenuSeparator />
        <PageWidthItem />
      </ChromeMenu>
    </div>
  );
}

/** More's blocks that fit at the caret. */
function MoreItems(): ReactNode {
  const state = useEditor(hold => hold.state);
  const place = state ? slashPlace(state) : { inTable: false, inQuoteOrItem: false, canPickImage: false };
  return MORE_ITEMS.map(itemById)
    .filter(item => fitsPlace(item, place))
    .map(item => (
      <ChromeMenuItem key={item.id} icon={<ItemIcon icon={item.icon} />} onSelect={() => setTimeout(() => runItem(item), 0)}>
        {item.label}
      </ChromeMenuItem>
    ));
}

/** "Make page wide": the page at its default width, or wide. */
function PageWidthItem(): ReactNode {
  const { pageWidth } = useDisplay();
  const wide = pageWidth === 'wide';
  return (
    <ChromeMenuItem
      checked={wide}
      onSelect={() => {
        announce(wide ? 'Page is at default width' : 'Page is wide');
        void writeDisplay('pageWidth', wide ? 'default' : 'wide');
      }}
    >
      Make page wide
    </ChromeMenuItem>
  );
}

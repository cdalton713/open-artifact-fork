/**
 * The Layers tab in the right-hand properties panel.
 *
 * Displays the slide's element hierarchy in visual stacking order (front to
 * back), with hover highlighting on the stage, expand/collapse for groups,
 * lock/unlock controls, reordering of sibling rows, and a resizable list area.
 */

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Lock, Unlock } from 'lucide-react';
import {
  holdsPictureFrame,
  isLocked,
  nodeAt,
  pathKey,
  reorderNode,
  samePath,
  setLocked,
  type NodePath,
  type Slide,
  type ZMove,
} from '@openartifactsai/slides-core';
import { cn, toast } from '@openartifactsai/ui';
import { announce, isApplePlatform } from '@openartifactsai/editor-kit';
import { uiFormat, uiText } from '../../i18n/locale.ts';
import { isContextMenuKey, menuPointOn } from '../../lib/context-click.ts';
import { focusStage } from '../../lib/focus-landing.ts';
import {
  closedAfterEdit,
  closedAround,
  layerAfterEdit,
  layerArrowMove,
  layerItems,
  layerStep,
  layerTabStop,
  pickLayer,
  type FocusedLayer,
  type LayerItem,
  type LayerPick,
} from '../../lib/layer-selection.ts';
import { objectName } from '../../lib/object-names.ts';
import { layerMoveKey } from '../../lib/shortcut-keys.ts';
import { PICTURE_REFUSAL } from '../../lib/locks.ts';
import { setClipboardRegion } from '../../services/clipboard.ts';
import { changeCurrent, deleteSelection, refuse, reorderSelection, selectionLockRefusal } from '../../services/commands.ts';
import { useView } from '../../state/view.ts';
import { ContextMenu } from '../ContextMenu.tsx';
import { StageMenuItems, stageMenuFocus } from '../stage/StageMenu.tsx';
import { IconButton, Note, Section } from './kit.tsx';
import { ScrollArea } from './ScrollArea.tsx';
import { SELECTED_ROW } from './selected-row.ts';
import { type Target } from './shared.tsx';

/** Carries a row's key. */
const ROW_KEY = 'data-open-artifacts-layer';

interface LayerRowProps {
  item: LayerItem;
  locked: boolean;
  selected: boolean;
  /** Whether it is the last one selected, which the list scrolls to. */
  newest: boolean;
  /** Tab stops at this row and its buttons. */
  tabStop: boolean;
  onPress: (event: MouseEvent<HTMLDivElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFocus: () => void;
  onBlur: () => void;
  onOpen: (open: boolean) => void;
  onMove: (path: NodePath, delta: -1 | 1) => void;
  onToggleLock: (path: NodePath, lock: boolean) => void;
}

/** A row's own buttons act without picking the row. */
const OWN_PRESS = {
  onClick: (event: MouseEvent) => event.stopPropagation(),
  onDoubleClick: (event: MouseEvent) => event.stopPropagation(),
};

function LayerRow({ item, locked, selected, newest, tabStop, onPress, onKeyDown, onFocus, onBlur, onOpen, onMove, onToggleLock }: LayerRowProps): ReactNode {
  const { key, path, node, open } = item;
  const name = node ? objectName(node, null, false) : uiText('Background');
  const label = node && locked ? objectName(node, null, true) : name;
  const buttonStop = tabStop ? 0 : -1;
  const hover = path ? key : null;
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (newest) row.current?.scrollIntoView({ block: 'nearest' });
  }, [newest]);

  return (
    <div
      ref={row}
      {...{ [ROW_KEY]: key }}
      role="treeitem"
      tabIndex={tabStop ? 0 : -1}
      aria-level={item.depth + 1}
      aria-posinset={item.at + 1}
      aria-setsize={item.count}
      aria-expanded={open}
      aria-selected={selected}
      aria-label={label}
      className={cn(
        'group flex h-7 shrink-0 cursor-default select-none items-center gap-1 rounded px-1.5 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-chrome-accent',
        path ? 'text-chrome-fg' : 'mt-1 text-chrome-muted',
        selected ? SELECTED_ROW : 'hover:bg-chrome-hover',
      )}
      style={{ paddingLeft: `${item.depth * 14 + 6}px` }}
      onMouseEnter={() => useView.getState().setHoveredLayer(hover)}
      onMouseLeave={() => useView.getState().setHoveredLayer(null)}
      onClick={onPress}
      onKeyDown={onKeyDown}
      onFocus={() => {
        useView.getState().setHoveredLayer(hover);
        onFocus();
      }}
      onBlur={() => {
        useView.getState().setHoveredLayer(null);
        onBlur();
      }}
    >
      {open !== undefined ? (
        <span className="contents" {...OWN_PRESS}>
          <button
            type="button"
            tabIndex={-1}
            aria-label={open ? uiFormat`Collapse ${name}` : uiFormat`Expand ${name}`}
            onClick={() => onOpen(!open)}
            className="relative flex size-4 shrink-0 items-center justify-center rounded text-chrome-muted hover:text-chrome-fg pointer-coarse:w-8 pointer-fine:before:absolute pointer-fine:before:-inset-1"
          >
            {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        </span>
      ) : path ? (
        <span className="size-4 shrink-0 pointer-coarse:w-8" />
      ) : null}
      <span dir="auto" className="min-w-0 flex-1 truncate text-left">
        {label}
      </span>
      {path ? (
        <span className="contents" {...OWN_PRESS}>
          <span className="flex shrink-0 items-center gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
            <IconButton
              size="sm"
              tabIndex={buttonStop}
              label={uiText('Bring forward')}
              disabled={item.at === 0}
              icon={<ArrowUp className="size-3" />}
              onClick={() => onMove(path, 1)}
            />
            <IconButton
              size="sm"
              tabIndex={buttonStop}
              label={uiText('Send backward')}
              disabled={item.at === item.count - (item.depth ? 1 : 2)}
              icon={<ArrowDown className="size-3" />}
              onClick={() => onMove(path, -1)}
            />
          </span>
          <IconButton
            size="sm"
            tabIndex={buttonStop}
            label={locked ? uiFormat`Unlock ${name}` : uiText('Lock')}
            icon={locked ? <Lock className="size-3" /> : <Unlock className="size-3" />}
            className={cn(
              'relative text-chrome-muted before:absolute before:inset-x-0 before:-inset-y-0.5 hover:text-chrome-fg focus-visible:text-chrome-fg',
              !locked && 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
            )}
            onClick={(event) => {
              event.currentTarget.closest<HTMLElement>(`[${ROW_KEY}]`)?.focus();
              onToggleLock(path, !locked);
            }}
          />
        </span>
      ) : null}
    </div>
  );
}

/** How a click or key press on a row picks it, by the keys held with it. */
function pickHow(event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }): LayerPick {
  return event.shiftKey ? 'range' : event.metaKey || event.ctrlKey || event.altKey ? 'toggle' : 'only';
}

/** Opens the menu on a row as a right click there does. */
function openMenuOn(row: HTMLElement): void {
  const { x, y } = menuPointOn(row.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
  row.dispatchEvent(new globalThis.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y }));
}

function LayerTree({ slide, maxHeight }: { slide: Slide; maxHeight: number }): ReactNode {
  const selection = useView((s) => s.selection);
  const picked = selection.map(pathKey);
  const pickedKey = picked.join(' ');
  const [list, setList] = useState<{ slide: Slide; pickedKey: string; closed: ReadonlySet<string> }>(() => ({ slide, pickedKey, closed: new Set() }));
  const [active, setActive] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const anchor = useRef<string | null>(null);
  const focused = useRef<FocusedLayer | null>(null);

  let { closed } = list;
  if (list.slide !== slide) closed = closedAfterEdit(list.slide, slide, closed);
  if (list.pickedKey !== pickedKey) closed = closedAround(closed, selection);
  if (list.slide !== slide || list.pickedKey !== pickedKey) setList({ slide, pickedKey, closed });

  const items = layerItems(slide, closed);
  const tabStop = layerTabStop(items, selection, active);

  const rowAt = (key: string): HTMLElement | null => tree.current?.querySelector<HTMLElement>(`[${ROW_KEY}="${key}"]`) ?? null;
  const itemAt = (pressed: Element | null): LayerItem | undefined => {
    const key = pressed?.closest(`[${ROW_KEY}]`)?.getAttribute(ROW_KEY);
    return items.find((item) => item.key === key);
  };

  /** Rows are keyed by place, so an edit can leave another object under the focus, or no row at all. */
  const followFocused = (was: FocusedLayer): void => {
    const now = layerAfterEdit(items, was);
    if (!now) return;
    focused.current = { key: now.key, node: now.node, index: items.indexOf(now) };
    const row = rowAt(now.key);
    if (row !== document.activeElement) row?.focus();
  };
  useLayoutEffect(() => {
    const dropped = document.activeElement === document.body;
    if (focused.current && (dropped || document.activeElement?.hasAttribute(ROW_KEY))) followFocused(focused.current);
  });

  useEffect(() => () => useView.getState().setHoveredLayer(null), []);

  const setOpen = (key: string, open: boolean): void => {
    setList((last) => {
      const next = new Set(last.closed);
      if (open) next.delete(key);
      else next.add(key);
      return { ...last, closed: next };
    });
  };

  const pick = (item: LayerItem, how: LayerPick): void => {
    const next = pickLayer(items, useView.getState().selection, anchor.current, item, how);
    anchor.current = next.anchor;
    useView.getState().select(next.paths);
  };

  const reorder = (item: LayerItem, move: ZMove, repeat: boolean): void => {
    if (!item.path) return announce(uiText('This row can\u2019t be moved in the list'));
    if (useView.getState().selection.length === 0) pick(item, 'only');
    if (repeat && selectionLockRefusal() !== null) return;
    reorderSelection(move);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, item: LayerItem): void => {
    const own = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (isContextMenuKey(event)) {
      own();
      if (!event.repeat && item.path) openMenuOn(event.currentTarget);
      return;
    }
    const apple = isApplePlatform();
    const move = layerMoveKey(event, apple) ?? layerArrowMove(event, apple);
    if (move) {
      own();
      return reorder(item, move, event.repeat);
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      own();
      if (!event.repeat) deleteSelection();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (event.target !== event.currentTarget) return;
      own();
      if (event.repeat) return;
      pick(item, pickHow(event));
      if (event.key === 'Enter') focusStage();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const step = layerStep(items, item, event.key);
    if (!step) return;
    own();
    if ('open' in step) return setOpen(item.key, step.open);
    if (!step.to) return;
    rowAt(step.to.key)?.focus();
    pick(step.to, event.shiftKey ? 'extend' : 'only');
  };

  const moveRow = (path: NodePath, delta: -1 | 1): void => {
    const node = nodeAt(slide, path);
    let next = path;
    const changed =
      node !== undefined &&
      !isLocked(slide, path) &&
      changeCurrent(uiText('Order changed'), (s) => {
        const moved = reorderNode(s, path, delta > 0 ? 'forward' : 'backward');
        next = moved.path;
        return moved.slide;
      });
    if (!changed) {
      toast.add({ title: uiText('This row can\u2019t be moved in the list') });
      return;
    }
    useView.getState().select([next]);
    announce(uiText('Order changed'));
  };

  const toggleLock = (path: NodePath, lock: boolean): void => {
    if (holdsPictureFrame(slide, [path])) {
      refuse(PICTURE_REFUSAL);
      return;
    }
    changeCurrent(lock ? uiText('Lock') : uiText('Unlock'), (s) => setLocked(s, [path], lock));
  };

  return (
    <ContextMenu
      menu={<StageMenuItems />}
      opensOn={(pressed) => Boolean(itemAt(pressed)?.path)}
      onOpen={(pressed) => {
        const path = itemAt(pressed)?.path;
        setClipboardRegion('stage');
        if (path && !selection.some((other) => samePath(other, path))) useView.getState().select([path]);
      }}
      finalFocus={(reason) => {
        const place = stageMenuFocus(reason);
        return place === undefined ? (tree.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ?? undefined) : place;
      }}
    >
      <ScrollArea maxHeight={maxHeight}>
        <div
          ref={tree}
          role="tree"
          aria-label={uiText('Layers')}
          aria-multiselectable="true"
          className="flex flex-col gap-0.5 px-2"
          onFocus={() => setClipboardRegion('stage')}
        >
          {slide.children.length === 0 ? <Note>{uiText('No elements yet')}</Note> : null}
          {items.map((item, index) => (
            <LayerRow
              key={item.key}
              item={item}
              locked={item.path !== null && isLocked(slide, item.path)}
              selected={item.path ? picked.includes(item.key) : selection.length === 0}
              newest={item.key === picked.at(-1)}
              tabStop={item.key === tabStop}
              onPress={(event) => {
                pick(item, pickHow(event));
                if (event.detail > 0) focusStage();
              }}
              onKeyDown={(event) => onKeyDown(event, item)}
              onFocus={() => {
                focused.current = { key: item.key, node: item.node, index };
                setActive(item.key);
              }}
              onBlur={() => {
                focused.current = null;
              }}
              onOpen={(open) => setOpen(item.key, open)}
              onMove={moveRow}
              onToggleLock={toggleLock}
            />
          ))}
        </div>
      </ScrollArea>
    </ContextMenu>
  );
}

export function LayersPanel({ target }: { target: Target | null }): ReactNode {
  const [listHeight, setListHeight] = useState<number>(360);
  if (!target) return null;

  return (
    <Section title={uiText('Layers')}>
      <div className="px-3 pb-1 text-[11px] font-medium text-chrome-muted">{uiText('Slide content')}</div>
      <LayerTree slide={target.slide} maxHeight={listHeight} />
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={uiText('Resize layers list')}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setListHeight((h) => Math.min(720, h + 32));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setListHeight((h) => Math.max(160, h - 32));
          }
        }}
        className="mx-3 mt-1 h-1.5 cursor-row-resize rounded-full bg-transparent hover:bg-chrome-sep focus-visible:bg-chrome-accent"
        onPointerDown={(e) => {
          e.preventDefault();
          const startY = e.clientY;
          const startH = listHeight;
          const onMove = (ev: PointerEvent): void => {
            setListHeight(Math.max(160, Math.min(720, startH + ev.clientY - startY)));
          };
          const onUp = (): void => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        }}
      />
    </Section>
  );
}

/**
 * The dots beside a picture, a code block, a table of contents, a panel or a widget (a chart or a diagram), while the
 * pointer is over it, it is selected or the caret is in its code: dragged, they move it to where it is dropped; clicked, they open its menu (the
 * picture's menu, the actions of a code block, a table of contents or a panel, the widget's More actions). A selected
 * table of contents has no other bar: the bar keys (F6) reach its dots. They are for writers, and shown only where the
 * page has room for them left of the block; a code block in a list, a cell or a quote, or without that room, has a
 * button in its corner instead, and a reader gets the menu of one they can comment on or take a picture of.
 */
import { announce } from '@openartifactsai/editor-kit';
import { ChromeMenuItem, ChromeMenuSeparator, Tip } from '@openartifactsai/editor-kit/react';
import { Ellipsis, Trash2 } from 'lucide-react';
import type { Node as PMNode } from 'prosemirror-model';
import { NodeSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type SelectionActionKey, useSelectionActions } from '../app/selection-actions.ts';
import { calloutKind, deleteCallout } from '../callout/callout.ts';
import { CodeMenuRows, codeMenuLabel, hasCodeMenu } from '../code/CodeMenu.tsx';
import { codeBlockOf } from '../code/code-view.ts';
import { CONTENTS_ACTIONS, CONTENTS_DELETE, isPageContents } from '../code/contents.ts';
import { deleteContents } from '../code/contents-view.ts';
import { openPictureMenu, pictureTarget } from '../images/actions.ts';
import { AnchoredMenu } from '../tables/AnchoredMenu.tsx';
import { followBlockDrag, startBlockDrag } from '../editor/block-drag.ts';
import { focusTextIfLost } from '../editor/focus-keys.ts';
import { useEditor } from '../editor/format.ts';
import { schema } from '../editor/schema.ts';
import { FROM_BLOCK_MENU } from '../suggest/whole-blocks.ts';
import { views } from '../visuals/view.ts';
import { pictureHasDots, widgetDotsFrom } from './places.ts';
import { uiText } from '@openartifactsai/ui/language';

/** The dots' side, and the room kept between them and the block (more for a finger). */
const DOTS = 26;
const GAP = 6;
const GAP_COARSE = 11;
/** The least room left of the dots, inside the pane, for them to show at all. */
const ROOM = 16;
/** A picture shorter than this has its dots beside its middle, a taller one beside its top. */
const SHORT = 40;
/** A panel's dots sit this far below its top. */
const PANEL_TOP = 10;
/** How high the row of a drawn code block's corners is (`--code-corners`): its dots stand in the middle of it. */
const CORNERS = 28;
/** From the top of a plain code block to its dots. */
const CODE_TOP = 3;
/** The button in a code block's corner, and what it leaves at the right of a drawn block and of a plain one. */
const INSET = 28;
const LIVE_RIGHT = 8;
const CODE_RIGHT = 6;

/** From the top of a drawn code block, past its frame, to a button `size` high in the middle of its corners' row. */
const inCorners = (element: HTMLElement, size: number) => element.clientTop + (CORNERS - size) / 2;
/** How long the dots stay once the pointer has left the block (on its way to them). */
const LINGER = 250;

type DotsKind = 'picture' | 'code' | 'contents' | 'panel' | 'widget';
const TARGETS = '.doc-media, .code-block, blockquote.doc-callout, .doc-embed[data-visual]';

interface Spot {
  kind: DotsKind;
  /** The block the dots select and open the menu of. */
  pos: number;
  /** Where a drag by the dots moves from, when not `pos`: a widget's figure. */
  from?: number;
  element: HTMLElement;
  /** A button in the block's corner, which nothing is dragged by. */
  inset?: boolean;
  /** Against the page. */
  left: number;
  top: number;
}

const coarse = (): boolean => globalThis.matchMedia?.('(pointer: coarse)').matches === true;

/** The block `element` draws, and where its dots go; null when it has none or there is no room for them. */
function spotOf(view: EditorView, tab: string | null, element: HTMLElement): Spot | null {
  const page = view.dom.closest('.doc-page');
  const pane = view.dom.closest('[data-doc-scroll]');
  if (!page || !view.dom.contains(element)) return null;
  let kind: DotsKind;
  let pos: number;
  let from: number | undefined;
  let nested = false;
  if (!view.editable && !element.matches('.code-block')) return null;
  if (element.matches('.doc-media')) {
    const target = tab ? pictureTarget(view, tab, element) : null;
    if (!target || !pictureHasDots(view.state.doc, target.pos)) return null;
    kind = 'picture';
    pos = target.pos;
  } else if (element.matches('.doc-embed')) {
    const at = widgetAt(view, element);
    const start = at === null ? null : widgetDotsFrom(view.state.doc, at);
    if (at === null || start === null) return null;
    kind = 'widget';
    pos = at;
    if (start !== at) from = start;
  } else {
    let at: number;
    try {
      at = view.posAtDOM(element, 0) - 1;
    } catch {
      return null;
    }
    const node = at >= 0 ? view.state.doc.nodeAt(at) : null;
    if (!node || view.nodeDOM(at) !== element) return null;
    nested = view.state.doc.resolve(at).depth !== 0;
    if (nested && (node.type !== schema.nodes.codeBlock || isPageContents(node))) return null;
    if (node.type === schema.nodes.codeBlock) kind = isPageContents(node) ? 'contents' : 'code';
    else if (node.type === schema.nodes.blockquote && calloutKind(node)) kind = 'panel';
    else return null;
    if (!view.editable && (kind !== 'code' || !hasCodeMenu(codeBlockOf(element)))) return null;
    pos = at;
  }
  const box = element.getBoundingClientRect();
  if (box.width === 0) return null;
  const left = box.left - (coarse() ? GAP_COARSE : GAP) - DOTS;
  const room = (pane ?? page).getBoundingClientRect().left;
  const pageBox = page.getBoundingClientRect();
  if (nested || left - ROOM < room) {
    if (kind !== 'code') return null;
    const live = element.hasAttribute('data-live');
    return { kind, pos, element, inset: true, left: box.right - (live ? LIVE_RIGHT : CODE_RIGHT) - INSET - pageBox.left, top: box.top + (live ? inCorners(element, INSET) : CODE_TOP) - pageBox.top };
  }
  let top = box.top;
  if (kind === 'picture' && box.height < SHORT) top += (box.height - DOTS) / 2;
  if (kind === 'panel') top += PANEL_TOP;
  if (kind === 'code') top += element.hasAttribute('data-live') ? inCorners(element, DOTS) : CODE_TOP;
  return { kind, pos, ...(from === undefined ? {} : { from }), element, left: left - pageBox.left, top: top - pageBox.top };
}

/** Where the widget a drawn `.doc-embed` element shows starts, when it is still in the text. */
function widgetAt(view: EditorView, element: HTMLElement): number | null {
  let pos: number;
  try {
    pos = view.posAtDOM(element, 0);
  } catch {
    return null;
  }
  for (const at of [pos, pos - 1]) if (at >= 0 && view.nodeDOM(at) === element && view.state.doc.nodeAt(at)?.type === schema.nodes.embed) return at;
  return null;
}

/** The block the selection holds whole, or the code the caret is in, while the text has the keyboard. */
function selectedSpot(view: EditorView, tab: string | null): Spot | null {
  const { selection } = view.state;
  if (!view.hasFocus()) return null;
  const { $from } = selection;
  if (!(selection instanceof NodeSelection) && ($from.parent.type !== schema.nodes.codeBlock || !$from.sameParent(selection.$to))) return null;
  const dom = view.nodeDOM(selection instanceof NodeSelection ? selection.from : $from.before());
  return dom instanceof HTMLElement && dom.matches(TARGETS) ? spotOf(view, tab, dom) : null;
}

/** The block's own corners show with its dots, and make room for a button in the corner. */
function useSeat(element: HTMLElement | null | undefined, inset: boolean): void {
  const block = element?.matches?.('.code-block') ? element : null;
  const seat = inset ? 'inset' : 'beside';
  useLayoutEffect(() => {
    block?.setAttribute('data-dots', seat);
    return () => block?.removeAttribute('data-dots');
  }, [block, seat]);
}

/** Selects the block at `pos` whole, with the text's keyboard first: what a selection says depends on the page having it. */
function selectBlock(view: EditorView, pos: number): void {
  view.focus();
  if (!(view.state.selection instanceof NodeSelection && view.state.selection.from === pos))
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)).setMeta('pointer', true));
}

/** Comment and React, as the selection toolbar offers them, for the whole block. */
const BLOCK_ACTIONS: readonly SelectionActionKey[] = ['comment', 'react'];

/** The block selected whole has its own menu: a panel, a table of contents or a code block. */
const hasBlockMenu = (node: PMNode): boolean => !!calloutKind(node) || node.type === schema.nodes.codeBlock;

/** Takes out the panel at `pos`, and says so. */
function deletePanel(view: EditorView, pos: number): void {
  const tr = deleteCallout(view.state, pos);
  if (!tr) return;
  const before = view.state.doc;
  view.dispatch(tr.setMeta(FROM_BLOCK_MENU, true));
  view.focus();
  if (!view.state.doc.eq(before)) announce(uiText('Panel deleted'));
}

/** The actions of a panel, a table of contents or a code block, opened from its dots: Comment and React, its own, Delete. */
function BlockMenu({ view, pos, at, onClose }: { view: EditorView; pos: number; at: { left: number; top: number }; onClose(): void }): ReactNode {
  const actions = useSelectionActions(each => each.actions);
  useEditor(hold => hold.state);
  const node = view.state.doc.nodeAt(pos);
  if (!node || !hasBlockMenu(node)) return null;
  const contents = isPageContents(node);
  const block = node.type === schema.nodes.codeBlock && !contents ? codeBlockOf(view.nodeDOM(pos) as Element) : null;
  if (block)
    return (
      <AnchoredMenu left={at.left} top={at.top} open side="bottom" align="start" label={codeMenuLabel(block)} className="min-w-[208px]" onClose={onClose}>
        <CodeMenuRows block={block} select={() => selectBlock(view, pos)} />
      </AnchoredMenu>
    );
  const offered = BLOCK_ACTIONS.flatMap(key => {
    const action = actions[key];
    return action && (!contents || action.available()) ? [{ key, action }] : [];
  });
  return (
    <AnchoredMenu left={at.left} top={at.top} open side="bottom" align="start" label={contents ? CONTENTS_ACTIONS : uiText('Panel actions')} onClose={onClose}>
      {offered.map(({ key, action }) => {
        const Icon = action.icon;
        return (
          <ChromeMenuItem
            key={key}
            icon={<Icon className="size-4" />}
            onSelect={() => {
              selectBlock(view, pos);
              if (action.available()) action.run(view.dom);
            }}
          >
            {action.label}
          </ChromeMenuItem>
        );
      })}
      {offered.length > 0 && <ChromeMenuSeparator />}
      {contents ? (
        <ChromeMenuItem danger icon={<Trash2 className="size-4" />} onSelect={() => deleteContents(view, pos)}>
          {CONTENTS_DELETE}
        </ChromeMenuItem>
      ) : (
        <ChromeMenuItem danger onSelect={() => deletePanel(view, pos)}>
          {uiText('Delete')}
        </ChromeMenuItem>
      )}
    </AnchoredMenu>
  );
}

export function BlockDots(): ReactNode {
  const view = useEditor(hold => hold.view);
  const tab = useEditor(hold => hold.tab);
  useEditor(hold => hold.state);
  const [hovered, setHovered] = useState<HTMLElement | null>(null);
  const [held, setHeld] = useState(false);
  const [menu, setMenu] = useState<{ pos: number; left: number; top: number; from?: HTMLElement } | null>(null);
  /** The dots have the keyboard (the bar keys reached them): they stay while the text doesn't have it. */
  // The block the dots were beside when they took the keyboard: they stay there while they have it.
  const [focusedOn, setFocusedOn] = useState<HTMLElement | null>(null);
  const dragging = useRef(false);
  const stopPassing = useRef<(() => void) | null>(null);

  useEffect(() => {
    const scroller = view?.dom.closest('[data-doc-scroll]');
    if (!view || !scroller) return undefined;
    let lingering = 0;
    const over = (event: Event) => {
      if (dragging.current || (event as PointerEvent).pointerType === 'touch') return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-block-dots]')) {
        window.clearTimeout(lingering);
        return;
      }
      const block = target?.closest<HTMLElement>(TARGETS) ?? null;
      if (block && view.dom.contains(block)) {
        window.clearTimeout(lingering);
        setHovered(block);
        return;
      }
      window.clearTimeout(lingering);
      lingering = window.setTimeout(() => setHovered(null), LINGER);
    };
    const leave = () => {
      if (dragging.current) return;
      window.clearTimeout(lingering);
      lingering = window.setTimeout(() => setHovered(null), LINGER);
    };
    scroller.addEventListener('pointerover', over);
    scroller.addEventListener('pointerleave', leave);
    return () => {
      window.clearTimeout(lingering);
      scroller.removeEventListener('pointerover', over);
      scroller.removeEventListener('pointerleave', leave);
    };
  }, [view]);

  // The Menu key (or Shift+F10) with a block that has its own menu selected whole opens it under the caret. Right after
  // a menu closed nothing has the keyboard yet, and the key is still the text's.
  useEffect(() => {
    if (!view) return undefined;
    const doc = view.dom.ownerDocument;
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      if (!view.editable || view.composing || event.defaultPrevented) return;
      if (doc.activeElement !== doc.body && doc.activeElement !== view.dom) return;
      const { selection } = view.state;
      if (!(selection instanceof NodeSelection) || !hasBlockMenu(selection.node)) return;
      if (selection.node.type !== schema.nodes.codeBlock && view.state.doc.resolve(selection.from).depth !== 0) return;
      const page = view.dom.closest('.doc-page')?.getBoundingClientRect();
      if (!page) return;
      event.preventDefault();
      const caret = view.coordsAtPos(selection.from);
      setMenu({ pos: selection.from, left: caret.left - page.left, top: caret.bottom - page.top });
    };
    doc.addEventListener('keydown', key);
    return () => doc.removeEventListener('keydown', key);
  }, [view]);

  useEffect(() => setHovered(null), [view]);
  useEffect(() => () => stopPassing.current?.(), []);

  const blockMenu =
    menu && view ? (
      <BlockMenu
        view={view}
        pos={menu.pos}
        at={{ left: menu.left, top: menu.top }}
        onClose={() => {
          setMenu(null);
          // Opened by a key on the dots: they have the keyboard again.
          if (menu.from?.isConnected) menu.from.focus();
          else focusTextIfLost(view);
        }}
      />
    ) : null;
  // Dots with the keyboard stay where they were, wherever the pointer goes; otherwise the pointer's block has them,
  // then the block selected whole or written in. Code that is written in keeps its dots beside those.
  const chosen = view && selectedSpot(view, tab);
  const spot = view && ((focusedOn?.isConnected ? spotOf(view, tab, focusedOn) : null) ?? (hovered?.isConnected ? spotOf(view, tab, hovered) : null) ?? chosen);
  const second = chosen?.kind === 'code' && chosen.element !== spot?.element ? chosen : null;
  useSeat(menu && view ? (view.nodeDOM(menu.pos) as HTMLElement | null) : spot?.element, spot?.inset === true);
  useSeat(second?.element, second?.inset === true);
  if (!view || !spot) return blockMenu;
  const { selection } = view.state;

  const open = (spot: Spot, from?: HTMLElement) => {
    const now = spotOf(view, tab, spot.element);
    if (!now) return;
    const below = { left: now.left, top: now.top + (now.inset ? INSET : DOTS) + 4 };
    if (now.kind === 'picture') {
      const target = tab ? pictureTarget(view, tab, now.element) : null;
      if (target) openPictureMenu(view, target, below);
      return;
    }
    selectBlock(view, now.pos);
    if (now.kind === 'widget') views.get(now.element)?.store.setState({ menuAt: below });
    else setMenu({ pos: now.pos, ...below, from });
  };

  const dots = (spot: Spot) => {
    const selected = selection instanceof NodeSelection && selection.from === spot.pos;
    // The only bar of a table of contents selected whole, and of a code block selected or written in: the bar keys reach
    // it from the text.
    const code = spot.kind === 'code' && spot.pos === chosen?.pos ? codeBlockOf(spot.element) : null;
    const barLabel = selected && spot.kind === 'contents' ? CONTENTS_ACTIONS : code && codeMenuLabel(code);
    const inUse = menu ? menu.pos === spot.pos : held && spot !== second;
    return (
      <div
        key={spot.pos}
        className="absolute z-20"
        style={{ left: spot.left, top: spot.top }}
        data-block-dots=""
        {...(barLabel ? { role: 'toolbar', 'aria-label': barLabel, 'data-block-bar': '' } : {})}
      >
        <Tip label={uiText('More actions')} side="left" disabled={inUse}>
          <button
            type="button"
            tabIndex={-1}
            draggable={view.editable && !spot.inset}
            aria-label={uiText('More actions')}
            aria-haspopup="menu"
            data-testid="block-dots"
            data-kind={spot.kind}
            className={spot.inset ? 'block-dots-inset' : 'block-dots'}
            data-dragging={inUse ? '' : undefined}
            data-selected={selected ? '' : undefined}
            onMouseDown={event => {
              event.stopPropagation();
              if (event.button === 0 && spot.kind !== 'picture') selectBlock(view, spot.pos);
            }}
            onClick={event => open(spot, event.detail === 0 ? event.currentTarget : undefined)}
            onFocus={() => setFocusedOn(spot.element)}
            onBlur={() => setFocusedOn(null)}
            onKeyDown={event => {
              if (event.key !== 'Escape') return;
              event.preventDefault();
              view.focus();
            }}
            onDragStart={event => {
              const now = spotOf(view, tab, spot.element);
              if (!now) {
                event.preventDefault();
                return;
              }
              dragging.current = true;
              setHeld(true);
              startBlockDrag(view, now.from ?? now.pos, now.element, event, now.kind === 'widget');
              stopPassing.current?.();
              stopPassing.current = followBlockDrag(view, () => {
                stopPassing.current = null;
                dragging.current = false;
                setHeld(false);
                setHovered(null);
              });
            }}
            onDragEnd={() => {
              stopPassing.current?.();
              view.dragging = null;
            }}
          >
            {spot.inset && <Ellipsis strokeWidth={1.75} />}
          </button>
        </Tip>
      </div>
    );
  };

  return (
    <>
      {dots(spot)}
      {second && dots(second)}
      {blockMenu}
    </>
  );
}

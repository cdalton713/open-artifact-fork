import { announce } from '@openartifactsai/editor-kit';
import { Card, ChromeButton, ChromeMenu, ChromeMenuItem, ChromeMenuSeparator, ChromeSubmenu, TipButton, useExportAllowed } from '@openartifactsai/editor-kit/react';
import { isComposingKey, toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { AlignLeft, Copy, Download, Maximize2, MessageSquare, MoreHorizontal, Sparkles, Table2, Trash2 } from 'lucide-react';
import { NodeSelection } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { Fragment, type PointerEvent as ReactPointerEvent, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { type SelectionActionKey, useSelectionActions } from '../app/selection-actions.ts';
import { maybeSession, session } from '../app/session.ts';
import { getDocs, useDocs } from '../app/store.ts';
import { commentOnSelection } from '../comments/actions.ts';
import { canComment } from '../comments/store.ts';
import { focusTextIfLost } from '../editor/focus-keys.ts';
import { useEditor } from '../editor/format.ts';
import { IMAGE_ALIGNS } from '../images/actions.ts';
import { IMAGE_SIZES, type ImageSize, sizeOf } from '../images/geometry.ts';
import { type MediaBox, useMediaBox } from '../images/useMediaBox.ts';
import { useHeldReason } from '../offline/held.ts';
import { OnlineButton } from '../offline/OnlineButton.tsx';
import { useProposedEdits } from '../suggest/mode.ts';
import { FROM_BLOCK_MENU } from '../suggest/whole-blocks.ts';
import { AnchoredMenu } from '../tables/AnchoredMenu.tsx';
import { mayExportDoc } from '../topbar/export.ts';
import { ChangeVisualDialog } from './ChangeVisualDialog.tsx';
import { EditDataDialog } from './EditDataDialog.tsx';
import { publicationData } from './data-edit.ts';
import { changeButtonLabel, visualKindOf } from './visual-change.ts';
import { type Publication, WIDE_WIDGET, isWide } from './model.ts';
import { type WidgetNoun, widgetNoun } from './noun.ts';
import { canCopyImages, copyWidgetPicture, downloadWidgetPicture } from './picture.ts';
import { type VisualView, useVisualHover, views } from './view.ts';

const MIN_EMBED_WIDTH = 160;
const MAX_EMBED_WIDTH = WIDE_WIDGET;
const MIN_EMBED_HEIGHT = 120;
const MAX_EMBED_HEIGHT = 1200;

type Dimension = 'width' | 'height';
type HandleEvent = ReactPointerEvent<HTMLButtonElement>;

function EmbedResizeHandles({ box, drawing, data, onResize }: {
  box: MediaBox;
  drawing: VisualView;
  data: Record<string, unknown>;
  onResize: (key: Dimension, value: number, words: string) => void;
}): ReactNode {
  const drag = useRef<{ pointer: number; origin: number; size: number } | null>(null);
  useLayoutEffect(() => () => {
    if (drag.current) drawing.renderSize();
    drag.current = null;
  }, [drawing, data]);

  const handle = (axis: Dimension) => {
    const horizontal = axis === 'width';
    const position = (event: HandleEvent) => horizontal ? event.clientX : event.clientY;
    const measured = () => horizontal ? box.width : drawing.frameHeight;
    const limit = (value: number) => horizontal
      ? Math.min(MAX_EMBED_WIDTH, Math.max(MIN_EMBED_WIDTH, Math.round(value)))
      : Math.min(MAX_EMBED_HEIGHT, Math.max(MIN_EMBED_HEIGHT, Math.round(value)));
    const commit = (value: number) => onResize(axis, value, horizontal ? uiFormat`Embed width ${value} pixels` : uiFormat`Embed height ${value} pixels`);
    const finish = (event: HandleEvent) => {
      const start = drag.current;
      if (start?.pointer !== event.pointerId) return;
      drag.current = null;
      drawing.renderSize();
      if (event.type === 'pointerup' && position(event) !== start.origin)
        commit(limit(start.size + position(event) - start.origin));
    };
    const back = horizontal ? 'ArrowLeft' : 'ArrowUp';
    const forward = horizontal ? 'ArrowRight' : 'ArrowDown';
    const frameHeight = drawing.frameHeight || box.height;
    return (
      <button
        type="button"
        aria-label={horizontal ? uiText('Resize embed width') : uiText('Resize embed height')}
        data-testid={`resize-embed-${axis}`}
        className={`doc-embed-resize doc-embed-resize-${axis}`}
        style={horizontal
          ? { left: box.left + box.width - 7, top: box.top + frameHeight / 2 - 20, height: 40 }
          : { left: box.left + box.width / 2 - 20, top: box.top + frameHeight - 7, width: 40 }}
        onPointerDown={event => {
          if (event.button !== 0 || drag.current) return;
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, origin: position(event), size: measured() };
        }}
        onPointerMove={event => {
          const start = drag.current;
          if (start?.pointer === event.pointerId)
            drawing.renderSize({ ...data, [axis]: limit(start.size + position(event) - start.origin) });
        }}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
        onKeyDown={event => {
          if (isComposingKey(event.nativeEvent) || (event.key !== back && event.key !== forward)) return;
          event.preventDefault();
          event.stopPropagation();
          const current = typeof data[axis] === 'number' ? data[axis] : measured();
          commit(limit(current + (event.key === forward ? 1 : -1) * (event.shiftKey ? 4 : 16)));
          event.currentTarget.focus({ preventScroll: true });
        }}
      />
    );
  };

  return <>{handle('width')}{handle('height')}</>;
}

/** Comment and React, as the selection toolbar offers them, for the whole widget. */
const WIDGET_ACTIONS: readonly SelectionActionKey[] = ['comment', 'react'];

interface WidgetMenuProps {
  drawing: VisualView;
  noun: WidgetNoun;
  /** What a reaction picker opens beside. */
  anchor: () => HTMLElement;
  /** Opens Edit data, for an owner of a widget with data of its own. */
  editData: (() => void) | null;
  /** Sizes, for someone editing the text. */
  size: { at: ImageSize | null; wide: boolean; set: (width: ImageSize) => void; toggleWide: () => void } | null;
  /** Where it sits in the column, for someone editing the text. */
  align: { at: string; set: (value: string, words: string) => void } | null;
  /** Deletes the widget, for someone who may change the text. */
  remove: (() => void) | null;
  /** Called before an item runs; `keepTrigger` is true only for in-place actions that leave focus to the trigger. */
  onPick?: (keepTrigger: boolean) => void;
}

/**
 * The widget's menu, from its More actions button or its dots: Comment and React; Edit data and the picture of it;
 * its size; Delete.
 */
function WidgetMenuItems({ drawing, noun, anchor, editData, size, align, remove, onPick }: WidgetMenuProps): ReactNode {
  const actions = useSelectionActions(each => each.actions);
  const allowed = useExportAllowed(session().downloads);
  useStore(drawing.store);
  const drawn = drawing.drawn;
  const tabName = () => {
    const { project, activeTab } = getDocs();
    return project?.files.find(file => file.id === activeTab)?.name;
  };
  const groups: ReactNode[][] = [
    WIDGET_ACTIONS.flatMap(key => {
      const action = actions[key];
      if (!action?.available()) return [];
      const Icon = action.icon;
      return [
        <ChromeMenuItem key={key} icon={<Icon className="size-4" />} onSelect={() => { onPick?.(false); action.run(anchor()); }}>
          {action.label}
        </ChromeMenuItem>,
      ];
    }),
    [
      editData && <ChromeMenuItem key="data" icon={<Table2 className="size-4" />} onSelect={() => { onPick?.(false); editData(); }}>{uiText('Edit data')}</ChromeMenuItem>,
      canCopyImages() && (
        <ChromeMenuItem key="copy" icon={<Copy className="size-4" />} disabled={!drawn} onSelect={() => { onPick?.(true); copyWidgetPicture(drawing.picture(), noun); }}>
          {uiText('Copy as image')}
        </ChromeMenuItem>
      ),
      allowed && mayExportDoc() && (
        <ChromeMenuItem key="download" icon={<Download className="size-4" />} disabled={!drawn} onSelect={() => { onPick?.(true); downloadWidgetPicture(drawing.picture(), noun, tabName()); }}>
          {uiText('Download as PNG')}
        </ChromeMenuItem>
      ),
    ].filter(Boolean),
    size
      ? [
          <ChromeSubmenu key="size" label={noun === 'chart' ? uiText('Set chart size') : uiText('Set widget size')} icon={<Maximize2 className="size-4" />} mark="data-visual-bar">
            {IMAGE_SIZES.map(row => (
              <ChromeMenuItem key={row.width} checked={size.at === row.width} onSelect={() => { onPick?.(false); size.set(row.width); }}>
                {row.label}
              </ChromeMenuItem>
            ))}
          </ChromeSubmenu>,
          <ChromeMenuItem key="wide" checked={size.wide} onSelect={() => { onPick?.(false); size.toggleWide(); }}>{uiText('Full page width')}</ChromeMenuItem>,
          align && (
            <ChromeSubmenu key="align" label={uiText('Align')} icon={<AlignLeft className="size-4" />} mark="data-visual-bar">
              {IMAGE_ALIGNS.map(row => <ChromeMenuItem key={row.value} checked={align.at === row.value} onSelect={() => { onPick?.(false); align.set(row.value, row.label); }}>{row.label}</ChromeMenuItem>)}
            </ChromeSubmenu>
          ),
        ].filter(Boolean)
      : [],
    remove ? [<ChromeMenuItem key="delete" danger icon={<Trash2 className="size-4" />} onSelect={() => { onPick?.(false); remove(); }}>{noun === 'chart' ? uiText('Delete chart') : uiText('Delete widget')}</ChromeMenuItem>] : [],
  ];
  return groups.filter(group => group.length).map((group, index) => (
    <Fragment key={index}>
      {index ? <ChromeMenuSeparator /> : null}
      {group}
    </Fragment>
  ));
}

/** How far a floating button stands from its part: close by, or further out to clear the words beside it. */
const PART_GAPS = [8, 28];

/** The first of `tops` where a box of `size` at `left` covers none of the drawing's words, else the one covering least. */
function clearSpot(drawing: VisualView, part: Element, left: number, tops: number[], size: { width: number; height: number }): number {
  const words = [...drawing.dom.querySelectorAll('svg text')].filter(text => !part.contains(text)).map(text => text.getBoundingClientRect());
  const covered = (top: number) => words.reduce((sum, box) =>
    sum + Math.max(0, Math.min(box.right, left + size.width) - Math.max(box.left, left)) * Math.max(0, Math.min(box.bottom, top + size.height) - Math.max(box.top, top)), 0);
  return tops.reduce((best, top) => (covered(top) < covered(best) ? top : best));
}

/** Measures again when the drawing or its box changes, and as it scrolls sideways in its frame. */
function usePlace(measure: () => { left: number; top: number } | null, drawing: VisualView | null, changes: readonly unknown[]): { left: number; top: number } | null {
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const update = () => {
      const next = measure();
      setPlace(before => (before?.left === next?.left && before?.top === next?.top ? before : next));
    };
    update();
    drawing?.dom.addEventListener('scroll', update, true);
    return () => drawing?.dom.removeEventListener('scroll', update, true);
  }, [drawing, ...changes]);
  return place;
}

/** Comment on the part the pointer rests on, above its end, without picking it first. */
function HoverButton({ view }: { view: EditorView }): ReactNode {
  const { drawing, element } = useVisualHover();
  const bar = useRef<HTMLDivElement>(null);
  const picked = useStore(drawing?.store ?? NO_DRAWING, state => state.part);
  const selection = useEditor(hold => hold.state?.selection);
  const isPicked = !!drawing && !!element && selection instanceof NodeSelection && view.nodeDOM(selection.from) === drawing.dom && drawing.isPicked(element);
  const place = usePlace(() => {
    const page = view.dom.closest('.doc-page');
    if (!page || !drawing || !element?.isConnected) return null;
    const origin = page.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    const size = bar.current?.offsetWidth || 36;
    const left = Math.min(at.right - size / 2, origin.right - size);
    const top = clearSpot(drawing, element, left, [2, 18].map(gap => at.top - gap - size), { width: size, height: size });
    return { left: left - origin.left, top: top - origin.top };
  }, drawing, [element, picked, selection]);
  if (!drawing || !element || isPicked || !canComment() || !place) return null;
  const hold = (held: boolean) => {
    useVisualHover.setState({ held });
    if (!held) drawing.leaveHover();
  };
  return (
    <Card ref={bar} data-visual-hover="" className="absolute z-30 p-1" style={place}
      onPointerEnter={() => hold(true)} onPointerLeave={() => hold(false)} onMouseDown={event => event.preventDefault()}>
      <TipButton square tip={uiText('Comment')} aria-label={uiText('Comment on this part')}
        onClick={() => {
          hold(false);
          useVisualHover.setState({ drawing: null, element: null });
          if (drawing.pick(element)) void commentOnSelection();
        }}>
        <MessageSquare className="size-4" />
      </TipButton>
    </Card>
  );
}

const NO_DRAWING = createStore<{ part?: unknown }>(() => ({}));

function Toolbar({ drawing, view, selected, box }: { drawing: VisualView; view: EditorView; selected: NodeSelection; box: MediaBox }): ReactNode {
  const { item, part, title, menuAt } = useStore(drawing.store);
  const writable = useDocs(state => state.writable) && view.editable && !selected.node.attrs.suggestId;
  const editing = !useProposedEdits() && writable;
  const [editData, setEditData] = useState<Publication | null>(null);
  const [change, setChange] = useState<Publication | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const keepBarFocus = useRef(true);
  const actions = useSelectionActions(each => each.actions);
  const ownsSource = editing && maybeSession()?.viewer.role === 'owner';
  const canSample = !!maybeSession()?.sample;
  const held = useHeldReason();
  const changeLabel = changeButtonLabel(visualKindOf(item?.visual));
  const noun = widgetNoun(item?.visual);
  const { data } = selected.node.attrs;
  const wide = isWide(data.width);
  const size = wide ? null : (sizeOf(data.width) ?? 'full');
  const hasInlineData = useMemo(() => item && publicationData(item).length > 0, [item]);
  const place = usePlace(() => {
    const page = view.dom.closest('.doc-page');
    const element = drawing.pickedElement;
    if (!page || !element) return null;
    const size = { width: bar.current?.offsetWidth || 72, height: bar.current?.offsetHeight || 40 };
    const origin = page.getBoundingClientRect();
    const at = element.getBoundingClientRect();
    const left = Math.max(origin.left, Math.min(at.left + at.width / 2 - size.width / 2, origin.right - size.width));
    const [near, far] = PART_GAPS as [number, number];
    // Under it first, over it next; further out only when both cover words.
    const tops = [at.bottom + near, at.top - near - size.height, at.top - far - size.height, at.bottom + far];
    return { left: left - origin.left, top: clearSpot(drawing, element, left, tops, size) - origin.top };
  }, drawing, [part, item, box]);
  // The buttons come after the pick: hover words already under the pointer move clear of them.
  useLayoutEffect(() => drawing.placeTip(), [drawing, place]);
  const toggleWide = () => (wide ? update('width', 'full', uiText('Full page width removed')) : update('width', WIDE_WIDGET, uiText('Widget set to full page width')));
  const update = (key: 'width' | 'height' | 'align', value: string | number, words: string) => {
    const { selection, tr } = view.state;
    if (!editing || !(selection instanceof NodeSelection) || selection.node !== selected.node)
      return void toast.add({ title: uiText('The widget changed or was deleted.') });
    const pos = selection.from;
    if (data[key] !== value) {
      tr.setNodeAttribute(pos, 'data', { ...data, [key]: value });
      view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, pos)));
      announce(words);
    }
    view.focus();
  };
  const remove = () => {
    const { selection, tr } = view.state;
    if (!writable || !(selection instanceof NodeSelection) || selection.node !== selected.node) return;
    const { $from } = selection;
    if ($from.parent.type.name === 'figure') tr.replaceWith($from.before(), $from.after(), $from.parent.children.slice(1));
    else tr.deleteSelection();
    view.dispatch(tr.setMeta(FROM_BLOCK_MENU, true).scrollIntoView());
    view.focus();
    announce(noun === 'chart' ? uiText('Chart deleted') : uiText('Widget deleted'));
  };
  const menu = (anchor: () => HTMLElement, onPick?: (keepTrigger: boolean) => void) => (
    <WidgetMenuItems
      drawing={drawing}
      noun={noun}
      anchor={anchor}
      editData={ownsSource && item != null && hasInlineData ? () => setEditData(item) : null}
      size={editing ? { at: size, wide, set: width => update('width', width, uiFormat`Size set to ${IMAGE_SIZES.find(row => row.width === width)!.label}`), toggleWide } : null}
      align={editing ? { at: data.align ?? 'left', set: (value, words) => update('align', value, words) } : null}
      remove={writable ? remove : null}
      onPick={onPick}
    />
  );
  /** A picked part gets the two things said about it, beside it; the whole widget gets its own at its corner. */
  const onPart = !!part && !!place;
  const spot = onPart ? place : { left: box.left + box.width - 6, top: box.top + 6, transform: 'translateX(-100%)' };
  return (
    <>
      <Card ref={bar} role="toolbar" aria-label={uiText('Widget actions')} data-visual-bar="" data-on-part={onPart ? '' : undefined}
        className="absolute z-30 flex items-center p-1"
        style={spot}
        onMouseDown={event => event.preventDefault()}
        onKeyDown={event => { if (event.key === 'Escape') view.focus(); }}>
        {onPart ? (
          WIDGET_ACTIONS.toReversed().map(key => {
            const action = actions[key];
            if (!action?.available()) return null;
            const Icon = action.icon;
            return (
              <TipButton key={key} square tip={action.label} aria-label={action.label} onClick={() => action.run(bar.current ?? drawing.dom)}>
                <Icon className="size-4" />
              </TipButton>
            );
          })
        ) : (
          <>
            {ownsSource && item != null && hasInlineData && (
              <OnlineButton held={held} square tip={uiText('Edit data')} aria-label={uiText('Edit data')} data-testid="visual-edit-data" onClick={() => setEditData(item)}>
                <Table2 className="size-4" />
              </OnlineButton>
            )}
            {ownsSource && item?.code && item.visual != null && canSample && (
              <OnlineButton held={held} square tip={changeLabel} aria-label={changeLabel} data-testid="visual-change" onClick={() => setChange(item)}>
                <Sparkles className="size-4 text-chrome-accent" />
              </OnlineButton>
            )}
            {canComment() && <TipButton square tip={uiText('Comment')} aria-label={uiText('Comment')} onClick={() => void commentOnSelection()}><MessageSquare className="size-4" /></TipButton>}
            <ChromeMenu
              mark="data-visual-bar"
              align="end"
              tip={{ label: uiText('More actions') }}
              onOpenChange={open => { if (open) keepBarFocus.current = true; }}
              finalFocus={closeType => {
                if (!keepBarFocus.current || closeType !== 'keyboard') return false;
                const doc = view.dom.ownerDocument;
                const active = doc.activeElement;
                return active === null || active === doc.body || active.closest('[role="menu"]') !== null;
              }}
              trigger={<ChromeButton square aria-label={uiText('More actions')}><MoreHorizontal className="size-4" /></ChromeButton>}
            >
              {menu(() => bar.current ?? drawing.dom, keep => { keepBarFocus.current = keep; })}
            </ChromeMenu>
          </>
        )}
      </Card>
      {menuAt && (
        <AnchoredMenu left={menuAt.left} top={menuAt.top} open mark="data-visual-bar" label={uiText('More actions')}
          onClose={() => {
            drawing.store.setState({ menuAt: undefined });
            focusTextIfLost(view);
          }}>
          {menu(() => view.dom.ownerDocument.querySelector<HTMLElement>('[data-block-dots] button') ?? drawing.dom)}
        </AnchoredMenu>
      )}
      {editing && <EmbedResizeHandles box={box} drawing={drawing} data={data} onResize={update} />}
      {editData && <EditDataDialog item={editData} title={title} writable={ownsSource} refresh={() => void drawing.load()} close={() => setEditData(null)} />}
      {change && <ChangeVisualDialog item={change} title={title} writable={ownsSource} refresh={() => void drawing.load()} close={() => setChange(null)} />}
    </>
  );
}

export function VisualLayer(): ReactNode {
  const view = useEditor(hold => hold.view);
  const selection = useEditor(hold => hold.state?.selection);
  const selected = selection instanceof NodeSelection && selection.node.type.name === 'embed' ? selection : null;
  const { box, element } = useMediaBox(view, selected?.from ?? null);
  const drawing = element && views.get(element);
  if (!view) return null;
  return (
    <>
      <HoverButton view={view} />
      {selected && box && drawing && <Toolbar key={selected.node.attrs.bid} drawing={drawing} view={view} selected={selected} box={box} />}
    </>
  );
}

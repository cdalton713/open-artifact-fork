/**
 * The properties panel at the editor's right edge.
 *
 * With nothing selected it shows the slide: its transition and its
 * background. With elements selected it shows, top to bottom: Size, Layout,
 * the element's own content (image or video, icon, connector, line, table,
 * embed), Appearance, Text, Effects and the Advanced settings. Text elements
 * show Text before Appearance, everything else the other way round.
 *
 * A Properties / Theme switch heads the panel; the Theme tab restyles the
 * whole deck from an installed design system's look (ThemePanel.tsx). The
 * stage's top-right card toggles the panel, and it can be resized from its
 * left edge; the width and the tab are remembered per browser.
 */

import { uiFormat, uiText } from '../../i18n/locale.ts';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import {
  SLIDE_SIZE_PRESETS,
  STYLED_TRANSITIONS,
  isTextual,
  nodeAt,
  setSlideSize,
  setTransition,
  slideDimensions,
  TRANSITIONS,
  type DeckGuides,
  type DeckSize,
  type SlideNode,
  type StyledTransition,
  type Transition,
} from '@openartifactsai/slides-core';
import { Button } from '@openartifactsai/ui';
import { announce } from '@openartifactsai/editor-kit';
import { ChoiceRow, IconButton, Note, NumberInput, Row, Section, Segmented, SelectInput, SwitchInput } from './kit.tsx';
import { ThemePanel } from '../ThemePanel.tsx';
import { useSelectedNodes } from '../../state/selection.ts';
import { useDeck } from '../../state/deck.ts';
import { Minus, Plus, X } from 'lucide-react';
import { ChromeButton } from '@openartifactsai/editor-kit/react';
import { useChartFocus } from '../../state/chart-focus.ts';
import { useDiagramFocus } from '../../state/diagram-focus.ts';
import { propertiesWanted, useView, type PanelTab } from '../../state/view.ts';
import { installSlideStyles } from '../../render/css.ts';
import { ChartSection } from '../../charts/ChartSection.tsx';
import { DiagramSection } from '../../diagram/DiagramSection.tsx';
import { AnimatePanel } from './AnimatePanel.tsx';
import { LayersPanel } from './LayersPanel.tsx';
import { LinkSection } from './LinkSection.tsx';
import { ScrollArea } from './ScrollArea.tsx';
import { ObjectLinkSection } from './ObjectLinkSection.tsx';
import { AdvancedSection } from './AdvancedSection.tsx';
import { ConnectorSection, EmbedSection, IconSection, ImageSection, LineSection, TableSection } from './ContentSections.tsx';
import { LayoutSection, SizeSection } from './LayoutSections.tsx';
import { AppearanceSection, BackgroundRow, EffectsSection, isLineNode } from './StyleSections.tsx';
import { TextSection } from './TextSection.tsx';
import { textTargets } from '../../lib/text-targets.ts';
import { changeTarget, type Target } from './shared.tsx';
import { landAfterRowPress } from '../../lib/focus-landing.ts';
import { slideSizeName } from '../../lib/slide-size-name.ts';
import { noticeSlideSize } from '../../services/slide-size-notice.ts';
import { holdHandle, isHandlePress, moveHandle, PANEL_PRESS_DELAY, pressedWidth, type HandlePointer } from '../../lib/panel-width.ts';
import { dragCover, type DragCover } from '@openartifactsai/ui/drag-cover';

/* -------------------------------------------------------------------------- */
/* Width                                                                       */
/* -------------------------------------------------------------------------- */

const WIDTH_KEY = 'open-artifacts-slides:properties-width';
const DEFAULT_WIDTH = 304;
const MIN_WIDTH = 285;

/** The widest the panel may get: 560px, and always 120px of room for the stage. */
function maxWidth(): number {
  return Math.min(560, window.innerWidth - 120);
}

function clampWidth(width: number): number {
  return Math.round(Math.max(MIN_WIDTH, Math.min(maxWidth(), width)));
}

/** The panel's remembered width, px. */
export function propertiesWidth(): number {
  try {
    const stored = Number(localStorage.getItem(WIDTH_KEY));
    return stored ? clampWidth(stored) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

function saveWidth(width: number): void {
  try {
    if (width === DEFAULT_WIDTH) localStorage.removeItem(WIDTH_KEY);
    else localStorage.setItem(WIDTH_KEY, String(width));
  } catch {
    // Storage is a convenience: without it the panel opens at its default width.
  }
}

/** The panel's width, its resize handle's props, and re-clamping on window resize. */
function usePanelWidth(): { width: number; handle: ReactNode } {
  const [width, setWidth] = useState(propertiesWidth);
  const drag = useRef<{ pointer: HandlePointer; width: number; mouse: boolean } | null>(null);
  const latest = useRef(width);
  latest.current = width;
  // Only a drag sets this (not Home, End, arrows or a press); it lasts while the page is open.
  const dragged = useRef<number | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cover = useRef<DragCover | null>(null);
  useEffect(() => {
    const onResize = (): void => setWidth((w) => clampWidth(w));
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      clearTimeout(pressTimer.current);
      cover.current?.hide();
    };
  }, []);

  const commit = (next: number): number => {
    const clamped = clampWidth(next);
    setWidth(clamped);
    saveWidth(clamped);
    return clamped;
  };
  const press = (): void => {
    const presets = { home: clampWidth(DEFAULT_WIDTH), min: clampWidth(MIN_WIDTH), max: clampWidth(maxWidth()), dragged: dragged.current };
    commit(pressedWidth(latest.current, presets));
  };
  const cancelPress = (): void => {
    clearTimeout(pressTimer.current);
    pressTimer.current = undefined;
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    cancelPress();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: holdHandle(event.clientX, event.clientY), width, mouse: event.pointerType === 'mouse' };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const held = drag.current;
    if (!held) return;
    held.pointer = moveHandle(held.pointer, event.clientX, event.clientY);
    if (!held.pointer.dragging) return;
    // Over the stage's frames the drag would select or lose the pointer; the cover keeps it, and the cursor.
    (cover.current ??= dragCover(event.currentTarget.ownerDocument, 'col-resize')).show();
    setWidth(clampWidth(held.width + held.pointer.x - event.clientX));
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    const held = drag.current;
    if (!held) return;
    drag.current = null;
    cover.current?.hide();
    held.pointer = moveHandle(held.pointer, event.clientX, event.clientY);
    if (held.pointer.dragging) {
      dragged.current = commit(held.width + held.pointer.x - event.clientX);
    } else if (isHandlePress(held.pointer)) {
      if (held.mouse) pressTimer.current = setTimeout(press, PANEL_PRESS_DELAY);
      else press();
    }
  };
  /** The pointer was taken away: keep what a drag reached, never count it as a press. */
  const onPointerLost = (): void => {
    const held = drag.current;
    if (!held) return;
    drag.current = null;
    cover.current?.hide();
    if (held.pointer.dragging) dragged.current = commit(latest.current);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === 'ArrowLeft') commit(width + step);
    else if (event.key === 'ArrowRight') commit(width - step);
    else if (event.key === 'Home') commit(MIN_WIDTH);
    else if (event.key === 'End') commit(maxWidth());
    else if (event.key === 'Enter' || event.key === ' ') {
      if (!event.repeat) press();
    } else return;
    event.preventDefault();
  };

  const handle = (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={uiText('Resize the properties panel')}
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={maxWidth()}
      tabIndex={0}
      title={uiText('Drag to resize. Click to step through sizes, double-click to reset.')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerLost}
      onLostPointerCapture={onPointerLost}
      onDoubleClick={() => {
        cancelPress();
        commit(DEFAULT_WIDTH);
      }}
      onKeyDown={onKeyDown}
      className="group absolute inset-y-0 -left-1 z-10 flex w-2 cursor-col-resize justify-center outline-none"
    >
      <span className="h-full w-px bg-transparent transition-colors group-hover:bg-chrome-accent group-focus-visible:bg-chrome-accent group-active:bg-chrome-accent" />
    </div>
  );
  return { width, handle };
}

/* -------------------------------------------------------------------------- */
/* Panel                                                                       */
/* -------------------------------------------------------------------------- */

type TransitionChoice = Transition | StyledTransition | 'none';

const TRANSITION_LABELS: Record<TransitionChoice, string> = {
  none: uiText('None'),
  fade: uiText('Fade'),
  push: uiText('Push'),
  magic: uiText('Magic move'),
  cover: uiText('Cover'),
  uncover: uiText('Uncover'),
  wipe: uiText('Wipe'),
  cube: uiText('Cube'),
  split: uiText('Split'),
  box: uiText('Box'),
  diamond: uiText('Diamond'),
  circle: uiText('Circle'),
  clock: uiText('Clock'),
  blinds: uiText('Blinds'),
  zoom: uiText('Zoom'),
  black: uiText('Fade through black'),
};

const TRANSITION_TIP = uiText('How this slide leaves for the next one in Present');

const MAGIC_MOVE_NOTE =
  uiText('Magic move animates elements this slide shares with the next one into their new place. Duplicate the slide, then move or resize \u2014 duplicates keep the element identity that pairs them up.');

/* -------------------------------------------------------------------------- */
/* Tab                                                                         */
/* -------------------------------------------------------------------------- */

/** The panel's tab. Closed on Animate, the panel opens on Properties next. */
function usePanelTab(): [PanelTab, (tab: PanelTab) => void] {
  const tab = useView((s) => s.panelTab);
  const setTab = useView((s) => s.setPanelTab);
  useEffect(
    () =>
      useView.subscribe((state, before) => {
        if (propertiesWanted(before) && !propertiesWanted(state) && state.panelTab === 'animate') setTab('properties');
      }),
    [setTab],
  );
  return [tab, setTab];
}

/** The panel. */
export function PropertiesPanel(): ReactNode {
  const { slide, slideId, readOnly, paths, nodes } = useSelectedNodes();
  const { width, handle } = usePanelWidth();
  const compact = useView((s) => s.compact);
  const [tab, setTab] = usePanelTab();
  const dataAsked = useChartFocus((focus) => focus.dataAsked);
  const stepsAsked = useDiagramFocus((focus) => focus.stepsAsked);
  useEffect(() => {
    if (dataAsked || stepsAsked) setTab('properties');
  }, [dataAsked, stepsAsked]);
  // Several slides selected: the slide sections change all of them.
  const slideSelection = useView((s) => s.slideSelection);
  const entries = useDeck((s) => s.slides);
  const deckReadOnly = useDeck((s) => s.readOnly);
  const showRulers = useView((s) => s.showRulers);
  const multi = nodes.length === 0 && slideId !== null && slideSelection.length > 1 && slideSelection.includes(slideId);
  const target: Target | null = useMemo(() => {
    if (!slide) return null;
    const base = { slide, paths: nodes.length ? paths : [[]], nodes };
    return multi ? { ...base, slides: slideSelection.flatMap((id) => (entries[id] ? [{ id, slide: entries[id].slide }] : [])) } : base;
  }, [slide, paths, nodes, multi, slideSelection, entries]);

  let body: ReactNode = null;
  if (multi ? deckReadOnly : readOnly) {
    body = (
      <>
        <Note className="py-4">{uiText('This presentation is read-only here, so its properties can\u2019t be edited.')}</Note>
        {showRulers ? <GuidesSection editable={!deckReadOnly} /> : null}
      </>
    );
  } else if (slide && target && slideId) {
    body =
      nodes.length === 0 ? (
        <SlideSections target={target} />
      ) : (
        <>
          <ElementSections target={target} nodes={nodes} />
          <AdvancedSection target={target} />
        </>
      );
  }

  return (
    <aside
      data-open-artifacts-properties
      aria-label={uiText('Properties')}
      style={{ width: compact ? undefined : width }}
      className="relative flex h-full shrink-0 flex-col border-l border-chrome-sep bg-chrome text-chrome-fg"
      onClickCapture={(event) => landAfterRowPress(event.nativeEvent, event.currentTarget)}
    >
      {compact ? null : handle}
      <div className="flex shrink-0 items-center gap-2 border-b border-chrome-sep px-3 py-2">
        <div className="min-w-0 flex-1">
        <Segmented<PanelTab>
          aria-label={uiText('Panel')}
          value={tab}
          options={[
            { value: 'properties', label: uiText('Properties') },
            { value: 'theme', label: uiText('Theme') },
            { value: 'animate', label: uiText('Animate') },
            { value: 'layers', label: uiText('Layers') },
          ]}
          onChange={setTab}
        />
        </div>
        {compact ? (
          <ChromeButton square aria-label={uiText('Close properties')} onClick={() => {
            useView.getState().toggle('showProperties', false);
            document.querySelector<HTMLElement>('[data-open-artifacts-end-row] [data-properties-toggle]')?.focus({ preventScroll: true });
          }}>
            <X className="size-4" />
          </ChromeButton>
        ) : null}
      </div>
      <ScrollArea className="flex min-h-0 flex-1 flex-col" scrollerClassName="min-h-0 flex-1 overscroll-contain pb-1">
        {tab === 'theme' ? (
          <ThemePanel />
        ) : tab === 'animate' ? (
          <AnimatePanel target={target} />
        ) : tab === 'layers' ? (
          <LayersPanel target={target} />
        ) : (
          body
        )}
      </ScrollArea>
    </aside>
  );
}

function sizePresetLabel(size: DeckSize): string {
  switch (size) {
    case '16:9':
      return uiText('Widescreen');
    case '4:3':
      return uiText('Standard 4:3');
    case '9:16':
      return uiText('Portrait');
    case '1:1':
      return uiText('Square');
    default:
      return slideSizeName(size);
  }
}

/** Sections shown for the slide itself (or every selected slide): size, transition, advance, loop, guides, background. */
function SlideSections({ target }: { target: Target }): ReactNode {
  const { slide } = target;
  const index = useDeck((s) => s.index);
  const currentSize: DeckSize = index.size ?? '16:9';
  const presetMatch = SLIDE_SIZE_PRESETS.some((p) => p.size === currentSize);

  const transitionOf = (s: typeof slide): TransitionChoice =>
    s.transitionStyle?.as ?? s.transition ?? 'none';
  const transitions = new Set((target.slides ?? [{ slide }]).map((s) => transitionOf(s.slide)));
  const allStyled = [...STYLED_TRANSITIONS] as readonly string[];

  const sizePicker = useRef<HTMLDivElement>(null);
  const setDeckSize = (nextSize: DeckSize): void => {
    if (nextSize === currentSize) return;
    setSlideSize(nextSize);
    installSlideStyles();
    const updated = { ...useDeck.getState().index };
    if (nextSize === '16:9') delete updated.size;
    else updated.size = nextSize;
    useDeck.getState().apply(uiText('Slide size'), { index: updated });
    noticeSlideSize(currentSize, nextSize, sizePicker.current?.querySelector('button') ?? null);
  };

  const advanceSec = slide.advance;

  return (
    <>
      <Section title={uiText('Slide')}>
        <Row label={uiText('Size')}>
          <div ref={sizePicker} className="contents">
            <SelectInput<string>
              aria-label={uiText('Size')}
              value={presetMatch ? currentSize : '__custom__'}
              options={[
                ...SLIDE_SIZE_PRESETS.map((p) => ({ value: p.size, label: sizePresetLabel(p.size) })),
                ...(presetMatch ? [] : [{ value: '__custom__', label: `${uiText('Custom')} (${currentSize})` }]),
              ]}
              onChange={(value) => {
                if (value !== '__custom__') setDeckSize(value as DeckSize);
              }}
            />
          </div>
        </Row>
        <Row label={uiText('Transition')} tip={TRANSITION_TIP}>
          <SelectInput<TransitionChoice>
            aria-label={uiText('Transition')}
            title={TRANSITION_TIP}
            value={transitions.size === 1 ? [...transitions][0]! : null}
            placeholder={uiText('Mixed')}
            options={(['none', ...TRANSITIONS, ...STYLED_TRANSITIONS] as const).map((t) => ({
              value: t,
              label: TRANSITION_LABELS[t],
            }))}
            onChange={(value) =>
              changeTarget(target, uiText('Transition'), (s) => {
                if (value === 'none') {
                  const { transitionStyle: _ts, ...rest } = setTransition(s, undefined);
                  return rest;
                }
                if (allStyled.includes(value)) {
                  const base = setTransition(s, undefined);
                  return { ...base, transitionStyle: { ...(s.transitionStyle ?? {}), as: value as StyledTransition } };
                }
                const { transitionStyle: _ts, ...base } = setTransition(s, value as Transition);
                return base;
              })
            }
          />
        </Row>
        <Row label={uiText('Advance')}>
          <SelectInput<'click' | 'after'>
            aria-label={uiText('Advance')}
            value={advanceSec !== undefined ? 'after' : 'click'}
            options={[
              { value: 'click', label: uiText('On click') },
              { value: 'after', label: advanceSec !== undefined ? uiFormat`After ${advanceSec} s` : uiText('After 5 s') },
            ]}
            onChange={(mode) =>
              changeTarget(target, uiText('Advance'), (s) => {
                if (mode === 'click') {
                  const { advance: _a, ...rest } = s;
                  return rest;
                }
                return { ...s, advance: s.advance ?? 5 };
              })
            }
          />
        </Row>
        {advanceSec !== undefined ? (
          <Row label={uiText('Delay')}>
            <NumberInput
              aria-label={uiText('Advance')}
              value={advanceSec}
              min={1}
              max={3600}
              unit="s"
              onCommit={(v) =>
                changeTarget(target, uiText('Advance'), (s) => {
                  if (!v) {
                    const { advance: _a, ...rest } = s;
                    return rest;
                  }
                  return { ...s, advance: Math.max(1, Math.min(3600, Math.round(v))) };
                })
              }
            />
          </Row>
        ) : null}
        <Row label={uiText('Loop')} tip={uiText('Starts over after the last slide.')}>
          <SwitchInput
            aria-label={uiText('Loop')}
            checked={Boolean(slide.loop)}
            onChange={(on) =>
              changeTarget(target, uiText('Loop'), (s) => {
                if (on) return { ...s, loop: true };
                const { loop: _l, ...rest } = s;
                return rest;
              })
            }
          />
        </Row>
      </Section>
      <Section title={uiText('Appearance')}>
        <BackgroundRow target={target} />
      </Section>
      <GuidesSection editable />
      <Note className="pt-3">{MAGIC_MOVE_NOTE}</Note>
    </>
  );
}

/** The deck's guides, by position; without `editable` they are only shown. */
function GuidesSection({ editable = false }: { editable?: boolean }): ReactNode {
  const index = useDeck((s) => s.index);
  const dims = slideDimensions(index.size ?? '16:9');
  const guides: DeckGuides = index.guides ?? {};
  const xGuides = guides.x ?? [];
  const yGuides = guides.y ?? [];

  const updateGuides = (label: string, next: DeckGuides): void => {
    const clean: DeckGuides = {};
    if (next.x && next.x.length > 0) clean.x = next.x;
    if (next.y && next.y.length > 0) clean.y = next.y;
    if (next.zero && next.zero !== 'top-left') clean.zero = next.zero;
    const hasGuides = Boolean(clean.x || clean.y || clean.zero);
    const updated = { ...useDeck.getState().index };
    if (hasGuides) updated.guides = clean;
    else delete updated.guides;
    useDeck.getState().apply(label, { index: updated });
  };

  return (
    <Section title={uiText('Guides')} collapsible defaultOpen={xGuides.length > 0 || yGuides.length > 0}>
      <ChoiceRow<'top-left' | 'center'>
        label={uiText('Zero point')}
        value={guides.zero ?? 'top-left'}
        options={[
          { value: 'top-left', label: uiText('Top left') },
          { value: 'center', label: uiText('Center') },
        ]}
        onChange={(zero) => updateGuides(uiText('Zero point'), { ...guides, zero })}
        disabled={!editable}
      />
      {editable ? (
        <Row label={uiText('Add guide')}>
          <div className="flex flex-wrap gap-1">
            <Button
              size="sm"
              variant="ghost"
              icon={<Plus className="size-3" />}
              onClick={() => {
                const pos = Math.round(dims.width / 2);
                updateGuides(uiText('Add guide'), { ...guides, x: [...xGuides, pos] });
                announce(uiText('Vertical guide added'));
              }}
            >
              {uiText('Vertical')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={<Plus className="size-3" />}
              onClick={() => {
                const pos = Math.round(dims.height / 2);
                updateGuides(uiText('Add guide'), { ...guides, y: [...yGuides, pos] });
                announce(uiText('Horizontal guide added'));
              }}
            >
              {uiText('Horizontal')}
            </Button>
          </div>
        </Row>
      ) : null}
      {xGuides.map((pos, i) => (
        <Row key={`gx-${i}`} label={uiText('Vertical')}>
          <span className="flex-1 text-xs tabular-nums text-chrome-fg">{pos}px</span>
          {editable ? (
            <IconButton
              size="sm"
              label={uiText('Remove vertical guide')}
              icon={<Minus className="size-3.5" />}
              onClick={() => {
                updateGuides(uiText('Remove vertical guide'), { ...guides, x: xGuides.filter((_, idx) => idx !== i) });
                announce(uiText('Vertical guide removed'));
              }}
            />
          ) : null}
        </Row>
      ))}
      {yGuides.map((pos, i) => (
        <Row key={`gy-${i}`} label={uiText('Horizontal')}>
          <span className="flex-1 text-xs tabular-nums text-chrome-fg">{pos}px</span>
          {editable ? (
            <IconButton
              size="sm"
              label={uiText('Remove horizontal guide')}
              icon={<Minus className="size-3.5" />}
              onClick={() => {
                updateGuides(uiText('Remove horizontal guide'), { ...guides, y: yGuides.filter((_, idx) => idx !== i) });
                announce(uiText('Horizontal guide removed'));
              }}
            />
          ) : null}
        </Row>
      ))}
    </Section>
  );
}

/** The texts inside the target when it is containers alone. */
function textsInBoxes(target: Target): Target | null {
  const { paths, inBoxes } = textTargets(target.slide, target.paths);
  return inBoxes && paths.length ? { ...target, paths, nodes: paths.map((path) => nodeAt(target.slide, path)!) } : null;
}

/** Sections shown for selected elements. */
function ElementSections({ target, nodes }: { target: Target; nodes: SlideNode[] }): ReactNode {
  const kinds = new Set(nodes.map((n) => n.kind));
  const only = kinds.size === 1 ? [...kinds][0]! : null;
  const isLine = nodes.every((n) => n.kind === 'rule' || (n.kind === 'shape' && n.shape === 'line'));
  const allText = nodes.every(isTextual);
  const inBoxes = textsInBoxes(target);
  const isChart = only === 'chart';
  // Connectors draw their own Appearance (line, color, width).
  const appearance =
    only === 'connector' ? null : (
      <AppearanceSection
        target={target}
        fill={!isLine}
        gradients={!isChart && !nodes.some((n) => n.kind === 'icon' || isLineNode(n))}
        radius={!isLine && only !== 'icon' && only !== 'svg' && !nodes.some((n) => n.kind === 'shape' && n.shape !== 'rect' && n.shape !== 'rounded')}
        border={!isLine && only !== 'svg' && only !== 'embed'}
      />
    );
  return (
    <>
      <LinkSection target={target} />
      <ChartSection target={target} />
      <DiagramSection target={target} />
      <SizeSection target={target} />
      <LayoutSection target={target} />
      <ImageSection target={target} />
      <IconSection target={target} />
      <ConnectorSection target={target} />
      <LineSection target={target} />
      <TableSection target={target} />
      <EmbedSection target={target} />
      {allText ? null : appearance}
      {inBoxes ? <TextSection target={inBoxes} inBoxes /> : <TextSection target={target} />}
      {allText ? appearance : null}
      <EffectsSection target={target} />
      <ObjectLinkSection target={target} />
    </>
  );
}

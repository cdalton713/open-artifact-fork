/**
 * Appearance and effects of the properties panel.
 *
 * - Appearance: Fill (none, a color or a gradient; lines take a flat
 *   color), Opacity, Radius (one value, or one per corner) and Border
 *   (a stroke style, then its color and its width, one or per side).
 * - Effects: drop and inner shadows, layer blur and background blur, and a
 *   picture's contact shadow and reflection, each added from the section's
 *   "+" menu ("Add to Effects") and removed from its row. On text, "Drop
 *   shadow" shadows the letters (`text-shadow`).
 *
 * The other filters, the blend mode and the transform are in Advanced.
 * Values are parsed and formatted by the core so the panel writes exactly
 * what the slide compiler reads.
 */

import { uiFormat, uiText } from '../../i18n/locale.ts';
import { Ban, Minus, Plus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  LIMITS,
  canFlipPicture,
  formatBackground,
  formatBorder,
  formatFilters,
  formatShadows,
  isTextual,
  parseBackground,
  parseBorder,
  parseFilters,
  parseShadows,
  type Background,
  type Border,
  type Filters,
  type Gradient,
  type Shadow,
  type Slide,
  type SlideNode,
  type StyleMap,
  type StylePatch,
} from '@openartifactsai/slides-core';
import { ChromeMenu, ChromeMenuItem } from '@openartifactsai/editor-kit/react';
import { ColorField, ColorRow, useColorGroups } from './ColorField.tsx';
import { fillKindOf, fillKindOptions, fillPreview, startGradient, useShownFill } from './Fills.tsx';
import { GradientEditor } from './GradientEditor.tsx';
import { StrokeDashedIcon, StrokeDottedIcon, StrokeSolidIcon } from './icons.tsx';
import { IconButton, NumberInput, PanelField, QuadRow, Row, Section, Segmented, SliderInput, type Quad } from './kit.tsx';
import { widestBorder } from '../../lib/border-width.ts';
import { canLoseFill, cornersCss, fillState, isOutlinedPicture } from '../../lib/box-look.ts';
import { NO_LANDING_MARK } from '../../lib/focus-landing.ts';
import { FLOOR_START, floorStrength, withFloor, type FloorEffect } from '../../lib/picture-floor.ts';
import { flatGround, groundOf, sameGround, withGroundColor, withGroundGradient } from '../../lib/slide-ground.ts';
import { changeTarget, commitCss, patchTarget, sharedStyle, type Target } from './shared.tsx';

/** Why a control is unavailable. */
const BORDER_REQUIRED_REASON = uiText('Add a border first');
const SHAPE_SIDES_REASON = uiText('A shape draws one stroke all round');
const LINE_DASH_REASON = uiText('A line is solid (a connector can dash)');
const SILHOUETTE_REASON = uiText('Not on diamond or arrow shapes');
const INNER_TEXT_REASON = uiText('Inner shadow needs a fill or border on this text');
const MAX_EFFECTS_REASON = uiFormat`At most ${LIMITS.shadows} per element`;

/** The color a new border starts with. */
export const DEFAULT_STROKE = '#141413';

/** A rule or a line shape. */
export const isLineNode = (n: SlideNode): boolean => n.kind === 'rule' || (n.kind === 'shape' && n.shape === 'line');
/** A shape that strokes all round (`border` only, no sides). */
const strokesAllRound = (n: SlideNode): boolean => n.kind === 'shape' || n.kind === 'rule';
/** A shape drawn with a clip path (no box shadow, no backdrop). */
const isSilhouette = (n: SlideNode): boolean => n.kind === 'shape' && (n.shape === 'diamond' || n.shape.startsWith('arrow-'));

/** The selected elements that pass `keep`. */
function only(target: Target, keep: (node: SlideNode) => boolean): Target {
  const kept = target.nodes.flatMap((node, i) => (keep(node) ? [i] : []));
  return { ...target, nodes: kept.map((i) => target.nodes[i]!), paths: kept.map((i) => target.paths[i]!) };
}

/* -------------------------------------------------------------------------- */
/* Fill                                                                        */
/* -------------------------------------------------------------------------- */

/** Props of {@link FillField}. */
interface FillFieldProps {
  label: string;
  slide: Slide;
  background: Background | null;
  mixed: boolean;
  /** `offered`: a color can become a gradient. `kept`: a gradient that is there can be edited, or turned into a color for good. */
  gradients: 'offered' | 'kept' | 'none';
  allowNone: boolean;
  /** The color a gradient leaves when it is switched to one. */
  flat: string;
  onColor: (color: string | null) => void;
  onGradient: (gradient: Gradient) => void;
}

/** The color field of a fill: the deck's colors, a picker and, where it may be a gradient, a Color / Gradient switch. */
function FillField({ label, slide, background, mixed, gradients, allowNone, flat, onColor, onGradient }: FillFieldProps): ReactNode {
  const groups = useColorGroups();
  const kind = fillKindOf(background);
  const preview = fillPreview(useShownFill(background, slide));
  const color = background?.color && background.color !== 'transparent' ? background.color : null;
  const switched = !mixed && gradients !== 'none' && (kind === 'gradient' || (kind === 'color' && gradients === 'offered'));
  return (
    <ColorField
      aria-label={label}
      value={mixed ? null : color}
      mixed={mixed}
      allowNone={allowNone}
      groups={groups}
      preview={preview}
      onCommit={onColor}
      kinds={
        switched
          ? {
              value: kind,
              options: fillKindOptions(['color', 'gradient']),
              onChange: (next) => {
                if (next === 'gradient' && kind !== 'gradient') onGradient(startGradient(color));
                else if (next === 'color' && kind === 'gradient') onColor(flat);
              },
              content: background?.gradient ? <GradientEditor gradient={background.gradient} onChange={onGradient} /> : null,
            }
          : undefined
      }
    />
  );
}

/** Props of {@link FillRow}. */
export interface FillRowProps {
  target: Target;
  /** Offer gradients (boxes, shapes and text; not lines or icons). */
  gradients?: boolean;
}

/** The Fill row of the selected elements. A shape without a border keeps its fill (it would vanish). */
export function FillRow({ target, gradients = false }: FillRowProps): ReactNode {
  const groups = useColorGroups();
  const label = uiText('Fill');
  const shared = sharedStyle(target, 'background');
  const parsed = shared.value ? parseBackground(shared.value) : null;
  const background: Background | null = parsed?.ok ? parsed.value : null;
  const clipped = sharedStyle(target, 'background-clip').value === 'text';
  const preview = fillPreview(useShownFill(background, target.slide));
  const state = fillState(target.nodes);
  const commit = (next: Background | null, what = label): void => {
    if (next) commitCss(target, 'background', formatBackground(next), what, 'fill');
    // Shapes drawn by their fill alone keep it.
    else commitCss(only(target, (node) => node.kind !== 'shape' || canLoseFill(node)), 'background', '', what, 'fill');
  };

  // Text painted with its fill (background-clip:text) is edited under Text › Color.
  if (clipped) {
    return (
      <Row label={label}>
        <ColorField aria-label={label} value={null} groups={groups} preview={preview ?? { swatch: background?.color ?? 'transparent', label: uiText('Text fill') }} disabled title={uiText('This fill paints the letters \u2014 change it under Text \u203a Color')} onCommit={() => undefined} />
      </Row>
    );
  }

  return (
    <Row label={label}>
      <FillField
        label={label}
        slide={target.slide}
        background={background}
        mixed={shared.mixed}
        gradients={gradients ? 'offered' : 'none'}
        allowNone={state !== 'needed'}
        flat={background?.gradient?.stops[0]?.color ?? DEFAULT_STROKE}
        onColor={(color) => commit(color ? { color } : null)}
        onGradient={(gradient) => commit(background?.gradient ? { ...background, gradient } : { gradient }, uiText('Gradient'))}
      />
      {state !== 'none' ? (
        <IconButton
          {...NO_LANDING_MARK}
          label={uiFormat`Remove ${label.toLowerCase()}`}
          icon={<Minus />}
          disabled={state === 'needed'}
          reason={state === 'needed' ? BORDER_REQUIRED_REASON : undefined}
          onClick={() => commit(null)}
        />
      ) : null}
    </Row>
  );
}

/** The Background row of the slide, or of every selected slide. */
export function BackgroundRow({ target }: { target: Target }): ReactNode {
  const label = uiText('Background');
  const slides = target.slides?.map((one) => one.slide) ?? [target.slide];
  return (
    <Row label={label}>
      <FillField
        label={label}
        slide={target.slide}
        background={groundOf(target.slide)}
        mixed={!sameGround(slides)}
        gradients={slides.length > 1 ? 'none' : 'kept'}
        allowNone
        flat={flatGround(target.slide) ?? DEFAULT_STROKE}
        onColor={(color) => changeTarget(target, label, (slide) => withGroundColor(slide, color), 'fill')}
        onGradient={(gradient) => changeTarget(target, uiText('Gradient'), (slide) => withGroundGradient(slide, gradient), 'fill')}
      />
    </Row>
  );
}

/* -------------------------------------------------------------------------- */
/* Opacity, radius                                                             */
/* -------------------------------------------------------------------------- */

/** Opacity: a percentage and a slider. */
export function OpacityRow({ target }: { target: Target }): ReactNode {
  const opacity = sharedStyle(target, 'opacity');
  const [draft, setDraft] = useState<number | null>(null);
  const now = draft ?? Math.round((opacity.value === undefined ? 1 : Number(opacity.value)) * 100);
  const commit = (v: number): void => {
    commitCss(target, 'opacity', v >= 100 ? '' : String(Math.max(0, v) / 100), uiText('Opacity'), 'opacity');
  };
  return (
    <Row label={uiText('Opacity')}>
      <NumberInput aria-label={uiText('Opacity')} className="w-[72px] shrink-0" value={opacity.mixed ? null : now} placeholder={uiText('Mixed')} unit="%" min={0} max={100} onCommit={(v) => v !== null && commit(v)} />
      <SliderInput
        aria-label={uiText('Opacity slider')}
        value={now}
        min={0}
        max={100}
        onChange={(v) => {
          setDraft(v);
          commit(v);
        }}
        onCommit={(v) => {
          setDraft(null);
          commit(v);
        }}
      />
    </Row>
  );
}

/** The four corners of a `border-radius` value (px; a percentage reads as its number). */
function cornersOf(value: string | undefined): Quad {
  const parts = (value ?? '0').trim().split(/\s+/).map((v) => Number.parseFloat(v) || 0);
  const [a = 0, b = a, c = a, d = b] = parts;
  return [a, b, c, d];
}

/** Corner radius: one value, or one per corner. */
export function RadiusRow({ target }: { target: Target }): ReactNode {
  const shared = sharedStyle(target, 'border-radius');
  const percent = (shared.value ?? '').includes('%');
  const unit = percent ? '%' : 'px';
  const pictures = target.nodes.length > 0 && target.nodes.every((n) => n.kind === 'image');
  const cornerMax = percent ? 50 : pictures ? LIMITS.borderRadius : LIMITS.borderRadiusVaried;
  const commit = (next: Quad): void => {
    commitCss(target, 'border-radius', cornersCss(next, unit, cornerMax), uiText('Corner radius'), 'radius');
  };
  return (
    <QuadRow
      label={uiText('Radius')}
      kind="corners"
      values={shared.mixed ? null : cornersOf(shared.value)}
      unit={unit}
      min={0}
      max={percent ? 50 : LIMITS.borderRadius}
      partMax={cornerMax}
      onCommit={commit}
      onReset={shared.value && !shared.mixed ? () => commitCss(target, 'border-radius', '', uiText('Corner radius')) : undefined}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Border                                                                      */
/* -------------------------------------------------------------------------- */

type Stroke = 'none' | 'solid' | 'dashed' | 'dotted';
const SIDE_KEYS = ['border-top', 'border-right', 'border-bottom', 'border-left'] as const;

/** A node's border as the panel edits it: one style and color, a width per side. */
interface BorderState {
  widths: Quad;
  style: Exclude<Stroke, 'none'>;
  color: string;
}

/** Reads the border of a style map (the shorthand, then any side overrides). */
function readBorder(style: StyleMap): BorderState | null {
  const parse = (value: string | undefined): Border | null => {
    const parsed = value ? parseBorder(value, 32) : null;
    return parsed?.ok ? parsed.value : null;
  };
  const all = parse(style.border);
  const sides = SIDE_KEYS.map((key) => parse(style[key]) ?? all);
  const widths = sides.map((b) => (b && b.style !== 'none' ? b.width : 0)) as Quad;
  const drawn = sides.find((b) => b && b.style !== 'none' && b.width > 0);
  if (!drawn) return null;
  const strokeStyle = drawn.style === 'dashed' || drawn.style === 'dotted' ? drawn.style : 'solid';
  return { widths, style: strokeStyle, color: drawn.color };
}

/** The style patch that writes `state` (null removes the border). */
function writeBorder(state: BorderState | null, allRound: boolean): StylePatch {
  const patch: StylePatch = { border: undefined, 'border-top': undefined, 'border-right': undefined, 'border-bottom': undefined, 'border-left': undefined };
  if (!state || state.widths.every((w) => w <= 0)) return patch;
  const stroke = (width: number): string => formatBorder({ width, style: state.style, color: state.color });
  if (allRound || state.widths.every((w) => w === state.widths[0])) {
    patch.border = stroke(Math.max(...state.widths));
    return patch;
  }
  SIDE_KEYS.forEach((key, i) => {
    if (state.widths[i]! > 0) patch[key] = stroke(state.widths[i]!);
  });
  return patch;
}

/** The value shared by every node, or null where they differ. */
function sharedOf<T>(values: readonly T[]): T | null {
  const first = values[0];
  return values.every((v) => JSON.stringify(v) === JSON.stringify(first)) ? (first ?? null) : null;
}

/**
 * Border: the stroke style (none, solid, dashed, dotted), then its color
 * and its width, one value or per side. Shapes stroke all round; a line is
 * solid.
 */
export function BorderRows({ target }: { target: Target }): ReactNode {
  const groups = useColorGroups();
  const styles = target.nodes.length ? target.nodes.map((n) => n.style) : [target.slide.style];
  const states = styles.map(readBorder);
  const allRound = target.nodes.length > 0 && target.nodes.some(strokesAllRound);
  const lines = target.nodes.length > 0 && target.nodes.every(isLineNode);
  const strokeOf = (s: BorderState | null): Stroke => s?.style ?? 'none';
  const stroke = sharedOf(states.map(strokeOf));
  const color = sharedOf(states.map((s) => s?.color ?? null));
  const widths = sharedOf(states.map((s) => s?.widths ?? null));
  const anyBorder = states.some(Boolean);

  /** Rewrites every node's border with `fn` (null removes it). */
  const update = (label: string, fn: (state: BorderState | null) => BorderState | null, coalesce?: string): void => {
    patchTarget(target, label, (node) => writeBorder(fn(readBorder(node?.style ?? target.slide.style)), node ? strokesAllRound(node) : false), coalesce);
  };
  const setStroke = (next: Stroke): void => {
    if (next === 'none') update(uiText('Remove border'), () => null);
    else update(uiText('Border style'), (s) => ({ widths: s?.widths ?? [1, 1, 1, 1], style: next, color: s?.color ?? DEFAULT_STROKE }));
  };
  const max = widestBorder(target.nodes.map((node) => node.kind));

  return (
    <>
      <Row label={uiText('Border')} onReset={anyBorder ? () => setStroke('none') : undefined} resetLabel={uiText('Remove border')}>
        <Segmented<Stroke>
          aria-label={uiText('Border')}
          value={stroke}
          options={[
            { value: 'none', label: uiText('None'), title: uiText('No border'), icon: <Ban strokeWidth={1.5} /> },
            { value: 'solid', label: uiText('Solid'), title: uiText('Solid'), icon: <StrokeSolidIcon /> },
            { value: 'dashed', label: uiText('Dashed'), title: uiText('Dashed'), icon: <StrokeDashedIcon />, disabled: lines, reason: LINE_DASH_REASON },
            { value: 'dotted', label: uiText('Dotted'), title: uiText('Dotted'), icon: <StrokeDottedIcon />, disabled: lines, reason: LINE_DASH_REASON },
          ]}
          onChange={setStroke}
        />
      </Row>
      {anyBorder ? (
        <>
          <ColorRow
            label={uiText('Color')}
            aria-label={uiText('Border color')}
            value={color}
            mixed={color === null}
            groups={groups}
            onCommit={(next) => next && update(uiText('Border color'), (s) => (s ? { ...s, color: next } : s), 'border-color')}
            onReset={color && color.toLowerCase() !== DEFAULT_STROKE ? () => update(uiText('Border color'), (s) => (s ? { ...s, color: DEFAULT_STROKE } : s)) : undefined}
          />
          <QuadRow
            label={uiText('Width')}
            kind="sides"
            values={widths}
            unit="px"
            min={0}
            max={max}
            toggleDisabledReason={allRound ? SHAPE_SIDES_REASON : undefined}
            onCommit={(next) =>
              update(
                uiText('Border width'),
                (s) => {
                  if (!s) return { widths: next, style: 'solid', color: DEFAULT_STROKE };
                  // Zero everywhere would drop the border; keep the thinnest stroke instead.
                  return next.every((w) => w <= 0) ? { ...s, widths: [1, 1, 1, 1] } : { ...s, widths: next };
                },
                'border-width',
              )
            }
          />
        </>
      ) : null}
    </>
  );
}

/* -------------------------------------------------------------------------- */
/* Appearance                                                                  */
/* -------------------------------------------------------------------------- */

/** Props of {@link AppearanceSection}. */
export interface AppearanceSectionProps {
  target: Target;
  /** Show the Fill row. */
  fill?: boolean;
  /** Offer gradient fills. */
  gradients?: boolean;
  /** Show the Opacity row. */
  opacity?: boolean;
  /** Show the Radius row. */
  radius?: boolean;
  /** Show the Border rows. */
  border?: boolean;
}

/** Fill, opacity, corner radius and border. A picture cut to an outline has no corners or edges of a box to style. */
export function AppearanceSection({ target, fill = true, gradients = false, opacity = true, radius = true, border = true }: AppearanceSectionProps): ReactNode {
  if (!fill && !opacity && !radius && !border) return null;
  const outlined = target.nodes.some(isOutlinedPicture);
  const cornered = outlined ? only(target, (node) => !isOutlinedPicture(node)) : target;
  return (
    <Section title={uiText('Appearance')}>
      {fill ? <FillRow target={target} gradients={gradients} /> : null}
      {opacity ? <OpacityRow target={target} /> : null}
      {radius && (!outlined || cornered.nodes.length > 0) ? <RadiusRow target={cornered} /> : null}
      {border && (!outlined || cornered.nodes.length > 0) ? <BorderRows target={cornered} /> : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */
/* Effects                                                                     */
/* -------------------------------------------------------------------------- */

const DROP_SHADOW: Shadow = { inset: false, x: 0, y: 2, blur: 8, spread: 0, color: '#00000033' };
const INNER_SHADOW: Shadow = { inset: true, x: 0, y: 1, blur: 2, spread: 0, color: '#00000033' };
const TEXT_SHADOW: Shadow = { inset: false, x: 0, y: 1, blur: 3, spread: 0, color: '#00000033' };
/** px a blur starts at. */
const BLUR_START = 4;
/** The label column of the section's rows: its names are long ones, so it widens with the panel. */
const EFFECTS_LABEL = 'clamp(4.75rem, 100% - 11.5rem, 6.5rem)';

const fmt = (n: number): string => String(Math.round(n * 100) / 100);

/** "{x}, {y} · {blur}px". */
function shadowSummary(shadow: Shadow): string {
  return `${fmt(shadow.x)}, ${fmt(shadow.y)} · ${fmt(shadow.blur)}px`;
}

function shadowsOf(target: Target, property: 'box-shadow' | 'text-shadow'): Shadow[] {
  const shared = sharedStyle(target, property);
  const parsed = shared.value && !shared.mixed ? parseShadows(shared.value, property === 'text-shadow') : null;
  return parsed?.ok ? parsed.value : [];
}

function filtersOf(target: Target, property: 'filter' | 'backdrop-filter'): Filters {
  const shared = sharedStyle(target, property);
  const parsed = shared.value && !shared.mixed ? parseFilters(shared.value) : null;
  return parsed?.ok ? parsed.value : {};
}

/** Which effects the selection can take. */
interface EffectSupport {
  /** `box-shadow` (null when unsupported, else the reason it is locked, or ''). */
  box: string | null;
  /** `text-shadow` is the drop shadow (text). */
  text: boolean;
  /** `filter` / `backdrop-filter`. */
  filter: boolean;
  /** Why the backdrop blur is locked ('' when it isn't). */
  backdrop: string;
  /** Contact shadow and reflection: pictures, not videos. */
  floor: boolean;
}

function effectSupport(nodes: readonly SlideNode[]): EffectSupport | null {
  if (nodes.length === 0) return null;
  const boxKinds = new Set(['box', 'text', 'list', 'textbox', 'image', 'table', 'icon', 'shape']);
  const filterKinds = new Set(['box', 'text', 'list', 'textbox', 'image', 'shape']);
  const box = nodes.every((n) => boxKinds.has(n.kind) && !isLineNode(n));
  const filter = nodes.every((n) => filterKinds.has(n.kind) && !isLineNode(n));
  if (!box && !filter) return null;
  const silhouette = nodes.some(isSilhouette);
  return {
    box: box ? (silhouette ? SILHOUETTE_REASON : '') : null,
    text: nodes.every(isTextual),
    filter,
    backdrop: silhouette ? SILHOUETTE_REASON : '',
    floor: nodes.every(canFlipPicture),
  };
}

/** Shadows, blurs and what a picture casts on the ground; "+" adds one, each row's "−" removes it. */
export function EffectsSection({ target }: { target: Target }): ReactNode {
  const support = effectSupport(target.nodes);
  if (!support) return null;
  return <Effects target={target} support={support} />;
}

function Effects({ target, support }: { target: Target; support: EffectSupport }): ReactNode {
  const boxShadows = support.box !== null ? shadowsOf(target, 'box-shadow') : [];
  const textShadows = support.text ? shadowsOf(target, 'text-shadow') : [];
  const filters = support.filter ? filtersOf(target, 'filter') : {};
  const backdrop = support.filter ? filtersOf(target, 'backdrop-filter') : {};
  const [opened, setOpened] = useState<string | null>(null);

  const commitShadows = (property: 'box-shadow' | 'text-shadow', next: Shadow[], label: string): void => {
    commitCss(target, property, next.length ? formatShadows(next, property === 'text-shadow') : '', label, property);
  };
  const setBlur = (property: 'filter' | 'backdrop-filter', amount: number | null, label: string): void => {
    const base = property === 'filter' ? filters : backdrop;
    const next: Filters = { ...base };
    if (amount === null) delete next.blur;
    else next.blur = amount;
    commitCss(target, property, formatFilters(next), label, property);
  };

  const floorEffects: Array<{ effect: FloorEffect; label: string; remove: string; strength: number | null | undefined }> = [
    { effect: 'contactShadow', label: uiText('Contact shadow'), remove: uiText('Remove contact shadow'), strength: floorStrength(target.nodes, 'contactShadow') },
    { effect: 'reflection', label: uiText('Reflection'), remove: uiText('Remove reflection'), strength: floorStrength(target.nodes, 'reflection') },
  ];
  const setFloor = (effect: FloorEffect, strength: number | undefined, label: string): void => {
    changeTarget(target, label, (slide) => withFloor(slide, target.paths, effect, strength), effect);
  };

  // Text: the drop shadow shadows the letters; an inner shadow needs a box to sit in.
  const textHasBox = support.text && target.nodes.every((n) => n.style.background || n.style.border);
  const full = (list: readonly Shadow[]): boolean => list.length >= LIMITS.shadows;
  const dropList = support.text ? textShadows : boxShadows;
  const dropReason = support.text ? (full(textShadows) ? MAX_EFFECTS_REASON : '') : support.box === null ? null : support.box || (full(boxShadows) ? MAX_EFFECTS_REASON : '');
  const innerReason = support.box === null ? null : support.box || (support.text && !textHasBox ? INNER_TEXT_REASON : full(boxShadows) ? MAX_EFFECTS_REASON : '');

  const add = (
    <ChromeMenu
      align="end"
      tip={{ label: uiText('Add to Effects') }}
      trigger={
        <button type="button" aria-label={uiText('Add to Effects')} className="flex size-6 items-center justify-center rounded-[6px] text-chrome-secondary outline-none hover:bg-chrome-hover hover:text-chrome-fg focus-visible:ring-2 focus-visible:ring-chrome-accent">
          <Plus className="size-4" strokeWidth={1.5} />
        </button>
      }
    >
      {dropReason !== null ? (
        <ChromeMenuItem
          disabled={dropReason !== ''}
          title={dropReason || undefined}
          onSelect={() => {
            if (support.text) commitShadows('text-shadow', [...textShadows, TEXT_SHADOW], uiText('Drop shadow'));
            else commitShadows('box-shadow', [...boxShadows, DROP_SHADOW], uiText('Drop shadow'));
            setOpened(`${support.text ? 'text' : 'box'}-${dropList.length}`);
          }}
        >
          {uiText('Drop shadow')}
        </ChromeMenuItem>
      ) : null}
      {innerReason !== null ? (
        <ChromeMenuItem
          disabled={innerReason !== ''}
          title={innerReason || undefined}
          onSelect={() => {
            commitShadows('box-shadow', [...boxShadows, INNER_SHADOW], uiText('Inner shadow'));
            setOpened(`box-${boxShadows.length}`);
          }}
        >
          {uiText('Inner shadow')}
        </ChromeMenuItem>
      ) : null}
      {support.filter ? (
        <>
          <ChromeMenuItem disabled={filters.blur !== undefined} onSelect={() => setBlur('filter', BLUR_START, uiText('Layer blur'))}>
            {uiText('Layer blur')}
          </ChromeMenuItem>
          <ChromeMenuItem disabled={backdrop.blur !== undefined || support.backdrop !== ''} title={support.backdrop || undefined} onSelect={() => setBlur('backdrop-filter', BLUR_START, uiText('Background blur'))}>
            {uiText('Background blur')}
          </ChromeMenuItem>
        </>
      ) : null}
      {support.floor
        ? floorEffects.map(({ effect, label, strength }) => (
            <ChromeMenuItem key={effect} disabled={strength !== undefined} onSelect={() => setFloor(effect, FLOOR_START[effect], label)}>
              {label}
            </ChromeMenuItem>
          ))
        : null}
    </ChromeMenu>
  );

  const shadowRows = (property: 'box-shadow' | 'text-shadow', list: Shadow[]): ReactNode =>
    list.map((shadow, i) => {
      const key = `${property === 'text-shadow' ? 'text' : 'box'}-${i}`;
      const label = property === 'text-shadow' ? uiText('Drop shadow') : shadow.inset ? uiText('Inner shadow') : support.text ? uiText('Box shadow') : uiText('Drop shadow');
      const replace = (next: Shadow | null): Shadow[] => (next ? list.map((s, j) => (j === i ? next : s)) : list.filter((_, j) => j !== i));
      return (
        <Row key={key} label={label} labelWidth={EFFECTS_LABEL}>
          <ShadowField
            title={label}
            shadow={shadow}
            spread={property === 'box-shadow'}
            open={opened === key}
            onOpenChange={(open) => setOpened(open ? key : null)}
            onChange={(next) => commitShadows(property, replace(next), label)}
          />
          <IconButton {...NO_LANDING_MARK} label={uiFormat`Remove ${label.toLowerCase()}`} icon={<Minus />} onClick={() => commitShadows(property, replace(null), uiFormat`Remove ${label.toLowerCase()}`)} />
        </Row>
      );
    });

  return (
    <Section title={uiText('Effects')} actions={add}>
      {support.text ? shadowRows('text-shadow', textShadows) : null}
      {support.box !== null ? shadowRows('box-shadow', boxShadows) : null}
      {filters.blur !== undefined ? <BlurRow label={uiText('Layer blur')} value={filters.blur} onCommit={(v) => setBlur('filter', v, uiText('Layer blur'))} /> : null}
      {backdrop.blur !== undefined ? <BlurRow label={uiText('Background blur')} value={backdrop.blur} onCommit={(v) => setBlur('backdrop-filter', v, uiText('Background blur'))} /> : null}
      {floorEffects.map(({ effect, label, remove, strength }) =>
        strength !== undefined ? <StrengthRow key={effect} label={label} removeLabel={remove} value={strength} onChange={(v) => setFloor(effect, v, label)} onRemove={() => setFloor(effect, undefined, remove)} /> : null,
      )}
    </Section>
  );
}

/** A blur amount in px, with its remove button. */
function BlurRow({ label, value, onCommit }: { label: string; value: number; onCommit: (value: number | null) => void }): ReactNode {
  return (
    <Row label={label} labelWidth={EFFECTS_LABEL}>
      <NumberInput aria-label={label} value={value} placeholder="0" unit="px" min={0} max={20} step={0.5} onCommit={(v) => v !== null && onCommit(v)} />
      <IconButton {...NO_LANDING_MARK} label={uiFormat`Remove ${label.toLowerCase()}`} icon={<Minus />} onClick={() => onCommit(null)} />
    </Row>
  );
}

/** Props of {@link StrengthRow}. */
interface StrengthRowProps {
  label: string;
  removeLabel: string;
  /** Null: the pictures differ. */
  value: number | null;
  onChange: (value: number) => void;
  onRemove: () => void;
}

/** An effect's strength, as a percentage and a slider, with its remove button. */
function StrengthRow({ label, removeLabel, value, onChange, onRemove }: StrengthRowProps): ReactNode {
  return (
    <Row label={label} labelWidth={EFFECTS_LABEL}>
      <NumberInput aria-label={label} className="w-[52px] shrink-0" value={value} placeholder={uiText('Mixed')} unit="%" min={0} max={100} steppers={false} onCommit={(v) => v !== null && onChange(v)} />
      <SliderInput aria-label={uiFormat`${label} slider`} value={value ?? 0} mixed={value === null} unit="%" min={0} max={100} onChange={onChange} onCommit={onChange} />
      <IconButton {...NO_LANDING_MARK} label={removeLabel} icon={<Minus />} onClick={onRemove} />
    </Row>
  );
}

/** Props of {@link ShadowField}. */
interface ShadowFieldProps {
  title: string;
  shadow: Shadow;
  /** Box shadows spread; text shadows don't. */
  spread: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (next: Shadow) => void;
}

/** One shadow as a field ("0, 2 · 8px"); its panel edits the offset, blur, spread and color. */
function ShadowField({ title, shadow, spread, open, onOpenChange, onChange }: ShadowFieldProps): ReactNode {
  const groups = useColorGroups();
  const patch = (next: Partial<Shadow>): void => onChange({ ...shadow, ...next });
  return (
    <PanelField title={title} text={shadowSummary(shadow)} swatch={shadow.color} open={open} onOpenChange={onOpenChange}>
      <Row label={uiText('Offset')}>
        <NumberInput aria-label={uiText('Horizontal offset')} label="X" value={shadow.x} unit="px" strict min={-64} max={64} steppers={false} onCommit={(v) => v !== null && patch({ x: v })} />
        <NumberInput aria-label={uiText('Vertical offset')} label="Y" value={shadow.y} unit="px" strict min={-64} max={64} steppers={false} onCommit={(v) => v !== null && patch({ y: v })} />
      </Row>
      <Row label={uiText('Blur')}>
        <NumberInput aria-label={uiText('Blur')} value={shadow.blur} unit="px" strict min={0} max={spread ? 160 : 64} onCommit={(v) => v !== null && patch({ blur: v })} />
      </Row>
      {spread ? (
        <Row label={uiText('Spread')}>
          <NumberInput aria-label={uiText('Spread')} value={shadow.spread} unit="px" strict min={-32} max={32} onCommit={(v) => v !== null && patch({ spread: v })} />
        </Row>
      ) : null}
      <Row label={uiText('Color')}>
        <ColorField aria-label={uiText('Shadow color')} value={shadow.color} groups={groups} onCommit={(color) => color && patch({ color })} />
      </Row>
    </PanelField>
  );
}

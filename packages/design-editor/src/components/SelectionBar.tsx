/**
 * The floating strip above a selected element, after the Design
 * selection quick actions:
 *
 * - boxes: background color, border | corner radius, spacing | ask, more;
 * - text: typography, color, bold, italic, underline, link | alignment |
 *   edit text, ask, more;
 * - a selection across files: the colors its elements share, duplicate,
 *   delete, more.
 *
 * Each popup edits the inline style of every selected element. The strip
 * hides while text is being edited and while the properties panel is open.
 */

import { Popover } from '@base-ui/react/popover';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Ban,
  Bold,
  Check,
  ChevronDown,
  Component,
  Copy,
  Crop,
  Image as ImageIcon,
  Unlink,
  EllipsisVertical,
  ExternalLink,
  PanelRight,
  Italic,
  Link,
  List,
  ListOrdered,
  Lock,
  LockOpen,
  MessageCircle,
  Pause,
  PencilLine,
  Play,
  Trash2,
  Type,
  Underline,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { attributeValue, elementKind, hasDynamicStyle, isTextEditable, resolveElement, styleMap, type HtmlElement, type StylePatch, type TextFormat } from '@openartifactsai/dc';
import { cn, isComposingKey } from '@openartifactsai/ui';
import { useDocument } from '../state/document.ts';
import { useView, type ElementSelection } from '../state/view.ts';
import { boardApi } from '../services/frames.ts';
import { templateOf } from '../services/agent.ts';
import { useCoarsePointer } from '../services/pointer.ts';
import { attributeSelection, deleteSelection, detachSelection, duplicateSelection, edit, detachSelectionRefusal, editSelectedComponent, selectedComponentPath, startTextEdit, styleSelection } from '../services/commands.ts';
import { rememberRadius } from '../services/radius-memory.ts';
import { crossFileActionLabel, paintRoles, selectionCounts, type MixedSelection, type PaintRole } from '../lib/selection.ts';
import { KEEP_TEXT_EDIT, applyEditedTextLink, cancelEditedTextLink, commitTextEdit, formatEditedText } from '../services/text-edit.ts';
import { cancelScale, commitScale, setScaleFactor, useScale } from '../services/scale.ts';
import { parseScaleInput } from '../lib/scale.ts';
import { BAR_MARGIN, barLeft, barLimit } from '../lib/bar-place.ts';
import { ChromeButton, ChromeMenu, ChromeMenuItem, FoldDivider, FoldGroup, FoldToolbar, MOD, Tip, TipButton, TipGroup, useFolded } from '@openartifactsai/editor-kit/react';
import { toggleSelectionLock, useDeleteLockedWhy, useLockedWhy, useSelectionLock } from '../services/locks.ts';
import { PColor, PIconButton, PInput, PSegments, PSelect, isTransparent, roundPx, toHex, withoutUnit } from './fields.tsx';
import { BorderAlignButton } from './BorderAlign.tsx';
import { readAlignment, SIDES_NEED_INSIDE } from '../lib/border-align.ts';
import { editSelectedAlignedBorder } from '../services/border-align.ts';
import { clipsToText, fillColorPatch } from '../lib/paint.ts';
import { FILL_IS_TEXT, solidTextPatch } from '../lib/text-gradient.ts';
import { loneShapeOf } from '../lib/lone-shape.ts';
import { layerPaint, mixedPaintKinds, paintMixed, paintSelection } from '../services/paint.ts';
import { addressCardKeys } from './address-card.ts';
import { NOTE_COLORS, type CanvasNote, type NoteColor } from '@openartifactsai/design-core';
import { DEFAULT_STICKY, NOTE_PALETTE, noteColor, noteStroke } from '../lib/notes.ts';
import { shapeFill } from '../lib/note-look.ts';
import { NOTE_TEXT_COLOR } from '../lib/style-clipboard.ts';
import { NOTE_SIZE_MAX, NOTE_SIZE_MIN, NOTE_SIZE_PRESETS, lineColorPatch, lineStyleOf, lineStylePatch, readTextStyle, restylePatch, shapeFillPatch, type TextRestyle } from '../lib/note-style.ts';
import { canMark, hasMark, lineListOf, setLineList, toggleMark, type LineList } from '../lib/note-typing.ts';
import { editNoteTyping, focusNoteTyping, useNoteTyping } from '../services/note-typing.ts';
import { useVideo } from '../state/video.ts';
import { toggleVideoNote } from '../services/video-play.ts';
import { endNoteCrop, noteCropBlocked, startNoteCrop } from '../services/note-crop.ts';
import { usePictureSize } from '../services/picture-sizes.ts';
import { patchNote, pickFile, setCoverImage, setNoteCssKeys } from '../services/video-note.ts';
import { canComment, commentOnSelection, useComments } from '../services/comments.ts';

/** Screen box of the selection the bar sits on. */
export interface SelectionBarBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Strip height plus gap: the strip flips below the element when there is no room above. */
const BAR_SPACE = 44;

const ICON = { className: 'size-4', strokeWidth: 1.75 } as const;
const SMALL = { className: 'size-3.5', strokeWidth: 1.75 } as const;

const SIDES = ['top', 'right', 'bottom', 'left'] as const;
type Side = (typeof SIDES)[number];
const SIDE_INITIAL: Record<Side, string> = { top: 'T', right: 'R', bottom: 'B', left: 'L' };

const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
type Corner = (typeof CORNERS)[number];
const CORNER_INITIAL: Record<Corner, string> = { 'top-left': 'TL', 'top-right': 'TR', 'bottom-left': 'BL', 'bottom-right': 'BR' };

type BorderStyle = 'none' | 'solid' | 'dashed' | 'dotted';

/* -------------------------------------------------------------------------- */
/* Values                                                                      */
/* -------------------------------------------------------------------------- */

/** What the strip reads and writes for the selection. */
interface StripContext {
  element: HtmlElement;
  inline: Record<string, string>;
  computed: Record<string, string>;
  locked: boolean;
  set(patch: StylePatch): void;
}

/** `a b c d` shorthand → four sides (top, right, bottom, left). */
function expandSides(value: string | undefined): [string, string, string, string] | null {
  if (!value?.trim()) return null;
  const [a, b = a, c = a, d = b] = value.trim().split(/\s+/) as [string, string?, string?, string?];
  return [a, b!, c!, d!];
}

/** Splits a `border` shorthand into width, style and color. */
function parseBorder(value: string | undefined): { width?: string; style?: string; color?: string } {
  const out: { width?: string; style?: string; color?: string } = {};
  if (!value?.trim()) return out;
  const rest: string[] = [];
  for (const token of value.trim().split(/\s+(?![^(]*\))/)) {
    if (/^(none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(token)) out.style = token;
    else if (/^(\d*\.?\d+[a-z%]*|thin|medium|thick)$/i.test(token)) out.width = token;
    else rest.push(token);
  }
  if (rest.length) out.color = rest.join(' ');
  return out;
}

/** A length in the inline style written as a bare number, for a field with a unit. */
const fieldValue = (value: string | undefined) => withoutUnit(value);

/* -------------------------------------------------------------------------- */
/* Strip primitives                                                            */
/* -------------------------------------------------------------------------- */

/** A ghost strip button with a tooltip above. */
function StripButton({ tip, shortcut, className, ...props }: Parameters<typeof ChromeButton>[0] & { tip: string; shortcut?: string }) {
  // The tip also shows while the button is off: it says why (a lock, a picture not loaded yet).
  return <TipButton tip={tip} shortcut={shortcut} side="top" square aria-label={props['aria-label'] ?? tip} className={className} {...props} />;
}

/** A group of strip controls; on a narrow strip each folds into the "More tools" card. */
function Group({ children }: { children: ReactNode }) {
  return <FoldGroup>{children}</FoldGroup>;
}

/** The color square shown in a color trigger. */
function Swatch({ color }: { color: string | undefined }) {
  const empty = !color || isTransparent(color);
  return (
    <span
      aria-hidden="true"
      className={cn('inline-block size-4 shrink-0 rounded-[4px] border border-chrome-ring-strong', empty && 'border-dashed')}
      style={empty ? undefined : { background: color }}
    />
  );
}

/** A strip button that opens a popup. */
function StripPopup({
  tip,
  trigger,
  disabled,
  width = 'w-[200px]',
  wide,
  pressed,
  address,
  keep,
  onClosed,
  children,
}: {
  tip: string;
  trigger: ReactNode;
  disabled?: boolean;
  width?: string;
  /** The trigger holds text (not a single icon). */
  wide?: boolean;
  /** Shown as on (a link that is set). */
  pressed?: boolean;
  /** An address card: its keys (see `addressCardKeys`), given the saved address. */
  address?: string;
  /** Stays on the strip when it folds (an address card opens from the strip only). */
  keep?: boolean;
  /** Called once the popup has closed. */
  onClosed?: () => void;
  /** The popup's content; a function gets a way to close it. */
  children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false);
  const toggle = (next: boolean) => {
    setOpen(next);
    if (!next) onClosed?.();
  };
  const cardKeys = address === undefined ? undefined : addressCardKeys({ saved: address, close: () => setOpen(false), guardDelete: true });
  const button = (
    <ChromeButton square={!wide} aria-label={tip} pressed={pressed} disabled={disabled} data-fold-keep={keep ? '' : undefined} className={cn(wide && 'px-2', open && 'bg-chrome-hover')} />
  );
  return (
    <Popover.Root open={open} onOpenChange={toggle}>
      <Tip label={tip} side="top">
        <Popover.Trigger render={button as ReactElement<Record<string, unknown>>}>{trigger}</Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={8} className="z-[1000]">
          <Popover.Popup
            aria-label={tip}
            {...{ [KEEP_TEXT_EDIT]: '' }}
            onKeyDown={cardKeys}
            className={cn(
              'flex flex-col gap-1.5 rounded-[12px] bg-chrome p-2 text-[13px] font-control text-chrome-fg shadow-chrome-popup outline-none transition-[opacity,transform] duration-100 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0',
              width,
            )}
          >
            {typeof children === 'function' ? children(() => toggle(false)) : children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The muted title above a popup section. */
function Hint({ children }: { children: ReactNode }) {
  return <div className="select-none px-0.5 pt-0.5 text-[12px] text-chrome-muted">{children}</div>;
}

/** The "edit each side / corner" toggle in a popup. */
function SplitToggle({ split, label, onToggle, disabled, glyph = 'borderSides' }: { split: boolean; label: string; onToggle(): void; disabled?: boolean; glyph?: keyof typeof GLYPHS }) {
  return (
    <Tip label={label} side="top">
      <PIconButton label={label} pressed={split} disabled={disabled} onClick={onToggle}>
        <Glyph name={glyph} className="size-3.5" />
      </PIconButton>
    </Tip>
  );
}

/** The strip's own 16px stroke glyphs (Design's property icons): path and stroke width. */
const GLYPHS = {
  borderWeight: [['M3.2 3H12.8', 1], ['M3.2 8H12.8', 1.5], ['M3.2 13H12.8', 2]],
  borderSides: [['M5.327 2.655H10.673M5.327 13.345H10.673M2.655 5.328V10.673M13.345 5.328V10.673', 1]],
  cornerCurve: [['M3 14V9C3 5.686 5.686 3 9 3H14', 1]],
  borderCorners: [
    [
      'M2.739 5.826V4.739C2.739 3.634 3.634 2.739 4.739 2.739H5.826M10.174 2.739H11.261C12.366 2.739 13.261 3.634 13.261 4.739V5.826M13.261 10.174V11.261C13.261 12.366 12.366 13.261 11.261 13.261H10.174M5.826 13.261H4.739C3.634 13.261 2.739 12.366 2.739 11.261V10.174',
      1,
    ],
  ],
  spacing: [
    ['M2 4V3C2 2.448 2.448 2 3 2H4M12 2H13C13.552 2 14 2.448 14 3V4M14 12V13C14 13.552 13.552 14 13 14H12M2 12V13C2 13.552 2.448 14 3 14H4M7 2H9M7 14H9M2 7V9M14 7V9', 1],
    ['M6 5.6H10C10.221 5.6 10.4 5.779 10.4 6V10C10.4 10.221 10.221 10.4 10 10.4H6C5.779 10.4 5.6 10.221 5.6 10V6C5.6 5.779 5.779 5.6 6 5.6Z', 1],
  ],
  strokeSolid: [['M2 8H14', 1.5]],
  strokeDashed: [['M1.5 8H4.5M6.5 8H9.5M11.5 8H14.5', 1.5]],
  strokeDotted: [['M2 8H2.01M5 8H5.01M8 8H8.01M11 8H11.01M14 8H14.01', 1.5]],
} satisfies Record<string, [string, number][]>;

function Glyph({ name, className = 'size-4' }: { name: keyof typeof GLYPHS; className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" className={cn('shrink-0', className)}>
      {GLYPHS[name].map(([d, width]) => (
        <path key={d} d={d} stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

/* -------------------------------------------------------------------------- */
/* Box panels                                                                  */
/* -------------------------------------------------------------------------- */

/** A "no color" swatch and the color field. */
function ColorPanel({ value, rendered, label, onCommit, disabled }: { value: string; rendered?: string; label: string; onCommit(value: string | null): void; disabled?: boolean }) {
  const none = value === 'transparent' || value === 'none';
  return (
    <>
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label="None"
          title="None"
          aria-pressed={none}
          disabled={disabled}
          onClick={() => onCommit('transparent')}
          className={cn(
            'relative flex size-6 items-center justify-center rounded-[6px] border border-dashed border-chrome-ring-strong text-chrome-muted hover:text-chrome-fg',
            none && 'outline-2 outline-offset-1 outline-chrome-accent',
          )}
        >
          <Ban {...SMALL} />
        </button>
      </div>
      <PColor aria-label={label} value={none ? '' : value} placeholder={rendered && !isTransparent(rendered) ? rendered : undefined} disabled={disabled} onCommit={(next) => onCommit(next || null)} />
    </>
  );
}

/** Background color. */
function BackgroundPopup({ ctx }: { ctx: StripContext }) {
  const written = ctx.inline['background-color'] ?? (ctx.inline.background && !/url\(|gradient\(/.test(ctx.inline.background) ? ctx.inline.background : '');
  const rendered = ctx.computed['background-color'];
  const shown = written || rendered;
  // A background that paints the text is the text's color, changed under Text › Color.
  const textFill = clipsToText(ctx.inline, ctx.computed);
  return (
    <StripPopup tip={textFill ? FILL_IS_TEXT : 'Background color'} trigger={<Swatch color={shown} />} disabled={ctx.locked || textFill}>
      <Hint>Background</Hint>
      <ColorPanel
        label="Background color"
        value={written}
        rendered={rendered}
        disabled={ctx.locked}
        onCommit={(next) => ctx.set(fillColorPatch(ctx.inline, ctx.computed, next))}
      />
    </StripPopup>
  );
}

/** Border style, weight (or each side's width) and color. */
function BorderPopup({ ctx }: { ctx: StripContext }) {
  // A border aligned center or outside is drawn by an outline: that is what shows and changes.
  const aligned = readAlignment(ctx.inline, ctx.computed).look;
  const short = parseBorder(ctx.inline.border);
  const style = ((aligned?.style ?? ctx.inline['border-style'] ?? short.style ?? ctx.computed['border-top-style'] ?? 'none') as string).split(/\s+/)[0] as BorderStyle;
  const current: BorderStyle = (['none', 'solid', 'dashed', 'dotted'] as const).includes(style as BorderStyle) ? style : 'solid';
  const color = aligned?.color ?? ctx.inline['border-color'] ?? short.color ?? '';
  const widthShort = expandSides(aligned?.width ?? ctx.inline['border-width'] ?? short.width);
  const widths = SIDES.map((side, i) => (aligned ? widthShort?.[i] : ctx.inline[`border-${side}-width`] ?? widthShort?.[i]) ?? '');
  const renderedWidth = roundPx(ctx.computed['border-top-width']);
  const uniform = widths.every((w) => w === widths[0]);
  const [split, setSplit] = useState(!uniform);
  const off = current === 'none';

  /** Writes the border as longhands, dropping the shorthand. */
  const write = (next: { style?: BorderStyle; width?: string | null; color?: string | null; sides?: string[] }) => {
    if (aligned) {
      editSelectedAlignedBorder({ style: next.style, width: next.width ?? undefined, color: next.color ?? undefined });
      return;
    }
    const patch: Record<string, string | null> = { border: null };
    const nextStyle = next.style ?? current;
    if (nextStyle === 'none') {
      for (const side of SIDES) patch[`border-${side}-width`] = null;
      ctx.set({ ...patch, 'border-style': 'none', 'border-width': null, 'border-color': null });
      return;
    }
    patch['border-style'] = nextStyle;
    // Turning a border on gives it a weight and a color when it has none.
    patch['border-color'] = next.color !== undefined ? next.color : color || (off ? '#141413' : null);
    let sides: (string | null)[] | null = null;
    if (next.sides) sides = next.sides;
    else if (next.width !== undefined) patch['border-width'] = next.width;
    else if (uniform) patch['border-width'] = widths[0] || (off || !Number(renderedWidth) ? '1px' : null);
    else sides = widths.map((w) => w || null);
    if (sides) patch['border-width'] = null;
    SIDES.forEach((side, i) => (patch[`border-${side}-width`] = sides ? sides[i] ?? null : null));
    ctx.set(patch);
  };

  return (
    <StripPopup tip="Border" trigger={<Glyph name="borderWeight" />} disabled={ctx.locked} width="w-[200px]">
      <Hint>Border</Hint>
      <PSegments<BorderStyle>
        value={current}
        disabled={ctx.locked}
        onChange={(next) => write({ style: next })}
        options={[
          { value: 'none', label: 'None', icon: <Ban {...SMALL} /> },
          { value: 'solid', label: 'Solid', icon: <Glyph name="strokeSolid" /> },
          { value: 'dashed', label: 'Dashed', icon: <Glyph name="strokeDashed" /> },
          { value: 'dotted', label: 'Dotted', icon: <Glyph name="strokeDotted" /> },
        ]}
      />
      <fieldset disabled={off || ctx.locked} title={off ? 'Pick a border style first' : undefined} className={cn('m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0', off && 'opacity-60')}>
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <PColor aria-label="Border color" value={color} placeholder={off ? undefined : ctx.computed['border-top-color']} disabled={off || ctx.locked} onCommit={(next) => write({ color: next || null })} />
          </div>
          <BorderAlignButton element={ctx.element} computed={ctx.computed} disabled={off || ctx.locked} />
        </div>
        <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-1.5">
          {split ? (
            <>
              {(['top', 'right'] as const).map((side) => (
                <SideInput key={side} side={side} widths={widths} placeholder={renderedWidth} disabled={off} onCommit={(sides) => write({ sides })} />
              ))}
              <SplitToggle split label="Same width on every side" disabled={off} onToggle={() => setSplit(false)} />
              {(['bottom', 'left'] as const).map((side) => (
                <SideInput key={side} side={side} widths={widths} placeholder={renderedWidth} disabled={off} onCommit={(sides) => write({ sides })} />
              ))}
              <span />
            </>
          ) : (
            <>
              <PInput
                aria-label="Border weight"
                className="col-span-2"
                prefix={<Glyph name="borderWeight" className="size-3.5" />}
                value={uniform ? fieldValue(widths[0]) : ''}
                placeholder={uniform ? renderedWidth : 'Mixed'}
                unit="px"
                disabled={off || ctx.locked}
                onCommit={(next) => write({ width: next || null })}
              />
              <SplitToggle split={false} label={aligned ? SIDES_NEED_INSIDE : 'Individual borders'} disabled={off || Boolean(aligned)} onToggle={() => setSplit(true)} />
            </>
          )}
        </div>
      </fieldset>
    </StripPopup>
  );
}

/** One side's border width. */
function SideInput({ side, widths, placeholder, disabled, onCommit }: { side: Side; widths: string[]; placeholder: string; disabled?: boolean; onCommit(sides: string[]): void }) {
  const index = SIDES.indexOf(side);
  return (
    <PInput
      aria-label={`${side} border width`}
      prefix={SIDE_INITIAL[side]}
      value={fieldValue(widths[index])}
      placeholder={placeholder}
      unit="px"
      disabled={disabled}
      onCommit={(next) => onCommit(widths.map((w, i) => (i === index ? next || '0px' : w || `${placeholder || 0}px`)))}
    />
  );
}

/** Corner radius, for every corner or each one. */
function RadiusPopup({ ctx }: { ctx: Pick<StripContext, 'inline' | 'computed' | 'locked' | 'set'> }) {
  const short = expandSides(ctx.inline['border-radius']?.split('/')[0]);
  // border-radius shorthand order: top-left, top-right, bottom-right, bottom-left.
  const fromShort: Record<Corner, string | undefined> = { 'top-left': short?.[0], 'top-right': short?.[1], 'bottom-right': short?.[2], 'bottom-left': short?.[3] };
  const written = Object.fromEntries(CORNERS.map((c) => [c, ctx.inline[`border-${c}-radius`] ?? fromShort[c] ?? ''])) as Record<Corner, string>;
  const rendered = Object.fromEntries(CORNERS.map((c) => [c, roundPx(ctx.computed[`border-${c}-radius`])])) as Record<Corner, string>;
  const values = CORNERS.map((c) => written[c]);
  const uniform = values.every((v) => v === values[0]) && (values[0] !== '' || CORNERS.every((c) => rendered[c] === rendered['top-left']));
  const [split, setSplit] = useState(!uniform);

  const writeAll = (radius: string | null) => {
    ctx.set({ 'border-radius': radius, ...Object.fromEntries(CORNERS.map((c) => [`border-${c}-radius`, null])) });
    if (radius) rememberRadius(radius);
  };
  const writeCorner = (corner: Corner, value: string) => {
    const corners = CORNERS.map((c) => (c === corner ? value || null : written[c] || (rendered[c] ? `${rendered[c]}px` : null)));
    ctx.set({ 'border-radius': null, ...Object.fromEntries(CORNERS.map((c, i) => [`border-${c}-radius`, corners[i]!])) });
    // Remembered clockwise from the top left, as `border-radius` lists them.
    const at = (c: Corner) => corners[CORNERS.indexOf(c)];
    const clockwise = [at('top-left'), at('top-right'), at('bottom-right'), at('bottom-left')];
    if (clockwise.every((c) => c != null)) rememberRadius(clockwise as string[]);
  };

  return (
    <StripPopup tip="Corner radius" trigger={<Glyph name="cornerCurve" />} disabled={ctx.locked}>
      <Hint>Corner radius</Hint>
      <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-1.5">
        {split ? (
          <>
            {(['top-left', 'top-right'] as const).map((c) => (
              <PInput key={c} aria-label={`${c} radius`} prefix={CORNER_INITIAL[c]} value={fieldValue(written[c])} placeholder={rendered[c]} unit="px" disabled={ctx.locked} onCommit={(v) => writeCorner(c, v)} />
            ))}
            <SplitToggle split glyph="borderCorners" label="One radius for every corner" onToggle={() => setSplit(false)} />
            {(['bottom-left', 'bottom-right'] as const).map((c) => (
              <PInput key={c} aria-label={`${c} radius`} prefix={CORNER_INITIAL[c]} value={fieldValue(written[c])} placeholder={rendered[c]} unit="px" disabled={ctx.locked} onCommit={(v) => writeCorner(c, v)} />
            ))}
            <span />
          </>
        ) : (
          <>
            <PInput
              aria-label="Corner radius"
              className="col-span-2"
              prefix={<Glyph name="cornerCurve" className="size-3.5" />}
              value={uniform ? fieldValue(values[0]) : ''}
              placeholder={uniform ? rendered['top-left'] : 'Mixed'}
              unit="px"
              disabled={ctx.locked}
              onCommit={(v) => writeAll(v || null)}
            />
            <SplitToggle split={false} glyph="borderCorners" label="Individual corners" onToggle={() => setSplit(true)} />
          </>
        )}
      </div>
    </StripPopup>
  );
}

/** Padding or margin: horizontal and vertical, or each side. */
function SpacingEditor({ ctx, prop, title }: { ctx: StripContext; prop: 'padding' | 'margin'; title: string }) {
  const short = expandSides(ctx.inline[prop]);
  const written = SIDES.map((side, i) => ctx.inline[`${prop}-${side}`] ?? short?.[i] ?? '');
  const rendered = SIDES.map((side) => roundPx(ctx.computed[`${prop}-${side}`]));
  const same = (a: number, b: number) => written[a] === written[b] && rendered[a] === rendered[b];
  const axial = same(1, 3) && same(0, 2);
  const [split, setSplit] = useState(!axial);

  const write = (values: string[]) => {
    const patch: Record<string, string | null> = { [prop]: null };
    SIDES.forEach((side, i) => (patch[`${prop}-${side}`] = values[i] || null));
    ctx.set(patch);
  };
  const current = (i: number) => written[i] || (rendered[i] ? `${rendered[i]}px` : '');
  const setSides = (indices: number[], value: string) => write(SIDES.map((_, i) => (indices.includes(i) ? value : current(i))));

  const field = (label: string, prefix: string, indices: number[]) => (
    <PInput
      key={label}
      aria-label={`${title} ${label}`}
      prefix={prefix}
      value={fieldValue(written[indices[0]!])}
      placeholder={rendered[indices[0]!]}
      unit="px"
      disabled={ctx.locked}
      onCommit={(v) => setSides(indices, v)}
    />
  );

  return (
    <div className="flex flex-col gap-1.5">
      <Hint>{title}</Hint>
      <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-1.5">
        {split ? (
          <>
            {field('top', 'T', [0])}
            {field('right', 'R', [1])}
            <SplitToggle split label="Horizontal and vertical" onToggle={() => setSplit(false)} />
            {field('bottom', 'B', [2])}
            {field('left', 'L', [3])}
            <span />
          </>
        ) : (
          <>
            {field('horizontal', 'H', [1, 3])}
            {field('vertical', 'V', [0, 2])}
            <SplitToggle split={false} label="Set each side" onToggle={() => setSplit(true)} />
          </>
        )}
      </div>
    </div>
  );
}

/** Padding and margin. */
function SpacingPopup({ ctx }: { ctx: StripContext }) {
  return (
    <StripPopup tip="Spacing" trigger={<Glyph name="spacing" />} disabled={ctx.locked}>
      <SpacingEditor ctx={ctx} prop="padding" title="Padding" />
      <SpacingEditor ctx={ctx} prop="margin" title="Margin" />
    </StripPopup>
  );
}

/* -------------------------------------------------------------------------- */
/* Text panels                                                                 */
/* -------------------------------------------------------------------------- */

/** First family of a `font-family` list, unquoted. */
function firstFamily(value: string | undefined): string {
  return (value ?? '').split(',')[0]!.trim().replace(/^['"]|['"]$/g, '') || 'Font';
}

/** The typography chip: family · size, opening font, size, weight and line height. */
function TypographyPopup({ ctx }: { ctx: StripContext }) {
  const value = (prop: string) => ctx.inline[prop] ?? ctx.computed[prop];
  const size = ctx.computed['font-size'] ?? ctx.inline['font-size'];
  const sizeText = size && Number.isFinite(parseFloat(size)) ? String(Math.round(parseFloat(size) * 10) / 10) : '';
  return (
    <StripPopup
      tip="Text style"
      wide
      disabled={ctx.locked}
      width="w-[224px]"
      trigger={
        <span className="flex max-w-48 items-center gap-1.5 text-[13px] text-chrome-fg">
          <span className="truncate">{firstFamily(value('font-family'))}</span>
          {sizeText ? <span className="shrink-0 tabular-nums text-chrome-muted">{sizeText}</span> : null}
          <ChevronDown className="size-3.5 shrink-0 opacity-60" strokeWidth={1.75} />
        </span>
      }
    >
      <Hint>Font</Hint>
      <PInput aria-label="Font family" value={ctx.inline['font-family'] ?? ''} placeholder={ctx.computed['font-family']} disabled={ctx.locked} onCommit={(v) => ctx.set({ 'font-family': v || null })} />
      <div className="grid grid-cols-2 gap-1.5">
        <PInput aria-label="Font size" prefix="Size" value={fieldValue(ctx.inline['font-size'])} placeholder={sizeText} unit="px" disabled={ctx.locked} onCommit={(v) => ctx.set({ 'font-size': v || null })} />
        <PInput aria-label="Font weight" prefix="Wt" value={ctx.inline['font-weight'] ?? ''} placeholder={ctx.computed['font-weight']} disabled={ctx.locked} onCommit={(v) => ctx.set({ 'font-weight': v || null })} />
        <PInput aria-label="Line height" prefix="LH" value={ctx.inline['line-height'] ?? ''} placeholder={roundPx(ctx.computed['line-height']) || ctx.computed['line-height']} disabled={ctx.locked} onCommit={(v) => ctx.set({ 'line-height': v || null })} />
        <PInput aria-label="Letter spacing" prefix="LS" value={ctx.inline['letter-spacing'] ?? ''} placeholder={ctx.computed['letter-spacing'] === 'normal' ? '0' : roundPx(ctx.computed['letter-spacing'])} disabled={ctx.locked} onCommit={(v) => ctx.set({ 'letter-spacing': v || null })} />
      </div>
    </StripPopup>
  );
}

/** Text color. */
function TextColorPopup({ ctx }: { ctx: StripContext }) {
  const written = ctx.inline.color ?? '';
  return (
    <StripPopup tip="Text color" trigger={<Swatch color={written || ctx.computed.color} />} disabled={ctx.locked}>
      <Hint>Text color</Hint>
      <PColor aria-label="Text color" value={written} placeholder={toHex(ctx.computed.color) ?? ctx.computed.color} disabled={ctx.locked} onCommit={(next) => ctx.set(clipsToText(ctx.inline, ctx.computed) ? solidTextPatch(ctx.inline, next || null) : { color: next || null })} />
    </StripPopup>
  );
}

/**
 * The link: on an `<a>`, its address; on other text, a link
 * around the whole text (an `<a href>` inside the element).
 */
function LinkPopup({ ctx, board, item, single, readOnly }: { ctx: StripContext; board: string; item: ElementSelection; single: boolean; readOnly: boolean }) {
  const own = ctx.element.tag === 'a';
  const href = own ? (attributeValue(ctx.element, 'href') ?? '') : '';
  const reason = readOnly
    ? 'This project is read-only'
    : !own && !single
      ? 'Link one text at a time'
      : !own && ctx.element.closeStart <= ctx.element.openEnd
        ? 'This element has no text to link'
        : null;
  const tip = reason ?? (own ? (href ? `Edit the link (${href})` : 'Set the link') : 'Link the whole text');
  return (
    <StripPopup tip={tip} trigger={<Link {...ICON} />} disabled={reason !== null} pressed={own && href !== ''} width="w-[260px]" address={href} keep>
      <Hint>Link</Hint>
      <PInput
        aria-label="Link"
        value={href}
        placeholder="https://"
        onCommit={(value) => {
          const next = value.trim();
          if (own) attributeSelection('href', next || null);
          else if (next) edit(board, { kind: 'linkText', target: { tid: item.tid, path: item.path }, href: next });
        }}
      />
    </StripPopup>
  );
}

/**
 * The link while text is edited
 * selection's link (`link-edit`), then sets, changes or removes it.
 */
function EditingLinkPopup({ disabled }: { disabled: boolean }) {
  const link = useView((s) => s.textEdit?.link ?? null);
  const pressed = useView((s) => s.textEdit?.formats?.link ?? false);
  const open = link !== null;
  const empty = link !== null && link.collapsed && link.href === '';
  const button = <ChromeButton square aria-label="Link" pressed={pressed} disabled={disabled} data-fold-keep="" className={cn(open && 'bg-chrome-hover')} />;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (next) formatEditedText('link');
        else cancelEditedTextLink();
      }}
    >
      <Tip label={pressed ? 'Edit the link' : 'Link'} shortcut="⌘K" side="top">
        <Popover.Trigger render={button as ReactElement<Record<string, unknown>>}>
          <Link {...ICON} />
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={8} className="z-[1000]">
          <Popover.Popup
            aria-label="Link"
            {...{ [KEEP_TEXT_EDIT]: '' }}
            onKeyDown={addressCardKeys({ saved: link?.href ?? '', close: cancelEditedTextLink, guardDelete: false })}
            className="flex w-[260px] flex-col gap-1.5 rounded-[12px] bg-chrome p-2 text-[13px] font-control text-chrome-fg shadow-chrome-popup outline-none"
          >
            <Hint>Link</Hint>
            {empty ? (
              <div className="px-0.5 pb-0.5 text-[12px] text-chrome-muted">Select the words to link first.</div>
            ) : (
              <div className="flex items-center gap-1">
                <PInput
                  key={link?.href ?? ''}
                  aria-label="Link address"
                  className="min-w-0 flex-1"
                  value={link?.href ?? ''}
                  placeholder="https://"
                  onCommit={(value) => applyEditedTextLink(value)}
                />
                {link?.href ? (
                  <Tip label="Remove the link" side="top">
                    <PIconButton label="Remove the link" onClick={() => applyEditedTextLink('')}>
                      <Unlink className="size-3.5" strokeWidth={1.75} />
                    </PIconButton>
                  </Tip>
                ) : null}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const LISTS = [
  { value: 'none', label: 'No list', icon: Ban },
  { value: 'bullet', label: 'Bulleted list', icon: List },
  { value: 'number', label: 'Numbered list', icon: ListOrdered },
] as const;

type ListValue = (typeof LISTS)[number]['value'];

/** The command that turns a list of kind `current` into `next`: the same command again removes a list. */
function listCommand(next: ListValue, current: ListValue): TextFormat | null {
  if (next === current) return null;
  if (next === 'bullet') return 'ul';
  if (next === 'number') return 'ol';
  return current === 'bullet' ? 'ul' : current === 'number' ? 'ol' : null;
}

/**
 * Lists; on a
 * selected text, its editing starts with every word selected first.
 */
function ListMenu({ editing, current, disabled, onStart }: { editing: boolean; current: ListValue; disabled: boolean; onStart(): boolean }) {
  const shown = LISTS.find((entry) => entry.value === current) ?? LISTS[0];
  const Icon = current === 'number' ? ListOrdered : List;
  return (
    <ChromeMenu
      side="bottom"
      mark={KEEP_TEXT_EDIT}
      tip={{ label: current === 'none' ? 'List' : `List: ${shown.label}`, side: 'top' }}
      trigger={
        <ChromeButton aria-label="List" pressed={current !== 'none'} disabled={disabled} className="gap-0.5 px-1.5">
          <Icon {...ICON} />
          <ChevronDown className="size-3.5 opacity-60" strokeWidth={1.75} />
        </ChromeButton>
      }
    >
      {LISTS.map(({ value, label, icon: ItemIcon }) => (
        <ChromeMenuItem
          key={value}
          checked={value === current}
          icon={<ItemIcon {...SMALL} />}
          onSelect={() => {
            const command = listCommand(value, current);
            if (!command) return;
            if (editing || onStart()) formatEditedText(command);
          }}
        >
          {label}
        </ChromeMenuItem>
      ))}
    </ChromeMenu>
  );
}

const ALIGNS = [
  { value: 'left', label: 'Left', icon: AlignLeft },
  { value: 'center', label: 'Center', icon: AlignCenter },
  { value: 'right', label: 'Right', icon: AlignRight },
  { value: 'justify', label: 'Justify', icon: AlignJustify },
] as const;

/** Text alignment as a menu showing the current one. */
function AlignMenu({ ctx }: { ctx: StripContext }) {
  const raw = ctx.inline['text-align'] ?? ctx.computed['text-align'] ?? 'left';
  const align = raw === 'start' ? 'left' : raw === 'end' ? 'right' : raw;
  const current = ALIGNS.find((a) => a.value === align) ?? ALIGNS[0];
  const Icon = current.icon;
  return (
    <ChromeMenu
      side="bottom"
      tip={{ label: `Alignment: ${current.label}`, side: 'top' }}
      trigger={
        <ChromeButton aria-label="Alignment" disabled={ctx.locked} className="gap-0.5 px-1.5">
          <Icon {...ICON} />
          <ChevronDown className="size-3.5 opacity-60" strokeWidth={1.75} />
        </ChromeButton>
      }
    >
      {ALIGNS.map(({ value, label, icon: AlignIcon }) => (
        <ChromeMenuItem key={value} checked={value === current.value} icon={<AlignIcon {...SMALL} />} onSelect={() => ctx.set({ 'text-align': value })}>
          {label}
        </ChromeMenuItem>
      ))}
    </ChromeMenu>
  );
}

/* -------------------------------------------------------------------------- */
/* Vector and media panels                                                     */
/* -------------------------------------------------------------------------- */

/** SVG drawing tags that take a fill and a stroke. */
const SVG_PAINTED = new Set(['rect', 'circle', 'ellipse', 'polygon', 'path', 'line', 'polyline']);
/** SVG drawing tags that are only a stroke. */
const SVG_STROKED = new Set(['line', 'polyline']);

/** A presentation value: the inline style wins over the attribute. */
const paint = (ctx: StripContext, prop: string) => ctx.inline[prop] ?? attributeValue(ctx.element, prop) ?? '';

/** Fill of an SVG shape. */
function FillPopup({ ctx }: { ctx: StripContext }) {
  const fill = paint(ctx, 'fill');
  return (
    <StripPopup tip="Fill color" trigger={<Swatch color={fill === 'none' ? undefined : fill || '#000000'} />} disabled={ctx.locked}>
      <Hint>Fill</Hint>
      <ColorPanel label="Fill color" value={fill === 'none' ? 'none' : fill} disabled={ctx.locked} onCommit={(next) => ctx.set({ fill: next === 'transparent' ? 'none' : next })} />
    </StripPopup>
  );
}

/** Dash pattern of a stroke style at a weight. */
function dashArray(style: BorderStyle, width: number): string | null {
  if (style === 'dashed') return `${width * 3} ${width * 2}`;
  if (style === 'dotted') return `0 ${width * 2}`;
  return null;
}

/** Stroke of an SVG shape or line: style, weight and color. */
function StrokePopup({ ctx }: { ctx: StripContext }) {
  const stroke = paint(ctx, 'stroke');
  const width = paint(ctx, 'stroke-width');
  const dash = paint(ctx, 'stroke-dasharray');
  const first = Number.parseFloat(dash.split(/[\s,]+/)[0] ?? '');
  const current: BorderStyle = !stroke || stroke === 'none' ? 'none' : !dash || dash === 'none' ? 'solid' : first <= 0.1 ? 'dotted' : 'dashed';
  const off = current === 'none';
  const weight = Number.parseFloat(width) || 1;

  const write = (next: { style?: BorderStyle; width?: string; color?: string | null }) => {
    const style = next.style ?? current;
    if (style === 'none') {
      ctx.set({ stroke: 'none', 'stroke-dasharray': null, 'stroke-linecap': null });
      return;
    }
    const w = next.width !== undefined ? Number.parseFloat(next.width) || 1 : weight;
    ctx.set({
      stroke: next.color !== undefined ? next.color : off ? '#141413' : null,
      'stroke-width': next.width !== undefined ? (next.width ? String(w) : null) : off && !width ? '1' : null,
      'stroke-dasharray': dashArray(style, w) ?? (dash ? 'none' : null),
      'stroke-linecap': style === 'dotted' ? 'round' : null,
    });
  };

  return (
    <StripPopup tip="Stroke" trigger={<Glyph name="borderWeight" />} disabled={ctx.locked}>
      <Hint>Stroke</Hint>
      <PSegments<BorderStyle>
        value={current}
        disabled={ctx.locked}
        onChange={(next) => write({ style: next })}
        options={[
          { value: 'none', label: 'None', icon: <Ban {...SMALL} /> },
          { value: 'solid', label: 'Solid', icon: <Glyph name="strokeSolid" /> },
          { value: 'dashed', label: 'Dashed', icon: <Glyph name="strokeDashed" /> },
          { value: 'dotted', label: 'Dotted', icon: <Glyph name="strokeDotted" /> },
        ]}
      />
      <fieldset disabled={off || ctx.locked} title={off ? 'Pick a stroke style first' : undefined} className={cn('m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0', off && 'opacity-60')}>
        <PColor aria-label="Stroke color" value={off ? '' : stroke} disabled={off || ctx.locked} onCommit={(next) => write({ color: next || null })} />
        <PInput aria-label="Stroke weight" prefix={<Glyph name="borderWeight" className="size-3.5" />} value={fieldValue(width)} placeholder="1" unit="px" step={0.5} disabled={off || ctx.locked} onCommit={(next) => write({ width: withoutUnit(next) })} />
      </fieldset>
    </StripPopup>
  );
}

/** Source (and alt text) of an image or video. */
function SourcePopup({ ctx }: { ctx: StripContext }) {
  const src = attributeValue(ctx.element, 'src') ?? '';
  const image = ctx.element.tag === 'img';
  return (
    <StripPopup tip={image ? 'Replace the image' : 'Replace the video'} trigger={<ImageIcon {...ICON} />} disabled={ctx.locked} width="w-[260px]">
      <Hint>Source</Hint>
      <PInput aria-label="Source URL" value={src.startsWith('data:') ? '' : src} placeholder={src.startsWith('data:') ? 'Embedded data' : 'https://'} disabled={ctx.locked} onCommit={(v) => v && attributeSelection('src', v)} />
      {image ? (
        <>
          <Hint>Alt text</Hint>
          <PInput aria-label="Alt text" value={attributeValue(ctx.element, 'alt') ?? ''} placeholder="Describe the image" disabled={ctx.locked} onCommit={(v) => attributeSelection('alt', v || null)} />
        </>
      ) : null}
    </StripPopup>
  );
}

/** Starts (or ends) the crop editor on the image. */
function CropButton({ ctx, board, item, single }: { ctx: StripContext; board: string; item: ElementSelection; single: boolean }) {
  const crop = useView((s) => s.crop);
  const lockedWhy = useLockedWhy();
  const cropping = crop?.board === board && crop.tid === item.tid;
  const reason = lockedWhy ?? (!single ? 'Crop one image at a time' : null);
  return (
    <StripButton
      tip={reason ?? (cropping ? 'Done cropping' : 'Crop')}
      aria-label="Crop"
      pressed={cropping}
      disabled={ctx.locked || reason !== null}
      onClick={() => useView.getState().setCrop(cropping ? null : { board, tid: item.tid, path: item.path })}
    >
      <Crop {...ICON} />
    </StripButton>
  );
}

/* -------------------------------------------------------------------------- */
/* The strip                                                                   */
/* -------------------------------------------------------------------------- */

/** Component imports: their styles live in the imported file. */
const IMPORTS = new Set(['dc-import', 'x-import']);

/** Locks or unlocks the selection (⌘L), in a group of its own; a divider follows unless `last`. */
function LockButton({ readOnly, last = false }: { readOnly: boolean; last?: boolean }) {
  const lock = useSelectionLock();
  if (!lock.lockable) return null;
  const locked = lock.next === false;
  return (
    <>
      <Group>
        <StripButton
          tip={locked ? 'Unlock' : 'Lock'}
          shortcut={`${MOD}L`}
          aria-label="Lock"
          pressed={locked}
          disabled={readOnly}
          onClick={() => toggleSelectionLock()}
        >
          {locked ? <Lock {...ICON} /> : <LockOpen {...ICON} />}
        </StripButton>
      </Group>
      {last ? null : <FoldDivider />}
    </>
  );
}

/** Starts a comment on the selection; shown only to people who can comment. */
function CommentButton({ tip }: { tip: string }) {
  const available = useComments((s) => s.available);
  if (!available || !canComment()) return null;
  return (
    <StripButton tip={tip} aria-label="Comment" data-comment-selection="" onClick={() => commentOnSelection()}>
      <MessageCircle {...ICON} />
    </StripButton>
  );
}

/**
 * Comment on the selection, and open the properties panel; on touch screens,
 * Delete too. `comment` is the Comment button's tip (`null`: no button).
 */
function Tail({ lead, deletes = true, comment = 'Comment on this element' }: { lead?: ReactNode; deletes?: boolean; comment?: string | null }) {
  const setPanel = useView((s) => s.setPanel);
  const panelOpen = useView((s) => s.panelOpen);
  const count = useView((s) => selectionCounts(s.selection).elements);
  const coarse = useCoarsePointer();
  const readOnly = useDocument((s) => s.readOnly);
  const deleteLocked = useDeleteLockedWhy();
  const folded = useFolded();
  return (
    <FoldGroup tail>
      {lead}
      {comment === null ? null : <CommentButton tip={comment} />}
      {deletes && coarse && !readOnly && deleteLocked === null ? (
        <StripButton
          tip={count > 1 ? `Delete ${count} elements` : 'Delete this element'}
          aria-label={count > 1 ? `Delete ${count} elements` : 'Delete'}
          onClick={() => {
            // An open text box is written first, as its own undo step.
            commitTextEdit();
            deleteSelection();
          }}
        >
          <Trash2 {...ICON} />
        </StripButton>
      ) : null}
      {/* With the side panel open there is nothing to open. */}
      {panelOpen ? null : (
        <StripButton tip="Open the Properties panel" aria-label="Properties" data-fold-more="" onClick={() => setPanel('properties', true)}>
          {folded ? <PanelRight {...ICON} /> : <EllipsisVertical {...ICON} />}
        </StripButton>
      )}
    </FoldGroup>
  );
}

const ROLE_LABELS: Record<PaintRole, string> = { text: 'Text color', fill: 'Fill color', stroke: 'Stroke color' };

/** One color for every element of a mixed selection that takes it (see `paintProperty`). */
function MixedColorPopup({ selection, role, disabled }: { selection: MixedSelection; role: PaintRole; disabled: boolean }) {
  const label = ROLE_LABELS[role];
  return (
    <StripPopup tip={label} trigger={<Swatch color={undefined} />} disabled={disabled}>
      <Hint>{label}</Hint>
      <ColorPanel label={label} value="" disabled={disabled} onCommit={(next) => paintMixed(selection, role, next)} />
    </StripPopup>
  );
}

/**
 * The strip of a selection across files: the colors its elements share,
 * Duplicate and Delete (each artboard does its own part, one undo step),
 * and the properties panel.
 */
function MixedStrip({ selection, readOnly }: { selection: MixedSelection; readOnly: boolean }) {
  const roles = paintRoles(mixedPaintKinds(selection));
  const counts = selectionCounts(selection);
  const deleteLocked = useDeleteLockedWhy();
  const duplicate = crossFileActionLabel('Duplicate', counts, `${MOD}D`);
  const remove = crossFileActionLabel('Delete', counts);
  return (
    <>
      {roles.length ? (
        <>
          <Group>
            {roles.map((role) => (
              <MixedColorPopup key={role} selection={selection} role={role} disabled={readOnly} />
            ))}
          </Group>
          <FoldDivider />
        </>
      ) : null}
      <Group>
        <StripButton tip={duplicate} aria-label={duplicate} disabled={readOnly} onClick={() => duplicateSelection()}>
          <Copy {...ICON} />
        </StripButton>
        <StripButton tip={deleteLocked ?? remove} aria-label={remove} disabled={readOnly || deleteLocked !== null} onClick={() => deleteSelection()}>
          <Trash2 {...ICON} />
        </StripButton>
      </Group>
      <FoldDivider />
      {/* A selection across files has no one place to comment on. */}
      <Tail deletes={false} comment={null} />
    </>
  );
}

/** A component instance: open its component, or detach it into plain elements. */
function ImportActions({ readOnly }: { readOnly: boolean }) {
  const component = selectedComponentPath();
  const refusal = detachSelectionRefusal();
  return (
    <Group>
      <StripButton
        tip={component ? `Edit component · ${component.replace(/^.*\//, '').replace(/\.dc\.html$/, '')}` : 'Select one instance to edit its component'}
        aria-label="Edit component"
        disabled={!component}
        onClick={() => editSelectedComponent()}
      >
        <Component {...ICON} />
      </StripButton>
      <StripButton
        tip={readOnly ? 'This project is read-only' : (refusal ?? 'Detach instance')}
        aria-label="Detach instance"
        disabled={readOnly || refusal !== null}
        onClick={() => void detachSelection()}
      >
        <Unlink {...ICON} />
      </StripButton>
    </Group>
  );
}

/** The Scale tool's field: a percent (or `1.5x`, or a target width in px), Done and Cancel. */
function ScaleStrip() {
  const factor = useScale((s) => s.factor);
  const width = useScale((s) => s.session?.width ?? 0);
  const format = (f: number) => `${Math.round(f * 10000) / 100}%`;
  const [draft, setDraft] = useState(format(factor));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setDraft(format(factor)), [factor]);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const apply = (): boolean => {
    const next = parseScaleInput(draft, width);
    if (next === null) {
      setDraft(format(factor));
      return false;
    }
    if (next !== factor) setScaleFactor(next);
    return true;
  };
  return (
    <Group>
      <label className="flex h-6 items-center gap-1.5 rounded-[6px] bg-chrome-field px-2 text-[13px] text-chrome-fg shadow-[inset_0_0_0_1px_var(--dc-field-ring)] focus-within:shadow-[inset_0_0_0_1px_#257de0]">
        <span className="text-[11px] text-chrome-muted">Scale</span>
        <input
          ref={input}
          aria-label="Scale"
          className="w-16 bg-transparent outline-none"
          value={draft}
          spellCheck={false}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => apply()}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (isComposingKey(event.nativeEvent)) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              apply();
              commitScale();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              cancelScale();
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              const step = (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1);
              const next = Math.max(1, Math.round(factor * 100) + step) / 100;
              setScaleFactor(next);
            }
          }}
        />
      </label>
      <ChromeButton onClick={() => (apply(), commitScale())}>Done</ChromeButton>
      <ChromeButton onClick={() => cancelScale()}>Cancel</ChromeButton>
    </Group>
  );
}

/* -------------------------------------------------------------------------- */
/* The strip of an image or video note                                         */
/* -------------------------------------------------------------------------- */

/** Starts cropping the note, or ends it. Presses on it don't end cropping on their own. */
function NoteCropButton({ id, note, readOnly }: { id: string; note: CanvasNote; readOnly: boolean }) {
  const cropping = useView((s) => s.noteCrop === id);
  // Read here so the button turns on when the picture's size arrives.
  usePictureSize(note.src);
  const reason = readOnly ? null : cropping ? null : noteCropBlocked(note);
  const what = note.video ? 'video' : 'picture';
  return (
    <StripButton
      tip={reason ?? (cropping ? 'Done cropping (or press Enter)' : `Crop (or double-click the ${what})`)}
      aria-label="Crop"
      pressed={cropping}
      disabled={readOnly || reason !== null}
      data-keeps-crop=""
      onClick={() => (cropping ? endNoteCrop('confirm') : startNoteCrop(id))}
    >
      <Crop {...ICON} />
    </StripButton>
  );
}

/** What a note is called in its strip's tips. */
type NoteThing = 'note' | 'video' | 'picture' | 'link' | 'shape';

function noteThing(note: CanvasNote): NoteThing {
  if (note.kind === 'image') return note.video ? 'video' : 'picture';
  if (note.kind === 'link') return 'link';
  return !note.kind || note.kind === 'sticky' || note.kind === 'title1' ? 'note' : 'shape';
}

const NOTE_COMMENT: Record<NoteThing, string> = {
  note: 'Comment on this note',
  video: 'Comment on this video',
  picture: 'Comment on this picture',
  link: 'Comment on this link card',
  shape: 'Comment on this shape',
};

const NOTE_DELETE: Record<NoteThing, string> = {
  note: 'Delete note — undo restores it',
  video: 'Delete video — undo restores it',
  picture: 'Delete picture — undo restores it',
  link: 'Delete link card — undo restores it',
  shape: 'Delete shape — undo restores it',
};

/** The strip's corner radius popup for a note: its own css. */
function NoteRadiusPopup({ id, note, readOnly }: { id: string; note: CanvasNote; readOnly: boolean }) {
  const inline = (note.css ?? {}) as Record<string, string>;
  return <RadiusPopup ctx={{ inline, computed: {}, locked: readOnly, set: (patch) => void setNoteCssKeys(id, { ...patch }) }} />;
}

/* -------------------------------------------------------------------------- */
/* The style controls of a note's strip                                        */
/* -------------------------------------------------------------------------- */

/** One choice of a palette popup: a named colour, or the default (`null`). */
interface PaletteChoice {
  value: string | null;
  label: string;
  /** What it shows; undefined: an empty (dashed) square. */
  color: string | undefined;
}

/** The stroke of a line, an arrow or a drawing with no colour of its own. */
const NOTE_LINE_STROKE = '#2b2b2b';

const paletteName = (color: NoteColor): string => color[0]!.toUpperCase() + color.slice(1);

/** A default choice, then the eight palette colours. */
function paletteChoices(first: PaletteChoice, use: 'sticky' | 'stroke'): PaletteChoice[] {
  return [first, ...NOTE_COLORS.map((color) => ({ value: color, label: paletteName(color), color: NOTE_PALETTE[color][use] }))];
}

const INK_CHOICES = paletteChoices({ value: null, label: 'Default ink', color: NOTE_TEXT_COLOR }, 'stroke');
const STICKY_FILL_CHOICES = paletteChoices({ value: null, label: 'Default yellow', color: DEFAULT_STICKY }, 'sticky');
const SHAPE_FILL_CHOICES = paletteChoices({ value: null, label: 'No fill', color: undefined }, 'sticky');
const STROKE_CHOICES = paletteChoices({ value: null, label: 'Default gray', color: NOTE_LINE_STROKE }, 'stroke');

/** A palette as a popup on the strip: its trigger shows the colour in use; a pick closes it. */
function PalettePopup({ tip, choices, value, shown, onPick, onClosed }: { tip: string; choices: PaletteChoice[]; value: string | undefined; shown: string | undefined; onPick(value: string | null): void; onClosed?: () => void }) {
  const current = choices.find((choice) => choice.value === (value ?? null));
  return (
    <StripPopup tip={tip} trigger={<Swatch color={shown} />} width="w-auto" onClosed={onClosed}>
      {(close) => (
        <div role="group" aria-label={tip} className="grid grid-cols-3 gap-1">
          {choices.map((choice) => (
            <TipButton
              key={choice.label}
              tip={choice.label}
              side="top"
              square
              aria-label={choice.label}
              aria-pressed={choice === current}
              data-swatch={choice.value ?? 'default'}
              className={cn(choice === current && 'bg-chrome-hover')}
              onClick={() => {
                onPick(choice.value);
                close();
              }}
            >
              <Swatch color={choice.color} />
            </TipButton>
          ))}
        </div>
      )}
    </StripPopup>
  );
}

const TYPING_SIZE = 'Finish typing to set a custom size';
const TYPING_KIND = 'Finish typing to change the note’s kind';

/** A note's size names in its text style chip. */
const sizeName = (px: number): string => NOTE_SIZE_PRESETS.find((preset) => preset.px === px)?.label ?? String(px);

/**
 * The text style chip of a text note: its kind (sticky or title) and a
 * named size, or a size of its own. While it is typed the kind and a size
 * of its own wait.
 */
function NoteTextStylePopup({ id, note, typing = false, onClosed }: { id: string; note: CanvasNote; typing?: boolean; onClosed?: () => void }) {
  const style = readTextStyle(note);
  const [tab, setTab] = useState<'theme' | 'custom'>('theme');
  const restyle = (change: TextRestyle) => patchNote(id, restylePatch(note, change));
  return (
    <StripPopup
      tip="Text style"
      wide
      width="w-[224px]"
      onClosed={onClosed}
      trigger={
        <span className="flex items-center gap-1.5 text-[13px] text-chrome-fg">
          <Type {...SMALL} />
          <span className="tabular-nums">{sizeName(style.px)}</span>
          <ChevronDown className="size-3.5 shrink-0 opacity-60" strokeWidth={1.75} />
        </span>
      }
    >
      {(close) => (
        <>
          <div role="tablist" aria-label="Text style" className="grid grid-cols-2 gap-0.5 rounded-[6px] bg-chrome-field p-px">
            {(['theme', 'custom'] as const).map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                className={cn('h-6 rounded-[5px] text-[12px] text-chrome-muted', tab === name && 'bg-chrome text-chrome-fg shadow-[0_0_0_1px_var(--dc-field-ring)]')}
                onClick={() => setTab(name)}
              >
                {name === 'theme' ? 'Theme' : 'Custom'}
              </button>
            ))}
          </div>
          {tab === 'theme' ? (
            <>
              <Hint>Note style</Hint>
              <Tip label={typing ? TYPING_KIND : 'Note style'} side="top">
                <span className="flex">
                  <PSegments
                    className="flex-1"
                    disabled={typing}
                    value={style.kind}
                    options={[
                      { value: 'sticky', label: 'Sticky', icon: <span className="text-[12px]">Sticky</span> },
                      { value: 'title1', label: 'Title', icon: <span className="text-[12px]">Title</span> },
                    ]}
                    onChange={(kind) => {
                      restyle({ kind });
                      close();
                    }}
                  />
                </span>
              </Tip>
              <div role="group" aria-label="Size" className="flex flex-col">
                {NOTE_SIZE_PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    aria-pressed={style.preset?.key === preset.key}
                    className="flex h-7 items-center gap-2 rounded-[6px] px-1.5 text-left hover:bg-chrome-hover"
                    onClick={() => {
                      restyle({ size: preset.key });
                      close();
                    }}
                  >
                    <Check aria-hidden="true" className={cn('size-3.5', style.preset?.key !== preset.key && 'invisible')} strokeWidth={1.75} />
                    <span className="flex-1">{preset.label}</span>
                    <span className="tabular-nums text-chrome-muted">{preset.px} px</span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <Tip label={typing ? TYPING_SIZE : 'Size (px)'} side="top">
              <span className="flex">
                <PInput
                  aria-label="Size"
                  prefix="Size"
                  unit="px"
                  numeric
                  min={NOTE_SIZE_MIN}
                  max={NOTE_SIZE_MAX}
                  className="flex-1"
                  disabled={typing}
                  value={String(style.px)}
                  onCommit={(value) => {
                    const px = Number.parseFloat(value);
                    if (Number.isFinite(px)) restyle({ size: px });
                  }}
                />
              </span>
            </Tip>
          )}
        </>
      )}
    </StripPopup>
  );
}

/** Ink, then bold and italic of a whole text note. */
function NoteInkAndWeight({ id, note }: { id: string; note: CanvasNote }) {
  const style = readTextStyle(note);
  return (
    <>
      <PalettePopup tip="Ink" choices={INK_CHOICES} value={style.ink} shown={noteColor(style.ink, 'stroke', NOTE_TEXT_COLOR)} onPick={(ink) => patchNote(id, restylePatch(note, { ink }))} />
      <StripButton tip="Bold" pressed={style.bold} onClick={() => patchNote(id, restylePatch(note, { bold: !style.bold }))}>
        <Bold {...ICON} />
      </StripButton>
      <StripButton tip="Italic" pressed={style.italic} onClick={() => patchNote(id, restylePatch(note, { italic: !style.italic }))}>
        <Italic {...ICON} />
      </StripButton>
    </>
  );
}

/** A sticky's paper. */
function StickyFillPopup({ id, note, onClosed }: { id: string; note: CanvasNote; onClosed?: () => void }) {
  const fill = readTextStyle(note).fill;
  return <PalettePopup tip="Fill color" choices={STICKY_FILL_CHOICES} value={fill} shown={noteColor(fill, 'sticky', DEFAULT_STICKY)} onClosed={onClosed} onPick={(next) => patchNote(id, restylePatch(note, { fill: next }))} />;
}

const LINE_STYLES = [
  { value: 'solid', label: 'Solid' },
  { value: 'dashed', label: 'Dashed' },
  { value: 'dotted', label: 'Dotted' },
] as const;

/** The look controls of a shape, a line or a link card. */
function NoteShapeControls({ id, note }: { id: string; note: CanvasNote }) {
  if (note.kind === 'rect' || note.kind === 'oval') {
    const fill = note.fill || undefined;
    return <PalettePopup tip="Fill color" choices={SHAPE_FILL_CHOICES} value={fill} shown={shapeFill(note)} onPick={(next) => patchNote(id, shapeFillPatch(note, next))} />;
  }
  if (note.kind === 'link') {
    return (
      <StripButton tip="Open in a new tab (or double-click the card)" aria-label="Open" disabled={!note.href} onClick={() => note.href && window.open(note.href, '_blank', 'noopener,noreferrer')}>
        <ExternalLink {...ICON} />
      </StripButton>
    );
  }
  const stroke = noteStroke(note);
  const style = lineStyleOf(note);
  return (
    <>
      <PalettePopup tip="Stroke" choices={STROKE_CHOICES} value={note.color || undefined} shown={noteColor(stroke.color, 'stroke', NOTE_LINE_STROKE)} onPick={(next) => patchNote(id, lineColorPatch(note, next))} />
      <StripPopup tip="Line style" trigger={<Glyph name={style === 'solid' ? 'strokeSolid' : style === 'dashed' ? 'strokeDashed' : 'strokeDotted'} />} width="w-auto">
        {(close) => (
          <div role="group" aria-label="Line style" className="flex gap-1">
            {LINE_STYLES.map((option) => (
              <TipButton
                key={option.value}
                tip={option.label}
                side="top"
                square
                aria-label={option.label}
                aria-pressed={style === option.value}
                className={cn(style === option.value && 'bg-chrome-hover')}
                onClick={() => {
                  patchNote(id, lineStylePatch(note, option.value));
                  close();
                }}
              >
                <Glyph name={option.value === 'solid' ? 'strokeSolid' : option.value === 'dashed' ? 'strokeDashed' : 'strokeDotted'} />
              </TipButton>
            ))}
          </div>
        )}
      </StripPopup>
    </>
  );
}

const WHOLE_BOLD = 'The whole note is already bold (its style)';
const WHOLE_ITALIC = 'The whole note is already italic (its style)';

const LIST_TIPS: Record<LineList, string> = { none: 'None', bullet: 'Bulleted list', number: 'Numbered list' };

/** Keeps the focus in the text box on a press of a strip button (a field keeps its own). */
function keepTyping(event: { target: EventTarget; preventDefault(): void }): void {
  const target = event.target as Element | null;
  if (!target?.closest?.('input, textarea, [contenteditable="true"]')) event.preventDefault();
}

/** Focus handed back to the strip by a popup that closed goes on to the text box (a Tab onto the strip stays). */
function backToTyping(event: { currentTarget: Element; relatedTarget: EventTarget | null }): void {
  const from = event.relatedTarget instanceof Element ? event.relatedTarget : null;
  if (!from || (!event.currentTarget.contains(from) && from.closest(`[${KEEP_TEXT_EDIT}]`))) focusNoteTyping();
}

/**
 * The strip over a sticky being typed: text style, then bold and italic of
 * the selected words | list | fill | comment. Presses keep the typing (and
 * its selection) going; Escape on the strip goes back to the text.
 */
export function NoteTypingBar({ box, id }: { box: SelectionBarBox; id: string }) {
  const note = useDocument((s) => s.canvas.notes[id]);
  const typing = useNoteTyping();
  const comments = useComments((s) => s.available) && canComment();
  const place = useBarPlace(box);
  if (!note || typing.id !== id) return null;
  const style = readTextStyle(note);
  const list = lineListOf(typing.text, typing.start, typing.end);
  const words = canMark(typing.text, typing.start, typing.end);
  const mark = (name: 'bold' | 'italic') => {
    const whole = name === 'bold' ? style.bold : style.italic;
    const on = !whole && hasMark(typing.text, typing.start, typing.end, name);
    return (
      <StripButton
        tip={whole ? (name === 'bold' ? WHOLE_BOLD : WHOLE_ITALIC) : name === 'bold' ? 'Bold' : 'Italic'}
        aria-label={name === 'bold' ? 'Bold' : 'Italic'}
        pressed={on}
        disabled={whole || !words}
        onClick={() => editNoteTyping(({ text, start, end }) => toggleMark(text, start, end, name))}
      >
        {name === 'bold' ? <Bold {...ICON} /> : <Italic {...ICON} />}
      </StripButton>
    );
  };
  const ListIcon = list === 'number' ? ListOrdered : List;
  return (
    <div
      ref={place.ref}
      className="pointer-events-auto absolute z-10 w-max"
      style={{ left: place.left, top: barTop(box) }}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={keepTyping}
      onFocus={backToTyping}
      data-selection-bar=""
      data-note-bar={id}
      data-note-typing-strip=""
      {...{ [KEEP_TEXT_EDIT]: '' }}
    >
      <TipGroup>
        <FoldToolbar aria-label="Note actions" data-focus-region="selection" rowClassName="gap-1 p-1" fold foldKey={`${id}:typing`} placed={barSide(box)} limit={place.limit}>
          <Group>
            <NoteTextStylePopup id={id} note={note} typing onClosed={focusNoteTyping} />
            {mark('bold')}
            {mark('italic')}
          </Group>
          <FoldDivider />
          <Group>
            <ChromeMenu
              side="bottom"
              mark={KEEP_TEXT_EDIT}
              onOpenChange={(open) => (open ? undefined : focusNoteTyping())}
              tip={{ label: `List: ${LIST_TIPS[list]}`, side: 'top' }}
              trigger={
                <ChromeButton aria-label="List" pressed={list !== 'none'} className="gap-0.5 px-1.5">
                  <ListIcon {...ICON} />
                  <ChevronDown className="size-3.5 opacity-60" strokeWidth={1.75} />
                </ChromeButton>
              }
            >
              {(['none', 'bullet', 'number'] as const).map((value) => {
                const ItemIcon = value === 'none' ? Ban : value === 'bullet' ? List : ListOrdered;
                return (
                  <ChromeMenuItem key={value} checked={value === list} icon={<ItemIcon {...SMALL} />} onSelect={() => editNoteTyping(({ text, start, end }) => setLineList(text, start, end, value))}>
                    {LIST_TIPS[value]}
                  </ChromeMenuItem>
                );
              })}
            </ChromeMenu>
          </Group>
          <FoldDivider />
          <Group>
            <StickyFillPopup id={id} note={note} onClosed={focusNoteTyping} />
          </Group>
          {comments ? (
            <>
              <FoldDivider />
              <FoldGroup tail>
                <CommentButton tip={NOTE_COMMENT.note} />
              </FoldGroup>
            </>
          ) : null}
        </FoldToolbar>
      </TipGroup>
    </div>
  );
}

/**
 * The strip over a selected note, shown only to people who can edit:
 *
 * - a video: play | cover image, crop, corner radius | lock | comment, properties;
 * - a picture: crop | lock | comment;
 * - a rectangle or oval: fill | lock | comment;
 * - a line, arrow or drawing: stroke, line style | lock | comment;
 * - a link card: open | lock | comment;
 * - a sticky or title: text style, ink, bold, italic | fill (a sticky) | comment.
 *
 * Delete joins the comment on touch screens. A shape whose words are being
 * typed keeps its strip, without the lock.
 */
export function NoteBar({ box, id }: { box: SelectionBarBox; id: string }) {
  const note = useDocument((s) => s.canvas.notes[id]);
  const readOnly = useDocument((s) => s.readOnly);
  const on = useVideo((s) => s.slots.playing.includes(id) || s.slots.waiting.includes(id));
  const cropping = useView((s) => s.noteCrop === id);
  const typing = useView((s) => s.noteEdit === id);
  const setPanel = useView((s) => s.setPanel);
  const comments = useComments((s) => s.available) && canComment();
  const coarse = useCoarsePointer();
  const deleteLocked = useDeleteLockedWhy();
  const folded = useFolded();
  const place = useBarPlace(box);
  if (!note) return null;
  const thing = noteThing(note);
  const video = thing === 'video';
  const picture = note.kind === 'image' && Boolean(note.src);
  const text = thing === 'note';
  const sticky = text && note.kind !== 'title1';
  const looks = thing === 'shape' || thing === 'link';
  // Text notes take no lock in the strip; nor does a picture being cropped or a shape being typed in.
  const padlock = !text && !cropping && !typing;
  const deletes = coarse && !readOnly && deleteLocked === null;
  // A video's strip always offers the Properties panel (open already: it goes to its Properties tab).
  const properties = video;
  if (!picture && !padlock && !comments && !deletes && !text && !looks) return null;
  const tail = comments || deletes || properties;
  return (
    <div
      ref={place.ref}
      className="pointer-events-auto absolute z-10 w-max"
      style={{ left: place.left, top: barTop(box) }}
      onPointerDown={(event) => event.stopPropagation()}
      // A shape being typed in keeps its typing while its strip is used.
      onMouseDown={typing ? keepTyping : undefined}
      onFocus={typing ? backToTyping : undefined}
      data-selection-bar=""
      data-note-bar={id}
      {...(typing ? { [KEEP_TEXT_EDIT]: '' } : {})}
    >
      <TipGroup>
        <FoldToolbar aria-label={thing === 'link' ? 'Link card actions' : thing === 'note' ? 'Note actions' : 'Shape actions'} data-focus-region="selection" rowClassName="gap-1 p-1" fold foldKey={id} placed={barSide(box)} limit={place.limit}>
          {video ? (
            <>
              <Group>
                <StripButton tip={on ? 'Pause video' : 'Play video'} onClick={() => toggleVideoNote(id)}>
                  {on ? <Pause {...ICON} /> : <Play {...ICON} />}
                </StripButton>
              </Group>
              <FoldDivider />
              <Group>
                <StripButton tip="Set cover image" disabled={readOnly} onClick={() => pickFile('image/*', (file) => void setCoverImage(id, file))}>
                  <ImageIcon {...ICON} />
                </StripButton>
                <NoteCropButton id={id} note={note} readOnly={readOnly} />
                <NoteRadiusPopup id={id} note={note} readOnly={readOnly} />
              </Group>
              {padlock || tail ? <FoldDivider /> : null}
            </>
          ) : picture ? (
            <>
              <Group>
                <NoteCropButton id={id} note={note} readOnly={readOnly} />
              </Group>
              {padlock || tail ? <FoldDivider /> : null}
            </>
          ) : text ? (
            <>
              <Group>
                <NoteTextStylePopup id={id} note={note} />
                <NoteInkAndWeight id={id} note={note} />
              </Group>
              {sticky ? (
                <>
                  <FoldDivider />
                  <Group>
                    <StickyFillPopup id={id} note={note} />
                  </Group>
                </>
              ) : null}
              {tail ? <FoldDivider /> : null}
            </>
          ) : looks && note.kind !== 'image' ? (
            <>
              <Group>
                <NoteShapeControls id={id} note={note} />
              </Group>
              {padlock || tail ? <FoldDivider /> : null}
            </>
          ) : null}
          {padlock ? <LockButton readOnly={readOnly} last={!tail} /> : null}
          {tail ? (
            <FoldGroup tail>
              {comments ? <CommentButton tip={NOTE_COMMENT[thing]} /> : null}
              {deletes ? (
                <StripButton tip={NOTE_DELETE[thing]} aria-label="Delete" onClick={() => deleteSelection()}>
                  <Trash2 {...ICON} />
                </StripButton>
              ) : null}
              {properties ? (
                <StripButton tip="Open the Properties panel" aria-label="Properties" data-fold-more="" onClick={() => setPanel('properties', true)}>
                  {folded ? <PanelRight {...ICON} /> : <EllipsisVertical {...ICON} />}
                </StripButton>
              ) : null}
            </FoldGroup>
          ) : null}
        </FoldToolbar>
      </TipGroup>
    </div>
  );
}

export function SelectionBar({ box }: { box: SelectionBarBox }) {
  const selection = useView((s) => s.selection);
  const readOnly = useDocument((s) => s.readOnly);
  if (selection.kind === 'mixed') return <MixedBar box={box} selection={selection} readOnly={readOnly} />;
  return <ElementsBar box={box} />;
}

/** Where the strip sits: above the selection, or below it when there is no room. */
const barSide = (box: SelectionBarBox): 'above' | 'below' => (box.top - BAR_SPACE >= 8 ? 'above' : 'below');
const barTop = (box: SelectionBarBox): number => (barSide(box) === 'above' ? box.top - BAR_SPACE : box.top + box.height + 8);

/**
 * Where the strip stands across: centred over the selection and kept inside
 * the room it floats in, measured again when the strip or the room changes
 * size. `limit` is the strip's widest, for it to fold what does not fit.
 */
function useBarPlace(box: SelectionBarBox) {
  // A callback ref: the strip may first render nothing and come later.
  const [node, ref] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ strip: number; room: number } | null>(null);
  useLayoutEffect(() => {
    const room = node?.offsetParent;
    if (!node || !(room instanceof HTMLElement)) return;
    const measure = () => {
      const next = { strip: node.offsetWidth, room: room.clientWidth };
      setSize((prev) => (prev && prev.strip === next.strip && prev.room === next.room ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(room);
    return () => observer.disconnect();
  }, [node]);
  return {
    ref,
    left: size ? barLeft(box, size.strip, size.room) : Math.max(BAR_MARGIN, box.left),
    limit: size ? barLimit(size.room) : undefined,
  };
}

/** What a mixed selection holds, as text: the "More tools" card closes when it changes. */
const mixedKey = (selection: MixedSelection): string =>
  [...selection.boards, ...selection.notes, ...selection.elements.map((entry) => `${entry.board}:${entry.items.map((item) => item.tid).join(',')}`)].join(' ');

function MixedBar({ box, selection, readOnly }: { box: SelectionBarBox; selection: MixedSelection; readOnly: boolean }) {
  const place = useBarPlace(box);
  return (
    <div ref={place.ref} className="pointer-events-auto absolute z-10 w-max" style={{ left: place.left, top: barTop(box) }} onPointerDown={(event) => event.stopPropagation()} data-selection-bar="">
      <TipGroup>
        <FoldToolbar aria-label="Selection" data-focus-region="selection" rowClassName="gap-1 p-1" fold foldKey={mixedKey(selection)} placed={barSide(box)} limit={place.limit}>
          <LockButton readOnly={readOnly} />
          <MixedStrip selection={selection} readOnly={readOnly} />
        </FoldToolbar>
      </TipGroup>
    </div>
  );
}

/** The strip of elements in one artboard. */
function ElementsBar({ box }: { box: SelectionBarBox }) {
  const selection = useView((s) => s.selection);
  const layoutTick = useView((s) => s.layoutTick);
  const board = selection.kind === 'elements' ? selection.board : null;
  const items: ElementSelection[] = selection.kind === 'elements' ? selection.items : [];
  const first = items[0];
  const source = useDocument((s) => (board ? s.boards[board]?.source ?? null : null));
  const readOnly = useDocument((s) => s.readOnly);
  const scaling = useScale((s) => s.session !== null);
  const textEdit = useView((s) => s.textEdit);
  const place = useBarPlace(box);

  const element = useMemo(() => (source && first ? resolveElement(templateOf(source), first.tid, first.path) : null), [source, first]);
  const computed = useMemo(
    () => (board && first ? boardApi(board)?.inspect(first.tid)?.computed ?? {} : {}),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [board, first, source, layoutTick],
  );
  if (!element || !board || !first) return null;

  // A graphic of one shape is edited as that shape: one layer.
  const lone = element.tag === 'svg' ? loneShapeOf(element) : null;
  const ctx: StripContext = lone
    ? { element: lone, inline: layerPaint(element, lone), computed, locked: readOnly || hasDynamicStyle(lone), set: paintSelection }
    : {
        element,
        inline: styleMap(attributeValue(element, 'style') ?? ''),
        computed,
        locked: readOnly || hasDynamicStyle(element),
        set: (patch) => (SVG_PAINTED.has(element.tag) ? paintSelection(patch) : styleSelection(patch)),
      };
  // Remount the popups' local state (split toggles) when the selection changes.
  const key = `${board}:${items.map((item) => item.tid).join(',')}`;
  const kind = elementKind(element);
  const variant = IMPORTS.has(element.tag)
    ? 'import'
    : SVG_PAINTED.has(ctx.element.tag)
      ? 'vector'
      : element.tag === 'img' || element.tag === 'video'
        ? 'media'
        : kind === 'text' || element.tag === 'a' || element.tag === 'button'
          ? 'text'
          : 'box';
  const value = (prop: string) => ctx.inline[prop] ?? computed[prop];
  const bold = Number(value('font-weight') ?? 400) >= 600;
  const italic = value('font-style') === 'italic';
  const underline = (value('text-decoration-line') ?? value('text-decoration') ?? '').includes('underline');
  // While its words are edited, the format buttons act on the selected words.
  const editing = textEdit !== null && textEdit.board === board && textEdit.tid === first.tid && items.length === 1;
  const formats = editing ? textEdit.formats : undefined;
  const plain = editing && textEdit.plain === true;
  const canEditText = items.length === 1 && !readOnly && isTextEditable(element);
  const format = (verb: TextFormat, whole: () => void) => (editing ? formatEditedText(verb) : whole());
  const listValue = formats?.ol ? 'number' : formats?.ul ? 'bullet' : 'none';
  const top = barTop(box);

  return (
    <div
      ref={place.ref}
      className="pointer-events-auto absolute z-10 w-max"
      style={{ left: place.left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      // Keeps focus in the board while text is edited: the buttons act on its selection.
      onMouseDown={(event) => {
        if (editing && !(event.target as Element).closest('input, textarea')) event.preventDefault();
      }}
      data-selection-bar=""
      {...{ [KEEP_TEXT_EDIT]: '' }}
    >
      <TipGroup>
        <FoldToolbar aria-label="Selection" data-focus-region="selection" rowClassName="gap-1 p-1" fold foldKey={key} placed={barSide(box)} limit={place.limit}>
          {scaling || editing ? null : <LockButton readOnly={readOnly} />}
          {scaling ? (
            <ScaleStrip />
          ) : variant === 'import' ? (
            <>
              <ImportActions readOnly={readOnly} />
              <FoldDivider />
              <Tail />
            </>
          ) : variant === 'vector' ? (
            <>
              <Group>
                {SVG_STROKED.has(ctx.element.tag) ? null : <FillPopup ctx={ctx} />}
                <StrokePopup ctx={ctx} />
              </Group>
              <FoldDivider />
              <Tail />
            </>
          ) : variant === 'media' ? (
            <>
              <Group>
                <SourcePopup ctx={ctx} />
                {element.tag === 'img' ? <CropButton ctx={ctx} board={board} item={first} single={items.length === 1} /> : null}
              </Group>
              <FoldDivider />
              <Group>
                <RadiusPopup ctx={ctx} />
                <BorderPopup ctx={ctx} />
              </Group>
              <FoldDivider />
              <Tail />
            </>
          ) : variant === 'text' ? (
            <>
              <Group>
                <TypographyPopup ctx={ctx} />
                <TextColorPopup ctx={ctx} />
                <StripButton
                  tip="Bold"
                  shortcut="⌘B"
                  pressed={formats ? formats.bold : bold}
                  disabled={editing ? plain : ctx.locked}
                  onClick={() => format('bold', () => ctx.set({ 'font-weight': bold ? '400' : '700' }))}
                >
                  <Bold {...ICON} />
                </StripButton>
                <StripButton
                  tip="Italic"
                  shortcut="⌘I"
                  pressed={formats ? formats.italic : italic}
                  disabled={editing ? plain : ctx.locked}
                  onClick={() => format('italic', () => ctx.set({ 'font-style': italic ? (ctx.inline['font-style'] === 'italic' ? null : 'normal') : 'italic' }))}
                >
                  <Italic {...ICON} />
                </StripButton>
                <StripButton
                  tip="Underline"
                  shortcut="⌘U"
                  pressed={formats ? formats.underline : underline}
                  disabled={editing ? plain : ctx.locked}
                  onClick={() => format('underline', () => ctx.set({ 'text-decoration': null, 'text-decoration-line': underline ? 'none' : 'underline' }))}
                >
                  <Underline {...ICON} />
                </StripButton>
                {editing ? <EditingLinkPopup disabled={plain} /> : <LinkPopup ctx={ctx} board={board} item={first} single={items.length === 1} readOnly={readOnly} />}
              </Group>
              <FoldDivider />
              <Group>
                <AlignMenu ctx={ctx} />
                <ListMenu
                  editing={editing}
                  current={listValue}
                  disabled={editing ? plain : !canEditText}
                  onStart={() => startTextEdit(board, first, 'all') && useView.getState().textEdit?.plain !== true}
                />
              </Group>
              <FoldDivider />
              <Tail
                lead={
                  items.length === 1 && !readOnly && !editing ? (
                    <StripButton tip="Edit the text" aria-label="Edit text" onClick={() => startTextEdit(board, first)}>
                      <PencilLine {...ICON} />
                    </StripButton>
                  ) : null
                }
              />
            </>
          ) : (
            <>
              <Group>
                <BackgroundPopup ctx={ctx} />
                <BorderPopup ctx={ctx} />
              </Group>
              <FoldDivider />
              <Group>
                <RadiusPopup ctx={ctx} />
                <SpacingPopup ctx={ctx} />
              </Group>
              <FoldDivider />
              <Tail />
            </>
          )}
        </FoldToolbar>
      </TipGroup>
    </div>
  );
}

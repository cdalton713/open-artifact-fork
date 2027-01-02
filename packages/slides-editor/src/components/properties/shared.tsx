/**
 * Shared pieces of the properties panel: reading a style value across the
 * selection, committing a typed CSS value through the compiler's property
 * table, the deck's color swatches, the Text style menu and text contrast.
 *
 * Every style edit from the panel goes through {@link commitCss} (or a
 * patch built by the core's value formatters), so what is stored is always
 * a value the slide compiler accepts, spelled the canonical way.
 */

import { uiFormat, uiText } from '../../i18n/locale.ts';
import { useLayoutEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  cellGround,
  composite,
  contrastRatio,
  formatRgba,
  matchTextStyle,
  nodeAt,
  rgbaToHex,
  setTextTag,
  textStyleDeclarations,
  textSubject,
  toRgba,
  TEXT_STYLE_IDS,
  TEXT_STYLE_NAMES,
  editTextSubject,
  TEXT_STYLES,
  type CssProperty,
  type NodePath,
  type Rgba,
  type Slide,
  type SlideNode,
  type StyleMap,
  type StylePatch,
  type TextStyleId,
} from '@openartifactsai/slides-core';
import { toast, cn } from '@openartifactsai/ui';
import { readableShade } from '../../lib/colorspace.ts';
import { groundUnder, hasOwnInk, type Ground, type Locate } from '../../lib/contrast-ground.ts';
import type { TextPlace } from '../../lib/highlight-whole.ts';
import { stageSlide } from '../../services/stage-measure.ts';
import { stageScale, useView } from '../../state/view.ts';
import { measurePath } from '../stage/geometry.ts';
import type { ContrastCheck, ContrastInfo } from './ColorField.tsx';
import { CommitInput, NumberInput } from './kit.tsx';
import { shownInk } from './resolve.ts';
import { deckFaces, slideBeforeRun, useDeck } from '../../state/deck.ts';
import { changeCurrent, changeSlides, updateNodes } from '../../services/commands.ts';
import { matchSystemStyle, systemStyleById, systemStyleDeclarations, useDesignSystems } from '../../services/design-systems.ts';
import { checkDeclaration } from '../../lib/style.ts';
import { allLocked } from '../../lib/locks.ts';
import { patchWholeStyle } from '../../lib/whole-type.ts';

/** What the panel edits: the selected elements, or the slide itself (`[]`). */
export interface Target {
  slide: Slide;
  /** Several slides selected: the slide sections change all of them (`slide` is the one on stage). */
  slides?: readonly { id: string; slide: Slide }[];
  /** Selected paths; `[[]]` when the slide itself is the target. */
  paths: NodePath[];
  /** The nodes at `paths` (empty for the slide). */
  nodes: SlideNode[];
}

/** True when elements are selected and all of them are locked: the panel puts their geometry away. */
export function targetLocked(target: Target): boolean {
  return target.nodes.length > 0 && allLocked(target.slide, target.paths);
}

/** A value read across the selection. */
export interface Shared {
  /** The common value (undefined: not set anywhere). */
  value: string | undefined;
  /** The selection disagrees. */
  mixed: boolean;
}

/** Reads `property` across the target. */
export function sharedStyle(target: Target, property: CssProperty): Shared {
  const values = target.nodes.length
    ? target.nodes.map((n) => n.style[property])
    : target.slides
      ? target.slides.map((s) => s.slide.style[property])
      : [target.slide.style[property]];
  const first = values[0];
  return { value: first, mixed: values.some((v) => v !== first) };
}

/** A px value as a number (null when not plain px). */
export function pxOf(value: string | undefined): number | null {
  if (value === '0') return 0;
  const m = value ? /^(-?[\d.]+)px$/.exec(value) : null;
  return m ? Number(m[1]) : null;
}

/** The deck's declared font families, lower-cased (as the property table matches them). */
export function useFaces(): ReadonlySet<string> {
  const faces = useDeck((s) => s.index.faces);
  return useMemo(() => new Set(Object.values(faces).map((f) => f.family.toLowerCase())), [faces]);
}

/** The deck's declared families now, lower-cased as the property table expects. */
function facesNow(): ReadonlySet<string> {
  return new Set(deckFaces(useDeck.getState().index).map((f) => f.toLowerCase()));
}

/**
 * Checks `raw` for `property` on every target path and applies the result
 * as one undo step. A value the compiler refuses is reported, not written.
 */
export function commitCss(target: Target, property: CssProperty, raw: string, label: string = property, coalesce?: string): boolean {
  const faces = facesNow();
  const patches: Array<[NodePath, StylePatch]> = [];
  for (const path of target.paths) {
    const checked = checkDeclaration(target.slide, path, property, raw, faces);
    if (!checked.ok) {
      toast.add({ title: uiFormat`Can't set ${property}`, description: checked.reason });
      return false;
    }
    if (checked.note) toast.add({ title: checked.note });
    patches.push([path, checked.patch]);
  }
  return applyPatches(target, label, patches, coalesce);
}

/** Applies a patch to every target path as one undo step (no checking). */
export function patchTarget(target: Target, label: string, patch: StylePatch | ((node: SlideNode | null) => StylePatch), coalesce?: string): boolean {
  return applyPatches(
    target,
    label,
    target.paths.map((path) => [path, typeof patch === 'function' ? patch(path.length ? (nodeAt(target.slide, path) ?? null) : null) : patch]),
    coalesce,
  );
}

function applyPatches(target: Target, label: string, patches: ReadonlyArray<readonly [NodePath, StylePatch]>, coalesce?: string): boolean {
  return changeTarget(
    target,
    label,
    (slide) => {
      let next = slide;
      for (const [path, patch] of patches) {
        if (path.length && !nodeAt(next, path)) continue;
        next = patchWholeStyle(next, path, patch, slideBeforeRun(slide.id, label, coalesce));
      }
      return next;
    },
    coalesce,
  );
}

/** Changes the target's slide, or every selected slide when several are (one undo step). */
export function changeTarget(target: Target, label: string, fn: (slide: Slide) => Slide | null, coalesce?: string): boolean {
  const options = coalesce ? { coalesce } : {};
  return target.slides ? changeSlides(target.slides.map((s) => s.id), label, fn, options) : changeCurrent(label, fn, options);
}

/** A raw CSS value field for one property (Enter commits, empty removes). */
export function CssField({ target, property, label, placeholder, className }: { target: Target; property: CssProperty; label?: string; placeholder?: string; className?: string }): ReactNode {
  const shared = sharedStyle(target, property);
  return (
    <CommitInput
      aria-label={label ?? property}
      className={cn('min-w-0 flex-1 font-mono text-xs', className)}
      value={shared.mixed ? '' : (shared.value ?? '')}
      placeholder={shared.mixed ? uiText('Mixed') : (placeholder ?? '\u2014')}
      onCommit={(value) => commitCss(target, property, value, label ?? property)}
    />
  );
}

/** A px number field for one property. */
export function PxField({
  target,
  property,
  label,
  min,
  max,
  step,
  placeholder,
  className,
}: {
  target: Target;
  property: CssProperty;
  label: string;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  className?: string;
}): ReactNode {
  const shared = sharedStyle(target, property);
  return (
    <NumberInput
      aria-label={label}
      className={className ?? 'w-full'}
      value={shared.mixed ? null : pxOf(shared.value)}
      unit="px"
      {...(min !== undefined ? { min } : {})}
      {...(max !== undefined ? { max } : {})}
      {...(step !== undefined ? { step } : {})}
      placeholder={shared.mixed ? uiText('Mixed') : (placeholder ?? (shared.value && pxOf(shared.value) === null ? shared.value : uiText('Auto')))}
      onCommit={(value) => commitCss(target, property, value === null ? '' : `${value}px`, label)}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Text style menu                                                             */
/* -------------------------------------------------------------------------- */

/** One entry of the Text style menu, previewed in its own weight and case. */
export interface TextStyleOption {
  value: string;
  label: string;
  /** The style's size, shown at the item's end. */
  hint?: string;
  group?: string;
  style?: CSSProperties;
}

/** The Text style menu of text elements: the built-in scale, then the installed systems' styles. */
export interface TextStyleMenu {
  options: TextStyleOption[];
  /** The style every paragraph matches (null: custom or mixed). */
  value: string | null;
  /** The paragraphs match different styles. */
  mixed: boolean;
  /** Applies a style to every paragraph of the target. */
  apply(id: string): void;
}

/** How a style's label previews it (weight, case and family; never its size). */
function previewStyle(declarations: StyleMap): CSSProperties {
  return {
    fontWeight: declarations['font-weight'] as CSSProperties['fontWeight'],
    textTransform: declarations['text-transform'] as CSSProperties['textTransform'],
    fontFamily: declarations['font-family'],
    fontStyle: declarations['font-style'] as CSSProperties['fontStyle'],
  };
}

/** The Text style menu for the paragraphs among the target (shared by the format bar and the properties panel). */
export function useTextStyleMenu({ paths, nodes }: Pick<Target, 'paths' | 'nodes'>): TextStyleMenu {
  const systems = useDesignSystems((s) => s.systems);
  const faces = useFaces();
  const options = useMemo(() => {
    const builtIn: TextStyleOption[] = TEXT_STYLE_IDS.map((id) => {
      const preset = TEXT_STYLES[id];
      return {
        value: id as string,
        label: uiText(TEXT_STYLE_NAMES[id]),
        hint: String(preset.fontSize),
        style: { fontWeight: preset.fontWeight, textTransform: preset.uppercase ? 'uppercase' : undefined },
        ...(systems.length ? { group: uiText('Built-in') } : {}),
      };
    });
    const installed: TextStyleOption[] = systems.flatMap((system) =>
      system.styles.map((style) => ({
        value: style.id,
        label: `${style.group ? `${style.group} / ` : ''}${style.name}`,
        hint: style.declarations['font-size']?.replace(/px$/, ''),
        group: system.title,
        style: previewStyle(style.declarations),
      })),
    );
    return [...installed, ...builtIn];
  }, [systems]);
  const matches = nodes
    .map(textSubject)
    .filter((node) => node.kind === 'text')
    .map((node) => matchTextStyle(node.tag, node.style) ?? matchSystemStyle(systems, node.tag, node.style)?.id ?? null);
  const mixed = matches.some((m) => m !== matches[0]);
  const value = mixed ? null : (matches[0] ?? null);
  const apply = (id: string): void => {
    const system = systemStyleById(id);
    if (system) {
      const declarations = systemStyleDeclarations(system, faces);
      updateNodes(paths, uiText('Text style'), (node) => editTextSubject(node, (n) => n.kind === 'text' ? setTextTag(n, system.tag, declarations) : n));
      return;
    }
    if (!(TEXT_STYLE_IDS as readonly string[]).includes(id)) return;
    const builtIn = id as TextStyleId;
    updateNodes(paths, uiText('Text style'), (node) => editTextSubject(node, (n) => n.kind === 'text' ? setTextTag(n, TEXT_STYLES[builtIn].tag, textStyleDeclarations(builtIn)) : n));
  };
  return { options, value, mixed, apply };
}

/* -------------------------------------------------------------------------- */
/* Contrast                                                                    */
/* -------------------------------------------------------------------------- */

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 };

const GROUND_NAMES: Record<Ground['from'], string> = {
  page: uiText('the slide background'),
  self: uiText('its fill'),
  group: uiText('the group fill'),
  box: uiText('the box under it'),
};

/** Where the stage draws an element of `slide`, for reading what lies behind words. */
function stagePlaces(slide: Slide): Locate {
  const root = stageSlide(slide.id);
  const scale = stageScale(useView.getState());
  return (path) => (root && scale > 0 ? measurePath(root, path, scale) : null);
}

/** The text color and the background behind the element at `path`. */
export function colorsAt(slide: Slide, path: NodePath): { text: Rgba; background: Rgba } {
  const ground = groundUnder(slide, path, { locate: stagePlaces(slide) })?.color ?? WHITE;
  return { text: composite(inkAt(slide, path), ground), background: ground };
}

/** The color words at `path` are written in, set there or handed down. */
export function inkAt(slide: Slide, path: NodePath): Rgba {
  const colors = [slide, ...path.flatMap((_, depth) => nodeAt(slide, path.slice(0, depth + 1)) ?? [])].map(({ style }) => toRgba(style.color ?? ''));
  return colors.reduce<Rgba>((ink, color) => color ?? ink, BLACK);
}

/** The color the text at `path` shows in, and what is behind it: behind the whole table, for one. */
export function textPlaceAt(slide: Slide, path: NodePath): TextPlace {
  const fill = nodeAt(slide, path)?.kind !== 'table';
  return { ink: shownInk(path) ?? formatRgba(inkAt(slide, path)), ground: groundUnder(slide, path, { locate: stagePlaces(slide), fill })?.color ?? null };
}

/** What the words being typed at `path` stand on, in a `cell` of a table with its fills. */
export function typedGround(slide: Slide, path: NodePath, cell?: readonly [row: number, column: number]): Rgba | null {
  const { ground } = textPlaceAt(slide, path);
  const node = nodeAt(slide, path);
  return node?.kind === 'table' && cell ? (cellGround(node, ...cell, ground ? formatRgba(ground) : undefined) ?? null) : ground;
}

interface ContrastSubject {
  kind: 'text' | 'icon';
  color?: string | null;
  size?: number;
  weight?: number;
}

/**
 * How readable the text (or icon) color of the elements in `target` is: the
 * color they share on each color they stand on, held to what the smallest of
 * them needs. Null when there is nothing to judge: words with colors of their
 * own, a gradient or picture fill, or a ground that is not one color.
 */
export function contrastFor(target: Target, options: ContrastSubject, locate: Locate = stagePlaces(target.slide)): ContrastInfo | null {
  const { slide, nodes, paths } = target;
  if (nodes.length === 0 || nodes.some((node) => node.style['background-clip'] === 'text' || hasOwnInk(node))) return null;
  const inks = options.color ? [toRgba(options.color)] : paths.map((path) => inkAt(slide, path));
  const [ink] = inks;
  if (!ink || new Set(inks.map((color) => color && rgbaToHex(color))).size > 1) return null;
  const checks = new Map<string, ContrastCheck>();
  let need = 3;
  for (const [i, node] of nodes.entries()) {
    const ground = groundUnder(slide, paths[i]!, { locate, fill: node.kind !== 'icon' });
    if (!ground) return null;
    const color = rgbaToHex(ground.color);
    checks.set(`${ground.from} ${color}`, { ground: color, where: GROUND_NAMES[ground.from], ratio: contrastRatio(composite(ink, ground.color), ground.color) });
    const size = options.size ?? pxOf(node.style['font-size']) ?? 0;
    const weight = options.weight ?? Number(node.style['font-weight'] ?? 400);
    if (options.kind === 'text' && size < 32 && !(size >= 24 && weight >= 700)) need = 4.5;
  }
  const [worst, ...rest] = [...checks.values()].sort((a, b) => a.ratio - b.ratio);
  if (!worst) return null;
  const under = toRgba(worst.ground) ?? WHITE;
  const text = composite(ink, under);
  return { target: need, text: rgbaToHex(text), checks: [worst, ...rest], fix: worst.ratio >= need || rest.length > 0 ? null : readableShade(text, under, need) };
}

/** {@link contrastFor}, read again once the stage has drawn an edit. `subject` null reads nothing. */
export function useContrast(target: Target, subject: ContrastSubject | null): ContrastInfo | null {
  const [info, setInfo] = useState<ContrastInfo | null>(null);
  const { slide } = target;
  const key = JSON.stringify([target.paths, subject]);
  useLayoutEffect(() => {
    const read = (): void => {
      const next = subject && contrastFor(target, subject);
      setInfo((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    read();
    // Fonts and fitted text settle after the first frame.
    const timer = window.setTimeout(read, 250);
    return () => window.clearTimeout(timer);
    // `target` and `subject` are keyed by `slide` and `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slide, key]);
  return info;
}

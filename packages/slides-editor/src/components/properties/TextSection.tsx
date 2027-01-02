/**
 * The Text section of the properties panel, from the top: Text style, Font, Weight, Size, Spacing (line height and letter
 * spacing), Color (a color, gradient or picture, with its contrast), then
 * the optional Emphasis, List and Case rows its "+" adds, Align (across, and
 * up and down in a box with a height), and Resize (what happens when the text
 * outgrows its box).
 *
 * Inherited values are shown as they render (read off the stage), so an
 * unset field still says what is in effect; a row's reset button clears the
 * element's own value.
 */

import { uiFormat, uiText } from '../../i18n/locale.ts';
import {
  AlignCenter,
  AlignCenterHorizontal,
  AlignEndHorizontal,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlignStartHorizontal,
  ChevronDown,
  Plus,
  Strikethrough,
  Underline,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  FONT_SIZE_RANGE,
  formatBackground,
  isTextual,
  nodeAt,
  samePath,
  parseBackground,
  changeList, clearUnderline, nodeHasMark, textSubject, updateNodeAt,
  type Background,
  type FitMode,
  type SlideNode,
} from '@openartifactsai/slides-core';
import { ChromeMenu, ChromeMenuItem } from '@openartifactsai/editor-kit/react';
import { useDeck } from '../../state/deck.ts';
import { useView } from '../../state/view.ts';
import { currentSlide, updateNodes } from '../../services/commands.ts';
import {
  parseVariantKey,
  variantChoices,
  variantKey,
  variantLabel,
  type FontVariant,
} from '../../lib/fonts.ts';
import { FontMenu, putOnText } from '../FontMenu.tsx';
import { ColorRow, useColorGroups } from './ColorField.tsx';
import { fillKindOf, fillKindOptions, fillPreview, ImageFillEditor, startGradient, useShownFill, type FillKind } from './Fills.tsx';
import { GradientEditor } from './GradientEditor.tsx';
import { LetterSpacingIcon, LineHeightIcon, TypeScaleIcon } from './icons.tsx';
import { IconButton, NumberInput, Row, Section, Segmented, SelectInput, type Option } from './kit.tsx';
import { familyShown, useResolvedText, type ResolvedText } from './resolve.ts';
import { canSitLower, fitChoices, placeDown, runDown, sideNames, type PlaceDown } from '../../lib/text-controls.ts';
import { sizeChoices, type KeyedAlign } from '../../lib/text-keys.ts';
import { textTargets } from '../../lib/text-targets.ts';
import { changeTarget, commitCss, patchTarget, pxOf, sharedStyle, useContrast, useTextStyleMenu, type Target } from './shared.tsx';

/** The icons of the sides text can be aligned to; `down` for text whose lines run down the slide. */
export function sideIcons(down: boolean): Record<KeyedAlign, LucideIcon> {
  return {
    left: down ? AlignStartHorizontal : AlignLeft,
    center: down ? AlignCenterHorizontal : AlignCenter,
    right: down ? AlignEndHorizontal : AlignRight,
    justify: AlignJustify,
  };
}

const SIDES: readonly KeyedAlign[] = ['left', 'center', 'right', 'justify'];

const CASES: Option<string>[] = [
  { value: 'none', label: uiText('None') },
  { value: 'uppercase', label: uiText('Uppercase') },
  { value: 'lowercase', label: uiText('Lowercase') },
  { value: 'capitalize', label: uiText('Capitalize') },
];

const FITS: Option<FitMode>[] = [
  { value: 'shrink', label: uiText('Shrink text to fit') },
  { value: 'none', label: uiText('Don\u2019t resize text') },
  { value: 'grow', label: uiText('Grow box to fit text') },
];

const RESIZE_TIP = uiText('What happens when the text outgrows its box: shrink the text, leave it as it is, or grow the box.');

/** Rows the "+" adds. */
type Extra = 'emphasis' | 'list' | 'case';

/** True when the node has text this section styles. */
function hasText(node: SlideNode): boolean {
  return isTextual(node) || node.kind === 'table';
}

/** Normalizes a weight value to a number. */
function weightOf(value: string | undefined): number | null {
  if (!value) return null;
  if (value === 'bold') return 700;
  if (value === 'normal') return 400;
  return /^\d{3}$/.test(value) ? Number(value) : null;
}

/** Text styling of the selected text elements, or of those in the selected containers (`inBoxes`). */
export function TextSection({ target, inBoxes = false }: { target: Target; inBoxes?: boolean }): ReactNode {
  const label = target.nodes.some((n) => n.kind === 'shape' && n.label);
  if (label) target = { ...target, nodes: target.nodes.map(textSubject) };
  const placeable = canSitLower(target.nodes);
  const isSlide = target.nodes.length === 0;
  const isParagraph = (n: SlideNode): boolean => n.kind === 'text';
  const styled = !isSlide && (inBoxes ? target.nodes.some(isParagraph) : target.nodes.every(isParagraph));
  const styleMenu = useTextStyleMenu(target);
  const resolved = useResolvedText(isSlide ? [] : target.paths);
  const selectionKey = target.paths.map((p) => p.join('.')).join('|');
  const [extras, setExtras] = useState<ReadonlySet<Extra>>(new Set());
  useEffect(() => setExtras(new Set()), [selectionKey]);
  if (!isSlide && !target.nodes.every(hasText)) return null;

  const transform = sharedStyle(target, 'text-transform');
  const decoration = sharedStyle(target, 'text-decoration');
  const align = sharedStyle(target, 'text-align');
  const down = runDown(target.nodes);
  const names = sideNames(down);
  const icons = sideIcons(down);
  const place = placeable ? placeDown(target.nodes) : null;
  const alignSet = align.mixed || Boolean(align.value) || place !== null;
  const wordsLined = !decoration.mixed && !isSlide && target.nodes.every((n) => !/line-through/.test(n.style['text-decoration'] ?? '') && nodeHasMark(n, 'u'));
  const line = decoration.mixed ? null : wordsLined ? 'underline' : /line-through/.test(decoration.value ?? '') ? 'line-through' : /underline/.test(decoration.value ?? '') ? 'underline' : null;
  const canList = !isSlide && target.nodes.every((n) => n.kind === 'text' || n.kind === 'list');
  const listKind = canList ? (target.nodes.every((n) => n.kind === 'list' && n.tag === 'ul') ? 'ul' : target.nodes.every((n) => n.kind === 'list' && n.tag === 'ol') ? 'ol' : target.nodes.every((n) => n.kind === 'text') ? 'none' : null) : null;
  const fit = fitChoices(target.nodes);

  const showEmphasis = !isSlide && (extras.has('emphasis') || decoration.mixed || line !== null);
  const showList = canList && (extras.has('list') || target.nodes.some((n) => n.kind === 'list'));
  const showCase = extras.has('case') || transform.mixed || Boolean(transform.value && transform.value !== 'none');
  const add = (extra: Extra): void => setExtras(new Set([...extras, extra]));

  const removeUnderline = (step: string): void => {
    if (isSlide) commitCss(target, 'text-decoration', '', step);
    else changeTarget(target, step, (slide) => target.paths.reduce((next, path) => updateNodeAt(next, path, clearUnderline), slide));
  };

  const n = target.nodes.length;
  const title = n > 1 && !inBoxes ? uiFormat`${n} Text` : uiText('Text');
  const menu = (
    <ChromeMenu
      align="end"
      tip={{ label: uiText('Add to Text') }}
      trigger={
        <button type="button" aria-label={uiText('Add to Text')} className="flex size-6 items-center justify-center rounded-[6px] text-chrome-secondary outline-none hover:bg-chrome-hover hover:text-chrome-fg focus-visible:ring-2 focus-visible:ring-chrome-accent">
          <Plus className="size-4" strokeWidth={1.5} />
        </button>
      }
    >
      {!isSlide ? (
        <ChromeMenuItem disabled={showEmphasis} onSelect={() => add('emphasis')}>
          {uiText('Emphasis')}
        </ChromeMenuItem>
      ) : null}
      {canList ? (
        <ChromeMenuItem disabled={showList} onSelect={() => add('list')}>
          {uiText('List')}
        </ChromeMenuItem>
      ) : null}
      <ChromeMenuItem disabled={showCase} onSelect={() => add('case')}>
        {uiText('Case')}
      </ChromeMenuItem>
    </ChromeMenu>
  );

  return (
    <Section title={title} actions={menu}>
      {styled ? (
        <Row label={uiText('Text style')}>
          <SelectInput
            aria-label={uiText('Text style')}
            icon={<TypeScaleIcon />}
            value={styleMenu.value}
            placeholder={styleMenu.mixed ? uiText('Mixed') : uiText('Custom')}
            options={styleMenu.options.map((o) => ({ value: o.value, label: o.label, hint: o.hint, group: o.group, style: o.style }))}
            valueStyle={{}}
            onChange={styleMenu.apply}
          />
        </Row>
      ) : null}
      <FontRow target={target} resolved={resolved} isSlide={isSlide} />
      <WeightRow target={target} resolved={resolved} />
      <SizeRow target={target} resolved={resolved} />
      <SpacingRow target={target} resolved={resolved} />
      <TextColorRow target={target} resolved={resolved} />
      {showEmphasis ? (
        <Row label={uiText('Emphasis')} onReset={line === 'underline' ? () => removeUnderline(uiText('Emphasis')) : line ? () => commitCss(target, 'text-decoration', '', uiText('Emphasis')) : undefined}>
          <IconButton label={uiText('Underline')} icon={<Underline />} active={line === 'underline'} onClick={() => (line === 'underline' ? removeUnderline(uiText('Underline')) : commitCss(target, 'text-decoration', 'underline', uiText('Underline')))} />
          <IconButton label={uiText('Strikethrough')} icon={<Strikethrough />} active={line === 'line-through'} onClick={() => commitCss(target, 'text-decoration', line === 'line-through' ? '' : 'line-through', uiText('Strikethrough'))} />
        </Row>
      ) : null}
      {showList ? (
        <Row label={uiText('List')}>
          <Segmented<'none' | 'ul' | 'ol'>
            aria-label={uiText('List')}
            value={listKind}
            options={[
              { value: 'none', label: uiText('None') },
              { value: 'ul', label: uiText('Bulleted') },
              { value: 'ol', label: uiText('Numbered') },
            ]}
            onChange={(kind) => updateNodes(target.paths, uiText('List'), (node) => changeList(node, kind === 'none' ? null : kind, currentSlide()?.dir))}
          />
        </Row>
      ) : null}
      <Row
        label={uiText('Align')}
        onReset={alignSet ? () => patchTarget(target, uiText('Align'), { 'text-align': undefined, ...(place !== null ? { 'align-content': undefined } : {}) }) : undefined}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Segmented<KeyedAlign>
            aria-label={uiText('Text alignment')}
            value={align.mixed ? null : (SIDES.find((side) => side === align.value) ?? null)}
            options={SIDES.map((value) => {
              const Icon = icons[value];
              return { value, title: names[value], label: <Icon className="size-4" strokeWidth={1.5} /> };
            })}
            onChange={(value) => commitCss(target, 'text-align', value, uiText('Align'))}
          />
          {placeable ? (
            <Segmented<PlaceDown>
              aria-label={uiText('Vertical alignment')}
              value={place === 'mixed' ? null : place}
              options={[
                { value: 'start', title: uiText('Top'), label: <AlignStartHorizontal className="size-4" strokeWidth={1.5} /> },
                { value: 'center', title: uiText('Middle'), label: <AlignCenterHorizontal className="size-4" strokeWidth={1.5} /> },
                { value: 'end', title: uiText('Bottom'), label: <AlignEndHorizontal className="size-4" strokeWidth={1.5} /> },
              ]}
              onChange={(value) => commitCss(target, 'align-content', value, uiText('Vertical alignment'))}
            />
          ) : null}
        </div>
      </Row>
      {showCase ? (
        <Row label={uiText('Case')} onReset={transform.value && !transform.mixed ? () => commitCss(target, 'text-transform', '', uiText('Text case')) : undefined}>
          <SelectInput
            aria-label={uiText('Text case')}
            value={transform.mixed ? null : (transform.value ?? 'none')}
            placeholder={uiText('Mixed')}
            options={CASES}
            onChange={(value) => commitCss(target, 'text-transform', value === 'none' ? '' : value, uiText('Text case'))}
          />
        </Row>
      ) : null}
      {!isSlide && !inBoxes ? (
        <Row label={uiText('Resize')} tip={RESIZE_TIP}>
          <SelectInput<FitMode>
            aria-label={uiText('Resize')}
            title={RESIZE_TIP}
            value={fit.value}
            placeholder={uiText('Mixed')}
            options={FITS.filter(({ value }) => fit.modes.includes(value))}
            onChange={(mode) =>
              updateNodes(target.paths, uiText('Resize'), (node) => {
                const { fit: _old, ...rest } = node;
                return (mode === 'shrink' ? rest : { ...rest, fit: mode }) as SlideNode;
              })
            }
          />
        </Row>
      ) : null}
    </Section>
  );
}

/* -------------------------------------------------------------------------- */
/* Font                                                                        */
/* -------------------------------------------------------------------------- */

/** The Font row: the menu every text's font is chosen from. */
export function FontRow({ target, resolved, isSlide }: { target: Target; resolved: ResolvedText | null; isSlide: boolean }): ReactNode {
  const shared = sharedStyle(target, 'font-family');
  const base = isSlide ? uiText('System font') : uiText('Style default');
  return (
    <Row label={uiText('Font')} onReset={shared.value && !shared.mixed ? () => commitCss(target, 'font-family', '', uiText('Font')) : undefined}>
      <FontMenu
        stack={shared.mixed ? null : (shared.value ?? null)}
        mixed={shared.mixed}
        inherited={resolved ? familyShown(resolved.family) : base}
        base={base}
        name={(font) => uiFormat`Font: ${font}`}
        target={() => putOnText({ paths: target.paths, slideIds: isSlide ? (target.slides?.map(({ id }) => id) ?? [target.slide.id]) : undefined })}
      />
    </Row>
  );
}

/** The Weight row: the family's weights and italics. */
export function WeightRow({ target, resolved }: { target: Target; resolved: ResolvedText | null }): ReactNode {
  const family = sharedStyle(target, 'font-family');
  const weight = sharedStyle(target, 'font-weight');
  const style = sharedStyle(target, 'font-style');
  const mixed = weight.mixed || style.mixed;
  const set = weight.value !== undefined || style.value !== undefined;
  const effective: FontVariant | null = resolved ? { weight: resolved.weight, italic: resolved.italic } : null;
  const own: FontVariant | null = set ? { weight: weightOf(weight.value) ?? effective?.weight ?? 400, italic: style.value === 'italic' } : null;
  const faces = useDeck((state) => state.index.faces);
  const options = variantChoices((family.mixed ? null : family.value) ?? resolved?.family ?? null, own ?? effective, faces).map((v) => ({ value: variantKey(v), label: variantLabel(v) }));
  return (
    <Row label={uiText('Weight')} onReset={set && !mixed ? () => patchTarget(target, uiText('Font weight'), { 'font-weight': undefined, 'font-style': undefined }) : undefined}>
      <SelectInput
        aria-label={uiText('Weight')}
        value={mixed || !own ? null : variantKey(own)}
        placeholder={mixed ? uiText('Mixed') : effective ? variantLabel(effective) : uiText('Regular')}
        inherited={!mixed}
        options={options}
        onChange={(key) => {
          const v = parseVariantKey(key);
          if (v) patchTarget(target, uiText('Font weight'), { 'font-weight': String(v.weight), 'font-style': v.italic ? 'italic' : undefined });
        }}
      />
    </Row>
  );
}

/** The Size row: a size in px, or none for the style's own. `put` sets it, on the whole target unless it is given. */
export function SizeRow({
  target,
  resolved,
  put = (px) => void commitCss(target, 'font-size', px === null ? '' : `${px}px`, uiText('Font size')),
}: {
  target: Target;
  resolved: ResolvedText | null;
  put?: (px: number | null) => void;
}): ReactNode {
  const size = sharedStyle(target, 'font-size');
  const shownSize = size.mixed ? null : (pxOf(size.value) ?? resolved?.size ?? null);
  return (
    <Row label={uiText('Size')} onReset={size.value && !size.mixed ? () => commitCss(target, 'font-size', '', uiText('Font size')) : undefined}>
      <NumberInput
        aria-label={uiText('Font size')}
        value={size.mixed ? null : pxOf(size.value)}
        unit="px"
        min={FONT_SIZE_RANGE.min}
        max={1000}
        placeholder={size.mixed ? uiText('Mixed') : resolved ? String(resolved.size) : uiText('Auto')}
        inherited={!size.mixed}
        onCommit={put}
      />
      <ChromeMenu
        tip={{ label: uiText('Common sizes') }}
        trigger={
          <button type="button" tabIndex={-1} aria-label={uiText('Common sizes')} className="flex h-7 w-5 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-chrome-hover">
            <ChevronDown className="size-4" strokeWidth={1.5} />
          </button>
        }
      >
        {sizeChoices([shownSize ?? undefined]).map((n) => (
          <ChromeMenuItem key={n} checked={n === shownSize} onSelect={() => n !== shownSize && put(n)}>
            <span className="tabular-nums">{new Intl.NumberFormat().format(n)}</span>
          </ChromeMenuItem>
        ))}
      </ChromeMenu>
    </Row>
  );
}

/** The Spacing row: line height as a multiple of the size, and letter spacing in px. */
export function SpacingRow({ target, resolved }: { target: Target; resolved: ResolvedText | null }): ReactNode {
  const lineHeight = sharedStyle(target, 'line-height');
  const spacing = sharedStyle(target, 'letter-spacing');
  const spacingSet = Boolean(lineHeight.value || spacing.value);
  const letterValue = spacing.mixed || !spacing.value ? null : spacing.value.endsWith('em') ? Math.round(Number.parseFloat(spacing.value) * (resolved?.size ?? 16) * 10) / 10 : pxOf(spacing.value);
  return (
    <Row
      label={uiText('Spacing')}
      tip={uiText('Line height \u00b7 Letter spacing')}
      resetLabel={uiText('Reset Spacing')}
      onReset={spacingSet ? () => patchTarget(target, uiText('Spacing'), { 'line-height': undefined, 'letter-spacing': undefined }) : undefined}
    >
      <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
        <NumberInput
          aria-label={uiText('Line height')}
          title={uiText('Line height')}
          label={<LineHeightIcon />}
          value={lineHeight.mixed || !lineHeight.value ? null : Number.parseFloat(lineHeight.value)}
          step={0.05}
          min={0.5}
          max={4}
          steppers={false}
          placeholder={lineHeight.mixed ? uiText('Mixed') : resolved?.lineHeight != null ? String(resolved.lineHeight) : uiText('Auto')}
          inherited={!lineHeight.mixed}
          onCommit={(v) => commitCss(target, 'line-height', v === null ? '' : String(v), uiText('Line height'))}
        />
        <NumberInput
          aria-label={uiText('Letter spacing')}
          title={uiText('Letter spacing (px)')}
          unit="px"
          label={<LetterSpacingIcon />}
          value={letterValue}
          step={0.5}
          min={-24}
          max={32}
          steppers={false}
          placeholder={spacing.mixed ? uiText('Mixed') : String(resolved?.letterSpacing ?? 0)}
          inherited={!spacing.mixed}
          onCommit={(v) => commitCss(target, 'letter-spacing', v === null || v === 0 ? '' : `${v}px`, uiText('Letter spacing'))}
        />
      </div>
    </Row>
  );
}

/* -------------------------------------------------------------------------- */
/* Color                                                                       */
/* -------------------------------------------------------------------------- */

/** Clipping that paints the background through the glyphs. */
const CLIP_ON = { 'background-clip': 'text', '-webkit-text-fill-color': 'transparent' } as const;
const CLIP_OFF = { background: undefined, 'background-clip': undefined, '-webkit-text-fill-color': undefined } as const;

const CHECKER = 'repeating-conic-gradient(#ddd 0 25%, #fff 0 50%) 0 0 / 8px 8px';

/** The text Color row: a color (with contrast), or a gradient or picture painted through the letters. */
function TextColorRow({ target, resolved }: { target: Target; resolved: ResolvedText | null }): ReactNode {
  const groups = useColorGroups();
  const color = sharedStyle(target, 'color');
  const bg = sharedStyle(target, 'background');
  const clip = sharedStyle(target, 'background-clip');
  const canFill = target.nodes.length > 0 && target.nodes.every((n) => isTextual(n));
  const clipped = !clip.mixed && clip.value === 'text';
  const parsed = clipped && !bg.mixed && bg.value ? parseBackground(bg.value) : null;
  const background: Background | null = parsed?.ok ? parsed.value : null;
  const stored: FillKind = clipped ? fillKindOf(background) : 'color';
  const [pending, setPending] = useState<FillKind | null>(null);
  const stillHere = (): boolean => {
    const { current, selection } = useView.getState();
    const entry = current === target.slide.id ? useDeck.getState().slides[current] : undefined;
    if (!entry || entry.held || entry.conflict) return false;
    const { paths } = textTargets(entry.slide, selection);
    return paths.length === target.paths.length && target.paths.every((path) =>
      paths.some((found) => samePath(found, path)) && nodeAt(entry.slide, path) === nodeAt(target.slide, path),
    );
  };
  const kind = pending ?? stored;
  const shown = useShownFill(background, target.slide);
  useEffect(() => setPending(null), [stored]);

  const setFill = (next: Background, label: string, coalesce?: string): void => {
    patchTarget(target, label, { background: formatBackground(next), ...CLIP_ON }, coalesce);
  };
  const setKind = (next: FillKind): void => {
    if (next === 'color') {
      setPending(null);
      if (clipped) patchTarget(target, uiText('Text fill'), CLIP_OFF);
    } else if (next === 'gradient') {
      setPending(null);
      setFill({ gradient: background?.gradient ?? startGradient(color.value ?? resolved?.color) }, uiText('Gradient text'));
    } else setPending('image');
  };
  const content =
    kind === 'gradient' && background?.gradient ? (
      <GradientEditor gradient={background.gradient} onChange={(gradient) => setFill({ gradient }, uiText('Text gradient'), 'text-gradient')} />
    ) : kind === 'image' ? (
      <ImageFillEditor slide={target.slide} stillHere={stillHere} image={background?.image ?? null} onImage={(image) => setFill({ image }, uiText('Picture text'))} />
    ) : null;
  const preview = kind === 'color' ? null : (fillPreview(shown) ?? { swatch: CHECKER, label: kind === 'image' ? uiText('Image') : uiText('Linear') });
  const value = color.mixed ? null : (color.value ?? null);
  const contrast = useContrast(
    target,
    kind === 'color' && !color.mixed ? { kind: 'text', color: value ?? resolved?.color ?? null, ...(resolved ? { size: resolved.size, weight: resolved.weight } : {}) } : null,
  );

  return (
    <ColorRow
      label={uiText('Color')}
      aria-label={uiText('Text color')}
      value={value}
      mixed={color.mixed}
      effective={resolved?.color ?? null}
      emptyLabel={uiText('Theme default')}
      groups={groups}
      preview={preview}
      contrast={contrast}
      onReset={clipped ? () => setKind('color') : value ? () => commitCss(target, 'color', '', uiText('Text color')) : undefined}
      onCommit={(next) => {
        setPending(null);
        patchTarget(target, uiText('Text color'), { color: next ?? undefined, ...(clipped ? CLIP_OFF : {}) }, 'text-color');
      }}
      {...(canFill ? { kinds: { value: kind, options: fillKindOptions(['color', 'gradient', 'image']), onChange: (v: string) => setKind(v as FillKind), content } } : {})}
    />
  );
}

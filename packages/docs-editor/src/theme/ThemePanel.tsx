/**
 * Theme panel: 10 built-in themes, saved custom themes (with "Use for new Docs"), page background & palette colors,
 * and per-style typography controls with "Update {style} to match" and reset actions.
 */
import {
  BUILT_IN_THEMES,
  type BuiltInTheme,
  DEVICE_FONT_KEYS,
  type DocFont,
  type DocTheme,
  PAGE_BACKGROUNDS,
  type ThemeColorKey,
  type ThemeStyleKey,
  type ThemeStyleSpec,
  type ThemeWeight,
  WEB_FONTS,
  exportMarkColors,
  resolveDocTheme,
} from '@openartifactsai/docs-core';
import { Button, cn, isComposingKey } from '@openartifactsai/ui';
import { uiFormat, uiText } from '@openartifactsai/ui/language';
import { Check, Plus, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useDisplay } from '../app/store.ts';
import { currentView } from '../editor/format.ts';
import { fontCss } from '../editor/schema.ts';
import { useHeldReason } from '../offline/held.ts';
import { fontName } from '../page/font-lists.ts';
import { ensureWebFontLoaded } from '../page/web-fonts.ts';
import {
  MAX_CUSTOM_THEMES,
  applyDocTheme,
  deleteCustomTheme,
  saveCustomTheme,
  setDefaultNewDocTheme,
  themeName,
  updateCustomTheme,
  useDarkMode,
  useThemeUi,
} from './store.ts';

type ThemeSection = 'presets' | 'colors' | 'styles';

const COLOR_ROWS: ReadonlyArray<{ key: ThemeColorKey; label: string }> = [
  { key: 'text', label: uiText('Text') },
  { key: 'muted', label: uiText('Muted text') },
  { key: 'accent', label: uiText('Accent') },
  { key: 'header', label: uiText('Table header') },
  { key: 'lines', label: uiText('Lines') },
  { key: 'surface', label: uiText('Surface') },
];

/** What is said once a colour of the theme is set. */
const COLOR_SAID: Record<ThemeColorKey, () => string> = {
  text: () => uiText('Theme text color updated'),
  muted: () => uiText('Theme muted color updated'),
  accent: () => uiText('Theme accent color updated'),
  header: () => uiText('Theme header color updated'),
  lines: () => uiText('Theme lines color updated'),
  background: () => uiText('Theme background color updated'),
  surface: () => uiText('Theme surface color updated'),
};

/** The page backgrounds' names, by id. */
const BACKGROUND_NAMES: Record<string, () => string> = {
  white: () => uiText('White'),
  ivory: () => uiText('Ivory'),
  sand: () => uiText('Sand'),
  blush: () => uiText('Blush'),
  lilac: () => uiText('Lilac'),
  mist: () => uiText('Mist'),
  sage: () => uiText('Sage'),
};

/** A web font's category, as the font list writes it after the name. */
const CATEGORY_WORDS: Record<(typeof WEB_FONTS)[number]['category'], () => string> = {
  serif: () => uiText('serif'),
  sans: () => uiText('sans'),
  display: () => uiText('display'),
  handwriting: () => uiText('handwriting'),
  mono: () => uiText('mono'),
};

const STYLE_LABELS: Record<ThemeStyleKey, string> = {
  title: uiText('Title'),
  subtitle: uiText('Subtitle'),
  h1: uiText('Heading 1'),
  h2: uiText('Heading 2'),
  h3: uiText('Heading 3'),
  h4: uiText('Heading 4'),
  h5: uiText('Heading 5'),
  h6: uiText('Heading 6'),
  body: uiText('Body'),
  quote: uiText('Quote'),
  caption: uiText('Caption'),
  code: uiText('Code'),
};

const WEIGHT_OPTIONS: ReadonlyArray<{ value: ThemeWeight; label: string }> = [
  { value: 400, label: uiText('Regular') },
  { value: 500, label: uiText('Medium') },
  { value: 600, label: uiText('Semibold') },
  { value: 700, label: uiText('Bold') },
];

const FONT_OPTIONS: ReadonlyArray<{ value: DocFont; label: string }> = [
  { value: 'serif', label: uiText('Serif (Default)') },
  { value: 'sans', label: uiText('Sans (Default)') },
  { value: 'mono', label: uiText('Mono (Default)') },
  ...DEVICE_FONT_KEYS.map(key => ({ value: key as DocFont, label: fontName(key) })),
  ...WEB_FONTS.map(font => ({ value: font.slug as DocFont, label: uiFormat`${font.name} (${CATEGORY_WORDS[font.category]()})` })),
];

function StyleNumber({ label, value, min, max, step, onCommit }: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (value: number) => void;
}): ReactNode {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      aria-label={label}
      value={draft ?? value}
      min={min}
      max={max}
      step={step}
      onChange={event => setDraft(event.currentTarget.value)}
      onKeyDown={event => {
        if (isComposingKey(event.nativeEvent) || (event.key !== 'Escape' && event.key !== 'Enter')) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape') event.currentTarget.value = String(value);
        event.currentTarget.blur();
      }}
      onBlur={event => {
        const next = event.currentTarget.valueAsNumber;
        setDraft(null);
        if (next !== value && next >= min && next <= max) onCommit(next);
      }}
      className="h-7 min-w-0 rounded-[6px] border border-chrome-line bg-chrome-field px-2 text-[12px] text-chrome-fg"
    />
  );
}

export function ThemePanel(): ReactNode {
  const display = useDisplay();
  const dark = useDarkMode();
  const held = useHeldReason();
  const heldId = useId();
  /** On what changes the doc's theme: its presses are answered with a note while the server is out of reach. */
  const waits = held ? { 'aria-disabled': true, 'aria-describedby': heldId } : {};
  const customThemes = useThemeUi(state => state.customThemes);
  const defaultThemeId = useThemeUi(state => state.defaultThemeId);
  const [section, setSection] = useState<ThemeSection>('presets');
  const [savingName, setSavingName] = useState('');
  const [showSave, setShowSave] = useState(false);
  const [activeStyle, setActiveStyle] = useState<ThemeStyleKey>('h1');
  const [showMoreStyles, setShowMoreStyles] = useState(false);

  const rawTheme = display.theme;
  const resolved = resolveDocTheme(rawTheme, dark);
  const savedTheme = customThemes.find(item => item.id === resolved.id);
  const preset = BUILT_IN_THEMES.find(item => item.id === resolved.id);
  const edited = savedTheme
    ? JSON.stringify(savedTheme) !== JSON.stringify(rawTheme)
    : !!(rawTheme?.colors || rawTheme?.dark || rawTheme?.styles);

  const pickBuiltIn = (preset: BuiltInTheme) => {
    if (preset.id === 'original') {
      void applyDocTheme(null, uiFormat`Theme changed to ${themeName(preset)}`);
      return;
    }
    ensureWebFontLoaded(preset.headingFont);
    ensureWebFontLoaded(preset.textFont);
    void applyDocTheme({ id: preset.id, name: preset.name }, uiFormat`Theme changed to ${themeName(preset)}`);
  };

  const updateColor = (key: ThemeColorKey, value: string) => {
    const base: DocTheme = rawTheme ? { ...rawTheme } : { id: resolved.id, name: resolved.name };
    const slot = dark ? 'dark' : 'colors';
    void applyDocTheme({ ...base, [slot]: { ...(base[slot] ?? {}), [key]: value } }, COLOR_SAID[key]());
  };

  const updateStyle = (key: ThemeStyleKey, patch: Partial<ThemeStyleSpec>) => {
    if (patch.font) ensureWebFontLoaded(patch.font);
    const base: DocTheme = rawTheme ? { ...rawTheme } : { id: resolved.id, name: resolved.name };
    const nextSpec: ThemeStyleSpec = { ...(base.styles?.[key] ?? {}), ...patch };
    void applyDocTheme({ ...base, styles: { ...(base.styles ?? {}), [key]: nextSpec } }, uiFormat`${STYLE_LABELS[key]} style updated`);
  };

  const resetStyle = (key: ThemeStyleKey) => {
    if (!rawTheme?.styles?.[key]) return;
    const rest = { ...rawTheme.styles };
    delete rest[key];
    void applyDocTheme({ ...rawTheme, styles: Object.keys(rest).length ? rest : undefined }, uiFormat`Reset to ${STYLE_LABELS[key]}`);
  };

  const updateStyleToMatchSelection = (key: ThemeStyleKey) => {
    const view = currentView();
    if (!view) return;
    const { $from } = view.state.selection;
    const marks = view.state.storedMarks ?? $from.marks();
    const patch: Partial<ThemeStyleSpec> = {};
    for (const mark of marks) {
      if (mark.type.name === 'bold') patch.weight = 700;
      if (mark.type.name === 'italic') patch.italic = true;
      if (mark.type.name === 'textColor') {
        const ink = exportMarkColors({ textColor: mark.attrs.color }, false, rawTheme).color;
        if (ink) patch.color = `#${ink}`;
      }
      if (mark.type.name === 'fontFamily' && typeof mark.attrs.font === 'string') patch.font = mark.attrs.font;
      if (mark.type.name === 'fontSize' && typeof mark.attrs.size === 'string') {
        const pt = Number(mark.attrs.size);
        if (Number.isFinite(pt)) patch.size = Math.round(pt * 1.333 * 10) / 10;
      }
    }
    if (typeof $from.parent.attrs.lineSpacing === 'number') {
      patch.line = Math.round(($from.parent.attrs.lineSpacing / 100) * 100) / 100;
    }
    const size = patch.size ?? resolved.styles[key]?.size ?? 16;
    const { spaceBefore, spaceAfter } = $from.parent.attrs;
    if (typeof spaceBefore === 'number') patch.before = spaceBefore * 4 / (size * 3);
    if (typeof spaceAfter === 'number') patch.after = spaceAfter * 4 / (size * 3);
    if (!Object.keys(patch).length) return;
    updateStyle(key, patch);
  };

  const resetColors = () => {
    if (!rawTheme) return;
    const { colors: _c, dark: _d, ...rest } = rawTheme;
    void applyDocTheme(rest.id === 'original' && !rest.styles ? null : rest, uiText('Theme colors reset'));
  };

  const handleSaveCustom = () => {
    const saved = saveCustomTheme(savingName || uiFormat`${themeName(resolved)} copy`, rawTheme ?? { id: resolved.id });
    if (saved) {
      void applyDocTheme(saved);
      setSavingName('');
      setShowSave(false);
    }
  };

  const primaryStyles: ThemeStyleKey[] = ['h1', 'h2', 'h3', 'body'];
  const extraStyles: ThemeStyleKey[] = ['title', 'subtitle', 'h4', 'h5', 'h6', 'quote', 'caption', 'code'];
  const currentSpec = resolved.styles[activeStyle] ?? {};

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3 text-[13px]" data-testid="doc-theme-panel">
      <div className="flex gap-1 rounded-[10px] bg-chrome-hover p-0.5" role="tablist" aria-label={uiText('Theme sections')}>
        {([
          ['presets', uiText('Themes')],
          ['colors', uiText('Colors')],
          ['styles', uiText('Typography')],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={section === key}
            onClick={() => setSection(key)}
            className={cn(
              'flex-1 rounded-[8px] px-2 py-1 text-[12px] font-medium transition-colors',
              section === key ? 'bg-chrome text-chrome-fg shadow-xs' : 'text-chrome-muted hover:text-chrome-fg',
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {section === 'presets' ? (
        <>
          <div className={cn('grid grid-cols-2 gap-2', held && 'opacity-50')} role="radiogroup" aria-label={uiText('Built-in themes')} {...waits}>
            {BUILT_IN_THEMES.map(preset => {
              const selected = resolved.id === preset.id;
              const palette = dark ? preset.dark : preset.colors;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`theme-card-${preset.id}`}
                  onClick={() => pickBuiltIn(preset)}
                  className={cn(
                    'group relative flex flex-col gap-1.5 rounded-[10px] border p-2.5 text-left transition-all',
                    selected ? 'border-chrome-accent ring-1 ring-chrome-accent' : 'border-chrome-line hover:border-chrome-muted',
                  )}
                  style={{ background: palette.background, color: palette.text }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[14px] font-semibold leading-tight" style={{ fontFamily: fontCss(preset.headingFont) }}>
                      Aa
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="size-2.5 rounded-full ring-1 ring-black/10" style={{ background: palette.accent }} />
                      <span className="size-2.5 rounded-full ring-1 ring-black/10" style={{ background: palette.header }} />
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-[12px] font-medium">{themeName(preset)}</span>
                    {selected ? <Check className="size-3.5 shrink-0" style={{ color: palette.accent }} /> : null}
                  </div>
                </button>
              );
            })}
          </div>

          {!savedTheme && !preset ? (
            <span className="text-xs text-chrome-muted">{uiFormat`${themeName(resolved)} \u00b7 Not in your themes`}</span>
          ) : edited ? (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-chrome-line pt-2.5">
              <span className="w-full truncate text-xs text-chrome-muted">{uiFormat`${themeName(resolved)} \u00b7 Edited in this Doc`}</span>
              <Button size="sm" variant="secondary" disabled={!!held} onClick={() => {
                if (savedTheme) void applyDocTheme(savedTheme);
                else if (preset) pickBuiltIn(preset);
              }}>
                {uiText('Undo this Doc\u2019s edits')}
              </Button>
              {savedTheme && rawTheme && (
                <Button size="sm" variant="secondary" onClick={() => updateCustomTheme(rawTheme)}>
                  {uiText('Update from this Doc')}
                </Button>
              )}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-chrome-line pt-2.5">
            <label className="flex cursor-pointer items-center gap-2 text-[12px] text-chrome-fg">
              <input
                type="checkbox"
                disabled={!savedTheme && !preset}
                checked={defaultThemeId === resolved.id}
                onChange={event => setDefaultNewDocTheme(event.target.checked ? resolved.id : null)}
                className="size-3.5 accent-[var(--doc-accent)]"
              />
              {uiText('Use for new Docs')}
            </label>
            {held ? null : (
              <Button size="sm" variant="secondary" disabled={customThemes.length >= MAX_CUSTOM_THEMES} onClick={() => setShowSave(value => !value)}>
                <Plus className="size-3.5" />
                {uiText('Save as new theme')}
              </Button>
            )}
          </div>

          {showSave && !held ? (
            <div className="flex gap-1.5 rounded-[10px] border border-chrome-line bg-chrome-hover/40 p-2">
              <input
                type="text"
                value={savingName}
                maxLength={80}
                placeholder={uiText('Theme name')}
                aria-label={uiText('Theme name')}
                onChange={event => setSavingName(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !isComposingKey(event.nativeEvent)) handleSaveCustom();
                }}
                className="h-7 min-w-0 flex-1 rounded-[6px] bg-chrome-field px-2 text-[12px] text-chrome-fg outline-none ring-1 ring-chrome-line focus:ring-2 focus:ring-chrome-ring"
              />
              <Button size="sm" variant="primary" onClick={handleSaveCustom}>
                {uiText('Save')}
              </Button>
            </div>
          ) : null}

          {customThemes.length > 0 ? (
            <div className="flex flex-col gap-1.5 border-t border-chrome-line pt-2.5">
              <div className="text-[11px] font-medium uppercase tracking-wide text-chrome-muted">{uiText('Your themes')}</div>
              {customThemes.map(item => {
                const selected = resolved.id === item.id;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      'flex items-center justify-between gap-2 rounded-[8px] border px-2.5 py-1.5',
                      selected ? 'border-chrome-accent bg-chrome-pressed/40' : 'border-chrome-line',
                    )}
                  >
                    <button
                      type="button"
                      {...waits}
                      className="min-w-0 flex-1 truncate text-left text-[12px] font-medium text-chrome-fg aria-disabled:opacity-50"
                      onClick={() => void applyDocTheme(item, uiFormat`Theme changed to ${themeName(item)}`)}
                    >
                      {item.name}
                    </button>
                    <button
                      type="button"
                      aria-label={uiFormat`Delete ${item.name}`}
                      onClick={() => deleteCustomTheme(item.id)}
                      className="rounded p-1 text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </>
      ) : null}

      {section === 'colors' ? (
        <div className={cn('flex flex-col gap-3', held && 'opacity-50')} role="group" aria-label={uiText('Colors')} {...waits}>
          <div>
            <div className="mb-1.5 text-[12px] font-medium text-chrome-fg">{uiText('Page background')}</div>
            <div className="grid grid-cols-4 gap-1.5">
              {PAGE_BACKGROUNDS.map(preset => {
                const swatch = dark ? preset.dark : preset.light;
                const active = resolved.colors.background.toLowerCase() === swatch.toLowerCase();
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => updateColor('background', swatch)}
                    className={cn(
                      'flex items-center gap-1.5 rounded-[8px] border px-2 py-1 text-[11px]',
                      active ? 'border-chrome-accent font-medium text-chrome-fg' : 'border-chrome-line text-chrome-muted hover:text-chrome-fg',
                    )}
                  >
                    <span className="size-3.5 shrink-0 rounded-full border border-black/15" style={{ background: swatch }} />
                    <span className="truncate">{BACKGROUND_NAMES[preset.id]?.() ?? preset.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2 border-t border-chrome-line pt-2.5">
            {COLOR_ROWS.map(row => (
              <label key={row.key} className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-chrome-fg">{row.label}</span>
                <span className="flex items-center gap-2">
                  <span className="font-mono text-[11px] uppercase text-chrome-muted">{resolved.colors[row.key]}</span>
                  <input
                    type="color"
                    aria-label={row.label}
                    value={resolved.colors[row.key]}
                    onChange={event => updateColor(row.key, event.target.value)}
                    className="size-6 cursor-pointer rounded border border-chrome-line bg-transparent p-0"
                  />
                </span>
              </label>
            ))}
          </div>

          <Button size="sm" variant="secondary" onClick={resetColors} className="self-start">
            <RotateCcw className="size-3.5" />
            {uiText('Reset colors')}
          </Button>
        </div>
      ) : null}

      {section === 'styles' ? (
        <div className={cn('flex flex-col gap-3', held && 'opacity-50')} role="group" aria-label={uiText('Typography')} {...waits}>
          <div className="flex flex-wrap gap-1">
            {primaryStyles.map(key => (
              <button
                key={key}
                type="button"
                aria-pressed={activeStyle === key}
                onClick={() => setActiveStyle(key)}
                className={cn(
                  'rounded-[8px] px-2.5 py-1 text-[12px] font-medium',
                  activeStyle === key ? 'bg-chrome-pressed text-chrome-pressed-fg' : 'bg-chrome-hover/60 text-chrome-muted hover:text-chrome-fg',
                )}
              >
                {STYLE_LABELS[key]}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setShowMoreStyles(value => !value)}
              className="rounded-[8px] px-2 py-1 text-[12px] text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg"
            >
              {showMoreStyles ? uiText('Fewer styles') : uiText('More styles')}
            </button>
          </div>

          {showMoreStyles ? (
            <div className="flex flex-wrap gap-1">
              {extraStyles.map(key => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={activeStyle === key}
                  onClick={() => setActiveStyle(key)}
                  className={cn(
                    'rounded-[8px] px-2 py-1 text-[11px] font-medium',
                    activeStyle === key ? 'bg-chrome-pressed text-chrome-pressed-fg' : 'bg-chrome-hover/50 text-chrome-muted hover:text-chrome-fg',
                  )}
                >
                  {STYLE_LABELS[key]}
                </button>
              ))}
            </div>
          ) : null}

          <div className="flex flex-col gap-2.5 rounded-[10px] border border-chrome-line p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-chrome-fg">{STYLE_LABELS[activeStyle]}</span>
              <button
                type="button"
                onClick={() => resetStyle(activeStyle)}
                className="text-[11px] text-chrome-muted hover:text-chrome-fg"
              >
                {uiFormat`Reset to ${STYLE_LABELS[activeStyle]}`}
              </button>
            </div>

            <label className="flex flex-col gap-1 text-[12px]">
              <span className="text-chrome-muted">{uiText('Font')}</span>
              <select
                aria-label={uiFormat`${STYLE_LABELS[activeStyle]} font`}
                value={currentSpec.font ?? (activeStyle === 'code' ? 'mono' : activeStyle.startsWith('h') ? 'serif' : 'sans')}
                onChange={event => updateStyle(activeStyle, { font: event.target.value as DocFont })}
                className="h-7 rounded-[6px] border border-chrome-line bg-chrome-field px-2 text-[12px] text-chrome-fg"
              >
                {FONT_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[12px]">
                <span className="text-chrome-muted">{uiText('Weight')}</span>
                <select
                  aria-label={uiFormat`${STYLE_LABELS[activeStyle]} weight`}
                  value={currentSpec.weight ?? 400}
                  onChange={event => updateStyle(activeStyle, { weight: Number(event.target.value) as ThemeWeight })}
                  className="h-7 rounded-[6px] border border-chrome-line bg-chrome-field px-2 text-[12px] text-chrome-fg"
                >
                  {WEIGHT_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-[12px]">
                <span className="text-chrome-muted">{uiText('Size (px)')}</span>
                <StyleNumber
                  label={uiFormat`${STYLE_LABELS[activeStyle]} size`}
                  value={currentSpec.size ?? (activeStyle === 'h1' ? 32 : activeStyle === 'h2' ? 22 : activeStyle === 'h3' ? 18 : 16)}
                  min={8} max={96} step={0.5}
                  onCommit={value => updateStyle(activeStyle, { size: value })}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-[12px]">
                <span className="text-chrome-muted">{uiText('Line height')}</span>
                <StyleNumber
                  label={uiFormat`${STYLE_LABELS[activeStyle]} line height`}
                  value={currentSpec.line ?? 1.4}
                  min={0.8} max={3} step={0.05}
                  onCommit={value => updateStyle(activeStyle, { line: value })}
                />
              </label>

              <div className="flex items-end gap-1.5 pb-0.5">
                <button
                  type="button"
                  aria-pressed={currentSpec.italic === true}
                  onClick={() => updateStyle(activeStyle, { italic: !currentSpec.italic })}
                  className={cn(
                    'h-7 flex-1 rounded-[6px] border text-[12px] italic',
                    currentSpec.italic ? 'border-chrome-accent bg-chrome-pressed text-chrome-pressed-fg' : 'border-chrome-line text-chrome-fg',
                  )}
                >
                  {uiText('Italic')}
                </button>
                <button
                  type="button"
                  aria-pressed={currentSpec.caps === true}
                  onClick={() => updateStyle(activeStyle, { caps: !currentSpec.caps })}
                  className={cn(
                    'h-7 flex-1 rounded-[6px] border text-[11px] uppercase',
                    currentSpec.caps ? 'border-chrome-accent bg-chrome-pressed text-chrome-pressed-fg' : 'border-chrome-line text-chrome-fg',
                  )}
                >
                  {uiText('Caps')}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(['before', 'after', 'letterSpacing'] as const).map(field => {
                const style = STYLE_LABELS[activeStyle];
                const [heading, name] =
                  field === 'before'
                    ? [uiText('Before (em)'), uiFormat`${style} before`]
                    : field === 'after'
                      ? [uiText('After (em)'), uiFormat`${style} after`]
                      : [uiText('Letter spacing (em)'), uiFormat`${style} letter spacing`];
                const letters = field === 'letterSpacing';
                return (
                  <label key={field} className="flex min-w-0 flex-col gap-1 text-[12px]">
                    <span className="text-chrome-muted">{heading}</span>
                    <StyleNumber
                      label={name}
                      value={currentSpec[field] ?? 0}
                      min={letters ? -0.1 : 0} max={letters ? 0.4 : 6} step={letters ? 0.005 : 0.05}
                      onCommit={value => updateStyle(activeStyle, { [field]: value })}
                    />
                  </label>
                );
              })}
              <label className="flex min-w-0 flex-col gap-1 text-[12px]">
                <span className="text-chrome-muted">{uiText('Color')}</span>
                <input
                  type="color"
                  aria-label={uiFormat`${STYLE_LABELS[activeStyle]} color`}
                  value={currentSpec.color ?? resolved.colors.text}
                  onChange={event => updateStyle(activeStyle, { color: event.target.value })}
                  className="h-7 w-full cursor-pointer rounded border border-chrome-line bg-transparent p-0"
                />
              </label>
            </div>

            <Button size="sm" variant="secondary" onClick={() => updateStyleToMatchSelection(activeStyle)} className="mt-1">
              <Sparkles className="size-3.5" />
              {uiFormat`Update ${STYLE_LABELS[activeStyle]} to match`}
            </Button>
          </div>
        </div>
      ) : null}

      {held ? (
        <p id={heldId} role="status" className="border-t border-chrome-line pt-2.5 text-[12px] text-chrome-muted" data-testid="theme-held">
          {held}
        </p>
      ) : null}
    </div>
  );
}

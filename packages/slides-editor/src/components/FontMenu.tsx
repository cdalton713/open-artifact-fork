/**
 * The Font menu of texts and of the deck's theme: this presentation's
 * typefaces, those of its design systems and every font there is, the ones
 * installed on this computer among them. Its foot adds font files.
 */

import { ChevronDown } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { nodeAt } from '@openartifactsai/slides-core';
import { cn, SearchSelect, toast, type SearchSelectLook, type SearchSelectOption } from '@openartifactsai/ui';
import { uiText } from '../i18n/locale.ts';
import { currentOption, fontOptions, optionStack, previewStack, typedOption, type FontOption, type SystemFamilies } from '../lib/font-options.ts';
import { usedFamilies } from '../lib/font-use.ts';
import { firstFamily, loadMenuFonts } from '../lib/fonts.ts';
import { noFontMatches } from '../lib/installed-names.ts';
import { drawnGeneric } from '../lib/letterforms.ts';
import { pickedWords } from '../lib/picked-words.ts';
import { chooseFontFiles } from '../services/added-fonts.ts';
import { currentSlide } from '../services/commands.ts';
import { useDesignSystems, type InstalledSystem } from '../services/design-systems.ts';
import { keepChosenFont } from '../services/font-copies.ts';
import { fontPutter, hasFontRoom, type FontTarget, type PutFont } from '../services/font-put.ts';
import { holdFontList, isUnshared, scanInstalledFonts, showInstalledFonts, typedInstalledFamily, useInstalledFonts } from '../services/installed-fonts.ts';
import { systemFace } from '../services/theme/system-face.ts';
import { useDeck } from '../state/deck.ts';
import { useView } from '../state/view.ts';
import { FIELD } from './properties/kit.tsx';
import { activeEditor, editorSelectionRange } from './TextEditor.tsx';

export const FONT_LOOK: SearchSelectLook = {
  trigger: cn(FIELD, 'flex w-full min-w-0 cursor-default items-center gap-1.5 pl-2 pr-[5px] text-left data-[popup-open]:shadow-[inset_0_0_0_1px_var(--color-chrome-accent)]'),
  popup: 'flex max-h-[min(420px,var(--available-height))] w-64 max-w-[var(--available-width)] flex-col rounded-[14px] bg-chrome p-1.5 text-chrome-fg shadow-chrome-popup outline-none',
  search: cn(FIELD, 'mx-0.5 mb-1 mt-0.5 shrink-0 px-2 placeholder:text-chrome-muted'),
  heading: 'px-2 pb-1 pt-2 text-[11px] font-[520] text-chrome-muted',
  item: 'flex h-7 w-full cursor-default select-none items-center gap-2 rounded-[8px] pl-2 pr-2.5 text-left text-[13px] outline-none data-[highlighted]:bg-chrome-hover data-[disabled]:opacity-40',
  check: 'size-4 text-chrome-accent',
  empty: 'px-2 py-2 text-[12px] text-chrome-muted empty:hidden',
  detail: 'ml-auto shrink-0 pl-2 text-[11px] text-chrome-muted',
};

const FOOT_LINE = 'flex min-h-7 w-full cursor-default flex-col items-start justify-center rounded-[8px] px-2 py-1 text-left text-[13px] outline-none hover:bg-chrome-hover focus-visible:bg-chrome-hover';

/** What puts a font on the text elements at `paths`; on the selected words alone while one of them is typed in. */
export function putOnText(target: Omit<FontTarget, 'words'>): PutFont {
  const { textEdit } = useView.getState();
  const editor = activeEditor();
  const slide = currentSlide();
  const node = textEdit && slide ? nodeAt(slide, textEdit.path) : undefined;
  return fontPutter({ ...target, words: editor && node ? pickedWords(editor, editorSelectionRange(), node) : undefined });
}

async function showFonts(): Promise<void> {
  if (!(await showInstalledFonts())) toast.add({ title: uiText('This page isn\u2019t allowed to see your fonts. To find one, type its full name.') });
}

/** The typefaces each design system sets text in, with its own files of them. */
function familiesOfSystems(systems: readonly InstalledSystem[]): SystemFamilies[] {
  return systems.map(({ title, namespace, look, styles }) => ({
    title,
    families: [
      ...[look.heading, look.body].flatMap((family) => (family ? [{ family: family.family, face: systemFace(family, namespace) }] : [])),
      ...styles.flatMap((style) => {
        const family = firstFamily(style.declarations['font-family']);
        return family ? [{ family, face: null }] : [];
      }),
    ],
  }));
}

/** The fonts to list for text set in `stack`, looked for on this computer too while `searching`. */
export function useFontOptions(stack: string | null, base: string | null, searching = true): { options: FontOption[]; room: boolean } {
  const faces = useDeck((state) => state.index.faces);
  const slides = useDeck((state) => state.slides);
  const installedSystems = useDesignSystems((state) => state.systems);
  const { access, families, settling } = useInstalledFonts();
  const systems = useMemo(() => familiesOfSystems(installedSystems), [installedSystems]);
  // A font the deck may name without having it is worth a look for by itself.
  const looked = [...Object.values(faces).flatMap((face) => (face.installed ? [face.family] : [])), ...systems.flatMap((system) => system.families.map(({ family }) => family))].join();
  useEffect(() => {
    if (searching) void scanInstalledFonts(looked.split(','));
  }, [looked, searching]);

  const room = useMemo(hasFontRoom, [faces, slides]);
  const options = useMemo(
    () =>
      fontOptions(stack, base, {
        faces,
        systems,
        installed: families,
        used: usedFamilies(Object.values(slides).map((entry) => entry.slide)),
        room,
        unshared: (family) => isUnshared(family, faces, { access, settling }),
      }),
    [stack, base, faces, slides, systems, families, access, settling, room],
  );
  return { options, room };
}

/** How a list shows a font. */
export const asListed = (option: FontOption): SearchSelectOption => ({
  value: option.value,
  label: option.label,
  group: option.group,
  ...(option.css ? { style: { fontFamily: previewStack(option) } } : {}),
  ...(option.disabled ? { disabled: true } : {}),
  ...(option.title ? { title: option.title } : {}),
  ...(option.unshared ? { detail: { text: uiText('Not shared'), tip: uiText('Only people who have this font will see it. To share it, add its file.') } } : {}),
});

export interface FontMenuProps {
  /** The `font-family` set; null for none. */
  stack: string | null;
  /** What is picked is set in several fonts. */
  mixed?: boolean;
  /** The font shown while none is set. */
  inherited: string;
  /** What the line that takes the font away is called. */
  base: string;
  /** Called as someone chooses: remembers what the font goes on, however long it takes to arrive. */
  target: () => PutFont;
  /** The control's name, given the font it shows. */
  name: (font: string) => string;
  disabled?: boolean;
  className?: string;
}

/** A Font menu. */
export function FontMenu({ stack, mixed = false, inherited, base, target, name, disabled = false, className }: FontMenuProps): ReactNode {
  const { access, listed } = useInstalledFonts();
  const [open, setOpen] = useState(false);
  const typed = useRef<FontOption | null>(null);
  const { options, room } = useFontOptions(mixed ? null : stack, base, !disabled);
  useEffect(() => (open ? holdFontList() : undefined), [open]);
  const current = mixed ? undefined : currentOption(options, stack);

  const foundFor = (text: string): SearchSelectOption | null => {
    const lists = (label: string): boolean => options.some((option) => option.label.toLowerCase() === label.toLowerCase());
    const family = lists(text) ? null : typedInstalledFamily(text);
    typed.current = family && !lists(family) ? typedOption(family, room) : null;
    return typed.current && asListed(typed.current);
  };

  const choose = (value: string): void => {
    const option = options.find((one) => one.value === value) ?? (typed.current?.value === value ? typed.current : undefined);
    if (!option) return;
    const put = target();
    if (put({ css: optionStack(option, mixed ? null : stack, drawnGeneric), face: option.face ?? null }) === 'put' && option.family) keepChosenFont(option.family);
  };

  const label = mixed ? uiText('Mixed') : stack ? (current?.label ?? firstFamily(stack) ?? '') : inherited;

  return (
    <SearchSelect
      aria-label={name(label)}
      value={current?.value ?? null}
      options={options.map(asListed)}
      onChange={choose}
      searchLabel={uiText('Search fonts')}
      noMatches={noFontMatches(listed)}
      foundFor={foundFor}
      disabled={disabled}
      look={FONT_LOOK}
      {...(className ? { className } : {})}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) loadMenuFonts();
      }}
      face={(option, detailId) => (
        <>
          <span className={cn('min-w-0 flex-1 truncate', mixed ? 'text-chrome-muted' : !stack && 'text-chrome-secondary')}>{label}</span>
          {option?.detail ? (
            <span id={detailId} className="shrink-0 text-[11px] text-chrome-muted" title={option.detail.tip}>
              {option.detail.text}
              <span className="sr-only">. {option.detail.tip}</span>
            </span>
          ) : null}
          <ChevronDown className="size-4 shrink-0 text-chrome-muted" strokeWidth={1.5} />
        </>
      )}
      footer={({ close }) => (
        <div data-testid="font-menu-foot" className="-mx-1.5 mt-1.5 flex shrink-0 flex-col border-t border-chrome-sep px-1.5 pt-1.5">
          <button
            type="button"
            className={FOOT_LINE}
            onClick={() => {
              const put = target();
              close();
              void chooseFontFiles(put);
            }}
          >
            {uiText('Add font file')}
          </button>
          {access === 'prompt' ? (
            <button
              type="button"
              className={FOOT_LINE}
              onClick={(event) => {
                // This line goes once the fonts are listed: the search field takes the focus.
                event.currentTarget.closest('[role="dialog"]')?.querySelector('input')?.focus();
                void showFonts();
              }}
            >
              <span>{uiText('Show all installed fonts')}</span>
              <span className="text-[11px] text-chrome-muted">{uiText('Most fonts you use are saved with your work.')}</span>
            </button>
          ) : null}
        </div>
      )}
    />
  );
}

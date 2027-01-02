/** Asks what to do about text set in a font this computer lacks, before its words change. */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { substituteFont } from '@openartifactsai/editor-kit';
import { Button, Dialog, SearchSelect, toast } from '@openartifactsai/ui';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { optionStack } from '../lib/font-options.ts';
import { loadMenuFonts } from '../lib/fonts.ts';
import { drawnGeneric } from '../lib/letterforms.ts';
import { chooseFontFiles } from '../services/added-fonts.ts';
import { keepChosenFont } from '../services/font-copies.ts';
import { fontPutter, type PutFont } from '../services/font-put.ts';
import { guardFontCopies } from '../services/installed-face.ts';
import { missingNow, scanInstalledFonts, useInstalledFonts } from '../services/installed-fonts.ts';
import { dropFontQuestion, useMissingFont, type FontQuestion } from '../services/missing-font.ts';
import { useDeck } from '../state/deck.ts';
import { asListed, FONT_LOOK, useFontOptions } from './FontMenu.tsx';

/** What was put in place of each font, by its name in lower case, for as long as the page is open. */
const replacedWith = new Map<string, string>();

function AboutFont({ question, open, onClosed }: { question: FontQuestion; open: boolean; onClosed: () => void }): ReactNode {
  const { family, generic, path } = question;
  const { access } = useInstalledFonts();
  const { options } = useFontOptions(null, null);
  const missing = missingNow();
  // The list stands still while someone chooses.
  const [offered] = useState(() => options.filter((option) => !missing.has(option.label.toLowerCase())));
  const [choice, setChoice] = useState(() => {
    const free = offered.filter((option) => !option.disabled);
    const name = substituteFont(free.map((option) => option.label), generic, replacedWith.get(family.toLowerCase()));
    return free.find((option) => option.label === name)?.value ?? '';
  });
  const chosen = offered.find((option) => option.value === choice);
  const putter = useRef<PutFont | null>(null);
  const goesOn = useRef(false);

  useLayoutEffect(() => {
    putter.current = fontPutter({ paths: [path] }, family);
  }, []);

  const arrived = open && !missing.has(family.toLowerCase());
  useEffect(() => {
    if (!arrived) return;
    goesOn.current = true;
    dropFontQuestion();
  }, [arrived]);

  const add = async (): Promise<void> => {
    const added = await chooseFontFiles(null);
    if (added?.length && missingNow().has(family.toLowerCase())) toast.add({ title: uiFormat`${family} isn\u2019t in the files you chose.` });
  };
  const replace = (): void => {
    if (!chosen) return;
    replacedWith.set(family.toLowerCase(), chosen.label);
    dropFontQuestion();
    goesOn.current = putter.current?.({ css: optionStack(chosen, null, drawnGeneric), face: chosen.face ?? null }) === 'put';
    if (goesOn.current && chosen.family) keepChosenFont(chosen.family);
  };

  // A browser that cannot list the installed fonts takes their files instead.
  const takesFiles = access === 'unsupported' || access === 'denied';
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) dropFontQuestion();
      }}
      onOpenChangeComplete={(next) => {
        if (next) return;
        onClosed();
        if (goesOn.current) setTimeout(question.resume);
      }}
      title={takesFiles ? uiFormat`This text uses ${family}` : uiFormat`You don\u2019t have ${family}`}
      description={
        takesFiles
          ? uiText('This browser can\u2019t see your fonts. To change the words, add the font or replace it.')
          : uiText('You can still move and restyle this text. To change the words, use another font, or install this one and reload.')
      }
      className="w-[min(24rem,calc(100vw-2rem))]"
      footer={
        <>
          {takesFiles ? (
            <Button variant="secondary" onClick={() => void add()}>
              {uiText('Add font')}
            </Button>
          ) : (
            <Button variant="secondary" onClick={dropFontQuestion}>
              {uiText('Cancel')}
            </Button>
          )}
          <Button variant="primary" onClick={replace} disabled={!chosen}>
            {uiText('Replace font')}
          </Button>
        </>
      }
    >
      <div data-testid="missing-font-dialog" className="flex">
        <SearchSelect
          aria-label={uiText('Font to use instead')}
          searchLabel={uiText('Search fonts')}
          value={choice || null}
          options={offered.map(asListed)}
          onChange={setChoice}
          onOpenChange={(next) => {
            if (next) loadMenuFonts();
          }}
          look={FONT_LOOK}
        />
      </div>
    </Dialog>
  );
}

/**
 * The dialog, for as long as the deck is open. It also looks for the deck's
 * installed fonts on this computer, and keeps the copies it has of them.
 */
export function MissingFontDialog(): ReactNode {
  const names = useDeck((state) => (state.readOnly ? '' : Object.values(state.index.faces).flatMap((face) => (face.installed ? [face.family] : [])).join()));
  useEffect(() => {
    if (names) void scanInstalledFonts(names.split(','));
  }, [names]);
  useEffect(guardFontCopies, []);
  useEffect(() => dropFontQuestion, []);

  const question = useMissingFont((state) => state.question);
  // What it says stays while it fades out.
  const [last, setLast] = useState<FontQuestion | null>(null);
  if (question && question !== last) setLast(question);
  const shown = question ?? last;
  return shown ? <AboutFont key={`${shown.family}:${shown.path.join('.')}`} question={shown} open={question !== null} onClosed={() => setLast(null)} /> : null;
}

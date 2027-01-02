/** Asks what to do when text about to be edited is set in a font this computer doesn't have. */

import { useEffect, useState, type ReactNode } from 'react';
import { Button, Dialog } from '@openartifactsai/ui';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { ALL_FONTS, familyCss, isFontAvailable, substituteFont } from '../lib/fonts.ts';
import { addedFamilyNames, fontFacesFor, useAddedFonts } from '../services/added-fonts.ts';
import { edit, startTextEdit } from '../services/commands.ts';
import { closeMissingFont, lackedFamily, useMissingFont } from '../services/missing-font.ts';
import { boardApi } from '../services/frames.ts';
import { PSearchSelect } from './fields.tsx';

/** What replaced each missing family, for as long as the editor is open. */
const chosen = new Map<string, string>();

/** The faces offered; Courier New is here to stand in for monospaced ones. */
const OFFERED: readonly [string, string][] = [...ALL_FONTS, ['Courier New', 'monospace']];

const genericOf = (stack: string) => /(sans-serif|serif|monospace)\s*$/.exec(stack)?.[1] ?? 'sans-serif';

export function MissingFontDialog(): ReactNode {
  const missing = useMissingFont((s) => s.missing);
  const added = useAddedFonts((s) => s.faces);
  const [instead, setInstead] = useState('');
  const family = missing?.family ?? '';

  const editNow = () => {
    if (!missing) return;
    closeMissingFont();
    if (missing.inComponent) return;
    // Wait for the new face to reach the artboard before placing the caret.
    setTimeout(() => startTextEdit(missing.board, missing.item, 'all', { fontAsked: true }), 400);
  };

  // The font arrived (its file was added elsewhere): edit as asked.
  useEffect(() => {
    if (missing && lackedFamily(missing.board, missing.item.tid) === null) editNow();
  }, [missing, added]);

  const names = [...addedFamilyNames(added), ...OFFERED.filter(([name]) => isFontAvailable(name)).map(([name]) => name)];
  const options = [...new Set(names)]
    .filter((name) => name.toLowerCase() !== family.toLowerCase())
    .map((name) => {
      const css = familyCss(name, OFFERED.find(([known]) => known === name)?.[1] ?? 'sans-serif');
      return { value: name, label: name, css, style: { fontFamily: css } };
    });

  useEffect(() => {
    if (!missing) return;
    const stack = boardApi(missing.board)?.inspect(missing.item.tid)?.computed['font-family'] ?? '';
    setInstead(substituteFont(options.map((one) => one.value), genericOf(stack), chosen.get(missing.family.toLowerCase())));
  }, [missing]);

  const replace = () => {
    const option = options.find((one) => one.value === instead);
    if (!missing || !option) return;
    const address = { tid: missing.item.tid, path: missing.item.path };
    if (edit(missing.board, { kind: 'style', targets: [address], patch: { 'font-family': option.css }, fontFaces: fontFacesFor(option.value) })) {
      chosen.set(missing.family.toLowerCase(), option.value);
      editNow();
    } else closeMissingFont();
  };

  return (
    <Dialog
      open={missing !== null}
      onOpenChange={(open) => {
        if (!open) closeMissingFont();
      }}
      title={uiFormat`You don\u2019t have ${family}`}
      description={
        missing?.inComponent
          ? uiText('To change the words, add the font to your computer or change the component\u2019s font.')
          : uiText('You can still move and restyle this text. To change the words, use another font, or install this one and reload.')
      }
      className="w-[min(24rem,calc(100vw-2rem))]"
      footer={
        <>
          <Button variant="secondary" onClick={closeMissingFont}>
            {uiText('Cancel')}
          </Button>
          {missing?.inComponent ? null : (
            <Button variant="primary" onClick={replace} disabled={!options.some((one) => one.value === instead)}>
              {uiText('Replace font')}
            </Button>
          )}
        </>
      }
    >
      <div data-testid="missing-font-dialog" className="flex">
        {missing?.inComponent ? null : (
          <PSearchSelect
            aria-label={uiText('Font to use instead')}
            searchLabel={uiText('Search fonts')}
            value={options.some((one) => one.value === instead) ? instead : null}
            options={options}
            onChange={setInstead}
          />
        )}
      </div>
    </Dialog>
  );
}

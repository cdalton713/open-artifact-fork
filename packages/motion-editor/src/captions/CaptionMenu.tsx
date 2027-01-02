import type { ReactElement } from 'react';
import { HOME_CAPTION, resizeCaption, type CaptionPlace } from '@openartifactsai/motion-core';
import { Menu, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSubmenu } from '@openartifactsai/ui';
import { uiText } from '../i18n/labels.ts';
import type { Point } from '../snap/geometry.ts';
import { EDIT_CAPTIONS } from './words.ts';

interface CaptionMenuProps {
  at: Point;
  place: CaptionPlace;
  edit?: () => void;
  choose(next: CaptionPlace): void;
  close(): void;
}

function across(label: string, options: string[], positions: number[], value: number, onSelect: (value: number) => void): ReactElement {
  return (
    <>
      <MenuLabel>{label}</MenuLabel>
      <MenuRadioGroup label={label} value={String(value)} onValueChange={(v) => onSelect(Number(v))}>
        {positions.map((p, i) => <MenuRadioItem key={p} value={String(p)}>{options[i]}</MenuRadioItem>)}
      </MenuRadioGroup>
    </>
  );
}

function options(label: string, list: number[], value: number, select: (v: number) => void): ReactElement {
  return (
    <MenuSubmenu label={label}>
      <MenuRadioGroup label={label} value={String(value)} onValueChange={(v) => select(Number(v))}>
        {list.map((v) => (
          <MenuRadioItem key={v} value={String(v)}>
            {v === 0 ? uiText('Auto') : v.toLocaleString(undefined, { style: 'percent' })}
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </MenuSubmenu>
  );
}

export function CaptionMenu({ at, place, edit, choose, close }: CaptionMenuProps): ReactElement {
  return (
    <Menu
      open
      finalFocus={false}
      at={at}
      onOpenChange={(next) => { if (!next) close(); }}
      trigger={<span aria-hidden="true" className="pointer-events-none fixed size-0" style={{ left: at.x, top: at.y }} />}
    >
      <div role="none" data-caption-menu="">
        {edit && <><MenuItem onSelect={() => requestAnimationFrame(edit)}>{EDIT_CAPTIONS}</MenuItem><MenuSeparator /></>}
        {across(uiText('Vertical position'), [uiText('Top'), uiText('Middle'), uiText('Bottom')], [0.06, 0.5, HOME_CAPTION.y], place.y, (y) => choose({ ...place, y }))}
        <MenuSeparator />
        {across(uiText('Horizontal position'), [uiText('Left'), uiText('Center'), uiText('Right')], [0, HOME_CAPTION.x, 1], place.x, (x) => choose({ ...place, x }))}
        <MenuSeparator />
        {options(uiText('Size'), [0.5, 0.75, 1, 1.25, 1.5, 2, 3], place.size ?? 1, (size) => choose({ ...resizeCaption(place, size), wide: place.wide }))}
        {options(uiText('Width'), [0, 0.25, 0.4, 0.6, 0.8, 1], place.wide ?? 0, (wide) => choose({ ...place, wide: wide || undefined }))}
      </div>
    </Menu>
  );
}

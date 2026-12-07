/**
 * The picked laid item in the Properties panel, once Edit in panel took it off the picture: its name (which can be
 * changed), which row it is on, and its fields. Back lets it go; Edit on picture brings its card back.
 */

import type { ReactElement } from 'react';
import { ArrowLeft, PictureInPicture2 } from 'lucide-react';
import { CommitInput, IconButton, Section } from '@openartifactsai/ui';
import { MAX_LAID_NAME_CHARS, cleanLaidName, type LaidItem } from '@openartifactsai/motion-core';
import { LaidFields } from './LaidCard.tsx';
import { laidRowPlace } from './model.ts';
import { useLaidPanelRoom } from './room.ts';
import { changeItem, editInPanel, laidItem, selectLaid, useLaidRecord, useLaidUi } from './state.ts';
import * as words from './words.ts';

export function LaidSection(): ReactElement | null {
  const record = useLaidRecord();
  const selected = useLaidUi((s) => s.selected);
  const inPanel = useLaidUi((s) => s.inPanel);
  const room = useLaidPanelRoom();
  const item = laidItem(record, selected);
  if (!inPanel || !room || item === undefined) return null;
  const name = item.name ?? words.KIND_NAMES[item.kind];
  const place = laidRowPlace(record, item);
  return (
    <div data-laid-section={item.id} className="shrink-0">
      <Section
        title={name}
        actions={
          <>
            <IconButton label={words.EDIT_ON_PICTURE} size="sm" icon={<PictureInPicture2 className="size-3.5" />} data-laid-to-picture="" onClick={() => editInPanel(false)} />
            <IconButton label={words.BACK} size="sm" icon={<ArrowLeft className="size-3.5" />} data-laid-back-out="" onClick={() => selectLaid(null)} />
          </>
        }
      >
        <p className="text-[11px] text-chrome-muted">{words.rowOf(place.n, place.total)}</p>
        <label className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-chrome-muted">{words.NAME}</span>
          <CommitInput
            aria-label={words.NAME}
            className="w-36"
            maxLength={MAX_LAID_NAME_CHARS}
            value={item.name ?? ''}
            placeholder={words.KIND_NAMES[item.kind]}
            onCommit={(text) => {
              const clean = cleanLaidName(text);
              void changeItem(
                item.id,
                words.RENAME,
                (now) => {
                  const next: LaidItem = { ...now };
                  if (clean === undefined) delete next.name;
                  else next.name = clean;
                  return next;
                },
                words.renamedTo(clean ?? words.KIND_NAMES[item.kind]),
              );
            }}
          />
        </label>
        <LaidFields item={item} />
      </Section>
    </div>
  );
}

/** Writing where the picked layer stands: what is dragged or set by hand now, and the changes a drag or a key makes. */

import type { RetouchProperty } from '@openartifactsai/motion-core';
import type { LayerRow } from '@openartifactsai/motion-stage/protocol';
import { entryCounts, knownEntryId } from './entry.ts';
import { boxAt, changesOf, gripWrites, keepRatio, type Rect, type Grip, type Placed, type ReadValue, type Stand } from './place.ts';
import { rowEntry, setLayerProperties, type LayerChange } from './retouch.ts';
import { liveKey, useLayers, type LayersState } from './store.ts';
import * as words from './words.ts';

const counts = (look: NonNullable<LayerRow['look']>, property: RetouchProperty, entry: NonNullable<ReturnType<typeof rowEntry>>): boolean =>
  entryCounts(entry, look, property, useLayers.getState().touched);

export const PLACE_LABELS: Record<'move' | 'size' | 'tall' | 'turn', string> = { move: words.POSITION, size: words.SCALE, tall: words.PROPORTIONS, turn: words.ROTATION };

/** Whether the row's entry locks it. */
export function isLocked(row: LayerRow): boolean {
  const look = row.look;
  if (look === null) return false;
  const entry = rowEntry(row, look);
  return entry?.lock !== undefined && counts(look, 'lock', entry);
}

/** What a place property of the row is now: being dragged, else set by hand where it counts. */
export function placeReader(row: LayerRow): ReadValue {
  const look = row.look;
  const live = useLayers.getState().live;
  const entry = look === null ? null : rowEntry(row, look);
  return (property) => {
    const dragged = live.get(liveKey(row.id, property));
    if (dragged !== undefined) return dragged === '' ? null : dragged;
    const pair = entry?.[property];
    return entry !== null && look !== null && pair !== undefined && counts(look, property, entry) ? (pair.v as string | number) : null;
  };
}

export function measuredLine(state: LayersState, row: LayerRow | null): Rect | undefined {
  if (!row?.look?.wrap) return;
  const id = knownEntryId(row, row.look, state.previews) ?? knownEntryId(row, row.look, state.seen);
  if (id !== null) return state.measured.get(id);
}

export function ratioLocked(row: LayerRow, placed: Placed, stand: Stand): boolean {
  if (!placed.moves || !placed.stretches) return false;
  const ratio = rowEntry(row, row.look)?.ratio?.v;
  const box = boxAt(placed, stand);
  const round = row.round && stand.tall === 1 && !useLayers.getState().live.has(liveKey(row.id, 'tall'));
  return keepRatio(ratio === undefined ? undefined : ratio === 1, round, box.w, box.h);
}

export function placeChanges(row: LayerRow, placed: Placed, grip: Grip, stand: Stand, uniform = false): LayerChange[] {
  const look = row.look;
  if (look === null) return [];
  return changesOf(placed, gripWrites(grip, uniform), stand).map(([property, v]) => ({ row, look, property: property as RetouchProperty, v }));
}

export const writePlace = (row: LayerRow, placed: Placed, grip: Grip, stand: Stand, uniform = false): boolean =>
  setLayerProperties(placeChanges(row, placed, grip, stand, uniform), words.undoLabel(PLACE_LABELS[gripWrites(grip, uniform)]));

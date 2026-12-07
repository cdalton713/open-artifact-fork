/**
 * The card of the item picked: when it plays, where it sits, how it looks, which layer it is on; Delete. The same
 * fields show in the Properties panel.
 */

import type { ReactElement, ReactNode } from 'react';
import { PanelRight, Trash2, X } from 'lucide-react';
import { Button, IconButton, ScrubNumberField, Segmented, SelectInput, Tooltip, cn } from '@openartifactsai/ui';
import {
  LAID_INK_ROLES,
  MAX_LAID_ROUND,
  MAX_LAID_WEIGHT,
  MIN_LAID_ALPHA,
  MIN_LAID_WEIGHT,
  isStrokeShape,
  laidAtEdge,
  laidDurationLimit,
  laidLineEnds,
  laidSpan,
  moveLaidLineEnd,
  placeLaidAt,
  removeLaidItem,
  roundLaid,
  setLaidDuration,
  setLaidFrom,
  setLaidLayer,
  setLaidLevel,
  type LaidBox,
  type LaidInkRole,
  type LaidItem,
  type LaidLayer,
} from '@openartifactsai/motion-core';
import { useFilm } from '../stores/film.ts';
import { canRestore, restoreSound } from './sound.ts';
import { fitBox, soundOutOfStep } from './model.ts';
import { useLaidPanelRoom } from './room.ts';
import { changeItem, changeLaid, editInPanel, laidParts, selectLaid, useLaidRecord } from './state.ts';
import * as words from './words.ts';

const isInkRole = (ink: string): ink is LaidInkRole => (LAID_INK_ROLES as readonly string[]).includes(ink);

const inkRole = (ink: string | undefined): LaidInkRole | null => {
  const value = ink ?? 'accent';
  return isInkRole(value) ? value : null;
};

const FULL: LaidBox = { x: 0, y: 0, w: 1, h: 1 };

/** Bring to front and Send to back: over or under titles and everything else laid. */
function OrderButtons({ item }: { item: LaidItem }): ReactElement {
  const record = useLaidRecord();
  const top = laidAtEdge(record, item.id, 'front');
  const bottom = laidAtEdge(record, item.id, 'back');
  const send = (layer: LaidLayer): void =>
    void changeLaid(layer === 'front' ? words.BRING_TO_FRONT : words.SEND_TO_BACK, (now) => setLaidLayer(now, item.id, layer), layer === 'front' ? words.IN_FRONT : words.AT_THE_BACK);
  return (
    <div className="flex gap-1.5" data-laid-order="">
      <Tooltip label={words.IN_FRONT_HINT} side="top">
        <Button size="sm" data-laid-front="" aria-disabled={top} className={cn('flex-1', top && 'opacity-40')} onClick={() => !top && send('front')}>
          {words.BRING_TO_FRONT}
        </Button>
      </Tooltip>
      <Tooltip label={words.BEHIND_HINT} side="top">
        <Button size="sm" data-laid-back="" aria-disabled={bottom} className={cn('flex-1', bottom && 'opacity-40')} onClick={() => !bottom && send('back')}>
          {words.SEND_TO_BACK}
        </Button>
      </Tooltip>
    </div>
  );
}

/** Where a line's two ends are, each as a share of the picture's width and height. */
function LineEnds({ item }: { item: LaidItem }): ReactElement {
  const ends = laidLineEnds(item.box ?? FULL, item.points ?? ['w', 'e']);
  const field = (which: 'start' | 'end', axis: 'x' | 'y'): ReactElement => {
    const label = words.LINE_ENDS[which][axis];
    const end = which === 'start' ? ends[0] : ends[1];
    return (
      <Row key={`${which}-${axis}`} label={label}>
        <ScrubNumberField
          aria-label={label}
          value={Math.round(end[axis] * 1000) / 10}
          unit="%"
          step={1}
          min={0}
          max={100}
          onCommit={(value) => void changeItem(item.id, words.MOVE_LAID, (now) => moveLaidLineEnd(now, which, { ...end, [axis]: value / 100 }))}
        />
      </Row>
    );
  };
  return (
    <Group title={words.ENDS}>
      {field('start', 'x')}
      {field('start', 'y')}
      {field('end', 'x')}
      {field('end', 'y')}
    </Group>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[11px] text-chrome-muted">{label}</span>
      <div className="w-28">{children}</div>
    </div>
  );
}

/** A row whose control takes the card's width, its label above it. */
function WideRow({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11px] text-chrome-muted">{label}</span>
      {children}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-1.5">
      <div className="text-[11px] font-medium text-chrome-fg">{title}</div>
      {children}
    </div>
  );
}

/** The fields of one laid item. */
export function LaidFields({ item }: { item: LaidItem }): ReactElement {
  const parts = laidParts();
  const span = laidSpan(item, parts);
  const box = item.box ?? FULL;
  const stroke = item.kind === 'shape' && isStrokeShape(item.shape);
  const setBox = (next: LaidBox, said: string): void => void changeItem(item.id, words.MOVE_LAID, (now) => ({ ...now, box: fitBox(next) }), said);
  const sounds = item.kind === 'video' || item.kind === 'sound';
  const clockParts = useFilm((s) => s.clock?.parts ?? null);
  const drift = clockParts !== null && soundOutOfStep(item, clockParts);
  return (
    <div className="flex flex-col gap-3" data-laid-fields={item.id}>
      <Group title={words.TIMING}>
        <Row label={words.START}>
          <ScrubNumberField
            aria-label={words.START}
            value={span === null ? null : roundLaid(span.start)}
            unit="s"
            step={0.1}
            min={0}
            onCommit={(value) => void changeItem(item.id, words.RETIME_LAID, (now) => placeLaidAt(now, parts, value), words.startsAt(value))}
          />
        </Row>
        <Row label={words.LENGTH}>
          <ScrubNumberField
            aria-label={words.LENGTH}
            value={span === null ? item.dur : roundLaid(span.end - span.start)}
            unit="s"
            step={0.1}
            min={0.1}
            max={laidDurationLimit(item, parts)}
            onCommit={(value) => void changeItem(item.id, words.RETIME_LAID, (now) => setLaidDuration(now, parts, value), words.lasts(value))}
          />
        </Row>
        {sounds ? (
          <>
            <Row label={words.FROM}>
              <ScrubNumberField
                aria-label={`${words.FROM}. ${words.FROM_HINT}`}
                value={item.from ?? 0}
                unit="s"
                step={0.1}
                min={0}
                onCommit={(value) => void changeItem(item.id, words.CHANGE_LAID, (now) => setLaidFrom(now, value))}
              />
            </Row>
            <Row label={words.VOLUME}>
              <ScrubNumberField
                aria-label={words.VOLUME}
                value={Math.round((item.level ?? 1) * 100)}
                unit="%"
                step={5}
                min={0}
                max={100}
                onCommit={(value) => void changeItem(item.id, words.CHANGE_LAID, (now) => setLaidLevel(now, value / 100))}
              />
            </Row>
          </>
        ) : null}
        {drift ? (
          <p className="text-[11px] text-chrome-muted" data-laid-drift="">
            {words.OUT_OF_STEP}
          </p>
        ) : null}
      </Group>
      {item.kind !== 'sound' && stroke ? <LineEnds item={item} /> : null}
      {item.kind !== 'sound' && !stroke ? (
        <Group title={words.FRAME}>
          {(
            [
              ['x', words.LEFT],
              ['y', words.TOP],
              ['w', words.WIDTH],
              ['h', words.HEIGHT],
            ] as const
          ).map(([key, label]) => (
            <Row key={key} label={label}>
              <ScrubNumberField
                aria-label={label}
                value={Math.round(box[key] * 1000) / 10}
                unit="%"
                step={1}
                onCommit={(value) => {
                  const next = { ...box, [key]: value / 100 };
                  setBox(next, key === 'x' || key === 'y' ? words.movedTo(next.x, next.y) : words.resizedTo(next.w, next.h));
                }}
              />
            </Row>
          ))}
          {item.kind === 'video' || item.kind === 'photo' ? (
            <WideRow label={words.SIZING}>
              <Segmented
                aria-label={words.SIZING}
                value={item.fit ?? 'cover'}
                options={[
                  { value: 'cover', label: words.FILL },
                  { value: 'contain', label: words.FIT },
                ]}
                onChange={(fit) => void changeItem(item.id, words.CHANGE_LAID, (now) => ({ ...now, fit }))}
              />
            </WideRow>
          ) : null}
        </Group>
      ) : null}
      {item.kind !== 'sound' ? <OrderButtons item={item} /> : null}
      {item.kind === 'shape' ? (
        <Group title={words.APPEARANCE}>
          <Row label={words.COLOR}>
            <SelectInput<LaidInkRole>
              aria-label={words.COLOR}
              value={inkRole(item.ink)}
              options={LAID_INK_ROLES.map((role) => ({ value: role, label: words.INK_NAMES[role] }))}
              onChange={(ink) => void changeItem(item.id, words.CHANGE_LAID, (now) => ({ ...now, ink }))}
            />
          </Row>
          {!stroke ? (
            <WideRow label={words.STYLE}>
              <Segmented
                aria-label={words.STYLE}
                value={item.outline ? 'outline' : 'fill'}
                options={[
                  { value: 'fill', label: words.FILLED },
                  { value: 'outline', label: words.OUTLINED },
                ]}
                onChange={(style) =>
                  void changeItem(item.id, words.CHANGE_LAID, (now) => {
                    const next: LaidItem = { ...now };
                    if (style === 'outline') next.outline = true;
                    else delete next.outline;
                    return next;
                  })
                }
              />
            </WideRow>
          ) : null}
          {stroke || item.outline ? (
            <Row label={words.THICKNESS}>
              <ScrubNumberField
                aria-label={words.THICKNESS}
                value={Math.round((item.weight ?? 0.008) * 1000) / 10}
                unit="%"
                step={0.1}
                min={MIN_LAID_WEIGHT * 100}
                max={MAX_LAID_WEIGHT * 100}
                onCommit={(value) => void changeItem(item.id, words.CHANGE_LAID, (now) => ({ ...now, weight: Math.round(value * 10) / 1000 }))}
              />
            </Row>
          ) : null}
          {item.shape === 'rect' ? (
            <Row label={words.CORNERS}>
              <ScrubNumberField
                aria-label={words.CORNERS}
                value={Math.round((item.round ?? 0) * 100)}
                unit="%"
                step={1}
                min={0}
                max={MAX_LAID_ROUND * 100}
                onCommit={(value) => void changeItem(item.id, words.CHANGE_LAID, (now) => ({ ...now, round: value / 100 }))}
              />
            </Row>
          ) : null}
          <Row label={words.OPACITY}>
            <ScrubNumberField
              aria-label={words.OPACITY}
              value={Math.round((item.alpha ?? 1) * 100)}
              unit="%"
              step={5}
              min={MIN_LAID_ALPHA * 100}
              max={100}
              onCommit={(value) => void changeItem(item.id, words.CHANGE_LAID, (now) => ({ ...now, alpha: value / 100 }))}
            />
          </Row>
        </Group>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        {canRestore(item) ? (
          <button type="button" className="text-[12px] text-chrome-accent hover:underline" data-laid-restore="" onClick={() => restoreSound(item.id)}>
            {words.RESTORE_AUDIO}
          </button>
        ) : (
          <span />
        )}
        <IconButton
          label={words.deleteNamed(item.name ?? words.KIND_NAMES[item.kind])}
          icon={<Trash2 />}
          data-laid-delete=""
          onClick={() => {
            if (changeLaid(words.DELETE_LAID, (record) => removeLaidItem(record, item.id), words.deleted(item)) !== null) selectLaid(null);
          }}
        />
      </div>
    </div>
  );
}

const CARD_WIDTH = 236;

/** The card over the picture, on the side away from the item. */
export function LaidCard({ item, size }: { item: LaidItem; size: { width: number; height: number } }): ReactElement {
  const box = item.box ?? FULL;
  const right = box.x + box.w / 2 < 0.5;
  const name = item.name ?? words.KIND_NAMES[item.kind];
  const room = useLaidPanelRoom();
  return (
    <div
      role="dialog"
      aria-label={name}
      data-laid-card={item.id}
      className="absolute flex flex-col gap-2 overflow-x-hidden overflow-y-auto rounded-xl bg-chrome p-3 text-chrome-fg shadow-chrome"
      style={{
        top: 8,
        width: CARD_WIDTH,
        maxHeight: Math.max(160, size.height - 16),
        pointerEvents: 'auto',
        ...(right ? { right: 8 } : { left: 8 }),
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          selectLaid(null);
        }
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[12px] font-medium">{name}</span>
        <div className="flex shrink-0 items-center gap-0.5">
          {room ? <IconButton label={words.EDIT_IN_PANEL} icon={<PanelRight />} data-laid-to-panel="" onClick={() => editInPanel(true)} /> : null}
          <IconButton label={words.CLOSE} icon={<X />} data-laid-close="" onClick={() => selectLaid(null)} />
        </div>
      </div>
      <LaidFields item={item} />
    </div>
  );
}

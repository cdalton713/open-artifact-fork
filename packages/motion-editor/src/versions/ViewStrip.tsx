import { useRef, useState, type KeyboardEvent, type MouseEvent, type ReactElement, type WheelEvent } from 'react';
import { Grid2x2, LoaderCircle, Plus, RectangleHorizontal } from 'lucide-react';
import { announce } from '@openartifactsai/editor-kit';
import { ToolButton } from '@openartifactsai/editor-kit/react';
import { Menu, MenuItem, MenuSeparator, Tooltip } from '@openartifactsai/ui';
import { FILM_SHAPES, filmViewKey, sameFilmView, shapeIdOfSize, type FilmShape, type FilmShapeId, type FilmViewTile } from '@openartifactsai/motion-core';
import { coolView, warmView } from '../ratios/warm.ts';
import { addBlocked, askBlocked, askDifferentVersion, askRatios, askThreeVersions, deleteVersion, duplicateVersion } from './actions.ts';
import { showView } from './lens.ts';
import { currentIndex, gridOffered, MAKING_WIDTH, rovingIndex, stripShows, TILE_HEIGHT, tileWidth, type StripModel, type ViewGroup } from './model.ts';
import { openRename } from './RenameDialog.tsx';
import { useVersions } from './store.ts';
import { useViewStill } from './stills.ts';
import { useHeld } from './held.ts';
import { useCanChange, useStrip } from './use-strip.ts';
import * as words from './words.ts';

type AskShape = FilmShape & { id: FilmShapeId };

/** Where a group's options open: below the element pressed, or at the pointer for a right-click. */
type OpenMenu = (at: HTMLElement, point?: { x: number; y: number }) => void;

const tileShapeLabel = (tile: FilmViewTile): string => words.shapeLabel(shapeIdOfSize(tile.size), `${tile.size.width}:${tile.size.height}`);

function Tile({
  tile,
  label,
  checked,
  focusable,
  held,
  menu,
  onKey,
}: {
  tile: FilmViewTile;
  label: string;
  checked: boolean;
  focusable: boolean;
  /** Why another view can't be shown now: this tile, unless open, waits. */
  held: string | null;
  menu: OpenMenu | null;
  onKey: (event: KeyboardEvent<HTMLButtonElement>) => void;
}): ReactElement {
  const still = useViewStill(tile.view);
  const click = (event: MouseEvent<HTMLButtonElement>): void => {
    if (checked) return void menu?.(event.currentTarget);
    if (held === null) showView(tile.view);
  };
  return (
    <Tooltip label={held !== null && !checked ? held : label}>
      <button
        type="button"
        role="radio"
        aria-checked={checked}
        aria-label={label}
        aria-disabled={(held !== null && !(checked && menu !== null)) || undefined}
        aria-keyshortcuts={checked && menu !== null ? 'Enter Shift+F10' : undefined}
        tabIndex={focusable ? 0 : -1}
        data-ratio-tile={tile.view.ratio ?? 'own'}
        data-version-tile={menu === null ? undefined : (tile.view.version ?? 'first')}
        onKeyDown={onKey}
        onClick={click}
        onContextMenu={
          menu === null
            ? undefined
            : (event) => {
                event.preventDefault();
                menu(event.currentTarget, { x: event.clientX, y: event.clientY });
              }
        }
        onPointerEnter={() => warmView(tile.view)}
        onFocus={() => warmView(tile.view)}
        onPointerLeave={coolView}
        onBlur={coolView}
        className="relative shrink-0 overflow-hidden rounded-[5px] bg-chrome-hover outline-none ring-offset-1 ring-offset-chrome transition-shadow aria-checked:ring-2 aria-checked:ring-chrome-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-chrome-focus aria-disabled:opacity-60"
        style={{ width: tileWidth(tile.size), height: TILE_HEIGHT }}
      >
        <span aria-hidden="true" className="absolute inset-0 bg-cover bg-center" style={still === null ? undefined : { backgroundImage: `url("${still}")` }} />
      </button>
    </Tooltip>
  );
}

function Placeholder({ label, width, spin, data }: { label: string; width: number; spin: boolean; data: Record<string, string> }): ReactElement {
  return (
    <Tooltip label={label}>
      <span
        role="img"
        aria-label={label}
        {...data}
        className="flex shrink-0 items-center justify-center rounded-[5px] border border-dashed border-chrome-line text-chrome-muted"
        style={{ width, height: TILE_HEIGHT }}
      >
        {spin ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : null}
      </span>
    </Tooltip>
  );
}

/** A version the agent is still making: its options open from it, as from a version's tiles. */
function MakingTile({ label, version, menu }: { label: string; version: string | null; menu: OpenMenu | null }): ReactElement {
  if (menu === null) return <Placeholder label={label} width={MAKING_WIDTH} spin data={{ 'data-version-making': version ?? 'first' }} />;
  return (
    <Tooltip label={label}>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-keyshortcuts="Shift+F10"
        data-version-making={version ?? 'first'}
        className="flex shrink-0 items-center justify-center rounded-[5px] border border-dashed border-chrome-line text-chrome-muted outline-none hover:bg-chrome-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-chrome-focus"
        style={{ width: MAKING_WIDTH, height: TILE_HEIGHT }}
        onClick={(event) => menu(event.currentTarget)}
        onContextMenu={(event) => {
          event.preventDefault();
          menu(event.currentTarget, { x: event.clientX, y: event.clientY });
        }}
        onKeyDown={(event) => {
          if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
            event.preventDefault();
            menu(event.currentTarget);
          }
        }}
      >
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

/** Rows asking for another version: three, a different one, or a copy of the one open; renaming and deleting it too. */
export function VersionAskItems({ version, name, own }: { version: string | null; name: string; own: boolean }): ReactElement {
  const full = addBlocked();
  const blocked = askBlocked() ?? full;
  const held = useHeld();
  const copyHeld = held ?? full;
  return (
    <>
      <MenuItem onSelect={() => void askThreeVersions()} disabled={blocked !== null} title={blocked ?? undefined}>
        {words.ASK_THREE}
      </MenuItem>
      <MenuItem onSelect={() => void askDifferentVersion()} disabled={blocked !== null} title={blocked ?? undefined}>
        {words.ASK_DIFFERENT}
      </MenuItem>
      <MenuItem onSelect={() => duplicateVersion(version)} disabled={copyHeld !== null} title={copyHeld ?? undefined}>
        {words.DUPLICATE}
      </MenuItem>
      {own && version !== null ? <MenuItem onSelect={() => openRename(version, name)}>{words.RENAME}</MenuItem> : null}
      {own && version !== null ? (
        <MenuItem danger onSelect={() => deleteVersion(version)} disabled={held !== null} title={held ?? undefined}>
          {words.DELETE}
        </MenuItem>
      ) : null}
    </>
  );
}

/** Rows for one version: rename, duplicate, delete (the first is only duplicated). */
export function VersionGroupItems({ version, name }: { version: string | null; name: string }): ReactElement {
  const held = useHeld();
  const copyHeld = held ?? addBlocked();
  return (
    <>
      {version !== null ? <MenuItem onSelect={() => openRename(version, name)}>{words.RENAME}</MenuItem> : null}
      <MenuItem onSelect={() => duplicateVersion(version)} disabled={copyHeld !== null} title={copyHeld ?? undefined}>
        {words.DUPLICATE}
      </MenuItem>
      {version !== null ? (
        <MenuItem danger onSelect={() => deleteVersion(version)} disabled={held !== null} title={held ?? undefined}>
          {words.DELETE}
        </MenuItem>
      ) : null}
    </>
  );
}

/** Rows asking the agent to lay the film out in more shapes: all at once, or one. */
export function RatioAskItems({ picks, waiting, all }: { picks: readonly AskShape[]; waiting: readonly FilmShapeId[]; all: boolean }): ReactElement {
  const blocked = askBlocked();
  const open = picks.filter((shape) => !waiting.includes(shape.id));
  return (
    <>
      {all && open.length > 1 ? (
        <>
          <MenuItem onSelect={() => void askRatios(open)} disabled={blocked !== null} title={blocked ?? undefined}>
            {words.askRatiosLabel(open.length)}
          </MenuItem>
          <MenuSeparator />
        </>
      ) : null}
      {picks.map((shape) => {
        const asked = waiting.includes(shape.id);
        return (
          <MenuItem key={shape.id} onSelect={() => void askRatios([shape])} disabled={asked || blocked !== null} title={asked ? words.ON_ITS_WAY : (blocked ?? undefined)}>
            {words.shapeLabel(shape.id, shape.ratio)}
            {asked ? <span className="ml-auto pl-4 text-chrome-muted">{words.ON_ITS_WAY}</span> : null}
          </MenuItem>
        );
      })}
    </>
  );
}

/** Single view or side by side. */
export function GridToggle({ className }: { className?: string }): ReactElement {
  const grid = useVersions((s) => s.grid);
  const set = (next: boolean): void => useVersions.setState({ grid: next });
  return (
    <div role="group" aria-label={words.LAYOUT} data-grid-toggle="" className={`flex items-center gap-0.5 rounded-[10px] bg-chrome-hover p-0.5 ${className ?? ''}`}>
      <ToolButton size="md" label={words.ONE_AT_A_TIME} tipSide="bottom" icon={<RectangleHorizontal />} aria-pressed={!grid} pressed={!grid} onClick={() => set(false)} />
      <ToolButton size="md" label={words.SIDE_BY_SIDE} tipSide="bottom" icon={<Grid2x2 />} aria-pressed={grid} pressed={grid} onClick={() => set(true)} />
    </div>
  );
}

function shownLabel(model: StripModel, tile: FilmViewTile): string {
  const group = model.groups?.find((one) => one.version === tile.view.version);
  return group === undefined ? tileShapeLabel(tile) : words.versionAtRatio(group.name, tileShapeLabel(tile));
}

/** The row over the stage: a tile for each version and aspect ratio, the "+" that asks for more, the layout toggle. */
export function ViewStrip(): ReactElement | null {
  const model = useStrip();
  const view = useVersions((s) => s.view);
  const waiting = useVersions((s) => s.waiting);
  const canChange = useCanChange();
  const held = useHeld();
  const root = useRef<HTMLDivElement>(null);
  const [options, setOptions] = useState<{
    version: string | null;
    name: string;
    at: DOMRect;
    /** A right-click's point: the menu opens there. */
    point: { x: number; y: number } | null;
  } | null>(null);
  const versionsOn = model.groups !== null;
  const picks = model.missing.filter((shape) => !waiting.includes(shape.id));
  const canAdd = canChange && (picks.length > 0 || versionsOn);
  if (!stripShows(model, waiting, canAdd)) return null;
  const openGroup = model.groups?.find((group) => group.version === view.version) ?? null;

  const menuFor = (group: ViewGroup | null): OpenMenu | null =>
    group === null || !canChange
      ? null
      : (at, point) =>
          setOptions({
            version: group.version,
            name: group.name,
            at: at.getBoundingClientRect(),
            point: point ?? null,
          });

  // The menu leaves the page as it is (not modal): a wheel over it closes it and turns the strip, or what is under it.
  const passWheel = (event: WheelEvent<HTMLDivElement>): void => {
    const popup = event.currentTarget;
    const under = document.elementsFromPoint(event.clientX, event.clientY).find((element) => !popup.contains(element)) ?? null;
    setOptions(null);
    const strip = root.current;
    if (strip !== null && under !== null && strip.contains(under)) {
      if (strip.scrollWidth > strip.clientWidth) strip.scrollBy({ left: event.deltaX !== 0 ? event.deltaX : event.deltaY });
      return;
    }
    under?.dispatchEvent(new globalThis.WheelEvent('wheel', event.nativeEvent));
  };

  const onKey = (tiles: readonly FilmViewTile[], index: number, group: ViewGroup | null) => (event: KeyboardEvent<HTMLButtonElement>) => {
    const checked = sameFilmView(tiles[index]!.view, view);
    const menu = menuFor(group);
    if (menu !== null && ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu' || (checked && event.key === 'Enter'))) {
      event.preventDefault();
      return menu(event.currentTarget);
    }
    const next = rovingIndex(event.key, index, tiles.length);
    if (next === null) return;
    event.preventDefault();
    if (tiles.length < 2) return;
    const radios = event.currentTarget.closest('[role=radiogroup]')?.querySelectorAll<HTMLElement>('[role=radio]');
    const target = tiles[next]!;
    const among = tiles.some((tile) => sameFilmView(tile.view, view));
    // While another view can't be shown, the arrows stay on the open one.
    if (among && held !== null) return;
    if (among) {
      showView(target.view);
      announce(words.showing(shownLabel(model, target)));
    }
    radios?.[next]?.focus();
  };

  const tilesOf = (tiles: readonly FilmViewTile[], group: ViewGroup | null, label: (tile: FilmViewTile) => string): ReactElement[] => {
    const at = currentIndex(tiles, view);
    return tiles.map((tile, index) => (
      <Tile
        key={filmViewKey(tile.view)}
        tile={tile}
        label={label(tile)}
        checked={sameFilmView(tile.view, view)}
        focusable={index === at}
        held={held}
        menu={menuFor(group)}
        onKey={onKey(tiles, index, group)}
      />
    ));
  };

  return (
    <div ref={root} data-ratio-strip="" className="flex h-12 shrink-0 items-center justify-center gap-2.5 overflow-x-auto px-3">
      {gridOffered(model) ? <GridToggle className="mr-2" /> : null}
      {model.groups === null ? (
        <div role="radiogroup" aria-label={words.ASPECT_RATIOS} className="flex items-center gap-2.5">
          {tilesOf(model.tiles, null, tileShapeLabel)}
        </div>
      ) : (
        <div role="group" aria-label={words.VERSIONS} className="flex items-center gap-4">
          {model.groups.map((group) =>
            group.making ? (
              <MakingTile key={group.version ?? 'first'} label={words.versionMaking(group.name)} version={group.version} menu={menuFor(group)} />
            ) : (
              <div key={group.version ?? 'first'} role="radiogroup" aria-label={group.name} data-version-group={group.version ?? 'first'} className="flex items-center gap-1.5">
                {tilesOf(group.tiles, group, (tile) => words.versionAtRatio(group.name, tileShapeLabel(tile)))}
              </div>
            ),
          )}
        </div>
      )}
      {waiting.map((id, index) => (
        <Placeholder
          key={`waiting-${id}`}
          label={words.ratioWaiting(words.shapeLabel(id, FILM_SHAPES[id].ratio))}
          width={tileWidth(FILM_SHAPES[id])}
          spin={index === 0}
          data={{ 'data-ratio-waiting': id }}
        />
      ))}
      {canAdd ? (
        <span data-ratio-add="" className="inline-flex shrink-0">
          <Menu side="bottom" align="start" trigger={<ToolButton size="md" label={versionsOn ? words.NEW_VERSION : words.ADD_RATIO} tipSide="bottom" icon={<Plus />} />}>
            {versionsOn ? <VersionAskItems version={view.version} name={openGroup?.name ?? ''} own={false} /> : null}
            {versionsOn && picks.length > 0 ? <MenuSeparator /> : null}
            {model.missing.length > 0 ? <RatioAskItems picks={model.missing} waiting={waiting} all={!versionsOn} /> : null}
          </Menu>
        </span>
      ) : null}
      {options !== null ? (
        <Menu
          open
          onOpenChange={(next) => {
            if (next) return;
            setOptions(null);
            // Back to the open tile, unless what was chosen opened a dialog of its own.
            requestAnimationFrame(() => {
              if (document.activeElement?.closest('[role="dialog"]')) return;
              root.current?.querySelector<HTMLElement>('[role=radio][aria-checked="true"]')?.focus();
            });
          }}
          side="bottom"
          align={options.point === null ? 'center' : 'start'}
          modal={false}
          {...(options.point === null ? {} : { at: options.point })}
          onPopupWheel={passWheel}
          trigger={
            <span
              aria-hidden="true"
              tabIndex={-1}
              aria-label={words.optionsFor(options.name)}
              className="pointer-events-none fixed size-px opacity-0"
              style={{
                left: options.at.left + options.at.width / 2,
                top: options.at.bottom,
              }}
            />
          }
        >
          <VersionGroupItems version={options.version} name={options.name} />
        </Menu>
      ) : null}
    </div>
  );
}

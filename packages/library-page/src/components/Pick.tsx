/**
 * Choosing several artifacts on the page (pick.ts): the tick on a card or a row, the bar over the list that says how
 * many are chosen and moves, pins or deletes them, and the dialog that asks before several are deleted.
 */
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Translate } from '../i18n.ts';
import type { PageArtifact } from '../library/routes.ts';
import { Icon, ICON } from '../look.tsx';
import { Dialog } from './Dialog.tsx';

/** What a card or a row needs while artifacts are being chosen. */
export interface PickItem {
  on: boolean;
  /** The person may choose it ({@link canPick}). */
  can: boolean;
  /** A click on it; `range`: with Shift. */
  toggle(range: boolean): void;
}

/** The attributes of a card's or a row's button while it is chosen, not opened: a checkbox named for the artifact. */
export function pickAttrs(pick: PickItem, artifact: PageArtifact, t: Translate) {
  return {
    role: 'checkbox',
    'aria-checked': pick.on,
    'aria-label': t('pick.item', { title: artifact.title }),
    ...(pick.can ? {} : { 'aria-disabled': true, title: t('pick.theirs') }),
    onClick: (event: ReactMouseEvent) => pick.can && pick.toggle(event.shiftKey),
  } as const;
}

/** The tick, drawn on the card's picture or before the row's glyph. */
export function PickTick({ pick }: { pick: PickItem }) {
  return (
    <span className="oa-pick" data-on={pick.on} aria-hidden="true">
      {pick.on && <Icon d={ICON.tick} size={14} />}
    </span>
  );
}

/** The bar over the list while artifacts are being chosen. It stays at the top while a long list scrolls. */
export function PickBar({ artifacts, listed, busy, t, onAll, onExit, onMove, onPin, onDelete }: {
  /** The ones chosen. */
  artifacts: readonly PageArtifact[];
  /** How many can be chosen in the list. */
  listed: number;
  busy: 'move' | 'pin' | 'delete' | null;
  t: Translate;
  /** Chooses all of them (`true`), or none. */
  onAll(all: boolean): void;
  onExit(): void;
  /** Move to…; left out where the library has no folders. */
  onMove?: (anchor: HTMLElement) => void;
  onPin(pinned: boolean): void;
  onDelete(anchor: HTMLElement): void;
}) {
  const count = artifacts.length;
  const none = count === 0;
  const all = listed > 0 && count === listed;
  const unpin = !none && artifacts.every((a) => a.pinned);
  const off = none || busy !== null;
  const why = none ? { title: t('pick.empty') } : {};
  const act = (id: string, icon: string, label: string, run: (anchor: HTMLElement) => void, more: Record<string, unknown> = {}) => (
    <button type="button" className="oa-tool" data-label="true" data-testid={id} aria-disabled={off || undefined} aria-label={label} {...why} {...more} onClick={(event) => !off && run(event.currentTarget)}>
      <Icon d={icon} size={16} />
      <span className="oa-tool-text">{label}</span>
    </button>
  );
  return (
    <div className="oa-pickbar" role="toolbar" aria-label={t('pick.bar')} data-testid="pick-bar" data-busy={busy !== null}>
      <button type="button" className="oa-tool" data-testid="pick-exit" aria-label={t('pick.exit')} title={t('pick.exit')} aria-disabled={busy !== null || undefined} onClick={onExit}>
        <Icon d={ICON.clear} size={16} />
      </button>
      <span className="oa-pick-count" role="status" data-testid="pick-count">
        {busy === 'move' ? t('pick.moving') : busy === 'delete' ? t('folder.deleting') : none ? t('pick.none') : t('pick.count', { count: String(count) })}
      </span>
      {listed > 0 && (
        <button type="button" className="oa-link" data-testid="pick-all" aria-disabled={busy !== null || undefined} onClick={() => busy === null && onAll(!all)}>
          {t(all ? 'pick.clear' : 'pick.all')}
        </button>
      )}
      <div className="oa-tools">
        {onMove && act('pick-move', ICON.moveTo as string, t('folder.moveToDialog'), onMove, { 'aria-haspopup': 'dialog' })}
        {act('pick-pin', ICON.pin as string, t(unpin ? 'action.unpin' : 'action.pin'), () => onPin(!unpin))}
        {act('pick-delete', ICON.trash as string, t('action.delete'), onDelete, { 'aria-haspopup': 'dialog', 'data-danger': 'true' })}
      </div>
    </div>
  );
}

/** How many names the dialog lists before it says how many more there are. */
const NAMES = 8;

/** Asks before the chosen artifacts are deleted, naming them. Cancel has the keyboard, as in the dialog for one. */
export function PickDeleteDialog({ artifacts, isFolderDefault, t, onClose, onDelete, returnFocus }: {
  artifacts: readonly PageArtifact[];
  /** A folder chose it as its design system. */
  isFolderDefault(artifact: PageArtifact): boolean;
  t: Translate;
  onClose(): void;
  onDelete(): void;
  returnFocus: HTMLElement | null;
}) {
  const title = t('pick.deleteTitle', { count: String(artifacts.length) });
  const titles = (list: readonly PageArtifact[]) => list.map((a) => a.title).join(', ');
  const web = artifacts.filter((a) => a.webShare);
  const defaults = artifacts.filter((a) => a.designDefault?.you || a.designDefault?.site || isFolderDefault(a));
  const shown = artifacts.length > NAMES ? artifacts.slice(0, NAMES - 1) : artifacts;
  return (
    <Dialog label={title} onClose={onClose} returnFocus={returnFocus} testId="pick-delete-dialog">
      <h2>{title}</h2>
      <ul className="oa-pick-names">
        {shown.map((a) => (
          <li key={a.id} dir="auto">
            {a.title}
          </li>
        ))}
        {shown.length < artifacts.length && <li data-more="">+{artifacts.length - shown.length}</li>}
      </ul>
      <p>{t('pick.deleteMoves')}</p>
      {web.length > 0 && <p data-webshare="">{t('pick.deleteWeb', { titles: titles(web) })}</p>}
      {defaults.length > 0 && <p data-design-default="">{t('pick.deleteDefaults', { titles: titles(defaults) })}</p>}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        <button type="button" className="oa-btn" data-danger="true" data-testid="pick-delete-confirm" onClick={onDelete}>
          {t('delete.confirm')}
        </button>
      </div>
    </Dialog>
  );
}

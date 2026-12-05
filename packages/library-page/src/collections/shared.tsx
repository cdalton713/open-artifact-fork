/**
 * What the Collections tab's parts share: the host's way to the daemon's routes, the library's artifacts by id, the
 * list loader the page runs, a collection's cover picture, and the small dialogs (a name, a question).
 */
import type { CollectionView } from '@openartifactsai/protocol';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SettingsApi } from '../api.ts';
import { Dialog } from '../components/Dialog.tsx';
import { Preview } from '../components/Preview.tsx';
import { usePageEnv } from '../env.tsx';
import type { Translate } from '../i18n.ts';
import type { PageArtifact } from '../library/routes.ts';
import { Icon, ICON } from '../look.tsx';
import { usePage } from '../store.ts';
import { coverOf } from './logic.ts';

/** The words of a failure: an Error's message, else the thing said. */
export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The host's way to the daemon's routes (the page shows the Collections tab only with it). */
export function useCollectionsApi(): SettingsApi {
  const { settings } = usePageEnv();
  if (!settings) throw new Error('the Collections tab needs PageEnv.settings');
  return settings;
}

/** The library's artifacts by id. */
export function useArtifactsById(): Map<string, PageArtifact> {
  const artifacts = usePage((s) => s.artifacts);
  return useMemo(() => new Map(artifacts.map((a) => [a.id, a])), [artifacts]);
}

/**
 * Reads the person's collections into the store (`collections`, one call for the whole list): when the page mounts,
 * when the library changes, when the window comes back, and when something asks (`askCollections`: the Collections
 * tab opening, a change made on the page). The daemon sends no event of its own for a collection that changed, so an
 * agent's change shows at the next of these. A host without the routes reads nothing.
 */
export function useCollectionListLoader(): void {
  const { settings } = usePageEnv();
  const changes = usePage((s) => s.changes);
  const asked = usePage((s) => s.collectionsAsked);
  const setList = usePage((s) => s.setCollectionList);
  const latest = useRef(0);
  useEffect(() => {
    if (!settings) return;
    const run = ++latest.current;
    settings.call<{ collections?: CollectionView[] }>('collections').then(
      (out) => {
        if (run !== latest.current) return;
        if (Array.isArray(out?.collections)) setList(out.collections);
        else setList(null, 'no collections in the answer');
      },
      (failure: unknown) => run === latest.current && setList(null, errorText(failure)),
    );
  }, [settings, changes, asked, setList]);
  const ask = usePage((s) => s.askCollections);
  useEffect(() => {
    if (!settings) return;
    const again = () => {
      if (document.visibilityState === 'visible') ask();
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [settings, ask]);
}

/** A collection's picture: its cover artifact's (from the library), else a neutral one. */
export function CollectionCover({ collection, byId }: { collection: Pick<CollectionView, 'cover' | 'items' | 'sections'>; byId: Map<string, PageArtifact> }) {
  const cover = coverOf(collection);
  const artifact = cover ? byId.get(cover) : undefined;
  if (artifact) return <Preview artifact={artifact} />;
  return (
    <span className="oa-preview oa-col-blank" aria-hidden="true">
      <Icon d={ICON.collection} size={28} />
    </span>
  );
}

/** A dialog that asks for one name (a new section, a section renamed): Save stays off while `problem` says why. */
export function NameDialog({
  t,
  title,
  label,
  initial = '',
  save,
  problem,
  onClose,
  onSave,
  testId,
}: {
  t: Translate;
  title: string;
  label: string;
  initial?: string;
  save: string;
  problem(name: string): string;
  onClose(): void;
  onSave(name: string): void;
  testId?: string;
}) {
  const [name, setName] = useState(initial);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const why = name.trim() ? problem(name) : '';
  const ready = !!name.trim() && !why && name.trim() !== initial;
  return (
    <Dialog label={title} onClose={onClose} testId={testId}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onSave(name.trim());
        }}
      >
        <h2>{title}</h2>
        <input
          ref={input}
          value={name}
          aria-label={label}
          maxLength={200}
          {...(why ? { 'aria-invalid': true, 'aria-describedby': 'oa-col-name-problem' } : {})}
          onChange={(event) => setName(event.target.value)}
        />
        {why && (
          <p id="oa-col-name-problem" className="oa-col-field-note" data-kind="error">
            {why}
          </p>
        )}
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="oa-btn" data-primary="true" disabled={!ready}>
            {save}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** A question with Cancel and one button (`danger` for what cannot be undone here); the button has the focus. */
export function AskDialog({
  t,
  title,
  children,
  confirm,
  danger = false,
  busy = false,
  onClose,
  onConfirm,
  testId,
}: {
  t: Translate;
  title: string;
  children?: ReactNode;
  confirm: string;
  danger?: boolean;
  busy?: boolean;
  onClose(): void;
  onConfirm(): void;
  testId?: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), []);
  return (
    <Dialog label={title} onClose={onClose} testId={testId}>
      <h2>{title}</h2>
      {children}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        <button ref={button} type="button" className="oa-btn" {...(danger ? { 'data-danger': 'true' } : { 'data-primary': 'true' })} data-testid={testId ? `${testId}-confirm` : undefined} disabled={busy} onClick={onConfirm}>
          {confirm}
        </button>
      </div>
    </Dialog>
  );
}

/** Copies text: the clipboard, else a selected text area (an older page). */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.append(area);
    area.select();
    const done = document.execCommand('copy');
    area.remove();
    if (!done) throw new Error('the clipboard refused it');
  }
}

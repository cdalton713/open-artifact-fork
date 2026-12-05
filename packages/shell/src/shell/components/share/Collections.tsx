/**
 * "Add to collection…" under the cards: the daemon's collections (`GET collections`), each ticked when this artifact
 * is in it, toggled through `collections.items`, and "New collection…" (a title) through `collections.create`. A
 * collection shared somewhere says in one line where this artifact stands in it: shared, or going there at the
 * collection's next update (an artifact added by hand waits for that send). Only on the daemon's own Shell, and gone
 * for a daemon without collections.
 */

import type { CollectionView } from '@openartifactsai/protocol';
import { Library, LoaderCircle, Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, IconButton, TextInput, cn } from '@openartifactsai/ui';
import { t } from '../../../lib/i18n.ts';
import { closeCollections, createCollection, openCollections, setInCollection } from '../../share-actions.ts';
import { useBoot, useShell } from '../../store.ts';

/** Where this artifact stands in a shared collection, in one line; `null` for one shared nowhere. */
function sharedLine(collection: CollectionView, id: string): string | null {
  const sites = Object.keys(collection.shares ?? {});
  if (!sites.length) return null;
  // Where it updates by itself, the daemon sends a person's change a moment later.
  const soon = sites.some((site) => collection.shares[site]?.auto === true);
  const item = collection.items.find((one) => one.artifact === id);
  if (!item) return t(soon ? 'collectionSharedSoon' : 'collectionShared');
  const states = sites.map((site) => item.shared?.[site]?.state);
  if (states.some((state) => state === 'on')) return t('collectionMemberOn');
  return t(soon ? 'collectionMemberWaitingSoon' : 'collectionMemberWaiting');
}

function Row({ collection, id }: { collection: CollectionView; id: string }) {
  const busy = useShell((state) => (state.sharing.collections.step === 'open' ? state.sharing.collections.busy : null));
  const inIt = collection.items.some((item) => item.artifact === id);
  const line = sharedLine(collection, id);
  const working = busy === collection.id;
  return (
    <label data-share-collection-row={collection.id} data-in={inIt ? 'true' : 'false'} className="flex min-h-9 cursor-default items-start gap-2.5 rounded-lg px-1.5 py-1.5 hover:bg-hover">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={inIt}
        disabled={!!busy}
        data-share-collection-check={collection.id}
        onChange={(event) => void setInCollection(collection.id, event.target.checked)}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{collection.title}</span>
        {line ? <span className="block text-xs text-fg-muted" data-share-collection-shared="">{line}</span> : null}
      </span>
      {working ? <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-fg-muted" /> : null}
    </label>
  );
}

/** "New collection…": a title, then Create (this artifact goes in it). */
function NewCollection() {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const busy = useShell((state) => (state.sharing.collections.step === 'open' ? state.sharing.collections.busy : null));
  const id = useId();
  if (!open) {
    return (
      <button type="button" data-share-collection-new="" className="mt-1 inline-flex items-center gap-1.5 px-1.5 text-accent hover:underline" onClick={() => setOpen(true)}>
        <Plus className="size-3.5" />
        {t('newCollection')}
      </button>
    );
  }
  return (
    <form
      data-share-collection-new-form=""
      className="mt-1 flex items-center gap-2 px-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim()) return;
        void createCollection(title).then((done) => {
          if (done) {
            setTitle('');
            setOpen(false);
          }
        });
      }}
    >
      <label htmlFor={id} className="sr-only">
        {t('newCollectionTitle')}
      </label>
      <TextInput
        id={id}
        autoFocus
        value={title}
        placeholder={t('newCollectionTitle')}
        className="h-8 min-w-0 flex-1 text-[13px]"
        onChange={(event) => setTitle(event.target.value)}
      />
      <Button type="submit" size="lg" variant="primary" disabled={!title.trim() || !!busy} data-share-collection-create="">
        {busy === 'new' ? <LoaderCircle className="size-3.5 animate-spin" /> : t('createCollection')}
      </Button>
    </form>
  );
}

/** The picker, or the row that opens it. */
export function CollectionsPicker() {
  const boot = useBoot();
  const picker = useShell((state) => state.sharing.collections);
  if (picker.step === 'missing') return null;
  if (picker.step === 'closed') {
    return (
      <div className="mt-2">
        <button type="button" data-share-add-collection="" className="inline-flex items-center gap-1.5 text-accent hover:underline" onClick={() => void openCollections()}>
          <Library className="size-3.5" />
          {t('addToCollection')}
        </button>
      </div>
    );
  }
  return (
    <section data-share-collections-picker={picker.step} className="mt-2 rounded-xl border border-line p-2">
      <div className="flex items-center gap-2 px-1.5 pb-1">
        <Library className="size-3.5 shrink-0 text-fg-muted" />
        <span className="min-w-0 flex-1 font-medium">{t('collectionsTitle')}</span>
        <IconButton label={t('close')} size="sm" noTooltip data-share-collections-done="" icon={<X className="size-3.5" />} onClick={() => closeCollections()} />
      </div>
      {picker.step === 'loading' ? (
        <div role="status" className="flex items-center gap-2 px-1.5 py-2 text-xs text-fg-muted">
          <LoaderCircle className="size-3.5 animate-spin" />
          {t('loading')}
        </div>
      ) : picker.step === 'failed' ? (
        <div role="alert" className="px-1.5 py-2 text-xs text-danger">
          {picker.error}
        </div>
      ) : (
        <>
          <div className={cn('max-h-56 overflow-auto', !picker.list.length && 'hidden')}>
            {picker.list.map((collection) => (
              <Row key={collection.id} collection={collection} id={boot.id} />
            ))}
          </div>
          {!picker.list.length ? <p className="m-0 px-1.5 py-1 text-xs text-fg-muted">{t('collectionsNone')}</p> : null}
          {picker.error ? (
            <div role="alert" className="px-1.5 py-1 text-xs text-danger">
              {picker.error}
            </div>
          ) : null}
          <NewCollection />
        </>
      )}
    </section>
  );
}

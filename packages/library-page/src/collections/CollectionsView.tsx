/**
 * The Collections tab (the store's `collection`): the grid of the person's collections (cover, title, how many
 * artifacts, where it is shared, how many wait to be added) with New collection, or one collection's page: its title
 * and description, its artifacts in order by section (open, hide from shared copies, move up and down, move to a
 * section, remove; reordered by dragging too), its sections, the artifacts waiting to be added, Add artifacts, and its
 * sharing (CollectionSharing.tsx). Each change shows at once and is one call of the daemon's `collections.items` or
 * `collections.update`; a refused change goes back and says why.
 */
import { projectName, type CollectionFollow, type CollectionItemView, type CollectionShareView, type CollectionView } from '@openartifactsai/protocol';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Menu } from '../components/Menu.tsx';
import { Preview } from '../components/Preview.tsx';
import { usePageEnv } from '../env.tsx';
import { siteLabel } from '../filters.ts';
import { isKey, type Translate } from '../i18n.ts';
import { errorCode, type PageArtifact } from '../library/routes.ts';
import { ArtifactsIcon, Icon, ICON, TypeIcon, typeStyle } from '../look.tsx';
import { SettingsNote } from '../settings/primitives.tsx';
import { Tag } from '../settings/shared.tsx';
import { usePage } from '../store.ts';
import { CollectionSharing } from './CollectionSharing.tsx';
import { AddArtifactsDialog, CoverDialog, DetailsDialog, FollowDialog, NewCollectionDialog } from './dialogs.tsx';
import {
  addedNote,
  canStep,
  cleanSection,
  countText,
  coverOf,
  groupBySection,
  itemsBody,
  leftOutReason,
  moveItem,
  moveSection,
  moveStep,
  placeOf,
  removeSection,
  renameSection,
  sectionProblem,
  setHidden,
  sharedSites,
  toSection,
} from './logic.ts';
import { typeNameOf } from '../settings/logic/usage.ts';
import { AskDialog, CollectionCover, errorText, NameDialog, useArtifactsById, useCollectionsApi } from './shared.tsx';

/** The drag's data type: an artifact of the collection being moved. */
const DRAG_TYPE = 'application/x-open-artifacts-collection-item';

/** A type's short name: the page's word for it, else the library's title without its bracketed part ("Page"). */
function typeName(t: Translate, id: string, title?: string): string {
  const key = `type.${id}`;
  return typeNameOf(isKey(key) ? t(key) : title, id);
}

/** Where a site is called in the page's words. */
const label = (t: Translate) => (site: string) => siteLabel(t, site);

// ---- the grid ---------------------------------------------------------------------------------------------------------

function CollectionCard({ t, collection, byId, onOpen }: { t: Translate; collection: CollectionView; byId: Map<string, PageArtifact>; onOpen(): void }) {
  const cover = coverOf(collection);
  const coverType = cover ? byId.get(cover)?.type : undefined;
  const sites = sharedSites(collection);
  const waiting = collection.suggested.length;
  return (
    <li className="oa-item oa-col-card" data-collection={collection.id} style={coverType ? typeStyle(coverType) : undefined}>
      <button type="button" className="oa-card" onClick={onOpen} aria-label={collection.title}>
        <span className="oa-preview-wrap" style={{ display: 'block', position: 'relative', width: '100%' }}>
          <CollectionCover collection={collection} byId={byId} />
          {waiting > 0 && (
            <span className="oa-col-waiting" title={t('col.waitingTip')} data-testid="collection-waiting">
              {t('col.waiting', { count: String(waiting) })}
            </span>
          )}
        </span>
        <span className="oa-info">
          <span className="oa-glyph oa-col-glyph">
            <Icon d={ICON.collection} size={18} />
          </span>
          <span className="oa-text">
            <span className="oa-name">{collection.title}</span>
            <span className="oa-meta" title={[countText(t, collection.items.length), sites.length ? t('col.sharedOn', { sites: sites.map(label(t)).join(t('col.listSep')) }) : ''].filter(Boolean).join(' · ')}>
              {countText(t, collection.items.length)}
              {sites.length > 0 && (
                <span className="oa-col-shared" data-shared-on={sites.join(' ')}>
                  {' · '}
                  {t('col.sharedOn', { sites: sites.map(label(t)).join(t('col.listSep')) })}
                </span>
              )}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

function CollectionGrid({ t }: { t: Translate }) {
  const list = usePage((s) => s.collectionList);
  const error = usePage((s) => s.collectionsError);
  const ask = usePage((s) => s.askCollections);
  const openCollections = usePage((s) => s.openCollections);
  const byId = useArtifactsById();
  const [creating, setCreating] = useState(false);
  // The grid reads the list again when it opens: an agent's collections show without waiting for the library to change.
  useEffect(() => ask(), [ask]);
  const newButton = (
    <button type="button" className="oa-btn" data-primary="true" data-testid="collection-new" onClick={() => setCreating(true)}>
      <Icon d={ICON.plus} size={14} />
      {t('col.new')}
    </button>
  );
  let body: ReactNode;
  if (list === null) {
    body = error ? (
      <div className="oa-empty" role="alert">
        <p>{t('col.loadFailed', { error })}</p>
        <button type="button" className="oa-retry" onClick={ask}>
          {t('load.retry')}
        </button>
      </div>
    ) : (
      <ul className="oa-grid oa-skeleton" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="oa-item">
            <div className="oa-card">
              <div className="oa-preview" />
              <div className="oa-line" />
            </div>
          </li>
        ))}
      </ul>
    );
  } else if (list.length === 0) {
    body = (
      <div className="oa-empty" data-testid="collections-empty">
        <Icon d={ICON.collection} size={28} />
        <h2>{t('col.emptyTitle')}</h2>
        <p>{t('col.emptyBody')}</p>
        <div className="oa-col-empty-act">{newButton}</div>
      </div>
    );
  } else {
    body = (
      <ul className="oa-grid" data-testid="collections-grid">
        {list.map((collection) => (
          <CollectionCard key={collection.id} t={t} collection={collection} byId={byId} onOpen={() => openCollections(collection.id)} />
        ))}
      </ul>
    );
  }
  return (
    <div className="oa-col" data-testid="collections-view" data-view="grid">
      {list !== null && list.length > 0 && <div className="oa-col-grid-head">{newButton}</div>}
      {body}
      {creating && (
        <NewCollectionDialog
          t={t}
          onClose={() => setCreating(false)}
          onCreated={(collection) => {
            setCreating(false);
            ask();
            openCollections(collection.id);
          }}
        />
      )}
    </div>
  );
}

// ---- one collection ---------------------------------------------------------------------------------------------------

/** What a row says of where its artifact stands: hidden, missing, and on each site the collection is shared on. */
function ItemMarks({ t, item }: { t: Translate; item: CollectionItemView }) {
  const marks: ReactNode[] = [];
  if (item.hidden)
    marks.push(
      <Tag key="hidden" title={t('col.item.hiddenTip')}>
        <span data-mark="hidden">{t('col.item.hidden')}</span>
      </Tag>,
    );
  if (!item.summary)
    marks.push(
      <Tag key="missing" tone="warning">
        <span data-mark="missing">{t('col.item.missing')}</span>
      </Tag>,
    );
  for (const [site, state] of Object.entries(item.shared ?? {})) {
    const name = siteLabel(t, site);
    if (state.state === 'waiting')
      marks.push(
        <Tag key={site} tone="accent">
          <span data-mark="waiting" data-site={site}>
            {t('col.item.waiting', { site: name })}
          </span>
        </Tag>,
      );
    else if (state.state === 'left_out' && state.reason?.code !== 'hidden' && state.reason?.code !== 'missing')
      marks.push(
        <Tag key={site} tone="warning" title={state.reason?.message}>
          <span data-mark="left_out" data-site={site}>
            {t('col.item.leftOut', { site: name, reason: leftOutReason(t, state.reason?.code ?? '', state.reason?.message ?? '') })}
          </span>
        </Tag>,
      );
    else if (state.state === 'on' && state.behind)
      marks.push(
        <Tag key={site}>
          <span data-mark="behind" data-site={site}>
            {t('col.item.behind', { site: name })}
          </span>
        </Tag>,
      );
  }
  return marks.length ? <span className="oa-col-marks">{marks}</span> : null;
}

/** Where a dragged artifact would land: before an index of a section's group. */
interface Drop {
  section: string | null;
  index: number;
}

function ItemRow({
  t,
  item,
  artifact,
  index,
  section,
  isCover,
  menuOpen,
  drop,
  onOpen,
  onHide,
  onMenu,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
}: {
  t: Translate;
  item: CollectionItemView;
  artifact: PageArtifact | undefined;
  index: number;
  section: string | null;
  isCover: boolean;
  menuOpen: boolean;
  drop: 'before' | 'after' | null;
  onOpen(): void;
  onHide(): void;
  onMenu(anchor: HTMLElement): void;
  onDragStart(event: DragEvent<HTMLLIElement>): void;
  onDragEnd(): void;
  onDragOver(event: DragEvent<HTMLLIElement>, at: Drop): void;
  onDrop(event: DragEvent<HTMLLIElement>): void;
}) {
  const summary = item.summary;
  const title = summary?.title ?? artifact?.title ?? t('col.item.missingTitle');
  const type = summary?.type ?? artifact?.type ?? '';
  const project = artifact?.project ? projectName(artifact.project) : '';
  const hideLabel = item.hidden ? t('col.item.unhide') : t('col.item.hide');
  return (
    <li
      className="oa-col-row"
      data-artifact={item.artifact}
      data-hidden={item.hidden ? 'true' : undefined}
      data-missing={summary ? undefined : 'true'}
      data-menu={menuOpen}
      data-drop={drop ?? undefined}
      draggable
      style={type ? typeStyle(type) : undefined}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        onDragOver(event, { section, index: event.clientY < box.top + box.height / 2 ? index : index + 1 });
      }}
      onDrop={onDrop}
    >
      <span className="oa-col-handle" title={t('col.item.drag')} aria-hidden="true">
        <Icon d={ICON.drag} size={14} />
      </span>
      <span className="oa-col-thumb" aria-hidden="true">
        {artifact ? <Preview artifact={artifact} /> : <span className="oa-preview oa-col-blank" />}
      </span>
      <span className="oa-col-row-text">
        <button type="button" className="oa-col-row-title" data-testid="collection-item-open" disabled={!summary} onClick={onOpen} title={title}>
          {title}
        </button>
        <span className="oa-col-row-meta">
          {type && (
            <span className="oa-col-type">
              <TypeIcon type={type} size={12} />
              {typeName(t, type, artifact?.typeTitle)}
            </span>
          )}
          {project && <span>{project}</span>}
          {isCover && <Tag tone="accent">{t('col.item.cover')}</Tag>}
        </span>
        <ItemMarks t={t} item={item} />
      </span>
      <span className="oa-col-row-tools">
        <button type="button" className="oa-set-icon-btn oa-col-hide" aria-pressed={!!item.hidden} aria-label={`${hideLabel}: ${title}`} title={`${hideLabel}. ${t('col.item.hiddenTip')}`} data-testid="collection-item-hide" onClick={onHide}>
          <Icon d={item.hidden ? ICON.hide : ICON.show} size={16} />
        </button>
        <button
          type="button"
          className="oa-set-icon-btn"
          aria-label={t('col.item.menu', { title })}
          title={t('col.item.menu', { title })}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          data-testid="collection-item-menu"
          onClick={(event) => onMenu(event.currentTarget)}
        >
          <Icon d={ICON.more} size={16} />
        </button>
      </span>
    </li>
  );
}

/** What is open over a collection's page. */
type Open =
  | { kind: 'details' | 'cover' | 'follow' | 'delete' | 'add' | 'newSection' }
  | { kind: 'renameSection'; name: string }
  | { kind: 'menu'; anchor: HTMLElement }
  | { kind: 'itemMenu'; anchor: HTMLElement; artifact: string }
  | { kind: 'sectionMenu'; anchor: HTMLElement; name: string };

/** Deleting a collection; the daemon refuses one that is shared, and the dialog says so with the way out. */
function DeleteDialog({ t, collection, onClose, onDeleted, onGoShare }: { t: Translate; collection: CollectionView; onClose(): void; onDeleted(): void; onGoShare(): void }) {
  const api = useCollectionsApi();
  const [refusal, setRefusal] = useState<{ text: string; shared: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const title = t('col.deleteTitle', { title: collection.title });
  const run = async () => {
    setBusy(true);
    try {
      await api.call('collections.delete', { body: { id: collection.id } });
      onDeleted();
    } catch (failure) {
      setRefusal({ text: errorText(failure), shared: errorCode(failure) === 'collection_shared' || sharedSites(collection).length > 0 });
      setBusy(false);
    }
  };
  return (
    <AskDialog t={t} title={title} confirm={t('col.deleteConfirm')} danger busy={busy || !!refusal} testId="collection-delete-dialog" onClose={onClose} onConfirm={() => void run()}>
      <p>{t('col.deleteBody')}</p>
      {refusal && (
        <div className="oa-col-refusal" data-testid="collection-delete-refusal">
          <SettingsNote tone="danger">{refusal.text}</SettingsNote>
          {refusal.shared && (
            <p>
              {t('col.deleteShared')}{' '}
              <button type="button" className="oa-col-link-btn" data-testid="collection-delete-go-share" onClick={onGoShare}>
                {t('col.deleteGoShare')}
              </button>
            </p>
          )}
        </div>
      )}
    </AskDialog>
  );
}

/** Whether the page is narrower than this: the sharing cards then go under the artifacts. */
const NARROW_PAGE = 900;

function CollectionPage({ t, id }: { t: Translate; id: string }) {
  const api = useCollectionsApi();
  const changes = usePage((s) => s.changes);
  const ask = usePage((s) => s.askCollections);
  const openCollections = usePage((s) => s.openCollections);
  const open = usePage((s) => s.open);
  const showToast = usePage((s) => s.showToast);
  const byId = useArtifactsById();
  const [answer, setAnswer] = useState<CollectionShareView | null>(null);
  const [loadError, setLoadError] = useState<{ text: string; code: string } | null>(null);
  const [failure, setFailure] = useState('');
  const [said, setSaid] = useState('');
  const [over, setOver] = useState<Open | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [focus, setFocus] = useState<{ artifact: string | null; what: 'menu' | 'title' | 'add' } | null>(null);
  const [narrow, setNarrow] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const sharingRef = useRef<HTMLDivElement>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);
  const freshRead = useRef(false);

  const load = useCallback(
    async (fresh = false) => {
      const run = ++latest.current;
      try {
        const out = await api.call<CollectionShareView>('collections.share.status', { query: { id, ...(fresh ? { fresh: '1' } : {}) } });
        if (run !== latest.current) return;
        setAnswer(out);
        setLoadError(null);
        // Once per visit, its shares are read from their sites: one the site ended shows as ended.
        if (!fresh && !freshRead.current && Object.keys(out.collection.shares ?? {}).length) {
          freshRead.current = true;
          void load(true);
        }
      } catch (error) {
        if (run !== latest.current) return;
        setLoadError({ text: errorText(error), code: errorCode(error) });
      }
    },
    [api, id],
  );
  useEffect(() => {
    freshRead.current = false;
    setAnswer(null);
    setLoadError(null);
  }, [id]);
  useEffect(() => {
    void load();
  }, [load, changes]);
  // The daemon's word of this collection: read it again when it changed, take a send's progress as it comes. One that
  // was removed is not read again (its status answers 404); the page that removed it has left it already.
  const collectionEvent = usePage((s) => s.collectionEvent);
  useEffect(() => {
    const event = collectionEvent?.event;
    if (!event || event.id !== id) return;
    if (event.type === 'collections/progress') setAnswer((now) => (now ? { ...now, progress: { ...now.progress, [event.site]: event.progress } } : now));
    else if (!event.removed) void load();
  }, [collectionEvent, id, load]);

  useLayoutEffect(() => {
    const page = root.current?.closest('.oa-page') ?? root.current;
    if (!page) return;
    const measure = () => setNarrow(page.getBoundingClientRect().width < NARROW_PAGE);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    return () => observer.disconnect();
  }, [answer !== null]);

  // The keyboard goes back to a row after a move (its menu button), or to the next row after a removal.
  useEffect(() => {
    if (!focus || !root.current) return;
    const row = focus.artifact ? root.current.querySelector<HTMLElement>(`.oa-col-row[data-artifact="${CSS.escape(focus.artifact)}"]`) : null;
    const target =
      focus.what === 'add' || !row
        ? root.current.querySelector<HTMLElement>('[data-testid=collection-add]')
        : row.querySelector<HTMLElement>(focus.what === 'menu' ? '[data-testid=collection-item-menu]' : '[data-testid=collection-item-open]');
    target?.focus();
    setFocus(null);
  }, [focus, answer]);

  const collection = answer?.collection ?? null;

  /**
   * One change: shown at once (`next`), then sent; the daemon's answer replaces it. A refused one goes back to what
   * was there before, the page reads the collection again, and says why. Changes go one after another.
   */
  const change = (next: CollectionView, send: () => Promise<{ collection: CollectionView } | CollectionShareView>) => {
    const before = collection;
    setFailure('');
    setSaid('');
    setAnswer((now) => (now ? { ...now, collection: next } : now));
    queue.current = queue.current.then(async () => {
      try {
        const out = await send();
        setAnswer((now) => (now ? { ...now, collection: out.collection } : now));
        ask();
      } catch (error) {
        if (before) setAnswer((now) => (now ? { ...now, collection: before } : now));
        setFailure(t('col.changeFailed', { error: errorText(error) }));
        void load();
      }
    });
    return queue.current;
  };

  if (!collection) {
    if (loadError) {
      return (
        <div className="oa-col" data-testid="collections-view" data-view="collection" data-state="failed">
          <BackLink t={t} onBack={() => openCollections()} />
          <div className="oa-empty" role="alert">
            <p>{loadError.code === 'collection_unknown' ? t('col.gone') : t('col.loadFailed', { error: loadError.text })}</p>
            {loadError.code !== 'collection_unknown' && (
              <button type="button" className="oa-retry" onClick={() => void load()}>
                {t('load.retry')}
              </button>
            )}
          </div>
        </div>
      );
    }
    return (
      <div className="oa-col" data-testid="collections-view" data-view="collection" data-state="loading">
        <BackLink t={t} onBack={() => openCollections()} />
        <p className="oa-set-loading" role="status">
          <span className="oa-spinner" aria-hidden="true" />
          {t('col.loading')}
        </p>
      </div>
    );
  }

  const sections = collection.sections ?? [];
  const groups = groupBySection(collection.items, sections);
  const cover = coverOf(collection);
  const sites = sharedSites(collection);
  const itemsCall = (items: CollectionItemView[]) => () => api.call<{ collection: CollectionView }>('collections.items', { body: { id, items: itemsBody(items, sections) } });
  const withItems = (items: CollectionItemView[], more: Partial<CollectionView> = {}): CollectionView => ({ ...collection, ...more, items });
  const update = (body: Record<string, unknown>, more: Partial<CollectionView>) =>
    change({ ...collection, ...more }, () => api.call<{ collection: CollectionView }>('collections.update', { body: { id, ...body } }));

  const moveTo = (artifact: string, at: Drop) => {
    const from = placeOf(collection.items, sections, artifact);
    if (!from) return;
    // Dropped below itself in its own group: counted without it.
    const index = from.section === at.section && at.index > from.index ? at.index - 1 : at.index;
    if (from.section === at.section && index === from.index) return;
    const items = moveItem(collection.items, sections, artifact, at.section, index);
    void change(withItems(items), itemsCall(items));
  };
  const step = (artifact: string, by: -1 | 1) => {
    const items = moveStep(collection.items, sections, artifact, by);
    if (!items) return;
    setFocus({ artifact, what: 'menu' });
    void change(withItems(items), itemsCall(items));
  };
  const hide = (artifact: string, hidden: boolean) => {
    const items = setHidden(collection.items, artifact, hidden);
    void change(withItems(items), itemsCall(items));
  };
  const moveToSection = (artifact: string, section: string | null) => {
    const items = toSection(collection.items, sections, artifact, section);
    setFocus({ artifact, what: 'menu' });
    void change(withItems(items), itemsCall(items));
  };
  const remove = (artifact: string) => {
    const shown = groups.flatMap((g) => g.items);
    const at = shown.findIndex((item) => item.artifact === artifact);
    const next = shown[at + 1] ?? shown[at - 1] ?? null;
    const title = collection.items.find((item) => item.artifact === artifact)?.summary?.title ?? artifact;
    setFocus({ artifact: next?.artifact ?? null, what: next ? 'title' : 'add' });
    void change(
      withItems(
        collection.items.filter((item) => item.artifact !== artifact),
        collection.cover === artifact ? { cover: undefined } : {},
      ),
      () => api.call('collections.items', { body: { id, remove: [artifact] } }),
    ).then(() => setSaid(t('col.item.removed', { title })));
  };
  const summaryOf = (artifact: string): CollectionItemView['summary'] => {
    const known = byId.get(artifact) ?? null;
    const suggested = collection.suggested.find((s) => s.id === artifact);
    return suggested ?? (known ? { id: known.id, title: known.title, type: known.type, updatedAt: known.updatedAt, shares: [] } : null);
  };
  const add = (ids: string[], section: string | null) => {
    const at = new Date().toISOString();
    const items = [...collection.items, ...ids.filter((a) => !collection.items.some((item) => item.artifact === a)).map((artifact) => ({ artifact, added_at: at, summary: summaryOf(artifact), ...(section ? { section } : {}) }))];
    void change({ ...collection, items, suggested: collection.suggested.filter((s) => !ids.includes(s.id)) }, () =>
      api.call('collections.items', { body: { id, add: ids, ...(section ? { section } : {}) } }),
    ).then(() => sites.length && setSaid(addedNote(t, sites, label(t), (site) => collection.shares[site]?.auto === true)));
  };
  const dismiss = (ids: string[]) => {
    void change({ ...collection, suggested: collection.suggested.filter((s) => !ids.includes(s.id)) }, () => api.call('collections.items', { body: { id, dismiss: ids } }));
  };
  const addSection = (name: string) => update({ sections: [...sections, cleanSection(name)] }, { sections: [...sections, cleanSection(name)] });
  const renameTo = (from: string, to: string) => {
    const plan = renameSection(collection.items, sections, from, to);
    // One call: the daemon renames it in place, its artifacts staying in it.
    void change(withItems(plan.items, { sections: plan.sections }), () => api.call('collections.update', { body: { id, renameSection: { from, to: cleanSection(to) } } }));
  };
  const dropSection = (name: string) => {
    const plan = removeSection(collection.items, sections, name);
    void change(withItems(plan.items, { sections: plan.sections }), () => api.call('collections.update', { body: { id, sections: plan.sections } })).then(() =>
      setSaid(t('col.section.removed', { name })),
    );
  };
  const shiftSection = (name: string, by: -1 | 1) => {
    const next = moveSection(sections, name, by);
    if (next) void update({ sections: next }, { sections: next });
  };

  // ---- drag and drop -----------------------------------------------------------------------------------------------
  const onDragStart = (artifact: string) => (event: DragEvent<HTMLLIElement>) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(DRAG_TYPE, artifact);
    event.dataTransfer.setData('text/plain', collection.items.find((item) => item.artifact === artifact)?.summary?.title ?? artifact);
    setDragging(artifact);
  };
  const onDragEnd = () => {
    setDragging(null);
    setDrop(null);
  };
  const over_ = (event: DragEvent<HTMLElement>, at: Drop) => {
    if (!dragging || ![...event.dataTransfer.types].includes(DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (drop?.section !== at.section || drop.index !== at.index) setDrop(at);
  };
  const onDrop = (event: DragEvent<HTMLElement>) => {
    const artifact = event.dataTransfer.getData(DRAG_TYPE) || dragging;
    if (!artifact || !drop) return;
    event.preventDefault();
    const at = drop;
    onDragEnd();
    moveTo(artifact, at);
  };

  const itemMenu = over?.kind === 'itemMenu' ? collection.items.find((item) => item.artifact === over.artifact) : undefined;
  const menuItem = (key: string, text: string, run: () => void, extra: { danger?: boolean; disabled?: boolean; icon?: ReactNode; role?: string; checked?: boolean } = {}) => (
    <button
      key={key}
      type="button"
      className="oa-menu-item"
      role={extra.role ?? 'menuitem'}
      data-action={key}
      disabled={extra.disabled}
      {...(extra.role === 'menuitemradio' ? { 'aria-checked': !!extra.checked } : {})}
      {...(extra.danger ? { 'data-danger': 'true' } : {})}
      onClick={() => {
        setOver(null);
        run();
      }}
    >
      {extra.icon !== undefined ? <Icon d={extra.icon} /> : null}
      <span className="oa-menu-label">{text}</span>
      {extra.role === 'menuitemradio' && extra.checked && (
        <span className="oa-tick">
          <Icon d={ICON.tick} />
        </span>
      )}
    </button>
  );

  const sourceName = collection.source?.kind === 'project' ? projectName(collection.source.project) : collection.source?.kind === 'session' ? collection.source.session : '';
  const followWord = { suggest: 'col.followLine.suggest', auto: 'col.followLine.auto', off: 'col.followLine.off' } as const;
  const main = (
    <div className="oa-col-main">
      {collection.suggested.length > 0 && (
        <section className="oa-col-suggested" data-testid="collection-suggested" aria-labelledby="oa-col-sugg-title">
          <div className="oa-col-suggested-head">
            <h3 id="oa-col-sugg-title">{t('col.sugg.title', { count: String(collection.suggested.length) })}</h3>
            <button type="button" className="oa-set-btn" data-testid="collection-suggested-add-all" onClick={() => add(collection.suggested.map((s) => s.id), null)}>
              {t('col.sugg.addAll')}
            </button>
          </div>
          <p className="oa-set-hint">{sourceName ? t('col.sugg.bodySource', { source: sourceName }) : t('col.sugg.body')}</p>
          <ul className="oa-col-suggested-list">
            {collection.suggested.map((s) => (
              <li key={s.id} data-artifact={s.id} data-source={(s as { source?: string }).source ?? ''} style={typeStyle(s.type)}>
                <span className="oa-menu-glyph">
                  <TypeIcon type={s.type} size={16} />
                </span>
                <span className="oa-col-choice-label">
                  {s.title}
                  {(s as { source?: string }).source === 'agent' && (
                    <span className="oa-set-muted" data-testid="collection-suggested-agent">
                      {' · '}
                      {t('col.sugg.fromAgent')}
                    </span>
                  )}
                </span>
                <button type="button" className="oa-set-btn" data-variant="primary" data-testid="collection-suggested-add" onClick={() => add([s.id], null)}>
                  {t('col.sugg.add')}
                </button>
                <button type="button" className="oa-set-btn" data-variant="quiet" data-testid="collection-suggested-dismiss" onClick={() => dismiss([s.id])}>
                  {t('col.sugg.dismiss')}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {failure && (
        <SettingsNote tone="danger" data-testid="collection-failure">
          {failure}
        </SettingsNote>
      )}
      {said && (
        <SettingsNote tone="success" role="status" data-testid="collection-said">
          {said}
        </SettingsNote>
      )}
      {collection.items.length === 0 && sections.length === 0 ? (
        <div className="oa-empty oa-col-items-empty">
          <ArtifactsIcon size={24} />
          <p>{t('col.itemsEmpty')}</p>
        </div>
      ) : (
        <div className="oa-col-items" data-testid="collection-items" data-dragging={dragging ? 'true' : undefined}>
          {groups.map((group) => {
            const named = group.section !== null;
            const showHead = named || sections.length > 0;
            if (!named && group.items.length === 0 && !dragging) return null;
            const s = group.section;
            return (
              <section key={s ?? ''} className="oa-col-group" data-section={s ?? ''} aria-label={s ?? t('col.noSection')}>
                {showHead && (
                  <header className="oa-col-group-head" onDragOver={(event) => over_(event, { section: s, index: 0 })} onDrop={onDrop}>
                    <h3>{s ?? t('col.noSection')}</h3>
                    {s !== null && (
                      <button
                        type="button"
                        className="oa-set-icon-btn"
                        aria-label={t('col.section.menu', { name: s })}
                        title={t('col.section.menu', { name: s })}
                        aria-haspopup="menu"
                        aria-expanded={over?.kind === 'sectionMenu' && over.name === s}
                        data-testid="collection-section-menu"
                        onClick={(event) => setOver({ kind: 'sectionMenu', anchor: event.currentTarget, name: s })}
                      >
                        <Icon d={ICON.more} size={16} />
                      </button>
                    )}
                  </header>
                )}
                {group.items.length > 0 ? (
                  <ul className="oa-col-rows">
                    {group.items.map((item, index) => (
                      <ItemRow
                        key={item.artifact}
                        t={t}
                        item={item}
                        artifact={byId.get(item.artifact)}
                        index={index}
                        section={s}
                        isCover={cover === item.artifact && !!collection.cover}
                        menuOpen={over?.kind === 'itemMenu' && over.artifact === item.artifact}
                        drop={drop && drop.section === s && dragging !== item.artifact ? (drop.index === index ? 'before' : drop.index === index + 1 && index === group.items.length - 1 ? 'after' : null) : null}
                        onOpen={() => {
                          const artifact = byId.get(item.artifact);
                          if (artifact) void open(artifact);
                        }}
                        onHide={() => hide(item.artifact, !item.hidden)}
                        onMenu={(anchor) => setOver((now) => (now?.kind === 'itemMenu' && now.artifact === item.artifact ? null : { kind: 'itemMenu', anchor, artifact: item.artifact }))}
                        onDragStart={onDragStart(item.artifact)}
                        onDragEnd={onDragEnd}
                        onDragOver={(event, place) => over_(event, place)}
                        onDrop={onDrop}
                      />
                    ))}
                  </ul>
                ) : (
                  <div className="oa-col-drop-empty" data-drop={drop?.section === s ? 'before' : undefined} onDragOver={(event) => over_(event, { section: s, index: 0 })} onDrop={onDrop}>
                    {t('col.section.empty')}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div ref={root} className="oa-col" data-testid="collections-view" data-view="collection" data-collection={collection.id} data-narrow={narrow}>
      <BackLink t={t} onBack={() => openCollections()} />
      <header className="oa-col-head">
        <div className="oa-col-head-text">
          <div className="oa-col-title-row">
            <h2 className="oa-col-title" data-testid="collection-title">
              {collection.title}
            </h2>
            <button type="button" className="oa-set-icon-btn" aria-label={t('col.titleEdit')} title={t('col.titleEdit')} data-testid="collection-edit" onClick={() => setOver({ kind: 'details' })}>
              <Icon d={ICON.rename} size={14} />
            </button>
          </div>
          {collection.description ? (
            <p className="oa-col-description" data-testid="collection-description">
              {collection.description}
            </p>
          ) : (
            <button type="button" className="oa-col-link-btn" onClick={() => setOver({ kind: 'details' })}>
              {t('col.descriptionAdd')}
            </button>
          )}
          <p className="oa-col-meta">
            {countText(t, collection.items.length)}
            {sourceName && (
              <>
                {' · '}
                <span title={collection.source?.kind === 'project' ? collection.source.project : undefined}>{t('col.source.line', { name: sourceName })}</span>
                {' · '}
                {t(followWord[collection.follow])}
              </>
            )}
          </p>
        </div>
        <div className="oa-col-head-tools">
          <button type="button" className="oa-set-btn" data-variant="primary" data-testid="collection-add" onClick={() => setOver({ kind: 'add' })}>
            <Icon d={ICON.plus} size={14} />
            {t('col.add')}
          </button>
          <button type="button" className="oa-set-btn" data-testid="collection-add-section" onClick={() => setOver({ kind: 'newSection' })}>
            {t('col.addSection')}
          </button>
          <button
            type="button"
            className="oa-set-icon-btn oa-col-more"
            aria-label={t('col.more')}
            title={t('col.more')}
            aria-haspopup="menu"
            aria-expanded={over?.kind === 'menu'}
            data-testid="collection-menu"
            onClick={(event) => setOver({ kind: 'menu', anchor: event.currentTarget })}
          >
            <Icon d={ICON.more} size={16} />
          </button>
        </div>
      </header>
      <div className="oa-col-layout">
        {main}
        <div className="oa-col-side" ref={sharingRef}>
          <CollectionSharing t={t} answer={answer!} onAnswer={setAnswer} refresh={() => void load()} />
        </div>
      </div>

      {over?.kind === 'menu' && (
        <Menu anchor={over.anchor} label={t('col.more')} onClose={() => setOver(null)}>
          {menuItem('cover', t('col.cover'), () => setOver({ kind: 'cover' }), { disabled: !collection.items.some((item) => item.summary) })}
          {menuItem('follow', t('col.followMenu'), () => setOver({ kind: 'follow' }))}
          <div className="oa-menu-rule" role="separator" />
          {menuItem('delete', t('col.delete'), () => setOver({ kind: 'delete' }), { danger: true, icon: ICON.trash })}
        </Menu>
      )}
      {over?.kind === 'itemMenu' && itemMenu && (
        <Menu anchor={over.anchor} label={t('col.item.menu', { title: itemMenu.summary?.title ?? itemMenu.artifact })} onClose={() => setOver(null)}>
          {menuItem(
            'open',
            t('col.item.open'),
            () => {
              const artifact = byId.get(itemMenu.artifact);
              if (artifact) void open(artifact);
            },
            { disabled: !itemMenu.summary || !byId.has(itemMenu.artifact) },
          )}
          {menuItem('up', t('col.item.up'), () => step(itemMenu.artifact, -1), { disabled: !canStep(collection.items, sections, itemMenu.artifact).up, icon: ICON.up })}
          {menuItem('down', t('col.item.down'), () => step(itemMenu.artifact, 1), { disabled: !canStep(collection.items, sections, itemMenu.artifact).down, icon: ICON.down })}
          {sections.length > 0 && (
            <>
              <div className="oa-menu-rule" role="separator" />
              <div className="oa-menu-heading" role="presentation">
                {t('col.item.moveTo')}
              </div>
              {[null, ...sections].map((name) =>
                menuItem(`section:${name ?? ''}`, name ?? t('col.noSection'), () => moveToSection(itemMenu.artifact, name), {
                  role: 'menuitemradio',
                  checked: (placeOf(collection.items, sections, itemMenu.artifact)?.section ?? null) === name,
                }),
              )}
            </>
          )}
          <div className="oa-menu-rule" role="separator" />
          {menuItem(itemMenu.hidden ? 'unhide' : 'hide', itemMenu.hidden ? t('col.item.unhide') : t('col.item.hide'), () => hide(itemMenu.artifact, !itemMenu.hidden), { icon: itemMenu.hidden ? ICON.show : ICON.hide })}
          <div className="oa-menu-rule" role="separator" />
          {menuItem('remove', t('col.item.remove'), () => remove(itemMenu.artifact), { danger: true, icon: ICON.trash })}
        </Menu>
      )}
      {over?.kind === 'sectionMenu' && (
        <Menu anchor={over.anchor} label={t('col.section.menu', { name: over.name })} onClose={() => setOver(null)}>
          {menuItem('rename', t('col.section.rename'), () => setOver({ kind: 'renameSection', name: over.name }), { icon: ICON.rename })}
          {menuItem('up', t('col.section.up'), () => shiftSection(over.name, -1), { disabled: sections.indexOf(over.name) <= 0, icon: ICON.up })}
          {menuItem('down', t('col.section.down'), () => shiftSection(over.name, 1), { disabled: sections.indexOf(over.name) >= sections.length - 1, icon: ICON.down })}
          <div className="oa-menu-rule" role="separator" />
          {menuItem('remove', t('col.section.remove'), () => dropSection(over.name), { danger: true, icon: ICON.trash })}
        </Menu>
      )}
      {over?.kind === 'details' && (
        <DetailsDialog
          t={t}
          collection={collection}
          onClose={() => setOver(null)}
          onSave={(edit) => {
            setOver(null);
            void update(edit, { ...edit, ...(edit.description === '' ? { description: undefined } : {}) });
          }}
        />
      )}
      {over?.kind === 'cover' && (
        <CoverDialog
          t={t}
          collection={collection}
          onClose={() => setOver(null)}
          onSave={(next) => {
            setOver(null);
            void update({ cover: next }, { cover: next ?? undefined });
          }}
        />
      )}
      {over?.kind === 'follow' && (
        <FollowDialog
          t={t}
          collection={collection}
          onClose={() => setOver(null)}
          onSave={(follow: CollectionFollow) => {
            setOver(null);
            void update({ follow }, { follow });
          }}
        />
      )}
      {over?.kind === 'add' && (
        <AddArtifactsDialog
          t={t}
          collection={collection}
          onClose={() => setOver(null)}
          onAdd={(ids, section) => {
            setOver(null);
            add(ids, section);
          }}
        />
      )}
      {over?.kind === 'newSection' && (
        <NameDialog
          t={t}
          title={t('col.addSection')}
          label={t('col.section.name')}
          save={t('col.addSection')}
          testId="collection-section-dialog"
          problem={(name) => {
            const why = sectionProblem(name, sections);
            return why ? t(why === 'empty' ? 'col.section.problem.empty' : 'col.section.problem.taken') : '';
          }}
          onClose={() => setOver(null)}
          onSave={(name) => {
            setOver(null);
            void addSection(name);
          }}
        />
      )}
      {over?.kind === 'renameSection' && (
        <NameDialog
          t={t}
          title={t('col.section.renameTitle')}
          label={t('col.section.name')}
          initial={over.name}
          save={t('col.save')}
          testId="collection-section-dialog"
          problem={(name) => {
            const why = sectionProblem(name, sections, over.name);
            return why ? t(why === 'empty' ? 'col.section.problem.empty' : 'col.section.problem.taken') : '';
          }}
          onClose={() => setOver(null)}
          onSave={(name) => {
            const from = over.name;
            setOver(null);
            renameTo(from, name);
          }}
        />
      )}
      {over?.kind === 'delete' && (
        <DeleteDialog
          t={t}
          collection={collection}
          onClose={() => setOver(null)}
          onDeleted={() => {
            setOver(null);
            ask();
            openCollections();
            showToast(t('col.deleted', { title: collection.title }));
          }}
          onGoShare={() => {
            setOver(null);
            sharingRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
            sharingRef.current?.querySelector<HTMLElement>('[data-testid=collection-share-stop]')?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

function BackLink({ t, onBack }: { t: Translate; onBack(): void }) {
  return (
    <button type="button" className="oa-col-back" data-testid="collection-back" onClick={onBack}>
      <Icon d={ICON.back} size={14} />
      {t('col.back')}
    </button>
  );
}

/** The tab: the grid, or the collection the store names. */
export function CollectionsView() {
  const { t } = usePageEnv();
  const at = usePage((s) => s.collection);
  return at ? <CollectionPage key={at} t={t} id={at} /> : <CollectionGrid t={t} />;
}

/** "Make a collection from this project": one that follows it (new artifacts suggested), opened at once. */
export async function collectionOfProject(api: { call<T>(route: 'collections.create', init: { body: unknown }): Promise<T> }, project: string): Promise<CollectionView> {
  const out = await api.call<{ collection: CollectionView }>('collections.create', { body: { title: projectName(project), source: { kind: 'project', project }, follow: 'suggest' } });
  return out.collection;
}


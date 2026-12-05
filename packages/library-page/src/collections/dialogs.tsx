/**
 * The Collections tab's dialogs: a new collection (title, description, a project to follow and what to do with its new
 * artifacts), a collection's details, its cover, how it follows its project, adding artifacts from the library, and
 * the library's "Add to collection…". Each change is one of the daemon's `collections.*` routes.
 */
import { NO_PROJECT, projectChoices, projectName, type CollectionFollow, type CollectionView } from '@openartifactsai/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog } from '../components/Dialog.tsx';
import { siteLabel } from '../filters.ts';
import type { Translate } from '../i18n.ts';
import type { PageArtifact } from '../library/routes.ts';
import { Icon, ICON, TypeIcon, typeStyle } from '../look.tsx';
import { SettingsNote, SettingsSegmented, SettingsSelect } from '../settings/primitives.tsx';
import { usePage } from '../store.ts';
import { addedNote, inShownOrder, sharedSites } from './logic.ts';
import { errorText, useCollectionsApi } from './shared.tsx';

/** The follow choices, in the order they are offered. */
const FOLLOWS: readonly CollectionFollow[] = ['suggest', 'auto', 'off'];
const FOLLOW_WORD = { suggest: 'col.follow.suggest', auto: 'col.follow.auto', off: 'col.follow.off' } as const;

/** "Add automatically", asked first: on a shared collection its new artifacts are shared without asking again. */
function AutoQuestion({ t, onCancel, onConfirm }: { t: Translate; onCancel(): void; onConfirm(): void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), []);
  return (
    <div className="oa-col-ask" role="group" aria-labelledby="oa-col-auto-title" data-testid="collection-auto-ask">
      <h2 id="oa-col-auto-title">{t('col.follow.autoTitle')}</h2>
      <p>{t('col.follow.autoBody')}</p>
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onCancel}>
          {t('dialog.cancel')}
        </button>
        <button ref={button} type="button" className="oa-btn" data-primary="true" data-testid="collection-auto-confirm" onClick={onConfirm}>
          {t('col.follow.autoConfirm')}
        </button>
      </div>
    </div>
  );
}

/** The follow choices as a row of buttons; picking "Add automatically" asks first (`onAskAuto`). */
function FollowChoice({ t, value, onChange, onAskAuto, disabled }: { t: Translate; value: CollectionFollow; onChange(next: CollectionFollow): void; onAskAuto(): void; disabled?: boolean }) {
  return (
    <SettingsSegmented
      value={value}
      disabled={disabled}
      aria-labelledby="oa-col-follow-label"
      data-testid="collection-follow"
      options={FOLLOWS.map((follow) => ({ value: follow, label: t(FOLLOW_WORD[follow]) }))}
      onChange={(next) => (next === 'auto' ? onAskAuto() : onChange(next))}
    />
  );
}

/**
 * A new collection: its title (needed), a description, and optionally a project of the library to start from and
 * follow (what to do with its new artifacts: suggest them, add them, or nothing). `artifacts`: the ones it starts with
 * (from an artifact's "Add to collection…").
 */
export function NewCollectionDialog({ t, artifacts, onClose, onCreated }: { t: Translate; artifacts?: readonly string[]; onClose(): void; onCreated(collection: CollectionView): void }) {
  const api = useCollectionsApi();
  const all = usePage((s) => s.artifacts);
  const projects = useMemo(() => projectChoices(all, t('time.locale')).filter((choice) => choice.project !== NO_PROJECT), [all, t]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [source, setSource] = useState('');
  const [follow, setFollow] = useState<CollectionFollow>('suggest');
  const [askAuto, setAskAuto] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const chosen = projects.find((choice) => choice.project === source);
  const ready = !!title.trim() && !busy;
  const create = async () => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      const out = await api.call<{ collection: CollectionView }>('collections.create', {
        body: {
          title: title.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          ...(source ? { source: { kind: 'project', project: source }, follow } : {}),
          ...(artifacts?.length ? { artifacts } : {}),
        },
      });
      onCreated(out.collection);
    } catch (failure) {
      setError(t('col.failed', { error: errorText(failure) }));
      setBusy(false);
    }
  };
  return (
    <Dialog label={t('col.newTitle')} onClose={onClose} testId="collection-new-dialog" wide>
      {askAuto ? (
        <AutoQuestion
          t={t}
          onCancel={() => setAskAuto(false)}
          onConfirm={() => {
            setFollow('auto');
            setAskAuto(false);
          }}
        />
      ) : (
        <form
          className="oa-col-form"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <h2>{t('col.newTitle')}</h2>
          <div className="oa-col-field">
            <label htmlFor="oa-col-new-title">{t('col.field.title')}</label>
            <input id="oa-col-new-title" ref={field} data-testid="collection-new-title" value={title} maxLength={200} required onChange={(event) => setTitle(event.target.value)} />
          </div>
          <div className="oa-col-field">
            <label htmlFor="oa-col-new-description">{t('col.field.description')}</label>
            <textarea id="oa-col-new-description" data-testid="collection-new-description" rows={2} maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} />
          </div>
          <div className="oa-col-field">
            <label htmlFor="oa-col-new-source">{t('col.field.source')}</label>
            <SettingsSelect id="oa-col-new-source" data-testid="collection-new-source" value={source} disabled={!projects.length} onChange={setSource}>
              <option value="">{t('col.source.none')}</option>
              {projects.map((choice) => (
                <option key={choice.project} value={choice.project}>
                  {t('col.source.project', { name: choice.label })}
                </option>
              ))}
            </SettingsSelect>
            {!projects.length && <span className="oa-col-field-note">{t('col.source.noProjects')}</span>}
            {chosen && !artifacts?.length && <span className="oa-col-field-note">{t('col.source.startsWith', { count: String(chosen.count) })}</span>}
          </div>
          {source && (
            <div className="oa-col-field">
              <span className="oa-col-label" id="oa-col-follow-label">
                {t('col.field.follow')}
              </span>
              <FollowChoice t={t} value={follow} onChange={setFollow} onAskAuto={() => setAskAuto(true)} />
              {follow === 'auto' && <span className="oa-col-field-note">{t('col.follow.autoBody')}</span>}
            </div>
          )}
          {error && (
            <p className="oa-col-field-note" role="alert" data-kind="error">
              {error}
            </p>
          )}
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={onClose}>
              {t('dialog.cancel')}
            </button>
            <button type="submit" className="oa-btn" data-primary="true" data-testid="collection-new-create" disabled={!ready}>
              {busy ? t('col.creating') : t('col.create')}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** A collection's title and description. */
export function DetailsDialog({ t, collection, onClose, onSave }: { t: Translate; collection: CollectionView; onClose(): void; onSave(change: { title?: string; description?: string }): void }) {
  const [title, setTitle] = useState(collection.title);
  const [description, setDescription] = useState(collection.description ?? '');
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const change = {
    ...(title.trim() !== collection.title ? { title: title.trim() } : {}),
    ...(description.trim() !== (collection.description ?? '') ? { description: description.trim() } : {}),
  };
  const ready = !!title.trim() && Object.keys(change).length > 0;
  return (
    <Dialog label={t('col.titleEdit')} onClose={onClose} testId="collection-details-dialog">
      <form
        className="oa-col-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onSave(change);
        }}
      >
        <h2>{t('col.titleEdit')}</h2>
        <div className="oa-col-field">
          <label htmlFor="oa-col-edit-title">{t('col.field.title')}</label>
          <input id="oa-col-edit-title" ref={field} data-testid="collection-edit-title" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
        </div>
        <div className="oa-col-field">
          <label htmlFor="oa-col-edit-description">{t('col.field.description')}</label>
          <textarea id="oa-col-edit-description" data-testid="collection-edit-description" rows={3} maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} />
        </div>
        <div className="oa-dialog-actions">
          <button type="button" className="oa-btn" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button type="submit" className="oa-btn" data-primary="true" data-testid="collection-edit-save" disabled={!ready}>
            {t('col.save')}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The cover: one of the collection's artifacts, or whichever comes first. */
export function CoverDialog({ t, collection, onClose, onSave }: { t: Translate; collection: CollectionView; onClose(): void; onSave(cover: string | null): void }) {
  const [cover, setCover] = useState<string | null>(collection.cover ?? null);
  const items = inShownOrder(collection.items, collection.sections).filter((item) => item.summary);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const choice = (id: string | null, label: string, type?: string) => (
    <button
      key={id ?? ''}
      ref={(id ?? '') === (cover ?? '') ? first : undefined}
      type="button"
      role="radio"
      aria-checked={(cover ?? null) === id}
      className="oa-col-choice"
      data-cover={id ?? ''}
      style={type ? typeStyle(type) : undefined}
      onClick={() => setCover(id)}
    >
      <span className="oa-check" data-on={(cover ?? null) === id} data-round="true">
        <Icon d={ICON.tick} size={12} />
      </span>
      {type && (
        <span className="oa-menu-glyph">
          <TypeIcon type={type} size={16} />
        </span>
      )}
      <span className="oa-col-choice-label">{label}</span>
    </button>
  );
  return (
    <Dialog label={t('col.coverTitle')} onClose={onClose} testId="collection-cover-dialog">
      <h2>{t('col.coverTitle')}</h2>
      <p>{t('col.coverBody')}</p>
      <div className="oa-col-choices" role="radiogroup" aria-label={t('col.coverTitle')}>
        {choice(null, t('col.coverFirst'))}
        {items.map((item) => choice(item.artifact, item.summary!.title, item.summary!.type))}
      </div>
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        <button type="button" className="oa-btn" data-primary="true" data-testid="collection-cover-save" disabled={(cover ?? null) === (collection.cover ?? null)} onClick={() => onSave(cover)}>
          {t('col.save')}
        </button>
      </div>
    </Dialog>
  );
}

/** What happens to the project's new artifacts; "Add automatically" is asked first. */
export function FollowDialog({ t, collection, onClose, onSave }: { t: Translate; collection: CollectionView; onClose(): void; onSave(follow: CollectionFollow): void }) {
  const [follow, setFollow] = useState<CollectionFollow>(collection.follow);
  const [askAuto, setAskAuto] = useState(false);
  const source = collection.source?.kind === 'project' ? projectName(collection.source.project) : t('col.follow.source');
  return (
    <Dialog label={t('col.followTitle')} onClose={onClose} testId="collection-follow-dialog">
      {askAuto ? (
        <AutoQuestion
          t={t}
          onCancel={() => setAskAuto(false)}
          onConfirm={() => {
            setFollow('auto');
            setAskAuto(false);
          }}
        />
      ) : (
        <>
          <h2>{t('col.followTitle')}</h2>
          {collection.source ? (
            <div className="oa-col-field">
              <span className="oa-col-label" id="oa-col-follow-label">
                {t('col.follow.heading', { source })}
              </span>
              <FollowChoice t={t} value={follow} onChange={setFollow} onAskAuto={() => setAskAuto(true)} />
              {follow === 'auto' && <span className="oa-col-field-note">{t('col.follow.autoBody')}</span>}
            </div>
          ) : (
            <p>{t('col.followNoSource')}</p>
          )}
          <div className="oa-dialog-actions">
            <button type="button" className="oa-btn" onClick={onClose}>
              {t('dialog.cancel')}
            </button>
            {collection.source && (
              <button type="button" className="oa-btn" data-primary="true" data-testid="collection-follow-save" disabled={follow === collection.follow} onClick={() => onSave(follow)}>
                {t('col.save')}
              </button>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}

/** Adding artifacts of the library that are not in the collection: search by title, a project, several at once, a section. */
export function AddArtifactsDialog({ t, collection, onClose, onAdd }: { t: Translate; collection: CollectionView; onClose(): void; onAdd(ids: string[], section: string | null): void }) {
  const all = usePage((s) => s.artifacts);
  const inside = useMemo(() => new Set(collection.items.map((item) => item.artifact)), [collection.items]);
  const candidates = useMemo(() => all.filter((a) => !inside.has(a.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [all, inside]);
  const projects = useMemo(() => projectChoices(candidates, t('time.locale')), [candidates, t]);
  const [query, setQuery] = useState('');
  const [project, setProject] = useState('');
  const [section, setSection] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);
  const q = query.trim().toLowerCase();
  const shown = candidates.filter((a) => (!project || (a.project || NO_PROJECT) === project) && (!q || a.title.toLowerCase().includes(q)));
  const toggle = (id: string) => setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  const sections = collection.sections ?? [];
  return (
    <Dialog label={t('col.pick.title')} onClose={onClose} wide testId="collection-add-dialog">
      <h2>{t('col.pick.title')}</h2>
      {candidates.length === 0 ? (
        <p>{t('col.pick.none')}</p>
      ) : (
        <>
          <div className="oa-col-pick-tools">
            <input ref={search} type="search" value={query} placeholder={t('col.pick.search')} aria-label={t('col.pick.search')} data-testid="collection-add-search" onChange={(event) => setQuery(event.target.value)} />
            {projects.length > 0 && (
              <SettingsSelect aria-label={t('col.pick.project')} data-testid="collection-add-project" value={project} onChange={setProject}>
                <option value="">{t('col.pick.anyProject')}</option>
                {projects.map((choice) => (
                  <option key={choice.project || 'none'} value={choice.project}>
                    {choice.project === NO_PROJECT ? t('filter.noProject') : choice.label}
                  </option>
                ))}
              </SettingsSelect>
            )}
          </div>
          <ul className="oa-col-pick-list" aria-label={t('col.pick.title')}>
            {shown.map((artifact) => {
              const on = picked.includes(artifact.id);
              return (
                <li key={artifact.id}>
                  <button type="button" role="checkbox" aria-checked={on} className="oa-col-choice" data-artifact={artifact.id} style={typeStyle(artifact.type)} onClick={() => toggle(artifact.id)}>
                    <span className="oa-check" data-on={on}>
                      <Icon d={ICON.tick} size={12} />
                    </span>
                    <span className="oa-menu-glyph">
                      <TypeIcon type={artifact.type} size={16} />
                    </span>
                    <span className="oa-col-choice-label">{artifact.title}</span>
                    {artifact.project && <span className="oa-col-choice-meta">{projectName(artifact.project)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          {shown.length === 0 && <p className="oa-col-field-note">{t('col.pick.noMatch')}</p>}
          {sections.length > 0 && (
            <div className="oa-col-field oa-col-field-row">
              <label htmlFor="oa-col-add-section">{t('col.pick.section')}</label>
              <SettingsSelect id="oa-col-add-section" data-testid="collection-add-section" value={section} onChange={setSection}>
                <option value="">{t('col.noSection')}</option>
                {sections.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </SettingsSelect>
            </div>
          )}
        </>
      )}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn" onClick={onClose}>
          {t('dialog.cancel')}
        </button>
        <button type="button" className="oa-btn" data-primary="true" data-testid="collection-add-confirm" disabled={!picked.length} onClick={() => onAdd(picked, section || null)}>
          {picked.length ? t('col.pick.add', { count: String(picked.length) }) : t('col.pick.addNone')}
        </button>
      </div>
    </Dialog>
  );
}

/**
 * The library's "Add to collection…" for one artifact: every collection with a check for the ones that hold it (a
 * click adds it or takes it out, one call each), and "New collection…". A shared collection says that what is added
 * goes up at its next update.
 */
export function CollectDialog({ t, artifact, onClose, onNew }: { t: Translate; artifact: PageArtifact; onClose(): void; onNew(): void }) {
  const api = useCollectionsApi();
  const list = usePage((s) => s.collectionList);
  const ask = usePage((s) => s.askCollections);
  const [held, setHeld] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  const isIn = (collection: CollectionView) => held[collection.id] ?? collection.items.some((item) => item.artifact === artifact.id);
  const toggle = async (collection: CollectionView) => {
    const on = !isIn(collection);
    setBusy(collection.id);
    setError('');
    setNote('');
    setHeld((now) => ({ ...now, [collection.id]: on }));
    try {
      await api.call('collections.items', { body: { id: collection.id, ...(on ? { add: [artifact.id] } : { remove: [artifact.id] }) } });
      if (on) setNote(addedNote(t, sharedSites(collection), (site) => siteLabel(t, site)));
      ask();
    } catch (failure) {
      setHeld((now) => ({ ...now, [collection.id]: !on }));
      setError(t('col.changeFailed', { error: errorText(failure) }));
    }
    setBusy(null);
  };
  const title = t('col.collect.title', { title: artifact.title });
  return (
    <Dialog label={title} onClose={onClose} testId="collect-dialog">
      <h2>{title}</h2>
      {list && list.length > 0 ? (
        <div className="oa-col-choices" role="group" aria-label={title}>
          {list.map((collection, index) => {
            const on = isIn(collection);
            return (
              <button
                key={collection.id}
                ref={index === 0 ? first : undefined}
                type="button"
                role="checkbox"
                aria-checked={on}
                className="oa-col-choice"
                data-collection={collection.id}
                disabled={busy !== null}
                onClick={() => void toggle(collection)}
              >
                <span className="oa-check" data-on={on}>
                  <Icon d={ICON.tick} size={12} />
                </span>
                <span className="oa-col-choice-label">{collection.title}</span>
                {sharedSites(collection).length > 0 && (
                  <span className="oa-col-choice-meta" title={t('col.sharedOn', { sites: sharedSites(collection).map((site) => siteLabel(t, site)).join(t('col.listSep')) })}>
                    <Icon d={ICON.globe} size={14} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <p>{t('col.collect.none')}</p>
      )}
      {note && (
        <SettingsNote role="status" data-testid="collect-note">
          {note}
        </SettingsNote>
      )}
      {error && <SettingsNote tone="danger">{error}</SettingsNote>}
      <div className="oa-dialog-actions">
        <button type="button" className="oa-btn oa-col-left" ref={list && list.length ? undefined : first} data-testid="collect-new" onClick={onNew}>
          <Icon d={ICON.plus} size={14} />
          {t('col.collect.new')}
        </button>
        <button type="button" className="oa-btn" data-primary="true" onClick={onClose}>
          {t('col.collect.done')}
        </button>
      </div>
    </Dialog>
  );
}

/** The artifact library: a card per artifact, opening its Shell. */

import { DATE_RANGES, projectName, SHARINGS, type ArtifactView, type DateRange, type Sharing } from '@openartifactsai/protocol';
import { Cloud, Copy, Ellipsis, ExternalLink, Folder, Globe, Link, ListFilter, MessageSquare, Pencil, Pin, PinOff, Search, Trash2, TriangleAlert, X } from 'lucide-react';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { Button, EmptyState, IconButton, Menu, MenuCheckboxItem, MenuItem, MenuSeparator, MenuSubmenu, TextInput, isComposingKey } from '@openartifactsai/ui';
import { OwnerBadge } from '../../components/OwnerBadge.tsx';
import { ago } from '../../lib/format.ts';
import { locale, t, type MessageKey } from '../../lib/i18n.ts';
import { backToSession, copyWebLink, deleteArtifact, duplicateArtifact, openArtifact, openOnWeb, shellHref, togglePin } from '../actions.ts';
import { homeBoot } from '../host.ts';
import {
  filterCount,
  forHost,
  isNarrowed,
  matchArtifacts,
  NO_LIST_FILTERS,
  ownerBadge,
  sortArtifacts,
  thumbnailSrc,
  typeChoices,
  type ListFilters,
} from '../model.ts';
import { useHome } from '../store.ts';

/** A small rounded label. */
export function Chip({ children }: { children: ReactNode }) {
  return <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-2 px-2 py-px text-xs text-fg-muted">{children}</span>;
}

/** One artifact's card. */
function ArtifactCard({ artifact }: { artifact: ArtifactView }) {
  const host = useHome((state) => state.host);
  // Published to the web from this computer: its web address (local only; the daemon's list says where).
  const web = homeBoot.cloud ? undefined : artifact.remote?.url;
  const href = shellHref(artifact.id);
  // A cloud host: no folder, no owner session, no duplicate; its owner moves it to the trash (Restore is in Trash).
  const local = !homeBoot.cloud;
  const canTrash = !local && artifact.role === 'owner';
  // A host lists artifacts shared with the person too: renaming needs an editor; pins are the person's own.
  const canRename = local || artifact.role === undefined || artifact.role === 'owner' || artifact.role === 'editor';
  const canGoBack = local && !!(host?.caps.sessions && artifact.owner?.session && (!host.harness || artifact.owner.harness === host.harness));
  const thumbnail = thumbnailSrc(artifact);
  const [brokenThumbnail, setBrokenThumbnail] = useState<string | null>(null);
  // Anywhere on the card opens it; the title stays a real link for the keyboard and new tabs.
  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    if (target.closest('a, button, [role="menu"]') || getSelection()?.toString()) return;
    openArtifact(artifact);
  };
  return (
    <div
      onClick={onClick}
      className="group flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border border-line bg-surface transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-popup"
    >
      {thumbnail && brokenThumbnail !== thumbnail ? (
        <img
          src={thumbnail}
          alt=""
          loading="lazy"
          onError={() => setBrokenThumbnail(thumbnail)}
          className="aspect-[16/9] w-full border-b border-line bg-surface-2 object-cover object-top"
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-3.5">
        <a
          href={href}
          className="flex min-w-0 items-center gap-1.5 break-words font-semibold text-fg no-underline hover:text-accent"
          onClick={(event) => {
            // A host that shows artifacts itself gets them; a modified click still opens a new tab.
            if (!host?.caps.artifacts || event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            openArtifact(artifact);
          }}
        >
          {artifact.pinned ? <Pin className="size-3.5 shrink-0 text-fg-muted" aria-label={t('pinned')} /> : null}
          <span className="min-w-0">{artifact.title}</span>
          {web ? (
            <span title={t('pubCloudAt', { url: web })} data-home-published="" className="inline-flex shrink-0 text-accent">
              <Cloud className="size-3.5" aria-label={t('pubCloudMark')} />
            </span>
          ) : null}
          {artifact.webShare?.url ? (
            <span title={`${t('wsSharedMark')}: ${artifact.webShare.url}`} data-home-webshare="" className="inline-flex shrink-0 text-accent">
              <Globe className="size-3.5" aria-label={t('wsSharedMark')} />
            </span>
          ) : null}
        </a>
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip>{artifact.typeTitle}</Chip>
          {local ? (
            <Chip>
              <OwnerBadge state={ownerBadge(artifact.owner)} prefix={artifact.owner ? (artifact.owner.harnessTitle ?? artifact.owner.harness) : undefined} />
            </Chip>
          ) : null}
          {local && artifact.open ? <Chip>{t('pageOpen')}</Chip> : null}
          {local && artifact.project ? (
            <span title={t('projectOf', { folder: artifact.project })} data-home-project={artifact.project} className="inline-flex min-w-0 max-w-full">
              <Chip>
                <Folder className="size-3 shrink-0" />
                <span className="truncate">{projectName(artifact.project)}</span>
              </Chip>
            </span>
          ) : null}
        </div>
        {artifact.typeMissing ? (
          <div className="flex items-center gap-1 text-xs text-warning">
            <TriangleAlert className="size-3.5" />
            {t('typeMissing')}
          </div>
        ) : null}
        {local ? (
          <div className="break-all text-xs text-fg-muted" title={artifact.root}>
            {artifact.root}
          </div>
        ) : null}
        <div className="text-xs text-fg-muted">{t('updated', { when: ago(artifact.contentAt || artifact.updatedAt) })}</div>
        <div className="mt-auto flex items-center gap-1.5 pt-1">
          <Button size="sm" variant="primary" onClick={() => openArtifact(artifact)}>
            {t('open')}
          </Button>
          {canGoBack ? (
            <Button size="sm" icon={<MessageSquare className="size-3" />} onClick={() => backToSession(artifact)}>
              {t('backToSession')}
            </Button>
          ) : null}
          <span className="flex-1" />
          <Menu align="end" trigger={<IconButton label={t('moreActions')} icon={<Ellipsis className="size-4" />} size="sm" noTooltip />}>
            <MenuItem icon={artifact.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />} onSelect={() => void togglePin(artifact)}>
              {artifact.pinned ? t('unpin') : t('pin')}
            </MenuItem>
            {web ? (
              <>
                <MenuItem icon={<ExternalLink className="size-3.5" />} onSelect={() => openOnWeb(web)}>
                  {t('openOnWeb')}
                </MenuItem>
                <MenuItem icon={<Link className="size-3.5" />} onSelect={() => void copyWebLink(web)}>
                  {t('copyWebLink')}
                </MenuItem>
              </>
            ) : null}
            {canRename ? (
              <MenuItem icon={<Pencil className="size-3.5" />} onSelect={() => useHome.getState().setRenaming(artifact)}>
                {t('rename')}
              </MenuItem>
            ) : null}
            {local ? (
              <>
                <MenuItem icon={<Copy className="size-3.5" />} onSelect={() => void duplicateArtifact(artifact)}>
                  {t('duplicate')}
                </MenuItem>
                <MenuSeparator />
                <MenuItem icon={<Trash2 className="size-3.5" />} danger onSelect={() => void deleteArtifact(artifact)}>
                  {t('delete')}
                </MenuItem>
              </>
            ) : null}
            {canTrash ? (
              <>
                <MenuSeparator />
                <MenuItem icon={<Trash2 className="size-3.5" />} danger onSelect={() => void deleteArtifact(artifact)}>
                  {t('moveToTrash')}
                </MenuItem>
              </>
            ) : null}
          </Menu>
        </div>
      </div>
    </div>
  );
}

const DATE_WORDS: Record<DateRange, MessageKey> = {
  any: 'dateAny',
  today: 'dateToday',
  yesterday: 'dateYesterday',
  week: 'dateWeek',
  month: 'dateMonth',
};
const SHARING_WORDS: Record<Sharing, MessageKey> = { any: 'sharingAny', shared: 'sharingShared', private: 'sharingPrivate' };

/** A filter menu row that opens its choices, with what is picked beside its name. */
function FilterRow({ label, value, children }: { label: string; value: string; children: ReactNode }) {
  return (
    <MenuSubmenu
      label={
        <span className="flex items-center gap-4">
          <span className="flex-1">{label}</span>
          <span className="text-fg-subtle">{value}</span>
        </span>
      }
    >
      {children}
    </MenuSubmenu>
  );
}

/**
 * Above a site's library: the search box (titles) and the filter menu (type, when last edited, sharing, pinned only),
 * then how many of the artifacts are shown while anything narrows them. The picks stay on this page only.
 */
function LibraryTools({ artifacts, filters, shown }: { artifacts: readonly ArtifactView[]; filters: ListFilters; shown: number }) {
  const set = (next: Partial<ListFilters>): void => useHome.getState().setListFilters({ ...filters, ...next });
  const types = typeChoices(artifacts, locale);
  const count = filterCount(filters);
  const titleOf = (id: string): string => types.find((type) => type.id === id)?.title ?? id;
  const typeValue = filters.types.length === 0 ? t('filterAny') : filters.types.length === 1 ? titleOf(filters.types[0]!) : t('filterSome', { count: String(filters.types.length) });
  return (
    <div data-home-tools="" className="mb-3 flex flex-wrap items-center gap-2">
      <label className="relative flex w-full max-w-xs items-center">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2 size-3.5 text-fg-subtle" />
        <TextInput
          type="search"
          data-home-search=""
          aria-label={t('searchArtifacts')}
          placeholder={t('searchArtifacts')}
          value={filters.query}
          onChange={(event) => set({ query: event.currentTarget.value })}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !filters.query || isComposingKey(event.nativeEvent)) return;
            event.preventDefault();
            set({ query: '' });
          }}
          className="h-8 pl-7 pr-7 [&::-webkit-search-cancel-button]:hidden"
        />
        {filters.query ? (
          <span className="absolute right-1">
            <IconButton label={t('clearSearch')} size="sm" noTooltip icon={<X className="size-3.5" />} onClick={() => set({ query: '' })} />
          </span>
        ) : null}
      </label>
      <Menu
        align="start"
        trigger={
          <Button size="lg" data-home-filter-button="" data-home-filter={count || undefined} icon={<ListFilter className="size-3.5" />} className={count ? 'border-accent text-accent' : undefined}>
            {t('filter')}
            {count ? <span className="tabular-nums">· {count}</span> : null}
          </Button>
        }
      >
        <FilterRow label={t('filterType')} value={typeValue}>
          {types.map((type) => {
            const on = filters.types.includes(type.id);
            return (
              <MenuCheckboxItem key={type.id} checked={on} onCheckedChange={() => set({ types: on ? filters.types.filter((id) => id !== type.id) : [...filters.types, type.id] })}>
                <span className="flex items-center gap-4">
                  <span className="flex-1">{type.title}</span>
                  <span className="tabular-nums text-fg-subtle">{type.count}</span>
                </span>
              </MenuCheckboxItem>
            );
          })}
        </FilterRow>
        <FilterRow label={t('filterEdited')} value={t(DATE_WORDS[filters.date])}>
          {DATE_RANGES.map((date) => (
            <MenuCheckboxItem key={date} checked={filters.date === date} onCheckedChange={() => set({ date })}>
              {t(DATE_WORDS[date])}
            </MenuCheckboxItem>
          ))}
        </FilterRow>
        <FilterRow label={t('filterSharing')} value={t(SHARING_WORDS[filters.sharing])}>
          {SHARINGS.map((sharing) => (
            <MenuCheckboxItem key={sharing} checked={filters.sharing === sharing} onCheckedChange={() => set({ sharing })}>
              {t(SHARING_WORDS[sharing])}
            </MenuCheckboxItem>
          ))}
        </FilterRow>
        <MenuSeparator />
        <MenuCheckboxItem checked={filters.pinned} onCheckedChange={(pinned) => set({ pinned })}>
          {t('filterPinned')}
        </MenuCheckboxItem>
        {count ? (
          <>
            <MenuSeparator />
            <MenuItem onSelect={() => set({ types: [], date: 'any', sharing: 'any', pinned: false })}>{t('clearFilters')}</MenuItem>
          </>
        ) : null}
      </Menu>
      {isNarrowed(filters) ? (
        <span data-home-match-count={shown} className="text-xs tabular-nums text-fg-muted">
          {t('matchCount', { shown: String(shown), total: String(artifacts.length) })}
        </span>
      ) : null}
    </div>
  );
}

/** A site's library: searched and filtered (a site keeps no projects), pinned first. */
export function ArtifactList() {
  const all = useHome((state) => state.artifacts);
  const library = useHome((state) => state.host?.library ?? null);
  const filters = useHome((state) => state.listFilters);
  const artifacts = all && library ? forHost(all, library) : all;
  if (artifacts === null) return <p className="py-8 text-fg-muted">{t('loading')}</p>;
  if (!artifacts.length) return <EmptyState title={t('artifacts')}>{t('noArtifactsCloud')}</EmptyState>;
  const kept = matchArtifacts(artifacts, filters, Date.now());
  return (
    <>
      <LibraryTools artifacts={artifacts} filters={filters} shown={kept.length} />
      {kept.length ? (
        <ArtifactGrid artifacts={kept} />
      ) : (
        <div data-home-no-matches="">
          <EmptyState title={t('noMatches')}>
            {t('noMatchesHint')}
            <Button className="mx-auto mt-3 flex" onClick={() => useHome.getState().setListFilters(NO_LIST_FILTERS)}>
              {t('clearSearchAndFilters')}
            </Button>
          </EmptyState>
        </div>
      )}
    </>
  );
}

/** The cards, pinned first, then the most recently changed. */
function ArtifactGrid({ artifacts }: { artifacts: readonly ArtifactView[] }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
      {sortArtifacts(artifacts).map((artifact) => (
        <ArtifactCard key={artifact.id} artifact={artifact} />
      ))}
    </div>
  );
}

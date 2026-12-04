/** The artifact library: a card per artifact, opening its Shell. */

import { NO_PROJECT, projectChoices, projectName, type ArtifactView, type ProjectChoice } from '@open-artifact/protocol';
import { Cloud, Copy, Ellipsis, ExternalLink, Folder, Link, MessageSquare, Pencil, Pin, PinOff, Trash2, TriangleAlert } from 'lucide-react';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { Button, EmptyState, IconButton, Menu, MenuItem, MenuSeparator } from '@open-artifact/ui';
import { OwnerBadge } from '../../components/OwnerBadge.tsx';
import { ago } from '../../lib/format.ts';
import { locale, t } from '../../lib/i18n.ts';
import { backToSession, copyWebLink, deleteArtifact, duplicateArtifact, openArtifact, openOnWeb, shellHref, togglePin } from '../actions.ts';
import { homeBoot } from '../host.ts';
import { forHost, inProject, ownerBadge, shownProject, sortArtifacts, thumbnailSrc } from '../model.ts';
import { useHome } from '../store.ts';
import { folderChoices, inFolder, shownFolder } from '../folders.ts';
import { FolderChip, FolderFilter, MoveToFolderMenu } from './Folders.tsx';

/** A small rounded label. */
export function Chip({ children }: { children: ReactNode }) {
  return <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-2 px-2 py-px text-xs text-fg-muted">{children}</span>;
}

/** One artifact's card. */
function ArtifactCard({ artifact }: { artifact: ArtifactView }) {
  const host = useHome((state) => state.host);
  // A cloud host's site folders (this fork); null where the host keeps none. Its owner and editors move it.
  const folders = useHome((state) => (homeBoot.cloud ? state.folders : null));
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
        </a>
        <div className="flex flex-wrap items-center gap-1.5">
          <Chip>{artifact.typeTitle}</Chip>
          {local ? (
            <Chip>
              <OwnerBadge state={ownerBadge(artifact.owner)} prefix={artifact.owner ? (artifact.owner.harnessTitle ?? artifact.owner.harness) : undefined} />
            </Chip>
          ) : null}
          {local && artifact.open ? <Chip>{t('pageOpen')}</Chip> : null}
          {folders ? <FolderChip artifact={artifact} /> : null}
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
            {folders && canRename ? <MoveToFolderMenu artifact={artifact} folders={folders} /> : null}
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

/** The projects to narrow the list to: "All", one per project, then the artifacts of none. */
function ProjectFilter({ choices, shown, total }: { choices: readonly ProjectChoice[]; shown: string | null; total: number }) {
  const pick = (project: string | null, label: string, count: number, title?: string) => {
    const on = shown === project;
    return (
      <button
        key={project ?? '*'}
        type="button"
        role="radio"
        aria-checked={on}
        title={title}
        data-home-project-filter={project ?? '*'}
        onClick={() => useHome.getState().setProject(project)}
        className={`inline-flex max-w-[220px] cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs transition-colors ${
          on ? 'border-transparent bg-hover font-medium text-fg' : 'border-line bg-transparent text-fg-muted hover:border-line-strong hover:text-fg'
        }`}
      >
        <span className="truncate">{label}</span>
        <span className="tabular-nums opacity-70">{count}</span>
      </button>
    );
  };
  return (
    <div role="radiogroup" aria-label={t('projectFilter')} data-testid="project-filter" className="mb-3 flex flex-wrap items-center gap-1.5">
      {pick(null, t('projectAll'), total)}
      {choices.map((choice) => pick(choice.project, choice.project === NO_PROJECT ? t('projectNone') : choice.label, choice.count, choice.project || undefined))}
    </div>
  );
}

/** The artifact grid, pinned first; above it, the projects to narrow it to when its artifacts are of more than one. */
export function ArtifactList() {
  const all = useHome((state) => state.artifacts);
  const library = useHome((state) => state.host?.library ?? null);
  const picked = useHome((state) => state.project);
  const folders = useHome((state) => (homeBoot.cloud ? state.folders : null));
  const pickedFolder = useHome((state) => state.folder);
  const artifacts = all && library ? forHost(all, library) : all;
  if (artifacts === null) return <p className="py-8 text-fg-muted">{t('loading')}</p>;
  if (!artifacts.length) return <EmptyState title={t('artifacts')}>{t(homeBoot.cloud ? 'noArtifactsCloud' : 'noArtifacts')}</EmptyState>;
  // A cloud host keeps no projects; one group is nothing to choose between.
  const choices = homeBoot.cloud ? [] : projectChoices(artifacts, locale);
  const shown = shownProject(choices, picked);
  // A cloud host's folders (this fork): shown whenever the host keeps them, so the first folder can be made.
  const folderPicks = folders ? folderChoices(artifacts, folders, locale) : [];
  const folderShown = folders ? shownFolder(folderPicks, pickedFolder) : null;
  const listed = folders ? inFolder(artifacts, folders, folderShown) : artifacts;
  return (
    <>
      {choices.length > 1 ? <ProjectFilter choices={choices} shown={shown} total={artifacts.length} /> : null}
      {folders ? <FolderFilter choices={folderPicks} shown={folderShown} total={artifacts.length} /> : null}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
        {sortArtifacts(inProject(listed, shown)).map((artifact) => (
          <ArtifactCard key={artifact.id} artifact={artifact} />
        ))}
      </div>
    </>
  );
}

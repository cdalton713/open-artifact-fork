import { folderRoleOf } from './app/folders.ts';
import type { AppServices } from './app/services.ts';
import { refreshArtifacts } from './app/share.ts';
import { loadPrincipal, principalRef } from './authz/access.ts';
import { folderCan, movePreview } from './authz/folders.ts';
import type { BaseCtx } from './http.ts';
import { guards } from './plugins/hooks.ts';
import type { AgentPrincipal, ArtifactRow, UserPrincipal } from './types.ts';

/**
 * The owner chose this destination and its sharing on the site. Only use it for a new artifact still at the
 * top level. A lost permission or a refused move leaves the creation intact, with no inherited access.
 */
export async function fileInDefaultFolder(
  ctx: BaseCtx,
  services: Pick<AppServices, 'events' | 'refreshAccess'>,
  by: UserPrincipal | AgentPrincipal,
  artifact: ArtifactRow,
  via: 'site' | 'link' | 'mcp',
): Promise<void> {
  const { id, ownerUser: owner } = artifact;
  const to = await ctx.catalog.defaultFolderId(owner);
  if (!to) return;
  const move = { kind: 'artifact' as const, id, from: null, to };

  // An upload or a plugin can take a while. Check the account, token and groups at filing time.
  const check = async () => {
    const principal = await loadPrincipal(ctx.catalog, ctx.config, principalRef(by), { groupsOf: (user) => ctx.catalog.userGroups(user) });
    if (!principal || (principal.kind !== 'agent' && principal.kind !== 'user')) return null;
    if ((principal.kind === 'agent' ? principal.user.id : principal.id) !== owner) return null;
    const { role, facts } = await folderRoleOf(ctx, principal, to);
    if (!folderCan(role).includes('add_artifact')) return null;
    return { principal, ...await movePreview(facts, { ...move, owner }, ctx.now(), ctx.config) };
  };

  const checked = await check();
  if (!checked) return;
  const { principal, preview, changes } = checked;
  const detail = { ...move, gains: preview.gains, loses: preview.loses, via };
  if (ctx.plugins && (changes || ctx.plugins.hasRoleHook)) {
    try {
      if (ctx.plugins.hasRoleHook && (await ctx.plugins.role({ principal, artifact, role: 'owner' })).role !== 'owner') return;
      if (changes) await guards.folderMove(ctx, principal, artifact, detail);
    } catch {
      // A guard can refuse this move. The artifact itself has already been accepted.
      return;
    }
    // Don't apply a decision about a different set of recipients.
    if ((await check())?.preview.digest !== preview.digest) return;
  }

  if (!(await ctx.catalog.fileNewArtifact(artifact, to, principal.kind === 'agent' ? principal.id : undefined))) return;
  await ctx.catalog.appendAudit({ actorKind: principal.kind, actorId: principal.id, artifactId: id, action: 'folder.move', detail: { ...detail, defaultFolder: true } });
  await refreshArtifacts({ log: ctx.log, events: services.events, refreshAccess: (id) => services.refreshAccess(id) }, [id]);
}

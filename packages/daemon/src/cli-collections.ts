/**
 * `open-artifacts collection …`: the person's collections from the command line (`collections.ts`).
 *
 *   collection list [--artifact <id>] [--json]                 the collections (those holding an artifact)
 *   collection show <id> [--json]                              one collection: its artifacts, where it is shared, what waits
 *   collection create <title> [--project [<dir>]] [--session <id> [--harness <name>]] [--follow off|suggest|auto]
 *                     [--description <text>] [<artifact>…]    a new one; with a source and no artifact named, all of the source's
 *   collection add <id> <artifact>… [--section <name>]         append (inside an agent session, to a shared one: waits for the person;
 *                                                              the person's, to one shared with automatic updates: sent by itself)
 *   collection remove | hide | unhide | dismiss <id> <artifact>…
 *   collection follow <id> off|suggest|auto                    what happens to the source's new artifacts
 *   collection delete <id>                                     forget it here (its artifacts stay); refused while shared
 *   collection share <id> [--site <site>] [--sync snapshot|live] [--access link|restricted|public] [--role viewer|commenter|editor]
 *                         [--update] [--no-copy] [--auto on|off] [--yes]
 *   collection share <id> --status [--fresh] | --stop [--site <site>]
 *
 * On a site whose live artifacts take collections, `--sync live` (the first the site offers when unset) makes the
 * collection the site's own: its artifacts that are not live there yet are published first.
 *
 * Sharing a collection, stopping it and `follow auto` are the person's decisions: refused inside an agent session here
 * and by the daemon. Inside one, an agent may make and change a collection that is shared nowhere; what it adds to a
 * shared one waits among the suggested artifacts.
 */

import { resolve } from 'node:path';
import { COLLECTIONS_ROUTES, OpenArtifactsError, type CollectionShareFacts, type CollectionShareView, type CollectionView } from '@openartifactsai/protocol';
import type { ShareCommandIo } from './cli-share.ts';
import { projectOf } from './project.ts';

/** What `collection` is given besides the share commands' I/O. */
export interface CollectionCommandIo extends ShareCommandIo {
  /** The agent session this runs in, when it does (`agent-session.ts`). */
  agent: { harness: string; session: string | null } | null;
  cwd: string;
}

const has = (args: string[], name: string): boolean => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};

const valueOf = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) throw usage(`--${name} needs a value.`);
  args.splice(i, 2);
  return value;
};

const usage = (line: string): OpenArtifactsError => new OpenArtifactsError('invalid_argument', `Usage: open-artifacts ${line}`);

const looksLikeArtifact = (value: string): boolean => /^art_|^open-artifacts:\/\//.test(value);

const USAGE =
  'collection list | show <id> | create <title> [--project [<dir>]] [--session <id>] [--follow off|suggest|auto] [<artifact>…] | add|remove|hide|unhide|dismiss <id> <artifact>… | follow <id> off|suggest|auto | delete <id> | share <id> [--site <site>] [--sync snapshot|live] [--update] [--yes] | share <id> --status|--stop [--site <site>]';

/** One collection as text. */
export function collectionText(view: CollectionView): string {
  const lines = [`${view.title} (${view.id})${view.description ? `\n${view.description}` : ''}`];
  const source = view.source ? (view.source.kind === 'project' ? `the project ${view.source.project}` : `the session ${view.source.harness} ${view.source.session}`) : null;
  lines.push(source ? `Follows ${source}: ${view.follow}.` : 'No source.');
  for (const [site, share] of Object.entries(view.shares)) {
    const behind = share.behind
      ? `; behind: ${[share.behindBy?.list ? 'the list' : '', share.behindBy?.members.length ? `${share.behindBy.members.length} artifact(s) changed` : ''].filter(Boolean).join(', ') || 'changed'} (collection share ${view.id} --update --site ${site})`
      : '';
    lines.push(`Shared on ${site}${share.sync === 'live' ? ' (live artifacts)' : ''}: ${share.url}${share.auto && share.sync !== 'live' ? ' (automatic updates)' : ''}${behind}`);
  }
  for (const [site, ended] of Object.entries(view.ended ?? {})) lines.push(`No longer shared on ${site} (${ended.status}): ${ended.url}`);
  if (!view.items.length) lines.push('No artifacts.');
  let section: string | undefined;
  for (const item of view.items) {
    if (item.section !== section) {
      section = item.section;
      if (section) lines.push(`## ${section}`);
    }
    const states = Object.entries(item.shared ?? {}).map(([site, s]) => `${site}: ${s.state === 'on' ? `${s.url}${s.ownLink ? ' (and its own link)' : ''}${s.behind ? ', behind' : ''}` : s.state === 'waiting' ? 'not sent yet' : `left out${s.reason ? ` (${s.reason.message})` : ''}`}`);
    lines.push(`- ${item.summary ? `${item.summary.title} (${item.artifact}, ${item.summary.type})` : `${item.artifact} (gone or in the trash)`}${item.hidden ? ' [hidden]' : ''}${states.length ? `  ${states.join('; ')}` : ''}`);
  }
  if (view.suggested.length) {
    lines.push('Waiting to be added (collection add, or collection dismiss):');
    for (const s of view.suggested) lines.push(`- ${s.title} (${s.id}, ${s.type})${s.source === 'agent' ? ', asked by an agent' : ''}`);
  }
  return lines.join('\n');
}

function shareText(view: CollectionShareView): string {
  const lines = [collectionText(view.collection)];
  for (const [site, p] of Object.entries(view.progress)) {
    if (p.phase === 'failed') {
      lines.push(`On ${site}: ${p.error ?? 'failed'}${p.code ? ` (${p.code})` : ''}.`);
      // Every artifact that did not go, when more than the one above.
      if ((p.failures?.length ?? 0) > 1) for (const f of p.failures!) lines.push(`  ${f.title ?? f.artifact} (${f.artifact}) did not go: ${f.message}${f.code ? ` (${f.code})` : ''}`);
    }
    else if (p.phase !== 'done') lines.push(`On ${site}: ${p.phase} ${p.artifacts_done} of ${p.artifacts_total}…`);
  }
  for (const [site, live] of Object.entries(view.live ?? {})) {
    if (live.manage === 'reconnect') lines.push(`Who may open it on ${site} is changed on the site, or from here once you connect this computer again: open-artifacts site login ${site}.`);
    else if (live.manage === 'site') lines.push(`Who may open it on ${site} is changed on the site.`);
    else if (live.sharing?.cloud) lines.push(`On ${site} it opens for: ${live.sharing.cloud.access === 'restricted' ? 'the people it is shared with' : live.sharing.cloud.access === 'link' ? 'anyone with the link' : 'everyone'}.`);
  }
  return lines.join('\n');
}

function factsText(facts: CollectionShareFacts): string {
  if (facts.sync === 'live') {
    const lines = [`Sharing the collection ${facts.id} on ${facts.site} (${facts.endpoint}) as the site's own: whoever it is shared with there can open each artifact in it.`];
    if (facts.reused.length) lines.push(`Live there already: ${facts.reused.join(', ')}.`);
    if (facts.publishes?.length) lines.push(`Published there now (the site's copy becomes the original): ${facts.publishes.join(', ')}.`);
    for (const s of facts.skipped) lines.push(`Left out: ${s.artifact}: ${s.message}`);
    return lines.join('\n');
  }
  const lines = [`Sharing the collection ${facts.id} on ${facts.site} (${facts.endpoint}): anyone with its link can open each artifact in it.`];
  if (facts.reused.length) lines.push(`Already shared there, used as they are: ${facts.reused.join(', ')}.`);
  if (facts.uploads.length) lines.push(`Uploaded now (${facts.uploads.length}, no link of their own): ${facts.uploads.map((u) => `${u.artifact} (${u.files} file(s), ${u.bytes} bytes)`).join(', ')}.`);
  for (const s of facts.skipped) lines.push(`Left out: ${s.artifact}: ${s.message}`);
  if (facts.places.left !== null) lines.push(`It takes ${facts.places.needed} of the ${facts.places.left} share(s) the account has left.`);
  if (facts.terms_url) lines.push(`Terms: ${facts.terms_url}`);
  return lines.join('\n');
}

/** Runs `open-artifacts collection <sub>`. Throws the daemon's error on a failure. */
export async function collectionCommand(sub: string | undefined, io: CollectionCommandIo): Promise<void> {
  const { args, out } = io;
  const json = has(args, 'json');
  const show = (view: CollectionView, said?: string): void => out(json ? view : `${said ? `${said}\n` : ''}${collectionText(view)}`);
  const get = async (id: string): Promise<CollectionView> => (await io.call<{ collection: CollectionView }>(COLLECTIONS_ROUTES.get, undefined, { id })).collection;
  switch (sub ?? 'list') {
    case 'list': {
      const artifact = valueOf(args, 'artifact');
      if (args.length) throw usage(USAGE);
      const { collections } = await io.call<{ collections: CollectionView[] }>(COLLECTIONS_ROUTES.list, undefined, artifact ? { artifact } : undefined);
      if (json) return out({ collections });
      if (!collections.length) return out('No collections.');
      return out(collections.map((c) => `${c.id}\t${c.title}\t${c.items.length} artifact(s)${Object.keys(c.shares).length ? `\tshared on ${Object.keys(c.shares).join(', ')}` : ''}${c.suggested.length ? `\t${c.suggested.length} waiting` : ''}`).join('\n'));
    }
    case 'show': {
      const [id] = args;
      if (!id || args.length > 1) throw usage('collection show <id>');
      return show(await get(id));
    }
    case 'create': {
      const follow = valueOf(args, 'follow');
      const description = valueOf(args, 'description');
      const harness = valueOf(args, 'harness');
      const session = valueOf(args, 'session');
      let project: string | undefined;
      const p = args.indexOf('--project');
      if (p >= 0) {
        const next = args[p + 1];
        // `--project` alone: the project of the folder the command runs in. A folder is written as a path (`.`, `/`, `~`, a separator).
        const dir = next !== undefined && !next.startsWith('--') && !looksLikeArtifact(next) && /^[.~/\\]|[/\\]/.test(next) ? next : undefined;
        args.splice(p, dir !== undefined ? 2 : 1);
        project = projectOf(resolve(io.cwd, dir ?? '.')).project;
      }
      const [title, ...artifacts] = args;
      if (!title) throw usage('collection create <title> [--project [<dir>]] [--session <id>] [--follow off|suggest|auto] [<artifact>…]');
      if (follow !== undefined && follow !== 'off' && follow !== 'suggest' && follow !== 'auto') throw usage('--follow off|suggest|auto');
      if (project && session) throw usage('collection create: --project or --session, not both.');
      if (follow === 'auto') io.personOnly('collection-follow', `open-artifacts collection create ${JSON.stringify(title)} … --follow auto`);
      const sessionHarness = harness ?? io.agent?.harness;
      if (session && !sessionHarness) throw usage('collection create --session <id> --harness <name> (the app the session is in).');
      const source = project ? { kind: 'project', project } : session ? { kind: 'session', harness: sessionHarness, session } : undefined;
      const { collection } = await io.call<{ collection: CollectionView }>(COLLECTIONS_ROUTES.create, {
        title,
        ...(description !== undefined ? { description } : {}),
        ...(artifacts.length ? { artifacts } : {}),
        ...(source ? { source } : {}),
        ...(follow ? { follow } : {}),
      });
      return show(collection, json ? undefined : `Made the collection ${collection.id}.`);
    }
    case 'add':
    case 'remove':
    case 'dismiss': {
      const section = sub === 'add' ? valueOf(args, 'section') : undefined;
      const [id, ...artifacts] = args;
      if (!id || !artifacts.length) throw usage(`collection ${sub} <id> <artifact>…`);
      const done = await io.call<{ collection: CollectionView; waiting?: string[] }>(COLLECTIONS_ROUTES.items, { id, [sub as string]: artifacts, ...(section !== undefined ? { section } : {}) });
      if (json) return out(done);
      const said = done.waiting?.length
        ? `The collection is shared: ${done.waiting.join(', ')} wait${done.waiting.length === 1 ? 's' : ''} for the person to add ${done.waiting.length === 1 ? 'it' : 'them'} (open-artifacts collection add ${id} … in their own terminal, or the Library).`
        : sub === 'add'
          ? 'Added.'
          : sub === 'remove'
            ? 'Taken out.'
            : 'Passed over: not suggested again.';
      return show(done.collection, said);
    }
    case 'hide':
    case 'unhide': {
      const [id, ...artifacts] = args;
      if (!id || !artifacts.length) throw usage(`collection ${sub} <id> <artifact>…`);
      const current = await get(id);
      const ids = new Set(artifacts.map((a) => a.replace(/^open-artifacts:\/\/artifact\//, '')));
      const missing = [...ids].filter((a) => !current.items.some((i) => i.artifact === a));
      if (missing.length) throw new OpenArtifactsError('invalid_argument', `Not in the collection: ${missing.join(', ')}.`);
      const items = current.items.map((i) => ({ artifact: i.artifact, ...(i.section !== undefined ? { section: i.section } : {}), ...((ids.has(i.artifact) ? sub === 'hide' : i.hidden) ? { hidden: true } : {}) }));
      const done = await io.call<{ collection: CollectionView }>(COLLECTIONS_ROUTES.items, { id, items });
      return show(done.collection, json ? undefined : sub === 'hide' ? 'Hidden: left out of shared copies from the next send.' : 'Shown again: in shared copies from the next send.');
    }
    case 'follow': {
      const [id, follow] = args;
      if (!id || (follow !== 'off' && follow !== 'suggest' && follow !== 'auto') || args.length > 2) throw usage('collection follow <id> off|suggest|auto');
      if (follow === 'auto') io.personOnly('collection-follow', `open-artifacts collection follow ${id} auto`);
      const { collection } = await io.call<{ collection: CollectionView }>(COLLECTIONS_ROUTES.update, { id, follow });
      return show(collection, json ? undefined : `It follows its source: ${follow}.`);
    }
    case 'delete': {
      const [id] = args;
      if (!id || args.length > 1) throw usage('collection delete <id>');
      const done = await io.call<{ deleted: true }>(COLLECTIONS_ROUTES.delete, { id });
      return out(json ? done : `Deleted the collection ${id}; its artifacts are where they were.`);
    }
    case 'share': {
      const site = valueOf(args, 'site');
      const auto = valueOf(args, 'auto');
      const stop = has(args, 'stop');
      const status = has(args, 'status');
      const fresh = has(args, 'fresh');
      const update = has(args, 'update');
      const yes = has(args, 'yes');
      const noCopy = has(args, 'no-copy');
      const sync = valueOf(args, 'sync');
      const access = valueOf(args, 'access');
      const role = valueOf(args, 'role');
      const [id] = args;
      const line = 'collection share <id> [--site <site>] [--sync snapshot|live] [--access link|restricted|public] [--role viewer|commenter|editor] [--update] [--no-copy] [--auto on|off] [--yes] | --status [--fresh] | --stop [--site <site>]';
      if (!id || args.length > 1) throw usage(line);
      if (auto !== undefined && auto !== 'on' && auto !== 'off') throw usage('--auto on|off');
      if (sync !== undefined && sync !== 'snapshot' && sync !== 'live') throw usage('--sync snapshot|live');
      if (access !== undefined && access !== 'link' && access !== 'restricted' && access !== 'public') throw usage('--access link|restricted|public');
      if (role !== undefined && role !== 'viewer' && role !== 'commenter' && role !== 'editor') throw usage('--role viewer|commenter|editor');
      if (stop && status) throw usage(line);
      const at = site ? ` --site ${site}` : '';
      const shown = (view: CollectionShareView, said?: string): void => out(json ? view : `${said ? `${said}\n` : ''}${shareText(view)}`);
      if (status) return shown(await io.call<CollectionShareView>(COLLECTIONS_ROUTES.shareStatus, undefined, { id, ...(fresh ? { fresh: '1' } : {}) }));
      if (stop) {
        io.personOnly('collection-stop', `open-artifacts collection share ${id} --stop${at}`);
        const view = await io.call<CollectionShareView>(COLLECTIONS_ROUTES.shareStop, { id, ...(site ? { site } : {}) });
        return shown(view, json ? undefined : `Stopped sharing the collection ${id}${site ? ` on ${site}` : ''}: its link no longer opens.`);
      }
      const command = `open-artifacts collection share ${id}${at}${sync ? ` --sync ${sync}` : ''}${access ? ` --access ${access}` : ''}${role ? ` --role ${role}` : ''}${update ? ' --update' : ''}${noCopy ? ' --no-copy' : ''}${auto ? ` --auto ${auto}` : ''}`;
      io.personOnly('collection-share', command);
      const current = await get(id);
      const sharedOn = site ?? (Object.keys(current.shares).length === 1 ? Object.keys(current.shares)[0] : undefined);
      // Only the settings: no send.
      if (auto !== undefined && sharedOn && current.shares[sharedOn] && !update && !noCopy && !yes && !sync && !access && !role) {
        const view = await io.call<CollectionShareView>(COLLECTIONS_ROUTES.shareSettings, { id, site: sharedOn, auto: auto === 'on' });
        return shown(view, json ? undefined : `Automatic updates ${auto}.`);
      }
      const facts = await io.call<CollectionShareFacts>(COLLECTIONS_ROUTES.shareFacts, undefined, { id, ...(sharedOn ? { site: sharedOn } : {}), ...(sync ? { sync } : {}) });
      if (!facts.signedIn) throw new OpenArtifactsError('unauthorized', `This computer is not signed in to ${facts.site}.`, { fix: `Sign in first: open-artifacts site login ${facts.site}.` });
      if (!facts.can_share && facts.refusal) throw new OpenArtifactsError(facts.refusal.code, facts.refusal.message);
      // A first share, or one that uploads: the person sees what goes and says yes.
      if (!yes && (!current.shares[facts.site] || facts.uploads.length || facts.publishes?.length)) {
        const question = factsText(facts);
        if (!io.interactive) throw new OpenArtifactsError('invalid_argument', `Nothing was shared: there is no terminal to ask at.\n${question}`, { fix: `Read the above, then run ${command} --yes.` });
        io.say(question);
        const answer = (await io.ask('Share it? [y/N] ')).trim().toLowerCase();
        if (answer !== 'y' && answer !== 'yes') return out('Nothing was shared.');
      }
      const view = await io.call<CollectionShareView>(COLLECTIONS_ROUTES.share, {
        id,
        site: facts.site,
        ...(sync ? { sync } : facts.sync ? { sync: facts.sync } : {}),
        ...(access ? { access } : {}),
        ...(role ? { role } : {}),
        ...(update ? { update: true } : {}),
        ...(noCopy ? { allow_copy: false } : {}),
        ...(auto !== undefined ? { auto: auto === 'on' } : {}),
      });
      const share = view.collection.shares[facts.site];
      return shown(view, json ? undefined : share ? `Shared on ${facts.site}: ${share.url}` : undefined);
    }
    default:
      throw usage(USAGE);
  }
}

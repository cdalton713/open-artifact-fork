/**
 * `open-artifacts marketplace add | list | update | remove | build` and `open-artifacts types search`: the command line
 * of the marketplaces (`marketplaces.ts`). All but `build` go through the daemon; `build` writes a marketplace's lock
 * in this process (`marketplace-build.ts`). Adding, removing and reading a marketplace again are the person's: refused
 * inside an agent's session.
 */

import { resolve } from 'node:path';
import {
  LIBRARY_ROUTES,
  MARKETPLACE_NOTICE,
  parseMarketplaceSource,
  type GalleryEntry,
  type MarketplaceAddResponse,
  type MarketplaceSearchResponse,
  type MarketplacesResponse,
  type MarketplaceView,
} from '@openartifactsai/protocol';
import type { ShareCommandIo } from './cli-share.ts';
import { marketplaceBuild } from './marketplace-build.ts';
import { expandHome } from './paths.ts';
import { loadSettings } from './settings.ts';
import { TypeRegistry } from './types.ts';

/** What the marketplace commands are given: the share commands' io, and the working folder a relative one is in. */
export interface MarketplaceCommandIo extends ShareCommandIo {
  cwd: string;
}

const USAGE_LINE = 'marketplace add <owner/repo[/path][#ref] | https://…/marketplace.json | folder> [--as <name>] | list [--json] | update [<name>] | remove <name> | build [<folder>] [--check]';

const take = (args: string[], name: string): boolean => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};
const valueOf = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};

/** One marketplace on one line, then its failure on the next. */
function viewText(v: MarketplaceView): string {
  const read = v.readAt ? `${v.entries ?? 0} entries, read ${v.readAt.slice(0, 16).replace('T', ' ')}${v.at ? ` at ${v.at.slice(0, 12)}` : ''}${v.signed ? `, signed ${v.signed.at.slice(0, 10)}, list ${v.signed.sequence}` : ''}` : 'not read yet';
  return `${v.name}${v.official ? ' (official)' : ''}\t${v.sourceText}\t${read}${v.error ? `\n  ${v.code ?? 'error'}: ${v.error}` : ''}`;
}

/** One entry of a search on one line: its name to install it by, version, name, pitch, and how it stands here. */
function entryText(e: GalleryEntry): string {
  const pitch = e.summary || e.title || e.description;
  const kind = e.base ? `template on ${e.base.join(', ')}` : 'type';
  const here = e.standing === 'new' ? '' : `  [${e.standing === 'update' ? `update: ${e.local?.version ?? '?'} here` : e.standing}${e.local && e.local.id !== e.slug ? `: ${e.local.id}` : ''}]`;
  return `${e.key}\t${e.version}\t${e.name} (${kind})${pitch ? ` — ${pitch}` : ''}${here}`;
}

/** `open-artifacts marketplace …`; answers the exit code. */
export async function marketplaceCommand(sub: string | undefined, io: MarketplaceCommandIo): Promise<number> {
  const args = io.args;
  const json = take(args, 'json');
  switch (sub ?? 'list') {
    case 'add': {
      const as = valueOf(args, 'as');
      const [input] = args;
      if (!input) throw new Error(`usage: open-artifacts ${USAGE_LINE}`);
      // A folder is sent as an absolute path: the daemon has no working folder of the person's.
      const parsed = parseMarketplaceSource(input);
      const source = parsed?.source === 'directory' ? resolve(io.cwd, expandHome(parsed.path)) : input;
      io.personOnly('marketplace-add', `open-artifacts marketplace add ${source}${as ? ` --as ${as}` : ''}`);
      const added = await io.call<MarketplaceAddResponse & { notes?: string[] }>(LIBRARY_ROUTES.marketplacesAdd, { source, ...(as ? { as } : {}) });
      if (json) io.out(added);
      else {
        io.out(`Added ${added.marketplace.name}${added.marketplace.official ? ' (official)' : ''} (${added.marketplace.sourceText}): ${added.entries} entries.`);
        for (const note of added.notes ?? []) io.say(`  note: ${note}`);
        io.say('Adding a marketplace installs nothing and does not trust it: each install still shows what the package is and asks (open-artifacts types search, then types install <slug>@<marketplace>).');
      }
      return 0;
    }
    case 'list': {
      const answer = await io.call<MarketplacesResponse>(LIBRARY_ROUTES.marketplaces);
      if (json) io.out(answer);
      else io.out(answer.marketplaces.length ? answer.marketplaces.map(viewText).join('\n') : 'No marketplaces. Add one: open-artifacts marketplace add <owner/repo | https://… | folder>');
      return 0;
    }
    case 'update': {
      const [name] = args;
      io.personOnly('marketplace-update', `open-artifacts marketplace update${name ? ` ${name}` : ''}`);
      if (name) {
        const one = await io.call<MarketplaceAddResponse & { notes?: string[] }>(LIBRARY_ROUTES.marketplacesUpdate, { name });
        if (json) io.out(one);
        else {
          io.out(viewText(one.marketplace));
          for (const note of one.notes ?? []) io.say(`  note: ${note}`);
        }
        return 0;
      }
      const all = await io.call<MarketplacesResponse>(LIBRARY_ROUTES.marketplacesUpdate, {});
      io.out(json ? all : all.marketplaces.map(viewText).join('\n') || 'No marketplaces.');
      return all.marketplaces.some((m) => m.error) ? 1 : 0;
    }
    case 'remove': {
      const [name] = args;
      if (!name) throw new Error('usage: open-artifacts marketplace remove <name>');
      io.personOnly('marketplace-remove', `open-artifacts marketplace remove ${name}`);
      const removed = await io.call<{ removed: string; installed: string[] }>(LIBRARY_ROUTES.marketplacesRemove, { name });
      if (json) io.out(removed);
      else {
        io.out(`Removed ${removed.removed}.`);
        if (removed.installed.length) io.say(`The types installed from it stay: ${removed.installed.join(', ')} (open-artifacts types uninstall <id> removes one).`);
      }
      return 0;
    }
    case 'build': {
      const check = take(args, 'check');
      const dir = resolve(io.cwd, args[0] ?? '.');
      const settings = loadSettings();
      const registry = new TypeRegistry(() => settings);
      try {
        const built = await marketplaceBuild(dir, { settings, registry, check });
        if (json) io.out(built);
        else if (check) {
          io.out(built.ok ? `${built.file} is up to date (${built.entries} entries).` : `${built.file} is out of date:\n${(built.stale ?? []).map((s) => `  ${s}`).join('\n')}\nRun open-artifacts marketplace build ${args[0] ?? '.'} and commit it.`);
        } else io.out(`${built.changed ? 'Wrote' : 'Unchanged:'} ${built.file} (${built.entries} entries).`);
        for (const note of built.notes) io.say(`  note: ${note}`);
        return built.ok ? 0 : 1;
      } finally {
        registry.close();
      }
    }
    default:
      throw new Error(`usage: open-artifacts ${USAGE_LINE}`);
  }
}

/** `open-artifacts types search <words> [--json]`: the entries of every marketplace, as last read, that match. */
export async function typesSearchCommand(io: ShareCommandIo): Promise<number> {
  const json = take(io.args, 'json');
  const q = io.args.join(' ').trim();
  const answer = await io.call<MarketplaceSearchResponse>(LIBRARY_ROUTES.marketplacesSearch, undefined, { q });
  if (json) {
    io.out(answer);
    return 0;
  }
  io.out(answer.entries.length ? answer.entries.map(entryText).join('\n') : q ? `No entry matches ${JSON.stringify(q)}.` : 'No entries.');
  if (answer.unread.length) io.say(`Not read yet (or not readable): ${answer.unread.join(', ')}. open-artifacts marketplace update reads them.`);
  if (answer.entries.length) {
    io.say('Install one with open-artifacts types install <slug>@<marketplace>: it shows what the package is and asks first.');
    io.say(MARKETPLACE_NOTICE);
  }
  return 0;
}

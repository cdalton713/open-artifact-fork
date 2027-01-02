/**
 * How an agent comes to a template it was not told about by name.
 *
 * Two places: the always-on prompt (MCP instructions, `/api/open-artifacts.tools`), which lists the installed templates
 * apart from the types, the ones used last with their full line ({@link promptTypes}); and quickstart, which picks a
 * type only when the intent names it exactly and otherwise answers the catalog, one line per template and type, for
 * the agent to choose from (`quickstart.ts` in the protocol; {@link quickstartCandidates} is what it reads of the
 * types here). An intent that names a built-in type ("slides") gets that type, never a template whose intents copy
 * it. When the type quickstart answers is a template, its `next` asks the agent to say which one it used if the person
 * did not name it ({@link chosenTemplateNote}). The install and update previews show the person the line the prompt
 * will carry ({@link previewPromptLine}).
 */

import { entryKey, templateBases, templateLine, type ArtifactRecord, type ArtifactTypeManifest, type QuickstartCandidate, type TypeSummary } from '@openartifactsai/protocol';
import { installedEntry, installedLookup, typeSourceKind } from './type-packages.ts';
import { readFrontmatter, type TypeInfo } from './types.ts';

/**
 * When an artifact was last made with each template (or type), by id, in milliseconds: from the artifact records'
 * `createdAt` and `template.slug`, as the home page counts it. Nothing is kept apart from the records.
 */
export function lastUsedByType(records: ReadonlyArray<Pick<ArtifactRecord, 'type' | 'createdAt' | 'template'>>): Map<string, number> {
  const out = new Map<string, number>();
  const note = (id: string, at: number): void => {
    if (Number.isFinite(at) && at > (out.get(id) ?? -Infinity)) out.set(id, at);
  };
  for (const record of records) {
    const at = Date.parse(record.createdAt);
    if (record.template?.slug) note(record.template.slug, at);
    note(record.type, at);
  }
  return out;
}

/** A type installed from a marketplace: its entry as the person sees it (`translate@baoyu`); else null. */
export function marketplaceEntryOf(t: Pick<TypeInfo, 'id' | 'scope'>, lookup = installedEntry): string | null {
  if (t.scope !== 'installed') return null;
  const m = lookup(t.id)?.marketplace;
  return m ? entryKey(m.slug, m.name) : null;
}

/** The name an agent gives the person for a template: its marketplace entry when it has one, else its id. */
export const templateName = (t: Pick<TypeInfo, 'id' | 'scope'>, lookup = installedEntry): string => marketplaceEntryOf(t, lookup) ?? t.id;

/**
 * The types the always-on prompt lists, as {@link TypeSummary}: where each comes from, a template's bases, its
 * marketplace entry and when it was last used (only for templates: the prompt orders them by it).
 */
export function promptTypes(types: readonly TypeInfo[], offers: ReadonlySet<string>, used: () => ReadonlyMap<string, number>): TypeSummary[] {
  const anyTemplate = types.some((t) => t.base.length > 0);
  const lastUsed = anyTemplate ? used() : new Map<string, number>();
  const lookup = installedLookup();
  return types.map((t) => ({
    id: t.id,
    title: t.title,
    when: t.when,
    description: t.description,
    exports: t.exports,
    offer: offers.has(t.id) ? t.offer : null,
    source: typeSourceKind(t.scope),
    ...(t.base.length ? { base: t.base, entry: marketplaceEntryOf(t, lookup), lastUsed: lastUsed.get(t.id) ?? null } : {}),
  }));
}

/**
 * The types quickstart matches and lists, as {@link QuickstartCandidate}: where each comes from, its intents, a
 * template's bases, its marketplace entry and, for what the person added, when it was last used (the catalog lists
 * those used last first, and they keep their full line longest).
 */
export function quickstartCandidates(types: readonly TypeInfo[], used: () => ReadonlyMap<string, number>, lookup = installedLookup()): QuickstartCandidate[] {
  const lastUsed = types.some((t) => t.scope !== 'builtin') ? used() : new Map<string, number>();
  return types.map((t) => ({
    id: t.id,
    title: t.title,
    when: t.when,
    description: t.description,
    intents: t.intents,
    source: typeSourceKind(t.scope),
    ...(t.base.length ? { base: t.base } : {}),
    ...(t.scope !== 'builtin' ? { entry: marketplaceEntryOf(t, lookup), lastUsed: lastUsed.get(t.id) ?? null } : {}),
  }));
}

/**
 * What quickstart's `next` adds when the type it answers is a template: if the person did not name it, say which one
 * was used. Neither an intent nor a `type` says whether they did (the agent may have chosen it from the catalog, or
 * "use the translate template" may have come as an intent), so it asks.
 */
export function chosenTemplateNote(t: Pick<TypeInfo, 'id' | 'scope' | 'base'>, lookup = installedEntry): string | null {
  if (!t.base.length) return null;
  const name = templateName(t, lookup);
  return `${name} is a template: if the person did not name it, say in one line of your reply that you used the template ${name}, so they can ask for another.`;
}

/**
 * The line the always-on prompt will carry for a template being installed or updated, exactly as the prompt writes it
 * (in full, as for one used lately); null for a type with a page of its own. Its title, `when` and description are
 * taken as the registry takes them (`readTypeFolder`): the manifest's, else its SKILL.md's front matter, else the id.
 */
export function previewPromptLine(
  manifest: (ArtifactTypeManifest & Record<string, unknown>) | null,
  o: { id: string; skill?: string | null; entry?: string | null },
): string | null {
  if (!manifest) return null;
  const base = templateBases(manifest);
  if (!base.length) return null;
  const fm = o.skill ? readFrontmatter(o.skill) : {};
  return templateLine({
    id: o.id,
    title: str(manifest.title) ?? str(manifest.name) ?? str(fm.name) ?? o.id,
    when: str(manifest.when),
    description: String(manifest.description ?? fm.description ?? '').trim(),
    source: 'installed',
    base,
    entry: o.entry ?? null,
  });
}

/** A manifest's string field as the registry reads it: a string that is not empty, else null. */
const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

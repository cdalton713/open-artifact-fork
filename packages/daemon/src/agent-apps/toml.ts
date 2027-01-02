/**
 * Just enough TOML to read what Codex and Grok Build keep about plugins: `[table]` and `[a."b@c"]` headers, and
 * `key = value` lines whose value is a string, a boolean or an array of strings. Anything else is skipped; nothing is
 * ever written back.
 */

/** A table's keys and values. */
export type TomlTable = Record<string, string | boolean | string[]>;

/** One `[header]`'s parts: `marketplaces.open-artifacts` → [marketplaces, open-artifacts]; quotes kept apart. */
function headerParts(header: string): string[] {
  const parts: string[] = [];
  for (const match of header.matchAll(/\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*(?:\.|$)/g)) {
    parts.push(match[1] !== undefined ? match[1].replace(/\\(.)/g, '$1') : (match[2] ?? match[3] ?? ''));
  }
  return parts;
}

/** A value: a quoted string, `true`/`false`, or an array of strings; `undefined` for anything else. */
function valueOf(raw: string): string | boolean | string[] | undefined {
  const value = raw.replace(/\s+#.*$/, '').trim();
  if (value === 'true' || value === 'false') return value === 'true';
  const quoted = /^"((?:[^"\\]|\\.)*)"$|^'([^']*)'$/.exec(value);
  if (quoted) return quoted[1] !== undefined ? quoted[1].replace(/\\(.)/g, '$1') : quoted[2];
  if (value.startsWith('[') && value.endsWith(']')) return [...value.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]!));
  return undefined;
}

/** The tables of a TOML text, by their header's parts joined with a NUL (the top level is ``). */
export function readToml(source: string): Map<string, TomlTable> {
  const tables = new Map<string, TomlTable>([['', {}]]);
  let current = tables.get('')!;
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    // `[[skills.config]]`: one of a list of tables. Nothing here reads those, but their keys are not the table's above.
    if (/^\[\[.+\]\]\s*(?:#.*)?$/.test(trimmed)) {
      current = {};
      continue;
    }
    const header = /^\[([^[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
    if (header) {
      const key = headerParts(header[1]!).join('\0');
      current = tables.get(key) ?? {};
      tables.set(key, current);
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+|"[^"]*")\s*=\s*(.+)$/.exec(trimmed);
    if (!pair) continue;
    const value = valueOf(pair[2]!);
    if (value !== undefined) current[pair[1]!.replace(/^"|"$/g, '')] = value;
  }
  return tables;
}

/** The table `[parts…]`, or `null`. */
export function tomlTable(tables: Map<string, TomlTable>, ...parts: string[]): TomlTable | null {
  return tables.get(parts.join('\0')) ?? null;
}

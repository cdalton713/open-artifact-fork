/**
 * Just enough YAML to read what Hermes Agent keeps about plugins: a plugin's `plugin.yaml` (top-level `name:` and
 * `version:`) and the lists `plugins.enabled` and `plugins.disabled` of its `config.yaml`. A line-based reader, not a
 * parser: anything it does not recognize (anchors, block scalars, a list of mappings, a tab-indented file) is "unknown"
 * (`null`), never an error. Nothing is ever written back.
 */

/** A scalar's text: quotes removed, a trailing ` # comment` dropped; `null` for an empty value or a structure. */
function scalarOf(raw: string): string | null {
  const value = raw.trim();
  const quoted = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$|^'([^']*)'\s*(?:#.*)?$/.exec(value);
  if (quoted) return (quoted[1] !== undefined ? quoted[1].replace(/\\(.)/g, '$1') : quoted[2]) || null;
  const plain = value.replace(/\s+#.*$/, '').trim();
  if (!plain || plain.startsWith('#') || /^[|>&*!{[%@`]/.test(plain)) return null;
  return plain;
}

/** The text of the top-level scalar `key:` (column 0), or `null`. */
export function yamlScalar(source: string, key: string): string | null {
  for (const line of source.split(/\r?\n/)) {
    if (!line.startsWith(`${key}:`)) continue;
    return scalarOf(line.slice(key.length + 1));
  }
  return null;
}

const indentOf = (line: string): number => /^ */.exec(line)![0].length;
const blank = (line: string): boolean => !line.trim() || line.trim().startsWith('#');

/**
 * The list `section.key` (a top-level block mapping `section:` holding `key:` as a flow list `[a, b]` or a block list
 * of `- item` lines), or `null` when it cannot be told: the file has a tab for indentation, the section is not a
 * block mapping, the list holds anything but plain scalars. A missing section or key is an empty list.
 */
export function yamlList(source: string, section: string, key: string): string[] | null {
  const lines = source.split(/\r?\n/);
  if (lines.some((line) => /^\s*\t/.test(line))) return null;
  const at = lines.findIndex((line) => line.startsWith(`${section}:`));
  if (at < 0) return [];
  const rest = lines[at]!.slice(section.length + 1).trim();
  if (rest && !rest.startsWith('#')) return /^\{\s*\}\s*(?:#.*)?$/.test(rest) || /^(?:null|~)\s*(?:#.*)?$/.test(rest) ? [] : null;

  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    if (!blank(lines[i]!) && indentOf(lines[i]!) === 0 && !lines[i]!.startsWith('- ')) {
      end = i;
      break;
    }
  }
  const body = lines.slice(at + 1, end);
  const first = body.find((line) => !blank(line));
  if (!first) return [];
  const childIndent = indentOf(first);
  const index = body.findIndex((line) => !blank(line) && indentOf(line) === childIndent && line.slice(childIndent).startsWith(`${key}:`));
  if (index < 0) return [];

  const value = body[index]!.slice(childIndent + key.length + 1).trim();
  if (value && !value.startsWith('#')) {
    if (/^(?:null|~)\s*(?:#.*)?$/.test(value)) return [];
    const flow = /^\[(.*)\]\s*(?:#.*)?$/.exec(value);
    if (!flow) return null;
    const items: string[] = [];
    for (const part of flow[1]!.split(',')) {
      if (!part.trim()) continue;
      const item = scalarOf(part);
      if (item === null) return null;
      items.push(item);
    }
    return items;
  }

  const items: string[] = [];
  for (const line of body.slice(index + 1)) {
    if (blank(line)) continue;
    const dash = /^(\s*)-(?:\s+(.*))?$/.exec(line);
    if (!dash || dash[1]!.length < childIndent) break;
    const item = dash[2] === undefined ? null : scalarOf(dash[2]);
    if (item === null || /:\s|:$/.test(item)) return null;
    items.push(item);
  }
  return items;
}

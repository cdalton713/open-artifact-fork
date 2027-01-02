const letters = 'abcdefghijklmnopqrstuvwxyz';
const digits = '0123456789';

export function projectSuffix(random = Math.random): string {
  const one = (pool: string) => pool.charAt(Math.trunc(pool.length * random()));
  return one(letters) + one(digits) + one(letters) + one(digits);
}

const common = new Set('added-fonts assets audio components css data font fonts icons image images img js lib media model text video'.split(' '));

function ordinary(part: string) {
  if (common.has(part) || /^(?:folder\d|ds\d?)$/.test(part)) return true;
  const [base, ext, more] = part.split('.');
  return !more && !!ext && /^[a-z]+$/.test(ext) && (/^[\da-f]{8,64}$/.test(base!) || ['bundle', 'index', 'styles', 'tokens'].includes(base!));
}

/** Copy a folder or a path written in pieces, including URL-escaped spellings. */
export function renamedParts(files: ReadonlyMap<string, string>): Map<string, string> {
  const parts = new Map<string, string>();
  const add = (from: string, to: string) => {
    if (!from || from === to) return;
    parts.set(from, to);
    try {
      parts.set(encodeURI(from), to);
    } catch { /* A malformed filename has no URI spelling. */ }
  };
  for (const [oldName, newName] of files) {
    add(oldName, newName);
    const path = oldName.split('/');
    const renamed = newName.split('/');
    if (path.length !== renamed.length) continue;
    for (const [i, name] of path.entries()) {
      const suffix = i === path.length - 1 ? '' : '/';
      add(name + suffix, renamed[i]! + suffix);
      if (suffix) add(path.slice(0, i + 1).join('/') + '/', renamed.slice(0, i + 1).join('/') + '/');
    }
  }
  return parts;
}

/** Keep known segments. Choose names across the entire selection before resolving references. */
export function anonymousPaths(paths: string[], existing: ReadonlySet<string>, random = Math.random): Map<string, string> {
  function names(parts: Iterable<string>) {
    return new Set([...parts].flatMap(path => path.toLowerCase().split('/')));
  }
  const keep = names(existing);
  const reserved = names([...existing, ...paths]);
  const aliases = new Map<string, string>();
  let folder = 1;
  function segment(name: string, file: boolean) {
    const key = (file ? 'file:' : 'dir:') + name;
    if (aliases.has(key)) return aliases.get(key)!;
    if ((keep.has(name.toLowerCase()) || ordinary(name)) && name !== '..' && name !== '.') return name;
    const suffix = name.match(/(?:\.dc?)?\.[^./]+$/i)?.[0]?.toLowerCase() ?? '';
    const stem = suffix === '.dc.html' ? 'Artboard-' : 'file-';
    let replacement: string;
    let attempts = 0;
    do {
      if (file) {
        const token = attempts++ < 20 ? projectSuffix(random) : projectSuffix(random) + '-' + attempts;
        replacement = stem + token + suffix;
      } else replacement = 'folder' + folder++;
    } while (reserved.has(replacement.toLowerCase()));
    reserved.add(replacement.toLowerCase());
    aliases.set(key, replacement);
    return replacement;
  }
  return new Map(paths.map(path => {
    const parts = path.split('/');
    return [path, parts.map((part, i) => segment(part, i === parts.length - 1)).join('/')];
  }));
}

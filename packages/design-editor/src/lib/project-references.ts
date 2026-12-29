/** File names in HTML, JavaScript and CSS stored alongside an artboard. */
const fileTypes = new Set([
  'avif bmp gif ico jpeg jpg png svg tif tiff webp',
  'aac flac m4a m4v mov mp3 mp4 oga ogg ogv opus srt vtt wav weba webm',
  'eot otf ttf woff woff2',
  'css csv glb gltf htm html js json jsx md mjs pdf ts tsx txt wasm xml',
].join(' ').split(' '));

/** A folder named in code can be joined to a file name at run time. */
function leadsToFile(after: string): boolean {
  if (/^["'\x60]|^[{$]\{/.test(after)) return true;
  const name = /^[\w%./@-]{1,406}/.exec(after)?.[0];
  if (!name) return false;
  for (const part of name.matchAll(/-[a-z]\d[a-z]\d|\.([a-zA-Z0-9]{1,5})/g)) {
    if (part.index > 400) break;
    if (!part[1]) return true;
    const following = after[part.index + part[0].length] ?? '';
    if (fileTypes.has(part[1].toLowerCase()) && !/[\w(]/.test(following)) return true;
  }
  return false;
}

const qualified = /^(?:\/|\.\.?\/|_blob\/|data:|blob:|https?:)/;

export interface GrowthLimit { left: number }

/** Prefer the most specific known path. A bare file name can also match at
 * the end of a relative path when it refers to only one project file. */
export function redirectFiles(
  text: string,
  paths: ReadonlyMap<string, string>,
  ambiguous: ReadonlySet<string> = new Set(),
  limit?: GrowthLimit,
): string {
  return fileRedirector(paths, ambiguous, limit)(text);
}

/** Build the name lookup once per board and share it across all of its references. */
export function fileRedirector(paths: ReadonlyMap<string, string>, ambiguous: ReadonlySet<string>, limit?: GrowthLimit) {
  if (paths.size === 0) return (text: string) => text;
  const byStart = new Map<string, string[]>();
  for (const file of paths.keys()) {
    if (!file) continue;
    const initial = file[0]!;
    const choices = byStart.get(initial) ?? [];
    choices.push(file);
    byStart.set(initial, choices);
  }
  for (const choices of byStart.values()) choices.sort((a, b) => b.length - a.length);
  // Adjacent punctuation can be both a delimiter and part of a known filename.
  const withinPath = /[\w./-]/;
  return (text: string) => {
    let last = 0;
    let result = '';
    for (let start = 0; start < text.length; start++) {
      if (start < last || (start && withinPath.test(text[start - 1]!))) continue;
      let cursor = text[start] === '/' ? start + 1 : start;
      const starts = [start];
      if (cursor !== start) starts.push(cursor);
      for (let depth = 0; depth < 16; depth++) {
        const dir = /^[\w.-]{1,100}\//.exec(text.slice(cursor, cursor + 101))?.[0];
        if (!dir) break;
        cursor += dir.length;
        starts.push(cursor);
      }
      candidates: for (const position of starts.reverse()) {
        const choices = byStart.get(text[position] ?? '');
        if (!choices) continue;
        for (const key of choices) {
          if (!text.startsWith(key, position)) continue;
          const end = position + key.length;
          if (key.endsWith('/')) {
            if (!leadsToFile(text.slice(end, end + 408))) continue;
            if (text[start - 1] === '@') break candidates;
          } else if (/^[\w-]|^\.[\da-z]/i.test(text.slice(end, end + 2))) continue;
          const prefix = text.slice(start, position);
          const folder = prefix.replace(/^(?:\/project\/|\.?\/)/, '');
          const full = folder && paths.get(folder + key);
          if (folder && full === undefined && ambiguous.has(key)) break candidates;
          const replacement = full || paths.get(key)!;
          const keep = qualified.test(replacement) ? '' : full ? prefix.slice(0, prefix.length - folder.length) : prefix;
          const growth = keep.length + replacement.length - (end - start);
          if (limit && growth > 0) {
            if (growth > limit.left) break candidates;
            limit.left -= growth;
          }
          result += text.slice(last, start) + keep + replacement;
          last = end;
          break candidates;
        }
      }
    }
    return result + text.slice(last);
  };
}

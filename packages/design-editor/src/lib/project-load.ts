import { isAccessRefused, projectPath, readProject, readWithin, type Timers } from '@openartifactsai/editor-kit';
import { isArtifactError, type ArtifactCapability, type FileListing } from '@openartifactsai/runtime';
import { uiText } from '../i18n/locale.ts';

export const CANVAS_PATH = 'project/canvas.json';
type Source = Pick<ArtifactCapability, 'list' | 'title' | 'readText'>;
type Retry = {
  delays?: readonly number[] | ((attempt: number, error: unknown) => number | undefined);
  wait?: (ms: number) => Promise<void>;
};
const timers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A new tab can ask for its first files just before access reaches them. */
export async function withAccessRetry<T>(read: () => Promise<T>, options: Retry = {}): Promise<T> {
  const delays = options.delays ?? [50, 100, 200, 400, 800];
  const wait = options.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let attempt = 0;
  while (true) {
    try {
      return await read();
    } catch (error) {
      const access = isAccessRefused(error) || isArtifactError(error, 'not_found');
      const ms = typeof delays === 'function' ? delays(attempt, error) : access ? delays[attempt] : undefined;
      if (ms === undefined) throw error;
      await wait(ms);
      attempt++;
    }
  }
}

/** A missing entry means deletion on reconnect. Check the entire answer
 * before drawing that conclusion for any path. */
function completeList(files: unknown): files is FileListing {
  if (!files || typeof files !== 'object' || Array.isArray(files)) return false;
  return Object.values(files).every((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    return 'sha256' in entry && typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256) &&
      'size' in entry && typeof entry.size === 'number' && Number.isSafeInteger(entry.size) && entry.size >= 0;
  });
}

export async function projectListing(source: { list(): Promise<unknown> }): Promise<FileListing> {
  const files = await readWithin(source.list(), 30_000, timers);
  if (!completeList(files)) {
    throw Object.assign(new Error(uiText('The file list could not be read.')), { code: 'invalid_listing' });
  }
  return files;
}

export function openDesign(source: Source, options: { allowMissingIndex?: boolean } = {}) {
  return readProject({
    title: () => withAccessRetry(() => readWithin(source.title(), 30_000, timers)),
    list: async () => {
      const files = await withAccessRetry(() => projectListing(source));
      if (!options.allowMissingIndex && !Object.hasOwn(files, CANVAS_PATH)) {
        throw Object.assign(new Error(uiText('project/canvas.json is missing.')), { code: 'no_index' });
      }
      return files;
    },
    readText: path => withAccessRetry(() => readWithin(source.readText(path), 120_000, timers)),
  }, {
    files: [CANVAS_PATH],
    item: path => path.endsWith('.dc.html') ? projectPath(path) : undefined,
  });
}

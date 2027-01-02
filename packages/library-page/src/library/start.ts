/**
 * How a host makes an artifact from a type's start form (the store's `StartRequest`), whichever way it reaches the
 * daemon (the daemon's own page, Desktop's main process, the DSH plugin's server): `artifacts.create` with the start
 * (the files by name only), then each file's bytes to `artifacts.source` under the name the create answered. No DOM:
 * a host's server side uses it too.
 */
import { LIBRARY_ROUTES, START_FILES_DIR, startFileName, type StartValues } from '@openartifactsai/protocol';

/** A start form's file as a host has it: a `File`, or its name and bytes in a process with no `File`. */
export interface StartFileLike {
  name: string;
}

/** What the form filled in (the store's `StartRequest`), with whatever files the host holds. */
export interface StartedWith<F extends StartFileLike = StartFileLike> {
  base?: string;
  prompt?: string;
  values?: StartValues;
  files?: readonly F[];
  /** The prompt the form showed, which is the first request word for word. */
  request?: string;
}

/**
 * The body of `artifacts.create` for `type` started from its form: its title, the library folder it goes in, the base
 * picked, and the start with the files' names (their bytes go after, {@link startFileUploads}).
 */
export function startedCreateBody(type: string, title: string, into: string | null | undefined, start: StartedWith): Record<string, unknown> {
  const files = (start.files ?? []).map((file) => file.name);
  return {
    type,
    title,
    ...(into ? { folderId: into } : {}),
    ...(start.base ? { base: start.base } : {}),
    start: {
      ...(start.prompt ? { prompt: start.prompt } : {}),
      values: start.values ?? {},
      ...(files.length ? { files } : {}),
      ...(start.request ? { request: start.request } : {}),
    },
  };
}

/**
 * Each file and the name it is written under (`artifacts.source`'s `name`): the create's answer `files`
 * (`sources/<name>`, in the order sent), else the file's own name cleaned as the daemon cleans it.
 */
export function startFileUploads<F extends StartFileLike>(files: readonly F[], answered: unknown): Array<{ file: F; name: string }> {
  const kept = Array.isArray(answered) ? answered : [];
  return files.map((file, index) => {
    const path = kept[index];
    const name = typeof path === 'string' && path.startsWith(`${START_FILES_DIR}/`) ? path.slice(START_FILES_DIR.length + 1) : startFileName(file.name);
    return { file, name };
  });
}

/** The address of one file's `artifacts.source`, relative to the daemon (`/api/open-artifacts.artifacts.source?…`). */
export const startFileRoute = (id: string, name: string): string => `/api/open-artifacts.${LIBRARY_ROUTES.source}?${new URLSearchParams({ id, name })}`;

/**
 * `open-artifacts://` links and what a start asks to open.
 *
 * The app takes two links. `open-artifacts://artifact/<id>`, with an id `idArg` accepts (`library.ts`), and the same
 * link of before the rename, `open-artifact://artifact/<id>` (`LEGACY_SCHEME`, `legacy.ts`: links people wrote down
 * then), open an artifact. `open-artifacts://install?entry=<slug>@<marketplace>` (this scheme only: it came after the
 * rename) opens that gallery entry's details, where Install waits for the person's click: a link never
 * installs anything. Any other form (another host, a path or query after the id, a Shell address, a type link) is
 * refused: the caller logs it and does nothing. Links come from three places: a start's arguments, macOS's `open-url` event (which may come
 * before the app is ready), and a second start's arguments, which the single-instance lock hands to the app running.
 *
 * The app never registers itself for the scheme: not in a development or test run (no `setAsDefaultProtocolClient`,
 * no `lsregister`), and a package declares it in its `Info.plist` only when asked (`scripts/info-plist.ts`).
 *
 * Pure functions: the tests check them without Electron.
 */
import { entryKey, parseEntryKey } from '@openartifactsai/protocol';
import { LEGACY_SCHEME } from './legacy.ts';
import { idArg } from './library.ts';

/** The scheme. */
export const SCHEME = 'open-artifacts';
/** The schemes taken: this one, and the one of before the rename. */
export const SCHEMES = [SCHEME, LEGACY_SCHEME] as const;
/** An artifact's link of one of {@link SCHEMES}: group 1 is the id as written. */
export const ARTIFACT_LINK = new RegExp(`^(?:${SCHEMES.join('|')}):\\/\\/artifact\\/([^/?#\\s]+)$`, 'i');
/** The longest link looked at. */
const LINK_MAX = 300;

/** The artifact id of `open-artifacts://artifact/<id>` (or `open-artifact://artifact/<id>`), or null for anything else. */
export function linkedArtifact(url: unknown) {
  if (typeof url !== 'string' || url.length > LINK_MAX) return null;
  const match = ARTIFACT_LINK.exec(url);
  if (!match) return null;
  try {
    return idArg(match[1]);
  } catch {
    return null;
  }
}

/** A gallery entry's install link: group 1 is the entry as written (`<slug>@<marketplace>`, maybe percent-encoded). */
export const INSTALL_LINK = new RegExp(`^${SCHEME}:\\/\\/install\\/?\\?entry=([^&#\\s]+)$`, 'i');

/** The gallery entry (`<slug>@<marketplace>`) of `open-artifacts://install?entry=<slug>@<marketplace>`, or null for anything else. */
export function linkedEntry(url: unknown) {
  if (typeof url !== 'string' || url.length > LINK_MAX) return null;
  const match = INSTALL_LINK.exec(url);
  if (!match) return null;
  let written: string;
  try {
    written = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  const entry = parseEntryKey(written);
  return entry ? entryKey(entry.slug, entry.marketplace) : null;
}

/** What a link asks: an artifact to open, or a gallery entry to install; null for a link of another form. */
export function linkOf(url: unknown): { open: string } | { install: string } | null {
  const id = linkedArtifact(url);
  if (id) return { open: id };
  const entry = linkedEntry(url);
  return entry ? { install: entry } : null;
}

/** Whether an argument is meant as a link of the schemes (to be taken or refused). */
export const isLink = (value: unknown) => typeof value === 'string' && SCHEMES.some((scheme) => value.toLowerCase().startsWith(`${scheme}:`));

/**
 * What a start's arguments ask to open, in order: each `--open <ref>` (an id, a link, a Shell address; a link is
 * checked as `linkOf` checks it) and each bare `open-artifacts:` (or `open-artifact:`) argument. `installs`: the gallery
 * entries install links ask for. `refused`: the links that are not of an accepted form.
 */
export function opensOf(argv: readonly string[] | undefined) {
  const list = Array.isArray(argv) ? argv.filter((arg: unknown): arg is string => typeof arg === 'string') : [];
  const refs: string[] = [];
  const installs: string[] = [];
  const refused: string[] = [];
  const take = (value: string) => {
    if (!isLink(value)) return refs.push(value);
    const link = linkOf(value);
    if (!link) refused.push(value);
    else if ('open' in link) refs.push(link.open);
    else installs.push(link.install);
  };
  const opens = new Set();
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '--open' && i + 1 < list.length) {
      opens.add(i + 1);
      i++;
    }
  }
  for (let i = 0; i < list.length; i++) {
    const arg = list[i];
    if (opens.has(i)) take(arg);
    else if (arg.startsWith('--open=')) take(arg.slice('--open='.length));
    else if (isLink(arg)) take(arg);
  }
  return { refs, installs, refused };
}

/** What the page says about its connection, in the words of what it knows. Pure. */
import { uiText } from '@openartifactsai/ui/language';
import type { OfflineFace } from './face.ts';

/** What a control that can't work without the server gives as its reason. */
export const NEEDS_CONNECTION = uiText('This needs a connection.');

export interface PillFacts {
  face: OfflineFace;
  /** The device has no network, rather than the server not answering. */
  noNetwork: boolean;
  /** Edits wait to be saved. */
  waits: boolean;
  /** Edits were made since the server was last reached. */
  edited: boolean;
  /** Can comment, though not edit. */
  mayComment: boolean;
  /** The server runs on this device: nothing goes online. */
  local: boolean;
  deviceFull: boolean;
}

/** How little of its words the pill shows: all, a few, only that there is no connection, or its icon alone. */
export type PillForm = 0 | 1 | 2 | 3;

export function pillWords(facts: PillFacts, form: PillForm = 0): string {
  const { face, noNetwork, waits, local } = facts;
  const down = noNetwork ? uiText('Offline') : uiText('Can’t connect');
  if (face === 'syncing') return form || local ? uiText('Saving…') : uiText('Saving your edits online…');
  if (face === 'synced') return local ? uiText('All edits saved') : form ? uiText('Saved online') : uiText('Edits saved online');
  if (form >= 2 || face === 'unkept') return down;
  if (face === 'reading') return facts.mayComment ? down : noNetwork ? uiText('Offline · read-only') : uiText('Can’t connect · read-only');
  if (!facts.edited) return form ? down : noNetwork ? uiText('Offline · you can keep editing') : uiText('Can’t connect · you can keep editing');
  if (waits && !local && (form || !noNetwork)) return form ? uiText('Saved here, not online yet') : uiText('Edits not online yet · saved on this device');
  return form ? uiText('Saved on this device') : noNetwork ? uiText('Offline · saved on this device') : uiText('Can’t connect · saved on this device');
}

/**
 * What it says while it lists what others changed, whose words are `title`: with that the person's own edits have
 * arrived (`synced`), or alone. `null`: its icon.
 */
export function caughtUpWords(title: string, synced: PillFacts | null, form: PillForm): string | null {
  if (form === 3) return null;
  if (!synced) return form ? uiText('New changes') : title;
  const saved = pillWords(synced, form || 1);
  if (form === 2) return saved;
  return form ? `${saved} · ${uiText('New changes')}` : `${title} · ${synced.local ? saved : uiText('Your edits saved online')}`;
}

/** What it says when it is pressed or pointed at, a line each. */
export function pillDetails(facts: PillFacts): string[] {
  const { face, noNetwork, local } = facts;
  const later = local
    ? uiText('Open Artifacts isn’t answering. Your edits are kept in this browser and saved once it runs again.')
    : uiText('Your edits are saved on this device. If you close this doc, open it again later on this device to save them online.');
  switch (face) {
    case 'kept':
      if (local) return [later];
      return [
        ...(noNetwork ? [] : [uiText('Can’t connect, but still trying. It could be your Wi-Fi sign-in, your VPN, or a server problem.')]),
        noNetwork ? uiText('You can close this doc. Others will see your edits once it’s open on this device with a connection.') : later,
        uiText('You may need a connection to open this doc again.'),
      ];
    case 'unkept':
      return [unkeptWords(facts.deviceFull)];
    case 'reading':
      return [uiText('You won’t see new changes until this doc reconnects.')];
    case 'syncing':
      return [local ? uiText('Saving…') : later];
    case 'synced':
      return [uiText('All edits saved')];
  }
}

/** What it says of edits another open page of this browser keeps. */
export function otherPagesWords(says: 'unshown' | 'stuck', local: boolean): string {
  if (says === 'unshown') return uiText('Edits you made in another browser tab or window are saved on this device. They’ll show here when this doc reconnects.');
  return local
    ? uiText('Another browser tab or window with this doc has edits that aren’t saved yet. Close it to save them.')
    : uiText('Another browser tab or window with this doc has edits that aren’t saved online yet. Close it to save them online.');
}

/** The banner while nothing typed can be kept. */
export const unkeptWords = (deviceFull: boolean): string =>
  deviceFull
    ? uiText('This device is full, so you may lose your edits if you close this page. Keep it open until it reconnects or you free up space.')
    : uiText('Your edits can’t be saved right now. Keep this page open until it reconnects.');

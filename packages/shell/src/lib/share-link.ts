/**
 * The Share panel's one Copy link: which link it copies, and the role picker beside general access.
 *
 * An artifact (or a folder) has a link per role. The panel shows one of them at a time: the role picker lists the
 * roles, narrowest first, and Copy link copies the picked role's link. With general access restricted there is no
 * picker, and Copy link copies the address, which works only for people who already have access. A public artifact
 * opens to anyone as a viewer, so its "Can view" copies the address too.
 *
 * Every surface (a site's own Shell, this network's card, a site's card, a folder's dialog) builds its
 * {@link RoleChoice}s from its own state and draws the {@link CopyPlan} this returns.
 */

import { isLoopbackHostName, type GeneralAccess, type ShareRole, type ShareView } from '@openartifactsai/protocol';
import type { MessageKey } from './i18n.ts';

/** The roles in the picker: the narrowest first, as "Can view" is what most people send. */
export const PICK_ORDER: readonly ShareRole[] = ['viewer', 'commenter', 'editor'];

/** One role a link can give, as a surface knows it. */
export interface RoleChoice {
  role: ShareRole;
  /** The site offers it (one it does not offer is listed greyed, with why). */
  usable: boolean;
  /** Its link is on. */
  on: boolean;
  /** Its link, when known. */
  url: string | null;
  /** This panel turns it on or off and resets it. */
  manage: boolean;
  /** Why it cannot be used, when it cannot. */
  reason?: MessageKey | null | undefined;
  /** A paid role: the site's page to upgrade on. */
  upgradeUrl?: string | null | undefined;
}

/** What the footer and the picker show. */
export interface CopyPlan {
  /** The role the copied link gives; `null`: the address, for people who already have access. */
  role: ShareRole | null;
  /** What Copy link copies; `null` while the picked role's link is off (or has no address yet). */
  url: string | null;
  /** The picked role's link is off and this panel may turn it on: the button turns it on. */
  turnOn: boolean;
  /** The picker's roles, narrowest first; fewer than two: no picker. */
  choices: RoleChoice[];
  /** The line beside Copy link: who the copied link lets in (or that it is off). */
  line: MessageKey;
}

const LINE: Record<ShareRole, MessageKey> = { viewer: 'copyLineViewer', commenter: 'copyLineCommenter', editor: 'copyLineEditor' };

/** In {@link PICK_ORDER}. */
export function inPickOrder(choices: readonly RoleChoice[]): RoleChoice[] {
  return [...choices].sort((a, b) => PICK_ORDER.indexOf(a.role) - PICK_ORDER.indexOf(b.role));
}

/**
 * The plan for `picked` (kept while it stays a choice; else "Can view" when it is one, else the first). The picker
 * lists the roles that are offered and either have a link to copy or are turned on here, and greys the ones the site
 * does not offer.
 */
export function copyPlan({ access, address, choices, picked }: {
  access: GeneralAccess;
  /** The artifact's (or folder's) address: what restricted and public "Can view" copy. */
  address: string | null;
  choices: readonly RoleChoice[];
  picked: ShareRole | null;
}): CopyPlan {
  const restricted: CopyPlan = { role: null, url: address, turnOn: false, choices: [], line: 'copyLineRestricted' };
  if (access === 'restricted') return restricted;
  const ordered = inPickOrder(choices).map((choice) =>
    // Public: anyone opens the address as a viewer, whatever the viewer link says.
    access === 'public' && choice.role === 'viewer' && address ? { ...choice, usable: true, on: true, url: address } : choice,
  );
  // A role is listed when it has a link to copy, or this panel turns its link on; someone who only passes links on
  // may be told a link is on without being given it (a viewer on a site): that role is not theirs to give.
  const listed = ordered.filter((choice) => (choice.usable ? (choice.on && !!choice.url) || choice.manage : true));
  const candidates = listed.filter((choice) => choice.usable);
  if (!candidates.length) return restricted;
  const chosen =
    candidates.find((choice) => choice.role === picked) ?? candidates.find((choice) => choice.role === 'viewer') ?? candidates[0]!;
  const usable = chosen.on && !!chosen.url;
  return {
    role: chosen.role,
    url: usable ? chosen.url : null,
    turnOn: !chosen.on && chosen.manage,
    choices: listed,
    line: !chosen.on ? 'linkOff' : access === 'public' && chosen.role === 'viewer' ? 'copyLinePublic' : LINE[chosen.role],
  };
}

/**
 * Whether a phone can open a site's link, so a QR code of it is worth showing: any address but one of this computer's
 * own (a site being tried out at `localhost`).
 */
export function phoneCanOpen(url: string): boolean {
  try {
    return !isLoopbackHostName(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** This network's links, or a site's managed here: every role offered, turned on and off here. */
export function viewChoices(view: Pick<ShareView, 'links'>, manage = true): RoleChoice[] {
  return PICK_ORDER.flatMap((role): RoleChoice[] => {
    const link = view.links[role];
    return link ? [{ role, usable: true, on: link.on, url: link.url ?? null, manage }] : [];
  });
}

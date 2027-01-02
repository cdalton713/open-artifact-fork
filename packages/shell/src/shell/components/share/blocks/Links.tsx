/**
 * A card's one Copy link (components/CloudShare.tsx's `CopyFooter`), wired to the Shell: Copy link copies the link of
 * the role picked beside general access (lib/share-link.ts), or the address while nobody can join by link. Its ⋯ menu
 * holds what used to be a row per role: the address for people who already have access, opening it on the site,
 * turning the link off, resetting it, a QR code for a phone to scan, and on this network the Tailscale link. While a
 * design canvas shows one artboard on its own, a viewer's QR code opens its preview (that artboard alone, as a phone
 * should show it) and ⋯ copies one; otherwise the QR code opens what Copy link copies. While the picked role's link is
 * off, the button turns it on.
 */

import type { ShareView } from '@openartifactsai/protocol';
import { useContext, useState } from 'react';
import { CopyFooter, linkItems, TurnOnButton } from '../../../../components/CloudShare.tsx';
import { t } from '../../../../lib/i18n.ts';
import { phoneCanOpen, type CopyPlan } from '../../../../lib/share-link.ts';
import { copyShareLink, invitationAddress, shownPreview } from '../../../actions.ts';
import { CopyButton, LayersContext, LINK_TITLE, openTab, type PanelMenuItem } from '../parts.tsx';
import type { ShareChange } from './People.tsx';
import { QrCode } from './QrCode.tsx';

export function LinkCopy({ plan, which, copy, places, send, address, open, network, site, label, note }: {
  plan: CopyPlan;
  /** The copy button's name, for Copied (what `copy` marks). */
  which: string;
  /** Copies a link, marking `which` as copied; with the place in view, or `place` when given. */
  copy: (which: string, url: string, place?: string) => void;
  /** Whether `copy` carries the place in view (from this computer, a site's link is copied as it is, but for a preview). */
  places?: boolean | undefined;
  /** Turns the picked role's link on or off, or resets it; absent where this panel does not change the links. */
  send?: ShareChange | undefined;
  /** The address, offered in ⋯ while Copy link gives something else (an invitation). */
  address?: { label: string; url: string; which: string } | undefined;
  /** Where ⋯ → Open goes: the artifact on the site. */
  open?: string | null | undefined;
  /** This network's view: the Tailscale link and a QR code, once the network is open. */
  network?: ShareView | undefined;
  /** The links are a site's: a QR code, for a phone on any network that reaches the site. */
  site?: boolean | undefined;
  /** Copy link's words (this network's, while it is closed: "Share on LAN and copy"). */
  label?: string | undefined;
  /** A second line under who the link lets in. */
  note?: string | undefined;
}) {
  const layers = useContext(LayersContext);
  const [showQr, setShowQr] = useState(false);
  const role = plan.role;
  const on = !!role && !!plan.choices.find((choice) => choice.role === role)?.on;
  const items: PanelMenuItem[] = linkItems({
    plan,
    send,
    ask: layers.ask,
    address: address && address.url !== plan.url ? { label: address.label, run: () => copy(address.which, address.url) } : undefined,
  });
  if (open) items.splice(items[0]?.key === 'address' ? 1 : 0, 0, { key: 'open', label: t('pubOpen'), run: () => openTab(open) });
  // A screen shown on its own, for someone who views: its preview (just that screen, no bar or editor controls).
  const preview = role === 'viewer' && on && plan.url ? shownPreview() : null;
  if (preview) items.unshift({ key: 'preview', label: t('copyPreviewLink'), sub: t('copyPreviewNote'), run: () => copy(`${which}:preview`, plan.url!, preview) });
  const tailnet = role && on && network?.lan && network.tailnet ? network.tailnet.links[role] : undefined;
  if (tailnet) items.unshift({ key: 'tailnet', label: t('copyTailnet'), sub: t('copyTailnetNote', { address: network!.tailnet!.address }), run: () => void copyShareLink(role!, tailnet) });
  // Only an address another device can reach: on this network, none until it is open and has one.
  const scannable = !!role && on && !!plan.url && (site ? phoneCanOpen(plan.url) : !!network?.lan && !!network.addresses?.length);
  if (scannable) items.unshift({ key: 'qr', label: showQr ? t('hideQr') : t('showQr'), run: () => setShowQr(!showQr) });
  const button =
    plan.turnOn && send && role ? (
      <TurnOnButton onClick={() => void send({ links: { [role]: true } })} />
    ) : (
      <CopyButton primary which={which} url={plan.url ?? ''} label={label} onCopy={() => plan.url && copy(which, plan.url)} />
    );
  return (
    <CopyFooter plan={plan} button={button} menu={items} note={note}>
      {scannable && showQr ? (
        <div data-share-qr={role} className="mt-2 flex flex-col items-start gap-1.5">
          <QrCode text={invitationAddress(role!, plan.url!, preview ?? (places ? undefined : ''))} label={t('qrFor', { role: t(LINK_TITLE[role!]) })} />
          <div className="text-note text-fg-muted">{t(site ? 'scanOnSite' : 'scanOnNetwork')}</div>
          {preview ? <div data-share-qr-preview="" className="text-note text-fg-muted">{t('qrPreview')}</div> : null}
        </div>
      ) : null}
    </CopyFooter>
  );
}

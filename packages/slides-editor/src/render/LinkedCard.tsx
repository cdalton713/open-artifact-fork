/** A live local view is only mounted on the stage or in a show. The ordinary
 * slide content remains available for print, export and disconnected hosts. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowUpRight, File, Link } from 'lucide-react';
import { isLocked, samePath, type ArtifactCard, type BoxNode, type NodePath } from '@openartifactsai/slides-core';
import { useCardInput, useCardPart } from '@openartifactsai/editor-kit/react';
import { watchCardEscape } from '@openartifactsai/editor-kit/part-report';
import type { CardKey } from '@openartifactsai/runtime';
import { uiFormat, uiText } from '../i18n/locale.ts';
import { liveFace, rowColors } from '../lib/card-face.ts';
import { cardDestination, coversSlide } from '../lib/cards.ts';
import { walkedAddress } from '../lib/live-show.ts';
import { leaveCard } from '../services/card-in-use.ts';
import { useCoverShown } from '../services/card-cover.ts';
import { useFramePlace } from '../services/card-turn.ts';
import { useDeckWalk, type WalkedDeck } from '../services/deck-walk.ts';
import { cardHost, useCardInfo } from '../services/linked-artifacts.ts';
import { useView } from '../state/view.ts';
import { useDeck } from '../state/deck.ts';

interface Props {
  path: NodePath;
  card: ArtifactCard;
  node: BoxNode;
  presenting: boolean;
  /** In a show: its slide is the one shown, not the next or the last. */
  onScreen: boolean;
  /** The show walks the artifact in the frame, if that is a deck. */
  walked?: WalkedDeck | undefined;
  allowFrame: boolean;
  underlined: boolean;
  /** Draws what the slide keeps in the card. */
  draw: (card: BoxNode) => ReactNode;
}

/** A link laid over the whole card, its content placed as the card places it. */
const AROUND: CSSProperties = {
  display: 'inherit', flexDirection: 'inherit', alignItems: 'inherit', justifyContent: 'inherit', gap: 'inherit', gridTemplateColumns: 'inherit',
  flex: '1 1 auto', alignSelf: 'stretch', minWidth: 0, minHeight: 0, textDecoration: 'none', color: 'inherit',
};

/** The show around the frame turns on a key that the page in it had no use for, as on one pressed there. */
function turnShow(frame: HTMLIFrameElement | null, key: CardKey): void {
  frame?.closest('[data-open-artifacts-mode="present"]')?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

/** The keyboard goes in and out of a frame in a show: Escape comes back to `stop`, and a frame that leaves the screen gives it back. */
function useFrameKeyboard(frame: HTMLIFrameElement | null, url: string | undefined, on: boolean, editing: boolean) {
  const stop = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!frame || !url) return;
    if (on) return watchCardEscape(frame, url, () => stop.current?.focus({ preventScroll: true }));
    if (editing) return watchCardEscape(frame, url, leaveCard);
  }, [frame, url, on, editing]);
  useLayoutEffect(() => {
    if (!frame || !on) return;
    return () => {
      if (document.activeElement !== frame) return;
      frame.blur();
      window.focus();
    };
  }, [frame, on]);
  return stop;
}

export function LinkedCard({ path, card, node, presenting, onScreen, walked, allowFrame, underlined, draw }: Props): ReactNode {
  const info = useCardInfo(card.href);
  const coverShown = useCoverShown(path);
  const selected = useView(s => !s.textEdit && s.selection.length === 1 && samePath(path, s.selection[0]!));
  const readOnly = useDeck(s => s.readOnly);
  const target = cardDestination(card, cardHost(presenting || readOnly), info);
  const [missing, failed] = useState<string>();
  const shown = allowFrame && card.live && !coverShown ? target?.frame : undefined;
  const deck = info?.type === 'slides' ? walked : undefined;
  const frame = shown && deck ? walkedAddress(shown) : shown;
  const part = useCardPart(frame ?? null);
  const [element, setElement] = useState<HTMLIFrameElement | null>(null);
  const { ref: partRef } = part;
  const place = useFramePlace(frame, { path, href: card.href }, useCallback((next: HTMLIFrameElement | null) => {
    partRef(next);
    setElement(next);
  }, [partRef]));
  useDeckWalk(element, frame, deck, onScreen);
  const shows = presenting && onScreen;
  const held = !presenting && selected && !readOnly;
  const current = useView(s => s.current);
  const locked = useDeck(s => {
    const slide = held && current ? s.slides[current]?.slide : undefined;
    return slide !== undefined && isLocked(slide, path);
  });
  const stop = useFrameKeyboard(element, frame, shows, held);
  // The wheel is not asked for: the stage scrolls by itself where the page in the card does not.
  useCardInput(element, frame, { keys: shows, wheel: false, zoom: !presenting, drag: held && !locked && !coversSlide(node) }, (key) => turnShow(element, key));
  if (!info || !target) return draw(node);
  const usable = presenting || selected || readOnly;
  if (frame && missing !== frame) {
    const name = card.call || info.title;
    return (
      <>
        <iframe
          ref={place.ref}
          data-open-artifacts-card={target.editable ? 'edit' : 'read'} title={name}
          src={place.src} allow="fullscreen" referrerPolicy="no-referrer" tabIndex={usable && !presenting && !part.missing ? 0 : -1}
          onError={() => failed(frame)}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0,
            borderRadius: 'inherit', background: 'white', pointerEvents: usable ? 'auto' : 'none',
            visibility: part.missing ? 'hidden' : undefined }}
        />
        {presenting && !part.missing ? (
          <button ref={stop} type="button" data-presenter-frame="" aria-label={uiFormat`${name}, interact`} onClick={() => element?.focus()} />
        ) : null}
        {part.missing ? (
          <div data-part-missing="" style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 24, textAlign: 'center', fontSize: 30 }}>
            <span role="status">{uiText('This part can\u2019t be found.')}</span>
            <a href={target.href} target="_blank" rel="noopener noreferrer" style={{ pointerEvents: 'auto', color: 'inherit', fontWeight: 600 }}
              onClick={event => event.stopPropagation()}>
              {uiText('Open')}
            </a>
          </div>
        ) : null}
      </>
    );
  }
  if (card.live) return draw(node);
  const face = liveFace(node, info.title, info.type.charAt(0).toUpperCase() + info.type.slice(1));
  const colors = rowColors(node);
  const line = { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;
  return (
    <a href={target.href} target="_blank" rel="noopener noreferrer" tabIndex={usable ? 0 : -1}
      data-open-artifacts-card="link" aria-label={card.call}
      onClick={event => { if (!presenting && !readOnly && !event.metaKey && !event.ctrlKey) event.preventDefault(); event.stopPropagation(); }}
      style={face.untouched ? { display: 'flex', flex: '1 1 auto', minWidth: 0, alignItems: 'center', gap: 20, overflow: 'hidden', textDecoration: 'none', color: 'inherit' } : AROUND}>
      {face.untouched ? <>
      <span style={{ display: 'flex', flexShrink: 0, alignItems: 'center', justifyContent: 'center', width: 72, height: 72, borderRadius: 20, background: colors.tile, color: colors.icon }}>
        {presenting ? <File size={44} /> : <Link size={44} />}
      </span>
      <span style={{ flex: 1, minWidth: 0, lineHeight: 1.25 }}>
        <strong style={{ ...line, fontSize: 28, fontWeight: 600, color: colors.title, textDecoration: underlined ? 'underline' : undefined }}>{info.title}</strong>
        <span style={{ ...line, marginTop: 2, fontSize: 24, textTransform: 'capitalize', color: colors.detail }}>{info.type}</span>
      </span>
      <ArrowUpRight size={32} style={{ flexShrink: 0 }} color={colors.detail} />
      </> : draw(face.node)}
    </a>
  );
}

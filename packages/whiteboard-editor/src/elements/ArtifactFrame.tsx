import { uiText } from '../i18n/locale.ts';
import { useCallback, useEffect, useLayoutEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { watchCardInUse } from '@openartifactsai/editor-kit/card-in-use';
import { watchCardEscape } from '@openartifactsai/editor-kit/part-report';
import { useCardInput, useCardPart } from '@openartifactsai/editor-kit/react';
import { useCardInUse } from '../state/card-in-use.ts';
import { Maximize2, X } from 'lucide-react';
import { isElementLocked, type LinkElement } from '@openartifactsai/whiteboard-core';
import { connectAskScale, connectionOverlay } from '../lib/link-connection.ts';
import { awaitingCardSize, watchCardSize } from '../services/card-size.ts';
import { canEditBoard } from '../services/actions.ts';
import { focusItem } from '../services/keyboard.ts';
import { connectLink, declineLink, listenForPagePort } from '../services/link-connection.ts';
import { cardSource, useLinkInfo } from '../services/linked-artifacts.ts';
import { useBoardRecovery } from '../services/load-recovery.ts';
import { boardIsInsideAnother, maybeSession } from '../services/session.ts';
import { useLinkConnections } from '../state/link-connections.ts';
import { useSelection } from '../state/selection.ts';
import { useTool } from '../state/tool.ts';
import { registerLiveCard } from './card-control.ts';
import { ConnectionMark } from './ConnectionMark.tsx';
import { focusBoardHome } from './embed-control.ts';
import { elementDomId } from './item.tsx';

/** The question over a shown page that asks to read the board. */
const CONNECT_WORDS = {
  ask: () => uiText('Let this artifact read and change this page. It can save or send what it reads, so people outside this board may see it.'),
  connect: () => uiText('Connect to board'),
  notNow: () => uiText('Not now'),
};

/** The surrounding board owns pointer gestures until the person enters the frame. */
export function ArtifactFrame({ item }: { item: LinkElement }) {
  const info = useLinkInfo(item.href);
  const paused = useBoardRecovery(s => s.paused);
  const selected = useSelection(s => s.ids.length === 1 && s.ids[0] === item.id);
  const comments = useTool(s => s.commentMode);
  const asked = useLinkConnections(s => s.asked.has(item.id));
  const declined = useLinkConnections(s => s.declined.has(item.id));
  const isolated = useLinkConnections(s => s.isolated);
  const askWords = useId();
  const [entered, enter] = useState<string>();
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [sizing] = useState(() => awaitingCardSize(item));
  const source = cardSource(item, info, maybeSession()?.shell, canEditBoard() && !isElementLocked(item), boardIsInsideAnother(), sizing);
  const part = useCardPart(source?.url ?? null);
  const partRef = part.ref;
  const current = !paused && !comments && !!source && source.url === entered && selected;
  const linked = item.preview?.page === true;
  const connected = linked && isolated === false;
  const live = useRef({ connected, current });
  live.current = { connected, current };
  /** Went in from the card with the keyboard: Escape goes back to the card, not to the board. */
  const byKey = useRef(false);
  const leave = useCallback(() => {
    enter(undefined);
    focusBoardHome();
    if (byKey.current) focusItem(item.id);
  }, [item.id]);
  const port = useRef<ReturnType<typeof listenForPagePort>>(undefined);
  useEffect(() => {
    if (!current) enter(undefined);
    else frame.current?.focus({ preventScroll: true });
  }, [current]);
  const url = source?.url;
  const [element, setElement] = useState<HTMLIFrameElement | null>(null);
  const shown = useCallback((node: HTMLIFrameElement | null) => {
    frame.current = node;
    setElement(node);
    partRef(node);
  }, [partRef]);
  // Until the person enters the page it is inert, and the board has every press and turn already.
  useCardInput(element, url, { keys: false, wheel: current, zoom: current, drag: current && canEditBoard() && !isElementLocked(item) });
  useEffect(() => {
    if (url === undefined) return;
    const listening = listenForPagePort(item.id, () => live.current.connected, {
      frame: () => frame.current,
      entered: () => live.current.current,
      leave,
    });
    port.current = listening;
    return () => {
      listening.stop();
      if (port.current === listening) port.current = undefined;
    };
  }, [item.id, url, leave]);
  useEffect(() => port.current?.refresh(), [connected]);
  const shows = !paused && source !== undefined && !part.missing;
  useLayoutEffect(() => {
    if (shows && url && frame.current) return watchCardSize(item, frame.current, url);
  }, [shows, url, item.id, item.href, item.preview?.w, item.preview?.h]);
  useEffect(() => {
    if (!shows || url === undefined) return;
    return registerLiveCard(item.id, () => {
      const question = box.current?.querySelector<HTMLElement>('[data-wb-connect-not-now]');
      if (question) {
        question.focus({ preventScroll: true });
        return;
      }
      byKey.current = true;
      enter(url);
    });
  }, [item.id, shows, url]);
  useEffect(() => {
    const forget = (): void => { byKey.current = false; };
    window.addEventListener('pointerdown', forget, true);
    return () => window.removeEventListener('pointerdown', forget, true);
  }, []);
  useEffect(() => {
    const page = frame.current;
    if (!current || !page || url === undefined) return;
    return watchCardEscape(page, url, leave);
  }, [current, url, leave]);
  const editing = source?.editing === true;
  useEffect(() => {
    if (!current || !editing) return;
    const watch = watchCardInUse({
      card: (node) => (node === frame.current ? frame.current : null),
      bar: '[data-card-bar], [data-wb-enter-page]',
      paused: () => false,
      changed: (used) => useCardInUse.setState({ card: used ? { id: item.id, done: () => watch.done() } : null }),
      leave,
    });
    return watch.stop;
  }, [current, editing, item.id, leave]);
  if (paused || !source || !info) return <div className="wb-linked-fallback">{paused ? uiText('Preview paused') : uiText('Open link to view this artifact')}</div>;
  const label = current ? uiText('Return to board') : source.editing ? uiText('Edit in page') : uiText('View in page');
  const overlay = connectionOverlay({ connected: linked, asked, canEdit: canEditBoard(), locked: isElementLocked(item), declined, isolated });
  const backToCard = (): void => document.getElementById(elementDomId(item.id))?.focus({ preventScroll: true });
  return (
    <div ref={box} className="wb-linked-preview" data-plain-page={info.type === 'page' || undefined} data-entered={current || undefined}>
      <iframe
        ref={shown} key={source.url} title={info.title} src={source.url} allow="fullscreen" loading="lazy" referrerPolicy="no-referrer"
        tabIndex={current ? 0 : -1} inert={!current || part.missing} aria-hidden={!current || part.missing}
        style={part.missing ? { visibility: 'hidden' } : undefined}
      />
      {part.missing && (
        <div className="wb-part-missing" data-part-missing="" data-no-pan="" data-wb-chrome="" onPointerDown={event => event.stopPropagation()}>
          <span role="status">{uiText('This part can\u2019t be found.')}</span>
          <a href={source.page} target="_blank" rel="noopener noreferrer">{uiText('Open')}</a>
        </div>
      )}
      {overlay === 'ask' && (
        <div className="wb-connect-ask" data-no-pan="" data-wb-chrome="" onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
          <div style={{ zoom: connectAskScale(item.preview?.w ?? 0, item.preview?.h ?? 0) } as CSSProperties}>
            <p id={askWords}>{CONNECT_WORDS.ask()}</p>
            <span className="wb-connect-ask-buttons">
              <button type="button" data-wb-connect-not-now="" tabIndex={selected ? 0 : -1} aria-describedby={askWords} onClick={() => { backToCard(); declineLink(item.id); }}>{CONNECT_WORDS.notNow()}</button>
              <button type="button" data-wb-connect="" data-primary="" tabIndex={selected ? 0 : -1} aria-describedby={askWords} onClick={() => { backToCard(); connectLink(item.id, true); }}>{CONNECT_WORDS.connect()}</button>
            </span>
          </div>
        </div>
      )}
      {(overlay === 'connected' || overlay === 'apart') && <ConnectionMark apart={overlay === 'apart'} width={item.preview?.w ?? 0} tabIndex={selected ? 0 : -1} />}
      <button type="button" aria-label={label} disabled={comments} data-no-pan="" data-wb-chrome="" data-wb-enter-page=""
        onPointerDown={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          if (current) leave();
          else {
            useSelection.getState().select([item.id]);
            enter(source.url);
          }
        }}>
        {current ? <X size={16} /> : <Maximize2 size={16} />}
        {label}
      </button>
    </div>
  );
}

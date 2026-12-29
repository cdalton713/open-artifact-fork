import { uiText } from '../i18n/locale.ts';
import { useRef } from 'react';
import { CardControls } from '@openartifactsai/editor-kit/react';
import { ARTIFACT_FRAME, artifactAddressParts, elementLayoutBox, isElementLocked, placeResizedLink, type LinkElement } from '@openartifactsai/whiteboard-core';
import { requestCardSize, revealCard } from '../services/card-size.ts';
import { gestureKey } from '../tools/gesture.ts';
import { canEditBoard, editElements } from '../services/actions.ts';
import { LOCKED_MESSAGE } from '../services/announce.ts';
import { canEditInCard, offersConnection, withConnection } from '../lib/link-connection.ts';
import { connectLink } from '../services/link-connection.ts';
import { cardSource, useLinkInfo } from '../services/linked-artifacts.ts';
import { visibleArea } from '../services/room.ts';
import { boardIsInsideAnother, maybeSession } from '../services/session.ts';
import { currentMeasures } from '../state/measures.ts';
import { useLinkConnections } from '../state/link-connections.ts';
import { ChromeButton, Tip, type ChromeSide } from './chrome.tsx';

const WORDS = {
  page: uiText('Show in page'),
  card: uiText('Show as card'),
  edits: uiText('Allow edits'),
  editing: {
    none: uiText('View only here'),
    words: uiText('People with edit access can double-click text here to change it.'),
    all: uiText('People with edit access can edit it here.'),
  },
};
const MARKS = { display: 'data-wb-card-switch', edits: 'data-wb-card-edit' } as const;

/** What the connect switch says when the page is connected, and when it is not. */
const CONNECTED_TIP = (): string => uiText('This artifact can read and change this page. It can save or send what it reads, so people outside this board may see it.');
const CONNECT_TIP = (): string => uiText('Let this artifact read and change this page. It can save or send what it reads, so people outside this board may see it.');

/** Toggling the face preserves its size for the next toggle and keeps its destination. */
export function ArtifactCardControls({ link, side }: { link: LinkElement; side: ChromeSide }) {
  const info = useLinkInfo(link.href);
  const asked = useLinkConnections(s => s.asked.has(link.id));
  const declined = useLinkConnections(s => s.declined.has(link.id));
  const isolated = useLinkConnections(s => s.isolated);
  const last = useRef<LinkElement['preview']>(undefined);
  const active = link.preview;
  const canShow = cardSource(link, info, maybeSession()?.shell, canEditBoard(), boardIsInsideAnother());
  if (!canShow && (!active || boardIsInsideAnother())) return null;
  const locked = isElementLocked(link);
  const change = (preview: LinkElement['preview']): void => {
    if (!canEditBoard() || locked) return;
    // Showing the page again never connects it again by itself.
    if (active) last.current = withConnection(active, false);
    const coalesce = !active && preview ? gestureKey('show-card', link.id) : undefined;
    if (coalesce) requestCardSize(link.id, coalesce);
    const measures = currentMeasures();
    const changed = editElements((elements) => {
      const before = elements.find((item) => item.id === link.id);
      const box = before && elementLayoutBox(before, measures);
      const next = elements.map((item) => {
        if (item.id !== link.id || item.type !== 'link' || item.href !== link.href || isElementLocked(item)) return item;
        const { preview: _, ...card } = item;
        return preview ? { ...card, preview } : card;
      });
      // A card that grew into its page, or shrank back, moves clear of what it would now cover.
      return box === undefined ? next : placeResizedLink(next, link.id, box, visibleArea(), measures);
    }, { label: uiText('Change link view'), coalesce });
    if (changed && !active && preview) revealCard(link.id);
  };
  const connected = active?.page === true;
  const connects = active !== undefined && canShow !== undefined && offersConnection(link, info?.type, { asked, declined, isolated });
  return (
    <>
      <CardControls
        live={active !== undefined}
        type={info?.type}
        offersEdits={canShow !== undefined && canEditInCard(info?.type, artifactAddressParts(link.href)?.place)}
        editable={active?.editable}
        words={WORDS}
        disabled={locked}
        reason={locked ? LOCKED_MESSAGE : undefined}
        displayTip={active ? WORDS.card : uiText('Show this artifact in the page?')}
        side={side}
        button={ChromeButton}
        marks={MARKS}
        onDisplay={() => change(active ? undefined : last.current ?? ARTIFACT_FRAME)}
        onEdits={() => { if (active) change({ ...active, editable: !active.editable }); }}
      />
      {connects && (
        <Tip side={side} label={locked ? LOCKED_MESSAGE : connected ? CONNECTED_TIP() : CONNECT_TIP()}>
          <ChromeButton data-wb-card-connect="" disabled={locked} aria-pressed={connected} pressed={connected}
            onClick={() => connectLink(link.id, !connected)}>
            {uiText('Connect to board')}
          </ChromeButton>
        </Tip>
      )}
    </>
  );
}

import { artifactAddressParts, cardSizeSignal, elementBounds, panCameraToReveal, type CardMeasurement, type LinkElement } from '@openartifactsai/whiteboard-core';
import { uiText } from '../i18n/locale.ts';
import { fitCard, freshSize, localCardHost, sizeForCard, FIT_SAMPLE_MS, FIT_WINDOW_MS, waitForCardSize } from '../lib/card-size.ts';
import { useBoard } from '../state/board.ts';
import { useCamera } from '../state/camera.ts';
import { useSelection } from '../state/selection.ts';
import { currentMeasures } from '../state/measures.ts';
import { canEditBoard, editContent } from './actions.ts';
import { setCamera, stopCameraGlide } from './viewport.ts';

interface Ticket {
  expires: number;
  coalesce?: string;
}

const tickets = new Map<string, Ticket>();

/** Only a newly opened card, including one just inserted by the agent, can resize itself. */
export function requestCardSize(id: string, coalesce?: string): void {
  const now = Date.now();
  for (const [key, ticket] of tickets) if (ticket.expires < now) tickets.delete(key);
  tickets.set(id, { expires: now + FIT_WINDOW_MS, coalesce });
}

export function awaitingCardSize(card: LinkElement): boolean {
  return freshSize(card) && (tickets.get(card.id)?.expires ?? 0) >= Date.now();
}

/** Keep the selected page clear of the toolbar as it opens or grows. */
export function revealCard(id: string): void {
  if (!useSelection.getState().ids.includes(id)) return;
  const item = useBoard.getState().byId.get(id);
  if (item?.type !== 'link') return;
  const bounds = elementBounds(item, currentMeasures());
  if (!bounds) return;
  const { camera, width, height, insets } = useCamera.getState();
  const next = panCameraToReveal(camera, bounds, { w: width, h: height }, insets);
  if (next !== camera) {
    stopCameraGlide();
    setCamera(next);
  }
}

export function watchCardSize(card: LinkElement, frame: HTMLIFrameElement, url: string): (() => void) | undefined {
  const ticket = tickets.get(card.id);
  const slot = frame.parentElement;
  const container = slot?.parentElement;
  if (!slot || !container || !ticket || ticket.expires < Date.now() || !canEditBoard() || !freshSize(card)) return;
  const { offsetWidth: width, offsetHeight: total } = container;
  const artifact = artifactAddressParts(card.href)?.artifact;
  if (!artifact) return;
  const source = new URL(url);
  const local = localCardHost(source);
  const held = new Set<number>();
  const controller = new AbortController();
  const events = { capture: true, signal: controller.signal };
  const sample = waitForCardSize();
  let requested: CardMeasurement | undefined;
  window.addEventListener('message', event => {
    if (!frame.contentWindow || event.source !== frame.contentWindow || event.origin !== source.origin) return;
    const reading = cardSizeSignal(event.data, artifact, local);
    if (reading === 'live') requested ??= { height: 0 };
    else if (reading) requested = reading;
  }, events);
  window.addEventListener('pointerdown', event => held.add(event.pointerId), events);
  const release = (event: PointerEvent): void => { held.delete(event.pointerId); };
  window.addEventListener('pointerup', release, events);
  window.addEventListener('pointercancel', release, events);
  const cancel = (): void => {
    controller.abort();
    clearInterval(timer);
  };
  const timer = setInterval(() => {
    if (tickets.get(card.id) !== ticket) return cancel();
    const stable = width === container.offsetWidth && total === container.offsetHeight;
    if (!requested && stable && Date.now() <= ticket.expires) return;
    const result = stable && requested ? sample(requested.height, held.size > 0) : 'stop';
    if (result === 'wait') return;
    tickets.delete(card.id);
    cancel();
    if (result === 'stop' || !requested || !canEditBoard()) return;
    const size = sizeForCard(requested, { w: width, h: total }, slot.offsetHeight, slot.offsetWidth / frame.offsetWidth);
    if (!size) return;
    const changed = editContent(content => fitCard(content, card.id, card.href, size, currentMeasures()),
      ticket.coalesce ? { coalesce: ticket.coalesce, label: uiText('Change link view') } : { history: false });
    if (changed && size.h > total) revealCard(card.id);
  }, FIT_SAMPLE_MS);
  return cancel;
}

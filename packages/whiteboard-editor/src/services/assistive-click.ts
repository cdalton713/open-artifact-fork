/** Does what a screen reader's click on the focused item asks for (`lib/assistive-click.ts`). */

import { flushSync } from 'react-dom';
import { isElementLocked } from '@openartifactsai/whiteboard-core';
import { enterCard, isLiveCard } from '../elements/card-control.ts';
import { embedEnterAction, enterEmbed, runEmbedAgain } from '../elements/embed-control.ts';
import { assistiveClickAction, clickHasNoPress, isVoiceOverTap, type ClickOrigin } from '../lib/assistive-click.ts';
import { isApplePlatform } from '../lib/tools.ts';
import { useBoard } from '../state/board.ts';
import { useSelection } from '../state/selection.ts';
import { useTool } from '../state/tool.ts';
import { tableCellAt } from '../tools/select.ts';
import { canEditBoard } from './actions.ts';
import { editTargetFor, isTypingTarget } from './keyboard.ts';
import { pageTaken, popupOpen } from './overlays.ts';

/** Parts of an item that answer clicks themselves. */
const CONTROLS = 'a, button, input, select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="radio"]';

function originOf(event: MouseEvent): ClickOrigin {
  return {
    detail: event.detail,
    buttons: event.buttons,
    ...(event instanceof PointerEvent ? { pointerType: event.pointerType } : {}),
    ...('mozInputSource' in event && typeof event.mozInputSource === 'number' ? { mozInputSource: event.mozInputSource } : {}),
  };
}

function onClick(event: MouseEvent): void {
  const { target } = event;
  const origin = originOf(event);
  if (!(target instanceof Element) || !clickHasNoPress(origin)) return;
  const view = target.closest<HTMLElement>('[data-wb-id]');
  if (view === null || view !== document.activeElement || isTypingTarget(target) || target.closest(CONTROLS) !== null || pageTaken() || popupOpen()) return;
  const element = useBoard.getState().byId.get(view.dataset.wbId ?? '');
  if (element === undefined) return;
  const { ids } = useSelection.getState();
  const { tool, commentMode } = useTool.getState();
  const action = assistiveClickAction({
    type: element.type,
    locked: isElementLocked(element),
    embed: element.type === 'html' ? embedEnterAction(element) : undefined,
    live: isLiveCard(element.id),
    alone: ids.length === 1 && ids[0] === element.id,
    tool,
    commenting: commentMode,
    editable: canEditBoard(),
    voiceOver: isVoiceOverTap(origin, { apple: isApplePlatform(), touchPoints: navigator.maxTouchPoints }),
  });
  if (action === 'use') enterEmbed(element.id);
  else if (action === 'run-again') runEmbedAgain(element.id);
  else if (action === 'go-in') enterCard(element.id);
  else if (action === 'edit') {
    const cell = element.type === 'table' ? tableCellAt(target) : undefined;
    const words = cell === undefined ? editTargetFor(element) : { kind: 'cell' as const, id: element.id, ...cell };
    // The on-screen keyboard comes up only for a field focused while the click is being handled.
    if (words !== undefined) flushSync(() => useSelection.getState().edit(words));
  }
}

/** Listens for such clicks on the board; returns a stop function. */
export function installAssistiveClicks(surface: HTMLElement): () => void {
  surface.addEventListener('click', onClick);
  return () => surface.removeEventListener('click', onClick);
}

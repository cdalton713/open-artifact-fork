/**
 * Places the agent asks to show (`open-artifacts show`, the agent status's
 * `shows`): the view turns to the place's page and frames it. Only while the
 * view may follow the agent (services/follow-agent): a person who took over
 * keeps their view. A request the board finds when it opens is not acted on.
 */

import type { AgentView } from '@openartifactsai/runtime';
import { placeToShow, SHOW_RETRY_MS, SHOW_SEARCH_MS } from '../lib/show-place.ts';
import { useBoard } from '../state/board.ts';
import { currentMeasures } from '../state/measures.ts';
import { useAgent } from './agent.ts';
import { agentShowing, goToShownPlace, mayShowPlace, turnForShownPlace } from './follow-agent.ts';
import { contentBounds } from './navigation.ts';

/** The request being brought into view. */
interface Showing {
  view: AgentView;
  since: number;
  timer?: ReturnType<typeof setTimeout>;
}

let showing: Showing | null = null;

function stopTrying(): void {
  if (showing?.timer !== undefined) clearTimeout(showing.timer);
  showing = null;
}

/** One try at bringing the request into view; tries again shortly while its place is not on the board yet. */
function bringIntoView(): void {
  const run = showing;
  if (!run) return;
  run.timer = undefined;
  if (!mayShowPlace()) return stopTrying();
  const find = () => placeToShow(run.view, useBoard.getState().whole.content, useBoard.getState().page, currentMeasures());
  let place = find();
  if (!place) {
    if (performance.now() - run.since > SHOW_SEARCH_MS) stopTrying();
    else run.timer = setTimeout(bringIntoView, SHOW_RETRY_MS);
    return;
  }
  if (place.page !== useBoard.getState().page) {
    turnForShownPlace(place.page);
    // Measured again now that its page is the open one.
    place = find() ?? place;
  }
  const area = place.area ?? contentBounds(useBoard.getState().board.content.elements);
  if (area) goToShownPlace(area);
  stopTrying();
}

/** Starts acting on the places the agent shows. Runs once, after following started. */
export function startShowing(): () => void {
  const act = (view: AgentView | undefined): void => {
    stopTrying();
    agentShowing(view !== undefined);
    if (!view) return;
    showing = { view, since: performance.now() };
    bringIntoView();
  };
  const { shows, shownBefore } = useAgent.getState();
  // Asked for while the board was opening.
  if (shows && shows.n !== shownBefore) act(shows);
  const off = useAgent.subscribe((state, previous) => {
    if (state.shows?.n === previous.shows?.n) return;
    if (state.shows && state.shows.n === state.shownBefore) return;
    act(state.shows);
  });
  return () => {
    off();
    stopTrying();
  };
}

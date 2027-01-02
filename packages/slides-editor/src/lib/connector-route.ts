/** The Route and Direction rows of a connector: what they show, and what choosing one changes. */

import { mirroredTurn, turnedRound, type ConnectorNode, type Corner, type Route } from '@openartifactsai/slides-core';

export type RouteChoice = Route | 'curved';

/** The arc a line gets when it is made curved: a fifth of its length to one side. */
const FIRST_ARC = { along: 0.5, across: -0.2 };

export function shownRoute(node: ConnectorNode): RouteChoice {
  return node.turn?.curved || (node.route === 'straight' && !node.turn && node.bend) ? 'curved' : node.route;
}

/** The connector on another route. Corners placed for the old route go with it. */
export function onRoute(node: ConnectorNode, choice: RouteChoice): ConnectorNode {
  const { turn: _turn, bend, ...rest } = node;
  if (choice !== 'curved') return { ...rest, route: choice };
  return { ...rest, route: 'straight', bend: bend ?? FIRST_ARC };
}

/** The connector starting at another corner of its box, with its arc and corners turned along with it. */
export function startingAt(node: ConnectorNode, corner: Corner): ConnectorNode {
  const old = node.from ?? 'tl';
  const { from: _from, ...rest } = node;
  const next: ConnectorNode = corner === 'tl' ? rest : { ...rest, from: corner };
  const vertical = old[0] !== corner[0];
  const horizontal = old[1] !== corner[1];
  if (!vertical && !horizontal) return next;
  const round = vertical && horizontal;
  if (node.bend) next.bend = { along: round ? 1 - node.bend.along : node.bend.along, across: -node.bend.across };
  if (node.turn) next.turn = round ? turnedRound(node.turn) : mirroredTurn(node.turn, horizontal ? 'h' : 'v');
  return next;
}

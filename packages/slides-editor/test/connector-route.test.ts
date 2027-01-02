import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ConnectorNode } from '@openartifactsai/slides-core';
import { onRoute, shownRoute, startingAt } from '../src/lib/connector-route.ts';

const line = (over: Partial<ConnectorNode> = {}): ConnectorNode => ({ kind: 'connector', route: 'straight', headStart: 'none', headEnd: 'filled', style: {}, ...over });

describe('connector route and direction', () => {
  it('shows Curved for an arc and for a curved turn', () => {
    assert.equal(shownRoute(line()), 'straight');
    assert.equal(shownRoute(line({ bend: { along: 0.5, across: 0.1 } })), 'curved');
    assert.equal(shownRoute(line({ route: 'elbow', turn: { first: 'h', at: 30, curved: true } })), 'curved');
    assert.equal(shownRoute(line({ route: 'elbow', turn: { first: 'h', at: 30 } })), 'elbow');
  });

  it('drops placed corners with the route they belong to', () => {
    const turned = line({ route: 'elbow', turn: { first: 'h', at: 30 } });
    for (const choice of ['straight', 'curved', 'elbow', 'hv', 'vh'] as const) assert.equal('turn' in onRoute(turned, choice), false);
    assert.equal(onRoute(turned, 'straight').route, 'straight');
    assert.deepEqual(onRoute(turned, 'curved'), line({ bend: { along: 0.5, across: -0.2 } }));
    const arc = line({ bend: { along: 0.3, across: 0.4 } });
    assert.deepEqual(onRoute(arc, 'curved'), arc);
    assert.equal('bend' in onRoute(arc, 'elbow'), false);
    assert.equal('bend' in onRoute(arc, 'straight'), false);
  });

  it('turns the arc and the corners along with the direction', () => {
    const arc = line({ bend: { along: 0.3, across: 0.4 } });
    assert.deepEqual(startingAt(arc, 'br'), { ...arc, from: 'br', bend: { along: 0.7, across: -0.4 } });
    assert.deepEqual(startingAt(arc, 'tr'), { ...arc, from: 'tr', bend: { along: 0.3, across: -0.4 } });
    assert.deepEqual(startingAt(line({ from: 'br' }), 'tl'), line());
    const turned = line({ route: 'elbow', turn: { first: 'h', at: 30, stops: ['-20px', '60'] } });
    assert.deepEqual(startingAt(turned, 'tr').turn, { first: 'h', at: 30, stops: ['20px', '60'] });
    assert.deepEqual(startingAt(turned, 'bl').turn, turned.turn);
    assert.deepEqual(startingAt(turned, 'br').turn, { first: 'v', at: 70, stops: ['40', '-20px'] });
  });
});

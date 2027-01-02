import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compileSlide, type SlideNode } from '@openartifactsai/slides-core';
import { linkLead, namesItself, opensLink } from '../src/lib/show-link.ts';

const show = ['intro', 'plan', 'end'];

describe('where a link of a slide leads in a show', () => {
  it('turns by one, to the ends, or to a slide by its id', () => {
    assert.equal(linkLead('next', null, show, 0), 1);
    assert.equal(linkLead('previous', null, show, 2), 1);
    assert.equal(linkLead('first', null, show, 2), 0);
    assert.equal(linkLead('last', null, show, 0), 2);
    assert.equal(linkLead('#plan', null, show, 0), 1);
    assert.equal(linkLead('#plan', null, show, 1), 1);
  });

  it('is dead where there is no slide to go to', () => {
    assert.equal(linkLead('previous', null, show, 0), 'dead');
    assert.equal(linkLead('#gone', null, show, 1), 'dead');
    for (const href of ['previous', 'first', 'last', '#plan']) assert.equal(linkLead(href, null, [], 0), 'dead', href);
  });

  it('lets the click turn the slide on from the last one', () => {
    assert.equal(linkLead('next', null, show, 2), 'idle');
    assert.equal(linkLead('next', null, ['only'], 0), 'idle');
  });

  it('goes to the slide an address of this deck names, if the show has it', () => {
    assert.equal(linkLead('https://decks.example/a/7#slide-plan', 'plan', show, 0), 1);
    assert.equal(linkLead('https://decks.example/a/7#slide-hidden', 'hidden', show, 0), 'idle');
  });

  it('leaves the deck for any other address', () => {
    assert.equal(linkLead('https://example.com/', null, show, 0), 'web');
    assert.equal(linkLead('mailto:gull@example.com', null, show, 0), 'web');
  });
});

describe('the name of a linked object', () => {
  const place = (left: number): string => `position:absolute;left:${left}px;top:0;width:300px;height:200px`;
  const only = (html: string): SlideNode => compileSlide(`<section id="a">${html}</section>`, { id: 'a' }).slide.children[0]!;

  it('is its words when they have a letter or a digit', () => {
    assert.equal(namesItself(only(`<p style="${place(0)}">Next \u2192</p>`)), true);
    assert.equal(namesItself(only(`<p style="${place(0)}">2</p>`)), true);
    assert.equal(namesItself(only(`<p style="${place(0)}">\u6b21\u3078</p>`)), true);
  });

  it('is not a symbol alone', () => {
    for (const symbol of ['\u2192', '\u2192 \u2022', '\u00bb', '\u2026']) {
      assert.equal(namesItself(only(`<p style="${place(0)}">${symbol}</p>`)), false, symbol);
    }
  });

  it('is a picture\u2019s description', () => {
    assert.equal(namesItself(only(`<img src="/_blob/x" alt="A gull" style="${place(0)}">`)), true);
    assert.equal(namesItself(only(`<img src="/_blob/x" alt="" style="${place(0)}">`)), false);
  });

  it('is found anywhere in a box', () => {
    const box = only(`<div style="${place(0)}"></div>`);
    assert.equal(box.kind, 'box');
    if (box.kind !== 'box') return;
    const arrow = only(`<p style="${place(0)}">\u2192</p>`);
    const words = only(`<p style="${place(0)}">Plan</p>`);
    assert.equal(namesItself({ ...box, children: [arrow] }), false);
    assert.equal(namesItself({ ...box, children: [arrow, { ...box, children: [words] }] }), true);
  });
});

describe('a click on a link', () => {
  const click = { button: 0, detail: 1, ctrlKey: false, clientX: 100, clientY: 100 };

  it('opens it within 4 px of the press', () => {
    assert.equal(opensLink(click, { x: 100, y: 100 }, false), true);
    assert.equal(opensLink(click, { x: 104, y: 100 }, false), true);
    assert.equal(opensLink(click, { x: 104, y: 101 }, false), false);
    assert.equal(opensLink(click, null, false), true);
  });

  it('opens it from the keyboard wherever the pointer is', () => {
    assert.equal(opensLink({ ...click, detail: 0 }, { x: 900, y: 900 }, false), true);
  });

  it('leaves a click that brings up a menu alone', () => {
    assert.equal(opensLink({ ...click, button: 2 }, null, false), false);
    assert.equal(opensLink({ ...click, button: 1 }, null, false), false);
    assert.equal(opensLink({ ...click, ctrlKey: true }, null, true), false);
    assert.equal(opensLink({ ...click, ctrlKey: true }, null, false), true);
  });
});

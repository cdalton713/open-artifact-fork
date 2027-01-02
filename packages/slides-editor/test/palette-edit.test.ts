import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { normalizeTokens } from '@openartifactsai/design-system-core';
import type { Slide } from '@openartifactsai/slides-core';
import { useDesignSystems } from '../src/services/design-systems.ts';
import { planLook, readThemeState, restyledDeck, restyleDeck, type ThemeState } from '../src/services/theme/look-plan.ts';
import { editedTheme, endPaletteEdit, endPress, recolorMemory, recolorSlot, startPress } from '../src/services/theme/palette-edit.ts';
import { readThemeMemory, withThemeMemory } from '../src/services/theme/restyle.ts';
import { analyzeSystem } from '../src/services/theme/system.ts';
import { slideColorUses } from '../src/services/theme/walk.ts';
import { holdStep, useDeck } from '../src/state/deck.ts';

const INDEX = JSON.stringify({ v: 5, title: 'Deck', order: ['a', 'b'] });
const A =
  '<section id="a" style="background:#ffffff;color:#111111"><h1>Title</h1><div style="background:#2563eb;padding:24px"><p style="color:#ffffff">On accent</p></div>' +
  '<p style="color:rgba(37, 99, 235, 0.5)">Faint</p><p style="color:#6b7280">Muted</p></section>';
const B = '<section id="b" style="background:#ffffff;color:#111111"><h2 style="color:#2563eb">Second</h2><p>Body</p></section>';

const deck = () => useDeck.getState();
const slides = (): Slide[] => ['a', 'b'].map((id) => deck().slides[id]!.slide);
const colors = (): Set<string> => new Set(slides().flatMap((slide) => slideColorUses(slide)).map((use) => use.value));
const theme = (): ThemeState => {
  const { pages } = restyledDeck(deck());
  return editedTheme(pages, deck().index) ?? readThemeState(pages, readThemeMemory(deck().index), useDesignSystems.getState().systems);
};
const palette = (): Record<string, string> => Object.fromEntries(theme().analysis.slots.map((slot) => [slot.id, slot.value]));

const TOKENS = normalizeTokens({
  name: 'Night',
  color: {
    themes: [{ id: 'dark', name: 'Dark' }],
    tokens: [
      { name: 'bg', value: '#0b1020' },
      { name: 'text', value: '#f5f5f5' },
      { name: 'text-muted', value: '#9aa3b5' },
      { name: 'primary', value: '#ff7a59' },
      { name: 'on-primary', value: '#1a0b05' },
    ],
  },
}).tokens;

/** Puts a look on, as the panel does. */
const wear = (id: string): void => {
  const now = restyledDeck(deck());
  const { systems } = useDesignSystems.getState();
  const plan = planLook(id, readThemeState(now.pages, readThemeMemory(deck().index), systems), now, systems);
  assert.ok(plan);
  deck().apply('Theme', { slides: restyleDeck(now, plan.colors, plan.fonts).slides, index: withThemeMemory(deck().index, plan.memory) });
};

/** A drag in a slot's picker through these colours: the palette and the picker each hold the step. */
const drag = (id: string, ...through: readonly string[]): (() => void) => {
  const outer = holdStep();
  startPress();
  const inner = holdStep();
  for (const color of through) recolorSlot(id, color);
  return () => {
    endPress();
    outer();
    inner();
  };
};

beforeEach(() => {
  endPaletteEdit();
  useDesignSystems.setState({ systems: [{ namespace: 'night', title: 'Night', colors: [], styles: [], look: analyzeSystem('night', 'Night', TOKENS) }] });
  deck().load({ title: 'Deck', readOnly: false, index: { text: INDEX, hash: 'i' }, slides: { a: { text: A, hash: 'a' }, b: { text: B, hash: 'b' } } });
  useDeck.setState({ undo: [], redo: [] });
});

describe('a colour of the palette', () => {
  it('changes wherever the deck wears it, and keeps its transparency', () => {
    assert.equal(palette().accent, '#2563eb');
    recolorSlot('accent', '#0F766E');
    assert.equal(palette().accent, '#0f766e');
    assert.equal(colors().has('#2563eb'), false);
    assert.equal(deck().slides.b!.slide.children[0]!.style.color, '#0f766e');
    assert.equal(deck().slides.a!.slide.children[2]!.style.color, 'rgba(15, 118, 110, 0.5)');
    assert.deepEqual([deck().undo.length, deck().index.style], [1, undefined]);
  });

  it('is one undo step for one drag, back to where it began', () => {
    const before = slides();
    const release = drag('accent', '#2060e0', '#1f7a5c', '#111111', '#0f766e');
    assert.equal(deck().undo.length, 1);
    release();
    deck().undoStep();
    assert.deepEqual(slides(), before);
    assert.equal(deck().undo.length, 0);
  });

  it('is one undo step where the panel closes in the middle of the drag', () => {
    const before = slides();
    const release = drag('accent', '#2060e0', '#1f7a5c');
    endPaletteEdit();
    recolorSlot('accent', '#0e7490');
    release();
    assert.equal(deck().undo.length, 1);
    assert.equal(colors().has('#0e7490'), true);
    deck().undoStep();
    assert.deepEqual(slides(), before);
  });

  it('does not run together with another one it is dragged across', () => {
    drag('accent', '#111111', '#0f766e')();
    assert.equal(palette().text, '#111111');
    assert.equal(deck().slides.a!.slide.style.color, '#111111');
    drag('text', '#0f766e', '#222222')();
    assert.deepEqual([palette().text, palette().accent, deck().undo.length], ['#222222', '#0f766e', 2]);
  });

  it('is no step where the drag ends on the colour it began with', () => {
    const before = slides();
    drag('accent', '#0f766e', '#2563eb')();
    assert.deepEqual([deck().undo.length, deck().redo.length], [0, 0]);
    assert.deepEqual(slides(), before);
  });

  it('keeps a colour typed right before the drag as a step before it', () => {
    startPress();
    const typed = holdStep();
    recolorSlot('accent', '#0f766e');
    typed();
    const inner = holdStep();
    for (const color of ['#2060e0', '#2563eb']) recolorSlot('accent', color);
    endPress();
    inner();
    assert.deepEqual([palette().accent, deck().undo.length], ['#2563eb', 2]);
    deck().undoStep();
    assert.equal(palette().accent, '#0f766e');
  });

  it('starts a step of its own after anything else that was done', () => {
    const release = drag('accent', '#2060e0');
    const { slide } = deck().slides.b!;
    deck().apply('Edit notes', { slides: { b: { ...slide, notes: 'Said' } } });
    recolorSlot('accent', '#0f766e');
    recolorSlot('accent', '#2563eb');
    release();
    assert.equal(deck().undo.length, 3);
    assert.equal(palette().accent, '#2563eb');
    deck().undoStep();
    assert.equal(palette().accent, '#2060e0');
    assert.equal(deck().slides.b!.slide.notes, 'Said');
  });

  it('is left alone where nothing may be written, and for a colour that is none', () => {
    recolorSlot('accent', 'transparent');
    recolorSlot('nothing', '#0f766e');
    useDeck.setState({ readOnly: true });
    recolorSlot('accent', '#0f766e');
    useDeck.setState({ readOnly: false });
    assert.equal(deck().undo.length, 0);
  });
});

describe('a colour of the palette of a deck that wears a look', () => {
  it('becomes the look\u2019s, and the original look still brings everything back', () => {
    const before = slides();
    wear('night/dark');
    drag('accent', '#22aa88', '#33bb99')();
    endPaletteEdit();
    const now = theme();
    assert.deepEqual([now.current, now.strays, palette().accent], ['night/dark', [], '#33bb99']);
    assert.deepEqual([now.memory?.recent[0]?.colors.accent, now.memory?.original.colors.accent], ['#33bb99', '#2563eb']);
    wear('');
    assert.deepEqual(slides().map((slide) => slide.style), before.map((slide) => slide.style));
    assert.deepEqual(slides().map((slide) => slide.children), before.map((slide) => slide.children));
  });

  it('goes along in the look where that gives it under another role', () => {
    const { slide } = deck().slides.b!;
    const colors = { background: '#ffffff', text: '#111111', info: '#2563eb', danger: '#b91c1c' };
    const memory = { original: { look: '', colors }, recent: [{ look: 'night/dark', colors }] };
    const { analysis } = readThemeState([{ id: 'b', slide }], null, []);
    assert.equal(analysis.slots.find(({ id }) => id === 'accent')?.value, '#2563eb');
    const { original, recent } = recolorMemory(memory, analysis, { accent: '#0f766e' });
    assert.deepEqual(recent, [{ look: 'night/dark', colors: { ...colors, info: '#0f766e' } }]);
    assert.deepEqual(original, memory.original);
  });

  it('is undone together with what the deck remembers', () => {
    wear('night/dark');
    const remembered = readThemeMemory(deck().index);
    const release = drag('text', '#ffeedd');
    endPaletteEdit();
    release();
    assert.notDeepEqual(readThemeMemory(deck().index), remembered);
    deck().undoStep();
    assert.deepEqual(readThemeMemory(deck().index), remembered);
  });
});

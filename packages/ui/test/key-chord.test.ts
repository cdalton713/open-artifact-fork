import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chordAriaKeys,
  chordLabel,
  chordMatchesPress,
  chordSpoken,
  editsText,
  hasMarkKey,
  holdChord,
  menuTakesChord,
  parseAriaKeys,
  shortcutAloud,
  shortcutHint,
  spokenShortcut,
  type ChordPress,
  type KeyChord,
} from '../src/key-chord.ts';

const press = (key: string, extra: Partial<ChordPress> = {}): ChordPress => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
});
const onMac = (chord: KeyChord) => holdChord(chord, true);
const elsewhere = (chord: KeyChord) => holdChord(chord, false);

describe('key chords: words', () => {
  it('shows symbols on Apple and words elsewhere, in Control, Option, Shift, Command order', () => {
    assert.equal(chordLabel({ mod: true, shift: true, key: 'k' }, true), '⇧⌘K');
    assert.equal(chordLabel({ mod: true, alt: true, ctrl: true, key: 'D' }, true), '⌃⌥⌘D');
    assert.equal(chordLabel({ mod: true, shift: true, key: 'k' }, false), 'Ctrl+Shift+K');
    assert.equal(chordLabel({ mod: true, ctrl: true, key: 'K' }, false), 'Ctrl+K');
    assert.equal(chordLabel({ alt: true, key: 'PageDown' }, false), 'Alt+Page Down');
    assert.equal(chordLabel({ mod: true, key: 'Enter' }, true), '⌘↵');
    assert.equal(chordLabel({ key: 'F2' }, false), 'F2');
  });

  it('shows a letter as its capital, unless the capital is two letters', () => {
    assert.equal(chordLabel({ key: 'a' }, true), 'A');
    assert.equal(chordLabel({ mod: true, key: 'ß' }, true), '⌘ß');
    assert.equal(chordLabel({ mod: true, key: 'ß' }, false), 'Ctrl+ß');
  });

  it('reads the chord in words', () => {
    assert.equal(chordSpoken({ mod: true, shift: true, key: 'k' }, true), 'Shift+Command+K');
    assert.equal(chordSpoken({ ctrl: true, alt: true, key: 'ArrowUp' }, true), 'Control+Option+Up');
    assert.equal(chordSpoken({ mod: true, key: 'Backspace' }, true), 'Command+Delete');
    assert.equal(chordSpoken({ mod: true, key: 'Backspace' }, false), 'Ctrl+Backspace');
    assert.equal(chordSpoken({ mod: true, key: 'Escape' }, false), 'Ctrl+Esc');
    assert.equal(chordSpoken({ key: ' ', shift: true }, false), 'Shift+Space');
  });

  it('writes aria-keyshortcuts with Meta on Apple and Control elsewhere, and reads it back', () => {
    assert.equal(chordAriaKeys({ mod: true, shift: true, key: 'k' }, true), 'Shift+Meta+K');
    assert.equal(chordAriaKeys({ mod: true, shift: true, key: 'k' }, false), 'Control+Shift+K');
    assert.equal(chordAriaKeys({ mod: true, key: '+' }, false), 'Control+Plus');
    assert.equal(chordAriaKeys({ alt: true, key: 'PageUp' }, true), 'Alt+PageUp');
    assert.deepEqual(parseAriaKeys('Shift+Meta+K'), { key: 'K', meta: true, ctrl: false, alt: false, shift: true });
    assert.deepEqual(parseAriaKeys('Control+Plus'), { key: '+', meta: false, ctrl: true, alt: false, shift: false });
    assert.equal(parseAriaKeys('Hyper+K'), null);
    assert.equal(parseAriaKeys('Meta+K Control+K'), null);
    assert.equal(parseAriaKeys(''), null);
  });

  it('turns symbol shortcut text into words and leaves worded text alone', () => {
    assert.equal(spokenShortcut('⇧⌘Z', true), 'Shift+Command+Z');
    assert.equal(spokenShortcut('⌘\\', true), 'Command+\\');
    assert.equal(spokenShortcut('⌥⌘↵', true), 'Option+Command+Enter');
    assert.equal(spokenShortcut('Ctrl+Shift+Z', false), 'Ctrl+Shift+Z');
    assert.equal(spokenShortcut('Ctrl+⌫', false), 'Ctrl+Backspace');
  });
});

describe('key chords: said aloud', () => {
  it('names punctuation and arrow keys, one word after another', () => {
    assert.equal(shortcutAloud('⌘/', true), 'Command Slash');
    assert.equal(shortcutAloud('⌘]', true), 'Command Right Bracket');
    assert.equal(shortcutAloud('?', true), 'Question Mark');
    assert.equal(shortcutAloud('⌘\\', true), 'Command Backslash');
    assert.equal(shortcutAloud('⇧⌘Z', true), 'Shift Command Z');
    assert.equal(shortcutAloud('⌘↵', true), 'Command Return');
    assert.equal(shortcutAloud('⇧↑', true), 'Shift Up Arrow');
    assert.equal(shortcutAloud('Esc', true), 'Escape');
    assert.equal(shortcutAloud('PgUp', true), 'PgUp');
  });

  it('reads the plus key as a key, not as a joint', () => {
    assert.equal(shortcutAloud('⌘+', true), 'Command Plus');
    assert.equal(shortcutAloud('Ctrl++', false), 'Ctrl Plus');
    assert.equal(shortcutAloud('+', false), 'Plus');
    assert.equal(shortcutAloud('Ctrl+⌫', false), 'Ctrl Backspace');
    assert.equal(shortcutAloud('Ctrl+Shift+Z', false), 'Ctrl Shift Z');
    assert.equal(shortcutAloud('⌘↵', false), 'Ctrl Enter');
    assert.equal(shortcutAloud('', true), '');
  });

  it('says each key in the language given', () => {
    const french: Record<string, string> = { Shift: 'Maj', Slash: 'Barre oblique' };
    assert.equal(shortcutAloud('⇧/', true, (word) => french[word] ?? word), 'Maj Barre oblique');
  });

  it('finds the keys that are one mark', () => {
    for (const marked of ['⌘/', '[', '?', 'Ctrl+.', '⇧⌘,', '⌘+', 'Ctrl++']) assert.equal(hasMarkKey(marked, true), true, marked);
    for (const plain of ['⌘B', 'Ctrl+Shift+Z', '⌘0', '↑', '⌘↵', 'Page Down', '1–9', 'Space', '⌥ drag', 'ß']) assert.equal(hasMarkKey(plain, true), false, plain);
  });

  it('describes a button by its name and keys', () => {
    assert.equal(shortcutHint('Bold', '⌘B', true), 'Bold (Command B)');
    assert.equal(shortcutHint('Bold', '⌘B', false), 'Bold (Ctrl B)');
    assert.equal(shortcutHint('', '⌘B', true), 'Command B');
  });
});

describe('key chords: what an open menu takes', () => {
  it('takes chords with ⌘, Ctrl or Alt, and function keys', () => {
    assert.equal(menuTakesChord(onMac({ mod: true, key: 'D' }), true), true);
    assert.equal(menuTakesChord(elsewhere({ alt: true, key: 'D' }), false), true);
    assert.equal(menuTakesChord(onMac({ key: 'F2' }), true), true);
    assert.equal(menuTakesChord(onMac({ shift: true, key: 'F12' }), true), true);
    assert.equal(menuTakesChord(onMac({ key: 'D' }), true), false);
    assert.equal(menuTakesChord(onMac({ shift: true, key: 'D' }), true), false);
    assert.equal(menuTakesChord(onMac({ key: 'Delete' }), true), false);
  });

  it('leaves Enter and Space chords, paste, and Control+Option on Apple to the page', () => {
    assert.equal(menuTakesChord(onMac({ mod: true, key: 'Enter' }), true), false);
    assert.equal(menuTakesChord(elsewhere({ mod: true, shift: true, key: 'Space' }), false), false);
    assert.equal(menuTakesChord(onMac({ mod: true, key: 'v' }), true), false);
    assert.equal(menuTakesChord(elsewhere({ mod: true, shift: true, key: 'V' }), false), false);
    assert.equal(menuTakesChord(onMac({ mod: true, alt: true, key: 'V' }), true), true);
    assert.equal(menuTakesChord(onMac({ ctrl: true, alt: true, key: 'K' }), true), false);
    assert.equal(menuTakesChord(elsewhere({ ctrl: true, alt: true, key: 'K' }), false), true);
  });
});

describe('key chords: matching a keydown', () => {
  it('needs the same ⌘, Ctrl and Alt', () => {
    const held = onMac({ mod: true, key: 'D' });
    assert.equal(chordMatchesPress(held, press('d', { metaKey: true, code: 'KeyD' })), true);
    assert.equal(chordMatchesPress(held, press('d', { ctrlKey: true, code: 'KeyD' })), false);
    assert.equal(chordMatchesPress(held, press('d', { metaKey: true, altKey: true, code: 'KeyD' })), false);
    assert.equal(chordMatchesPress(elsewhere({ mod: true, key: 'D' }), press('d', { ctrlKey: true, code: 'KeyD' })), true);
  });

  it('takes a letter as typed, with the same Shift, and falls back to the physical key on a non-Latin layout', () => {
    const held = onMac({ mod: true, shift: true, key: 'K' });
    assert.equal(chordMatchesPress(held, press('K', { metaKey: true, shiftKey: true, code: 'KeyK' })), true);
    assert.equal(chordMatchesPress(held, press('k', { metaKey: true, code: 'KeyK' })), false);
    // Russian: the K key types л.
    assert.equal(chordMatchesPress(held, press('Л', { metaKey: true, shiftKey: true, code: 'KeyK', keyCode: 75 })), true);
    // Dvorak: the physical K key types t, which is a Latin letter of its own.
    assert.equal(chordMatchesPress(held, press('T', { metaKey: true, shiftKey: true, code: 'KeyK' })), false);
    // No code: the key code says which key it was.
    assert.equal(chordMatchesPress(held, press('Л', { metaKey: true, shiftKey: true, keyCode: 75 })), true);
    // Option makes a symbol; the physical key decides.
    assert.equal(chordMatchesPress(onMac({ mod: true, alt: true, key: 'D' }), press('∂', { metaKey: true, altKey: true, code: 'KeyD' })), true);
  });

  it('ignores a character typed with AltGr', () => {
    const held = elsewhere({ ctrl: true, alt: true, key: 'Q' });
    assert.equal(chordMatchesPress(held, press('@', { ctrlKey: true, altKey: true, code: 'KeyQ', altGraph: true })), false);
    assert.equal(chordMatchesPress(held, press('q', { ctrlKey: true, altKey: true, code: 'KeyQ' })), true);
  });

  it('matches digits by the digit or its key', () => {
    const held = onMac({ mod: true, shift: true, key: '1' });
    assert.equal(chordMatchesPress(held, press('!', { metaKey: true, shiftKey: true, code: 'Digit1' })), true);
    assert.equal(chordMatchesPress(held, press('1', { metaKey: true, code: 'Digit1' })), false);
  });

  it('matches named and function keys with the same Shift', () => {
    assert.equal(chordMatchesPress(onMac({ mod: true, key: 'ArrowUp' }), press('ArrowUp', { metaKey: true })), true);
    assert.equal(chordMatchesPress(onMac({ mod: true, key: 'ArrowUp' }), press('ArrowUp', { metaKey: true, shiftKey: true })), false);
    assert.equal(chordMatchesPress(onMac({ key: 'F2' }), press('F2')), true);
    assert.equal(chordMatchesPress(onMac({ key: 'F2' }), press('F3')), false);
    assert.equal(chordMatchesPress(onMac({ mod: true, key: 'Backspace' }), press('Backspace', { metaKey: true })), true);
  });

  it('takes = for +, with Shift only when the chord has it', () => {
    const held = onMac({ mod: true, key: '+' });
    assert.equal(chordMatchesPress(held, press('=', { metaKey: true, code: 'Equal' })), true);
    assert.equal(chordMatchesPress(held, press('+', { metaKey: true, shiftKey: true, code: 'Equal' })), true);
    assert.equal(chordMatchesPress(onMac({ mod: true, shift: true, key: '+' }), press('=', { metaKey: true, code: 'Equal' })), false);
  });

  it('matches punctuation as typed or by its physical key', () => {
    const slash = onMac({ mod: true, key: '/' });
    assert.equal(chordMatchesPress(slash, press('/', { metaKey: true, code: 'Slash' })), true);
    // German: / is Shift+7, which is still the plain chord.
    assert.equal(chordMatchesPress(slash, press('/', { metaKey: true, shiftKey: true, code: 'Digit7' })), true);
    // Shift on the slash key itself types ?, a different chord.
    assert.equal(chordMatchesPress(slash, press('/', { metaKey: true, shiftKey: true, code: 'Slash' })), false);
    // A layout with another character on that key.
    assert.equal(chordMatchesPress(slash, press('ä', { metaKey: true, code: 'Slash' })), true);
    // A printable ASCII character there without Shift or Option is its own chord.
    assert.equal(chordMatchesPress(slash, press('-', { metaKey: true, code: 'Slash' })), false);
    // A Latin letter on that key is a letter.
    assert.equal(chordMatchesPress(slash, press('z', { metaKey: true, code: 'Slash' })), false);
    const shifted = onMac({ mod: true, shift: true, key: '[' });
    assert.equal(chordMatchesPress(shifted, press('{', { metaKey: true, shiftKey: true, code: 'BracketLeft' })), true);
    const comma = elsewhere({ alt: true, key: ',' });
    assert.equal(chordMatchesPress(comma, press('≤', { altKey: true, code: 'Comma' })), true);
  });
});

describe('key chords: keys that edit text', () => {
  it('counts caret moves, deletes, clipboard, undo and Option characters', () => {
    assert.equal(editsText(press('ArrowLeft', { metaKey: true })), true);
    assert.equal(editsText(press('Home')), true);
    assert.equal(editsText(press('Backspace', { metaKey: true })), true);
    assert.equal(editsText(press('a', { metaKey: true, code: 'KeyA' })), true);
    assert.equal(editsText(press('c', { ctrlKey: true, code: 'KeyC' })), true);
    assert.equal(editsText(press('Z', { metaKey: true, shiftKey: true, code: 'KeyZ' })), true);
    assert.equal(editsText(press('V', { metaKey: true, shiftKey: true, code: 'KeyV' })), true);
    assert.equal(editsText(press('X', { metaKey: true, shiftKey: true, code: 'KeyX' })), false);
    assert.equal(editsText(press('ф', { metaKey: true, keyCode: 65 })), true);
    assert.equal(editsText(press('å', { altKey: true, code: 'KeyA' })), true);
    assert.equal(editsText(press('å', { altKey: true, metaKey: true, code: 'KeyA' })), false);
    assert.equal(editsText(press('d', { metaKey: true, code: 'KeyD' })), false);
  });
});

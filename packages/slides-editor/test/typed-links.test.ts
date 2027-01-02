import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { addressForWords, continuesLink, emailIn, showsOwnAddress, spaceEndsLink, webAddressIn } from '../src/lib/typed-links.ts';

const none = new Set<string>();

describe('the address some words say', () => {
  it('reads an email address inside brackets, quotes and marks', () => {
    assert.equal(emailIn('ann@site.co'), 'ann@site.co');
    assert.equal(emailIn('(“ann.o’hara+x@mail.site.co”).'), "ann.o'hara+x@mail.site.co");
    assert.equal(emailIn('<josé@site.co> '), 'josé@site.co');
  });

  it('does not read one in other words', () => {
    for (const words of ['', 'ann', 'ann@site', 'ann@@site.co', '.ann@site.co', 'mail ann@site.co', 'ann@site.co now', '王@site.co', 'ann@site..co']) {
      assert.equal(emailIn(words), null, words);
    }
    assert.equal(emailIn(`${'a'.repeat(312)}@site.co`), `${'a'.repeat(312)}@site.co`);
    assert.equal(emailIn(`${'a'.repeat(320)}@site.co`), null);
  });

  it('leaves the marks after a web address out', () => {
    assert.equal(webAddressIn('https://site.co/a).'), 'https://site.co/a');
    assert.equal(webAddressIn('https://site.co/(a)'), 'https://site.co/(a)');
    assert.equal(webAddressIn('https://site.co，'), 'https://site.co');
    assert.equal(webAddressIn('https://site.co/，a'), null);
    assert.equal(webAddressIn('site.co'), null);
    assert.equal(webAddressIn('https://site.co and more'), null);
    assert.equal(webAddressIn(`https://${'a'.repeat(2040)}`)?.length, 2048);
    assert.equal(webAddressIn(`https://${'a'.repeat(2041)}`), null);
  });
});

describe('a link that shows its own address', () => {
  it('is told by its words', () => {
    assert.equal(showsOwnAddress('Ann@site.co', 'mailto:ann@site.co?subject=Hi'), true);
    assert.equal(showsOwnAddress('https://site.co', 'https://site.co'), true);
    assert.equal(showsOwnAddress('Write to Ann', 'mailto:ann@site.co'), false);
  });

  it('goes where the words say, keeping the rest of a mail link', () => {
    assert.equal(addressForWords('anne@site.co', 'mailto:ann@site.co?subject=Hi', none), 'mailto:anne@site.co?subject=Hi');
    assert.equal(addressForWords('https://site.com', 'https://site.co', none), 'https://site.com');
  });

  it('goes back to its first address when the words say none', () => {
    assert.equal(addressForWords('ann@site', 'mailto:ann@site.co', none), 'mailto:ann@site.co');
    assert.equal(addressForWords('https://site', 'https://site.co', none), 'https://site.co');
    assert.equal(addressForWords('https://host', 'https://localhost', none), 'https://host');
  });

  it('keeps a closing mark the address had', () => {
    assert.equal(addressForWords('https://site.co/ab.', 'https://site.co/a.', none), 'https://site.co/ab.');
    assert.equal(addressForWords('https://site.co/ab.', 'https://site.co/a', none), 'https://site.co/ab');
    assert.equal(addressForWords('https://site.co/a.', 'https://site.co/a', new Set(['https://site.co/a.'])), 'https://site.co/a.');
  });
});

describe('typing after a link', () => {
  const mail = 'mailto:ann@site.co';

  it('leaves the link, a box that is only an email address too', () => {
    assert.equal(continuesLink({ address: mail, words: 'ann@site.co', goesOn: false, isWholeBox: true }), false);
    assert.equal(continuesLink({ address: 'https://site.co', words: 'https://site.co', goesOn: false, isWholeBox: true }), false);
    assert.equal(continuesLink({ address: 'https://site.co', words: 'Our site', goesOn: false, isWholeBox: false }), false);
  });

  it('stays in a link that goes on, or that is the whole box under other words', () => {
    assert.equal(continuesLink({ address: mail, words: 'ann@site.co', goesOn: true, isWholeBox: false }), true);
    assert.equal(continuesLink({ address: 'https://site.co', words: 'Our site', goesOn: false, isWholeBox: true }), true);
    assert.equal(continuesLink({ address: mail, words: 'Write to Ann', goesOn: false, isWholeBox: true }), true);
  });

  it('ends at a space when the link shows an address', () => {
    assert.equal(spaceEndsLink({ address: 'https://site.co', words: 'https://site.co', replaced: true }), true);
    assert.equal(spaceEndsLink({ address: 'https://site.co', words: 'Our site', replaced: false }), false);
    assert.equal(spaceEndsLink({ address: mail, words: 'Write', replaced: false }), true);
    assert.equal(spaceEndsLink({ address: mail, words: 'Write', replaced: true }), false);
    assert.equal(spaceEndsLink({ address: mail, words: 'ann@site.co', replaced: true }), true);
  });
});

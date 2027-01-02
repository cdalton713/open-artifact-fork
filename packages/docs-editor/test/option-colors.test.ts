import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DROPDOWN_TEMPLATES } from '../src/insert/dropdown-model.ts';
import { type ColoredOption, colorAt, colorNamed, optionColors } from '../src/insert/option-colors.ts';

const named = (...names: string[]) => optionColors(names.map(name => ({ name })));

describe('the colours of a dropdown list', () => {
  it('go by what the names say together', () => {
    assert.deepEqual(named('Pass', 'Fail'), ['olive', 'poppy']);
    assert.deepEqual(named('Go', 'No-go'), ['olive', 'poppy']);
    assert.deepEqual(named('Go', 'Done'), ['sky', 'olive']);
    assert.deepEqual(named('Met', 'Not met', 'On hold'), ['olive', 'poppy', 'fig']);
    assert.deepEqual(named('Hire', 'Maybe', 'No hire'), ['olive', 'sky', 'poppy']);
    assert.deepEqual(named('Met', 'Missed'), ['olive', 'poppy']);
    assert.deepEqual(named('Closed-won', 'Closed lost', 'Non-compliant', 'Over budget'), ['olive', 'poppy', 'poppy', 'poppy']);
  });

  it('go by the sign a name opens with', () => {
    assert.deepEqual(
      ['\u{1f534}', '\u{1f7e0}', '\u{1f7e1}', '\u{1f7e2}', '\u2705', '\u274c'].map(sign => [named(sign)[0], named(`${sign} text`)[0]]),
      [
        ['poppy', 'poppy'],
        ['orange', 'orange'],
        ['pencil', 'pencil'],
        ['olive', 'olive'],
        ['olive', 'olive'],
        ['poppy', 'poppy'],
      ],
    );
  });

  it('take turns by position when no name says anything', () => {
    assert.deepEqual(named('Pass', 'Later'), [colorAt(0), colorAt(1)]);
    for (const alone of ['Pass', 'Go', 'Hire', 'Met']) assert.deepEqual(named(alone), [colorAt(0)], alone);
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(colorAt), ['sky', 'mineral', 'olive', 'pencil', 'poppy', 'fig', 'plum', 'sky']);
  });

  it('stay apart where they can', () => {
    assert.deepEqual(named('Done', 'Approved', 'Blocked', 'Failed'), ['olive', 'mineral', 'poppy', 'poppy']);
    assert.deepEqual(named('High', 'Urgent'), ['orange', 'poppy'], 'High gives way to a plainer red');
    assert.deepEqual(named('Low', 'Medium', 'High'), ['mineral', 'pencil', 'poppy']);
  });

  it('keep the ones people gave, under any of their names', () => {
    const options: ColoredOption[] = [{ name: 'Pass', color: 'Purple' }, { name: 'Fail' }, { name: 'Done', color: 'nope' }];
    assert.deepEqual(optionColors(options), ['plum', 'poppy', 'olive']);
    assert.equal(colorNamed(' Teal '), 'mineral');
    assert.equal(colorNamed('nope'), null);
    assert.equal(colorNamed(null), null);
  });

  it('leave a retired option to its own name, and its word still counts', () => {
    assert.deepEqual(optionColors([{ name: 'Pass' }, { name: 'Fail', disabled: true }]), ['olive', 'poppy']);
    assert.deepEqual(optionColors([{ name: 'Fail', disabled: true }, { name: 'Later' }]), ['poppy', colorAt(1)]);
  });

  it('of the templates are the ones their names would get', () => {
    for (const template of DROPDOWN_TEMPLATES.filter(item => ['Status', 'Priority', 'Approval', 'Health'].includes(item.name))) {
      assert.deepEqual(
        template.options.map(option => option.color),
        named(...template.options.map(option => option.name)),
        template.name,
      );
    }
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_LOADING, LOADING_VARIABLE, toolLoading } from '../src/index.ts';

describe('toolLoading', () => {
  it('takes the plugin’s own setting, then the variable, then the default', () => {
    const env = { [LOADING_VARIABLE]: 'always' };
    assert.equal(toolLoading('on-demand', { env }), 'on-demand');
    assert.equal(toolLoading(undefined, { env }), 'always');
    assert.equal(toolLoading('', { env }), 'always');
    assert.equal(toolLoading(undefined, { env: {} }), DEFAULT_LOADING);
    assert.equal(toolLoading(undefined, { env: {}, fallback: 'always' }), 'always');
    assert.equal(toolLoading(' Always ', { env: {} }), 'always');
  });

  it('says a value it does not know, and goes on to the next', () => {
    const said: string[] = [];
    const warn = (message: string) => void said.push(message);
    assert.equal(toolLoading('lazy', { env: { [LOADING_VARIABLE]: 'always' }, warn }), 'always');
    assert.equal(toolLoading(true, { env: { [LOADING_VARIABLE]: 'never' }, warn }), DEFAULT_LOADING);
    assert.deepEqual(said, [
      'the setting loading: "lazy" is not one of always, on-demand',
      'the setting loading: true is not one of always, on-demand',
      'OPEN_ARTIFACTS_LOADING: "never" is not one of always, on-demand',
    ]);
  });
});

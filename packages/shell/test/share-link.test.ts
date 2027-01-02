import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { copyPlan, phoneCanOpen, viewChoices, type RoleChoice } from '../src/lib/share-link.ts';

const ADDRESS = 'https://site.example/a/1';
const on = (role: RoleChoice['role'], manage = true): RoleChoice => ({ role, usable: true, on: true, url: `${ADDRESS}?invite=${role}`, manage });
const off = (role: RoleChoice['role'], manage = true): RoleChoice => ({ role, usable: true, on: false, url: null, manage });
const ALL_ON = [on('editor'), on('commenter'), on('viewer')];

describe('copyPlan', () => {
  it('copies the address with no picker while access is restricted', () => {
    const plan = copyPlan({ access: 'restricted', address: ADDRESS, choices: ALL_ON, picked: 'editor' });
    assert.deepEqual(plan, { role: null, url: ADDRESS, turnOn: false, choices: [], line: 'copyLineRestricted' });
  });

  it('lists the roles narrowest first and picks "Can view" by default', () => {
    const plan = copyPlan({ access: 'link', address: ADDRESS, choices: ALL_ON, picked: null });
    assert.deepEqual(plan.choices.map((choice) => choice.role), ['viewer', 'commenter', 'editor']);
    assert.equal(plan.role, 'viewer');
    assert.equal(plan.url, `${ADDRESS}?invite=viewer`);
    assert.equal(plan.line, 'copyLineViewer');
  });

  it('keeps the picked role while it is a choice', () => {
    const plan = copyPlan({ access: 'link', address: ADDRESS, choices: ALL_ON, picked: 'editor' });
    assert.equal(plan.role, 'editor');
    assert.equal(plan.url, `${ADDRESS}?invite=editor`);
    assert.equal(plan.line, 'copyLineEditor');
  });

  it('turns an off link on first where this panel manages it', () => {
    const plan = copyPlan({ access: 'link', address: ADDRESS, choices: [on('editor'), on('commenter'), off('viewer')], picked: null });
    assert.equal(plan.role, 'viewer');
    assert.equal(plan.url, null);
    assert.equal(plan.turnOn, true);
    assert.equal(plan.line, 'linkOff');
  });

  it('offers someone who does not manage it only the links that are on', () => {
    const plan = copyPlan({ access: 'link', address: ADDRESS, choices: [off('editor', false), on('commenter', false), off('viewer', false)], picked: 'editor' });
    assert.deepEqual(plan.choices.map((choice) => choice.role), ['commenter']);
    assert.equal(plan.role, 'commenter');
    assert.equal(plan.turnOn, false);
  });

  it('gives someone who does not manage the links only the roles whose link they were given', () => {
    // A viewer on a site: told every link is on, given only the viewer invitation to pass on.
    const told = (role: RoleChoice['role']): RoleChoice => ({ role, usable: true, on: true, url: null, manage: false });
    const plan = copyPlan({ access: 'link', address: ADDRESS, choices: [told('editor'), told('commenter'), on('viewer', false)], picked: 'editor' });
    assert.deepEqual(plan.choices.map((choice) => choice.role), ['viewer']);
    assert.equal(plan.role, 'viewer');
    assert.equal(plan.url, `${ADDRESS}?invite=viewer`);
  });

  it('falls back to the address when no link can be had', () => {
    const plan = copyPlan({ access: 'link', address: ADDRESS, choices: [off('editor', false), off('viewer', false)], picked: null });
    assert.equal(plan.role, null);
    assert.equal(plan.url, ADDRESS);
    assert.equal(plan.line, 'copyLineRestricted');
  });

  it('copies the address for "Can view" on a public artifact, and a role link for more', () => {
    const view = copyPlan({ access: 'public', address: ADDRESS, choices: [on('editor'), off('viewer')], picked: null });
    assert.equal(view.role, 'viewer');
    assert.equal(view.url, ADDRESS);
    assert.equal(view.turnOn, false);
    assert.equal(view.line, 'copyLinePublic');
    const edit = copyPlan({ access: 'public', address: ADDRESS, choices: [on('editor'), off('viewer')], picked: 'editor' });
    assert.equal(edit.url, `${ADDRESS}?invite=editor`);
    assert.equal(edit.line, 'copyLineEditor');
  });

  it('lists a role the site does not offer, greyed, without picking it', () => {
    const paid: RoleChoice = { role: 'editor', usable: false, on: false, url: null, manage: false, reason: 'shareNotOffered', upgradeUrl: 'https://site.example/upgrade' };
    const plan = copyPlan({ access: 'link', address: ADDRESS, choices: [paid, on('viewer', false)], picked: 'editor' });
    assert.deepEqual(plan.choices.map((choice) => [choice.role, choice.usable]), [['viewer', true], ['editor', false]]);
    assert.equal(plan.role, 'viewer');
  });
});

describe('viewChoices', () => {
  it('reads a share view, narrowest first, skipping roles it has no link for', () => {
    const choices = viewChoices({ links: { editor: { on: false }, viewer: { on: true, url: 'v' } } });
    assert.deepEqual(choices, [
      { role: 'viewer', usable: true, on: true, url: 'v', manage: true },
      { role: 'editor', usable: true, on: false, url: null, manage: true },
    ]);
  });
});

describe('phoneCanOpen', () => {
  it('is true for a site a phone can reach, and false for one that is only on this computer', () => {
    for (const url of ['https://site.example/s/x', 'http://192.168.1.20:4900/s/x', 'http://artifacts.lan/s/x']) assert.equal(phoneCanOpen(url), true, url);
    for (const url of ['http://localhost:4900/s/x', 'http://oa.localhost/s/x', 'http://127.0.0.1:4900/s/x', 'http://[::1]:4900/s/x', 'nowhere']) assert.equal(phoneCanOpen(url), false, url);
  });
});

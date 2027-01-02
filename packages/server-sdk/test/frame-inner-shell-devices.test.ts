/**
 * The inner shell and a page's devices: what it asks the outer Shell, what the page's frame is allowed, the page's
 * `permissions` calls, and the new frame a decision takes.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { innerShell, turns, type Any, type InnerShellOptions, type Shell } from './inner-shell-vm.ts';

const DEVICES = { camera: ['camera'], microphone: ['microphone'], screenshare: ['display-capture'] };
const BROWSER = { mediaDevices: { getUserMedia: () => undefined, getDisplayMedia: () => undefined } };

/** An outer Shell holding `states`, answering each `devices` message with them (after `decide`, for a question). */
function keeper(states: Record<string, string>, decide: (names: string[]) => void = () => undefined) {
  const asked: Any[] = [];
  const onOuter: InnerShellOptions['onOuter'] = (message, answer) => {
    if (message.openArtifacts !== 'devices') return;
    asked.push(message);
    if (message.op === 'request') decide(message.names);
    answer({ openArtifacts: 'devices_r', id: message.id, states: { ...states } });
  };
  return { asked, onOuter };
}

const open = (opts: Partial<InnerShellOptions>): Promise<Shell> =>
  innerShell({}, { outer: true, navigator: BROWSER, session: { grants: ['permissions'], configs: {}, devices: DEVICES }, ...opts });

/** The `allow` of the frame made last. */
const allowOf = (shell: Shell): string => String(shell.frames().at(-1).allow);
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

describe('the inner shell and devices', () => {
  it('gives the frame only what the person allowed, and tells the page which devices it lacks', async () => {
    const outer = keeper({ camera: 'granted', microphone: 'prompt', screenshare: 'granted' });
    const shell = await open({ onOuter: outer.onOuter });
    assert.deepEqual([outer.asked[0].op, outer.asked[0].names], ['states', ['camera', 'microphone', 'screenshare']]);
    assert.match(allowOf(shell), /; camera \*; display-capture \*$/);
    assert.doesNotMatch(allowOf(shell), /microphone/);
    shell.page({ __frame_connect: true });
    await turns();
    const init = shell.toPage.find((m) => m.__frame_init).__frame_init;
    assert.deepEqual(init.capabilities.permissions.config.devices, { declared: ['camera', 'microphone', 'screenshare'], delegated: ['camera', 'screenshare'] });
  });

  it('has no device without an outer Shell, and none the browser lacks', async () => {
    const alone = await open({ outer: false });
    assert.doesNotMatch(allowOf(alone), /camera|microphone|display-capture/);
    alone.page({ __frame_cap: true, cap: 'permissions', method: 'state', id: 's1', args: [{ device: 'camera' }] });
    await turns();
    assert.equal(alone.repliesTo('s1')[0].result, 'unavailable');

    const outer = keeper({ camera: 'granted', microphone: 'granted', screenshare: 'granted' });
    const none = await open({ onOuter: outer.onOuter, navigator: {} });
    assert.doesNotMatch(allowOf(none), /camera/);
  });

  it('answers a request once the person decided, then loads the page again with the device', async () => {
    const states: Record<string, string> = { camera: 'prompt', microphone: 'prompt', screenshare: 'granted' };
    const outer = keeper(states, (names) => {
      for (const name of names) states[name] = 'granted';
    });
    const shell = await open({ onOuter: outer.onOuter });
    assert.doesNotMatch(allowOf(shell), /camera/);
    shell.page({ __frame_cap: true, cap: 'permissions', method: 'request', id: 'r1', args: [{ devices: ['camera'] }] });
    await turns();
    const [ack, reply] = shell.repliesTo('r1');
    assert.equal(ack.__frame_cap_ack, true);
    assert.deepEqual(reply.result, { camera: 'granted' });
    assert.deepEqual(outer.asked.at(-1).names, ['camera'], 'only what is undecided is asked about');
    await tick();
    assert.match(allowOf(shell), /camera \*/);
  });

  it('does not load the page again when nothing was allowed', async () => {
    const states: Record<string, string> = { camera: 'prompt', microphone: 'prompt', screenshare: 'granted' };
    const outer = keeper(states, () => {
      states.camera = 'denied';
    });
    const shell = await open({ onOuter: outer.onOuter });
    shell.page({ __frame_cap: true, cap: 'permissions', method: 'request', id: 'r1', args: [{ devices: null }] });
    await turns();
    assert.deepEqual(shell.repliesTo('r1').at(-1).result, { camera: 'denied', microphone: 'prompt', screenshare: 'granted' });
    await tick();
    assert.equal(shell.frames().length, 1);
    shell.page({ __frame_cap: true, cap: 'permissions', method: 'state', id: 's1', args: [{ devices: true }] });
    await turns();
    assert.deepEqual(shell.repliesTo('s1')[0].result, { camera: 'denied', microphone: 'prompt', screenshare: 'granted' });
  });

  it('takes a device back at once: the frame that has it goes before the next one loads', async () => {
    const outer = keeper({ camera: 'granted', microphone: 'prompt', screenshare: 'granted' });
    const shell = await open({ onOuter: outer.onOuter });
    const first = shell.frames()[0];
    shell.outer({ openArtifacts: 'devices_changed', states: { camera: 'denied', microphone: 'prompt', screenshare: 'granted' } });
    await tick();
    assert.equal(shell.frames().length, 2);
    assert.equal(first.removed, true);
    assert.doesNotMatch(allowOf(shell), /camera/);
  });

  it('a change of the files that took the devices back loads without them, even on a page that updates in place', async () => {
    const states: Record<string, string> = { camera: 'granted', microphone: 'prompt', screenshare: 'granted' };
    const outer = keeper(states);
    const shell = await open({ onOuter: outer.onOuter });
    assert.match(allowOf(shell), /camera \*/);
    // Nothing taken back: the page loads again with what it had.
    const files = (ver: string): void => shell.streams[0].onmessage({ data: JSON.stringify({ t: 'files', ver, paths: ['index.html'] }) });
    files('v2');
    await tick();
    assert.equal(shell.frames().length, 2);
    assert.match(allowOf(shell), /camera \*/);
    // A guest of the network changed it: the daemon took the camera back before the write.
    states.camera = 'prompt';
    files('v3');
    await tick();
    assert.equal(shell.frames().length, 3);
    assert.doesNotMatch(allowOf(shell), /camera/);
    assert.match(String(shell.frames().at(-1).src), /\/v3\//);
  });

  it('opens the panel for the page, and says when it did not open', async () => {
    let opens = true;
    const shell = await open({
      onOuter: (message, answer) => {
        if (message.openArtifacts !== 'devices') return;
        const states = { camera: 'prompt', microphone: 'prompt', screenshare: 'granted' };
        answer({ openArtifacts: 'devices_r', id: message.id, states: message.op === 'manage' && !opens ? null : states });
      },
    });
    shell.page({ __frame_cap: true, cap: 'permissions', method: 'manage', id: 'm1', args: [{}] });
    await turns();
    assert.equal(shell.repliesTo('m1').at(-1).result, null);
    opens = false;
    shell.page({ __frame_cap: true, cap: 'permissions', method: 'manage', id: 'm2', args: [{}] });
    await turns();
    assert.equal(shell.repliesTo('m2').at(-1).error.code, 'unavailable');
  });

  it('a view-only card has no device', async () => {
    const outer = keeper({ camera: 'granted' });
    const shell = await open({ onOuter: outer.onOuter, query: { open_artifacts_card: 'read' } });
    assert.doesNotMatch(allowOf(shell), /camera/);
    assert.equal(outer.asked.filter((m) => m.names.length).length, 0);
  });
});

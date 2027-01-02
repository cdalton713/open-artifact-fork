import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { copyFields, picturesDecoded, playFramesUnseen, stillScripts } from '../src/render/still-page.ts';

/** `run` as the sandboxed page gets it, as text, with `globals` for the page's own. */
function inPage<A extends unknown[], R>(run: (...args: A) => R, globals: Record<string, unknown> = {}): (...args: A) => R {
  return new Function(...Object.keys(globals), `return (${run.toString()})`)(...Object.values(globals)) as (...args: A) => R;
}

/** A page whose browser draws a frame only when told. */
function framesOf() {
  let now = 0;
  let every: () => void = () => undefined;
  const real: Array<(time: number) => void> = [];
  const errors: unknown[] = [];
  const page = {
    requestAnimationFrame: (draw: (time: number) => void): number => real.push(draw),
    cancelAnimationFrame: (id: number): void => void id,
  };
  const catchUp = inPage(playFramesUnseen, {
    window: page,
    performance: { now: () => now },
    setInterval: (run: () => void, ms: number) => {
      assert.equal(ms, 33);
      every = run;
    },
    reportError: (error: unknown) => errors.push(error),
  })(250, 33, 1000);
  return {
    page,
    errors,
    asked: () => real.length,
    /** Time goes by with the browser drawing nothing. */
    unseen(ms: number) {
      for (const end = now + ms; now + 33 <= end; ) {
        now += 33;
        every();
      }
    },
    /** Time goes by with the timers of the page stopped, until its frames are asked for. */
    asleep(ms: number) {
      now += ms;
      catchUp();
    },
    frame(time: number) {
      for (const draw of real.splice(0)) draw(time);
    },
  };
}

describe('the frames of a page out of sight', () => {
  it('are the browser\'s while it draws them', () => {
    const { page, unseen, frame, asked } = framesOf();
    const times: number[] = [];
    const draw = (time: number): void => {
      times.push(time);
      page.requestAnimationFrame(draw);
    };
    page.requestAnimationFrame(draw);
    page.requestAnimationFrame((time) => times.push(-time));
    assert.equal(asked(), 1);
    unseen(231);
    assert.deepEqual(times, []);
    frame(231);
    assert.deepEqual(times, [231, -231]);
    unseen(231);
    assert.equal(times.length, 2);
  });

  it('are played every 33 ms after 250 ms without one, and are the browser\'s again once it draws', () => {
    const { page, unseen, frame } = framesOf();
    const times: number[] = [];
    const draw = (time: number): void => {
      times.push(time);
      page.requestAnimationFrame(draw);
    };
    page.requestAnimationFrame(draw);
    unseen(990);
    assert.equal(times.length, 990 / 33);
    const played = times.length;
    frame(400);
    assert.equal(times.length, played + 1);
    assert.deepEqual(times, [...times].sort((a, b) => a - b), 'time never goes back');
    unseen(231);
    assert.equal(times.length, played + 1);
  });

  it('are all played at once after a time without timers, no more than a second of them', () => {
    const { page, asleep } = framesOf();
    const times: number[] = [];
    const draw = (time: number): void => {
      times.push(time);
      page.requestAnimationFrame(draw);
    };
    page.requestAnimationFrame(draw);
    asleep(200);
    assert.deepEqual(times, []);
    asleep(130);
    assert.deepEqual(times, Array.from({ length: 10 }, (_, i) => 33 * (i + 1)));
    times.length = 0;
    asleep(60_000);
    assert.equal(times.length, 30);
    assert.ok(times.every((time) => time > 59_330 && time <= 60_330));
  });

  it('leave out what was called off, and go on past what fails', () => {
    const { page, unseen, errors } = framesOf();
    const drawn: string[] = [];
    const off = page.requestAnimationFrame(() => drawn.push('off'));
    page.requestAnimationFrame(() => {
      throw new Error('broken');
    });
    page.requestAnimationFrame(() => drawn.push('on'));
    page.cancelAnimationFrame(off);
    unseen(330);
    assert.deepEqual(drawn, ['on']);
    assert.equal(errors.length, 1);
  });
});

interface Field {
  localName: string;
  type?: string;
  value?: string;
  defaultValue?: string;
  checked?: boolean;
  selected?: boolean;
}

/** What was written into the copy of each field. */
function copied(fields: Field[]): Record<string, unknown>[] {
  const copies = fields.map(() => {
    const written: Record<string, unknown> = {};
    return {
      written,
      toggleAttribute: (name: string, on: boolean) => void (written[name] = on),
      setAttribute: (name: string, value: string) => void (written[name] = value),
      set textContent(value: string) {
        written.text = value;
      },
    };
  });
  const run = new Function('page', 'copy', `(${copyFields.toString()})(page, copy)`);
  run({ querySelectorAll: () => fields }, { querySelectorAll: () => copies });
  return copies.map(({ written }) => written);
}

it('the fields of a copied page hold what they show, not what the markup says', () => {
  assert.deepEqual(
    copied([
      { localName: 'input', type: 'text', value: 'typed', defaultValue: '' },
      { localName: 'input', type: 'text', value: '', defaultValue: 'cleared' },
      { localName: 'input', type: 'text', value: 'same', defaultValue: 'same' },
      { localName: 'input', type: 'checkbox', checked: true },
      { localName: 'input', type: 'radio', checked: false },
      { localName: 'textarea', value: 'words', defaultValue: 'words' },
      { localName: 'option', selected: true, value: 'a' },
      { localName: 'option', selected: false, value: 'b' },
    ]),
    [{ value: 'typed' }, { value: '' }, {}, { checked: true }, { checked: false }, { text: 'words' }, { selected: true }, { selected: false }],
  );
});

/** A picture that loads and is decoded when told. */
class Picture extends EventTarget {
  complete = false;
  loading = 'lazy';
  decoded = 0;
  decode(): Promise<void> {
    this.decoded++;
    return Promise.reject(new Error('broken'));
  }
  loads(event = 'load'): void {
    this.complete = true;
    this.dispatchEvent(new Event(event));
  }
}

describe('the pictures in a page', () => {
  const wait = (pictures: Picture[], limit: number): { over: () => boolean; end: Promise<void> } => {
    let over = false;
    const run = new Function('page', 'limit', `return (${picturesDecoded.toString()})(page, limit)`) as (page: unknown, limit: number) => Promise<void>;
    const end = run({ querySelectorAll: () => pictures }, limit).then(() => {
      over = true;
    });
    return { over: () => over, end };
  };
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

  it('are waited for until they are there and decoded, broken ones and those put in meanwhile too', async () => {
    const pictures = [new Picture(), new Picture()];
    const { over, end } = wait(pictures, 1000);
    assert.deepEqual(pictures.map(({ loading }) => loading), ['eager', 'eager']);
    pictures[0]!.loads();
    const late = new Picture();
    pictures.push(late);
    await settle();
    assert.equal(over(), false);
    pictures[1]!.loads('error');
    await settle();
    assert.equal(over(), false);
    late.loads();
    await end;
    assert.deepEqual(pictures.map(({ decoded }) => decoded), [1, 1, 1]);
  });

  it('are waited for no longer than the limit', async () => {
    await wait([new Picture()], 20).end;
  });
});

it('the scripts of a photographed page are whole', () => {
  const scripts = stillScripts().split('</script>');
  assert.equal(scripts.pop(), '');
  assert.equal(scripts.length, 1);
  for (const script of scripts) assert.doesNotThrow(() => new Function(script.replace('<script>', '')));
});

it('hears the editor ask for a picture before the page does, and leaves it every other message', () => {
  const heard: Array<(event: unknown) => void> = [];
  const parent = {};
  const window = {
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    addEventListener: (type: string, listener: (event: unknown) => void) => void (type === 'message' && heard.push(listener)),
  };
  const run = new Function('window', 'parent', 'setInterval', stillScripts().replace(/<\/?script>/g, ''));
  run(window, parent, () => 0);
  const kept = (source: unknown, data: unknown): boolean => {
    let stopped = false;
    for (const listener of heard) listener({ source, data, ports: [{}], stopImmediatePropagation: () => void (stopped = true) });
    return stopped;
  };
  assert.equal(kept(parent, 'capture'), true);
  assert.equal(kept(parent, { step: 1, scene: 2 }), false);
  assert.equal(kept({}, 'capture'), false);
});

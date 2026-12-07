import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playSeconds } from '@openartifactsai/motion-core';
import { ExportCheckError, FrameRenderError, RasterDecodeError } from '../src/errors.ts';
import type { FrameRequest, FrameSource, StageFrame } from '../src/frame-source.ts';
import type { RasterHost } from '../src/raster/host.ts';
import { stageExportFrame } from '../src/stage-frame.ts';
import type { LayFrame } from '../src/stage-frame.ts';

interface Picture extends ImageBitmap {
  name: string;
  closed: boolean;
}

function picture(name: string, width = 4, height = 2): Picture {
  return {
    name,
    width,
    height,
    closed: false,
    close() {
      this.closed = true;
    },
  };
}

function stage(answer: StageFrame, asked: FrameRequest[]): FrameSource {
  return {
    facts: () => ({ title: 'Film', width: 4, height: 2, fps: 30, duration: playSeconds(1) }),
    frame: (_t, request) => {
      asked.push(request);
      return Promise.resolve(answer);
    },
    sound: () => null,
    borrow: () => () => Promise.resolve(),
    clippedTextWaitMs: () => 0,
  };
}

const rasterOf = (made: () => Promise<ImageBitmap>): RasterHost => ({ raster: made, dispose: () => undefined });

test('an export asks the stage to lift its backdrop, and draws the snapshot over the backdrop it gives', async () => {
  const asked: FrameRequest[] = [];
  const under = picture('backdrop');
  const over = picture('snapshot');
  const laid: string[] = [];
  const lay: LayFrame = (bottom, top) => {
    laid.push((bottom === under ? 'backdrop' : '?') + ' under ' + (top === over ? 'snapshot' : '?'));
    return picture('frame');
  };
  const frame = stageExportFrame(stage({ kind: 'picture', svg: '<svg/>', pw: 4, ph: 2, under }, asked), rasterOf(() => Promise.resolve(over)), lay);
  const made = await frame(playSeconds(0), 4, 2);
  assert.equal(asked[0]?.lift, true);
  assert.deepEqual(laid, ['backdrop under snapshot']);
  assert.equal(made.width, 4);
});

test('a snapshot with no backdrop taken out is the frame as it is', async () => {
  const over = picture('snapshot');
  const frame = stageExportFrame(stage({ kind: 'picture', svg: '<svg/>', pw: 4, ph: 2 }, []), rasterOf(() => Promise.resolve(over)), () => assert.fail('nothing to lay'));
  assert.equal(await frame(playSeconds(0), 4, 2), over);
});

test('a lifted backdrop is let go when its frame fails', async () => {
  const torn = picture('backdrop');
  const tornFrame = stageExportFrame(stage({ kind: 'picture', svg: '<svg/>', pw: 9, ph: 2, under: torn }, []), rasterOf(() => Promise.resolve(picture('snapshot'))));
  await assert.rejects(tornFrame(playSeconds(0), 4, 2), ExportCheckError);
  assert.equal(torn.closed, true);

  const undrawn = picture('backdrop');
  const failing = stageExportFrame(stage({ kind: 'picture', svg: '<svg/>', pw: 4, ph: 2, under: undrawn }, []), rasterOf(() => Promise.reject(new RasterDecodeError('no picture'))));
  await assert.rejects(failing(playSeconds(0), 4, 2), FrameRenderError);
  assert.equal(undrawn.closed, true);
});

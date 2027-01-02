import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepStill, stillOf } from '../src/code-frames/stills.ts';

const picture = (length: number): string => 'data:image/png;base64,'.padEnd(length, 'A');

test('a frame keeps the picture last drawn for its slide and its code', async () => {
  await keepStill('intro', '<script>a</script>', Promise.resolve(picture(200)));
  await keepStill('intro', '<script>a</script>', Promise.resolve(picture(300)));
  assert.equal(stillOf('intro', '<script>a</script>'), picture(300));
  assert.equal(stillOf('intro', '<script>b</script>'), undefined);
  assert.equal(stillOf('outro', '<script>a</script>'), undefined);
});

test('a drawing that failed changes nothing, one too long to carry leaves none', async () => {
  await keepStill('dots', 'code', Promise.resolve(picture(71_680)));
  await keepStill('dots', 'code', Promise.resolve(null));
  await keepStill('dots', 'code', Promise.reject(new Error('gone')));
  assert.equal(stillOf('dots', 'code'), picture(71_680));
  await keepStill('dots', 'code', Promise.resolve(picture(71_681)));
  assert.equal(stillOf('dots', 'code'), undefined);
});

test('only the latest pictures are kept', async () => {
  for (let n = 0; n < 61; n++) await keepStill(`slide-${n}`, 'code', Promise.resolve(picture(100)));
  assert.equal(stillOf('slide-0', 'code'), undefined);
  assert.equal(stillOf('slide-60', 'code'), picture(100));
});

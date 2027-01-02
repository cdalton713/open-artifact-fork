# Render a product demo across scenes

For direction see [product.md](product.md). First choose between a silent demonstration built on
the shared stage here and a clip with its own voice. The player mutes recordings placed by
`W.take`. If speech matters, keep the recording with its audio using [footage.md](footage.md),
unless the person requests a different soundtrack.

## Measure before animating

Capture the full window at native resolution. Redact personal information in the file itself,
strip metadata and keep the original dimensions. A WebP quality setting of 92 or above is a good
starting point. Check that text and icons still read at the closest zoom. Compare successive
screens at the same scale. Record the affected rectangles, the target of each click and what
actually changed. For video, log source times for presses, responses and holds. A freeze scan with
`freezedetect=n=.001:d=.25` can suggest places to cut. Inspect both ends of each candidate.

## A working pair of scenes

Use the normal manifest and shared module order in [rough-cut.md](rough-cut.md). This shot uses
two 1600 × 900 captures of a map, `streets.webp` and `terrain.webp`. The button at (348, 428)
enables elevation shading. Put `map` (3 seconds) followed by `ridge` (3 seconds) in `scenes.json`.
The player supplies `W.space`, `W.h` and `W.take`. Keep `window.W` intact when setting up `shared.js`.

In `base.css`, give `.ground` absolute positioning with `inset:0`. Style `.label` for contrast,
for example in white on dark green, with a little padding and a 36 px font. Use `.keys` and its
`kbd` children for shortcuts. In `modules/shared-2-map.js` write

```js
window.W ||= {}
W.film = {
  size: [1600, 900],
  frame: [1600, 900],
  start: [800, 450, 1],
  cam: [
    [0.15, 0.9, [522, 434, 1.65]],
    [3.35, 1.1, [967, 470, 1.9]]
  ],
  cursor: { start: [726, 587], go: [[2.45, 348, 428, 'click']] },
  labels: [[3.55, 'Elevation', 290, 715], [5.45, '']],
  async parts(load) {
    const road = await load('streets.webp')
    const hill = await load('terrain.webp')
    return { road, hill }
  },
  draw(ctx, seconds, images, tools) {
    tools.ui.screen(ctx, seconds, [[0, images.road], [2.53, images.hill]])
    tools.ui.hover(ctx, seconds, [308, 408, 80, 40, 6])
  }
}
```

In `modules/scene-map.js` put `kit.scene('map', W.space('map'))`. In `modules/scene-ridge.js` put
`kit.scene('ridge', W.space('ridge'))`. The second scene picks up at second 3 of the same action.
Every callback must produce the right picture even when seeking straight to the middle of a scene.

## What runs where

- `size` sets the source window in native pixels. `frame` is the composition's design size. A
  camera view is `[centerX, centerY, zoom]`. Each `cam` entry gives an absolute start, duration
  and destination. A fourth value of `{via:[x,y,zoom]}` takes a continuous path through that
  middle view. Use this to cut through a region both screens share. `'drift'` changes the easing.
- `parts(load, H, kit)` prepares images once. `H.crop(image,x,y,w,h)` retains the source position.
  Use `H.diff(current,prior,left,top,width,height)` to isolate the pixels that changed. `H.changes(after,before)` finds affected
  rectangles. `H.clean(image,boxes,fill)` clears old content. For a flat background sample a pixel
  with `H.at(image,x,y)` and pass its RGB channels as the last argument of `H.cut` after the bounds.
- `draw(ctx,t,parts,H)` paints inside the window in source coordinates. Use `H.ui.screen` for a
  full state and `H.ui.swap(ctx,t,[[0,null],[when,part]])` for a patch. Draw each pixel once.
  `H.ui.show(ctx,part,t,when,'panel',{until})` and `H.ui.hide(ctx,part,t,when,'panel')` follow
  the panel motion. `H.ui.shift` moves a patch by timed offsets. `H.ui.value` interpolates
  scalar or vector keys. Set `motion` entries on the film to match the app, with `ms` and `out`
  in milliseconds. Keep menus instantaneous unless the source shows a transition.
- `cursor.go` entries contain time, x, y and an action such as `point`, `click`, `double`,
  `down` or `up`. Set `cursor.show` to visible time intervals. Use `H.ui.drag(ctx,part,t,a,b,'x')`
  for a horizontal drag, `H.ui.pull(t,a,b)` for its displacement and `H.ui.stroke` to trace a line.
  `H.ui.hover` follows the pointer over a rectangle. For typing, place clean text crops on a
  cleared field with `H.ui.type(ctx,[[part,words]],t,when,{until})`. It returns the finish time.
- `above(ctx,t,parts,H)` draws over the window. `focus` uses timed rectangles and `null` to release
  a highlight. `labels` and `keys` each use rows of time, text and frame position. Clear a label
  with empty text. Keep overlay typography independent of the product's own zoom. `back` and `over`
  hold static markup. For the closing shot, animate those elements in `step(t,ground,H)` using
  `H.m(t,start,length)` as progress and `H.l` or `H.lr` to mix numbers or arrays.

## Substitute a silent recording

With a recording asset named `slope.mp4`, define a take in the same shared module before the
film definition. For example, `const trail = W.take('slope', 0, [[4, 6], 0.6, [9, 12.4]])` plays
two seconds, holds for 0.6 seconds and resumes at source second 9. Put `clips: [trail]` in the
film. Omit the full-screen picture and cursor while the recording supplies them.

A number at the start holds the first frame. A third number in a source interval sets the speed.
Keep the action and its response at normal speed. Limit retiming to idle stretches or lengthy
typing. The fourth argument of `W.take` can supply `box: [x,y,w,h]` and `until`. Use `trail.end`
for the finish and `trail.when(sourceSecond)` to align a label with the recording.

Time the score after the picture works. For beat-based timing, define `W.beat` in `shared.js`
and multiply beat counts by it to get seconds. During review, give the look at most 16 film times
per call, without a scene filter. Inspect presses, cut points and scene boundaries. Look for a
visible patch edge, a duplicate pointer, a stale patch, a blank frame, or text hidden by a label.

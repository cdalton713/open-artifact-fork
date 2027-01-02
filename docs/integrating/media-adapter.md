# Making media with your app's own models

[中文](media-adapter.zh-CN.md)

Artifacts can ask for speech from text (`speech`), a transcript of a recording (`transcript`), pictures from a
prompt (`image`), music (`music`), sound effects (`sfx`) and video clips (`video`). An agent app whose adapter is connected can answer those calls with its own models and its own
quota: pass `media` to `createHarness`, one entry per kind you make. The daemon keeps everything else. It applies the
person's choice of source and the hourly limits, moves the files, stores what you made in the artifact and writes the
usage record. Your `run` only makes what one call asks for.

A program that the daemon starts once per call is the other way to add a source; see
[media command sources](media.md). The request and the result have the same shape either way.

## Declare it

```js
import { createHarness } from '@openartifactsai/harness-kit';

const oa = await createHarness({
  harness: 'my-agent',
  wake,
  media: {
    image: {
      caps: { aspects: ['1:1', '16:9', '9:16'], maxCount: 2, transparent: true },
      run: async (request, { outDir, onProgress, signal }) => {
        const png = await myModel.draw(request.prompt, { aspect: request.aspect, signal });
        await writeFile(join(outDir, 'image-1.png'), png);
        return { files: [{ path: 'image-1.png' }], model: 'my-image-2' };
      },
    },
    // speech: { caps: { voices: [...], timestamps: true }, run },
    // transcript: { caps: { languages: ['en'], words: true }, run },
    // music: { caps: { instrumental: true, seconds: { min: 5, max: 120 } }, run },
    // sfx: { caps: { loop: true, seconds: { min: 0.5, max: 22 } }, run },
    // video: { caps: { aspects: ['16:9', '9:16'], resolutions: ['720p'], seconds: { min: 4, max: 8 }, firstFrame: true, audio: true }, run },
    // remote: false,   // you keep what you are given on this computer (default: you send it to a service)
  },
});
```

`hello` then declares `caps.media` (`{ image: {...} }`), and the daemon lists the feature `media.create`. Each kind's
`caps` say what it can do, as a command source's `describe` does: `speech` takes `voices`, `defaultVoice`,
`timestamps`, `formats`, `instructions`, `models`; `transcript` takes `languages`, `words`, `segments` (`false`: text only, no timings), `models`; `image` takes
`references`, `transparent`, `aspects`, `maxCount`, `models`; `music` takes `instrumental`, `seconds` (`{min, max}`),
`maxCount`, `models`; `sfx` takes `loop`, `seconds`, `maxCount`, `models`; `video` takes `aspects`, `resolutions`,
`seconds`, `firstFrame`, `references`, `maxReferences`, `audio`, `silent`, `models`. A request that must have something you do not offer is
refused before it reaches you. What a request only prefers is dropped.

## Who answers

For each call the daemon picks one source, in this order:

1. the source the person chose for this artifact (the AI models panel of its page);
2. your app, when one of your sessions owns the artifact and you make the kind: your own models and quota, at no
   extra cost to the person;
3. the person's source for the kind (Settings → Models, or `open-artifacts media use <kind> harness:<app>`);
4. none: the call answers `no_source`.

When the person wants a kind always from their source (**First** in Settings → Models, `models.json`
`media.prefer.<kind>: "source"`), 3 comes before 2. A page's and an editor's calls go the same way.

The daemon never uses your app for an artifact another app made unless the person chose it. That would spend your
quota on someone else's work. When the person chose your app and it is not connected, the call fails and says so;
no other source answers in its place.

Settings → Models lists your app as a source of the kinds you make (`harness:<name>`). When your app is not
connected it stays in the list, greyed, with the reason. `open-artifacts media list` shows it the same way, and
`open-artifacts doctor --harness <name>` says which kinds you answer.

## One call

`run(request, context)` gets the request as an artifact asked for it (`SpeechRequest`, `TranscriptRequest`,
`ImageRequest`, `MusicRequest`, `SfxRequest`, `VideoRequest` in `@openartifactsai/protocol`), with names in place of
files: a transcript's `audio` is `"audio"`, an image's or a video's `references` are `"reference-1"`, …, a video's
`firstFrame` is `"first-frame"`. The `context` has:

| Field | |
| --- | --- |
| `inputs` | `[{ name, mime, path }]`: the files the request names, readable at `path` |
| `outDir` | an empty folder for what you make |
| `options` | the request's options for your app (`options["harness:<name>"]` or `options["<name>"]`) |
| `artifactId`, `artifact` | the artifact and its title |
| `session`, `workspace` | the session that owns the artifact, only when it is one of yours |
| `onProgress(done, total?, note?)` | says how far you are; the page or agent sees it |
| `signal` | aborts when the call is cancelled or the connection drops: stop, and spend no more |

Resolve what a command source's `result` line carries: `files` (`[{ path, mime?, n?, words?, dur?, w?, h? }]`, each
`path` relative to `outDir` or absolute), `model`, and per kind `voice` and `failed` (speech: one clip per line, `n`
from 1), `text`, `language` and `segments` (transcript), `revisedPrompt` (image, video), `failed` (music and sound:
one file per clip, `n` from 1). A video is one file (MP4, WebM or MOV). The daemon reads the files, measures
them and stores each one in the artifact.

Throw an error whose `code` is one of `MEDIA_REFUSAL_CODES` to refuse for that reason:

| `code` | |
| --- | --- |
| `rate_limited` | your model or account is rate limited now |
| `unavailable` | your app cannot make it now |
| `not_granted` | your app's own rules do not let it make this |
| `session_expired` | your app's own sign-in or key was rejected |
| `unsupported` | you cannot do something the request requires |
| `invalid_request` | the request is not one you can read |

Any other throw is a failed call. The daemon waits up to 10 minutes, or 30 for video. The agent receives
`{task, pending: true}` for every accepted video request within 3 seconds, and for other kinds still running after
20 seconds. The result follows in a task message. Call `onProgress` periodically so a waiting page can show progress.

## Files: same computer or not

The kit moves files for you. Each `media.create` carries both ways of reaching them:

- `put.dir`, a folder of the daemon's for the call, and each input's `path`. An adapter on the daemon's computer reads
  the inputs there and writes straight into `put.dir` (`outDir` is that folder).
- `put.url` and each input's `url`, one-time addresses of the daemon (`/__media/<token>/<name>`). An adapter elsewhere
  `GET`s the inputs and `PUT`s each file it made to `<put.url>/<name>` (a plain file name, at most 64 MB, at most
  104 files). The kit fetches the inputs into a folder of its own and puts your files for you; `outDir` is then that
  folder. The addresses stop answering when the call ends.

## Over stdio

The `open-artifacts harness --stdio` bridge forwards `media.create` and the notification `media.cancel` only when your
`hello` caps declare `media` with at least one kind, and passes your `media.progress` notifications on. Without the kit,
the wire is as in the [Harness API](../spec/harness-api.md#mediacreate).

## Test it

```js
import { startFakeDaemon } from '@openartifactsai/harness-kit/testing';

const fake = await startFakeDaemon();
// … createHarness({ home: fake.home, autoStart: false, media })
const call = fake.media({ kind: 'image', request: { kind: 'image', prompt: 'A red kite' } });
await call.result;      // your answer, each file's path as handed over
call.files();           // the files in the call's folder
call.progress;          // your media.progress notifications
call.cancel();          // sends media.cancel
```

`fake.media(params, { files: 'url' })` hands no folder and no input paths, only addresses, as for an adapter on
another computer. `examples/harness-node/media.mjs` makes pictures with an OpenAI-compatible Images endpoint, and its
test runs both ways.

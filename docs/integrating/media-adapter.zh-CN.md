# 用你应用自己的模型生成媒体

[English](media-adapter.md)

作品可以请求这几类媒体：把文字念成语音（`speech`）、把录音转成文字稿（`transcript`）、按提示词生成图片（`image`）、
配乐（`music`）、音效（`sfx`）和视频片段（`video`）。适配器已连接的
智能体应用，可以用它自己的模型和额度来完成这些调用：给 `createHarness` 传 `media`，你能做哪类就写哪一项。其余都由守护进程负责：
按用户选的来源和每小时上限执行，搬运文件，把做好的文件存进作品，写用量记录。你的 `run` 只管做出这一次调用要的东西。

另一种来源是守护进程每次调用都启动一次的程序，见[媒体命令来源](media.zh-CN.md)。两种方式的请求和结果形状相同。

## 声明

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
    // remote: false,   // 收到的东西只留在这台电脑上（默认：会发给某个服务）
  },
});
```

这样 `hello` 会声明 `caps.media`（`{ image: {...} }`），守护进程会列出特性 `media.create`。每类的 `caps` 说明它能做什么，和命令
来源的 `describe` 一样：`speech` 可写 `voices`、`defaultVoice`、`timestamps`、`formats`、`instructions`、`models`；`transcript`
可写 `languages`、`words`、`segments`（`false`：只有文字，没有时间）、`models`；`image` 可写 `references`、`transparent`、`aspects`、`maxCount`、`models`；`music` 可写 `instrumental`、`seconds`（`{min, max}`）、
`maxCount`、`models`；`sfx` 可写 `loop`、`seconds`、`maxCount`、`models`；`video` 可写 `aspects`、`resolutions`、`seconds`、
`firstFrame`、`references`、`maxReferences`、`audio`、`silent`、`models`。请求里
必须满足、而你不支持的要求，在到你这里之前就被拒绝；请求里只是"最好有"的要求会被去掉。

## 谁来回答

每次调用，守护进程按这个顺序选一个来源：

1. 用户给这个作品选的来源（作品页面的 AI 模型面板）；
2. 作品由你的会话创建、且你能做这一类时，由你的应用回答：用你自己的模型和额度，不另外花用户的钱；
3. 用户给这一类选的来源（设置 → 模型，或 `open-artifacts media use <kind> harness:<app>`）；
4. 都没有：调用返回 `no_source`。

用户让某一类总是用自己的来源时（设置 → 模型里的**优先用**，`models.json` 的 `media.prefer.<kind>: "source"`），3 排在 2 前面。
页面和编辑器的调用也按同样的顺序。

别的应用做的作品，除非用户选了你，否则守护进程不会用你的应用——那等于花你的额度做别人的活。用户选了你的应用而它没连上时，调用
失败并说明原因，不会换别的来源顶替。

设置 → 模型会把你的应用列为你能做的那几类的来源（`harness:<name>`）。应用没连上时它仍在列表里，显示为灰色，并写明原因。
`open-artifacts media list` 也这样列出；`open-artifacts doctor --harness <name>` 会说明你回答哪几类。

## 一次调用

`run(request, context)` 拿到的请求就是作品发出的请求（`@openartifactsai/protocol` 里的 `SpeechRequest`、`TranscriptRequest`、
`ImageRequest`、`MusicRequest`、`SfxRequest`、`VideoRequest`），只是文件换成了名字：文字稿的 `audio` 是 `"audio"`，图片或视频的
`references` 是 `"reference-1"`……，视频的 `firstFrame` 是 `"first-frame"`。`context` 包括：

| 字段 | |
| --- | --- |
| `inputs` | `[{ name, mime, path }]`：请求提到的文件，可在 `path` 读取 |
| `outDir` | 一个空文件夹，放你做出的文件 |
| `options` | 请求里给你的应用的选项（`options["harness:<name>"]` 或 `options["<name>"]`） |
| `artifactId`、`artifact` | 作品和它的标题 |
| `session`、`workspace` | 作品所属的会话，只在它是你的会话时给 |
| `onProgress(done, total?, note?)` | 报告进度；页面或智能体能看到 |
| `signal` | 调用被取消或连接断开时中止：停下，不要再花额度 |

返回值和命令来源 `result` 那一行一样：`files`（`[{ path, mime?, n?, words?, dur?, w?, h? }]`，`path` 相对 `outDir` 或是绝对路径）、
`model`，以及各类自己的字段：语音的 `voice` 和 `failed`（每行一个片段，`n` 从 1 起）、文字稿的 `text`、`language`、`segments`、
图片和视频的 `revisedPrompt`、配乐和音效的 `failed`（每段一个文件，`n` 从 1 起）。视频是一个文件（MP4、WebM 或 MOV）。守护进程读取这些文件、测量它们，并逐个存进作品。

要拒绝，抛出 `code` 属于 `MEDIA_REFUSAL_CODES` 的错误：

| `code` | |
| --- | --- |
| `rate_limited` | 你的模型或账号此刻被限流 |
| `unavailable` | 你的应用现在做不了 |
| `not_granted` | 你的应用自己的规则不允许做这个 |
| `session_expired` | 你的应用自己的登录或 key 被拒 |
| `unsupported` | 请求必须满足的某项你做不到 |
| `invalid_request` | 这个请求你读不懂 |

其他错误都算调用失败。守护进程最多等 10 分钟，视频 30 分钟。视频请求通过检查后，智能体在 3 秒内收到 `{task, pending: true}`。
其他种类超过 20 秒还在运行时也会返回任务。结果随后通过任务消息送达。生成期间定期调用 `onProgress`，让等待的页面能显示进度。

## 文件：同一台电脑或不同电脑

文件由工具包替你搬。每个 `media.create` 都同时带两种取用方式：

- `put.dir`：守护进程为这次调用准备的文件夹，以及每个输入的 `path`。和守护进程在同一台电脑上的适配器直接从那里读输入，把文件写进
  `put.dir`（`outDir` 就是它）。
- `put.url` 和每个输入的 `url`：守护进程的一次性地址（`/__media/<token>/<name>`）。在别的电脑上的适配器用 `GET` 取输入，把做出的
  每个文件 `PUT` 到 `<put.url>/<name>`（只能是普通文件名，单个最多 64 MB，最多 104 个）。工具包会把输入取到自己的文件夹，再替你
  上传；这时 `outDir` 是那个文件夹。调用结束后这些地址就失效。

## 经由 stdio

`open-artifacts harness --stdio` 桥只在 `hello` 的 caps 声明了至少一类 `media` 时，才转发 `media.create` 和通知 `media.cancel`，
并把你的 `media.progress` 通知传给守护进程。不用工具包时，线上格式见 [Harness API](../spec/harness-api.zh-CN.md#mediacreate)。

## 测试

```js
import { startFakeDaemon } from '@openartifactsai/harness-kit/testing';

const fake = await startFakeDaemon();
// … createHarness({ home: fake.home, autoStart: false, media })
const call = fake.media({ kind: 'image', request: { kind: 'image', prompt: 'A red kite' } });
await call.result;      // 你的回答，每个文件的路径是交过来时的样子
call.files();           // 这次调用文件夹里的文件
call.progress;          // 你发的 media.progress 通知
call.cancel();          // 发送 media.cancel
```

`fake.media(params, { files: 'url' })` 不给文件夹也不给输入路径，只给地址，模拟适配器在另一台电脑上。
`examples/harness-node/media.mjs` 用兼容 OpenAI 的 Images 接口生成图片，它的测试两种方式都跑。

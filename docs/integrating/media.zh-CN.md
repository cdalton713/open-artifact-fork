# 编写媒体来源程序

[English](media.md)

有些作品要用到 Open Artifacts 自己做不出来的媒体：由文字生成的语音（`speech`）、录音的转写（`transcript`）、由提示词生成的
图片（`image`）、配乐（`music`）、音效（`sfx`）和视频片段（`video`）。每一种由谁来做，由用户决定，agent 决定不了：这就是**媒体来源**（见[设置](../settings.zh-CN.md#媒体声音图片和视频)）。
一个来源就是一个程序，daemon 每个请求启动它一次：它从标准输入读请求，在标准输出上一行一个 JSON 作答。读完这一页，你可以用
任何语言写一个：包一层本机上的模型、接你们公司的语音服务，或者接内置来源不认识的厂商。

你的程序只做一个请求，做完就退出。其余的都在 daemon 那边：由哪个来源回答、用户定的限额、文件（daemon 自己测量，再存进
作品）和用量记录。

## 一次调用怎么走

1. agent 调用 `Artifact {action: "call", url, name: "media", args: {kind: "speech", lines: [{text: "Hello"}]}}`。
   不带 `kind` 时可以只查来源。实际调用六种能力中的任何一种都需要 `modify` 权限，转写也一样。
2. daemon 先取给这个作品选的来源，再取创建作品的智能体应用（它能做这一种时，见[用你应用自己的模型生成媒体](media-adapter.zh-CN.md#谁来回答)），
   再取 `models.json` 为这一种指定的来源（`media.default.speech`）；`media.prefer.speech: "source"` 把这个来源排到应用前面。
   都没有的话返回 `no_source`，`fix` 里写着用户去哪里设置。
3. 它问来源能做什么（`describe`，回答保留 10 分钟）。请求要求了来源做不到、又非要不可的东西，什么都不运行，直接以
   `unsupported` 拒绝；请求只是「最好有」的，就去掉再发。
4. 它先检查输入文件，通过后才占用每小时的调用额度。每个作品每种媒体每小时默认 30 次，配乐 10 次，视频 4 次。每种最多同时运行 2 个请求，另有 4 个可以排队。用户用自己密钥的来源还有每日限额，所有作品合计，默认是每小时的十倍。
5. 它运行 `<程序> [参数] run`，请求从标准输入给，另给一个空文件夹放文件。
6. 它从那个文件夹读出文件，自己测量（音频的秒数、图片的像素），每个文件经类型自己的 `upload` 动作存为作品的一个上传
   （`/_blob/<id>`），调用里的 `upload` 对象并进那个动作的参数（设计系统要的 `{group: "<分组>"}`）。没有 `upload`
   动作的类型，文件放进作品文件夹的 `media/` 下；类型的上传拒收的文件也放在那里，回答的 `note` 说明原因。
7. 每次调用写一条用量记录。视频请求一通过检查就向 agent 返回 `{task, pending: true}`，最迟等 3 秒。其他种类超过 20 秒还在运行时也会返回任务。
   结果通过 `[Artifact task finished]` 消息送到 agent。

配乐和音效按生成的秒数计，视频按秒数和画面的像素计。

## 内置来源：providers 包

`@openartifactsai/media-providers` 和你写的程序一样是命令来源，只是对接 Open Artifacts 认识的厂商。来源写 `provider`（而不是
`command`）时运行的就是它：

| `provider` | 种类 | 说明 |
| --- | --- | --- |
| `openai` | 语音、转写、图片 | OpenAI 的 API，或者在 `baseUrl` 提供同样 API 的任何服务 |
| `elevenlabs` | 语音、转写、配乐、音效 | 语音带每个词的时间；配乐（付费套餐才有）、可无缝循环的音效 |
| `gemini` | 图片、配乐、视频 | Google Gemini；配乐用 Lyria，视频用 Gemini Omni Flash（可以参照一张参考图，总是带声音） |
| `ark` | 视频 | 火山方舟上的 Seedance（`ARK_API_KEY`）：可以从你给的图片开始，可以带声音也可以不带 |
| `speech-sdk` | 语音 | 经 Speech SDK 库接更多语音厂商（Cartesia、Deepgram、Hume、MiniMax 等）：模型写成 `<厂商>/<模型>`，比如 `cartesia/sonic-2`。第一次用时用 npm 把库装进 `~/.cache/open-artifacts/media/speech-sdk/<版本>`；Motion 以前的配音工具留在 `~/.cache/open-artifacts/tts/<版本>` 的那份原地使用 |

生成 Gemini 视频时，服务商组件在创建、轮询和取消[任务](https://ai.google.dev/gemini-api/docs/background-execution)时
发送 `Api-Revision: 2026-05-20`，从 [REST 响应的 `steps`](https://ai.google.dev/gemini-api/docs/omni#rest-response-schema)
读取视频。下载文件时不带这个版本头。

daemon 按下面的顺序找这个包，用找到的第一个：

1. `OPEN_ARTIFACTS_MEDIA_PROVIDERS`：另一份副本（它的文件夹，或者它的 `media.mjs`），给测试或开发者用；
2. 运行时旁边：Open Artifacts Desktop 的运行时带着它，位置是 `<运行时>/media-providers/media.mjs`；
3. 这份检出（开发时）：`dist/media-providers/`（`npm run build`，或 `npm run build -- --only media`），没有就用包的源码；
4. 缓存 `~/.cache/open-artifacts/media/<版本>/`（遵从 `$XDG_CACHE_HOME`）。命令行安装的 Open Artifacts 在第一次运行
   provider 来源时，从 npm registry 下载和运行时同版本的包，并用 registry 给的 sha512 校验；`open-artifacts media install`
   现在就下载。用过它的人[更新运行时](runtime.zh-CN.md#更新会下载什么)时，新版本的包也会下载到这里。

连不上 npm registry 的电脑，照样可以用自己的程序做来源（`command`）。

除了 `describe` 和 `run`，这个包还回答 `providers`：它认识的厂商，以及各自的种类、密钥变量、地址、模型和声音，设置页
用它来列出可选的厂商。你自己的程序不需要它。

## 两个命令

```text
<程序> [参数] describe   标准输入：{"v": 1, "config": {...}}   → 标准输出：一份描述
<程序> [参数] run        标准输入：一个请求                    → 标准输出：一行一个 JSON
```

daemon 运行来源的 `command`（一个列表：程序和它的参数），在末尾加上 `describe` 或 `run`。

### `describe`

标准输入是 `{"v": 1, "config": {...}}`。`config` 是 `models.json` 里这个来源的设置，不含密钥：`provider?`、`baseUrl?`、
`speech?`、`transcript?`、`image?`、`music?`、`sfx?`、`video?`（各是 `{model?, models?: {draft?, standard?, high?}, voice?, …}`）和 `options?`（你的程序
要读的其他东西）。回答一个 JSON 对象：

| 字段 | 含义 |
| --- | --- |
| `kinds` | 它做的种类：`speech`、`transcript`、`image`、`music`、`sfx`、`video`（只用用户也给这个来源勾上的那些） |
| `label` | 列表里显示的名字，比如 `Whisper on this computer`（最多 80 个字符；用户设了 `label` 就用用户的） |
| `remote?` | 它会把拿到的内容发到这台电脑之外时写 `true`。你自己的程序，没说 `true` 就当它不出这台电脑 |
| `speech?` | `{voices?: [{id, name?, languages?, traits?}], defaultVoice?, timestamps?, formats?: ["wav", "mp3"], instructions?, models?}` |
| `transcript?` | `{words?, segments?, languages?, models?}`：给出每个词的时间时写 `words`；只给文字、没有任何时间时写 `segments: false` |
| `image?` | `{references?, transparent?, aspects?, maxCount?, models?}`：不写 `maxCount` 就是 1 |
| `music?` | `{instrumental?, seconds?: {min, max}, maxCount?, models?}`：能保证没有人声时写 `instrumental` |
| `sfx?` | `{loop?, seconds?: {min, max}, maxCount?, models?}`：能做无缝循环时写 `loop` |
| `video?` | `{aspects?, resolutions?, seconds?: {min, max}, firstFrame?, references?, maxReferences?, audio?, silent?, models?}`：`resolutions` 比如 `["720p", "1080p"]`；能从给的图片开始时写 `firstFrame`；会出声音时写 `audio`，能不带声音时写 `silent` |

`describe` 运行时带着密钥，所以能列出这个账户的声音。它有 30 秒。

agent 对你的来源的了解全来自这份描述。daemon 把一个类型的说明交给 agent 时（新建作品、接手作品、读一个类型），会在前面加一小节，
每一种一行：

```text
# What you can generate into this artifact
Artifact {action: "call", url, name: "media", args} with args one of {kind: "image", prompt, aspect?, count?, references?} · {kind: "speech", lines: [{text}], voice?}; the files come back as the artifact's uploads.
- image: <your label>. Up to 4 a call; 1:1, 16:9, 9:16; takes reference pictures; transparent background.
- speech: <your label>. Voice "Rachel" unless you name another (12 more); word timings.
- transcript: not set up. The person can add a source in Settings → Models.
```

第二行按这一节的顺序，给出每一种已设置且能用的调用写法。第三行（有的话）让 agent 先用它所在应用自带的工具；应用档案写明它的 agent
自己做某一种（`agentMedia`）时，这一种的那行把你的来源写成后备，做应用自带工具做不到的，除非用户让这一种总是用你的来源。同一个回答里还有一个 `media` 字段，不带 `kind` 调用 `media` 也回答同样的内容：每一种的来源名、`label` 和它能做什么（描述里和该种类同名的部分），没有来源时是 `null`，另有 `setup`。所以 `label` 要写得人和 agent 都看得懂，描述里
只写你的程序真能做到的：agent 照着它来安排。`config` 里的东西一样都不会给 agent：没有密钥，没有地址，也没有选项。

- 那一行的文字来自你的描述：`defaultVoice` 和 `voices` 的个数（agent 不指定时用哪个声音），`timestamps`（词时间），
  `instructions`（能接受朗读风格）；转写看 `words`、`segments` 和 `languages`（`segments: false` 写成 "text only, no timings"）；图片看 `maxCount`、`aspects`、`references` 和 `transparent`；
  配乐和音效看 `maxCount`、`seconds`、`instrumental` 和 `loop`；视频看 `seconds`、`aspects`、`resolutions`、`firstFrame`、
  `references`、`audio` 和 `silent`，那一行还会写明要几分钟。
- 准备说明时，daemon 并行查询各个来源，每个来源只问一次，总共最多等 3 秒。响应慢的来源先列出名称，
  描述到了留给下一次回答用。若来源返回的 `kinds` 不含某个已配置的种类，该种类会显示为不可用。
  `describe` 里不要生成任何东西。
- 声音太多时，`media` 里只列一部分，并用 `note` 说明来源还有更多。

daemon 拿这份描述做两件事：

- **拒绝**（`unsupported`，什么都不运行）：`timestamps: "require"` 而 `speech.timestamps` 不是 `true`；带 `references` 而
  `image.references` 不是 `true`；`background: "transparent"` 而 `image.transparent` 不是 `true`；`count` 超过 `image.maxCount`；
  `instrumental: true` 而 `music.instrumental` 不是 `true`；`loop: true` 而 `sfx.loop` 不是 `true`；配乐或音效的 `count` 超过它的
  `maxCount`；视频带 `firstFrame` 而 `video.firstFrame` 不是 `true`，带 `references` 而 `video.references` 不是 `true` 或者超过
  `video.maxReferences`（不写就是 1），`audio: true` 而 `video.audio` 不是 `true`。
- **去掉**，其余照发：没有词时间时的 `timestamps: "prefer"`（变成 `none`）；`speech.formats` 里没有的 `format`；
  `speech.instructions` 为 `false` 时的 `instructions`；没有 `transcript.words` 时的 `granularity: "word"`（变成 `segment`）；
  `image.aspects` 里没有的 `aspect`；`video.silent` 不是 `true` 时视频的 `audio: false`。`video.aspects` 里没有的视频 `aspect`
  换成它有的、最接近的那个。超出 `seconds` 的长度照原样发：你尽量做最接近的。

### `run`

标准输入是一个请求：

```json
{"v": 1, "kind": "speech", "request": {"kind": "speech", "lines": [{"text": "Hello"}]}, "options": {}, "inputs": [], "outDir": "/tmp/open-artifacts-media-Ab12/", "config": {"speech": {"voice": "calm"}}}
```

| 字段 | 含义 |
| --- | --- |
| `v` | `1` |
| `kind` | `speech`、`transcript`、`image`、`music`、`sfx` 或 `video` |
| `request` | agent 发来的请求，去掉了 `options` 和 daemon 去掉的部分；里面提到的文件换成了输入名（`audio: "audio"`、`references: ["reference-1", …]`、视频的 `firstFrame: "first-frame"`） |
| `options` | 请求里给这个来源的那一组：`options` 按来源在 `models.json` 里的名字或它的 provider 名分组，每个来源只拿到自己那组（没有就是 `{}`） |
| `inputs` | `[{name, path, mime}]`：要转写的录音（`audio`）、参考图（`reference-1` …）、视频开头的那张图（`first-frame`），都是可以直接读的绝对路径 |
| `outDir` | 放你生成的文件的空文件夹，也是工作文件夹 |
| `config` | 来源的设置，和 `describe` 里的一样 |

各种请求：

| 种类 | 字段 | 一次调用的上限 |
| --- | --- | --- |
| `speech` | `lines: [{text, say?}]`（`say`：代替 `text` 发给声音的文字，比如把数字写成读法）、`voice?`、`instructions?`（怎么读，不是读什么）、`language?`（BCP 47）、`format?`（`wav`、`mp3`）、`timestamps?`（`require`、`prefer`、`none`） | 100 行，每行 3,000 个字符，合计 12,000 |
| `transcript` | `audio`、`language?`、`granularity?`（`segment`、`word`）、`hints?`（录音里会出现的人名、术语，按应有的写法） | 录音 25 MB，100 条 `hints` |
| `image` | `prompt`、`aspect?`（`16:9`）、`size?: {w, h}`、`count?`、`references?`、`background?`（`opaque`、`transparent`）、`quality?`（`draft`、`standard`、`high`） | 提示词 8,000 个字符，4 张图，4 张参考图、每张 20 MB |
| `music` | `prompt`、`seconds?`、`instrumental?`、`count?` | 提示词 4,000 个字符，600 秒，4 段 |
| `sfx` | `prompt`、`seconds?`、`loop?`、`count?` | 提示词 4,000 个字符，30 秒，4 段 |
| `video` | `prompt`、`seconds?`、`aspect?`、`size?: {w, h}`、`firstFrame?`、`references?`、`audio?`、`quality?` | 提示词 4,000 个字符，60 秒，4 张参考图、每张 20 MB |

`quality` 在用户给这个来源设的模型里挑：`config.image.models.draft`、`.standard` 或 `.high`，`standard` 没设时用
`config.image.model`（视频同样看 `config.video.models`）。请求没给 `voice` 时，用用户选的（`config.speech.voice`），也没有就用你的默认声音。

在标准输出上一行一个 JSON 作答：

```text
{"progress": {"done": 1, "total": 2}}
{"progress": {"done": 2, "total": 2}}
{"result": {"files": [{"path": "line-1.wav", "n": 1}, {"path": "line-2.wav", "n": 2}], "model": "my-voice-1", "voice": "calm"}}
```

或者 `{"error": {"code": "rate_limited", "message": "…"}}`。进度行（`{done, total?, note?}`）可有可无。不是 JSON 的行会跳过，
第一个 `result` 或 `error` 行就是回答，之后的内容不再读。

结果：

| 字段 | 含义 |
| --- | --- |
| `files` | 语音、图片、配乐、音效和视频：`[{path, mime?, n?, words?, dur?, w?, h?}]`，你写在 `outDir` 里的每个文件（`path` 相对于它）。语音：一行一个文件，`n` 是从 1 起的行号，`words: [{text, start, end}]` 是在这段音频里的秒数。配乐和音效：一段一个文件，`n` 从 1 起。视频：一个文件，MP4（或 WebM、MOV） |
| `model?` | 回答的模型；用量记录原样显示 |
| `voice?` | 语音：用的声音 |
| `failed?` | 语音、配乐、音效：`[{n, code, message}]`，失败的行或段；其他的照样保留 |
| `text`、`language?`、`segments?` | 转写：`segments: [{start, end, text, words?}]`；没有 segments 时，daemon 用 `text` 做一段 |
| `revisedPrompt?` | 图片、视频：你的模型改写后的提示词 |

- 如果 MP3 的 Xing 或 Info 头里有可识别的编码器标签，计算时长时会扣除编码器延迟和末尾填充。时长按 0.01 秒向上取整。
- 每个文件 daemon 都自己测量：WAV、MP3 的秒数，PNG、JPEG、GIF、WebP 的像素，MP4、MOV 的尺寸、秒数和有没有音轨（读它的
  `moov` 盒子，不用解码器）。你给的 `dur`、`w`、`h` 只在它量不出时才用。
  能识别文件头时，实际格式优先于扩展名和 `mime`。例如，工具把 PNG 存成 `.jpg`，作品收到的文件扩展名仍是 `.png`，类型为 `image/png`。
- 以下情况调用以 `upstream_error` 失败：文件在 `outDir` 外面、没写出来、是空的，或者不是音频（语音、配乐、音效）、不是图片（图片）、不是视频（视频）；
  语音、配乐或音效结果一段音频都没有，图片结果一张图都没有，或视频结果一段视频都没有。
- 视频要几分钟。隔一会儿输出一行进度（`{"progress": {"done": 0, "note": "queued"}}`）：等着这个调用的页面每收到一行就重新
  计时。轮询厂商的任务时自己定一个早于运行上限的截止时间；收到 `SIGTERM` 时，厂商的任务能取消就取消，然后退出。
- 错误的 `code` 是媒体错误码时原样传下去（`rate_limited`、服务拒绝了密钥时的 `session_expired`、`invalid_request`、
  `unsupported`、`upstream_error` 等），别的一律变成 `upstream_error`。`message`（最多 1,000 个字符）和可选的 `fix` 会去掉
  密钥后交给 agent。
- 退出码不看：程序结束时没输出 `result` 或 `error` 行，就以 `upstream_error` 失败。providers 包有结果时退出码 0，出错时 1；
  你也照这样做。

## 它在什么环境里运行

- **不经过 shell。** 程序和参数按 `command` 列的原样运行。`command` 第一个词是 `node` 时，用运行 Open Artifacts 的那个
  Node.js，所以 `PATH` 上不需要有 Node。`~`，以及以 `~/` 开头的程序或参数，指你的主目录；别的都不展开（没有 `$VAR`，也没有 `*`）。
- **一个自己的空文件夹** `outDir`，也是它的工作文件夹。daemon 读完文件后把它删掉。
- **很少的环境变量**：主目录、用户名、`PATH`、语言区域（`LANG`、`LC_*`）、`TZ`、临时目录和 `XDG_*` 目录、Windows 的系统
  变量、代理和证书（`HTTPS_PROXY`、`NO_PROXY`、`NODE_EXTRA_CA_CERTS`、`SSL_CERT_FILE` 等）、npm registry，以及
  `NO_COLOR=1`。daemon 的其他环境变量一概不给：程序要的设置写在 `models.json` 里这个来源的 `options` 里，以
  `config.options` 交给它。
- **密钥**在来源有密钥时放在 `OPEN_ARTIFACTS_MEDIA_KEY` 里，从不放在参数或标准输入里。它就是来源的 `apiKey`：原样写的，或者
  `${ENV_VAR}`，在来源运行时从 daemon 的环境里读。不要把它打印出来；daemon 记日志和往外传时也会把它去掉。
- **自己的进程组。** 超时（或取消）时结束整个进程组：先 `SIGTERM`，2 秒后 `SIGKILL`（Windows 上结束整棵进程树）。程序自己
  退出时，它留在进程组里还在跑的东西也一并结束。
- **时间上限**是来源的 `timeoutMs`（1,000 到 1,800,000），不写就是 10 分钟，视频以外的种类也从不超过 10 分钟；视频一次最长
  30 分钟（连接器里的工具，每次调用另有上限：见[多久](#连接器里的工具)）。`describe` 30 秒，测试 2 分钟（设置页测试视频来源只运行 `describe`）。
- **标准错误**进 daemon 的日志，去掉密钥（只留最后 64 KB），agent 看不到。标准输出最多 16 MB。

## 最小的例子

一个用 Node 写的语音来源，把每一行「读」成一段静音，一行一个 WAV：

```js
#!/usr/bin/env node
// silent-voice.mjs: a speech source that "says" each line as half a second of silence and more, one WAV a line.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const verb = process.argv[2];
const say = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

let text = '';
for await (const chunk of process.stdin) text += chunk;
const input = text.trim() ? JSON.parse(text) : {};

/** `seconds` of silence: a 16 kHz, mono, 16-bit WAV. */
function silence(seconds) {
  const rate = 16000;
  const data = Math.round(seconds * rate) * 2;
  const wav = Buffer.alloc(44 + data);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + data, 4);
  wav.write('WAVEfmt ', 8, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // one channel
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(data, 40);
  return wav;
}

if (verb === 'describe') {
  say({
    kinds: ['speech'],
    label: 'Silent voice',
    remote: false,
    speech: { voices: [{ id: 'quiet', name: 'Quiet' }], defaultVoice: 'quiet', formats: ['wav'], timestamps: false },
  });
} else if (verb === 'run') {
  const { kind, request, outDir } = input;
  if (kind !== 'speech') {
    say({ error: { code: 'unsupported', message: `Silent voice makes speech only, not ${kind}.` } });
    process.exitCode = 1;
  } else {
    const files = request.lines.map((line, i) => {
      const name = `line-${i + 1}.wav`;
      writeFileSync(join(outDir, name), silence(0.5 + (line.say ?? line.text).length * 0.05));
      say({ progress: { done: i + 1, total: request.lines.length } });
      return { path: name, mime: 'audio/wav', n: i + 1 };
    });
    say({ result: { files, model: 'silence-1', voice: request.voice ?? 'quiet' } });
  }
} else {
  process.stderr.write('usage: silent-voice.mjs describe | run\n');
  process.exitCode = 2;
}
```

先按 daemon 的方式手动跑一下：

```bash
echo '{"v":1,"config":{}}' | node silent-voice.mjs describe
mkdir -p out
echo '{"v":1,"kind":"speech","request":{"kind":"speech","lines":[{"text":"Hello"}]},"options":{},"inputs":[],"outDir":"'"$PWD/out"'","config":{}}' | node silent-voice.mjs run
```

用 `process.exitCode`，不要用 `process.exit()`：macOS 上写管道是异步的，`process.exit()` 可能把最后一行截掉。

## 加上它

```bash
open-artifacts media add mine --kinds speech -- node /path/to/silent-voice.mjs
open-artifacts media test mine --out ~/silent.wav
```

`--` 后面的都是命令。某一种的第一个来源自动成为这一种的来源；否则加 `--default`，或者运行
`open-artifacts media use speech mine`。它在 `models.json` 里是这样：

```json
{"media": {"sources": {"mine": {"command": ["node", "/path/to/silent-voice.mjs"], "kinds": ["speech"]}}, "default": {"speech": "mine"}}}
```

要给它密钥，用 `--key-env NAME`（存成 `${NAME}`）或 `--key-stdin`，不要写在命令行上。首页的设置 → 模型里，**添加来源**
也可以选你自己的程序。

之后 agent 调用 `Artifact {action: "call", url, name: "media", args: {kind: "speech", lines: [{text: "Hello"}]}}`，得到
`{clips: [{n: 1, ref: "/_blob/<id>", mime: "audio/wav", dur: 0.75, bytes: 24044}], model: "silence-1", voice: "quiet"}`，
用量记录记 5 个字符、0.75 秒。

添加、修改和测试来源都由用户来做：在 agent 会话里，`open-artifacts media`（`list` 除外）和 daemon 的接口都会拒绝。
`open-artifacts doctor` 有一项 `media`，说明每一种由谁来做；它只读文件，什么都不运行。

智能体应用也可以通过它的适配器、用它自己的模型做来源，见[用你应用自己的模型生成媒体](media-adapter.zh-CN.md)。

## 连接器里的工具

来源也可以是你已有的某个 MCP 服务器的一个工具：`connectors.json` 里的连接器（见[连接器](connectors.zh-CN.md)），或者智能体应用以
`host:<名字>` 借出的服务器。不运行你的程序，而是由一份**对应方式**说明请求怎样变成工具的参数、文件从哪里拿回来。它只是数据，从不是代码。

```json
{"media": {"sources": {"studio": {
  "tool": {"server": "studio", "name": "say"},
  "kinds": ["speech"],
  "map": {"speech": {
    "args": {"text": "{text}", "voice_id": "{voice}", "model_id": "{model}", "output_directory": "{outDir}"},
    "result": {"from": ["content", "dir"]},
    "caps": {"formats": ["mp3"]},
    "voices": {"tool": "search_voices", "items": ["structuredContent.result[*]", "json[*]"], "id": "id", "name": "name"}
  }}
}}}}
```

命令行里是 `open-artifacts media add studio --server studio --tool say --kinds speech --map-file map.json`，`map.json` 里放 `map`
对象；`open-artifacts media tools` 列出连接器的工具。在设置 → 模型里，**添加来源** → **连接器里的工具**也会列出来。

**现成的对应方式。** `preset` 指一份随版本发布的对应方式，照着官方服务器自己的源码写成；同时写的 `map` 按种类盖在它上面（`args`、
`result` 和 `caps` 逐字段覆盖；`voices`、`perCall` 和 `wait` 整个替换）。命令行或设置页添加来源时，同名的工具自动用上它。

| `preset` | 工具 | 种类 | 核对的出处 |
| --- | --- | --- | --- |
| `elevenlabs-speech` | `text_to_speech`（声音：`search_voices`） | speech | github.com/elevenlabs/elevenlabs-mcp，`elevenlabs_mcp/server.py`（0.12.2） |
| `minimax-speech` | `text_to_audio` | speech | github.com/MiniMax-AI/MiniMax-MCP，`minimax_mcp/server.py` |
| `minimax-image` | `text_to_image` | image | github.com/MiniMax-AI/MiniMax-MCP，`minimax_mcp/server.py` |
| `elevenlabs-sfx` | `text_to_sound_effects`（0.5–5 秒，可循环，一次一段） | sfx | github.com/elevenlabs/elevenlabs-mcp，`elevenlabs_mcp/server.py`（0.12.2） |
| `elevenlabs-music` | `compose_music`（3–600 秒，可纯器乐，一次一段） | music | github.com/elevenlabs/elevenlabs-mcp，`elevenlabs_mcp/server.py`（0.12.2） |
| `minimax-video` | `generate_video` 加 `async_mode`，再问 `query_video_generation`（6 或 10 秒，可给首帧） | video | github.com/MiniMax-AI/MiniMax-MCP，`minimax_mcp/server.py` |

现成的对应方式必须是给同名工具的，来源做的每一种都要有对应：否则保存时就被拒绝；`models.json` 里硬写了的话，这个来源显示为灰色并写明原因。

**`args`** 是按种类填写的 JSON 对象。没有现成对应方式时必须写这个字段。工具没有参数时，写 `"args": {}`。
正好是 `"{名字}"` 的字符串原样取请求里的值（数字还是数字）。`"… {名字} …"` 把它放进文字；
请求里没有这个值时，这个参数就不传，用工具自己的默认值。`{"$from": "quality", "map": {"draft": "1K"}, "default": "2K"}` 查表取值；
`{"$from": "seconds", "nearest": [6, 10]}` 取工具接受的数里最接近的那个（一样近取小的）。请求的 options 从不放进去。能用的名字：

| 名字 | 是什么 |
| --- | --- |
| `text`、`line`、`n` | 语音，每句一次：要读的话（句子的 `say`，没有就是 `text`）、句子原文、句子序号。 |
| `voice`、`format`、`instructions`、`language` | 请求里的，或者来源保存的 `voice`。 |
| `prompt`、`count`、`aspect`、`quality`、`size.w`、`size.h`、`background` | 图片请求里的。 |
| `model` | 来源给这一种设的模型（请求 `quality` 对应的 `models` 档位，没有就是 `model`）。 |
| `outDir` | daemon 为这次调用建的文件夹（语音每句一个）：只从这里读文件。 |
| `seconds`、`ms`、`instrumental`、`loop`、`audio` | 配乐：`prompt`、`seconds`、`instrumental`、`count`。音效：`prompt`、`seconds`、`loop`、`count`。视频：`prompt`、`seconds`、`aspect`、`size.w`、`size.h`、`quality`，以及 `audio`，即要不要声音（`true` 或 `false`）；视频没有 `count`。对应方式给了 `caps.seconds` 这个范围时，`seconds` 先收进范围里；`ms` 是同一个长度的毫秒数。写了 `perCall` 时，`count` 是这一次调用要的段数，`n` 是其中第一段的序号。 |
| `task` | 只用在 `wait.args` 里：第一次回答给出的任务 id。 |
| `audio`、`references`、`reference`、`firstFrame` | 转写的录音、图片或视频的参考图、视频的首帧：放在这次调用自己文件夹里的副本，从不是作品里的文件。 |
| 其他 | 来源里这一种的设置（`speech: {"speed": 1.1}` 就是 `{speed}`）。 |

**文件从哪里来**（`result.from`，按顺序尝试；不写时是 `["content", "dir"]`）：

- `content`：结果里这一种类型的 `audio`、`image` 块，以及带 `blob` 的 `resource` 块；
- `dir`：工具写进 `{outDir}` 的文件。写了 `result.paths`（结果里的位置，见下）时只取那里点名的路径，每个都在跟随链接之后检查：
  在 `{outDir}` 之外的路径被拒绝，调用失败并说明原因。没写时取里面所有普通文件（链接跳过）；
- `url`：`https` 地址，来自 `result.urls`，或者结果的文字、结构化内容和资源链接里的任何地方。取文件时不带任何凭据；名字解析出的
  地址只要有一个属于这台电脑或它所在的网络（回环、私有、链路本地、共享等）就拒绝；最多跟随 3 次跳转，每次都同样检查；最大 64 MB、
  60 秒。文件类型按内容判断。

别的地方一概不读。转写的文字来自 `result.text`（默认先 `structuredContent.text`，再文字块），给了 `result.segments`、`result.language`
和 `result.model` 时也读它们。配乐和音效：`result.n` 说每个文件是第几段（在这次调用里数，和文件顺序一一对应），`result.failed` 说这次
调用哪几段没做成（序号，或 `{n, message}`）；没写就按顺序当作各段。`result.revisedPrompt` 是服务改写过的图片或视频提示词。一段的时长、
视频的尺寸和有没有声音，总是从文件本身读。

结果里的**位置**：`structuredContent…`、`content…`、`json…`（能解析成 JSON 的文字块组成的列表）或 `text`（文字块连起来），后面接
`.key` 和表示列表每一项的 `[*]`，比如 `structuredContent.url`、`json[*].text`。

**它能做什么**写在 `caps` 里，字段和命令来源的 `describe` 一样；没写的取最保守的值：没有词时间；`args` 用了 `{instructions}` 才支持
`instructions`；`caps` 说了而且 `args` 用了才支持参考图和透明背景；没写 `maxCount` 就是一次一张；没写 `result.segments` 就没有转写分段。
配乐、音效和视频也这样对应：`instrumental`、`loop`，以及视频的 `firstFrame`、`references` 和 `silent`，要 `caps` 说了、而且 `args`
分别用了 `{instrumental}`、`{loop}`、`{firstFrame}`、`{references}` 和 `{audio}` 才支持；`caps.audio` 不是 `true` 时，视频不算带声音
（请求 `audio: true` 会被拒绝，这一种的那一行写着 "no sound"）；一次请求一段，除非写了 `perCall`（见下），或者写了 `maxCount` 而且
`args` 用了 `{count}`。请求必须满足、来源做不到的（不要人声、循环、首帧、
参考图、带声音），在调用之前就拒绝；只是希望的（长度、比例、尺寸、静音），工具尽量做到最接近的。声音：`caps.voices`，或者 `voices`，
按名字指定一个列声音的工具，由 daemon 调用。

**分几次调用。** `perCall`（配乐和音效，1 到 4）是一次调用最多做几段：请求要的更多时，按需要再调几次，每次有自己的 `{count}` 和
`{n}`，总数不超过 `caps.maxCount`（不写就是 4）。没做成的一段（工具答了错误、`result.failed` 里有它、没有文件）写在回答的 `failed`
里，和厂商来源的一样，其余几段照样保留；连接器不再回答时，剩下的几段跟着算失败，不再调用。一次请求在每小时限额里算一次，用量记录
记下做出来的每一秒。

**长任务。** 有的工具先交一个任务、回答它的 id，再用同一个服务器的另一个工具问到它做完。`wait` 用数据说明这件事：

```json
"wait": {
  "tool": "query_video_generation",
  "args": {"task_id": "{task}", "output_directory": "{outDir}"},
  "task": {"after": "Task ID: "},
  "pending": {"text": ["still processing"]},
  "every": 20
}
```

`task` 说第一次回答把 id 放在哪里：`places`，或者 `after`，即文字里紧跟在这几个字后面的那个词。`pending` 说回答怎样表示任务还在跑：
文字里有这些词（不分大小写），或者 `places` 处的值是 `values` 之一。daemon 只问这一个工具，每隔 `every` 秒一次（至少 5 秒，不写是
10 秒），总时长不超过这一种的时限（视频 30 分钟），调用被取消或 daemon 停下时就停。第一个不再说"还在跑"的回答就是结果：按上面的
规则读文件，一个文件都没有就失败，并带上它的原话。服务器没有列出这个工具时，来源显示为不可用并说明原因。视频无论如何都按任务回答。

**多久。** 整个请求受该种类的时限和来源的 `timeoutMs` 限制，视频最长 30 分钟。`connectors.json` 里的连接器每次调用
最多等 10 分钟，包括等待 HTTP 响应头或下一条事件的时间。服务器一直没发数据时，客户端会继续等，不会重发请求。
超时时间超过 5 分钟的调用只允许同源的 HTTP 307 和 308 重定向。智能体应用借出的服务器每次调用最多等 2 分钟。
单次调用耗时 2 到 10 分钟时，在 `connectors.json` 中配置服务器。更长的任务用 `wait` 分多次轮询，总时长仍受这种媒体的时限约束。
超时后，错误信息会写明触及哪个上限，以及服务可能已经生成文件并计费。用借出的服务器一次生成配乐或视频时，
设置页、`open-artifacts media add` 和 `open-artifacts doctor` 会提醒你有 2 分钟的限制。

**调用。** 语音每句调用一次；工具失败的句子写在回答的 `failed` 里，其余照样保留。结果带 `isError: true` 时，调用失败，用工具自己的话
说明（截到 300 字）。daemon 只调用绑定的工具、对应方式里列声音的那个工具，以及 `wait` 指定的那个工具。绑定就是用户的同意：不逐次确认，agent 的调用不询问；页面
每一种的第一次调用仍然弹出媒体同意对话框。这些调用和作品的其他连接器调用一样计数。参数和工具的回答都不进日志和用量记录；用量记录
和其他来源一样记字数、秒数、图片数和视频的像素。限额、排队、存成上传文件和出处记录也都一样。

**用不了的时候。** 连接器不在 `connectors.json` 里、被关掉或读不出来，或者 `host:<名字>` 没有已连接的应用借出，这个来源就显示为不可用
并写明原因：设置页、`open-artifacts media list` 和告诉 agent 的内容里都是；调用回答 `upstream_error` 并说明原因。`open-artifacts doctor`
读 `connectors.json` 说明同样的情况，不启动任何东西。

# 替页面调用模型

[English](sampling.md)

作品页面可以向模型要一段文字（页面能力 `sample`）。由哪个模型来源回答，由用户决定，页面决定不了：可以是用户在模型设置里存的
密钥，也可以是一个已连接的 Agent 应用。读完这一页，你的应用就能成为这样一个来源：用它自己的模型和额度回答，每次只答一轮。

你的应用只负责这一轮。其余的都在 daemon 那边：用户的授权、每小时的次数上限、回答缓存、包在页面提示词外面的框架说明，以及页面
工具的多轮循环。daemon 交给你一轮，你答完，下一轮要不要来由它决定。

## 回答的不是你的 Agent

一轮就是一次全新的模型调用，不是拥有这个作品的会话里的一个回合：

- 没有对话历史：这一轮里的 turns 全来自页面，没有别的；
- 用不了会话的工具：能用的只有页面自己的工具，列在这一轮里；用到它们时，你只回答工具调用，由 daemon 拿到页面里去执行，你自己
  不要执行；
- 这一轮里的 `session` 和 `workspace` 只供参考（记日志，或者看该记在哪个账户上）。不要把这一轮写进那个会话的对话记录，也不要
  以那个会话里 Agent 的身份回答。

## 用 kit 加上它

给 `createHarness` 传 `sample`。`caps` 是 `hello` 里声明的 `caps.sample`；`run` 回答一轮。

```js
import { createHarness } from '@openartifactsai/harness-kit';

const oa = await createHarness({
  harness: 'my-agent',
  wake,
  sample: {
    caps: { tiers: ['default', 'quick'], stream: true },
    async run(round, { onText, signal }) {
      const reply = await myModel.stream({ system: round.system, turns: round.turns, maxTokens: round.maxOutputTokens, signal });
      let text = '';
      for await (const delta of reply) {
        text += delta;
        onText(delta);
      }
      return { text, stop: 'end', model: reply.model, usage: reply.usage };
    },
  },
});
```

不传 `sample`，kit 就不声明 `caps.sample`；万一还是来了 `sample.create`，会和其他不认识的方法一样被拒绝（`method_not_found`）。

### `caps`

| 字段 | 含义 |
| --- | --- |
| `tiers` | 你有模型的档位（`quick`、`default`、`complex`），不写就是三个都有。没列出的档位用 `default` 回答，页面会被告知 |
| `images` | 你接受最后一个 user turn 上的图片 |
| `tools` | 你接受 `tools` 并回答 `toolCalls`；不声明时，daemon 把页面工具写进文本里描述，再从你的回答里读出调用 |
| `stream` | 你边写边发文字（`onText`）；不声明时，kit 丢掉 `onText` 收到的内容 |
| `inherit` | 你能用会话正在用的模型回答 `tier: 'inherit'` |

### 一轮的内容

`run` 收到的是 `sample.create` 的参数：

| 字段 | |
| --- | --- |
| `id` | 这一轮的 id |
| `session?`、`workspace?` | 拥有该作品的会话，只供参考 |
| `artifactId`、`artifact` | 作品和它的标题 |
| `system` | 系统提示词：daemon 包在页面提示词外面的框架说明。把它当作你模型的系统提示词发出去 |
| `turns` | `{ role: 'user', content, images? }`、`{ role: 'assistant', content, toolCalls? }`、`{ role: 'tool', results }`；以 user turn 开头和结尾，或以工具结果结尾 |
| `tier` | `quick`、`default`、`complex` 或 `inherit` |
| `model?` | 页面点名、且用户允许的模型 |
| `effort?` | `low`、`medium` 或 `high` |
| `maxOutputTokens` | 这一轮的输出上限 |
| `tools?` | 页面的工具（`name`、`description`、`inputSchema?`），只在你声明了 `caps.tools` 时才有 |
| `lastRound?` | 最后一轮：直接回答，不要调用工具。即使你回了工具调用也不会执行：你的文字就是这次调用的结果 |

### 回答

`run` 返回 `{ text, stop, toolCalls?, model?, usage? }`：

| 字段 | |
| --- | --- |
| `text` | 这一轮的全部文字 |
| `stop` | `end`（答完了）、`length`（到了输出上限）、`tools`（调用了页面工具，见 `toolCalls`）、`refusal`（模型拒绝回答） |
| `toolCalls?` | 每个调用的 `{ id, name, input }`，配合 `stop: 'tools'` |
| `model?` | 你的应用自己对回答模型的叫法；用量记录里原样显示 |
| `usage?` | `{ input, output }` token 数，你的模型报了才有 |

kit 会检查 `text` 是字符串、`stop` 是这四个之一；不符合就按这一轮失败回答。

### 流式输出

每写出一段就调用 `onText(delta)`，传的是增量，不是到目前为止的全文。kit 把每段作为带这一轮 id 的 `sample.delta` 通知按顺序发出，
都在回答之前。空字符串会被丢掉；这一轮结束或被取消之后，什么都会被丢掉。所有增量拼起来应该正好等于回答的 `text`。

### 取消

daemon 取消这一轮时（`sample.cancel`：页面关了、用户停了、这一轮超时了），以及连接断开时，`signal` 都会中止。把它传给你的模型
调用，就不会再花 token。取消之后，不管 `run` 接下来做什么，kit 都不再为这一轮发任何东西：没有增量，也没有回答。

daemon 为一轮最多等 `SAMPLE_ROUND_TIMEOUT_MS`（295 秒），之后就取消它。

### 拒绝

抛出一个 `code` 写明原因的错误，kit 就回一个 `data.code` 为该值的 JSON-RPC 错误：

| `code` | 什么时候 |
| --- | --- |
| `rate_limited` | 你的模型或账户此刻被限流 |
| `unavailable` | 你的应用现在答不了（没登录、没有模型、离线） |
| `not_granted` | 你的应用自己的规则不允许它替这个页面回答 |
| `session_expired` | 你的应用自己的登录或密钥被拒（会提示用户去登录你的应用） |
| `prompt_too_large` | 这一轮超出了你的模型的上下文 |

抛出其他任何错误，都回 `data.code: "error"`，即这一轮失败。页面看到的是它自己的错误码，看不到你的。

### 同时跑几轮

不同调用、不同作品的轮次可以同时进行：每一轮有自己的 `id`、`onText` 和 `signal`。如果某个 `id` 的轮次还在跑，又来一个同样
`id` 的，会被拒绝为 `invalid_argument`。

## 测试

kit 的假 daemon 扮演 daemon 一方：`fake.sample(params)` 发出 `sample.create`，并收集这一轮的增量。

```js
import { startFakeDaemon } from '@openartifactsai/harness-kit/testing';

const fake = await startFakeDaemon();
const oa = await createHarness({ harness: 'my-agent', home: fake.home, autoStart: false, sample });
const round = fake.sample({ turns: [{ role: 'user', content: 'Say hello' }] });
assert.equal((await round.result).stop, 'end');
round.deltas;                                   // sample.delta 的文字，按顺序

const slow = fake.sample();
slow.cancel();                                  // 发出 sample.cancel；slow.result 以 code 'cancelled' 拒绝
slow.answers;                                   // 0：取消之后没有任何回答
```

失败的一轮会让 `round.result` 以该错误的 `code`（`rate_limited` 等）拒绝。`fake.sampleDeltas` 记着所有轮次的所有增量。

[`examples/harness-node/sample.mjs`](../../examples/harness-node/sample.mjs) 是一个完整的 `run`：它把每一轮转发给
`HARNESS_NODE_MODEL_URL`、`HARNESS_NODE_MODEL` 和 `HARNESS_NODE_MODEL_KEY` 指定的 OpenAI 兼容接口；它的测试用假 daemon 和一个
本地的替身接口来跑它。

## 不用 kit

在 WebSocket 上，一轮就是一次调用加两种通知（[参考](../spec/harness-api.zh-CN.md#samplecreate)）。先在 `hello` 里声明
`caps.sample`，然后：

```text
daemon  → {"jsonrpc":"2.0","id":"d7","method":"sample.create","params":{"id":"r1","artifactId":"a1","artifact":"Quiz","system":"…","turns":[{"role":"user","content":"Hi"}],"tier":"default","maxOutputTokens":16000}}
adapter → {"jsonrpc":"2.0","method":"sample.delta","params":{"id":"r1","text":"Hel"}}
adapter → {"jsonrpc":"2.0","method":"sample.delta","params":{"id":"r1","text":"lo"}}
adapter → {"jsonrpc":"2.0","id":"d7","result":{"text":"Hello","stop":"end","model":"my-model","usage":{"input":12,"output":2}}}
```

取消是 `{"jsonrpc":"2.0","method":"sample.cancel","params":{"id":"r1"}}`，之后不要再为 `r1` 发任何东西。拒绝是
`{"jsonrpc":"2.0","id":"d7","error":{"code":-32000,"message":"…","data":{"code":"rate_limited","message":"…"}}}`。

经 stdio 桥（`open-artifacts harness --stdio`）时消息完全一样：在 `hello` 里声明 `caps.sample`，回答 `sample.create`，发 `sample.delta` 通知，收到 `sample.cancel` 就停。

stdio 宿主可以整段回答一轮：不发 `sample.delta`，只返回 `text` 和 `stop: "end"`，并且 `caps.sample` 里不声明
`tools`，这样各轮不带工具列表（daemon 在这一轮的文字里描述页面工具，再从回答里读出调用）。停不下来的宿主可以不理 `sample.cancel`：桥不再等这一轮，宿主之后为它发来的东西也不会往下传。

## 你的应用回答的其他方式

daemon 把每个 Agent 应用列成一个模型来源，按它当下能用的最好方式，顺序如下：

1. **适配器**（上面的 `sample.create`）：流式、页面工具、取消、用量。
2. **MCP sampling**：在 `initialize` 里声明了 `sampling` 的 MCP 客户端会收到 `sampling/createMessage`。daemon 给这样的
   客户端一个自己的 `Mcp-Session-Id`；客户端带着它打开 `GET /mcp`（`Accept: text/event-stream`），daemon 把请求写在
   那里，客户端用同一个会话 id 把回答 POST 回来。`open-artifacts mcp` 替它桥接的 stdio 客户端这样做。这一轮的对话变成
   `messages`，系统文字变成 `systemPrompt`，档位变成 `modelPreferences`（提示和优先级），并带 `includeContext: "none"`。
   没有流式（回答一次到达），用量只记次数，除非客户端报了 token；只有客户端声明了 `sampling.tools` 时，页面工具才以工具块发出
   （否则 daemon 在文字里要求调用）。停下一轮会发 `notifications/cancelled`；客户端拒绝请求算 `not_granted`。权限会记下是哪个客户端回答的（profile 加它的 `clientInfo.name`）；
   之后同一个应用换了别的客户端回答，会再问一次用户，对话框会写出它的名字。
3. **命令行**：profile 的 `generate` 指定一个程序，daemon 每轮运行它一次：关掉它的工具（`isolation: "no-tools"`），
   或者对工具关不全的应用，以只读方式运行（`"read-only"`）（[profile](../spec/profile.zh-CN.md)）。只有这个程序在这台
   电脑上时才列出。会告诉用户这用的是他在那个应用里的套餐；如果是 `read-only`，还会告诉他这个程序写的时候仍能读这台电脑上的
   文件。`read-only` 的来源一次只能允许给一个 artifact（不能给一种类型或所有页面），而且只要还有别的来源能回答，对话框就不会
   默认选它。随附的 profile 里，Claude Code 和 GitHub Copilot 是 `no-tools`，Cursor 和 Codex 是 `read-only`。程序出错时，
   页面只收到错误码和固定的说明（比如 `upstream_error` 和 “Codex failed to answer.”）；程序自己的输出写进 daemon 日志和用量
   记录的 detail，从不交给页面。

`open-artifacts doctor --harness <name>` 会说你的应用走哪条路回答，或者为什么不能。它只看，从不调用模型。

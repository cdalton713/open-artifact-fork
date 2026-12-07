# 把你的应用的连接器借给页面

[English](connectors.md)

作品页面可以调用 MCP 服务器的工具（页面能力 `mcp`）。应答的服务器有两种：

- **这台电脑的连接器**：`~/.agents/open-artifacts/connectors.json` 里写的服务器。daemon 自己启动它们、和它们通信；页面用键名指明（`sales`）。
- **你的应用的服务器**：你的 Agent 应用已经连上的 MCP 服务器。页面写成 `host:<名字>`（`host:github`），daemon 请你的适配器去执行调用。

读完这一篇，你的应用就能把自己的服务器借出去。你只回答两种请求：工具清单，和一次工具调用。其余都由 daemon 负责：页面的声明、用户的许可、对可能改动数据的调用的确认、计数，以及页面里的缓存和轮询订阅。

## 问你之前 daemon 做了什么

Agent 发布页面时，页面声明它用到的服务器和工具：

```json
{ "mcp": { "servers": [{ "server": "host:github", "tools": ["search_issues", "create_issue"] }] } }
```

对 `host:github` 的每次调用，daemon 依次：

1. 拒绝页面没声明的工具（`not_in_manifest`），不会问你；
2. 找出借出 `github` 的适配器：作品属于你的某个会话时先找你的应用的适配器，再找其他已连接、caps 声明了 `mcp` 且 `mcp.listTools` 列出 `github` 的适配器。一个都没有就是 `server_not_connected`，也不会问用户；
3. 每个作品问用户一次，页面能不能用这个连接器（Shell 的对话框写明连接器名、写明借出它的 Agent 应用，并列出声明的工具）。许可会记下这个应用：以后换成另一个应用借出同名的服务器，会重新问用户，并写明是哪个应用；
4. 你的清单里标了 `readOnlyHint: true` 的工具直接执行；其他调用要用户确认，确认框写明工具和完整的参数（仅允许这一次、总是允许这个工具、允许所有声明的工具），用户已经记住选择的除外。一个作品同一时间只开一个确认框（下一个等它关掉），参数完整显示，附上大小和顶层键的个数，控制字符和看不见的格式字符显示成 `\uXXXX`；参数的 JSON 超过 64 KB 的调用直接以 `bad_request` 拒绝，不问任何人。点了「不允许」之后，接下来 30 秒里这个作品的这个工具直接以 `not_granted` 拒绝，不再弹框；
5. 给你发 `mcp.callTool`，并记一次数（只记连接器和工具，从不记参数和结果）。一个作品同时最多跑 4 个调用、另有 16 个排队，每小时最多 3600 个调用；再多一个就是 `rate_limited`。

所以 `mcp.callTool` 带来的一定是用户允许过、页面声明过的调用。你自己的规则仍然可以拒绝它。

## 用 kit 接入

给 `createHarness` 传 `mcp`。名字都不带 `host:` 前缀。

```js
import { createHarness } from '@openartifactsai/harness-kit';

const oa = await createHarness({
  harness: 'my-agent',
  wake,
  mcp: {
    async listTools({ server }) {
      const servers = await myApp.mcpServers(server);   // 全部，或只要 `server`
      return { servers: servers.map((s) => ({ server: s.name, tools: s.tools, ...(s.signedOut ? { authStatus: 'needs_reauth' } : {}) })) };
    },
    async callTool({ server, tool, arguments: args, artifactId }, { signal }) {
      return myApp.mcpClient(server).callTool({ name: tool, arguments: args }, { signal });   // → { content, structuredContent?, isError? }
    },
  },
});
```

[`examples/harness-node/mcp.mjs`](../../examples/harness-node/mcp.mjs) 就是这样借出一个内存里的 `notes` 服务器（`HARNESS_NODE_MCP=1`）。

不传 `mcp` 时，kit 不声明 `caps.mcp`；万一还是来了 `mcp.listTools` 或 `mcp.callTool`，会按未知方法拒绝（`method_not_found`）。

### `listTools`

回答 `{ servers: [{ server, tools, authStatus? }] }`。每个工具是 `{ name, description?, inputSchema?, outputSchema?, annotations? }`，照你的 MCP 客户端列出的样子给。`annotations.readOnlyHint` 要保持服务器给的原样：它决定调用要不要确认。没有这个标记的工具，按可能改动数据处理。登录失效的服务器写 `authStatus: 'needs_reauth'`。

daemon 只找一个服务器时会带上 `server`，页面在问时会带上 `artifactId`。它等 15 秒，超时就当这次连不上这个服务器。清单按作品分别留用，留到你的连接断开（一个作品拿到的清单从不给另一个作品看，所以你可以给不同作品不同的回答），你的适配器断开时丢弃。

### `callTool`

把你的 MCP 客户端拿到的工具结果原样返回：`content`（总是数组），有的话再加 `structuredContent` 和 `isError`。工具执行了但失败，要返回带 `isError: true` 的结果，不要抛错：页面会收到 `tool_error`，错误上带着你的完整结果。

要拒绝这次调用，就抛一个 `code` 属于 `MCP_REFUSAL_CODES` 的错误：

| `code` | 页面收到 |
| --- | --- |
| `rate_limited` | `rate_limited`，可重试；知道什么时候能再试，就在错误上设 `retryAfterMs` |
| `needs_reauth` | `needs_reauth`：用户要在你的应用里重新登录这个服务器 |
| `server_unavailable` | `server_unavailable`，可重试：服务器现在连不上 |
| `timeout` | `upstream_error`，可重试 |

其他任何抛错都回答 `server_unavailable`。

daemon 发来 `mcp.cancel`（页面不等了：页面自己的 `signal`、视图关闭，或到了 120 秒上限）或你的连接断开时，`signal` 会中止。这时停下调用；之后返回什么都不会再发出去。

## 不用 kit

在 WebSocket 连接上的 `hello` caps 里声明 `mcp: true`（轮询的适配器不会被问到；stdio 桥在 caps 声明了 `mcp` 时转发这些调用）。然后回答：

| 方法 | 参数 | 结果 |
| --- | --- | --- |
| `mcp.listTools` | `server?`、`artifactId?` | `{ servers: [{ server, tools, authStatus? }] }` |
| `mcp.callTool` | `id`、`server`、`tool`、`arguments`、`artifactId` | `{ content, structuredContent?, isError? }` |

收到通知 `mcp.cancel` `{ id }` 时，停下调用 `id`，不再回答。拒绝就回一个 JSON-RPC 错误，`data.code` 用上面的代码之一（`rate_limited` 可带 `data.retryAfterMs`）。daemon 带有特性 `mcp.proxy`。所有字段见 [Harness API](../spec/harness-api.zh-CN.md#mcpcalltool)；类型是 `packages/protocol/src/page-mcp.ts` 里的 `HarnessMcpListToolsParams`、`HarnessMcpListToolsResult`、`HarnessMcpCallToolParams` 和 `HarnessMcpCancel`。

## 测试

kit 的假 daemon（`@openartifactsai/harness-kit/testing`）用 `mcpCall(params)` 发一次调用：`result` 解析为你的回答，你拒绝时它被拒绝，`cancel()` 会发 `mcp.cancel`。

```js
const call = fake.mcpCall({ id: 'c1', server: 'notes', tool: 'add_note', arguments: { text: 'Hi' }, artifactId: 'a1' });
assert.deepEqual((await call.result).structuredContent, { added: 'Hi', count: 1 });
```

`open-artifacts doctor --harness <名字> --session <id>` 会把你的 caps 列为 `mcp (lends its servers)`；caps 声明了 `mcp` 但 daemon 没有 `mcp.proxy` 时会给出警告。

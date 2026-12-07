# Lending your app's connectors to pages

[中文](connectors.zh-CN.md)

An artifact page can call tools of MCP servers (the page capability `mcp`). Two kinds of server answer:

- **The computer's connectors**: the servers named in `~/.agents/open-artifacts/connectors.json`. The daemon starts and talks to
  them itself; the page names one by its key (`sales`).
- **Your app's servers**: the MCP servers your agent app is already connected to. The page names one as
  `host:<name>` (`host:github`), and the daemon asks your adapter to run the call.

After reading this your app can lend its servers. You answer two requests, the list of tools and one tool call. The
daemon keeps everything else: the page's declaration, the person's permission, the confirmation of calls that may
change something, the counts, and the page's cache and watches.

## What the daemon does before it asks you

A page declares the servers and tools it uses when the agent publishes it:

```json
{ "mcp": { "servers": [{ "server": "host:github", "tools": ["search_issues", "create_issue"] }] } }
```

For each call of `host:github` the daemon, in order:

1. refuses a tool the page did not declare (`not_in_manifest`), without asking you;
2. finds an adapter that lends `github`: your app's adapter first when one of your sessions owns the artifact, then any
   other connected adapter whose caps declare `mcp` and whose `mcp.listTools` lists `github`. None is
   `server_not_connected`, and the person is asked nothing;
3. asks the person, once per artifact, whether the page may use the connector (the Shell's dialog names it, names
   the agent app that lends it, and lists the declared tools). The permission records that app: when another app
   lends a server of the same name later, the person is asked again, with that app named;
4. runs a tool your listing marks `readOnlyHint: true` at once; any other call is confirmed with the tool and its
   whole arguments (allow once, always allow this tool, or allow all declared tools) unless the person remembered it.
   An artifact has one confirmation open at a time (the next waits for it), the arguments are shown in full with
   their size and their count of top-level keys, control and invisible format characters shown as `\uXXXX`, and a
   call whose arguments are over 64 KB as JSON is refused `bad_request` before anyone is asked. After **Don't
   allow**, that tool of that artifact is refused `not_granted` without a dialog for the next 30 seconds;
5. sends you `mcp.callTool`, and counts the call (connector and tool only, never arguments or results). An artifact
   runs at most 4 calls at once with 16 more waiting, and 3600 calls an hour; one more is `rate_limited`.

So `mcp.callTool` only ever brings a call the person allowed, for a tool the page declared. Your own rules may still
refuse it.

## Add it with the kit

Pass `mcp` to `createHarness`. Names are without the `host:` prefix.

```js
import { createHarness } from '@openartifactsai/harness-kit';

const oa = await createHarness({
  harness: 'my-agent',
  wake,
  mcp: {
    async listTools({ server }) {
      const servers = await myApp.mcpServers(server);   // all, or only `server`
      return { servers: servers.map((s) => ({ server: s.name, tools: s.tools, ...(s.signedOut ? { authStatus: 'needs_reauth' } : {}) })) };
    },
    async callTool({ server, tool, arguments: args, artifactId }, { signal }) {
      return myApp.mcpClient(server).callTool({ name: tool, arguments: args }, { signal });   // → { content, structuredContent?, isError? }
    },
  },
});
```

[`examples/harness-node/mcp.mjs`](../../examples/harness-node/mcp.mjs) lends an in-memory `notes` server this way
(`HARNESS_NODE_MCP=1`).

Without `mcp` the kit declares no `caps.mcp`, and an `mcp.listTools` or `mcp.callTool` that comes anyway is refused as
an unknown method (`method_not_found`).

### `listTools`

Answer `{ servers: [{ server, tools, authStatus? }] }`. Each tool is `{ name, description?, inputSchema?,
outputSchema?, annotations? }`, as your MCP client lists it. Keep `annotations.readOnlyHint` as the server gives it:
it decides whether a call is confirmed. A tool without it is treated as one that may change something. Say
`authStatus: 'needs_reauth'` for a server whose sign-in lapsed.

The daemon asks with `server` when it looks for one server, and with `artifactId` when a page is asking. It waits 15
seconds, then treats the server as unreachable this time. It keeps a listing per artifact while your connection lasts
(the listing one artifact got is never shown to another, so you may answer each artifact differently) and drops it
when your adapter goes.

### `callTool`

Answer the tool's result as your MCP client got it: `content` (always an array), and `structuredContent` and `isError`
when there are. A tool that ran and failed is a result with `isError: true`, not a throw: the page hears `tool_error`
with your whole result on the error.

To refuse the call, throw an error whose `code` is one of `MCP_REFUSAL_CODES`:

| `code` | The page hears |
| --- | --- |
| `rate_limited` | `rate_limited`, retryable; set `retryAfterMs` on the error when you know when to try again |
| `needs_reauth` | `needs_reauth`: the person has to sign in to the server in your app |
| `server_unavailable` | `server_unavailable`, retryable: the server cannot be reached now |
| `timeout` | `upstream_error`, retryable |

Any other throw answers `server_unavailable`.

`signal` aborts when the daemon sends `mcp.cancel` (the page stopped waiting: its own `signal`, a closed view, or the
120-second limit) or when your connection drops. Stop the call then; whatever you return afterwards is not sent.

## Without the kit

Declare `mcp: true` in `hello`'s caps on a WebSocket connection (an adapter that polls is never asked; the stdio bridge
forwards the calls when its caps declare `mcp`). Then answer:

| Method | Params | Result |
| --- | --- | --- |
| `mcp.listTools` | `server?`, `artifactId?` | `{ servers: [{ server, tools, authStatus? }] }` |
| `mcp.callTool` | `id`, `server`, `tool`, `arguments`, `artifactId` | `{ content, structuredContent?, isError? }` |

and stop call `id` without answering when the notification `mcp.cancel` `{ id }` arrives. A refusal is a JSON-RPC error
whose `data.code` is one of the codes above (`data.retryAfterMs` with `rate_limited`). The daemon has the feature
`mcp.proxy`. Every field is in [the Harness API](../spec/harness-api.md#mcpcalltool); the types are
`HarnessMcpListToolsParams`, `HarnessMcpListToolsResult`, `HarnessMcpCallToolParams` and `HarnessMcpCancel` in
`packages/protocol/src/page-mcp.ts`.

## Test it

The kit's fake daemon (`@openartifactsai/harness-kit/testing`) sends one call with `mcpCall(params)`: it resolves your
answer, rejects your refusal, and `cancel()` sends `mcp.cancel`.

```js
const call = fake.mcpCall({ id: 'c1', server: 'notes', tool: 'add_note', arguments: { text: 'Hi' }, artifactId: 'a1' });
assert.deepEqual((await call.result).structuredContent, { added: 'Hi', count: 1 });
```

`open-artifacts doctor --harness <name> --session <id>` lists your caps as `mcp (lends its servers)`, and warns when they
declare `mcp` but the daemon does not have `mcp.proxy`.

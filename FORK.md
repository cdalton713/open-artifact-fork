# This fork

`cdalton713/open-artifact-fork` follows [openartifactsai/open-artifacts](https://github.com/openartifactsai/open-artifacts).
Update it with `git fetch upstream && git merge upstream/main`. Christian's sites (dalton-services
`apps/open-artifact`) build the commit in their `UPSTREAM_REF`.

## Ask-pane answers over a site's MCP

On a site, agents use the remote MCP (`<site>/mcp`) and no computer is linked. Upstream lets only a linked computer
say what became of a request sent from the Ask pane, and the pane has no place for an answer. This fork adds:

- `ArtifactComments {action: "answer", url, request_id, text, state?}` on a site's MCP: the owner's agent answers a
  request (the id after "Request:" in the wake) and settles it, `done` (default) or `failed`. Only the owner's
  connection, only a request no linked computer follows. Answering again replaces the answer. At most 4000 bytes.
  The daemon refuses it (`unsupported`): on a computer, the session answers in its conversation.
- `request_states.answer` (catalog migration **1002** `fork-request-answers`). 1001 stays used: the fork's earlier site
  folders migration took it on sites that ran it. An answered request is listed for 7 days, others as upstream.
- `ArtifactRequest.answer` and `request/state` `answer`: the page gets the answer live and on load. The Ask pane shows
  it under the request it answers. The pane lists only what that browser tab sent (upstream design).
- The wake text tells the agent how to answer a request.

Files: `packages/protocol/src/{wake,library,tools}.ts`, `packages/host/src/core/catalog/{catalog,schema}.ts`,
`packages/host/src/core/{events.ts,app/stream.ts,mcp/tools.ts}`, `packages/daemon/src/tools.ts`,
`packages/shell/src/shell/{model.ts,actions.ts,components/AskPane.tsx}`, `plugins/hermes/schemas.json`, and tests in
`packages/host/test/{catalog,catalog-folders,mcp-tools}.test.ts` and `packages/shell/test/ask-taken.test.ts`.

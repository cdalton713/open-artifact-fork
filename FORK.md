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

## Page media from R2 (`OA_MEDIA`)

A page's folder lives in its Durable Object and an upload is at most 32 MB, so large photos do not fit. This fork adds
an optional R2 binding, `OA_MEDIA`. A page host answers `GET`/`HEAD /_media/<path>` with the object
`<artifact id>/<path>`, after `placeReader` placed the reader (the same access as the page's files): ETag and 304,
byte ranges, `Cache-Control: private, max-age=86400`, `nosniff`, the page's CSP. Empty, `.`, `..` and hidden segments
and encoded `/`, `\` or NUL are 404. Without the binding the path is 404. The site never writes the bucket: upload
with `wrangler r2 object put`.

Files: `packages/host-cloudflare/src/{media,frames,room,bindings}.ts`, tests in
`packages/host-cloudflare/test/{media,page-room}.test.ts`, docs in `docs/hosting-cloudflare*.md`,
`docs/types/page*.md`, `deploy/cloudflare/README.md`, `docs/references/architecture.md`.

## `blob:` downloads in Safari

Safari checks a download that a frame starts from a `blob:` URL against the `frame-src` of the document around the
frame, and drops it when `blob:` is missing. Chromium does not. This fork adds `blob:` to `frame-src` in each policy
that frames an artifact's page: the inner shell (`shell.html`), a site's Shell, and the daemon's Shell around a
restricted static type. A `data:` download from a frame stays blocked in Safari: use a Blob or `downloads.save`.

Files: `packages/server-sdk/src/frame/{core,env}.ts`, `packages/host/src/core/app/security.ts`,
`packages/daemon/src/daemon.ts`, tests in `packages/server-sdk/test/{frame,frame-env,frame-site}.test.ts`,
`packages/host/test/app-security.test.ts` and `packages/daemon/test/untrusted-project.test.ts`, docs in
`docs/references/architecture.md` and `docs/integrating/security*.md`.

## A request that ended no longer fails its isolate

Workers ends a request whose client left, and a promise that request made then never settles. `ensureMigrated` and
`ensureTypeTables` kept such a promise for the whole isolate, so one aborted first request made every later one there
fail with HTTP 500 (error 1101) until the isolate went. They now keep only that the work was done.

Files: `packages/host-cloudflare/src/{d1,site-types}.ts`, tests in `packages/host-cloudflare/test/d1.test.ts`.

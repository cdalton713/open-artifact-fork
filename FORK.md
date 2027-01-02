# This fork

`cdalton713/open-artifact-fork` follows [openartifactsai/open-artifacts](https://github.com/openartifactsai/open-artifacts).
Update it with `git fetch upstream && git merge upstream/main`. Christian's sites (dalton-services
`apps/open-artifact`) build the commit in their `UPSTREAM_REF`.

## Ask-pane answers over a site's MCP

On a site, agents use the remote MCP (`<site>/mcp`) and no computer is linked. Upstream shows the agent's reply in the
Ask pane (`request_states.reply`, catalog migration 23), but takes one only from a linked computer. This fork adds:

- `ArtifactComments {action: "answer", url, request_id, text, state?}` on a site's MCP: the owner's agent answers a
  request (the id after "Request:" in the wake) and settles it, `done` (default) or `failed`. Only the owner's
  connection, only a request no linked computer follows. Answering again replaces the answer. At most 16 KB
  (`ASK_REPLY_MAX_BYTES`). `reply` with an `ask_…` id as `thread_id` does the same. The daemon refuses `answer`
  (`unsupported`): on a computer, `reply` takes the request's id.
- The answer is stored in upstream's `reply` and `replied_at`, and upstream's Ask pane shows it, to the owner only.
- The wake text tells the agent how to answer a request.

The fork's catalog migrations 1001 (site folders) and 1002 (`request_states.answer`) are gone, replaced by upstream's
own. Sites that ran them keep the rows in `schema_migrations` and the unused column: never use those numbers again.

Files: `packages/protocol/src/tools.ts`, `packages/host/src/core/catalog/catalog.ts`,
`packages/host/src/core/mcp/tools.ts`, `packages/daemon/src/tools.ts`, `plugins/hermes/schemas.json`, and tests in
`packages/host/test/{catalog,mcp-tools}.test.ts`.

## Page media from R2 (`OA_MEDIA_BUCKET`)

A page's folder lives in its Durable Object and an upload is at most 32 MB, so large photos do not fit. This fork adds
an optional R2 binding, `OA_MEDIA_BUCKET` (`OA_MEDIA` until 2027-01: upstream now has a setting of that name). A page host answers `GET`/`HEAD /_media/<path>` with the object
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

## Now in upstream

Fork changes that upstream has since made itself, so the fork carries them no more: fewer manifest reads for an idle
linked artifact (`OPEN_ARTIFACTS_LINK_SITE_CHECK_MS`, before `OPEN_ARTIFACTS_LINK_HOST_CHECK_MS`), and migrations that
keep no promise for the isolate. The fork's tests for the second stay in `packages/host-cloudflare/test/d1.test.ts`.

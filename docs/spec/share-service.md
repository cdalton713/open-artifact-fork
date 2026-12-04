# Sharing to the web: the daemon's routes and the service it talks to

[中文](share-service.zh-CN.md)

What sits under `open-artifact share` and `open-artifact account` ([Sharing an artifact to the web](../sharing.md)):
the daemon's routes a Shell or a command line drives, the events it sends, what it keeps, and the HTTP API of the share
service it calls. The types are in `packages/protocol/src/share.ts`; the client is
`packages/daemon/src/web-share*.ts`.

## The daemon's routes

Each is `/api/open-artifact.<name>` on the daemon (`WEB_SHARE_ROUTES`). They are the person's:

- **Who may call:** the command line (the daemon token) and the daemon's own Shell and home page. A request from any
  other origin, an artifact's page included, is refused `403`.
- **Agents:** `webshare.signin`, `.start`, `.update`, `.stop` and `.settings` are refused (`403 not_granted`) when the
  request carries `X-Open-Artifact-Agent` (a command run inside an agent's session). No MCP tool reaches any of them.
- **Turned off:** with `share.enabled` false, every route but `.account`, `.status`, `.signout`, `.signin.wait` and
  `.signin.cancel` answers `403 share_disabled`.
- **Method:** `.account`, `.status`, `.facts` and `.list` are `GET`; the others are `POST` with a JSON body. Another
  method is `405`.
- **Failures** are `{ code, message, fix?, current? }`. A code of the service passes through; its extra fields
  (`limit`, `value`, `missing`, `retry_after`, …) are in `current`.
- **The log:** signing in and out, sharing, updating, stopping and a settings change each write an `audit:` line
  naming who asked. The token is never in a log line or in an answer.

| Route | Request | Answer |
| --- | --- | --- |
| `webshare.account` | `GET [?endpoint=&fresh=1]` | `WebShareAccountView`: `enabled`, `endpoint`, `signedIn`, `user`, `device`, a `signIn` waiting; with `fresh=1` the `limits` and `usage` from the service. |
| `webshare.signin` | `{ endpoint?, browse?, app? }` | `WebShareSignInStart`: `user_code`, `verification_uri`, `verification_uri_complete`, `expires_in`, `opened`. The daemon opens the page (unless `browse: false`) and polls; the device code never leaves it. |
| `webshare.signin.wait` | `{ endpoint?, ms? }` | `{ status: "done", user }` or `{ status: "pending" }`; a refusal (`denied`) or a code that ran out (`expired`) is the error. |
| `webshare.signin.cancel` | `{ endpoint? }` | `{ cancelled }` |
| `webshare.signout` | `{ endpoint? }` | `{ endpoint, signedOut, revoked }`: revoked at the service when it answered, forgotten here in any case. |
| `webshare.status` | `GET ?id=` | `WebShareStatusView`: `share` as kept here (or `null`), `progress` of the upload under way or last, `auto` (`on`, `next_at`, `last_error`, `code`). |
| `webshare.facts` | `GET ?id=` | `WebShareFacts`: files and bytes that would go, `left_out` (history, comments, agent, hidden, unservable), `can_share` with the `refusal`, the `viewer`, `limits`, `terms_url`, `privacy_url`. What a confirmation shows. |
| `webshare.start` | `{ id, allow_copy?, title? }` | `WebShareStatusView` once the first revision is committed. For an artifact whose share was taken down and that the service has since restored (`pending`), the revision goes to that share (`POST /shares/<id>/contents`), so its link is the same. |
| `webshare.update` | `{ id }` | `WebShareStatusView` once the new revision is committed. |
| `webshare.stop` | `{ id }` | `WebShareStatusView` with `share: null`. |
| `webshare.settings` | `{ id, auto?, allow_copy?, title? }` | `WebShareStatusView`. `auto` is kept here; `allow_copy` and `title` are sent to the service. |
| `webshare.refresh` | `{ id }` | `WebShareStatusView` with `remote`: the share as the service has it. A share stopped or removed there is forgotten here, and `ended` says how it ended. For one taken down (`ended.status: "removed"`), it asks the service again: `remote.status` is `pending` once the service restored it. |
| `webshare.list` | `GET [?all=1&endpoint=]` | `{ endpoint, shares }`: the person's shares, each with `artifact` (the artifact here, or `null`). |

`id` is an artifact id or its URL. `start`, `update` and `stop` answer when the work is done; while they run, the
progress comes as events.

### Events

On the library event stream (the Shell and the home page; not adapters):

| Event | When |
| --- | --- |
| `{ type: "webshare/progress", id, progress }` | Each phase of an upload (`listing`, `uploading`, `committing`, `done`, `failed`) and as files are sent. |
| `{ type: "webshare/account" }` | Signed in or out: read `webshare.account` again. |

An artifact's view (`ArtifactView.webShare`) carries `{ url, updated_at, auto, allow_copy }` or `null`.

### What is kept

| Where | What |
| --- | --- |
| The artifact's record (`share`) | `ArtifactWebShare`: `id`, `url`, `endpoint`, `content_id`, `updated_at`, `allow_copy`, `auto`. |
| `share-accounts.json` (mode `0600`) | Per endpoint: the token, the user, the device, when it signed in. |
| `share-pending.json` | First shares not committed yet: when the daemon starts, they are deleted at the service. |
| `share-ended.json` (mode `0600`) | Per artifact, a share that ended without this computer stopping it (`WebShareStatusView.ended`, with the endpoint and share id), until the artifact is shared again or its sharing stopped. |

## The service's API

The client speaks protocol `1`, under `<endpoint>/api/v1`. Bodies are JSON; a failure is
`{ "error": { "code", "message", … } }`. Every call but `meta` and the device calls carries
`Authorization: Bearer <token>`. A redirect is never followed. The one address the client builds itself is the
person's page for their shares, `<endpoint>/account` (**Manage all shares**).

| Call | What |
| --- | --- |
| `GET /meta` | `protocol`, `viewers` (runtime versions), `types`, `limits` (`share_bytes`, `file_bytes`, `files`), `share_origin`, `terms_url`, `privacy_url`. |
| `POST /device/start` | Device approval: `device_code`, `user_code`, `verification_uri(_complete)`, `expires_in`, `interval`. |
| `POST /device/token` | Polled: `200` with the token, `428` pending, `410` expired, `403` denied. |
| `GET /me`, `POST /device/revoke` | The account's limits and usage; sign this computer out. |
| `POST /shares` | A new share with its first content: `201 { share, content }`, the content's `upload_url` and which files it still needs. |
| `POST /shares/<id>/contents` | A new revision. Files whose sha256 the live revision has are copied by the service, not uploaded. |
| `PUT <upload_url>/<path>` | One file, with `x-oa-sha256`. At most 6 at a time, retried on a lost connection, a server failure, `rate_limited` (after `retry-after`), `checksum_mismatch` and a timeout. |
| `PUT …/preview` | A PNG or JPEG of at most 1 MiB (sent only when the artifact has a fresh thumbnail in one of them). |
| `POST …/commit` | Makes the revision live. `incomplete` names the `missing` files, which are sent and the commit tried again. |
| `GET`, `PATCH`, `DELETE /shares/<id>`; `GET /shares[?all=1]` | Read, change (`title`, `allow_copy`), stop, list. |

The manifest lists each file's `path`, `size` and `sha256`, and for an upload its `source` and `content_type`; it
never carries a path on this computer. An upload is found as the type server finds it: `_blobs/<id>.<ext>`, or a bare
`_blobs/<id>` when its record `_blobs/<id>.json` is beside it (`<id>` is 32 lowercase hex characters). It is listed at
`_blob/<id>`, with its folder path as `source` and `content_type` the bare, lowercase media type the type server serves
it with: by extension for `<id>.<ext>`; for a bare upload its record's `contentType` when that is one a whiteboard
accepts (PNG, JPEG, WebP, GIF, MP4, WebM, QuickTime), else `application/octet-stream`, also when the record cannot be
read. Every other file of `_blobs/` (a bare upload's record, a second file of one id) is listed at its own path, so
one id never has two files at `_blob/<id>`. A path is refused (and left out by the client) when it is empty or longer than
512 bytes of UTF-8, starts or ends with `/`, has an empty, `.` or `..` segment or one starting with a dot, has a
backslash or control character, or starts with `_oa/` or `_share/` (in any case). Two paths that are equal lowercased
and in Unicode NFC cannot both be shared.

Tests run against a fake service (`e2e/lib/fake-share-server.mjs`) on `127.0.0.1`; none calls the real one.

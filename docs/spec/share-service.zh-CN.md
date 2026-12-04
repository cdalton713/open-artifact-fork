# 分享到网上：daemon 的路由和它调用的服务

[English](share-service.md)

`open-artifact share` 和 `open-artifact account`（[把作品分享到网上](../sharing.zh-CN.md)）背后的东西：Shell 或命令行驱动的 daemon 路由、它发出的事件、它保存的内容，以及它调用的分享服务的 HTTP API。类型在 `packages/protocol/src/share.ts`；客户端在 `packages/daemon/src/web-share*.ts`。

## daemon 的路由

每个路由都是 daemon 上的 `/api/open-artifact.<name>`（`WEB_SHARE_ROUTES`）。它们属于用户本人：

- **谁可以调用：**命令行（daemon 令牌），以及 daemon 自己的 Shell 和主页。来自其他任何源的请求（包括作品页面）一律 `403` 拒绝。
- **agent：**请求带 `X-Open-Artifact-Agent`（在 agent 会话里运行的命令）时，`webshare.signin`、`.start`、`.update`、`.stop` 和 `.settings` 被拒绝（`403 not_granted`）。没有任何 MCP 工具能到达它们。
- **关闭时：**`share.enabled` 为 false 时，除 `.account`、`.status`、`.signout`、`.signin.wait` 和 `.signin.cancel` 外，其余路由都回答 `403 share_disabled`。
- **方法：**`.account`、`.status`、`.facts` 和 `.list` 用 `GET`；其余用 `POST`，正文为 JSON。用错方法回答 `405`。
- **失败**是 `{ code, message, fix?, current? }`。服务的错误码原样透传；它附带的字段（`limit`、`value`、`missing`、`retry_after` 等）放在 `current` 里。
- **日志：**登录、退出、分享、更新、停止和修改设置，每次都写一行 `audit:`，注明是谁请求的。令牌不会出现在任何日志行或回答里。

| 路由 | 请求 | 回答 |
| --- | --- | --- |
| `webshare.account` | `GET [?endpoint=&fresh=1]` | `WebShareAccountView`：`enabled`、`endpoint`、`signedIn`、`user`、`device`、正在等待的 `signIn`；带 `fresh=1` 时还有服务返回的 `limits` 和 `usage`。 |
| `webshare.signin` | `{ endpoint?, browse?, app? }` | `WebShareSignInStart`：`user_code`、`verification_uri`、`verification_uri_complete`、`expires_in`、`opened`。daemon 打开页面（除非 `browse: false`）并轮询；设备码不会离开 daemon。 |
| `webshare.signin.wait` | `{ endpoint?, ms? }` | `{ status: "done", user }` 或 `{ status: "pending" }`；被拒绝（`denied`）或验证码过期（`expired`）作为错误返回。 |
| `webshare.signin.cancel` | `{ endpoint? }` | `{ cancelled }` |
| `webshare.signout` | `{ endpoint? }` | `{ endpoint, signedOut, revoked }`：服务有回应就在那边吊销，本机无论如何都会忘掉。 |
| `webshare.status` | `GET ?id=` | `WebShareStatusView`：本机保存的 `share`（或 `null`）、正在进行或最近一次上传的 `progress`、`auto`（`on`、`next_at`、`last_error`、`code`）。 |
| `webshare.facts` | `GET ?id=` | `WebShareFacts`：会发送的文件数和字节数、`left_out`（历史、评论、agent、隐藏、无法提供）、`can_share` 及 `refusal`、`viewer`、`limits`、`terms_url`、`privacy_url`。确认界面显示的就是这些。 |
| `webshare.start` | `{ id, allow_copy?, title? }` | 第一个版本提交后的 `WebShareStatusView`。如果作品的分享被下架、之后又被服务恢复（`pending`），新版本会发到那个分享上（`POST /shares/<id>/contents`），所以链接不变。 |
| `webshare.update` | `{ id }` | 新版本提交后的 `WebShareStatusView`。 |
| `webshare.stop` | `{ id }` | `share: null` 的 `WebShareStatusView`。 |
| `webshare.settings` | `{ id, auto?, allow_copy?, title? }` | `WebShareStatusView`。`auto` 保存在本机；`allow_copy` 和 `title` 发给服务。 |
| `webshare.refresh` | `{ id }` | 带 `remote`（服务那边的分享）的 `WebShareStatusView`。在那边已停止或被移除的分享，本机会忘掉，`ended` 说明它是怎么结束的。对被下架的分享（`ended.status: "removed"`），会再问一次服务：服务恢复它之后，`remote.status` 是 `pending`。 |
| `webshare.list` | `GET [?all=1&endpoint=]` | `{ endpoint, shares }`：用户的分享，每个带 `artifact`（本机对应的作品，或 `null`）。 |

`id` 是作品 id 或它的 URL。`start`、`update` 和 `stop` 在工作完成后才回答；运行期间的进度以事件发出。

### 事件

在库事件流上（Shell 和主页；适配器收不到）：

| 事件 | 时机 |
| --- | --- |
| `{ type: "webshare/progress", id, progress }` | 上传的每个阶段（`listing`、`uploading`、`committing`、`done`、`failed`），以及发送文件的过程中。 |
| `{ type: "webshare/account" }` | 登录或退出了：重新读取 `webshare.account`。 |

作品的视图（`ArtifactView.webShare`）带 `{ url, updated_at, auto, allow_copy }` 或 `null`。

### 保存的内容

| 位置 | 内容 |
| --- | --- |
| 作品的记录（`share`） | `ArtifactWebShare`：`id`、`url`、`endpoint`、`content_id`、`updated_at`、`allow_copy`、`auto`。 |
| `share-accounts.json`（权限 `0600`） | 按 endpoint：令牌、用户、设备、登录时间。 |
| `share-pending.json` | 还没提交的首次分享：daemon 启动时会在服务那边删除它们。 |
| `share-ended.json`（权限 `0600`） | 按作品记录不是由这台电脑停止的分享（`WebShareStatusView.ended`，加上端点和分享 id），直到作品再次分享或停止分享。 |

## 服务的 API

客户端使用协议 `1`，位于 `<endpoint>/api/v1` 下。正文是 JSON；失败是 `{ "error": { "code", "message", … } }`。除 `meta` 和设备相关调用外，每个调用都带 `Authorization: Bearer <token>`。从不跟随重定向。客户端自己拼出的地址只有一个：管理这个人所有分享的页面 `<endpoint>/account`（**管理所有分享**）。

| 调用 | 作用 |
| --- | --- |
| `GET /meta` | `protocol`、`viewers`（运行时版本）、`types`、`limits`（`share_bytes`、`file_bytes`、`files`）、`share_origin`、`terms_url`、`privacy_url`。 |
| `POST /device/start` | 设备批准：`device_code`、`user_code`、`verification_uri(_complete)`、`expires_in`、`interval`。 |
| `POST /device/token` | 轮询：`200` 带令牌，`428` 等待中，`410` 已过期，`403` 被拒绝。 |
| `GET /me`、`POST /device/revoke` | 账号的限额和用量；让这台电脑退出登录。 |
| `POST /shares` | 新分享及其第一份内容：`201 { share, content }`，包括内容的 `upload_url` 和还需要的文件。 |
| `POST /shares/<id>/contents` | 新版本。sha256 和当前版本相同的文件由服务复制，不再上传。 |
| `PUT <upload_url>/<path>` | 一个文件，带 `x-oa-sha256`。最多同时 6 个；连接断开、服务器失败、`rate_limited`（按 `retry-after` 等待）、`checksum_mismatch` 和超时都会重试。 |
| `PUT …/preview` | 不超过 1 MiB 的 PNG 或 JPEG（只在作品有这两种格式之一的最新缩略图时发送）。 |
| `POST …/commit` | 让这个版本上线。`incomplete` 会列出 `missing` 的文件，补发后再提交一次。 |
| `GET`、`PATCH`、`DELETE /shares/<id>`；`GET /shares[?all=1]` | 读取、修改（`title`、`allow_copy`）、停止、列出。 |

清单列出每个文件的 `path`、`size` 和 `sha256`，上传文件还有 `source` 和 `content_type`；它从不包含本机上的路径。上传文件的认法和类型服务器一样：`_blobs/<id>.<ext>`，或旁边有记录文件 `_blobs/<id>.json` 的裸文件 `_blobs/<id>`（`<id>` 是 32 个小写十六进制字符）。它列在 `_blob/<id>`，`source` 是它在文件夹里的路径，`content_type` 是类型服务器提供它时用的媒体类型（小写、不带参数）：`<id>.<ext>` 按扩展名；裸文件用记录里的 `contentType`，但只限白板接受的类型（PNG、JPEG、WebP、GIF、MP4、WebM、QuickTime），其他情况、包括记录读不出来时，都是 `application/octet-stream`。`_blobs/` 里的其他文件（裸上传文件的记录、同一个 id 的第二个文件）列在各自原来的路径上，所以一个 id 在 `_blob/<id>` 上不会有两个文件。以下路径会被拒绝（客户端会把它排除）：为空或超过 512 字节（UTF-8）；以 `/` 开头或结尾；有空的、`.` 或 `..` 段，或以点开头的段；含反斜杠或控制字符；以 `_oa/` 或 `_share/` 开头（不分大小写）。小写并做 Unicode NFC 后相同的两个路径不能同时分享。

测试使用运行在 `127.0.0.1` 上的假服务（`e2e/lib/fake-share-server.mjs`）；没有任何测试调用真实服务。

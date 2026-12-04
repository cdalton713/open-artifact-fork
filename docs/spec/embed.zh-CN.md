# Embed 参考

[English](embed.md)

本页列出作品的 Shell（或首页）与显示它的应用之间的消息，以及 `@open-artifact/harness-kit/embed` 的 API。类型在 `packages/protocol/src/shell.ts`（`HostToShell`、`ShellToHost`、`HomeToHost`）。要知道怎么用它们，读[在你的界面里显示页面](../integrating/embedding.zh-CN.md)。

## 通道

| 方式 | 消息怎么传递 |
| --- | --- |
| 框架 | 在你的页面和 Shell 的 iframe 之间用 `window.postMessage`。Shell 把 `shell_hello` 发给 `*`；之后的每条消息都只发给宿主的源。 |
| 顶层视图 | 经由 daemon。以 `?oa_view=<ticket>` 加载的 Shell 认领票据；它说的话以 `shell.event` 到达你的适配器；你用 `shell.command` 回答。源无法声明的宿主（`file://` 页面）可以在自己的 iframe 里加载带票据的地址：这个 Shell 同样经由 daemon 通信，不向父框架打招呼，也不听父框架的消息。 |

每条消息都是一个对象，用键 `openArtifact` 给出它的名字。宿主协议版本：`1`（`HOST_PROTOCOL`）。文本字段截断到 8000 个字符（`MAX_HOST_TEXT`）。

## 宿主 → Shell

| 消息 | 字段 | |
| --- | --- | --- |
| `host_hello` | `caps`（`sessions?`、`toolbar?`、`artifacts?`、`switcher?`）、`agentName?`、`harness?`、`protocol?`、`theme?`（`scheme`、`accent?`）、`destinations?`（`id`、`label`；最多 8 个）、`library?`（`harness?`、`workspace?`） | 对 `shell_hello` 或 `home_hello` 的回答；主题变化时再发一次（不带 `accent` 的主题会收回之前主题设的 accent） |
| `goto` | `hash` | 显示这个位置；Shell 用 `place` 回答 |

`caps.sessions`：你能新建和打开会话。`caps.toolbar`：你画自己的工具栏，所以 Shell 隐藏它的关闭按钮。`caps.switcher`：你的应用自己列出和切换作品，所以 Shell 的标题菜单里没有“Switch artifact”（连同“All artifacts”）。`caps.artifacts`（仅首页）：点击作品发送 `open_artifact`，而不是跳转。`library`（仅首页）：只列出该 harness 的作品（按所属会话的 harness），或该目录的作品：所属会话在这个目录里工作，作品的文件夹在它之下，或者作品是为包含这个目录、或位于这个目录之内的项目创建的（所以放在用户 Open Artifact 文件夹里的作品，仍然列在它的项目下）。

## Shell → 宿主

| 消息 | 字段 | 仅限已声明宿主 |
| --- | --- | --- |
| `shell_hello` | `version`、`protocol`、`artifact`、`id`、`title`、`type` | |
| `shell_ready` | `artifact` | |
| `new_session` | `prompt`、`artifact` | 对未声明宿主 `prompt` 为空 |
| `open_session` | `session`（或 `null`）、`harness` | |
| `close` | — | |
| `place` | `artifact`、`hash` | |
| `comment_summon` | `text` | 对未声明宿主 `text` 为空 |
| `open_external` | `url`（只限 `http(s)`） | 是 |
| `saved_file` | `path`（绝对路径） | 是 |
| `saved` | `state`（`saved`、`saving`、`unsaved`、`reconnecting`、`readonly` 或 `null`）、`leaveLosesWork` | |
| `model_use` | `artifact`、`source`、`running`、`calls`、`tokens`（或 `null`）、`approx` | 是 |
| `model_notice` | `artifact`、`source`、`scope`（`type` 或 `all`） | 是 |

`place` 在 `shell_ready` 之后、位置每次变化时、以及作为对 `goto` 的回答发送。`saved` 在 `host_hello` 之后、页面的保存状态或 `leaveLosesWork` 每次变化时发送；页面还没报告、或正在加载另一个页面时 `state` 是 `null`。`leaveLosesWork: true` 表示现在关闭会丢失工作：关闭视图前先问人。旧版 Shell 不发 `saved`。

`model_use` 和 `model_notice` 只在 Shell 顶栏隐藏时发送（`?toolbar=0`、内嵌视图；只声明 `caps.toolbar` 不会隐藏它），这时顶栏上的 AI 标记和它的提示显示不出来。页面的一次模型调用开始和结束时各发一条 `model_use`：`source` 是模型来源的名字，`running` 是正在进行的调用数，`calls` 和 `tokens` 是这个作品今天的调用数和 token 数（来源没报告 token 时 `tokens` 是 `null`），其中有估算的 token 数时 `approx: true`。页面没问就开始用模型时发 `model_notice`，因为它的类型的许可（`scope: 'type'`）或「以后都允许」（`'all'`）放行了它；顶栏本会用「管理」和「这个页面不允许」提示这件事。用你自己的方式显示它，要更改时把人带到 Shell 页面（它的「AI 模型」面板）。顶栏隐藏又没有已声明宿主时，Shell 改为在页面顶部显示这条提示。

## 首页 → 宿主

| 消息 | 字段 |
| --- | --- |
| `home_hello` | —（加载时发给 `*`） |
| `home_ready` | — |
| `open_artifact` | `url`、`id`、`title`、`type` |
| `open_session`、`new_session` | 与 Shell 发的相同 |

## 作品页面 → Shell：初始视图与保存

页面通过 `@open-artifact/runtime` 的 `connectShell()` 连接调用 `report(...)`，发送 `ChromeReport`（chrome 协议 1）。这些报告在作品页面与 Shell 之间传递，与上面的宿主消息分开。

- `ready: false` 让 Shell 在初始视图上保留加载遮罩。在框架加载前发送，视图恢复后再发送 `ready: true`。省略 `ready` 也会显示页面。文档一旦显示，后续的 `false` 报告不能再次遮住它；即使页面始终没有就绪，Shell 也会在 `CHROME_READY_TIMEOUT_MS`（10 秒）后移除遮罩。
- `saved: 'saving'` 包括仍在等待防抖写入的编辑。Shell 只在持续 500 毫秒后显示“Saving…”。保存失败才使用 `saved: 'unsaved'`；没有保存状态可报告时省略 `saved`。
- `shellArtifactId()` 和 `ShellConnection.artifactId` 读取框架页面 URL 中稳定的 `open_artifact_id`；不在 Shell 内或没有 id 时返回 `null`。用它作为页面记忆状态的键，避免使用每次刷新都会更换令牌的云端页面路径；它不是授权凭据。

## 谁是已声明宿主

Shell 读取 `GET /api/open-artifact.embed`（`hosts`：已连接适配器在 `caps.open.origins` 里声明的源），并判断发送 `host_hello` 的源：

| 判定 | 条件 | 效果 |
| --- | --- | --- |
| declared（已声明） | 某个已连接适配器声明了这个源，或 Shell 运行在用票据打开的视图里（顶层或框架内） | 全部可用 |
| refused（拒绝） | 适配器声明了源，但不是这个 | `host_hello` 被忽略；这个源在读不到列表时建立的宿主会被去掉 |
| undeclared（未声明） | 没有适配器声明任何源，或还没有读到过列表 | `prompt` 和 `text` 为空；没有 `open_external`、`saved_file` 和目的地 |

每次 `host_hello` 都会重新读列表。读到过一次之后，再读失败就按上次读到的列表判断，所以 daemon 慢的时候换主题，已声明的宿主仍然是已声明。两个 hello 同时在等结果时，以后一个的结果为准。

## 视图票据

| 规则 | 值 |
| --- | --- |
| URL 参数 | `oa_view` |
| 使用 | 一次，由签发它的连接使用 |
| 未认领则过期 | 2 分钟 |
| 重新加载的 Shell 可回来的时限 | 30 秒 |
| Shell 连接前排队的命令 | 32 条 |
| 每个适配器连接的视图数 | 64 个 |
| `shell.event` 的顺序 | 与 Shell 说出的顺序一致：一次发一条，daemon 收下上一条后才发下一条 |

适配器连接结束时票据随之结束。

## `embedArtifact(target, options)`

`target` 是一个 iframe（框架方式）或一个传输对象 `{ send(command), onEvent(listener) }`（用票据打开的视图，你的 iframe 显示它时也一样）。

| 选项 | |
| --- | --- |
| `url` | `viewUrl`（框架）或 `embed_url`（视图）；与 iframe 当前的 `src` 不同时设为它 |
| `agentName`、`harness`、`toolbar`、`switcher`、`theme`、`destinations` | `host_hello` 里说的内容 |
| `onReady(info)` | `info`：`artifact`、`id`、`title`、`type`、`version`、`protocol` |
| `onOpenSession({ session, harness, artifact })` | 设置 `caps.sessions` |
| `onNewSession({ prompt, artifact })` | 设置 `caps.sessions` |
| `onCommentSent({ text })` | |
| `onPlace({ artifact, hash })` | |
| `onClose()` | |
| `onOpenExternal(url)` | 默认：`window.open` |
| `onSavedFile(path)` | |
| `onSaved({ state, leaveLosesWork })` | `saved` 消息 |
| `onModelUse({ artifact, source, running, calls, tokens, approx })` | `model_use` 消息（顶栏隐藏、已声明宿主） |
| `onModelNotice({ artifact, source, scope })` | `model_notice` 消息（顶栏隐藏、已声明宿主） |
| `capture()`、`saveThumbnail(jpeg, artifact)` | 缩略图：就绪 2 秒后一次，之后位置变化时最多每分钟一次 |
| `onError(error)` | 某个回调或缩略图失败 |
| `window` | 监听的窗口 |

返回 `{ artifact, place, ready, saved, goto(hash), setTheme(theme), url(), destroy() }`。`url()` 是带最后位置、不带票据的 Shell 地址。

## `embedLibrary(iframe, options)`

选项：`url`、`harness`、`workspace`、`agentName`、`theme`、`onOpenArtifact(artifact)`（设置 `caps.artifacts`）、`onOpenSession({ session, harness })`、`onNewSession({ prompt, artifact })`、`onReady()`、`onError`、`window`。返回 `{ setTheme(theme), destroy() }`。

## 快照视图

给自己挂载 Shell 的 `App`、向任何持有链接的人展示只读快照的页面（[做法](../integrating/embedding.zh-CN.md#给持有链接者看的只读快照)）。启动数据的部分在 `packages/protocol/src/library.ts`；操作的部分在 `packages/shell/src/shell/snapshot.ts`。

`ShellBoot.snapshot`（`ShellSnapshot`）：存在时，顶栏是快照视图，Shell 把启动数据当作 `typeServer: { role: 'viewer' }`。

| 字段 | |
| --- | --- |
| `brand?` | `{ label, href, logoUrl? }`：左边的“首页”链接（同一标签页打开）。没有 `logoUrl`：显示 Open Artifact 标志。`href` 和 `logoUrl` 必须是 `https:`/`http:` 地址或本源上的路径，`label` 1–120 个字符；否则不显示品牌 |
| `updatedAt?` | ISO 8601：“更新于 27 分钟前”，完整日期和时间作为提示；解析不了的时间不显示 |

`setSnapshotActions({ main?, menu? })` 设置顶栏在启动数据之外提供的内容；再调一次会把两者都换掉（正在运行的操作不再跟踪，按钮回到空闲）。不是快照视图时不起作用。

| 字段 | |
| --- | --- |
| `main?` | `{ label, icon, run({ progress }) }`，或 `null`：主操作。`run` 可以返回 promise；运行期间按钮处于忙碌状态（`aria-busy`，显示“处理中…”或最后一次 `progress(text)`），再按不起作用；结束后回到空闲，抛错或 reject 时进入失败状态（显示错误信息，没有则显示“没有成功，再试一次”），再按一次会重新运行 |
| `menu?` | “更多”菜单的行，按顺序：`{ label, icon?, href }`（一个 `<a>`，`target="_blank"`，`rel="noopener noreferrer nofollow"`；地址不安全的行会被去掉）或 `{ label, icon?, run() }`。为空：没有菜单 |

供测试用的数据属性：`header[data-shell-snapshot]`、`[data-shell-snapshot-brand]`、`[data-shell-title]`、`[data-shell-snapshot-readonly]`、`time[data-shell-snapshot-updated]`、`[data-shell-snapshot-main="idle|busy|failed"]`、`[data-shell-snapshot-more]`。

## 远程页面

`remotePolicyOf`、`remoteGate` 以及类型 `RemotePagePolicy`、`AllowRemote` 从 kit 的主入口导出，给自己把关远程页面的应用用（[远程类型](../integrating/remote-types.zh-CN.md#显示远程页面)）。

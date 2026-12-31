# 给自己的网站加一个接收文档的接口

[English](blog-endpoint.md)

[文档](../types/docs.zh-CN.md)可以从页面直接发到你自己的博客或网站（见[把文档发到博客或网站](../send.zh-CN.md#博客或网站)）。为此网站要有一个小接口：
几个请求，能收文件，能收文章。这一页讲的就是这个接口，可以原样交给你的编程 Agent：

> 读这一页，给我的网站加上它描述的接口，做到“建议”这一级。做好以后告诉我，在 Open Artifacts 里要填什么，怎么检查。

这个接口就是 [Micropub](https://www.w3.org/TR/micropub/)，W3C 的正式推荐标准，所以别的 Micropub 应用也能往同一个接口发文章。Open Artifacts
只多加了一样东西，而且可以不写：一段[网站的说明](#网站的说明)，写明你的网站收什么。有些网站本来就支持 Micropub（见[后文](#本来就支持-micropub-的网站)）。

网站要有能回答请求的服务端。只由静态文件组成的网站（Hugo、Hexo、没有服务端的 Astro）没有，可以改用[自己电脑上的一个程序](send-program.zh-CN.md)，
把文章直接写进网站的文件夹。

## 发一篇文档时发生什么

```text
1  GET  <接口>?q=config            文件传到哪里，网站收什么（保留 10 分钟）
2  GET  <接口>?q=source&url=…      只在更新前：那篇还在不在，在网站上改过没有
3  POST <媒体接口>   file=…        每张图片、每个视频各一次  → 201，地址在 Location 里
4  POST <接口>                     新建或更新文章            → 201，地址在 Location 里
5  GET  <接口>?q=source&url=…      记下文章现在的样子，下次更新前拿来比较
```

所有请求都从用户自己的电脑发出，带着你给的令牌，不经过 Open Artifacts 的服务器。请求不是网页发的，所以接口不需要 CORS 响应头。

## 三个级别

| 级别 | 网站要做的 | 做了之后 |
| --- | --- | --- |
| **最少** | 检查令牌。`q=config` 回答 `media-endpoint`。能收文件。能用 JSON 新建文章。 | 文档连同图片变成网站上的文章 |
| **建议** | `post-status: draft` 的文章不让读者看到。回答 `q=source`。支持 `action: update`，标题变了地址也不变。 | 公开之前可以先看一遍。以后更新的是同一篇，在网站上改过的内容不会没问过就被覆盖 |
| **可选** | 写上[网站的说明](#网站的说明)。支持 `Idempotency-Key`。有自己的字段。 | 图片按网站收的格式和大小来，表单只显示用得上的字段，同一篇不会建两次 |

不支持草稿的网站，有一件事不能省：[写明不支持草稿](#草稿)。不然用户本来只想先看看，文章却直接公开了。

### 能用的最小版本

下面是“最少”这一级。只要框架的路由接收 `Request`、返回 `Response`，就能用。把它放在 `/micropub` 和 `/micropub/media` 两个地址上。
`site` 由你提供：

- `url`：网站地址，如 `https://example.com`；
- `token`：令牌，从环境变量里读；
- `saveFile(bytes)`：保存文件，[按内容判断类型，自己起文件名](#安全)，返回文件的地址；
- `savePost({title, html, markdown})`：保存文章，返回文章的地址。

```js
import { createHash, timingSafeEqual } from 'node:crypto';

const hash = (text) => createHash('sha256').update(text).digest();
const refuse = (status, error, error_description) => Response.json({ error, error_description }, { status });
const made = (location) => new Response(null, { status: 201, headers: { location } });

export async function micropub(request, site) {
  const token = /^Bearer +(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) return refuse(401, 'unauthorized', 'Send the token as Authorization: Bearer <token>.');
  if (!timingSafeEqual(hash(token), hash(site.token))) return refuse(403, 'forbidden', 'This token is not accepted.');

  const { pathname, searchParams } = new URL(request.url);
  if (request.method === 'GET') {
    if (searchParams.get('q') !== 'config') return refuse(400, 'invalid_request', 'Only q=config is answered.');
    return Response.json({
      'media-endpoint': `${site.url}/micropub/media`,
      // 它收到就公开，不能更新，也不收视频，所以照实写明。
      'open-artifacts': { v: 1, properties: [], update: 'none', videos: false },
    });
  }
  if (pathname.endsWith('/media')) {
    const form = await request.formData().catch(() => undefined);
    const file = form?.get('file');
    if (!file || typeof file === 'string') return refuse(400, 'invalid_request', 'One part named file is needed.');
    return made(await site.saveFile(new Uint8Array(await file.arrayBuffer())));
  }
  const body = await request.json().catch(() => undefined);
  const title = body?.properties?.name?.[0];
  const content = body?.properties?.content?.[0];
  if (!title || !content?.html) return refuse(400, 'invalid_request', 'A post needs a name and content.');
  return made(await site.savePost({ title, html: content.html, markdown: content.value }));
}
```

三个级别都做全的例子，见[示例服务端](#示例服务端)。

## 每个请求

每个请求都带着令牌：`Authorization: Bearer <令牌>`。先检查它，再读请求里的其他内容。

### `GET ?q=config`：网站收什么

```http
GET /micropub?q=config HTTP/1.1
Host: example.com
Authorization: Bearer 5f0c…
Accept: application/json
```

```http
HTTP/1.1 200 OK
Content-Type: application/json

{"media-endpoint": "https://example.com/micropub/media"}
```

`media-endpoint` 要写完整地址，同样必须是 `https`。它可以在另一个域名上，那个域名会收到同一个令牌：测试连接时，Open Artifacts 会把这个域名显示给用户，
以后域名变了就停下来。不写 `media-endpoint`，带图片的文档就发不了，视频只留下名字。

这个请求也要检查令牌。测试连接只发这一个请求，你在这里拒绝错误的令牌，用户才能在测试时发现填错了。

只回答 `{}` 也可以。旁边还可以放你自己的其他内容，其中两项 Open Artifacts 会用到：

- `post-types`：`article` 的 `properties` 里有 `post-status`，说明网站支持[草稿](#草稿)。
- `"destination": [{"uid": "https://example.com/en", "name": "English"}, …]`：多于一个时，表单里会多一项，让用户选发到哪个博客，
  选中的以 `mp-destination` 发来。

### `POST` 到媒体接口：传一个文件

```http
POST /micropub/media HTTP/1.1
Host: example.com
Authorization: Bearer 5f0c…
Content-Type: multipart/form-data; boundary=----b1

------b1
Content-Disposition: form-data; name="file"; filename="picture-9f2c1e07ab34d1c8.png"
Content-Type: image/png

…文件内容…
------b1--
```

```http
HTTP/1.1 201 Created
Location: https://example.com/media/0b7c9a1e-6f0d-4a52-9c55-5a3f3c1d2e90.png
```

文件一个接一个地传。更新文章时，没变过的文件不会重传，所以它的地址要一直能打开。回 `202` 和回 `201` 一样。

文件传完之后发送才失败的话，下次发送会直接用这些文件。它先用 `HEAD` 请求每个地址，不带令牌；只有回 `200`、并且 `Content-Type` 和文件一致，才算还在，否则重新传。
地址要在你的接口或媒体接口所在的域名上，或者是一个公开的 `https` 地址。

有些框架会拒绝别处发来的表单（CSRF 检查）。这个请求没有 `Origin` 头，也会被拒绝，请把这个地址排除在外，它有令牌保护。另外看看你的托管平台对请求大小的限制，
有的只有几 MB，把真正放得下的大小写进 `maxBytes`。

### `POST`：新建一篇文章

```http
POST /micropub HTTP/1.1
Host: example.com
Authorization: Bearer 5f0c…
Content-Type: application/json
Idempotency-Key: "d6b1c1de-52a1-4c55-8f0c-0e6c1f7a3b11"
```

```json
{
  "type": ["h-entry"],
  "properties": {
    "name": ["给博客写一个接口"],
    "summary": ["四个请求，一个下午。"],
    "content": [
      {
        "html": "<p>正文……</p>\n<figure><img src=\"https://example.com/media/a1.png\" alt=\"每月访问量\"></figure>",
        "value": "正文……\n\n![每月访问量](https://example.com/media/a1.png)\n"
      }
    ],
    "category": ["协议", "写作"],
    "featured": ["https://example.com/media/cover.jpg"],
    "mp-slug": ["blog-endpoint"],
    "post-status": ["draft"]
  }
}
```

```http
HTTP/1.1 201 Created
Location: https://example.com/posts/blog-endpoint
Content-Type: application/json

{"url": "https://example.com/posts/blog-endpoint", "preview": "https://example.com/posts/blog-endpoint?preview=8c1f…"}
```

- 必须有 `Location`，以后更新靠它找到这篇文章。正文可以不写。草稿的地址还打不开时，可以在 `preview` 里给一个能看到它的地址，带一段猜不到的密钥，
  用户点**打开**时去的就是这里。
  文章公开之后，这个地址也要能打开，因为用户手里的链接不会变。
- 文章要过一会儿才建好时（比如网站要重新生成静态文件），回 `202`，同样要有 `Location`。
- 不认识的属性直接忽略。规范就是这样要求的，同一篇文档才能发到各种网站。
- `mp-slug` 是用户希望用在地址末尾的短名。先清理一遍，重名时换一个。

### `GET ?q=source&url=…`：文章现在的内容

```http
GET /micropub?q=source&url=https%3A%2F%2Fexample.com%2Fposts%2Fblog-endpoint HTTP/1.1
Host: example.com
Authorization: Bearer 5f0c…
Accept: application/json
```

```http
HTTP/1.1 200 OK
Content-Type: application/json
```

```json
{
  "type": ["h-entry"],
  "properties": {
    "name": ["给博客写一个接口"],
    "summary": ["四个请求，一个下午。"],
    "content": [{ "html": "<p>正文……</p>", "value": "正文……\n" }],
    "category": ["协议", "写作"],
    "post-status": ["draft"],
    "published": ["2026-12-30T16:00:00Z"],
    "updated": ["2026-12-30T16:00:00Z"]
  }
}
```

Open Artifacts 在发送完成后问一次，下次更新前再问一次。`name`、`summary`、`content` 或 `updated` 和上次不一样，就说明有人在网站上改过这篇文章，
替换之前会先问用户。所以：

- 回答**现在存着的内容**，在网站后台改过的也要算进去；
- 文章改了才更新 `updated`，没改就别动它；
- `content` 里不要放每次都不一样的东西，比如一小时就过期的签名地址。

文章不存在时，按规范回 `400` 和 `invalid_request`，回 `404` 也可以。这时不会再去更新，用户可以改为新建一篇。规范还允许用 `properties[]=…` 只要其中几个属性，
别的 Micropub 应用会用到。

### `POST`，带 `action: update`：更新同一篇

```json
{
  "action": "update",
  "url": "https://example.com/posts/blog-endpoint",
  "replace": {
    "name": ["给博客写一个接口（第二版）"],
    "content": [{ "html": "<p>新的正文……</p>", "value": "新的正文……\n" }],
    "mp-slug": ["blog-endpoint"]
  },
  "delete": ["summary"]
}
```

```http
HTTP/1.1 204 No Content
```

- `replace` 用新的值换掉这个属性原来的值。`delete` 是数组时，去掉整个属性。没提到的属性保持不变。
- 规范里还有 `add`，以及对象形式的 `delete`（`{"category": ["写作"]}` 表示去掉一个标签）。Open Artifacts 不发这两种，要兼容别的应用就一起做上。
- **地址不要变。**别处已经有链接指向这篇文章，标题改了，链接也应该还能打开。有些网站会按新标题重新起地址，所以标题变了的时候，Open Artifacts 会用 `mp-slug`
  带上原来的短名。地址非变不可时，回 `201`，把新地址写进 `Location`。
- 更新里从不带 `post-status`：文章公不公开，在网站上决定。

### 出错时

状态码 400 或以上，正文是 JSON：

```json
{ "error": "invalid_request", "error_description": "图片超过了 5 MB。" }
```

`error` 用规范里的几个代码：`unauthorized`（401，没有带令牌）、`forbidden`（403，令牌不对）、`insufficient_scope`（401，令牌没有这项权限）、
`invalid_request`（400）。用户会看到 `error_description`，注明是你的网站说的，最多 300 个字符。所以请写给用户看：哪里不对，上限是多少。

## 网站的说明

放在 `q=config` 的回答里，键名是 `open-artifacts`。别的 Micropub 应用会忽略它。除了 `v`，都可以不写。哪一项写错了，就当没写那一项，其余的照常有效。

```json
{
  "media-endpoint": "https://example.com/micropub/media",
  "open-artifacts": {
    "v": 1,
    "label": "我的博客",
    "body": "markdown",
    "pictures": { "types": ["image/png", "image/jpeg", "image/webp"], "maxBytes": 5242880, "maxWidth": 2000 },
    "videos": { "types": ["video/mp4", "video/webm"], "maxBytes": 26214400 },
    "titleMax": 120,
    "properties": ["summary", "category", "featured", "mp-slug", "post-status"],
    "update": "replace",
    "idempotency": true,
    "fields": [
      { "name": "series", "label": "系列", "type": "choice", "choices": [{ "id": "notes", "label": "笔记" }] }
    ]
  }
}
```

| 字段 | 含义 | 不写时 |
| --- | --- | --- |
| `v` | 版本，写 `1`。写别的版本，整段说明都不读 | 整段说明都不读 |
| `label` | 这个目标显示的名字，最多 80 个字符。用户自己起的名字优先 | 网站的域名 |
| `body` | 你用哪一份正文。`html`：不发 Markdown。`markdown`：两份都发，并告诉用户哪些内容 Markdown 表达不了 | 两份都发 |
| `pictures` | `types`（`image/png`、`image/jpeg`、`image/gif`、`image/webp` 里的几种）、`maxBytes`、`maxWidth`（像素）。`types` 必须写，没写的上限按默认值算。图片会转换、缩小到符合要求 | PNG、JPEG、GIF，每张最大 2 MB、宽 2160 像素 |
| `videos` | `types`（`video/mp4`、`video/webm`，必须写）和 `maxBytes`；不收视频就写 `false`。视频不会转换，不符合要求的只留下名字 | 每个视频都试着传，你拒绝的只留下名字 |
| `titleMax` | 标题最多几个字符 | 不限 |
| `properties` | `summary`、`category`、`featured`、`mp-slug`、`post-status` 里你用到哪几个，表单只显示这些。写了这一项却没有 `post-status`，就表示[不支持草稿](#草稿) | 表单全部显示，草稿支不支持算作不确定 |
| `update` | `none`：不能更新，每次发送都新建一篇 | `replace` |
| `idempotency` | `true`：支持 [`Idempotency-Key`](#同一篇发了两次) | `false` |
| `fields` | 表单里另外要问的内容，最多 40 项：`[{name, label, type, format?, required?, maxLength?, help?, choices?, newOnly?}]`。`type` 是 `text`、`textarea`、`picture`、`switch` 或 `choice`（带 `choices: [{id, label}]`）。`format: "url"` 表示这个 `text` 必须是网址。`newOnly: true` 表示只在新建时有用：更新时不显示，也不发送 | 没有自己的字段 |

你自己的字段按 `name` 放在 `properties` 里，和其他属性一样是数组：文字，选项的 `id`，开关的 `true` 或 `false`，图片上传后的地址。名字以字母开头，
可以有字母、数字、`-` 和 `_`，最多 40 个字符。下面这些名字已经有用处，不能用：`type`、`name`、`content`、`summary`、`category`、`featured`、`published`、
`updated`、`url`、`uid`、`photo`、`video`、`audio`、`post-status`、`h`、`q`、`action`、`access_token`，`mp-` 开头的名字，还有表单里已经有的 `title`、`digest`、`tags`、`cover`、`slug`、
`publish`、`destination`。

**你要检查什么，就写进说明里。** 等你的接口拒绝文章时，文件已经传完了。写在说明里的会提前检查：`titleMax`、`maxLength`、`required`，还有原文链接这类字段的 `format: "url"`。

**字段的名字和文档的属性一致，就会自动填好。** 文档自己的属性会填进同名的字段，用 `name` 或 `label` 都能对上（见[自动填好的内容](../send.zh-CN.md#自动填好的内容)）。原文的链接和标题请叫 `source-url` 和 `source-title`：正文里有“原文：[标题](https://…)”这样一行时，也会从那里取。`switch` 不会自动填。

说明只决定表单长什么样、内容怎么转换，要不到别的东西。它会保留 10 分钟，点**测试**会重新读一次。

## Open Artifacts 发什么

| 属性 | 内容 | 什么时候有 |
| --- | --- | --- |
| `name` | 标题 | 新建时；更新时标题变了才有 |
| `content` | 一个对象：`html`，以及同一份正文的 Markdown，放在 `value` 里 | 每次都有；`body` 是 `html` 时没有 `value` |
| `summary` | 摘要 | 填了才有 |
| `category` | 标签 | 有标签才有 |
| `featured` | 封面图的地址，就是你的媒体接口返回的那个 | 选了封面才有 |
| `mp-slug` | 地址末尾的短名 | 填了才有；更新时标题变了也会带上 |
| `post-status` | `draft` 或 `published` | 只在新建时；网站写明不支持草稿就不发 |
| `mp-destination` | 某个博客的 `uid` | 只在新建时，而且有几个博客可选 |
| 你自己的字段 | 一律是数组 | 填了才有 |

从不发 `photo`、`video`、`audio`：不少网站看到它们，会把文章当成照片帖或视频帖。图片和视频只出现在正文里。也不发 `published`，日期由你的网站定。

**HTML** 只有标签，样子由你的样式表决定：`h1` 到 `h6`、`p`、`blockquote`、`hr`、列表、`table`（可能有合并的单元格）、`figure`、带 `alt`、`width` 和 `height`
的 `img`、`figcaption`、`a`、`strong`、`em`、`mark`、`code`。没有 `style` 属性，没有脚本。`class` 和 `id` 只用在两处：代码块的 `class="language-…"`，还有脚注。
文档正文里有一级标题时，所有标题都降一级，把 `h1` 留给文章标题。任务写作 `<li><input type="checkbox" disabled checked> …`。

**Markdown** 是 CommonMark，加上 GitHub 的表格、任务列表和删除线，脚注写作 `[^1]`。里面没有 HTML 标签，因为有些建站工具会把它们丢掉。所以高亮只留文字，
合并的单元格把内容放在第一格。

**图表、示意图和公式**在两份正文里都是图片。

**视频**和图片一样，先传到你的媒体接口。在 HTML 里固定写成

```html
<video src="https://example.com/media/v1.mp4" controls preload="metadata"><a href="https://example.com/media/v1.mp4">▶ its name</a></video>
```

Markdown 没有视频语法，写成一个链接：`[▶ its name](https://example.com/media/v1.mp4)`。YouTube 视频是封面图加链接。

另外：

- 文章只用 JSON 发，只有文件用表单；
- 不跟随重定向，不然令牌会被带到别处。接口地址要填准，末尾有没有斜杠也算；
- 必须是 `https`，只有本机（`localhost`、`127.0.0.1`）可以用 `http`；
- 新建文章的请求不会自己重发，除非你写明支持 [`Idempotency-Key`](#同一篇发了两次)。其他请求（比如传文件）遇到断线，或者你回了 `502`、`503`、`504`，
  会再试一次。

### 同一篇发了两次

新文章发出之后连接断了，谁也不知道它建好没有。所以每次新建都会带上 `Idempotency-Key` 请求头，每篇一个不同的值。

你把这个值和它建的那篇文章一起记下来，留一天左右。再次收到时不要新建，照第一次那样回答。做到这一点之后，写上 `idempotency: true`，没等到回答时，
同一个请求就会带着同一个值再发一次。这个请求头还是
[IETF 的草案](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/)，不是正式标准。

## 你的回答对用户意味着什么

| 你的回答 | Open Artifacts 怎么做 |
| --- | --- |
| 新建回 `201` 或 `202`，有 `Location` | 完成，给出文章链接。`202` 会说明网站还要一点时间 |
| 新建回了成功却没有 `Location`，或者回答看不懂 | 提示文章可能已经建好，先去看一眼再重发 |
| 更新回 `200`、`202` 或 `204` | 完成，地址不变 |
| 更新回 `201`，有 `Location` | 完成，记住新地址 |
| `400` | 提示网站拒绝了，附上你的 `error_description` |
| `401`、`403` | 提示令牌不对，或者没有这项权限 |
| 图片回 `413`，或被别的原因拒绝 | 在新建文章之前停下，说明是哪个文件 |
| 视频被拒绝（格式、大小，或不收视频） | 继续发送，正文里留下视频的名字，结果里列出少了哪几个 |
| `429` | 提示稍后再试 |
| 重定向 | 停下，显示它指向哪里，让用户改正地址 |
| 新建时回 `5xx`，或者断线 | 提示文章可能已经建好，先去看一眼。除了 `Idempotency-Key` 那种情况，不会重发 |
| 以前能查到的文章，`q=source` 查不到了，或者更新回 `404`、`410` | 提示上次那篇已经不在，可以新建一篇 |
| `q=source` 的内容和上次不同 | 替换之前先问用户 |

## 草稿

用户发文章，多半想先在网站上看一眼再公开。能不能放心这样做，取决于你的网站怎么说：

| 网站怎么说 | 写在哪里 | 发送时怎么做 |
| --- | --- | --- |
| 支持草稿 | 说明的 `properties` 里有 `post-status`，或者标准的 `post-types` 里 `article` 有它 | 发 `post-status: draft`，除非用户打开**直接发布** |
| 不支持 | 说明里写了 `properties`，但没有 `post-status` | 用户打开**直接发布**才能发送，而且不带 `post-status` |
| 没说 | 上面两种都没有 | 照样发 `draft`，但会提醒用户文章可能直接公开 |

**不理会 `post-status` 的网站，收到文章就会公开。**这并不违反规范，因为规范要求忽略不认识的属性，可是用户要等文章公开了才会发现。你的网站如果是这样，
请写明：`"properties": ["summary", "category"]`，只列你用到的。

草稿只有作者能看到：不出现在列表、订阅源、站点地图和搜索里，没有登录、也没有预览密钥的人打开它的地址，得到的是 `404`。

## 安全

- **清理 HTML。**存下来或显示之前，用现成的清理库过一遍，就像对待读者的评论。这份 HTML 是人或 Agent 在别处写的，能证明它来自你的只有令牌。允许[上面列出的标签](#open-artifacts-发什么)、
  `src` 指向你自己媒体地址的 `video`、禁用的复选框，以及 `class="language-…"`。也可以不用 HTML，从 Markdown 生成页面，并关掉其中的原始 HTML。
- **令牌**要随机、够长（`openssl rand -hex 32`），只给这一个用途，不改密码也能单独作废。放在环境变量或托管平台的密钥设置里，不要写进代码仓库。
  比较时用固定时间的比较函数。只从请求头里读，不要写进日志。
- **按文件开头的字节判断类型**，不要相信文件名和 `Content-Type`。只收图片和视频。SVG 和 HTML 文件在主域名下打开时可以运行脚本，两种都要拒绝，Open Artifacts 也从不发它们。
  文件名自己起，用随机的。返回文件时带上 `X-Content-Type-Options: nosniff`，有条件就放在单独的域名上。
- **外面来的名字不能直接当路径用**，包括 `mp-slug`、标题和文件名。
- **限制大小**，在读完整个请求之前就检查。两份正文加起来最多 8 MB。
- **只用 `https`**，因为每个请求都带着令牌。
- **不要去下载请求里的地址**，图片已经在你的媒体接口那边了。

## 试一试

把网站设成一个发送目标。在 Open Artifacts 里打开**设置 → 发送目标 → 添加目标**，选**博客或网站**，填上接口地址和令牌。也可以在终端里：

```bash
open-artifacts send targets add my-blog --provider micropub --set endpoint=https://example.com/micropub --secret-env BLOG_TOKEN
open-artifacts send targets test my-blog
open-artifacts send targets check my-blog
```

`--secret-env` 只保存变量的名字，每次用时由 daemon 从自己的环境变量里读。用 `--secret-stdin` 则从标准输入读取令牌，存进这台电脑的密钥库。目标要由用户本人来设置：
在 Agent 的会话里运行这几条命令会被拒绝，Agent 应该请你来运行。

**`test`** 只问 `q=config`，不留下任何东西。它会说出网站的名字、文件传到哪里、支不支持草稿，但说不准这个令牌能不能发文章。

**`check`** 是给写接口的人用的。它传几个文件，新建一篇标题写明是测试的文章，读出来，再更新，每一步打印一行：通过、不支持，或者不对，以及看到了什么。
**这篇文章会留在网站上**，请自己到网站上删掉。没有说明支持草稿的网站，这篇可能会公开，所以要加上 `--publish` 才会继续。

| 步骤 | 检查什么 |
| --- | --- |
| `config` | `q=config` 的回答，以及里面的说明 |
| `token` | 错误的令牌会不会被拒绝 |
| `picture`、`video` | 往媒体接口传一个小文件，地址能不能打开 |
| `create` | 新建文章，以及它的 `Location` |
| `draft` | 读者能不能看到草稿 |
| `source` | `q=source` 返回的是不是刚发的内容 |
| `update` | 更新之后文章变了没有 |
| `address` | 标题变了，地址是不是还一样 |
| `missing` | 查一篇不存在的文章时怎么回答 |

都通过之后，发一篇真的文档：`open-artifacts send <作品> --to my-blog`。

## 示例服务端

[`examples/blog-endpoint`](../../examples/blog-endpoint/README.md) 是一个小博客，只有一个 Node 文件，没有依赖。三个级别它都做了，每篇文章是一个文件夹，
里面有 `index.md` 和 `index.html`。它自带的测试会把这一页上的请求都发一遍。在自己电脑上运行它，可以看到收到的内容是什么样：

```bash
BLOG_TOKEN=$(openssl rand -hex 32) node examples/blog-endpoint/server.mjs
```

## 本来就支持 Micropub 的网站

这些网站不用写代码。下面的内容是 2026 年 12 月从它们的源码或文档里读到的，还没有用 Open Artifacts 实际连过。

| 网站 | 接口和令牌 | 要知道的 |
| --- | --- | --- |
| **WordPress**，装上 [Micropub](https://wordpress.org/plugins/micropub/) 和 [IndieAuth](https://wordpress.org/plugins/indieauth/) 两个插件 | `https://<网站>/wp-json/micropub/1.0/endpoint`。令牌由 IndieAuth 生成，要有新建、更新和上传文件的权限 | 它支持草稿，但没有写明，所以发送前会有提醒。更新时不理会 `post-status`。超过 PHP 上传上限的文件会被拒绝，没改过设置的话是 2 MB |
| [**Indiekit**](https://getindiekit.com/) | `https://<网站>/micropub`，加上它给你的令牌 | 它写明支持草稿。它回 `202`，网站重新生成之后才能看到文章。配置了视频这一类文章才收视频 |
| [**Micro.blog**](https://micro.blog/) | `https://micro.blog/micropub`，加上账号里生成的应用令牌 | 只读过它的帮助页。它支持草稿，会给出 `preview` 地址。收不收 `{"html": …}` 形式的正文，收不收视频，还不清楚 |

## 另见

- [把文档发到公众号、飞书、Google Docs 或你的博客](../send.zh-CN.md)：从发送的人这边看是什么样。
- [编写发送文档的程序](send-program.zh-CN.md)：网站没有服务端，或者对方不会支持 Micropub 时用它。
- [Micropub](https://www.w3.org/TR/micropub/) 和它的[扩展](https://indieweb.org/Micropub-extensions)（`post-status`、`mp-slug`、`mp-destination`）。

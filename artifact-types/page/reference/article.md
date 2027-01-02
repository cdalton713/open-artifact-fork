# An article for a WeChat Official Account

Read this when the person wants a page's content in their WeChat drafts (微信公众号草稿箱), usually a long article with
animated SVG. Only the part you mark is sent; the rest of the page (a toolbar, a note, a preview frame) stays here.

## Mark the part

```html
<main data-oa-article data-title="…" data-digest="…" data-cover="images/cover.png">
  <section style="…">…</section>
</main>
```

- **Exactly one element** of `index.html` has `data-oa-article`, written in the source, not added by a script. With none
  or two, the page cannot be sent.
- What is sent is what the element holds once the page has run. When a script fills it, write `aria-busy="true"` on it
  in the source and remove that when the content is complete: it is waited for, 10 seconds at most, and a part that is
  still busy then is not sent. When making the content fails, leave the element empty: an empty part is never sent.
- `data-title` (else the artifact's title, at most 64 characters), `data-digest` (the summary, at most 120; else the
  first words) and `data-cover` (a PNG or JPEG file of the folder, by relative path; else the first picture) fill in the
  form. WeChat takes no article without a cover.
- Pictures are files of the folder by relative path, or uploads (`/_blob/<id>`), in `<img src>`, `<image href>` or an
  inline `background-image: url(…)`. They go to WeChat and their addresses are replaced. An `https://mmbiz.qpic.cn/…`
  address stays as it is.

## What WeChat keeps

Everything is inline: `style` attributes on `<section>`, `<p>`, `<span>` and `<img>`, and inline `<svg>` with shapes,
`<text>`, `<image>` and the animations `<animate>`, `<animateTransform>`, `<animateMotion>` and `<set>`.

| Leave out | Use instead |
| --- | --- |
| `<style>`, `class`, `<script>`, `onclick` and the like | inline styles; SVG animation |
| `id`, and all that names one: `url(#…)`, `href="#…"`, `begin="a.end"` | times from the start (`begin="1.2s"`) or a touch (`begin="click"`) |
| gradients, `<filter>`, `<mask>`, `<clipPath>`, `<pattern>`, `<use>`, `<foreignObject>` | flat shapes, repeated markup, or a picture |
| animating `fill-opacity`, or a picture's address | animate `opacity`, of two pictures one over the other |
| `xlink:href` | `href` |
| `data:` and remote pictures; SVG, WebP or GIF files | PNG or JPEG files in the folder |
| a picture over 1 MB, a text of 1 MB or 50,000 characters | smaller ones, less markup |
| `<iframe>`, `<audio>`, `<video>`, `<mpvoice>` | nothing: the person adds those in WeChat's editor |

These rules come from the test notes of [xiaoer-wx-svg](https://github.com/Jane-xiaoer/xiaoer-wx-svg) by Jane-xiaoer.

## Check it, then send it

1. `Artifact {"action": "call", "url": "<url>", "name": "article"}` reads the part as it will be sent and answers
   `{article: {bytes, characters, pictures, counts, problems}}`. Each problem has `code`, `severity`, `message`, `count`
   and `sample`. Fix every `error`: WeChat removes that, refuses it or shows it broken. A `warning` (`id`, `class`) only
   loses what has no effect there. `counts` is how many `svg`, `animate`, `animateTransform`, `animateMotion`, `set` and
   `image` there are.
2. Look at the page with `snapshot`, about 400 wide, and with `after_ms` to see the animation under way.
3. Send only when the person asks: `read` lists their accounts in `send_targets`, then `call` `send` with
   `{"to": "<to>"}`. The draft waits for the person, who looks at it on a phone and publishes it.
4. After an animated SVG, the draft is read back. Tell the person any `notes` in the answer, such as
   `Left out: SVG animate element (2).`

`article` and sending need Chrome, Chromium or Edge and run on this computer only.

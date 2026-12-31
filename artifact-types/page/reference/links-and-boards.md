# Links into a page, whiteboards and thumbnails

Read this before you give a page views that a link can open, make a page work with the whiteboard it is shown on, or
add a thumbnail.

## Views a link can open

A page reopens where the person had scrolled to; to show them a part, link to it with its `#id`.

A plain `#name` on the page's address is the page's own: the Shell's address follows `location.hash`, and opening
the artifact with `#name` gives the page that hash. Route on it only when the page has several views worth
bookmarking or sending (a tab, a step, a region): name each with ASCII letters, digits, `.`, `_`, `~` and `-`
(`#q3-costs`), and on load and on `hashchange` show the view `location.hash` names, or the first view when it names
none. Everything else stays in the page. `#comment-…`, `#sidebar`, `#settings`, `#customize`, `#upgrade` and `#downloads` are the Shell's;
`#/path`, `#key=value`, `pushState` paths and query strings do not travel. The hash shows in history and in copied
links: never put a key, a token or a private value in it.

## Shown on a whiteboard

A whiteboard can show the page in place of its link card. Only when the person asks for a page that works with its
board, have it ask to be connected: a card you write can connect it (the whiteboard type's live reference), else the
person sees **Connect to board** over it. The page then gets the board's open page as an embed with `"board": "change"`
does (that type's embeds reference). Ask once per load, from a script at the end of the page:

```js
const link = new MessageChannel();
let board = null, asked = 0;
link.port1.onmessage = ({ data }) => {
  if (typeof data.ping === 'number') link.port1.postMessage({ kind: 'echo', n: data.ping });
  else if ('copy' in data) { board = data.copy === null ? null : { ...JSON.parse(data.copy), self: data.self, canChange: data.canChange }; draw(); }
  else if (typeof data.answered === 'number') done(data.took === true);
};
parent.postMessage({ boardEmbed: 'port', want: true }, '*', [link.port2]);
addEventListener('pointerdown', (event) => link.port1.postMessage({ kind: 'press', age: performance.now() - event.timeStamp }), true);
// From a click handler, while board?.canChange: link.port1.postMessage({ kind: 'change', edits: JSON.stringify(edits), nth: ++asked });
// To bring an item into view: link.port1.postMessage({ kind: 'show', id });
```

`board` stays `null` outside a board, until the person connects the page and after they disconnect it, so the page
must work without it. The board takes a change only right after the person clicks or presses a key in the page.

## A thumbnail

- A thumbnail, only when the person asks for one: a PNG or JPEG of about 1200×630 (at most 1 MB) beside the page,
  named within the first 8 KB of the page's `index.html` by `<link rel="artifact-thumbnail" href="thumb.png">`, plus one with
  `media="(prefers-color-scheme: dark)"` for the dark scheme. Libraries (a site's shows no other picture) and share
  previews show it, until the person picks their own. Keep one the page already names.

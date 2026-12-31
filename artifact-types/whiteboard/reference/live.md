# A working page on the board

Read this before you put something on a board that people use where it stands: a poll, a counter, a calculator, a
prototype to click through, a panel that keeps count of the notes. Under a host it is an artifact of its own (type
`page`) and a link card that shows it.

Make it an `html` embed instead (`reference/embeds.md`) in these two cases:

- Standalone, with no Artifact tool to publish with.
- People the board is shared with have to use it on the board. A card shows its page only to the owner, on this
  computer; everyone else gets a plain card that opens the page, once it is shared with them as well.

## Making one

1. **The board first.** Write everything else, so there is something to read meanwhile. Keep an empty place for the
   card, inside the area you claimed.
2. **Then the page.** `Artifact {action: "publish", type_url: "open-artifacts://type/page", title}`, and one
   `index.html` in its folder with styles and script inline. Keep it small and quiet:
   - system fonts, nothing under 14px, both themes (`prefers-color-scheme`), and a layout that fills whatever
     window it is given;
   - no heading that repeats what the board says next to it;
   - with `prefers-reduced-motion: reduce`, everything already at its end state and nothing moving by itself;
   - **none of the board's words in its HTML or script.** Whoever wrote them would be writing code that runs. The page
     asks the board for them (below) and puts them in with `textContent`;
   - code somebody else wrote is read before it is published, and loses every address outside the page.
3. **Then the card**, in the place you kept:

```jsonc
{ "type": "link", "x": 0, "y": 0, "href": "open-artifacts://artifact/<id>", "title": "Note count",
  "preview": { "w": 560, "h": 360, "page": true } }
  // "page": true connects the page to the board. Leave it out when the page has no use for what is on the board
```

`w` and `h` are the card's size, 120 to 8,000 each; go no lower than 200 × 140. The card's title bar takes 56 of `h` and
the page has the rest, at its real size: count the rows it will show and give it the height, since whatever does not
fit waits below a scroll. `open-artifacts check` names a `preview` the board would drop or resize.

Say three things in your reply: that the page reads the board, or can change it; that it works there for the person
alone until they share it; and, for a page that sorts or counts, that it goes by words, colors, sections and votes,
never by what a note means. Grouping by meaning is your work: offer it.

## Changing one

Read the card first: anybody who can edit the board can point it somewhere else. When its `href` is the page you made
for this board, write to that artifact again and leave the card alone. When it is another one, or one you can't write
to, tell the person, and offer a new page on a new card.

Any other artifact (one that existed already, or was made for something else) gets a card without `"page": true`.
The person decides if it should see the board, with **Connect to board**.

## Reading and changing the board from the page

A connected page is told what is on the open board page, and told again after each change, so what it shows stays
right while people work; words copied into it would not. The page type's `links-and-boards.md` (`Artifact {action:
"read", type_url: "open-artifacts://type/page", path}`, `path` being that file under `reference/`), "Shown on a
whiteboard", has the script that opens the line to the board: copy it whole. It keeps `board` up to date, then calls
your `draw()`, and `done(took)` once the board has answered a change.

```js
const mine = () => board.items.filter((item) => ['note', 'shape'].includes(item.type) && !item.locked);
function draw() {
  row.disabled = !board?.canChange;
  say.textContent = board ? mine().length + ' to line up' : 'Not connected to a board';
}
const done = (took) => { say.textContent = took ? 'Lined up' : 'Nothing moved: something may be locked'; };
row.onclick = () => {
  let x = 0;
  const edits = mine().map((item) => { const to = { id: item.id, x, y: 500 }; x += item.w + 40; return to; });
  link.port1.postMessage({ kind: 'change', edits: JSON.stringify(edits), nth: ++asked });
};
draw();
```

- `board` has the board's `title`, its `items`, the card's own id (`self`) and `canChange`. It is `null` before the
  first copy, after a disconnect, and for someone who opened the page on its own, so the page has to make sense
  without it.
- What `items` hold, which fields an edit may name, and what adds or removes an item are the same as for an embed:
  `reference/embeds.md`, An embed that reads the board. People's stickies are `note`s and yours are `shape`s: take both.
  Sizes differ from one to the next, so step by the `w` or `h` of each.
- A change goes out from a click or key handler. The board takes it for a minute after the person last clicked or
  typed in the page, only while they are still in it, and only when they may edit the board. Wait for `done` before
  the next one.
- Limits: 200 edits and 24,000 characters in one change, 400 edits in a burst of clicks. Past them, ask for one more
  click after a pause. The board never applies part of a change.
- `link.port1.postMessage({ kind: 'show', id })` moves the view of whoever clicked to that item, whether or not they may
  edit.

**A board open to people from outside** (shared by link, or with something on it that a guest wrote) gives a page
nothing, and the card says it can't connect. When you know the board is shared like that, do the
counting or sorting yourself, straight on the board, and tell the person it stays as it was on that day.

## What people enter

A vote or an answer has to be there on the next visit. Two places keep it:

- the page's own `db`, declared with `capabilities: {"db": true}` when you publish it (the page type's
  capabilities reference);
- the board, in a `text` that the page adds next to what it is about. Never in a sticky or text somebody wrote:
  that would put words in their name.

## Embeds that are already there

Boards from before have `html` embeds, and people go on using them. Leave them as they are. When someone asks for a
change to one, make it as `reference/embeds.md` says. For anything bigger than a wording fix, suggest a page in its
place, and write that page fresh instead of copying a script you may not know the author of.

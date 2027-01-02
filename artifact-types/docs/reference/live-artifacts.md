# Another artifact shown in the doc

A deck, dashboard, board, sheet, motion piece, design canvas, page or another doc can show in the page itself, as it
stands now, in the place of the link that names it. There is no block for it and nothing to script: it is an ordinary
link, alone in its paragraph, whose address asks for it.

```markdown
Orders grew in every region but one.

[Orders by region](LINK?live=1#regions)

The north fell behind in May, when the depot moved.
```

`LINK` is the artifact's own address, `open-artifacts://artifact/<id>`: `Artifact {action: "list", scope: "all"}` and
the answer that made the artifact both give it. Take it from there, never from memory.

## The address

- `?live=1` shows the artifact as wide as the text, at the height its kind of page wants. `?live=640x360` sets both, in
  pixels; a `0` leaves that side to the page (`?live=0x480`). A person who drags an edge writes the size the same
  way: keep what you find there unless they ask you to change it.
- A page (an artifact of the type `page`) is as tall as what is in it, up to 2000 px, and follows it as it grows. For
  one that fills its window (`height: 100vh`), set the height.
- `#<part>` comes after the query and opens one part: `LINK?live=1#slide-~pricing` a slide by its id, a doc's heading
  as its links name it (`#next-steps`), a dashboard's card by the `id` of its `data-embeddable` element, any element of
  a page by its `id`. Of a page only that element shows, and under a heading's `id` its whole section. Letters, digits
  and `. _ ~ -`, at most 128: an address with a page's own route (`#/settings`) stays a plain link. Look the part up in
  the artifact first: one that isn't there leaves a line saying so in its place, or the whole dashboard.
- With no words of its own, write the address between angle brackets: `<LINK?live=1#slide-~pricing>`. Words are better:
  they are what is left of it in an export.

## Where it works

- A body paragraph at the top level of the tab, with that one link and nothing else in it. In a sentence, a heading, a
  list, a quote or a table cell the same address stays a link.
- Up to 50 in a tab. A doc is still there to be read: show the one thing the paragraph before it is about, and link
  the rest.
- An artifact shown in the doc shows none of its own, and a doc never shows itself. A design system stays a link.
- Put in as a suggestion, it is a link until the person accepts it.

Say in the text what the reader should see in it. It goes on changing after you write, so date any number you quote
from it.

## Putting one in, taking one out

Insert the link as a block of its own, with `"source": {"markdown": "[Orders by region](LINK?live=1#regions)"}`. For a
link that is there already, `replace` its paragraph with the same words and the new address; without `live` it is a
plain link again. People do both from the page: with the cursor in the link, **Show in page** or **Show as link** stands
beside it. `open-artifacts check <root>` has nothing to say about either form.

## Who sees it

- The person sees it on their own computer. Whoever opens the doc from a shared link, or on a site, gets the link in its
  place, and it opens only for those who may open that artifact: tell the person so when the doc is going to others.
- When the person may edit the doc, they can edit what it shows right there. That changes the artifact itself, wherever
  else it is used, and nothing in the doc. A doc or sheet can be edited at any part; a deck, board or design as a whole,
  or at one slide (`#slide-~<id>`, not its number) or page; a dashboard as a whole. The rest is there to look at and
  click through: a motion piece, a single dashboard card, and everything while the doc is in Viewing.
- A page works as it does by itself: its buttons, tabs and fields, and what it saves (a vote, an answer), which goes to
  the page and not to the doc. In Viewing, and for a person who may not edit the doc, it still works but saves nothing,
  unless its data is open to people who may only view it.
- Printed, exported (Word, PDF, Markdown, HTML, text) or sent on as an article, the doc has the link and not the
  artifact. When the picture has to be in the file, draw a chart in the doc instead (`charts.md`).

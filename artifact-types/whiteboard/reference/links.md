# Links to and from a board

Read this before you add a `link` card, link one element to another, or make something else (a deck, a doc, another
board) from what is on a board.

**Link back.** Anything you make from or for something on a board, even another board, keeps a link
back to the board in it, and on the board you add `{"type": "link", "x", "y", "href", "title", "kind"}`,
a card 320×56, next to that thing (for the whole board, under its title) and covering nothing. `href` is
the new artifact's address (`open-artifacts://artifact/<id>` under a host) or an `http(s)` URL.
Supply a `title` for the card to use when the host cannot resolve the destination. The optional `kind`
can be `whiteboard`, `design`, `design-system`, `slides`, `doc`, `sheet`, `dashboard`, `motion` or `web`.
A resolved local artifact supplies its current title and type. Leave `kind` out if you are unsure.
Each artifact gets one card, by its own item: never a second one for an artifact that has a card. Making
several, put each card by the item it belongs to, never stacked together or listed somewhere else, so people find
each one where they would look for it. A link card is wider than a block: move things to make
room for its 320×56, never resize them. What you make with no such address (a file, another folder) gets no card:
give its path in your reply instead. If you can't write to the board, say so and give the link in your reply.

## View another artifact in the page

When the host recognises a local document, slide deck, sheet, design, data or motion project, another board, or a
plain page, select its link card and use **Show in page**. **Show as card** collapses it. Ordinary web addresses stay
links, and so does a card of the board itself. On a board shown inside another artifact, every card stays a card.
Keep a preview's `w` and `h` under `preview` when you change a title.

The preview starts in view mode. **Allow edits** is for the person using the board. Leave that choice
alone in agent writes. It still takes permission to edit the linked artifact. A card whose address names one part of
an artifact (an artboard, a chart) only shows it, and so does a page or a film. A pasted copy with an unrecognised
source or a different destination needs a new choice.

A plain page shown this way can ask to read the board (the page type says how). **Connect to board**, over the
page or on its bar, lets it read the open page and change it like an embed with `"board": "change"`. For a page that
you did not make for this board that choice is the person's: write no `preview.page`, and keep the one there when you
change the link. A page you make for the board is connected by its card from the start: `reference/live.md`.

**Links on the board.** A link can point at an element of the same board: `#element=<id>`. A card
`{"type": "link", "x", "y", "href": "#element=<id>"}` (320×56, no `kind`; `title` only as a fallback) shows that
element's words and kind as they are now, and clicking it takes the view there; a picture's `href` and a text link
`[label](#element=<id>)` do the same. `#page-<id>` opens one of the board's pages instead (cards, mentions and
`"look": "page"` are in `reference/pages.md`). Use them for an index, a "see also" or a path through a large board, never for
something already in view next to it. `open-artifacts://artifact/<id>#element=<eid>` points at an element of another
board. When you remove an element, fix or remove the links to it: `open-artifacts check` warns about a link to an
element that is not on the board. A board's `view_url` with `#element=<id>` opens the page at that element: give
that when you point the person at one thing on a big board.

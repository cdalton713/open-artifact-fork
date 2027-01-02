# Tabs, the doc and dropdown lists

Tabs are `file`s in a batch, the doc is `project`, a tab's body is its `node`, and a dropdown list is an `enum`.
`$lid:<alias>` names what an earlier member of the same call made (`"$lid": "<alias>"` on that member); `$lid:p` is
the doc, and in a birth `$lid:f` is its first tab and `$lid:n` that tab's body. The answer's `lids` maps each alias
to the id it got, and `acks` holds one answer per member.

## In the birth

`batch` in the birth runs its members too. Dropdown lists and new tabs run before the markdown is read, so a chip
can name them by their `$lid`:

```json
"batch": [{"$lid": "status", "verb": "create", "object": "enum",
           "payload": {"name": "Status", "options": [{"name": "Open"}, {"name": "Interviewing"}, {"name": "Filled"}]}}]
```

with `"st": {"type": "dropdown", "enum": "$lid:status", "index": 1}` in `blocks`.

A birth with a second tab, the first one named, a link to the second, and a dropdown:

```json
{"name": "Hiring plan 2027",
 "doc": {"markdown": "# Hiring plan 2027\n\nHow we interview: <?oa block loop?>. Status: <?oa block st?>",
         "blocks": {"loop": {"type": "mention", "ref": "file/$lid:t"},
                    "st": {"type": "dropdown", "enum": "$lid:status", "index": 1}}},
 "batch": [
  {"$lid": "status", "verb": "create", "object": "enum",
   "payload": {"name": "Status", "options": [{"name": "Open"}, {"name": "Interviewing"}, {"name": "Filled"}]}},
  {"$lid": "t", "verb": "create", "object": "file", "payload": {"name": "Interview loop"}},
  {"verb": "create", "object": "node", "payload": {"parent": {"object": "file", "id": "$lid:t"},
    "markdown": "## Interview loop\n\nFour rounds: screen, craft, systems, team."}},
  {"verb": "update", "ref": {"object": "project", "id": "$lid:p"}, "payload": {"kind": "patch", "patch": [
    {"op": "set", "path": ["tabs", "$lid:f", "name"], "value": "Plan"}]}}]}
```

## On a doc that exists

`open-artifacts batch <root> <call>` takes the same members, as a list (or `{"batch": [...]}`): here a parent tab and
one nested under it.

```json
[{"$lid": "w", "verb": "create", "object": "file", "payload": {"name": "Candidates"}},
 {"$lid": "a", "verb": "create", "object": "file", "payload": {"name": "Ana Ruiz"}},
 {"verb": "create", "object": "node", "payload": {"parent": {"object": "file", "id": "$lid:a"},
   "markdown": "## Ana Ruiz\n\nStrong systems round."}},
 {"verb": "update", "ref": {"object": "project", "id": "$lid:p"}, "payload": {"kind": "patch", "patch": [
   {"op": "set", "path": ["tabs", "$lid:a", "subtabOf"], "value": "$lid:w"}]}}]
```

## Tabs

On desktop, the top-left menu has the **Show on page** switch. Use the pinned list or, when it is hidden,
the menu with the current tab's name to switch or create tabs. Each tab's **⋯** menu includes **Import file…**
and **Deleted tabs**. Creating or duplicating a second tab in the desktop editor turns on **Show on page**
when `display.tabsLocation` is unset.

The outline includes a heading in the first block and subsequent level 1–3 headings. It appears with at least
two tabs or two such headings in the current tab. It marks the reader's position as they scroll. With
**Show on page** enabled and enough room, drag the sidebar's edge to resize it and click the active tab
to toggle its headings. Otherwise, hover over or click the short lines at the left to see the expanded outline.

- The first tab is born as `Tab 1`. Once a doc has a second tab, name the first for what it holds (`Plan`,
  `Overview`), not the doc's title.
- `create file`'s `name` is a file name: no `/`, no spaces at the ends (`bad_name`). A tab shown with a slash
  ("Sources / raw data") is made with a plain name, then renamed by the patch.
- A new tab goes after the last one, with an empty body, so tabs made in reading order need no `order`; `create
  node` with `parent` (the tab) and `markdown` (and `blocks` for chips) gives it its first content. Link to a tab
  with a `mention` chip, `ref: "file/<tab id>"`, or with a link on words, `[words](#<tab id>)`.
- `open-artifacts delete <root> '{"ref": {"object": "file", "id": "<tab>"}}'` removes a tab; links and
  mention chips to it then lead nowhere, so mend them. It takes the tab (its `file`), never its body as a `node` (`tab_body`), and the last tab
  stays (`last_tab`): to start a tab over, replace what it holds. When open comment threads hang on the tab the
  delete is refused (`anchors_affected`, naming the threads): resolve or move them, or send `"payload":
  {"allowDetach": true}` to delete it anyway. The deleted tab's own subtabs are not deleted: they move up to the
  top level, so tell the person where they went.
- A deleted tab comes back with its name, body, history, comments and the subtabs deleted with it. `open-artifacts
  batch <root> '[{"verb": "read", "ref": {"object": "project", "id": "<doc id>"}, "payload": {"kind": "deleted"}}]'`
  lists them; `open-artifacts batch <root> '[{"verb": "create", "object": "file", "payload": {"undelete": "<tab id>"}}]'`
  restores one at its old place (`returnedTo`), or after the last tab when that place is gone. When that is refused
  (`unreadable` and the like), `{"copyOf": "<tab id>"}` in place of `undelete` adds its words as a new last tab with
  the same name, without its comments or history; the deleted tab stays in the list.

## The doc's patch

`{"verb": "update", "ref": {"object": "project", "id": "<doc id>"}, "payload": {"kind": "patch", "patch": [...]}}`,
each entry `{"op": "set", "path": [...], "value": …}` or `{"op": "delete", "path": [...]}`. The doc's id is `id`
in `read <root>` (or `$lid:p`).

- `["name"]` renames the doc. Rename it only when the person asks to. When the tab opens with a heading that reads
  as the old title, change that heading in the same turn.
- `["tabs", <tab>, "name"]` renames a tab; `["tabs", <tab>, "subtabOf"]` nests it under another (`delete` that
  path, or set `null`, to un-nest); `["tabs", <tab>, "order"]` moves it. Tabs sort by `order` as strings, and an
  order is letters and digits that does not end in `0`: to put a tab between two others, pick a key that sorts
  between theirs (between `V` and `k`: `a`; after `k`: `kV`).
- Set `["display", "tabsLocation"]` to `"left"` to turn on **Show on page**. Set it to `"menu"` or `delete`
  it to turn it off. The page's font and page-width controls write
  `headingFont`, `textFont` and `pageWidth` (`"wide"`, or `"default"`; set it only when asked) there too; `read <root>` shows the record as `display`. Each font is
  `sans`, `serif` or `mono`, or one most computers have: `arial`, `courier`, `georgia`, `helvetica`, `times`,
  `verdana`. `headingFont` sets headings 1 to 3; headings 4 to 6 and the body use `textFont`, on the page and in Word,
  PDF and HTML exports alike.
- `["properties", "<name>"]` sets what the doc says of itself beside its text, a text or a list of texts (`tags`,
  `summary`, `section`, `source-url`, …); `["properties"]` sets all at once; `delete` takes one or all out. `read <root>`
  shows them. They are not on the page: a send fills the fields of the same name with them. Set them when the person
  asks, or says how the doc is to be filed or sent.
- `["locked"]` set (to `{}`, or `{"note": "<why>"}`) locks the doc, and `delete` unlocks it. Only an owner may:
  you act for the owner; a page whose person isn't one is refused with `not_owner`. While it is locked, a patch of
  `["locked"]` alone is the only write that lands; anything else, a lock patch mixed with other entries included,
  is refused with `locked`. Every open page hears the lock at once and stops taking edits. Lock or unlock only when
  the person asks.

## Dropdown lists

The chip that shows a list's option in the text (`SKILL.md`, Chips):

| `type` | Where | Fields |
|---|---|---|
| `dropdown` | in text | `enum`: a dropdown list's id (or `$lid:<alias>`), `index`: the option (0-based), or `null` for none yet. |

- `create enum` adds one: `{"name", "options": [{"name"}, …]}`. `read <root>`'s `enums` lists each with its `id`
  and its options' names.
- `{"verb": "read", "ref": {"object": "enum", "id": "<list id>"}}` (in a batch, or as `open-artifacts read <root>
  '<that ref as {"ref": …}>'`) gives a list whole: each option's `name`, `order`, `disabled` and `color`.
- `{"verb": "update", "ref": {"object": "enum", "id": "<list id>"}, "payload": {"kind": "value", "value": {"name",
  "options"}}}` writes it whole. A dropdown chip names its option by position, so leave each option where it is:
  rename it in place, `"disabled": true` hides it from the picker (chips on it stay), and new ones go at the end;
  fewer options is refused (`enum_shrinks`). `order` sets where an option shows in the picker. Leave `color` out
  unless the person asks for one: an option without it is coloured by its name beside the others (Done green, Blocked
  red, 🟠 orange, Pass green once the list has Fail). It is one of `gray`, `sky`, `mineral`, `olive`, `pencil`,
  `orange`, `poppy`, `fig`, `plum`, or a plain name such as `green` or `red`. People add and edit options from a
  chip's picker too, so read the list right before you write it.

## A doc in another artifact's page

A page, or the page of a type people made, can show a doc live in one of its elements (`embed`, in the Page type's
capabilities reference) and be the place its text is written. When you build such a page:

- Name a tab by its id: the link `art_…#<tab id>` opens the doc at it, and `input: {"tab": "<tab id>", "tools":
  "writing"}` has the doc show that tab, change tab without loading again when the page names another, leave its own
  tab list out, and keep its toolbar, its mode and the save state in sight.
- The doc tells the page `{"doc": {"tab", "words", "documentWords", "rev", "saved", "state"}}` when it opens and as
  the person types. A link in the text can change the tab: have the page set its input's `tab` to the one told.
- Give each asking a mark, `"ask": <a short string or a whole number>`: the doc says it back as `asked`, so the page
  knows which asking a message is after, and a new mark opens the named tab again. When the doc has no tab by the id
  asked for, it stays where it is and the message has `missing` with that id: have the page say so.
- A list of scenes beside the text: `"heading"` in the input takes the doc to a heading of the tab (its id, or its
  place among the tab's headings from 0), and `"headings": true` has the doc tell `headings`, each
  `{id, level, words, punctuation}` with the length from it to the next heading, and `heading`, the id of the one
  the cursor is under. A heading the tab does not have is told as `missingHeading`. The headings' words are not in
  the message: the page reads them with `artifacts.info`, by the same ids. Have the page drop `heading` from its
  input when it changes tab for another reason.
- A page with its own button for asking its agent adds `"askAgent": false`, and the doc shows no Ask Agent of its
  own. Have `artifacts.watch` take `onError`, which hears when the doc can no longer be read.
- The page reads the tabs without showing the doc through `artifacts.info(<the doc's address>)`: `parts` holds each
  tab's `id`, `name`, `rev` and `words`, in the doc's order, and its `headings` (`id`, `level`, `text`) with the
  length under each.

You read the same lengths with `read` on the doc and `"payload": {"kind": "count"}`: `{id, name, head, updated, words,
punctuation, tabs: [{id, name, subtabOf?, rev, words, punctuation}]}`. `punctuation` is how many of the words are
punctuation marks; `words - punctuation` is the length without them. A length counts each Chinese or Japanese character and punctuation mark as one
and each Western word or number as one; a date chip is one word, and text suggested for insertion is not counted.
With `"payload": {"kind": "count", "headings": true}` each tab also has `headings: [{id, level, text, words,
punctuation}]`: its headings in order (those that are blocks of the tab itself), each with the length from it to the
next heading of any level, its own words included. What stands before the first heading is the tab's `words` less
their sum. Use it to record how long each scene or section is instead of exporting the text and counting.

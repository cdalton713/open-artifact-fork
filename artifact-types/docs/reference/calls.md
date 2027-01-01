# A doc's calls with the Artifact tool

One page of the calls a doc takes under the Artifact tool, each written out whole. Read it when you reach a doc from
another type's instructions (a type that keeps a chapter or a brief in a doc) and have not read the docs `SKILL.md`,
or when a call was refused for its shape. What goes in the text itself (chips, tables, guards, suggestions) is in
`SKILL.md` and `reference/writing.md`.

Every call is `Artifact {action: "call", url, name, args}` with the doc's `url`. `create`, `read`, `update`, `batch`
and `delete` take their JSON **in `args.call`**, never beside it; `export`, `import` and `upload` take plain `args`.

| To | `name` | `args` |
|---|---|---|
| Start the doc, once, right after it is made | `create` | `{"call": {"name": "Chapter 1", "doc": {"markdown": "# Chapter 1\n\nFirst paragraph."}}}` |
| Read the doc: its tabs (`files`: `id`, `name`, `rev`) | `read` | `{}` |
| Read a tab's outline: each block with its `id` and hash | `read` | `{"call": {"ref": {"object": "node", "id": "<tab>"}}}` |
| Read a tab as markdown | `read` | `{"call": {"ref": {"object": "node", "id": "<tab>"}, "payload": {"kind": "markdown"}}}` |
| Add text at the end of a tab | `update` | `{"call": {"tab": "<tab>", "ops": [{"op": "insert", "target": {"kind": "root"}, "side": "end", "source": {"markdown": "Next paragraph."}}]}}` |
| Replace blocks you read | `update` | `{"call": {"tab": "<tab>", "ifRev": 3, "ops": [{"op": "replace", "target": {"kind": "blocks", "ids": ["<block id>"]}, "source": {"markdown": "New text."}}]}}` |
| Add a tab with its text | `batch` | `{"call": {"batch": [{"$lid": "t", "verb": "create", "object": "file", "payload": {"name": "Chapter 2"}}, {"verb": "create", "object": "node", "payload": {"parent": {"object": "file", "id": "$lid:t"}, "markdown": "# Chapter 2\n\nOpening."}}]}}` |
| Remove a tab | `delete` | `{"call": {"ref": {"object": "file", "id": "<tab id>"}}}` |
| Write the doc to a file | `export` | `{"format": "markdown", "tab": "<tab>", "out": "<absolute path>"}` |

- The doc's artifact is made first: `Artifact {action: "publish", type_url: "open-artifacts://type/docs", title}`
  answers its `url`. Then `create` gives it its first text. Never write a doc's files with `publish`.
- `<tab>` is a tab's id or its name. An `update` without `tab` writes to the first tab: name the tab whenever the doc
  has several.
- An `update` of a tab is `{"tab", "ops", "ifRev"?}` as above. Its long form, `{"ref": {"object": "node", "id":
  "<tab>"}, "payload": {"ops": [...], "ifRev"?: n}}`, is the same call; a change to the doc, a tab's name or a
  dropdown list takes only the long form with its own `ref` (`reference/tabs.md`).
- `ifRev` is the tab's `rev` from your last read: replacing or deleting whole blocks needs it, and the call is
  refused when the tab has changed since. Adding at the end needs none.
- A `batch` is all or nothing. `$lid:<alias>` names what an earlier member of the same call made.
- A refused call answers `{"ok": false, "code", "message"}` and nothing of it was written. The message says what to
  fix: fix that, and do not send the same call again.
- `export`'s `out` is an absolute path. Without `out`, markdown comes back in the answer.

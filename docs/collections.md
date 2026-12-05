# Collections

A **collection** is several artifacts under one name: an ordered list, with sections if you want them. Shared, it is
one link: whoever opens it moves between its artifacts there. This computer keeps your collections
(`<home>/collections.json`), not any artifact's folder, so an artifact can be in several collections and can still be
shared on its own. Its own link shows nothing of the collections it is in.

Sharing works as for one artifact ([Sharing an artifact to the web](sharing.md)): only you share, and the site must
offer collections (`site status <site>` says so).

## Make and keep one

```bash
open-artifacts collection create "<title>" [<artifact>…]               # a collection of these artifacts
open-artifacts collection create "<title>" --project [<dir>]           # from a project: all of its artifacts
open-artifacts collection create "<title>" --session <id> --harness <app>   # from one agent session's artifacts
open-artifacts collection list [--artifact <id>]                        # your collections (those holding an artifact)
open-artifacts collection show <id>                                     # its artifacts, where it is shared, what waits
open-artifacts collection add <id> <artifact>… [--section <name>]
open-artifacts collection remove | hide | unhide | dismiss <id> <artifact>…
open-artifacts collection follow <id> off|suggest|auto
open-artifacts collection delete <id>
```

- A collection made from a project or a session **follows** it. A new artifact there is suggested (`suggest`, the
  default): `collection show` lists it as waiting, and it goes in when you `add` it (`dismiss` passes it over). `auto`
  adds it by itself, and sends it where the collection is shared; `off` does neither.
- `hide` keeps an artifact in the collection here and leaves it out of every shared copy, from the next send.
- The artifacts are listed as they are shown: those before the first section, then each section's in order. Renaming a
  section (from the home page) keeps its artifacts in it.
- `delete` forgets the collection here; its artifacts stay. It is refused while the collection is shared: stop it first.
- A collection holds at most 500 artifacts.

## Share one

```bash
open-artifacts collection share <id> [--site <site>] [--sync snapshot|live] [--access link|restricted|public] [--role viewer|commenter|editor]
open-artifacts collection share <id> --site <site> --auto on|off              # a shared snapshot collection: only this setting
open-artifacts collection share <id> --update [--site <site>]                  # also send what changed in its artifacts
open-artifacts collection share <id> --status [--fresh]
open-artifacts collection share <id> --stop [--site <site>]
```

Before it sends anything, the command says what will happen and asks (`--yes` answers for you). There are two ways, as
for one artifact; one collection is shared one way on a site.

- **Snapshots** (`--sync snapshot`, on a share service). Each artifact goes as a snapshot: one already shared there is
  used as it is, the others are uploaded with no link of their own. Anyone with the collection's link can open each of
  them. `--auto on` lets the artifacts uploaded for it update by themselves when they change; `--no-copy` stops people
  copying the artifacts uploaded now. `--update` sends a new revision of each artifact that changed since the one people
  see.
- **With automatic updates** (`--auto on`), what you change in the collection goes there by itself too, about half a
  minute later: an artifact you add (or show again) is uploaded and listed, one you take out or hide leaves the list,
  and a new title, order or sections are sent. What an agent adds still waits for you; once you add it, it goes. If a
  send fails (sharing turned off, the account's share limit, an artifact the service refuses), `--status` says so and
  nothing else changes. Without automatic updates nothing is sent until you share it again (`--update`): `--status`
  and the home page say the shared copy is behind.
- **Live artifacts** (`--sync live`, on a site whose live artifacts take collections; the first the site offers when
  `--sync` is not given). The collection becomes the site's own, under the same id, and holds the site's live
  artifacts: an artifact not live there yet is published first (the site's copy becomes the original, the folder a
  working copy), as a live share of it would be. Who may open it is the site's: `--access` and `--role` set it with the
  first share, and the Share panel changes it later where the site lets this computer (else on the site; a computer
  connected before the site offered this runs `open-artifacts site login <site>` to be connected again). `--auto` and
  `--copy` do not apply.

`--status` lists every artifact that did not go, with why. `--stop` takes the collection's link down. The artifacts in it stay as they are: an artifact shared on its own, or
published live, keeps that share.

A site whose plan for you has no live artifacts answers `upgrade_required` with its address; the command says so and
sends nothing.

## On the home page

The Collections tab shows a collection with a sharing card per site that takes collections.

- **Share…** asks first. For snapshots: what is uploaded, what is left out and why (hidden ones included), copies,
  automatic updates and the account's share places. For live artifacts: the artifacts published live there now (the
  site's copy becomes the original, the folder here a working copy), those already live there, and who may open it:
  general access ("Anyone signed in with the link" where the site's links work only for people signed in to it) and
  the role its link gives. A choice the site offers only on another plan reads "Paid feature · Upgrade", with the site's
  page; one it has not built yet, "Coming soon".
- Shared, the card has its link and whether the shared copy is behind and what (the list, or how many artifacts).
  Each artifact a send could not take is listed with why. A live collection's card changes its general access, the
  link's role and the people it is shared with by email address (where the site shares with people by email), from
  here where the site lets this computer; else it says where to change it. **Stop sharing** on a live site moves the
  collection to your trash there; its artifacts stay live.
- What you add to a collection shared with automatic updates goes there in a moment; without, at the next update.
- The page follows the daemon: a collection changed elsewhere (the command line, an agent) or a send under way shows as
  it happens.

## From an artifact's Share panel

- **Add to collection…**, under the cards, lists your collections with this artifact ticked where it is; ticking adds it
  and unticking takes it out. **New collection…** makes one with it. A collection that is shared says whether this
  artifact is shared in it, or goes there at the collection's next send (an artifact added by hand waits for that, unless
  the collection is shared with automatic updates: then it goes by itself).
- A snapshot in collections shared on a site says so on its card: **In \<collection\>** (and how many more), which opens
  the collection on the home page. Its **Its own link** switch gives it a link of its own or takes it away (off, it is
  reached only through its collections; `visibility: collection`).
- Stopping such a snapshot asks: **Stop everywhere** (its link, and its place in each of those collections) or **Keep it
  in its collections** (only its own link goes).

## Only you share

Sharing a collection, changing how it is shared, stopping it, `follow auto` and deleting a shared one are yours: they
are refused inside an agent's session, as sharing an artifact is. An agent may make a collection and change one that
is shared nowhere; what it adds to a shared one waits among the suggested artifacts until you add it.

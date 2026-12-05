# @openartifactsai/library-page

The Open Artifacts library page as a React component: the list of artifacts (grid or list, search, filters by type,
project, date and sharing), new artifacts from the type tiles, rename, pin, copy link, delete with undo, thumbnails, an
update panel, "What's new", the changelog, and the settings view (the sites artifacts are shared to, model sources,
access and limits, usage, types, the version and its updates). Three hosts mount it: the DSH plugin (`plugins/dsh`) in DSH's sidebar, bundled into
its `lib/client.js`; Open Artifacts Desktop (`apps/desktop`) as its home tab, bundled into the window's page; and the
daemon's library page (`packages/shell/src/home/library/`, built into `dist/daemon/home/library/` and served at
`/_open-artifacts/home/library/`), which an agent app's MCP Apps view (Antigravity's sidebar) frames. The
package is private: hosts in this repository bundle it.

The page knows nothing of the app around it. A host gives it its routes, its app and its words through the interfaces
below, maps the page's `--oa-page-*` tokens onto its own design tokens, and sets two attributes on the page's root.

## Entries

| Import | What it has | DOM / React |
| --- | --- | --- |
| `@openartifactsai/library-page` | `ArtifactsPage` (and its `TileGroup`), `TypeIcon`, `EnvProvider`, `StoreProvider`, `createPageStore`, the update panel, the changelog views, `Dialog`, the settings view (`SettingsView`, `DEFAULT_SETTINGS_SECTIONS`, and the blocks a host's own section is drawn with: `SettingsGroup`, `SettingsRow`, `SettingsSwitch`, `SettingsSegmented`, `SettingsSelect`, `SettingsButton`, `SettingsNote`), the words, the CSS, and everything below | React (a peer dependency, `>=19`) |
| `@openartifactsai/library-page/library` | What a host's server needs too: the route answers' shapes (`PageArtifact`, `ArtifactList`, `OpenAnswer`, `DeleteAnswer`, `TypeTile`), the Library API answers in those shapes (`pageView`, `artifactList`, `openAnswer`, `deleteAnswer`, `typeTiles`, `thumbnailStamp`), `isNewer`, `latestOf`, the changelog parser (`parseChangelog`, `releasesBetween`, …), `fetchReleaseNotes` and `repositoryChangelogSources` (a release's CHANGELOG.md from the web), `captureRecipe`, the settings view's and the Collections tab's routes (`SETTINGS_ROUTES`, `settingsRouteOf`, `SettingsRoute`), and the page's place in an address (`syncPageHash`, `placeOfHash`, `hashOfPlace`) | neither |
| `@openartifactsai/library-page/settings` | The settings view's logic: how model use is said (`usageRows`, `usageCsv`, `harnessDetailOf`, …), the model source form (`emptyDraft`, `draftProblem`, `saveRequestOf`, …), the model picker, "Always allow" and the limits (`alwaysAllowOf`, `limitsRequestOf`, …), and the types of connected sites (`typesSitesOf`, `siteTypeOffer`) | neither |
| `@openartifactsai/library-page/styles` | `PAGE_CSS`, `UPDATE_CSS`, `injectStyles` | DOM only |
| `@openartifactsai/library-page/words` | The page's words in Chinese and English (`zh`, `en`), `translator`, `fill`, `isKey`; the settings view's own (`SETTINGS_ZH`, `SETTINGS_EN`, `SettingsKey`), which `zh` and `en` include and a host's own words may spread too | neither |

The package ships TypeScript source (`src/`); a host bundles it. React and `react/jsx-runtime` are imported, not
bundled in: the host's bundler decides where they come from.

## Mounting it

```tsx
import { ArtifactsPage, createPageStore, EnvProvider, StoreProvider, translator, PAGE_CSS, UPDATE_CSS, injectStyles } from '@openartifactsai/library-page';

injectStyles('my-app/page.css', MY_TOKEN_CSS + PAGE_CSS + UPDATE_CSS);
const t = translator(myLocaleLookup); // undefined: the page's own Chinese/English words
const store = createPageStore({ api, host, t });

<EnvProvider env={{ t, api, sessions, updates, changelog, settings }}>
  <StoreProvider store={store}>
    <ArtifactsPage canCreate={host.canCreate()} theme="dark" platform="darwin" />
  </StoreProvider>
</EnvProvider>
```

## What the host implements

| Interface | Where it goes | What it is |
| --- | --- | --- |
| `PageApi` | `createPageStore({ api })`, `PageEnv.api` | The host's routes as functions: `list`, `open`, `preview`, `update` (title, pinned), `remove`, `restore`, `saveThumbnail`, `thumbnailUrl`, and `events` (library events; null where there are none), and optionally `importLink(link)` (a copy of an artifact shared to the web or of a design canvas shared on claude.ai, from its link: see below). The answers are the `./library` shapes; a host's server makes them from the daemon's Library API with `artifactList`, `openAnswer`, `deleteAnswer`, `pageView` and `importedView`. |
| `PageHost` | `createPageStore({ host })` | The app: `canCreate`, `create(type?)` (start a session, empty or to make one of `type`; the host decides what it says to the agent), `away`, `pendingWindow`, `show(answer, pending)` (show an opened artifact), `copy`, `visible`, and optionally `capture` (take a thumbnail of a page) and `storage` (where the layout choice is kept). |
| `Translate` | `createPageStore({ t })`, `PageEnv.t` | The page's words. `translator(lookup)` wraps the host's locale lookup and falls back to the page's own words for a key it does not know. |
| `ExternalStore<SessionsSnapshot>` | `PageEnv.sessions` | The host's conversation list (`ids`, `byId[id].title`), for the session titles a card and the search show. `EMPTY_SESSIONS` is none. |
| `PageUpdates` | `PageEnv.updates`, optional | An update offer and its run: an `ExternalStore<UpdateState>` plus `start`, `later`, `close`, `reopen` and the panel's words `t`, and optionally `restart()`: a host that can finish an update itself (a runtime that takes effect when a service restarts) gives it, and the finished panel of a `restart: true` state then has a primary button with the word `restart` beside Close. Without `restart` the panel only says what to do (`done.restart`), as before. Without `updates` the page draws no update panel. |
| `SettingsApi` | `PageEnv.settings`, optional | `call(route, { query?, body? })`: one of the daemon's Library API routes in `SETTINGS_ROUTES`, sent with the method the table gives it (a `GET` with `query` as search parameters, a `POST` with `body` as JSON, `{}` when there is none), answered with its JSON. A failure throws an `Error` whose message is the daemon's own words. A host that forwards calls from somewhere else checks the name with `settingsRouteOf` first. Without `settings` the page draws no tabs: no Collections tab and no settings view. |
| `ChangelogReader` | `PageEnv.changelog`, optional | `(upcoming) => Promise<ChangelogAnswer \| null>`: the version installed and the release notes, for the version beside the title, "What's new", the offer's notes and the changelog. Without it the page shows none of them. A new reader is read again (a host that runs another version gives one). |

`ArtifactsPage` takes these props:

| Prop | Default | What it does |
| --- | --- | --- |
| `canCreate` | (required) | The app can start something from here: the type tiles and the New button. |
| `theme` | light | `dark` draws the dark look (see the root attributes). |
| `platform` | none | `darwin` leaves room for a macOS title bar. |
| `searchButton` | `true` | The search button in the heading. With `false` the search box shows only after the host calls the store's `focusSearch()`, or while there is a query. |
| `createButton` | `true` | The New button in the heading (with `canCreate`). The type tiles stay either way. |
| `createSession` | `true` | The New menu's first item, **New session** (a session with no type). Off where `create` only makes an artifact of a type and starts no session, as on the daemon's own page: the menu then lists the types only. |
| `importButton` | `true` | The Import from link button in the heading (with `PageApi.importLink`). With `false` the dialog still opens from a pasted or dropped link and from the store's `openImport()`. |
| `tileGroups` | one row | `TileGroup[]` (`{ id, title, types }`): the type tiles in groups, each under its own heading, in the order `types` lists; a group's element carries `data-group="<id>"`. A type no group names goes at the end of the last group; a group with no installed type is left out. |
| `headingTools` | none | A node the host puts first among the heading's tools (before filter and layout), such as a status button of its own. |
| `cardActions` | none | The host's own items in each card's More menu, after Share: `{ id, label, icon?, run(artifact) }` (a desktop app's Show in Finder and Move To…). |
| `settingsSections` | `DEFAULT_SETTINGS_SECTIONS` | The settings view's sections, in order: a shared one by id (`sharing`, `models`, `access`, `usage`, `types`, `about`), or a host's own, `{ id, label, icon?, description?, render() }`, drawn with the `Settings*` blocks. |

The store's `focusSearch()` (in `PageActions`) asks the page to show its search box and put the keyboard in it; each
call counts up `searchFocus` in `PageState`, so the page focuses it again even when the box is already showing.

## Importing from a link

With `PageApi.importLink`, the heading's Import from link button opens a dialog for the link of an artifact shared to
the web (its copy link `https://<share origin>/a/<id>/copy`, or the share page's own address), or of a design canvas
shared on claude.ai (`https://claude.ai/artifact/<id>`, with or without its `#page-…` fragment), as the protocol's
`importLinkKind` reads them (`sharedLinkIn` here). Make a copy calls `importLink(link)`, which sends `{ url }` to the
daemon's `artifacts.import` and answers the new artifact as `importedView` makes it (`ImportedArtifact`: `pageView`'s
shape, with the daemon's `notes` when it sent any); the store then reloads the list, opens the copy as a card opens it,
and says so in a notice. A copy that left something out (an upload a claude.ai canvas no longer has) has `notes`, the
daemon's own sentences: the dialog then stays open in a done state (`importDialog.done`: the copy and its notes) that
says what was left out, its input off, its primary button **Open** (`openImported()`, which opens the copy and closes
the dialog) beside **Close**. It says so before the copy opens because on the daemon's own page opening leaves the
page, where a notice would never be seen. When the dialog was closed while copying, the copy opens and the notice
carries the notes. A link pasted on the page outside any field, or dropped on it as `text/uri-list` or `text/plain` (a
drag carrying files is left to the host), opens the dialog with the link in it, and nothing is copied until the person
chooses Make a copy. One copy runs at a time; the dialog may be closed meanwhile; a new link typed, or the dialog
opened again, starts a new import. A failure says the page's words for the daemon's error code
(`importFailure(error, t, link)`): the host's `importLink` throws a `RouteError` (from `./library`) whose `code` is the
daemon's (`not_found`, `removed`, `copy_not_allowed`, `checksum_mismatch`, `too_large`, `type_missing`,
`invalid_argument`, and for a claude.ai link `not_found` and `unsupported` in words of their own), else its message is
shown. In `PageActions`, `openImport(link?)`, `setImportLink`, `closeImport`, `importLink` and `openImported` run it;
`PageState.importDialog` and `importing` are its state.

## The settings view

With `PageEnv.settings`, three tabs sit under the page's title: **Artifacts** (the library, its tools at the end of the
row: the host's `headingTools`, then search, filters, the layout and New), **Collections** (see below) and **Settings**. The Settings tab shows the
settings view in the library's place, under the same title and tabs (the row then keeps only the host's tools): the
sections on the left (a row of pills when the page is narrower than 720px), and the section on screen on the right.
Without `PageEnv.settings` there are no tabs, and the tools stay at the end of the title's row. `PageState.settings` names that section (`null`: the library; `''`:
the first one, until the view names it); `openSettings(section?)` and `closeSettings()` in `PageActions` move it, so a
host can keep its address in step with it. `PageState.changes` counts the library's events: the sections read their
routes again when it moves. Installing, uninstalling and the like ask in the page's own dialogs, and every result is a
line in the section, never a toast.

The view calls no route outside `SETTINGS_ROUTES`: `sites` and `sites.*`, `models.*`, `grants.*`, `usage.summary`,
`runtime.status`, `runtime.check`, `types` and `types.*`, plus `runtime.update` for a host whose update offer runs
through it. A host that forwards the view's calls through `settingsRouteOf` forwards the `sites.*` routes with no change
of its own. The `shares.*` routes are not in the table: the Share panel is the Shell's, which calls the daemon itself.

Settings → Sharing (`sharing`, the first shared section) lists the sites in the daemon's order (this network, the
built-in site, the added ones), each with what it offers in words, the account signed in there or Sign in (the device
code, a link to the approval page, Cancel), how many artifacts are shared there, a link to manage them on the site, a
`…` menu (sign in or out, make default, remove an added site) and its switch. Turning off a site that is the default
asks for the next default first; one with shares asks whether to only hide it or stop them too. **Add a site** reads
the address (`sites.probe`), shows what the site offers, its terms and a name, then waits for the approval. Below the
list: the default site, automatic sharing (only to a default site that shares live) and sharing to the web as a whole.

The Sharing filter and the list's mark read `PageArtifact.shares` (every site an artifact is shared on, from the
daemon's `shares`), else the older `shared` (this network) and `webShare` fields; the filter adds a choice per site. The host's
update offer (`PageEnv.updates`) and its release notes (`PageEnv.changelog`) show in About as well.
`TypeIcon` is the type glyph the page draws on cards and menus, for a host that lists artifacts around the page.

## The Collections tab

With `PageEnv.settings`, the Collections tab (`collections/CollectionsView.tsx`) shows the person's collections: a grid
of cards (the cover artifact's picture, the title, how many artifacts, the sites it is shared on, how many artifacts wait
to be added) with **New collection** (a title, a description, a project to follow and what to do with its new artifacts:
suggest them, add them, or nothing). A card opens the collection's page: its title and description (edited in a
dialog), a `…` menu (the cover, what to do with new artifacts, delete), the artifacts waiting to be added (add each,
dismiss each, add all), its artifacts in order by section (open, hide from shared copies, move up or down, move to a
section, remove; dragging reorders as well), its sections (add, rename, move, remove: the items go to no section),
**Add artifacts** (search, a project filter, many at once), and on the side a sharing card for each site turned on that
offers collections: Share… with what a send will upload and leave out, then the link, the counts, what is left out,
Update now, Update automatically, Allow copies and Stop sharing. Each change shows at once and is one call; a refused
change goes back and says why. `PageState.collection` names what is on screen (`null`: not the tab; `''`: the grid; an
id: that collection); `openCollections(id?)` and `closeCollections()` move it. `PageState.collectionList` is the last
`collections` answer, read when the page mounts, when the library changes and on `askCollections()`: the library marks
the artifacts that are in collections from it, and Open Artifacts Desktop lists the collections in its sidebar.

In the Artifacts tab an artifact's menu has **Add to collection…** (a check for each collection, and New collection…),
and the Project filter, with one project picked, has **Make a collection from this project**.

The tab calls `collections`, `collections.get`, `collections.create`, `collections.update`, `collections.delete`,
`collections.items`, `collections.share.facts`, `collections.share.status`, `collections.share`,
`collections.share.settings` and `collections.share.stop`, all in `SETTINGS_ROUTES`, so a host that forwards through
`settingsRouteOf` forwards them with no change of its own. A send (`collections.share`) answers when every upload is
done; meanwhile the tab reads `collections.share.status` every 400 ms for the progress.

A host whose page has an address of its own keeps it in step with `syncPageHash(store, address)` (from
`@openartifactsai/library-page/library`): `#settings/<section>`, `#collections` and `#collections/<id>`, one history
entry for leaving the library, so the browser's Back returns to it. `placeOfHash` and `hashOfPlace` read and write the
hash alone.

## Tokens

`PAGE_CSS` and `UPDATE_CSS` read these custom properties and define none of them. The host declares them, as its own
design tokens, on `.oa-page`, and on `.oa-btn` and `.oau-tag` too when it draws the update button or tag outside the
page: a `var()` in a custom property is read where the property is declared.

| Token | What it is | DSH maps it to |
| --- | --- | --- |
| `--oa-page-text-primary` | Text | `--dsw-alias-label-primary` |
| `--oa-page-text-secondary` | Secondary text, icons | `--dsw-alias-label-secondary` |
| `--oa-page-text-tertiary` | Section titles, meta | `--dsw-alias-label-tertiary` |
| `--oa-page-text-caption` | Placeholders, disabled | `--dsw-alias-label-caption` |
| `--oa-page-bg` | The page's background | `--dsw-alias-bg-base` |
| `--oa-page-hover-bg` | Hover, quiet buttons | `--dsw-alias-interactive-bg-hover` |
| `--oa-page-accent` | Primary buttons, focus, selection | `--dsw-alias-state-business-primary` |
| `--oa-page-danger` | Errors, delete | `--dsw-alias-state-error-primary` |
| `--oa-page-success` | What worked, in the settings view (falls back to `#1f8a4c`, `#4cc38a` dark) | `--dsw-alias-state-success-primary` |
| `--oa-page-warning` | Warnings, in the settings view (falls back to `#b26b00`, `#e0a43c` dark) | `--dsw-alias-state-warn-label` |
| `--oa-page-border-strong` | Checkboxes, strong lines | `--dsw-alias-border-l1` |
| `--oa-page-border` | Cards, fields | `--dsw-alias-border-l2` |
| `--oa-page-border-floating` | Menus, dialogs, badges (falls back to `rgba(0,0,0,.16)`) | `--dsw-alias-border-l4` |
| `--oa-page-skeleton-bg` | Loading placeholders (falls back to `--oa-page-hover-bg`) | `--dsw-alias-bg-skeleton` |
| `--oa-page-focus-ring-width` | Focus ring width (falls back to `2px`) | `--dsw-focus-ring-width` |
| `--oa-page-focus-ring-color` | Focus ring color (falls back to `--oa-page-accent`) | `--dsw-focus-ring-color` |
| `--oa-page-top-clearance` | Room a macOS title bar takes, with `data-platform="darwin"` (falls back to `0px`) | `--dsh-frame-top-clearance` |

DSH's mapping is `PAGE_TOKENS` in `plugins/dsh/src/client/styles.ts`; a test there checks it maps every token the
page reads.

## Root attributes

`ArtifactsPage` writes these on its root, `section.oa-page`, from its props:

| Attribute | Prop | Effect |
| --- | --- | --- |
| `data-theme="dark"` | `theme` | The dark look of the type tiles and the type glyphs (cards and menus). Anything else is the light one. |
| `data-platform="darwin"` | `platform` | Adds `--oa-page-top-clearance` above the heading, for a macOS window's title bar. |

Every class starts with `oa-` (the page; `oa-set-` in the settings view) or `oau-` (the update panel), so the CSS
reaches nothing around the page.
The layout choice is kept under the `open-artifacts.view` key of `PageHost.storage`.

## Test

```bash
node --test packages/library-page/test/*.test.ts   # part of npm test
```

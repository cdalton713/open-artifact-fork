# This fork

`cdalton713/open-artifact-fork` is a fork of [JimLiu/open-artifact](https://github.com/JimLiu/open-artifact).
It adds one feature: folders in the site (cloud host) library, which people and agents manage. Everything else is
upstream.

## What it adds: site library folders

Answers upstream request [#124](https://github.com/JimLiu/open-artifact/issues/124).

- **Site-wide and flat.** A site has one set of folders. Folder names are unique on the site. Folders do not nest.
  An artifact is in one folder or in none, and everyone who can open it sees the same folder.
- **Who can do what.** Any signed-in member (or their agent) can make, rename and delete folders. Only an artifact's
  owner and editors can move it into or out of a folder. Deleting a folder leaves its artifacts in no folder. Every
  change goes to the audit log (`folder.create`, `folder.rename`, `folder.delete`, `artifact.folder`).
- **Site library UI** (`packages/shell/src/home/`): a folder filter (All, each folder, Unfiled) under upstream's
  search and filters, with **New folder**, and **Rename** / **Delete** for the folder shown. The folder narrows the
  list first; the search and filters then apply to that folder. Each card shows its folder. For owners and editors,
  the card menu has **Move to folder** (with **New folder…**).

## Agents

One operation set, `FolderOpRequest` (`packages/protocol/src/library.ts`): `list`, `create {name}`,
`rename {folder, name}`, `delete {folder}`, `move {artifact, folder, create?}`. `folder` is a folder id or its exact
name. In a `move`, `folder: ""` (or `null`) takes the artifact out of any folder, and `create: true` makes a missing
folder first.

- **The site's `/mcp`** (an agent connected to the site): `Artifact {action: "folder", op, url?, folder?, name?, create?}`.
  `list` needs the `artifacts.read` scope; all other ops need `artifacts.write`.
- **The local daemon** (an agent on a linked computer): the same `Artifact {action: "folder", …}`. A `move` goes to
  the site where the artifact is published (publish it first). The other ops go to `cloud` (a remote name), else to
  the default remote. Over the Link, a computer moves only the person's own artifacts.
- **CLI**: `open-artifact folder list | create <name> | rename <folder> <name> | delete <folder> | move <id> <folder>
  [--create] | move <id> --none [--remote <name>] [--json]`, and `open-artifact publish <id> --folder <name>`
  (makes the folder when it is missing). These commands also work in an agent's session.
- **Link API**: `POST /api/open-artifact.link.folders` with a `FolderOpRequest` (`LINK_FOLDERS_ROUTE`; Link token).

## HTTP API (the library page)

Signed-in session only. Writes must come from the same origin, and Bearer tokens are refused, as for every Library
route.

- `GET /api/open-artifact.folders` → `{folders: [{id, name, createdAt}]}`
- `POST /api/open-artifact.folders.create` `{name}` → the folder (201; 409 when the name is in use)
- `POST /api/open-artifact.folders.rename` `{id, name}` → the folder
- `POST /api/open-artifact.folders.delete` `{id}` → `{deleted: id}`
- `POST /api/open-artifact.artifacts.update` `{id, folder: <folder id> | null}` moves an artifact (owner and editors).
- Each `ArtifactView` from a cloud host has `folder: {id, name} | null`.
- Names are trimmed, inner spaces are folded, and a name has 1–80 characters.

## The migration

Catalog migration **1001** `fork-library-folders` (`packages/host/src/core/catalog/schema.ts`) adds the `folders`
table and the column `artifacts.folder_id`. It uses a high version number, so upstream's next migrations (14, 15, …)
are never taken as already applied. Both drivers run it on their own: the Node host when it opens the catalog, and the
Cloudflare Worker on the first request after a deploy (D1, `ensureMigrated`). There is no `wrangler d1 migrations` step.

## Update from upstream

```bash
git fetch upstream && git merge upstream/main
```

Upstream files this fork changes (watch them for conflicts):

- Host: `packages/host/src/core/catalog/{schema,catalog}.ts`, `packages/host/src/core/app/{library,views}.ts`,
  `packages/host/src/core/mcp/tools.ts`, `packages/host/src/core/link/routes.ts`.
- Protocol: `packages/protocol/src/{library,link,tools}.ts`.
- Daemon: `packages/daemon/src/{daemon,link,remote,tools}.ts`, `packages/daemon/src/bin/open-artifact.ts`.
- Shell: `packages/shell/src/home/{App.tsx,actions.ts,store.ts,components/ArtifactList.tsx}`,
  `packages/shell/src/lib/{api,i18n}.ts`.
- Other: `plugins/hermes/schemas.json`, and one assertion in `packages/host/test/catalog.test.ts`.

Fork-only files: `packages/host/src/core/app/folders.ts`, `packages/shell/src/home/{folders,folder-actions}.ts`,
`packages/shell/src/home/components/Folders.tsx`, and the tests `packages/host/test/{app,agent}-folders.test.ts`,
`packages/shell/test/folders.test.ts` and `packages/daemon/test/remote-folders.test.ts`.

After a merge that changes the Artifact tool, refresh `plugins/hermes/schemas.json` from `TOOL_DEFINITIONS`
(`plugins/hermes/test/hermes.test.mjs` checks it). If upstream ever adds its own migration 1001, renumber this one.

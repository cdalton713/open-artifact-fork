# This fork

`cdalton713/open-artifact-fork` is a fork of [JimLiu/open-artifact](https://github.com/JimLiu/open-artifact).
It adds one feature to the site (cloud host) library. Everything else is upstream.

## What it adds: folders in the site library

Answers upstream request [#124](https://github.com/JimLiu/open-artifact/issues/124).

- **Per person, flat.** Each signed-in person has their own folders, the same model as pins. Folders do not nest.
  A person can file any artifact they can open (their own or one shared with them) in one of their folders, or in none.
  Other people do not see your folders or your filing.
- **Site library UI** (`packages/shell/src/home/`): a folder filter above the cards (All, each folder, Unfiled),
  **New folder**, and **Rename** / **Delete** for the folder shown. Each card shows its folder, and its menu has
  **Move to folder**. Deleting a folder leaves its artifacts in the library, in no folder.
- **API** (beside the Library routes, signed-in session, writes same-origin only, Bearer tokens refused as for every
  Library route):
  - `GET /api/open-artifact.folders` → `{folders: [{id, name, createdAt}]}`
  - `POST /api/open-artifact.folders.create` `{name}` → the folder (201; 409 for a name you already use)
  - `POST /api/open-artifact.folders.rename` `{id, name}` → the folder
  - `POST /api/open-artifact.folders.delete` `{id}` → `{deleted: id}`
  - `POST /api/open-artifact.artifacts.update` `{id, folder: <folder id> | null}` moves an artifact.
  - Each `ArtifactView` from a cloud host has `folder: {id, name} | null`.
  - Another person's folder id answers 404, the same as an unknown one. Names are trimmed, 1–80 characters, unique
    per person.

Not in this fork: tags, nested folders, a folder in the Shell's artifact view, and `open-artifact publish --folder`.

## The migration

Catalog migration **1001** `fork-library-folders` (`packages/host/src/core/catalog/schema.ts`) adds the tables
`folders` and `folder_items`. It uses a high version number so that upstream's next migrations (14, 15, …) are never
taken as already applied. Both drivers run it on their own: the Node host when it opens the catalog, the Cloudflare
Worker on the first request after a deploy (D1, `ensureMigrated`). There is no `wrangler d1 migrations` step.

## Update from upstream

```bash
git fetch upstream && git merge upstream/main
```

Files this fork changes in upstream code (watch these for conflicts): `packages/host/src/core/catalog/{schema,catalog}.ts`,
`packages/host/src/core/app/{library,views}.ts`, `packages/protocol/src/library.ts`,
`packages/shell/src/home/{App.tsx,store.ts,components/ArtifactList.tsx}`, `packages/shell/src/lib/{api,i18n}.ts`, and
one assertion in `packages/host/test/catalog.test.ts`. Fork-only files: `packages/shell/src/home/folders.ts`,
`folder-actions.ts`, `components/Folders.tsx`, and the tests `packages/host/test/app-folders.test.ts` and
`packages/shell/test/folders.test.ts`. If upstream ever adds its own migration 1001, renumber this one.

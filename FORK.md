# This fork

`cdalton713/open-artifact-fork` is a fork of [JimLiu/open-artifact](https://github.com/JimLiu/open-artifact) (now
named Open Artifacts). It runs the Cloudflare Worker of `artifacts.daltondevs.com` and the local daemons. Everything is
upstream, except what this file lists.

## Library folders: upstream's now

The fork had its own site-wide, flat library folders (catalog migration 1001, `fork-library-folders`). Upstream then
added its own library folders (per-person trees with sharing, migration 14 `library-folders`). The fork took upstream's
folders and removed its own code.

Both migrations make the table `folders` and the column `artifacts.folder_id`, so upstream's migration 14 fails on a
catalog that has 1001. `packages/host/src/core/catalog/fork-bridge.ts` fixes that: on a catalog with 1001 and not 14,
`migrate()` first drops the fork's `folders` table, `artifacts.folder_id`, the index `artifacts_folder` and the record
of 1001. Then 14 and later run as usual. The fork's folder data is not kept: the live catalog had no folders and no
filed artifacts when this was done. Both drivers run it on their own (the Node host when it opens the catalog; the
Worker on the first request after a deploy). Tested in `packages/host-cloudflare/test/fork-bridge.test.ts`.

## Update from upstream

```bash
git fetch upstream && git merge upstream/main
```

Upstream files this fork changes (watch them for conflicts): `packages/host/src/core/catalog/schema.ts` (one call to
`dropForkFolders` in `migrate()`).

Fork-only files: `FORK.md`, `packages/host/src/core/catalog/fork-bridge.ts`,
`packages/host-cloudflare/test/fork-bridge.test.ts`.

If upstream ever adds its own migration 1001, the bridge still only looks at catalogs without 14, so it does not
touch them.

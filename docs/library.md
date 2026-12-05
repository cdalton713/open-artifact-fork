# The library page and its folders

[中文](library.zh-CN.md)

The library page is where your artifacts are listed: Open Artifacts' home page (`open-artifacts open`, or the daemon's
address `http://127.0.0.1:<port>/`), the home tab of Open Artifacts Desktop, and the library in DeepSeek Harness are the
same page. This guide covers **folders**, the way to sort a long list of artifacts into places. For the page's
**Settings** tab see [Settings](settings.md#settings-on-the-home-page).

## What a folder is

A library folder is a way to organize the list. It is **not** a folder on your disk.

- Putting an artifact in a folder, moving it, or deleting the folder moves, renames and deletes no file. An artifact's
  files stay where they were made (see [where a new artifact goes](settings.md#where-a-new-artifact-goes)), so a path an agent holds stays good.
- An artifact is in one folder, or in none. Folders go inside folders.
- The folders live in `folders.json` in your Open Artifacts home (`~/.agents/open-artifacts/`, or
  `$OPEN_ARTIFACTS_HOME`); each artifact's own record says which folder it is in. Neither is in the artifact's folder,
  so an export or a copy of an artifact carries no folder.

Elsewhere in these docs "an artifact's folder" means its folder on disk. This page says **library folder** (or just
folder) for the ones the library page makes.

## Make a folder

- On the library page, open **New** and choose **New folder**. Type a name and click **Create**.
- Inside a folder, **New** has the same entry, and it makes the folder in the one you are in.
- **Search or create a folder** in an artifact's **Move to** panel makes one and moves the artifact into it in one step
  (**Create and move**).

Names are trimmed. They cannot be empty, cannot hold line breaks or other hidden characters (typing the name again
instead of pasting it fixes that), and take at most 200 characters. Two folders may have the same name.

## Open a folder, and find your way back

Click a folder's card to open its page: it lists what is directly in it. Above the heading a path shows
where you are (`Artifacts / Research / Drafts`); click a name in it to go there, or **Artifacts** to go back to the top.
The browser's Back button works too. The current folder's name in the path opens its menu.

A folder has an address, `#folder/<id>` after the page's own (for example `http://127.0.0.1:4900/#folder/fld_…`), so
you can bookmark it or reload the page and stay in it. A folder's menu has **Copy link** for that address.

The top level lists the folders at the top and the artifacts that are in none, together, in the order of the filter
menu; pinned folders come first.

## Put artifacts in a folder, and take them out

- **Move to** in an artifact's card menu opens a list of your folders. Search for one by name, pick it, or pick **No
  folder** to take the artifact out of every folder. A place that cannot take it is greyed out and says why.
- Drag an artifact's card onto a folder's card. On a folder's page, drag it onto a folder in the path, or onto
  **Artifacts** to take it out to the top level. While you drag, the places that take it are highlighted.
- An artifact you make **inside a folder** (with **New** on that folder's page) is filed in that folder. A duplicate of
  an artifact is filed where the original is.

A move shows at once; if it cannot be done (the artifact moved somewhere else in the meantime, the folder is gone or
full), the page puts it back and says why.

## Move, rename, pin and delete a folder

All of these are in the folder's menu (**More** on its card, or its name in the path):

| Action | What it does |
| --- | --- |
| **Rename** | Gives the folder a new name. |
| **Pin** / **Unpin** | Keeps the folder first in the list. In Desktop the menu says **Pin to sidebar** / **Unpin from sidebar**: a pinned folder is a row in the sidebar. |
| **Move to…** | Opens a list of places: the top level (**No folder**) and the other folders. A folder cannot go inside itself or inside a folder in it, and a place that cannot take it (full, or too deep) is greyed out with the reason. |
| **Copy link** | Copies the folder's address. |
| **Delete** | Asks first, saying where what is inside goes. **Delete folder** removes the folder only: its artifacts and folders move up one level, to the folder it was in (or to the top level). No artifact is deleted, and this cannot be undone. |

A folder's card can be dragged too, onto another folder's card, onto a folder in the path, or onto **Artifacts**. A place
that cannot take it (the folder itself, a folder inside it, a place that is full or too deep) is not highlighted and
does not accept the drop.

## Search and filters

Searching or filtering shows **everything in reach as one flat list**, not folder by folder: the whole library from the
top level, or the folder you are in and everything inside it from a folder's page. Folders whose name matches come
first, in a **Folders** section, each saying which folder it is in; the artifacts follow, each saying its folder too (when it is not at the top level or in the folder you are in). The search box on a folder's
page is for that folder (**Search** and its name); when nothing in it matches, **Search all artifacts** widens the search
to the library. Clear the search to go back to the folder.

## Limits

| What | Limit |
| --- | --- |
| Levels of folders | 8 (the top level is the first) |
| Folders in the library | 1,000 |
| Folders directly in one folder, or at the top level | 1,000 (artifacts are not counted) |
| A folder's name | 200 characters |

Past a limit the page says so and creates or moves nothing.

## Where it works

- **The daemon's home page** in a browser, **Open Artifacts Desktop** and **DeepSeek Harness** show the same page, with
  the same folders: they read the one `folders.json`.
- Making something with **New** on a folder's page files it in that folder. On the home page and in Desktop the app makes the
  artifact itself; in DeepSeek Harness the agent makes it, and the prompt it gets names the folder.
- In Desktop, **Move to…** on an artifact's card or a sidebar row's menu moves the artifact's files on disk, so it is now
  **Move files to…**; the library's **Move to** is the one that files it in a folder.
- When the folders cannot be loaded, the page lists every artifact without folders and says so.
- If `folders.json` is damaged and cannot be read, the library shows no folders. The next change sets it aside as
  `folders.json.broken-<time>` (so you can recover it by hand) and starts a new one. No artifact is lost: they show at the
  top level until you file them again.

## Agents

Folders are yours to arrange: an agent does not file artifacts in folders unless you ask. The agent's `Artifact` tool has
one folder parameter, `library_folder` (a folder id, `fld_…`), for making an artifact in a folder you named or whose page
you made it from (`Artifact {action: "publish", type_url, title, library_folder}`); it is not where the files go (that is
`folder`), it works on this computer's library, and a folder that does not exist is refused before anything is made.
Arranging (making, moving, renaming and deleting folders) has no tool; a program that talks to the daemon's Library API
can do it (`folders`, `folders.create`, `folders.update`, `folders.delete`, `folders.move`, and `folderId` of
`artifacts.create`). See [How agents use Open
Artifacts](agent-guide.md) and the [Harness API](spec/harness-api.md#library-folders).

# The library page and its folders

[中文](library.zh-CN.md)

The library page is where your artifacts are listed: Open Artifacts' home page (`open-artifacts open`, or the daemon's
address `http://127.0.0.1:<port>/`), the home tab of Open Artifacts Desktop, the library in DeepSeek Harness, and the
**Artifacts** tab of the home page of a [site you run](hosting.md) are the same page. This guide covers **folders**, the
way to sort a long list of artifacts into places, on your computer and [on a site](#folders-on-a-site), where a folder
can also be shared with other people. For the page's **Settings** tab see [Settings](settings.md#settings-on-the-home-page).

## What a folder is

A library folder is a way to organize the list. It is **not** a folder on your disk.

- Putting an artifact in a folder, moving it, or deleting the folder moves, renames and deletes no file. An artifact's
  files stay where they were made (see [where a new artifact goes](settings.md#where-a-new-artifact-goes)), so a path an agent holds stays good.
- An artifact is in one folder, or in none. Folders go inside folders.
- The folders live in `folders.json` in your Open Artifacts home (`~/.agents/open-artifacts/`, or
  `$OPEN_ARTIFACTS_HOME`); each artifact's own record says which folder it is in. Neither is in the artifact's folder,
  so an export or a copy of an artifact carries no folder. (On a site the site keeps them: see [Folders on a
  site](#folders-on-a-site).)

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
- **A site's home page** (Artifacts tab) shows the same page on the site's own folders, with [sharing](#folders-on-a-site).
- When the folders cannot be loaded, the page lists every artifact without folders and says so.
- If `folders.json` is damaged and cannot be read, the library shows no folders. The next change sets it aside as
  `folders.json.broken-<time>` (so you can recover it by hand) and starts a new one. No artifact is lost: they show at the
  top level until you file them again.

## Folders on a site

On a [site](hosting.md) you run or belong to, the home page's **Artifacts** tab is this same library page, so making,
opening, moving and searching work as above. Three things are different: every person has their own folders, a folder
can be **shared**, and what is in a shared folder follows it.

- **Your own folders.** Each signed-in person has their own tree of folders, kept by the site. The folders on your
  computer and the ones on a site are separate: neither is copied to the other, and publishing an artifact files it at
  the top level of the site's list.
- **Where things start.** **New** on the site has **New folder** only: an artifact comes onto a site by **Upload** (or
  by an agent publishing it), and it starts at the top level. Put it in a folder with **Move to** or by dragging.
- **A folder's address** is `/f/<id>` on the site (`https://artifacts.example.com/f/fld_…`). The folder's page opens
  there, a reload stays in it, and the browser's Back button goes back to the list. **Copy link** in the folder's menu
  copies it. Someone who is not signed in is taken to sign in first and comes back to it. Someone who has no access
  to the folder, or when there is no such folder, gets one page saying "This folder is not shared with you" (it does not
  say which).

### What a card's menu offers

What the menu offers follows the person's role on the artifact:

| Item | Who gets it |
| --- | --- |
| **Pin** / **Unpin**, **Copy link**, **Share…** | Everyone with a role on the artifact (pinning is each person's own). |
| **Rename** | Editors and the owner. |
| **Move to**, and dragging onto a folder | The owner. |
| **Move to trash** | The owner. It asks first, then says it moved the artifact with an **Undo**; the **Trash** tab restores it. |

A folder's menu follows the role the same way: **Rename**, **Move to…** and **Delete** are the owner's, **Pin** and
**Copy link** are everyone's, and **Share…** is there for the owner and for anyone a folder is shared with (who sees it
as words, below).

### Share a folder

Open the folder's menu and choose **Share…**, or click **Share** on the folder's page. The dialog is the artifact's
Share panel, for a folder:

1. **Add people.** Type an email address, or `@domain` for everyone at a domain, choose their role (**Viewer**,
   **Commenter** or **Editor**) and click **Add**. Under **People with access** each person's role has a menu to change
   it, and **Remove access** takes them off (it asks first). The site decides which kinds of people a folder can be
   shared with by name, as for an artifact ([`OA_SHARE_PEOPLE`](hosting.md#roles-and-sharing)): on a site that shares
   by email address only, the field says so and refuses a whole domain before anything is sent; on one that names
   nobody, there is no field. Someone added before whose kind the site no longer allows is greyed, says they no longer
   have access, and offers only Remove.
2. **General access.** **Restricted**: only the people added can open it. **Anyone with the link**: a person who is
   signed in and opens one of its links gets that link's role. There is no public access for a folder.
3. **Invite links.** With **Anyone with the link**, each role (**Can view**, **Can comment**, **Can edit**) has a link:
   **Copy link**, and in its menu **Turn off link** / **Turn on link** and **Reset link**. Reset gives a new address;
   the old one stops working and the people who joined with it lose access. A link gives at most what the site's
   operator allows (`OA_LINK_MAX_ROLE`).

Only the folder's owner (and the site's admins) changes this; anyone else who can open the folder sees who has access,
and "Your role here: …". Whoever opens a folder's link must be signed in: an anonymous visitor signs in first and comes
back to the link, which then takes them to the folder's page (`/f/<id>`).

### What a shared folder gives

- **What is in it follows it.** A person with a role on a folder has the same role on every artifact and folder inside,
  at any depth, now and later. If an artifact is also shared with them by itself, they get the higher of the two. Nothing
  here removes an artifact's own sharing.
- **The folder's owner edits what others put in.** Someone with the **Editor** role can put their own artifacts in the
  folder and make folders in it. The artifact stays theirs; the folder's owner is an **Editor** of it. A folder an editor
  makes inside belongs to the folder's owner, who is the only one to rename, move or delete it.
- **Subfolders.** A shared folder's folders are shared with it. Their Share dialog lists, under **From folders above**,
  the people (and "Anyone with a link to …") who reach it through a folder above, read only and naming that folder;
  change them in that folder's Share. It lists only the folders above that you have access to.

### Folders shared with you

A folder someone shared with you is on your home page at the top level, marked **Shared with you** (in a search:
**By** and their name), among your own. In **Move to** such folders are a group of their own, **Shared with you**. Every
folder carries a mark, **Shared** or **Only you**. What you can do with it depends on your role:

| Your role | You can |
| --- | --- |
| **Viewer**, **Commenter** | Open it and what is in it (with that role on each). Pin it. See who has access in **Share**. |
| **Editor** | Also put your own artifacts in it (**Move to**), and make folders in it. |
| **Owner** (the person whose folder it is, and site admins) | Everything: rename, move, share and delete it. |

### A move that changes who can open something asks first

Putting an artifact or a folder in a shared folder shares it with the people the folder is shared with; taking it out
removes that. So when a move would change who can open something, the page asks before it moves anything: **Change who
can open "…"?** It says who gets access (the number of people, and anyone with the link) through the folder it goes to,
who loses it through the folder it leaves, and that people it is shared with directly keep theirs. **Move artifact** (or
**Move folder**) confirms; **Cancel** changes nothing. If what the folder is shared with changes while you decide, the
dialog says so and asks again. A move that changes nobody's access (between folders nobody else has, say, or within one
shared folder) just happens.

Only an artifact's owner moves it, so an editor cannot take someone else's artifact out of a folder. A folder moves only
within its owner's own folders.

### Delete a shared folder

**Delete folder** works as above: what is inside goes up a level, to the folder it was in (or to the top level), and no
artifact is deleted. The folder's sharing ends with it, so people lose what the folder gave them. An artifact someone
else put in goes back to the top level of its owner's list when the folder was at the top.

### Limits on a site

- A folder's link needs a signed-in person: anonymous visitors cannot open a folder, and a folder cannot be public.
- Adding someone to a folder does not send them an e-mail, and a plugin that sends invitations is not told (see
  [Plugins](plugins.md#guarded-actions)); tell them the folder's address.
- Making an artifact from the library page, an agent's `library_folder` and the site's MCP tools do not know folders
  yet: upload, then move.

## Agents

Folders are yours to arrange: an agent does not file artifacts in folders unless you ask. The agent's `Artifact` tool has
one folder parameter, `library_folder` (a folder id, `fld_…`), for making an artifact in a folder you named or whose page
you made it from (`Artifact {action: "publish", type_url, title, library_folder}`); it is not where the files go (that is
`folder`), it works on this computer's library only (a site's tools do not take it), and a folder that does not exist is refused before anything is made.
Arranging (making, moving, renaming and deleting folders) has no tool; a program that talks to the daemon's Library API
can do it (`folders`, `folders.create`, `folders.update`, `folders.delete`, `folders.move`, and `folderId` of
`artifacts.create`). See [How agents use Open
Artifacts](agent-guide.md) and the [Harness API](spec/harness-api.md#library-folders).

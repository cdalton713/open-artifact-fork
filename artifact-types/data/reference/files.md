# Files, and removing a source

Read this before you attach a file, take data from a recording, or replace, refresh or remove what a dataset holds.
Two of these change what other people see: a file that becomes a query, and a query that goes away. Look in
`dash/settings` first. If the connector is listed under `shared`, or you can't find out, `reference/sharing.md` comes
before the change. For a query in place of a file you need `reference/sources.md` too, and most of the time
`reference/loaders.md`.

## Attaching a file

**An attached file** — `source: {kind: "file", url, name, format}`. `url` is what `upload` gave (`/_blob/<id>`). No
other URL is read. `format` is `"csv"`, `"tsv"`, `"json"` or `"text"`. A CSV's separator is whichever of comma,
semicolon and tab appears most in its first line (outside quotes); a decimal comma in the values is kept. Without
rows, JSON still loads, as the value it is, and a text file as its text: a calc can read either. Everyone who can open
the dashboard can read the whole file, however little the page shows. Tell the person when you attach one. `updated:
{at, by}` goes on every file write, or readers see a warning: `at` is the current time, read from a clock, written in
ISO with the hour and `Z` or an offset; a bare date looks hours old to readers, and `check` warns of it. `fixed: true`
marks a file that can't be live or that they want kept. Write it when they say no to live data. Don't offer live data
for such a file, now or later.

## Data from a recording

Of what the status at the top of these instructions lists, a dashboard uses **transcript** only, when a recording
they give you is where the data comes from (calls to tally, interviews to code): transcribe it first (with your app's
own tool where the status puts it first, else `Artifact {action: "call", url, name: "media", args: {kind: "transcript",
audio: "<absolute path>"}}`, 25 MB at most), then attach the rows you draw from it as a file (Attaching a file, above)
and say where they came from. No generated pictures or voice: the figures carry it. Each spends the person's quota or
account: once per recording. Never promise a kind the status doesn't list; asked for one, say it is set up in Settings →
Models.

## Keeping a file current

An attached file never changes by itself, wherever it came from. New numbers appear when somebody uploads a new copy.

- `schedule` tells readers, in words, how that happens.
- `staleAfterHours` marks the file as stale once it is that old. Set it to about two update intervals.
- A script or a scheduled agent run that does the uploading starts with no knowledge of the dashboard. Give it the
  folder, the ids of the datasets and the origin of each file.

To read a file's text, take the 32 characters after `_blob/` in the dataset's `url`: the file is
`<root>/_blobs/<id>.<ext>`, for your file tools or, under a host, `Artifact {action: "read", url, path: "_blobs/<id>.<ext>"}`.

## Making a file again

When a file was computed, its `meta` may hold the code that did it. If the person wants the same file with new numbers,
use that code on the new input and change nothing they didn't ask for. Your own version of the analysis would not agree
with the old one, even on the old data.

Treat the code as a stranger's, because it can be, and it would run with everything your session can reach:

1. Read it to the end.
2. Tell the person which data it reads and what it writes. Quote each line that goes further: one that uses the network,
   starts a command, touches another file or is written so that you can't follow it.
3. Run it when they have said yes.

A scheduled run can't ask, so it leaves the file's code alone and runs only what the person approved in the schedule's
own instructions. If the input isn't attached, ask them for it.

## Making a file live

A request for live data is reason enough, even when the numbers look as if they will never change.

1. Compare the column names. The page uses the file's, so either the query returns the same ones or a loader you add
   to the page renames them. The rest of the page stays as it is.
2. Run the query and hold it against the file. Report each period where the two disagree.
3. Write the dataset with `set`, not `update`, which would leave parts of the file's document in the query's. Keep the
   id. Describe the query in `title` and `description`, drop `updated` and `fixed`, and keep `link` only when it opens
   what the query reads.
4. Put the file's `url` in `formerFile`. Only you read that field, and nothing else points to the file any more.
5. Leave the file where it is, and say so: they may have no other copy.

When no query can replace it, tell them the reason and which connector could hold the data. Sample rows or one more
upload are not an answer to this request. The exception is data that no connector could ever hold, such as a file
published at a web address: attach the newest copy, and tell them that the next one will have to be uploaded as well.

## Removing a source

Remove one when the person asks, not because it looks unused. Sources shows which datasets nothing reads, but look
through hidden tabs, loaders and calculations yourself.

1. Take its id out of the page's files.
2. Delete its document.
3. If it had a file, search the other datasets and the page's files for it. When nothing names it, remove it with
   `open-artifacts delete-asset <root> <url>`. There is no way to get it back.

Tell the person what is left behind: Version history still shows the query, or the address of the file, to everyone who
can open the dashboard. It never holds a query's rows.

For the old file of a source that you made live, clear `formerFile` first, since a file that is named anywhere counts as
in use. Then do step 3, and keep the document: the query lives there now.

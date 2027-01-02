## Sheets: files, versions and recordings

Read this before you export a Sheet, bring a file's rows into it, take data from a recording, or answer a question
about its earlier versions.

### Files in and out

In the global frame, **Share → Export** offers Excel (an editable `.xlsx`) and CSV (the open sheet as plain text). The page
imports a CSV or TSV file as a new sheet, from the add-sheet menu (the list button at the bottom left) or
dropped on the page, with a preview where the person changes column types and headings before applying it.
An Excel file (`.xlsx`) the page does not read itself: its **Import from Excel** (in the same menu, while the
owner has a listening agent) saves the file they choose in `<root>/sheet/imports/` and sends you a request to bring it in
(see "Requests from the page").

When the person wants the Sheet as an Excel file, run `export`. It makes the file the page's Excel export
makes, writes it to `<root>/exports/<title>.xlsx` or the path or folder you give, and prints `{file, bytes,
notCarriedOver?}`. `notCarriedOver` lists what Excel will not show the way the Sheet does: tell the person.
Which charts an Excel export keeps, and a CSV of one sheet's displayed values: `reference/cli.md`, Exports.
To bring a file's rows into the Sheet yourself,
read the file and write them with `update`.

No call imports an entire .xlsx or .csv file. A person brings in an Excel file with the page's Import from
Excel, which reaches you as a request, and a CSV with the page's own import. Data you produce yourself is
written as cells, split over several updates when there is a lot of it.

When the person wants rows from another service that stay fetchable, such as a list one of your tools gives, make
a connected table (`reference/connected-tables.md`): a sheet that keeps its call, whose rows you fetch again when
the owner presses Refresh. For rows written once, write them with `update`.

### Generated transcripts

Of what the status at the top of these instructions lists, a Sheet uses **transcript** only, when a recording they
give you is where the data comes from (calls to log, interviews to code): transcribe it first (with your app's own tool
where the status puts it first, else `Artifact {action: "call", url, name: "media", args: {kind: "transcript", audio:
"<absolute path>"}}`, 25 MB at most), then write the rows you draw from it with `update` and say where they came from.
No generated pictures or voice. Each spends the person's quota or account: once per recording. Never promise a kind the
status doesn't list; asked for one, say it is set up in Settings → Models.

### Version history

The page keeps the Sheet's history: its clock button lists the versions (edits made close together, with who
made them; yours show as the agent), opens one to look at, and restores it. A cell's menu shows that cell's
and its row's history. Restoring is an edit like any other, so it can be undone or restored past. There is
no command for it: when the person wants an earlier version back, tell them where it is, or read the cells
now and write back what they ask for.

With a model available, the person can right-click editable cells and choose **Suggest tools** after typing
in the formatting search field. Only the person can apply a suggestion. See `reference/formats.md`.

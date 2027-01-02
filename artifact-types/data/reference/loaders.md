# A loader

Some tools answer with something other than a list of rows. `dash.loader(id, {description, fn})` turns such an answer
into rows, which is worth doing: a reader can mark, preview and download rows cell by cell, and nothing else. To see
whether a dataset needs one, look in `runs`: `rows: 0` next to `value: true` on an `ok` run is an answer the page could
not read as rows.

`fn` runs after the dataset's own call, each time the dataset loads. It gets one object:

| Field | Holds |
|---|---|
| `answer` | what the tool said, parsed when it is JSON and taken out of a lone `result` key. An attached file gives its text, or its value when it is JSON. |
| `items` | every piece, parsed, when a tool answers in several (one per email, then one on paging). `answer` is the first of them. |
| `args` | the arguments of the call, with the filters' values in place |
| `call` | asks the same connector again: see below |
| `read` | the ready-made parsers: see below |

A dataset without a loader shows `answer` alone, so the other pieces go unseen. `runs` then has `onlyFirstOf` and how
many there were, and `check` reports `items_unread`.

`fn` returns one of these:

- a list of row objects
- `{data, columns, meta, truncated}`, or the same with `rows` for `data`; `truncated: true` says that rows are missing
- `{data}` by itself, for a record

**Work from a real answer.** Make the call yourself first and write the loader for what came back.

- Atlassian's tools, and some others, send each answer in two forms, structured and as text, whose shapes can differ.
  `answer` is the structured form. Your session most likely showed you the text, which the loader finds in `items[0]`.
  Look for the rows in both, and throw if neither has them.
- A call can succeed and still carry a failure, a job that has not finished or half the rows. The page fails the load
  for you when it sees an `error` key (text, or `{message}`). For any other failure, throw an `Error` that repeats what
  the connector said: returning no rows would show the reader a zero that isn't one.
- Follow the column types the connector reports. Amounts become numbers. Codes such as "02139" stay text, and so do ids
  past 2^53, whose last digits a number can't hold.
- Keep the function self-contained. Readers can open its code, and the dataset loads again whenever that code changes.

**Say where the numbers come from.** `meta` is a list of `{label, value, type?: "code", lang?}`, shown to readers who
want to check a figure. Fill it from the answer only: the SQL the tool reports it ran, the filters built into a measure,
a link to the run. `label` and `value` must be text; other entries are left out. A loader over a JSON file that returns
no `meta` keeps the one in the file.

One entry has a meaning of its own: `{type: "certified", by?, at?, url?}` is the tool vouching for its answer. Sources
then marks the query as certified in its connector and shows who (`by`), when (`at`, an ISO date or time) and a link
(`url`, https). Pass it on exactly as the tool sent it, and never make one up from the query's title, description,
arguments or code.

## Calling again

`await call(tool, args)` returns the next answer in the form `answer` has; add `{items: true}` as a third argument to
get the form `items` has. Use it for the next page of a list, or to wait for a job.

- Calls wait for each other. An identical call goes out once a second at the most, and 15 minutes is the limit for the
  load as a whole.
- Every reader's every load pays for all of them, so fetch what the page draws, then stop and set `truncated: true`.
- Readers see only the dataset's own call in Sources, and sharing a connector approves only that one. When the second
  call is worth checking, give it a dataset (`reference/dependent-calls.md`).
- If the call does nothing but ask whether a job is done, say so with `{poll: true}` as the third argument.

## Parsers

The functions on `read` know the answers of common connectors. Each returns a promise of
`{data, columns, truncated, meta}`, so `return` it as it is, or `await` it first if you want to look inside or change
something. When the connector reports an error, the parser throws it in the same words. `truncated: true` with no
`data` means the answer claims rows and the parser found none: look for them under another key or behind another call. A
loader that hands that back unchanged makes the source fail.

| Parser | Reads | Also |
|---|---|---|
| `read.bigquery(answer)` | BigQuery's JSON | If the query is still running, asks `get_query_results` with `projectId`, `jobId`, `timeoutMs: 20000`, and the `location` the answer named, if any. |
| `read.databricks(answer)` | a statement | If it is still running, asks `poll_sql_result` with its `statement_id`. Values have their column's type. |
| `read.snowflake(answer)` | a `result_set` | Values have their column's type. In a text column, NULL reads as `""`. |
| `read.governed(answer)` | XML with a `<query_result>` | |
| `read.sheet(answer, options?)` | what a sheet's `readCells` returns | The next section. |

Two limits with Databricks and Snowflake: long decimals are rounded, and what a number can't hold exactly (an integer
from 2^53 up) is left as text, as every date is.

### A sheet's cells

A sheet is a live document: rows, columns and headings move while the `range` in the source stays as you wrote it. Name the columns the page needs and the parser looks for them itself:

```js
dash.loader('pipeline', {
  description: 'Open orders, one row each',
  fn: ({ answer, read }) => read.sheet(answer, { columns: ['Order', 'Region', 'Value'] }),
});
```

- The heading row may be anywhere in the range. Only the columns you listed come back, under those names.
- If a heading was renamed or deleted, the load fails and says so. That is better than a chart of zeros.
- A row where one of those cells is a bare `SUM`, `AVERAGE`, `COUNT`, `MIN` or `MAX` over its own column is dropped, so a total never adds to the rows it sums. Pass `totals: true` when the page is meant to show it.
- Ask for more than the table fills today (`A1:Z5000`): empty rows and columns at the end cost nothing, and a tight range loses its last column the day someone inserts one. Keep it tighter only if another table sits beside this one, or if the sheet needs more than one call.
- When a range is refused for its size, ask for fewer columns, or read the rows in several calls.

Called without `columns`, the parser takes the first row with anything in it as the headings. Either way it needs that row, so a later page of the same sheet can't be read on its own. A formula that fails comes through as its error text, such as `#DIV/0!`.

### Rows inside text

A SQL tool may put its rows inside a note addressed to the model. With Supabase's `execute_sql`, `answer` is one
string. The rows are JSON between two `untrusted-data` tags that carry an id, a new one each time. The note talks about
the tag too, so look for it at the start of a line:

```js
const OPEN = /^<untrusted-data-([^>]+)>$/m;
const tag = OPEN.exec(answer);
const end = tag ? answer.indexOf(`\n</untrusted-data-${tag[1]}`, tag.index) : -1;
if (end < 0) throw new Error(answer);
return JSON.parse(answer.slice(tag.index + tag[0].length, end));
```

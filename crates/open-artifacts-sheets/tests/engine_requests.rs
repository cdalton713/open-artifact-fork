//! Requests the page sends that the engine takes: rich text in a paste from another program, the values a filter
//! asks for in rows inserted under it, and figures read at face value in a percent column.

use open_artifacts_sheets::{answer_utility_request_json, SystemClock, WorkbookSession};
use serde_json::{json, Value};

/// A session with one sheet, its edits saved as soon as they are sent.
struct Book {
    session: WorkbookSession,
    sheet: String,
    row_base: String,
    column_base: String,
    revision: u64,
    edits: u32,
}

impl Book {
    fn new() -> Book {
        let mut session = WorkbookSession::new(Box::new(SystemClock::default()));
        let mut book = Book { session: WorkbookSession::new(Box::new(SystemClock::default())), sheet: String::new(), row_base: String::new(), column_base: String::new(), revision: 0, edits: 0 };
        std::mem::swap(&mut book.session, &mut session);
        book.ask(json!({"kind": "answerBeforeCalculating"}));
        book.ask(json!({"kind": "receiveServerRevision", "revision": 0}));
        let ops = book.edit(json!({"kind": "addSheet", "afterSheet": null, "nameStem": "Sheet"}));
        let rows = ops.iter().find(|op| op["kind"] == "insertRows").expect("rows");
        let columns = ops.iter().find(|op| op["kind"] == "insertColumns").expect("columns");
        book.sheet = rows["sheetId"].as_str().unwrap().to_owned();
        book.row_base = rows["rows"]["base"].as_str().unwrap().to_owned();
        book.column_base = columns["columns"]["base"].as_str().unwrap().to_owned();
        book
    }

    fn ask(&mut self, request: Value) -> Value {
        serde_json::from_str(&self.session.answer_json(&request.to_string())).unwrap()
    }

    fn row(&self, n: u32) -> String {
        format!("{}.{n}", self.row_base)
    }

    fn column(&self, n: u32) -> String {
        format!("{}.{n}", self.column_base)
    }

    fn queue(&mut self, edit: Value, shown: Option<Value>) -> Value {
        self.edits += 1;
        let mut request = json!({
            "kind": "queueEdit",
            "opId": format!("op{}", self.edits),
            "newIdCode": format!("baaaaaaaa{}", (b'a' + self.edits as u8) as char),
            "edit": edit,
        });
        if let Some(shown) = shown {
            request["shownToThePerson"] = shown;
        }
        self.ask(request)
    }

    /// Queues an edit (showing first what it asks to), saves it, and gives the operations it sent.
    fn edit(&mut self, edit: Value) -> Vec<Value> {
        let mut answer = self.queue(edit.clone(), None);
        if answer["kind"] == "toBeShownFirst" {
            self.edits -= 1;
            answer = self.queue(edit, Some(answer["textThatNoCellShows"].clone()));
        }
        assert_eq!(answer["kind"], "editQueued", "{answer}");
        let mut ops = Vec::new();
        let mut step = answer["syncState"]["nextStep"].clone();
        while step["kind"] == "sendEdit" {
            ops.extend(step["recordedEdit"]["ops"].as_array().unwrap().iter().cloned());
            self.revision += 1;
            let saved = self.ask(json!({
                "kind": "receiveSendOutcome",
                "opId": step["opId"],
                "outcome": {"kind": "saved", "revision": self.revision},
            }));
            step = saved["nextStep"].clone();
        }
        ops
    }

    fn inputs(&mut self, cells: &[(String, String)]) -> Vec<Value> {
        let at: Vec<Value> = cells.iter().map(|(r, c)| json!({"r": r, "c": c})).collect();
        let answer = self.ask(json!({"kind": "readCells", "sheetId": self.sheet, "cells": at}));
        cells
            .iter()
            .map(|(r, c)| {
                let cell = answer["cells"].as_array().unwrap().iter().find(|cell| cell["r"] == *r && cell["c"] == *c);
                cell.map_or(Value::Null, |cell| cell["input"].clone())
            })
            .collect()
    }

    /// A paste of one row of cells of another program at the top left.
    fn paste(&self, cells: Vec<Value>) -> Value {
        json!({
            "kind": "pasteCellsOfAnotherProgram",
            "selected": {
                "sheetId": self.sheet,
                "rows": [{"base": self.row_base, "first": 0, "count": 1}],
                "oneColumn": self.column(0),
                "otherColumn": self.column(0),
            },
            "rows": [cells],
            "looks": [],
        })
    }

    fn first_row(&self, count: u32) -> Vec<(String, String)> {
        (0..count).map(|c| (self.row(0), self.column(c))).collect()
    }
}

fn cell(shown: &str, paragraphs: Value) -> Value {
    json!({"shown": shown, "shownWithLooks": {"paragraphs": paragraphs}, "value": null, "formulaByOffsets": null, "look": null})
}

fn run(text: &str, marks: &[&str], link: Option<&str>) -> Value {
    json!({"text": text, "marks": marks, "link": link})
}

fn para(runs: Vec<Value>) -> Value {
    json!({"list": {"kind": "none"}, "runs": runs})
}

const LINK: &str = "https://example.com/a/path/that/is/long/enough/to/be/shown/first";

#[test]
fn a_paste_of_another_program_keeps_rich_text() {
    let mut book = Book::new();
    let paste = book.paste(vec![
        cell("hello world", json!([para(vec![run("hello ", &["bold", "bold"], None), run("world", &[], Some(""))])])),
        cell("site", json!([{"list": {"kind": "bullet", "level": 0}, "runs": [run("site", &[], Some(LINK))]}])),
        // A link not to the web is dropped: nothing rich is left.
        cell("mail", json!([para(vec![run("mail", &[], Some("mailto:a@b.c"))])])),
        // A number wins over rich text.
        cell("12", json!([para(vec![run("1", &["italic"], None), run("2", &[], None)])])),
        // Text that is not what the cell shows counts for nothing.
        cell("a b", json!([para(vec![run("a  b", &["bold"], None)])])),
        // A line break in a run starts a paragraph, and a mark on all of the text is the cell's look instead.
        cell("x\ny", json!([para(vec![run("x\ny", &["italic"], None), run("", &["bold"], None)])])),
    ]);
    let ops = book.edit(paste);
    let cells = book.first_row(6);
    let inputs = book.inputs(&cells);
    assert_eq!(
        inputs[0],
        json!({"kind": "richText", "paragraphs": [para(vec![run("hello ", &["bold"], None), run("world", &[], None)])]})
    );
    assert_eq!(
        inputs[1],
        json!({"kind": "richText", "paragraphs": [{"list": {"kind": "bullet", "level": 0}, "runs": [run("site", &[], Some(LINK))]}]})
    );
    assert_eq!(inputs[2], json!({"kind": "text", "value": "mail"}));
    assert_eq!(inputs[3], json!({"kind": "number", "value": 12.0}));
    assert_eq!(inputs[4], json!({"kind": "text", "value": "a b"}));
    assert_eq!(inputs[5], json!({"kind": "text", "value": "x\ny"}));
    // The italic all over the last cell is its font.
    let fonts: Vec<&Value> = ops
        .iter()
        .filter(|op| op["kind"] == "setCellFormats")
        .flat_map(|op| op["formats"].as_array().unwrap())
        .filter(|f| f["format"]["font"].is_object())
        .collect();
    assert_eq!(fonts.len(), 1, "{fonts:?}");
    assert_eq!(fonts[0]["format"]["font"], json!({"italic": true}));
    assert_eq!(fonts[0]["columns"][0]["first"], 5);
}

#[test]
fn rich_text_too_large_is_plain_text() {
    let mut book = Book::new();
    let runs = |n: usize| -> Vec<Value> {
        (0..n).map(|i| run(if i % 10 == 0 { "x" } else { "y" }, if i % 2 == 1 { &["bold"] } else { &[] }, None)).collect()
    };
    let text = |n: usize| runs(n).iter().map(|r| r["text"].as_str().unwrap().to_owned()).collect::<String>();
    let paste = book.paste(vec![
        cell(&text(253), json!([para(runs(253))])),
        cell(&text(254), json!([para(runs(254))])),
        cell(&format!("{}\n{}", text(126), text(126)), json!([para(runs(126)), para(runs(126))])),
        cell(&format!("{}\n{}", text(127), text(126)), json!([para(runs(127)), para(runs(126))])),
    ]);
    book.edit(paste);
    let cells = book.first_row(4);
    let kinds: Vec<Value> = book.inputs(&cells).into_iter().map(|input| input["kind"].clone()).collect();
    assert_eq!(kinds, vec![json!("richText"), json!("text"), json!("richText"), json!("text")]);
}

#[test]
fn links_pasted_with_rich_text_are_shown_first() {
    let mut book = Book::new();
    let short = "https://a.b";
    let paste = book.paste(vec![
        cell("one", json!([para(vec![run("one", &[], Some(LINK))])])),
        cell("two", json!([para(vec![run("t", &[], Some(LINK)), run("wo", &["bold"], Some(short))])])),
    ]);
    let answer = book.queue(paste.clone(), Some(json!([])));
    assert_eq!(answer["kind"], "toBeShownFirst", "{answer}");
    // Once, the short link not at all.
    assert_eq!(answer["textThatNoCellShows"], json!([{"r": book.row(0), "c": book.column(0), "written": LINK}]));
    book.edits -= 1;
    book.edit(paste.clone());
    // A link a cell holds already is not shown again.
    let answer = book.queue(paste, Some(json!([])));
    assert_eq!(answer["kind"], "editQueued", "{answer}");
}

#[test]
fn rows_inserted_under_a_filter_take_its_values() {
    let mut book = Book::new();
    let test = |c: String, asked: Value| json!({"anyOf": [{"c": c, "asked": asked}]});
    let filter = json!({"allOf": [
        test(book.column(0), json!({"kind": "isOneOf", "values": [{"kind": "text", "value": "Open"}]})),
        test(book.column(1), json!({"kind": "meets", "condition": {"kind": "textIs", "text": "  1,234 "}})),
        test(book.column(2), json!({"kind": "isOneOf", "values": [{"kind": "text", "value": "a"}, {"kind": "text", "value": "b"}]})),
        test(book.column(3), json!({"kind": "meets", "condition": {"kind": "numberIs", "comparison": "equalTo", "operand": {"kind": "number", "number": 7}}})),
        test(book.column(3), json!({"kind": "isOneOf", "values": [{"kind": "text", "value": "7"}]})),
        test(book.column(4), json!({"kind": "meets", "condition": {"kind": "booleanIs", "value": true}})),
        test(book.column(4), json!({"kind": "isOneOf", "values": [{"kind": "boolean", "value": false}]})),
        test(book.column(5), json!({"kind": "isNoneOf", "values": [{"kind": "text", "value": "a"}]})),
        test("col_nothere.0".to_owned(), json!({"kind": "isOneOf", "values": [{"kind": "text", "value": "a"}]})),
    ]});
    let ops = book.edit(json!({
        "kind": "insertRows", "sheetId": book.sheet, "afterRow": book.row(2), "count": 2, "valuesFromFilter": filter,
    }));
    assert_eq!(ops[0]["kind"], "insertRows");
    assert_eq!(ops[1]["kind"], "setCells");
    let base = ops[0]["rows"]["base"].as_str().unwrap().to_owned();
    for n in 0..2 {
        let cells: Vec<(String, String)> = (0..6).map(|c| (format!("{base}.{n}"), book.column(c))).collect();
        assert_eq!(
            book.inputs(&cells),
            vec![
                json!({"kind": "text", "value": "Open"}),
                json!({"kind": "number", "value": 1234.0}),
                Value::Null,
                json!({"kind": "number", "value": 7.0}),
                Value::Null,
                Value::Null,
            ]
        );
    }
}

#[test]
fn a_filter_that_does_not_read_is_refused() {
    let mut book = Book::new();
    let edit = json!({
        "kind": "insertRows", "sheetId": book.sheet, "afterRow": null, "count": 1, "valuesFromFilter": {"allOf": []},
    });
    let answer = book.queue(edit, None);
    assert_eq!(answer, json!({"kind": "refused", "refusal": "unreadableRequest"}));
}

#[test]
fn a_column_of_formulas_takes_no_value_of_a_filter() {
    let mut book = Book::new();
    let cells = json!([{"r": book.row(1), "c": book.column(0), "text": "=1+2"}, {"r": book.row(1), "c": book.column(1), "text": "x"}]);
    book.edit(json!({"kind": "pasteTexts", "sheetId": book.sheet, "cells": cells, "pastedTextIs": "asTyped", "localeOfTexts": "en-US"}));
    let one = |c: String| json!({"anyOf": [{"c": c, "asked": {"kind": "isOneOf", "values": [{"kind": "number", "value": 5}]}}]});
    let ops = book.edit(json!({
        "kind": "insertRows", "sheetId": book.sheet, "afterRow": book.row(1), "count": 1,
        "formatsFromRow": book.row(1), "valuesFromFilter": {"allOf": [one(book.column(0)), one(book.column(1))]},
    }));
    let set: Vec<&Value> = ops.iter().filter(|op| op["kind"] == "setCells").flat_map(|op| op["cells"].as_array().unwrap()).collect();
    assert_eq!(set.len(), 1, "{set:?}");
    assert_eq!(set[0]["c"], book.column(1));
}

#[test]
fn figures_in_a_percent_column_read_at_face_value() {
    let request = json!({
        "kind": "readTextsUnderAColumnReading",
        "reading": {"kind": "percent", "decimalSign": "point", "decimalPlaces": 1, "numberAloneIs": "noPercentage"},
        "texts": ["12", "1,234", "1,234.5", "5%", "(2,000)", "1,234e2", "", "abc"],
        "locale": "en-US",
    });
    let answer: Value = serde_json::from_str(&answer_utility_request_json(&request.to_string())).unwrap();
    let figure = |n: f64, p: &str| json!({"kind": "fits", "input": {"kind": "number", "value": n}, "numberFormat": {"pattern": p}});
    assert_eq!(
        answer["read"],
        json!([
            figure(12.0, "General"),
            figure(1234.0, "#,##0"),
            figure(1234.5, "#,##0.00"),
            {"kind": "fits", "input": {"kind": "number", "value": 0.05}, "numberFormat": null},
            figure(-2000.0, "#,##0"),
            figure(123400.0, "#,##0"),
            {"kind": "blank"},
            {"kind": "doesNotFit"},
        ])
    );
    assert_eq!(answer["numberFormat"], json!({"pattern": "0.0%"}));
}

#[test]
fn a_comma_column_groups_with_points() {
    let request = json!({
        "kind": "readTextsUnderAColumnReading",
        "reading": {"kind": "percent", "decimalSign": "comma", "decimalPlaces": 0, "numberAloneIs": "noPercentage"},
        "texts": ["1.234,5", "1 234", "7,5"],
    });
    let answer: Value = serde_json::from_str(&answer_utility_request_json(&request.to_string())).unwrap();
    let patterns: Vec<Value> = answer["read"].as_array().unwrap().iter().map(|r| r["numberFormat"]["pattern"].clone()).collect();
    assert_eq!(patterns, vec![json!("#,##0.00"), json!("#,##0"), json!("General")]);
}

#[test]
fn an_import_gives_figures_their_own_patterns() {
    let mut book = Book::new();
    let reading = json!({"kind": "read", "reading": {"kind": "percent", "decimalSign": "point", "decimalPlaces": 1, "numberAloneIs": "noPercentage"}});
    let ops = book.edit(json!({
        "kind": "importTableAsNewSheet", "afterSheet": null, "name": "M", "headerRows": 1,
        "rows": [["v"], ["1,234"], ["5%"], ["12"], ["2,000"], ["1,234.5"]],
        "columns": [reading],
    }));
    let patterns: Vec<(Value, Vec<Value>)> = ops
        .iter()
        .filter(|op| op["kind"] == "setCellFormats")
        .flat_map(|op| op["formats"].as_array().unwrap())
        .map(|f| (f["format"]["numberFormat"]["pattern"].clone(), f["rows"].as_array().unwrap().iter().map(|r| json!([r["first"], r["count"]])).collect()))
        .collect();
    assert_eq!(
        patterns,
        vec![
            (json!("0.0%"), vec![json!([1, 5])]),
            (json!("#,##0"), vec![json!([1, 1]), json!([4, 1])]),
            (json!("#,##0.00"), vec![json!([5, 1])]),
            (json!("General"), vec![json!([3, 1])]),
        ]
    );
}

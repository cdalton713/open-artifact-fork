//! The formula kept on a connected column is the one a person edits. Its first record
//! holds a separate MAP formula that supplies the current field values to each row.
use crate::formula::{parse, Reference, StoredFormula, TableRows};
use crate::workbook::Workbook;
use serde::Deserialize;
use std::borrow::Cow;

pub(super) fn read<'de, D: serde::Deserializer<'de>>(d: D) -> Result<StoredFormula, D::Error> {
    let formula = StoredFormula::deserialize(d)?;
    if formula.text_between_references.len() != formula.references.len() + 1 {
        return Err(serde::de::Error::custom("a formula has one more text piece than references"));
    }
    Ok(formula)
}

fn row_column<'a>(piece: &str, reference: &'a Reference, sheet: &str) -> Option<&'a str> {
    match reference {
        Reference::TableColumn { sheet_id, c, has_its_heading: false } if sheet_id == sheet && piece.ends_with('@') => Some(c),
        _ => None,
    }
}

/// The stored @ marker identifies a current-row reference and is outside the expression grammar.
pub(crate) fn parseable_pieces<'a>(formula: &'a StoredFormula, column_sheet: Option<&str>) -> Cow<'a, [String]> {
    let mut pieces = Cow::Borrowed(formula.text_between_references.as_slice());
    if let Some(sheet) = column_sheet {
        for (i, (piece, reference)) in formula.text_between_references.iter().zip(&formula.references).enumerate() {
            if row_column(piece, reference, sheet).is_some() {
                pieces.to_mut()[i].pop();
            }
        }
    }
    pieces
}

/// Formula text with this-row references spelt using the current display names.
pub(crate) fn text(workbook: &Workbook, sheet_index: usize, formula: &StoredFormula) -> String {
    let sheet = &workbook.sheets[sheet_index];
    let mut out = String::new();
    let explicit = crate::typing::formula::names::shadowed(workbook, formula, Some(&sheet.id));
    for (i, piece) in formula.text_between_references.iter().enumerate() {
        out.push_str(piece);
        let Some(reference) = formula.references.get(i) else { continue };
        if let Some(c) = row_column(piece, reference, &sheet.id) {
            out.pop();
            if let Some(column) =
                workbook.bases.parse(c).filter(|&id| sheet.columns.contains(id)).and_then(|id| sheet.connected.columns.get(&id))
            {
                let name = &column.name;
                if name.chars().all(|c| !c.is_ascii() || c.is_ascii_alphanumeric() || matches!(c, '.' | '_')) {
                    out.push_str(&format!("[@{name}]"));
                } else {
                    out.push_str(&format!("[@[{}]]", super::column_name_text(name)));
                }
                continue;
            }
        }
        let shadowed_range = match reference {
            Reference::NamedRange { named_range_id } if explicit.contains(&i) =>
                workbook.named_range(named_range_id).map(|range| range.cells.as_fixed_reference()),
            _ => None,
        };
        let name = workbook.reference_text_moved(sheet_index, shadowed_range.as_ref().unwrap_or(reference), 0);
        out.push_str(&name);
        if name != "#REF!" && explicit.contains(&i)
            && matches!(reference, Reference::TablePart { rows: TableRows::Records, columns: None, .. })
        {
            out.push_str("[#Data]");
        }
    }
    match crate::locale::find(&workbook.locale) {
        Some(locale) => crate::formula_text::in_locale(&out, locale),
        None => out,
    }
}

/// One array argument per distinct current-row reference, in first-use order. The last argument
/// drives the full height even for constant formulas, using SEQUENCE when no field column remains.
pub(super) fn calculation(formula: &StoredFormula, sheet: &str, field: Option<&str>, rows: usize) -> Option<StoredFormula> {
    if rows == 0 || (formula.references.is_empty() && formula.text_between_references[0].trim() == "=") {
        return None;
    }
    let mut prefix = "_r".to_owned();
    let lower = formula.text_between_references.join("\0").to_ascii_lowercase();
    while lower.contains(&prefix) {
        prefix.insert(0, '_');
    }
    let mut arguments: Vec<&str> = Vec::new();
    let mut body = String::new();
    let mut pieces = Vec::new();
    let mut references = Vec::new();
    let mut unmarked = formula.clone();
    for (i, piece) in formula.text_between_references.iter().enumerate() {
        body.push_str(piece);
        let Some(reference) = formula.references.get(i) else { continue };
        if let Some(c) = row_column(piece, reference, sheet) {
            body.pop();
            unmarked.text_between_references[i].pop();
            let index = arguments.iter().position(|&used| used == c).unwrap_or_else(|| {
                arguments.push(c);
                arguments.len() - 1
            });
            body.push_str(&format!("{prefix}{index}"));
        } else {
            pieces.push(std::mem::take(&mut body));
            references.push(reference.clone());
        }
    }
    pieces.push(body);
    if parse(&pieces).is_err() {
        return Some(unmarked);
    }
    let names: Vec<_> = (0..=arguments.len()).map(|i| format!("{prefix}{i}")).collect();
    let mut result = StoredFormula { text_between_references: Vec::new(), references: Vec::new() };
    let mut start = "=MAP(".to_owned();
    for c in arguments.into_iter().chain(field) {
        result.text_between_references.push(std::mem::replace(&mut start, ",".to_owned()));
        result.references.push(Reference::TableColumn { sheet_id: sheet.to_owned(), c: c.to_owned(), has_its_heading: false });
    }
    if field.is_none() {
        start.push_str(&format!("SEQUENCE({rows}),"));
    }
    start.push_str(&format!("LAMBDA({},", names.join(",")));
    start.push_str(pieces[0].strip_prefix('=').expect("parsed formula"));
    result.text_between_references.push(start);
    result.text_between_references.extend(pieces.into_iter().skip(1));
    result.text_between_references.last_mut().expect("formula text").push_str("))");
    result.references.extend(references);
    Some(result)
}

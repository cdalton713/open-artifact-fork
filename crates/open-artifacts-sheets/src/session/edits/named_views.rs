use serde::Deserialize;
use serde_json::Value as Json;

use super::{Made, Refused};
use crate::workbook::load::Op;
use crate::workbook::objects::{NamedView, NamedViewToSet, MOST_NAMED_VIEWS};
use crate::workbook::{Sheet, Workbook};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Edit {
    #[serde(rename_all = "camelCase")]
    SaveNamedView {
        sheet_id: String,
        #[serde(deserialize_with = "crate::workbook::layout::written::maybe_null")]
        named_view_id: Option<String>,
        named_view: NamedView,
        #[serde(default)]
        as_default: bool,
    },
    #[serde(rename_all = "camelCase")]
    RemoveNamedView { sheet_id: String, named_view_id: String },
    #[serde(rename_all = "camelCase")]
    SetDefaultNamedView {
        sheet_id: String,
        cell_table_id: String,
        #[serde(deserialize_with = "crate::workbook::layout::written::maybe_null")]
        named_view_id: Option<String>,
    },
}

pub fn read(edit: &Json) -> Option<Edit> {
    let edit = serde_json::from_value(edit.clone()).ok()?;
    if matches!(&edit, Edit::SaveNamedView { named_view, .. } if !named_view.is_readable()) {
        return None;
    }
    Some(edit)
}

fn saved_view<'a>(sheet: &'a Sheet, id: &str) -> Result<&'a NamedView, Refused> {
    sheet.named_views.get(id).map(|(_, view)| view).ok_or(Refused::Because("unknownNamedView"))
}

// Setting the default updates all the affected views in ID order. Saving a view writes that view last.
fn changed_defaults(sheet: &Sheet, table: &str, chosen: Option<&str>, saving: bool) -> Vec<NamedViewToSet> {
    sheet.named_views.values().filter_map(|(id, view)| {
        let selected = chosen == Some(id.as_str());
        if view.cell_table_id != table || (saving && selected) || view.is_default == selected {
            return None;
        }
        let mut updated = view.clone();
        updated.is_default = selected;
        Some(NamedViewToSet { named_view_id: id.clone(), named_view: Some(updated) })
    }).collect()
}

pub fn make(workbook: &Workbook, edit: Edit, code: &str) -> Result<Made, Refused> {
    let sheet_id = match &edit {
        Edit::SaveNamedView { sheet_id, .. }
        | Edit::RemoveNamedView { sheet_id, .. }
        | Edit::SetDefaultNamedView { sheet_id, .. } => sheet_id,
    };
    let index = workbook.sheet_index(sheet_id).ok_or(Refused::Because("unknownSheet"))?;
    let sheet = &workbook.sheets[index];
    let check_table = |id: &str| {
        sheet.shows_table_of_view(&workbook.bases, id).then_some(()).ok_or(Refused::Because("unknownCellTable"))
    };
    let (sheet_id, named_views) = match edit {
        Edit::SetDefaultNamedView { sheet_id, cell_table_id, named_view_id } => {
            if let Some(id) = &named_view_id {
                if saved_view(sheet, id)?.cell_table_id != cell_table_id {
                    return Err(Refused::Because("namedViewIsOfAnotherTable"));
                }
            }
            check_table(&cell_table_id)?;
            (sheet_id, changed_defaults(sheet, &cell_table_id, named_view_id.as_deref(), false))
        }
        Edit::RemoveNamedView { sheet_id, named_view_id } => {
            saved_view(sheet, &named_view_id)?;
            (sheet_id, vec![NamedViewToSet { named_view_id, named_view: None }])
        }
        Edit::SaveNamedView { sheet_id, named_view_id, mut named_view, as_default } => {
            workbook.named_view_columns_known(&sheet_id, &named_view)?;
            let before = named_view_id.as_deref().map(|id| saved_view(sheet, id)).transpose()?;
            let name = named_view.name.to_lowercase();
            if sheet.named_views.values().any(|(id, view)| {
                Some(id) != named_view_id.as_ref() && name == view.name.to_lowercase()
            }) {
                return Err(Refused::Because("nameOfNamedViewTaken"));
            }
            if before.is_none() && sheet.named_views.len() >= MOST_NAMED_VIEWS {
                return Err(Refused::Because("tooManyNamedViews"));
            }
            if as_default {
                check_table(&named_view.cell_table_id)?;
            }
            if !named_view.name_is_allowed() {
                return Err(Refused::Because("nameOfNamedViewNotAllowed"));
            }
            // The saved data and its size limit exclude the caller's isDefault; only asDefault selects a new default.
            named_view.is_default = false;
            named_view.check_limits().map_err(Refused::Because)?;
            named_view.check_conditions().map_err(Refused::Because)?;
            named_view.is_default = as_default
                || before.is_some_and(|v| v.is_default && v.cell_table_id == named_view.cell_table_id);
            let id = named_view_id.unwrap_or_else(|| format!("nvw_{code}.0"));
            let mut entries = if as_default {
                changed_defaults(sheet, &named_view.cell_table_id, Some(&id), true)
            } else {
                Vec::new()
            };
            if before != Some(&named_view) {
                entries.push(NamedViewToSet { named_view_id: id, named_view: Some(named_view) });
            }
            (sheet_id, entries)
        }
    };
    if named_views.is_empty() {
        Ok(Made::nothing())
    } else {
        Ok(Made::ops(vec![Op::SetNamedViews { sheet_id, named_views }]))
    }
}

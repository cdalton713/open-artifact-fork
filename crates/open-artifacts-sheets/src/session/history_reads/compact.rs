//! A bulk undo only needs the last write to each cell and format property in its reverse operations.
//! Keep partial writes at their original position so intervening sheet operations stay in order.
use hashbrown::{HashMap, HashSet};

use super::objects;
use crate::ids::{Bases, IdRun, LineId};
use crate::session::same_ops;
use crate::workbook::formats::{blocks, read_format, Leaf};
use crate::workbook::load::{CellsToFormat, Op};
use crate::workbook::Workbook;

fn lines<'a>(bases: &'a Bases, runs: &'a [IdRun]) -> impl Iterator<Item = LineId> + 'a {
    runs.iter().flat_map(|r| {
        let base = bases.find(&r.base).expect("validated format range");
        (r.first..r.first.saturating_add(r.count)).map(move |n| LineId { base, n })
    })
}

// Object writes replace the entry with that id. A view id, for example, can be written on either
// side of a cell edit. Keep the namespaces for sheet-scoped and workbook-scoped objects distinct.
#[derive(Default)]
struct Objects {
    declarations: objects::Declarations,
    seen: HashMap<(std::mem::Discriminant<Op>, String, String), bool>,
}

impl Objects {
    fn prune(&mut self, op: &mut Op, changed: &mut bool) -> bool {
        let family = std::mem::discriminant(op);
        let mut keep = |sheet: &str, id: &str, present: bool| {
            let previous = self.seen.insert((family, sheet.to_owned(), id.to_owned()), present);
            // Removing an object before recreating it may detach other objects that refer to it.
            let needed = previous.is_none() || (!present && previous == Some(true));
            *changed |= !needed;
            needed
        };
        match op {
            Op::SetSheetNames { names } => {
                names.retain(|v| keep("", &v.sheet_id, true));
                !names.is_empty()
            }
            Op::SetViews { views } => {
                views.retain_mut(|v| {
                    objects::whole(&mut self.declarations.views, v.view_id.clone(), &mut v.view, changed)
                });
                !views.is_empty()
            }
            Op::SetNamedRanges { named_ranges } => {
                named_ranges.retain_mut(|v| {
                    objects::whole(
                        &mut self.declarations.named_ranges,
                        v.named_range_id.clone(),
                        &mut v.named_range,
                        changed,
                    )
                });
                !named_ranges.is_empty()
            }
            Op::SetConditionalFormats {
                sheet_id,
                conditional_formats,
            } => {
                conditional_formats.retain_mut(|v| {
                    self.declarations
                        .rule(sheet_id, &v.conditional_format_id, &mut v.conditional_format, changed)
                });
                !conditional_formats.is_empty()
            }
            Op::SetPlacements { sheet_id, placements } => {
                placements.retain(|v| {
                    self.declarations
                        .placement(sheet_id, &v.placement_id, v.placement.is_some(), changed)
                });
                !placements.is_empty()
            }
            Op::SetNamedViews { sheet_id, named_views } => {
                named_views.retain_mut(|v| {
                    objects::whole(
                        &mut self.declarations.named_views,
                        (sheet_id.clone(), v.named_view_id.clone()),
                        &mut v.named_view,
                        changed,
                    )
                });
                !named_views.is_empty()
            }
            Op::SetDropdowns { sheet_id, dropdowns } => {
                dropdowns.retain(|v| keep(sheet_id, &v.dropdown_id, v.options.is_some()));
                !dropdowns.is_empty()
            }
            Op::SetConnectedTables { tables } => {
                tables.retain(|v| keep("", &v.sheet_id, v.connected_table.is_some()));
                !tables.is_empty()
            }
            Op::SetSnapshots { snapshots } => {
                snapshots.retain(|v| keep("", &v.sheet_id, v.snapshot.is_some()));
                !snapshots.is_empty()
            }
            Op::SetColumnsOfConnectedTable { sheet_id, columns } => {
                columns.retain(|v| keep(sheet_id, &v.c, v.column.is_some()));
                !columns.is_empty()
            }
            _ => true,
        }
    }
}

/// Returns a shorter, replayable set of reverse operations when writes overlap.
pub(super) fn compact(workbook: &Workbook, bases: &Bases, taken: &[Vec<Op>]) -> Option<Vec<Vec<Op>>> {
    if taken.len() == 1 && taken[0].len() == 1 {
        return None;
    }
    let mut changed = false;
    let mut seen_cells = HashSet::new();
    let mut seen_formats = HashSet::new();
    let mut objects = Objects::default();
    let mut reduced = Vec::new();
    for (group, ops) in taken.iter().enumerate().rev() {
        for op in ops.iter().rev() {
            let keep = match op {
                Op::SetCells { sheet_id, cells, form } => {
                    let remaining: Vec<_> = cells
                        .iter()
                        .filter(|c| seen_cells.insert((sheet_id, &c.r, &c.c)))
                        .collect();
                    changed |= remaining.len() != cells.len();
                    if remaining.is_empty() {
                        continue;
                    }
                    Op::SetCells {
                        sheet_id: sheet_id.clone(),
                        cells: remaining.into_iter().cloned().collect(),
                        form: *form,
                    }
                }
                Op::SetCellFormats { sheet_id, formats } => {
                    let mut retained = Vec::new();
                    let mut overlaps = false;
                    for format in formats {
                        let props = read_format(&format.format)?;
                        for r in lines(bases, &format.rows) {
                            for c in lines(bases, &format.columns) {
                                for (leaf, value) in &props {
                                    if *leaf == Leaf::CellControl || seen_formats.insert((sheet_id, r, c, *leaf)) {
                                        retained.push((*leaf, (r, c), value.clone()));
                                    } else {
                                        overlaps = true;
                                    }
                                }
                            }
                        }
                    }
                    if retained.is_empty() {
                        changed = true;
                        continue;
                    }
                    if overlaps {
                        changed = true;
                        let formats = blocks(bases, retained.iter().map(|(leaf, cell, value)| (*leaf, *cell, value)))
                            .into_iter()
                            .map(|(rows, columns, format)| CellsToFormat { rows, columns, format })
                            .collect();
                        Op::SetCellFormats {
                            sheet_id: sheet_id.clone(),
                            formats,
                        }
                    } else {
                        op.clone()
                    }
                }
                _ => {
                    let mut op = op.clone();
                    if !objects.prune(&mut op, &mut changed) {
                        continue;
                    }
                    op
                }
            };
            reduced.push((group, keep));
        }
    }
    if !changed {
        return None;
    }
    let mut state = workbook.clone();
    let mut kept: Vec<(usize, Op, Op)> = Vec::new();
    for (group, op) in reduced.into_iter().rev() {
        let reverse = state.apply_in_place(std::slice::from_ref(&op)).ok()?.pop()?;
        if same_ops(std::slice::from_ref(&reverse), std::slice::from_ref(&op)) {
            continue;
        }
        if kept
            .last()
            .is_some_and(|(_, _, back)| same_ops(std::slice::from_ref(&op), std::slice::from_ref(back)))
        {
            kept.pop();
        } else {
            kept.push((group, op, reverse));
        }
    }
    let mut result = vec![Vec::new(); taken.len()];
    for (group, op, _) in kept {
        result[group].push(op);
    }
    result.retain(|ops| !ops.is_empty());
    Some(result)
}

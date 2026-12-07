//! Complete view and conditional format declarations can carry the values that later reverse
//! operations will restore. Keeping each declaration in place preserves its ordering relative to
//! sheet operations. Partial writes need only the properties that survive later writes.
use hashbrown::hash_map::Entry;
use hashbrown::{HashMap, HashSet};
use std::hash::Hash;

use crate::workbook::named_ranges::NamedRange;
use crate::workbook::objects::{ConditionalFormatPatch, NamedView, View};

#[derive(Default)]
pub(super) struct Declarations {
    rules: HashMap<(String, String), Option<ConditionalFormatPatch>>,
    pub(super) views: HashMap<String, Option<View>>,
    pub(super) named_views: HashMap<(String, String), Option<NamedView>>,
    pub(super) named_ranges: HashMap<String, Option<NamedRange>>,
    placements: HashSet<(String, String)>,
}

/// Keep complete declarations with their final value, in their original position. Keep a removal
/// before recreation, which may affect references to a view or a named range.
pub(super) fn whole<K: Hash + Eq, V: Clone + PartialEq>(
    state: &mut HashMap<K, Option<V>>,
    key: K,
    value: &mut Option<V>,
    changed: &mut bool,
) -> bool {
    let final_value = match state.entry(key) {
        Entry::Vacant(entry) => {
            entry.insert(value.clone());
            return true;
        }
        Entry::Occupied(entry) => entry.into_mut(),
    };
    let Some(final_value) = final_value else {
        *changed = true;
        return false;
    };
    if let Some(value) = value {
        *changed |= value != final_value;
        value.clone_from(final_value);
    }
    true
}

impl Declarations {
    pub(super) fn placement(&mut self, sheet: &str, id: &str, present: bool, changed: &mut bool) -> bool {
        let key = (sheet.to_owned(), id.to_owned());
        if self.placements.insert(key) {
            return true;
        }
        // A removal can precede recreation. Plain placement writes stand at the last update.
        *changed |= present;
        !present
    }

    pub(super) fn rule(
        &mut self,
        sheet: &str,
        id: &str,
        value: &mut Option<ConditionalFormatPatch>,
        changed: &mut bool,
    ) -> bool {
        let later = match self.rules.entry((sheet.to_owned(), id.to_owned())) {
            Entry::Vacant(entry) => {
                entry.insert(value.clone());
                return true;
            }
            Entry::Occupied(entry) => entry.into_mut(),
        };
        let (Some(patch), Some(later)) = (value, later) else {
            *changed = true;
            return false;
        };
        let complete = patch.ranges.is_some() && patch.priority.is_some() && patch.effect.is_some();
        fn field<T: Clone + PartialEq>(current: &mut Option<T>, later: &mut Option<T>, complete: bool) -> bool {
            if current.is_none() {
                return false;
            }
            if later.is_none() {
                later.clone_from(current);
                return false;
            }
            if complete {
                let changed = current != later;
                current.clone_from(later);
                return changed;
            }
            *current = None;
            true
        }
        *changed |= field(&mut patch.ranges, &mut later.ranges, complete);
        *changed |= field(&mut patch.priority, &mut later.priority, complete);
        *changed |= field(&mut patch.effect, &mut later.effect, complete);
        patch.ranges.is_some() || patch.priority.is_some() || patch.effect.is_some()
    }
}

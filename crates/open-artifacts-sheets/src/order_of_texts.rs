//! The order of texts: in lower case (as Unicode lowers each character,
//! whatever the locale: `I` is `i` in tr-TR too), as people of the workbook's locale order them, by ICU4X's collator
//! for that locale at the second strength (letters before their accented forms, `ä` before `z`, `ß` as `ss`, `ı`
//! before `i` in tr-TR, controls and soft hyphens left out; widths aside), punctuation never left out (as th-TH
//! would). Texts it finds the same are ordered character by character, so that only texts the same
//! in any case are equal.
//!
//! Only the start of a text is ordered as people order it: its first `MOST_CHARACTERS` in lower case, and of the
//! collator's key for them the first `MOST_BYTES_OF_KEY` (a Latin letter is one byte, `-` two, a Chinese character two
//! or three, by the locale; what tells accents apart comes after all of them). Texts the same so far are ordered by all
//! their characters.
//!
//! Comparisons do not carry the locale: the one texts are ordered in is the workbook's, set as a calculation starts
//! and as a session answers (`order_in`).

use std::cell::{Cell, RefCell};
use std::cmp::Ordering;
use std::rc::Rc;

use hashbrown::HashMap;
use icu_collator::options::{AlternateHandling, CollatorOptions, Strength};
use icu_collator::{CollationKeySink, Collator, CollatorBorrowed};

/// How many characters of a text, in lower case, the collator is given.
const MOST_CHARACTERS: usize = 64;
/// How many bytes of the collator's key for them are compared.
const MOST_BYTES_OF_KEY: usize = 64;

thread_local! {
    static LOCALE: Cell<&'static str> = const { Cell::new("en-US") };
    static COLLATORS: RefCell<HashMap<&'static str, Option<CollatorBorrowed<'static>>>> = RefCell::new(HashMap::new());
    /// What the texts compared are ordered by, while they are sorted.
    static KEPT: RefCell<Option<HashMap<Rc<str>, Rc<OrderedBy>>>> = const { RefCell::new(None) };
}

/// Texts from now on ordered as people of a locale order them (its tag, `de-DE`).
pub fn order_in(tag: &'static str) {
    LOCALE.set(tag);
}

/// The locale texts are ordered in.
pub fn locale() -> &'static str {
    LOCALE.get()
}

fn collator(tag: &'static str) -> Option<CollatorBorrowed<'static>> {
    let locale: icu_locale_core::Locale = tag.parse().ok()?;
    let mut options = CollatorOptions::default();
    options.strength = Some(Strength::Secondary);
    options.alternate_handling = Some(AlternateHandling::NonIgnorable);
    Collator::try_new((&locale).into(), options).ok()
}

/// How two texts compare: in lower case, as the locale orders them, then character by character.
pub fn compare(first: &str, second: &str) -> Ordering {
    if first == second {
        return Ordering::Equal;
    }
    OrderedBy::of(first).cmp(&OrderedBy::of(second))
}

/// Whether two texts are the same in any case: those that compare as equal.
pub fn are_the_same(first: &str, second: &str) -> bool {
    first == second || first.chars().flat_map(char::to_lowercase).eq(second.chars().flat_map(char::to_lowercase))
}

/// Sorts what holds texts: what each is ordered by is worked out once, not each time it is compared.
pub fn sorting(sort: impl FnOnce()) {
    KEPT.set(Some(HashMap::new()));
    sort();
    KEPT.set(None);
}

/// What a text is ordered by: the start of the collator's key, then all its characters in lower case.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct OrderedBy {
    key: StartOfKey,
    lower: String,
}

impl OrderedBy {
    fn of(text: &str) -> Rc<OrderedBy> {
        KEPT.with_borrow_mut(|kept| match kept {
            None => Rc::new(OrderedBy::worked_out(text)),
            Some(kept) => match kept.get(text) {
                Some(ordered_by) => Rc::clone(ordered_by),
                None => {
                    let ordered_by = Rc::new(OrderedBy::worked_out(text));
                    kept.insert(text.into(), Rc::clone(&ordered_by));
                    ordered_by
                }
            },
        })
    }

    fn worked_out(text: &str) -> OrderedBy {
        let lower = lower(text);
        let start = lower.char_indices().nth(MOST_CHARACTERS).map_or(&*lower, |(end, _)| &lower[..end]);
        let mut key = StartOfKey(Vec::with_capacity(MOST_BYTES_OF_KEY));
        let tag = LOCALE.get();
        COLLATORS.with_borrow_mut(|collators| {
            if let Some(collator) = collators.entry(tag).or_insert_with(|| collator(tag)) {
                // Refused once the key is full.
                let _ = collator.write_sort_key_to(start, &mut key);
            }
        });
        OrderedBy { key, lower }
    }
}

/// The first bytes of a collator's key.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct StartOfKey(Vec<u8>);

/// The key is as long as it is compared.
struct IsFull;

impl CollationKeySink for StartOfKey {
    type Error = IsFull;
    type State = ();
    type Output = ();

    fn write(&mut self, (): &mut (), bytes: &[u8]) -> Result<(), IsFull> {
        let room = MOST_BYTES_OF_KEY - self.0.len();
        self.0.extend_from_slice(&bytes[..bytes.len().min(room)]);
        if self.0.len() == MOST_BYTES_OF_KEY {
            return Err(IsFull);
        }
        Ok(())
    }

    fn finish(&mut self, (): ()) -> Result<(), IsFull> {
        Ok(())
    }
}

/// A text in lower case, character by character.
fn lower(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_start_is_ordered_as_people_order_it() {
        // 63 letters, then `z` and `é`: within the start. A letter more, and their characters tell.
        let after = |letters: usize, end: &str| "a".repeat(letters) + end;
        assert_eq!(compare(&after(62, "é"), &after(62, "z")), Ordering::Less);
        assert_eq!(compare(&after(64, "é"), &after(64, "z")), Ordering::Greater);
        assert_eq!(compare(&after(80, "B"), &after(80, "b")), Ordering::Equal);
    }

    #[test]
    fn sorting_orders_as_comparing() {
        let mut texts = ["b", "A", "é", "z", "a-b", "a b", "", "E", "é"];
        let mut compared = texts;
        compared.sort_by(|one, other| compare(one, other));
        sorting(|| texts.sort_by(|one, other| compare(one, other)));
        assert_eq!(texts, compared);
        assert_eq!(texts[..3], ["", "A", "a b"]);
    }

    #[test]
    fn the_same_texts_are_those_that_compare_as_equal() {
        let pairs = [("Straße", "STRASSE"), ("I", "ı"), ("É", "é"), ("e\u{301}", "é"), ("a\u{ad}", "a"), ("Σ", "ς")];
        for (one, other) in pairs {
            assert_eq!(are_the_same(one, other), compare(one, other).is_eq(), "{one} {other}");
        }
    }
}

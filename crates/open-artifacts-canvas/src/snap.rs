//! Snapping a moving box (or a resized edge) to other items' edges and centres.

use crate::geom::Rect;

/// One candidate line: a coordinate on one axis and the target's extent on the other.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Feature {
    pub v: f64,
    pub lo: f64,
    pub hi: f64,
}

/// What can be snapped to: x features (vertical lines) and y features (horizontal lines), sorted.
#[derive(Clone, Debug, Default)]
pub struct Targets {
    pub xs: Vec<Feature>,
    pub ys: Vec<Feature>,
    /// The rects themselves, for equal spacing.
    pub boxes: Vec<Rect>,
}

/// One marked distance between two items: a segment from `from` to `to` (along x, or along
/// y when `vertical`) at `at` on the other axis, labelled `size`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gap {
    pub vertical: bool,
    pub from: f64,
    pub to: f64,
    pub at: f64,
    pub size: f64,
}

/// A place along one axis where the moved box leaves equal gaps: the correction that puts
/// it there, and the distances to mark.
#[derive(Clone, Debug, PartialEq)]
pub struct Spacing {
    pub adjust: f64,
    centred: bool,
    pub marks: [Gap; 2],
}

/// A guide line to draw: vertical at x = `at` (or horizontal at y = `at`) from `lo` to `hi`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Guide {
    pub vertical: bool,
    pub at: f64,
    pub lo: f64,
    pub hi: f64,
}

impl Targets {
    pub fn from_rects(rects: impl IntoIterator<Item = Rect>) -> Targets {
        let mut t = Targets::default();
        for r in rects {
            t.boxes.push(r);
            for v in [r.x, r.cx(), r.right()] {
                t.xs.push(Feature { v, lo: r.y, hi: r.bottom() });
            }
            for v in [r.y, r.cy(), r.bottom()] {
                t.ys.push(Feature { v, lo: r.x, hi: r.right() });
            }
        }
        t.xs.sort_by(|a, b| a.v.total_cmp(&b.v));
        t.ys.sort_by(|a, b| a.v.total_cmp(&b.v));
        t
    }
}

/// Edges closer than this count as equal, and boxes that only touch do not overlap.
const SLACK: f64 = 0.01;

/// A rect seen along one axis: its extent on it (`lo`, `hi`) and across it (`c0`, `c1`).
#[derive(Clone, Copy)]
struct Span {
    lo: f64,
    hi: f64,
    c0: f64,
    c1: f64,
}

impl Span {
    fn of(r: &Rect, vertical: bool) -> Span {
        if vertical {
            Span { lo: r.y, hi: r.bottom(), c0: r.x, c1: r.right() }
        } else {
            Span { lo: r.x, hi: r.right(), c0: r.y, c1: r.bottom() }
        }
    }

    fn centre(&self) -> f64 {
        (self.lo + self.hi) * 0.5
    }
}

/// The mark from the end of `a` to the start of `b`, drawn midway through what they share
/// across the axis (through `fallback` when they share nothing).
fn mark(vertical: bool, a: Span, b: Span, size: f64, fallback: f64) -> Gap {
    let (c0, c1) = (a.c0.max(b.c0), a.c1.min(b.c1));
    let at = if c1 - c0 >= SLACK { (c0 + c1) * 0.5 } else { fallback };
    Gap { vertical, from: a.hi, to: b.lo, at, size }
}

/// Every equal-spacing place along x (or y when `vertical`) within `threshold` of the box
/// `r`, which is already aligned on the other axis. Only boxes beside it take part.
pub fn spacings(boxes: &[Rect], r: &Rect, vertical: bool, threshold: f64) -> Vec<Spacing> {
    let m = Span::of(r, vertical);
    let size = m.hi - m.lo;
    let beside: Vec<Span> = boxes.iter().map(|b| Span::of(b, vertical)).filter(|s| m.c1 - s.c0 >= SLACK && s.c1 - m.c0 >= SLACK).collect();
    // A box around the moved one bounds the search rather than taking part.
    let holds = |s: &Span| s.lo <= m.lo + SLACK && s.hi >= m.hi - SLACK;
    let bound = beside.iter().filter(|s| holds(s)).min_by(|a, b| (a.hi - a.lo).total_cmp(&(b.hi - b.lo))).copied();
    let near: Vec<Span> = beside.iter().filter(|s| !holds(s) && bound.is_none_or(|b| s.lo >= b.lo - SLACK && s.hi <= b.hi + SLACK)).copied().collect();
    let (before, after): (Vec<Span>, Vec<Span>) = near.iter().copied().partition(|s| s.centre() < m.centre() - SLACK);
    let by_hi = |a: &Span, b: &Span| a.hi.total_cmp(&b.hi);
    let by_lo = |a: &Span, b: &Span| a.lo.total_cmp(&b.lo);
    let a = before.iter().copied().max_by(by_hi);
    let b = after.iter().copied().min_by(by_lo);
    let a2 = a.and_then(|a| before.iter().copied().filter(|s| s.hi <= a.lo + SLACK).max_by(by_hi));
    let b2 = b.and_then(|b| after.iter().copied().filter(|s| s.lo >= b.hi - SLACK).min_by(by_lo));
    let clear = |from: f64, to: f64| !near.iter().any(|s| s.lo < to - SLACK && s.hi > from + SLACK);
    let middle = (m.c0 + m.c1) * 0.5;
    let moved = |lo: f64| Span { lo, hi: lo + size, ..m };
    let mut out = Vec::new();
    let mut offer = |lo: f64, centred: bool, marks: [Gap; 2]| {
        if (lo - m.lo).abs() <= threshold {
            out.push(Spacing { adjust: lo - m.lo, centred, marks });
        }
    };
    if let (Some(a), Some(b)) = (a, b) {
        let lo = (a.hi + (b.lo - a.hi - size) * 0.5).round();
        let (g1, g2) = ((lo - a.hi).round(), (b.lo - lo - size).round());
        if g1 >= 1.0 && g2 >= 1.0 {
            offer(lo, true, [mark(vertical, a, moved(lo), g1, middle), mark(vertical, moved(lo), b, g2, middle)]);
        }
    }
    if let (Some(a), Some(a2)) = (a, a2) {
        let gap = a.lo - a2.hi;
        if gap.round() >= 1.0 && clear(a2.hi, a.lo) {
            let lo = (a.hi + gap).round();
            offer(lo, false, [mark(vertical, a2, a, gap.round(), middle), mark(vertical, a, moved(lo), gap.round(), middle)]);
        }
    }
    if let (Some(b), Some(b2)) = (b, b2) {
        let gap = b2.lo - b.hi;
        if gap.round() >= 1.0 && clear(b.hi, b2.lo) {
            let lo = (b.lo - gap - size).round();
            offer(lo, false, [mark(vertical, moved(lo), b, gap.round(), middle), mark(vertical, b, b2, gap.round(), middle)]);
        }
    }
    out
}

/// The nearest of `spacings`; a centred place wins over one at most half a unit nearer.
pub fn nearest_spacing(found: &[Spacing]) -> Option<f64> {
    let least = found.iter().map(|s| s.adjust.abs()).fold(f64::INFINITY, f64::min);
    let centred = found.iter().find(|s| s.centred && s.adjust.abs() <= least + 0.5);
    centred.or_else(|| found.iter().find(|s| s.adjust.abs() == least)).map(|s| s.adjust)
}

/// The nearest feature value to `v` within `threshold`, as (target - v).
fn nearest(features: &[Feature], v: f64, threshold: f64) -> Option<f64> {
    let i = features.partition_point(|f| f.v < v);
    let mut best: Option<f64> = None;
    for j in [i.wrapping_sub(1), i] {
        if let Some(f) = features.get(j) {
            let d = f.v - v;
            if d.abs() <= threshold && best.is_none_or(|b| d.abs() < b.abs()) {
                best = Some(d);
            }
        }
    }
    best
}

/// The best correction for any of `values` on one axis.
pub fn snap_values(features: &[Feature], values: &[f64], threshold: f64) -> Option<f64> {
    let mut best: Option<f64> = None;
    for &v in values {
        if let Some(d) = nearest(features, v, threshold)
            && best.is_none_or(|b| d.abs() < b.abs()) {
            best = Some(d);
        }
    }
    best
}

const EPS: f64 = 1e-6;

/// The smallest extent (world units) a resized box may snap down to.
pub const MIN_EXTENT: f64 = 0.5;

/// Corrections (target - v) that move edge `v` onto a feature within `threshold`, keeping
/// the box more than `MIN_EXTENT` across: `dir` is 1 for a right or bottom edge, -1 for
/// a left or top one, `size` the box's current extent on that axis.
pub fn edge_moves(features: &[Feature], v: f64, threshold: f64, dir: f64, size: f64) -> impl Iterator<Item = f64> + '_ {
    let start = features.partition_point(|f| f.v < v - threshold);
    features[start..]
        .iter()
        .take_while(move |f| f.v <= v + threshold)
        .map(move |f| f.v - v)
        .filter(move |d| dir * d + size > MIN_EXTENT)
}

/// The nearest of `edge_moves`.
pub fn snap_edge(features: &[Feature], v: f64, threshold: f64, dir: f64, size: f64) -> Option<f64> {
    edge_moves(features, v, threshold, dir, size).fold(None, |best: Option<f64>, d| if best.is_none_or(|b| d.abs() < b.abs()) { Some(d) } else { best })
}

/// The guide for value `v` on one axis: the nearest feature less than `tol` away (and those on
/// the same line), spanning them and the box's extent `span` on the other axis.
fn guide_near(features: &[Feature], v: f64, tol: f64, vertical: bool, span: (f64, f64)) -> Option<Guide> {
    let at = features.iter().filter(|f| (f.v - v).abs() < tol).min_by(|a, b| (a.v - v).abs().total_cmp(&(b.v - v).abs()))?.v;
    let (lo, hi) = features.iter().filter(|f| (f.v - at).abs() < EPS).fold((span.0, span.1), |(a, b), f| (a.min(f.lo), b.max(f.hi)));
    Some(Guide { vertical, at, lo, hi })
}

/// Guides for every feature of `r` that lines up exactly with a target, spanning both.
pub fn guides_for(t: &Targets, r: &Rect, x_values: &[f64], y_values: &[f64]) -> Vec<Guide> {
    guides_near(t, r, x_values, y_values, EPS)
}

/// `guides_for` with a tolerance: a value within `tol` of a target shows that target's line.
pub fn guides_near(t: &Targets, r: &Rect, x_values: &[f64], y_values: &[f64], tol: f64) -> Vec<Guide> {
    let mut out: Vec<Guide> = x_values.iter().filter_map(|&v| guide_near(&t.xs, v, tol, true, (r.y, r.bottom()))).collect();
    out.extend(y_values.iter().filter_map(|&v| guide_near(&t.ys, v, tol, false, (r.x, r.right()))));
    out.dedup_by(|a, b| a.vertical == b.vertical && (a.at - b.at).abs() < EPS);
    out
}

/// The direction a locked move takes, whichever of across (1, 0), upright (0, 1) and the
/// diagonals (1, ±1) is nearest the drag, and the drag put on it.
pub fn eight_way(dx: f64, dy: f64) -> ((f64, f64), (f64, f64)) {
    let slope = std::f64::consts::SQRT_2 - 1.0;
    if dy.abs() <= dx.abs() * slope {
        ((1.0, 0.0), (dx, 0.0))
    } else if dx.abs() <= dy.abs() * slope {
        ((0.0, 1.0), (0.0, dy))
    } else {
        let s = if dx * dy > 0.0 { 1.0 } else { -1.0 };
        let t = ((dx + dy * s) * 0.5).round();
        ((1.0, s), (t, t * s))
    }
}

/// How a moving box snaps.
#[derive(Clone, Copy, Debug)]
pub struct Move {
    pub threshold: f64,
    /// The direction the move is locked to, as `eight_way` gives it, or (0, 0) when free.
    pub along: (f64, f64),
    /// Whether equal spacing snaps too.
    pub spacing: bool,
}

/// Snaps box `r` (already moved by the raw delta) by its edges, centres and, if asked, the
/// gaps to its neighbours: returns (dx, dy) to add, the guides and the marked gaps.
pub fn snap_move(t: &Targets, r: &Rect, how: Move) -> (f64, f64, Vec<Guide>, Vec<Gap>) {
    let Move { threshold, along, spacing } = how;
    let free = along == (0.0, 0.0);
    let diagonal = along.0 != 0.0 && along.1 != 0.0;
    let (snap_x, snap_y) = (free || along.0 != 0.0, free || along.1 != 0.0);
    let ax = if snap_x { snap_values(&t.xs, &[r.x, r.cx(), r.right()], threshold) } else { None };
    let ay = if snap_y { snap_values(&t.ys, &[r.y, r.cy(), r.bottom()], threshold) } else { None };
    let found = |on: bool, vertical: bool, aligned: Rect| if on && spacing { spacings(&t.boxes, &aligned, vertical, threshold) } else { Vec::new() };
    let gx = found(snap_x, false, r.translate(0.0, ay.unwrap_or(0.0)));
    let gy = found(snap_y, true, r.translate(ax.unwrap_or(0.0), 0.0));
    let choose = |align: Option<f64>, gap: Option<f64>| match (align, gap) {
        (Some(a), Some(g)) => Some(if a.abs() <= g.abs() + 0.5 { a } else { g }),
        (a, g) => a.or(g),
    };
    let x = choose(ax, nearest_spacing(&gx));
    let y = choose(ay, nearest_spacing(&gy));
    let (dx, dy) = if diagonal {
        // Both axes move together: the nearer of their wishes leads.
        let s = along.1;
        let lead = match (x, y) {
            (Some(x), Some(y)) if x.abs() <= y.abs() => x,
            (Some(x), None) => x,
            (_, Some(y)) => y * s,
            (None, None) => 0.0,
        };
        (lead, lead * s)
    } else {
        (x.unwrap_or(0.0), y.unwrap_or(0.0))
    };
    let at = r.translate(dx, dy);
    let xs: &[f64] = if snap_x { &[at.x, at.cx(), at.right()] } else { &[] };
    let ys: &[f64] = if snap_y { &[at.y, at.cy(), at.bottom()] } else { &[] };
    let guides = if spacing { guides_near(t, &at, xs, ys, 0.5 + EPS) } else { guides_for(t, &at, xs, ys) };
    let mut gaps: Vec<Gap> = Vec::new();
    for (list, used) in [(&gx, dx), (&gy, dy)] {
        for g in list.iter().filter(|s| (s.adjust - used).abs() <= 0.5).flat_map(|s| s.marks) {
            if !gaps.contains(&g) {
                gaps.push(g);
            }
        }
    }
    (dx, dy, guides, gaps)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snap_box(t: &Targets, r: &Rect, threshold: f64, snap_x: bool, snap_y: bool) -> (f64, f64, Vec<Guide>) {
        let along = (f64::from(u8::from(snap_x)), f64::from(u8::from(snap_y)));
        let along = if snap_x && snap_y { (0.0, 0.0) } else { along };
        let (dx, dy, guides, _) = snap_move(t, r, Move { threshold, along, spacing: false });
        (dx, dy, guides)
    }

    #[test]
    fn snaps_left_edge_to_neighbours_right_edge() {
        let t = Targets::from_rects([Rect::new(0.0, 0.0, 100.0, 50.0)]);
        // Moving box whose left edge is 3 units right of the target's right edge.
        let r = Rect::new(103.0, 200.0, 40.0, 40.0);
        let (dx, dy, guides) = snap_box(&t, &r, 5.0, true, true);
        assert_eq!(dx, -3.0);
        assert_eq!(dy, 0.0);
        let g = guides.iter().find(|g| g.vertical).unwrap();
        assert_eq!(g.at, 100.0);
        assert_eq!((g.lo, g.hi), (0.0, 240.0), "guide spans target and moving box");
    }

    #[test]
    fn centres_snap_too_and_nearest_wins() {
        let t = Targets::from_rects([Rect::new(0.0, 0.0, 100.0, 100.0)]);
        let r = Rect::new(200.0, 47.0, 10.0, 8.0); // centre y = 51, target centre 50
        let (_, dy, _) = snap_box(&t, &r, 4.0, true, true);
        assert_eq!(dy, -1.0);
    }

    #[test]
    fn edge_snaps_skip_lines_behind_the_opposite_edge() {
        // A right edge at 100 on a box 10 wide: a line at 89 would leave it -1 across.
        let t = Targets::from_rects([Rect::new(89.0, 0.0, 0.0, 10.0)]);
        assert_eq!(snap_edge(&t.xs, 100.0, 12.0, 1.0, 10.0), None);
        // The same line beyond a left edge at 100 only widens the box.
        assert_eq!(snap_edge(&t.xs, 100.0, 12.0, -1.0, 10.0), Some(-11.0));
        // Exactly 0.5 across is not enough; more is.
        assert_eq!(snap_edge(&t.xs, 100.0, 12.0, 1.0, 11.5), None);
        assert_eq!(snap_edge(&t.xs, 100.0, 12.0, 1.0, 11.6), Some(-11.0));
    }

    #[test]
    fn guides_near_show_the_target_line() {
        let t = Targets::from_rects([Rect::new(0.0, 0.0, 100.0, 50.0)]);
        let r = Rect::new(200.0, 10.0, 20.0, 40.3);
        let g = guides_near(&t, &r, &[], &[50.3], 0.5);
        assert_eq!(g, vec![Guide { vertical: false, at: 50.0, lo: 0.0, hi: 220.0 }]);
        assert!(guides_for(&t, &r, &[], &[50.3]).is_empty());
    }

    #[test]
    fn nothing_within_threshold() {
        let t = Targets::from_rects([Rect::new(0.0, 0.0, 10.0, 10.0)]);
        let (dx, dy, g) = snap_box(&t, &Rect::new(500.0, 500.0, 10.0, 10.0), 4.0, true, true);
        assert_eq!((dx, dy), (0.0, 0.0));
        assert!(g.is_empty());
    }

    fn free(spacing: bool) -> Move {
        Move { threshold: 8.0, along: (0.0, 0.0), spacing }
    }

    /// Boxes in one row, 100 tall.
    fn row(boxes: &[(f64, f64)]) -> Targets {
        Targets::from_rects(boxes.iter().map(|&(x, w)| Rect::new(x, 0.0, w, 100.0)))
    }

    fn spans(gaps: &[Gap]) -> Vec<(f64, f64, f64)> {
        gaps.iter().map(|g| (g.from, g.to, g.size)).collect()
    }

    #[test]
    fn a_box_between_two_snaps_to_equal_gaps() {
        let t = row(&[(0.0, 100.0), (400.0, 100.0)]);
        let moved = Rect::new(203.0, 20.0, 100.0, 40.0);
        let (dx, dy, guides, gaps) = snap_move(&t, &moved, free(true));
        assert_eq!((dx, dy), (-3.0, 0.0));
        assert!(guides.is_empty());
        assert_eq!(gaps, vec![
            Gap { vertical: false, from: 100.0, to: 200.0, at: 40.0, size: 100.0 },
            Gap { vertical: false, from: 300.0, to: 400.0, at: 40.0, size: 100.0 },
        ]);
        let (dx, _, _, gaps) = snap_move(&t, &moved, free(false));
        assert_eq!((dx, gaps.len()), (0.0, 0));
    }

    #[test]
    fn the_spacing_of_two_neighbours_carries_on() {
        let t = row(&[(0.0, 50.0), (80.0, 50.0)]);
        let (dx, _, _, gaps) = snap_move(&t, &Rect::new(163.0, 20.0, 40.0, 40.0), free(true));
        assert_eq!(dx, -3.0);
        assert_eq!(spans(&gaps), vec![(50.0, 80.0, 30.0), (130.0, 160.0, 30.0)]);
        // Before them too.
        let (dx, _, _, gaps) = snap_move(&t, &Rect::new(-72.0, 20.0, 40.0, 40.0), free(true));
        assert_eq!(dx, 2.0);
        assert_eq!(spans(&gaps), vec![(-30.0, 0.0, 30.0), (50.0, 80.0, 30.0)]);
        // And down a column.
        let column = Targets::from_rects([Rect::new(0.0, 0.0, 100.0, 50.0), Rect::new(0.0, 80.0, 100.0, 50.0)]);
        let (dx, dy, _, gaps) = snap_move(&column, &Rect::new(30.0, 163.0, 40.0, 40.0), free(true));
        assert_eq!((dx, dy), (0.0, -3.0));
        assert_eq!(gaps.len(), 2);
        assert!(gaps.iter().all(|g| g.vertical && g.size == 30.0 && g.at == 50.0));
    }

    #[test]
    fn spacing_needs_neighbours_beside_and_inside_the_container() {
        // Touching across the axis is not beside.
        let t = row(&[(0.0, 100.0), (400.0, 100.0)]);
        assert!(snap_move(&t, &Rect::new(203.0, 100.0, 100.0, 50.0), free(true)).3.is_empty());
        // Inside a frame only its contents count.
        let frames = row(&[(-500.0, 2000.0), (0.0, 500.0), (10.0, 100.0), (370.0, 100.0), (600.0, 100.0)]);
        let (dx, _, _, gaps) = snap_move(&frames, &Rect::new(193.0, 20.0, 100.0, 40.0), free(true));
        assert_eq!(dx, -3.0);
        assert_eq!(spans(&gaps), vec![(110.0, 190.0, 80.0), (290.0, 370.0, 80.0)]);
        // A box in the way stops a spacing from carrying across it.
        let carried = |boxes: &[(f64, f64)]| spacings(&row(boxes).boxes, &Rect::new(163.0, 20.0, 40.0, 40.0), false, 8.0);
        assert_eq!(carried(&[(0.0, 50.0), (80.0, 50.0)]).len(), 1);
        assert!(carried(&[(0.0, 50.0), (40.0, 50.0), (80.0, 50.0)]).is_empty());
    }

    #[test]
    fn alignment_wins_unless_a_gap_is_clearly_nearer() {
        let with_line = |x: f64| Targets::from_rects([Rect::new(0.0, 0.0, 100.0, 100.0), Rect::new(400.0, 0.0, 100.0, 100.0), Rect::new(x, 300.0, 100.0, 100.0)]);
        // 1.6 from the line, 3.6 from the equal gap: the line, and no marks.
        let (dx, _, _, gaps) = snap_move(&with_line(202.0), &Rect::new(203.6, 20.0, 100.0, 40.0), free(true));
        assert!((dx + 1.6).abs() < 1e-9);
        assert!(gaps.is_empty());
        // Far nearer the gap: the gap, without the line.
        let (dx, _, guides, gaps) = snap_move(&with_line(202.0), &Rect::new(199.5, 20.0, 100.0, 40.0), free(true));
        assert_eq!((dx, gaps.len()), (0.5, 2));
        assert!(guides.iter().all(|g| !g.vertical));
        // Both in one place: line and marks together.
        let (_, _, guides, gaps) = snap_move(&with_line(200.0), &Rect::new(203.0, 20.0, 100.0, 40.0), free(true));
        assert!(guides.iter().any(|g| g.vertical && g.at == 200.0));
        assert_eq!(gaps.len(), 2);
    }

    #[test]
    fn a_locked_drag_takes_the_nearest_of_eight_directions() {
        for (drag, out) in [((100.0, 20.0), (100.0, 0.0)), ((100.0, 42.0), (71.0, 71.0)), ((20.0, -100.0), (0.0, -100.0)), ((60.0, -50.0), (55.0, -55.0))] {
            assert_eq!(eight_way(drag.0, drag.1).1, out, "{drag:?}");
        }
    }

    #[test]
    fn a_diagonal_move_takes_the_nearer_snap_on_both_axes() {
        let t = Targets::from_rects([Rect::new(105.0, 0.0, 0.0, 0.0), Rect::new(1000.0, 103.0, 0.0, 0.0)]);
        let how = Move { threshold: 8.0, along: (1.0, 1.0), spacing: false };
        let point = Rect::new(100.0, 100.0, 0.0, 0.0);
        let (dx, dy, guides, _) = snap_move(&t, &point, how);
        assert_eq!((dx, dy), (3.0, 3.0));
        assert_eq!(guides.iter().map(|g| (g.vertical, g.at)).collect::<Vec<_>>(), vec![(false, 103.0)]);
        // Up and to the right, a y correction reverses on x.
        let (dx, dy, ..) = snap_move(&t, &point, Move { along: (1.0, -1.0), ..how });
        assert_eq!((dx, dy), (-3.0, 3.0));
    }

    #[test]
    fn a_locked_axis_does_not_snap() {
        let t = Targets::from_rects([Rect::new(103.0, 103.0, 0.0, 0.0)]);
        let how = Move { threshold: 8.0, along: (1.0, 0.0), spacing: true };
        let (dx, dy, ..) = snap_move(&t, &Rect::new(100.0, 100.0, 0.0, 0.0), how);
        assert_eq!((dx, dy), (3.0, 0.0));
    }
}

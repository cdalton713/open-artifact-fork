# Checking a page with `snapshot`

`SKILL.md`, step 4 of "Make one", has the call. Read this for its other checks: a long page, scrolling, hovering,
clicking, comparing with a captured page, and whether an animation moves.

The answer's `image` is a PNG path. With it come `outline`, `problems` (missing files, console/script errors,
sideways scrolling, clipped text, plus carry-over warnings when `_agent/capture/capture.json` exists), and
`clickable` (one selector a line). Fix every problem it lists; a remote file unreachable from this computer can be
fine for the person. Extra checks when needed: `scroll` (pixels or CSS selector), `screens` (`true` or 1–12 for a
long page), `compare_capture: true` (matches capture viewport and offsets, returning `pairs`), `hovers` / `clicks`
(up to 10 total selectors, each adding a PNG to `images`; first failure ends the list; a selector is a line of
`clickable`, `text=<words it shows>` or CSS; `outline_after` and `clickable_after` are the page's words and what can
be clicked once they are made, so read what a click opened there and click into it with the next call), `wait_ms` (settle time),
and `after_ms` (second PNG plus `motion.changed` to verify animations move). Snapshot only reads (loads that write
show the refusal) and needs Chrome, Chromium or Edge (`unsupported` otherwise).

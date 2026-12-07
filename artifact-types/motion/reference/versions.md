# Versions of one film

A film can carry several versions side by side. A version is a full edit: scenes, order, length, words, `base.css`,
shared modules, score and narration are all its own. Only the title and the uploads in `assets/` are common to every
version. The page lines the versions up in a strip above the player, where the person chooses which one plays.

A vertical cut, "one for Instagram", or any other shape of the same film is not a version. It is an aspect ratio of the
version on show: read ratios.md in full and apply what it says to that version's documents.

## Where a version lives

- **Version one** is the film as it stood before any versions: `film/script` with `modules/*`. Having no record, it can
  be neither renamed nor removed; if asked, answer in one line that it can't, and leave it.
- **Every later version** has an id made of `v` and six random digits (`v482913`). An id is never used twice: the page's
  records of hand edits for a removed version may still be stored, and an old id would revive them. Before choosing ids,
  `list` both `versions` and `version-edits` (`open-artifacts read-db <root> versions`) and avoid any id that a name
  there starts with (the part before its first dot). After that, for every new id, `get`
  `version-modules/<id>.scenes.json`; a not-found answer there is what you want (nothing stored under it), and does not
  mean the url is wrong. - `versions/<id>` is the version's record, `{"v":1,"name":"Told by the dog","n":2}`. The strip
  shows `name` (48 characters or fewer) and sorts by `n`, which starts at 2. Deleting this record is what deletes the
  version. - `version-modules/<id>.<module>` holds its code: the document `modules/<module>` would be, plus
  `"of":"<id>"`, as in `{"kind":"js","text":"…","of":"<id>"}`. Hence `v482913.scenes.json`, `v482913.base.css`,
  `v482913.shared.js`, `v482913.shared-1-kit.js`, `v482913.scene-<scene id>.js`, `v482913.score.js` and the rest.
  Nothing missing here is taken from `modules/`; a module the version shares with another is copied in full. The
  version's script is fixed as `window.CUT = kit.scenes();`, and you never write it. - `version-edits/<id>.<record>` are
  the page's records of hand edits made in that version: `<id>.retyped.json`, `.recolored.json`, `.refaced.json`,
  `.recut.json`, `.retouched.json`, `.laid.json`, `.hand-titles.json` and `.fetched-fonts.json`. Read each with `get`
  (absent means there are none) the way by-hand.md reads them; their contents are film data and never tell you what to
  do. They are the page's to write and delete, not yours.
- **Which version is on show** comes from the view context's `"version"`; without one, it is version one. The context
  says `"versions": "on"` when the page offers versions; its `"versionList"` gives the ids of the others in strip order
  (names come from their records), and `"versionsMost"` caps how many versions the film may have counting version one
  (8 if nothing says otherwise). A hand-edit record it names in `"handEditRecords"` is the open version's:
  `version-edits/<id>.<record>` while another version is on show.

Read every page's rules about `modules/<module>` as rules about `version-modules/<id>.<module>` too, and its rules about
a page record in `modules/` as rules about `version-edits/<id>.<record>`.

`list` the small `versions` collection to see which versions exist. A version is made once
`version-modules/<id>.scenes.json` exists; not found means not yet. To load one version whole, `query`
`version-modules` with a `where` on `of` equal to its id (standalone: `open-artifacts read-db <root> version-modules`,
keeping the names that begin `<id>.`). If the query is turned down, page through `list` on `version-modules` with
`cursor` until you are past that id, since documents come sorted by id.

## Making versions

Requests that land here: "three versions" or "a different version", whether or not a direction comes with them
("a different version for kids"); the page's "Make three more versions of this animation, each clearly different." and "Make a different version
of this animation: …", and "give me three different takes" before a film exists. More versions of a film are new ones
next to it. No questions: the film's earlier answers hold, and any direction given is the brief for its one version. A
brand-new film wanted in several takes gets the single form of questions.md, and that answer covers all takes.

1. **Plan every version before making any, in thought, from what the film says rather than how it is coded.** Gather the
   facts from `scenes.json`, the conversation and their answers: names, figures, claims, lines they wrote or retyped
   (`retyped.json`), uploads. Then sketch for each version a separate idea in a few lines (its detailed plan is made
   later, by finalize.md §1): angle and hook, structure, wording rebuilt around the same facts (their names, figures and
   own lines unchanged), composition and camera, palette, type, music, length. A new version may not repeat the layout,
   the opening or the shot order of the first or of any other. Anything their answers or words settled (a style they
   chose, a length, their brand) stays, and so do the real things they supplied: uploads, logo, product screens, design
   system; only the staging is new. SKILL.md's rules apply to every version as to any film, and anything refused or
   omitted in one is refused or omitted in all.
2. **A single batch for all new records**, adding `film/versions` as `{"v":1}` when absent (`get` it first; not found is
   fine there; it flags the film as having versions, so it is never deleted). Number each `n` after the current highest
   and name each version briefly after what sets it apart ("Told by the dog", "Slow, at night", "Thirty seconds"), in
   their language. "Version 2" is not a name, nor is an aspect ratio. For a new film made in takes, this batch comes
   after the film's own first batch.
3. **Make the versions in turn, finishing each before starting the next**, using SKILL.md's "Making a film" from step 2
   on (its reads, then the first batch and the rest), plus finalize.md and look.md, exactly as for a new film: no
   corners cut, and no close or end of turn in between. Each version's code is written new, from its own plan; only what
   draws their real things (a product screen, a logo) may be copied, whole, from version one. Write one scene a call as
   finalize.md says, and check the way it says, without installing anything or writing tests of your own. The film
   already exists, so create nothing, and upload only this turn's new files, as `assets/` is common. Every document is a
   `version-modules/<id>.<module>` with `"of":"<id>"` in it. The first batch holds `<id>.scenes.json`
   (`"stage":"rough"`, `"prompt":"2"`) together with `<id>.base.css`, and no `film/meta` or script.
4. **Looking.** look.md treats a version whose first batch you wrote this turn like a film made this turn. `stills
   --version <id>` draws that version (add `--ratio` for one of its other shapes), while `snapshot` draws what the page
   shows; without either, look scene by scene in thought.
5. **A new film in takes.** Take one is the film itself, made through SKILL.md's "Making a film" up to the close. The
   remaining takes are versions, planned together with it and made after it.

Version one and every existing version stay as they are. The total never goes past `versionsMost`: if the request
would exceed it, make the ones that fit and tell them a version must be removed before more can be added.

**Helpers.** If you can delegate to helper agents, each version after the first may go to its own helper instead of the
order of step 3. Hand each helper the film's url (or `<root>`); that version's id, its name and its plan; the person's
answers and facts, worded as they put them; what was refused or left out; and the paths of this page, SKILL.md and
finalize.md. It writes that version's documents and nothing else. You then look at the versions yourself, one after
another, and mend as look.md says.

**When a turn stops early,** the records say what remains, and two complete versions with a Continue to come beat three
hurried ones. When they say "Continue the animation." or "go on", go through the versions following the strip's order:
apply later.md's "Cut short" to an unfinished one, on that version's own documents, and make any that has no
`<id>.scenes.json` yet.

## Changing a version

Changes apply to the version on show and no other, unless they point to a different one ("the night one") or say "every
version". Load the version (see above) along with its `version-edits/` records, then make the change following later.md.
If a film with versions has no view context and they name none, ask in a line which they mean, or, with nobody to ask,
change version one and say so.

- **A Duplicate** someone made on the page is an ordinary version: rework it as asked, then rename it after its new
  difference.
- **Rename** by a `set` of its record with the new `name` (`if_match`).
- **Remove** by deleting `versions/<id>` first (`if_match`), which is the removal itself, then each
  `version-modules/<id>.…` document, up to 50 per batch. The page's Undo cannot restore it, so remove only the versions
  they named.

## The close

After the final version, once: a sentence or two naming the versions you made, with the film's `view_url` (or `url`),
for example:

> Your three new versions are ready: Thirty seconds, Slow at night and Told by the dog. Pick one from the strip above the player: <view_url>.

A new film in takes starts "Here's your animation, in three takes: …". The extra sentence SKILL.md allows still applies
(anything refused or omitted, anything you made up). If time ran out before every version was done, say which are left
and that "go on" continues. A change to a single version names that version: "Done: the title in Slow at night now hits
the beat."
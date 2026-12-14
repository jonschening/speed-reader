# Speed Reader PWA
iPhone RSVP reader. Install: open https://jonschening.github.io/speed-reader/ in Safari, Share > Add to Home Screen. Paste relay token in Settings (stored localStorage only, never committed).

Sync (relay @11, 2026-12-12): library index + stored-text list + positions
come from one `?action=library` call. Hardware books whose text the relay
retained (queued via extension since 2026-12-12, acked with bookId, or
pushed from here via paste/upload) download via `?action=bookText`
(exact bookId, else normalized-title match) and are stored locally under
the hardware bookId. Books that exist only on the reader show as
"text not in relay yet" until re-queued once. Positions push to the relay
(debounced, `action:"position"`) and resolve last-writer-wins across this
device, the relay record, and the hardware index percent.

Quotes journal (2026-12-12): Clip last 10s / 30s in the reader captures the
tokens shown in that dwell window at current WPM (playing or paused), saved
to localStorage with title/author/chapter/date/position/WPM. Quotes view:
search, copy/share/delete per quote, export .md/.txt, share/copy all.

Minimal reader (v7, 2026-12-12): while playing, only the word + focal
ticks, right-side Clip 10s/30s buttons, and a ▶/⏸ icon button below
them show. Tap word (or ⏸) to pause and reveal title, Library/Quotes/
Chapters, progress/meta, and speed controls. Chapter list opens only
via Chapters while paused (tap-to-arm, second tap opens, Undo after).
Portrait (v8): Clip/▶⏸ buttons move to a bottom thumb-height row and
the RSVP stage uses the full screen width; landscape keeps the right rail.
Tap-edge speed (v9): while playing, tap the left edge of the stage for
-25 WPM, right edge for +25 WPM (outer 28% each side), center to pause;
a brief WPM toast confirms the new speed. Swipe seek unchanged.

Open on reader (v11, 2026-12-13): the old separate Apps Script phone
library page is merged into this PWA. Every book known to be on the
hardware reader (remote index entry, or a downloaded copy with the same
hardware bookId) gets an “Open on reader” button. Tapping it queues the
relay `command/open` for the reader's next queue check and shows
Sending/Sent/Failed inline on that exact book row — no scrolling to a
status line at the top. The Apps Script relay remains the backend; only
its standalone library page is retired.

Listen (v12, 2026-12-13): 🔊 Listen toggle in the reader reads aloud
from the current word in a phone system voice (Web Speech API) while
the RSVP word follows — sentence-sized chunks, position estimated
inside each chunk and corrected by boundary events where available.
Voice speed (0.75–1.75×) is separate from RSVP WPM; voice picker and
test button live in Settings. Pause/seek/chapter/backgrounding stop
or restart speech cleanly; silent RSVP is unchanged with Listen off.
This is the fallback only: the own-voice clone will be generated on
the desktop and synced privately as audio — no voice data in this repo.

Journal (v13, 2026-12-13): quotes grouped by saved date; filter by
text/title/tag/comments; jump-to-date; per-quote Edit (trim incl.
keep-selection, tags) syncing via relay last-writer-wins with the
Chrome extension journal. Exports include comments/tags.

Discussion questions (v14, 2026-12-13): journal entries tagged
“Discussion Question” (created in the extension workspace, imported there,
or added here) get an All/Quotes/Discussion filter and a ❓ label;
notes/answers are comments (v16). Same relay sync.

Sentence clips (v15, 2026-12-13): Clip 10s/30s rounds both ends out to
the nearest sentence boundaries — start back to its sentence's start,
end forward to its sentence's end (past the current position if needed
to finish that sentence). Abbreviations/initials/decimals (Dr., e.g.,
U.S., J., 3.5) don't count as sentence ends; paragraph starts and
chapter changes are boundaries a clip never expands across; expansion
caps at 60 tokens per side (cap hit keeps the original boundary).

Comments (v16, 2026-12-13): journal comments are separate timestamped
records, not one appended commentary blob. Each entry shows its comments
individually (oldest first, with date/time and edited time when changed),
each with its own Edit/Delete, plus an Add comment box per entry that is
separate from the entry Edit form (text/tags only). Schema, shared with
the extension and relay: `comments: [{id,text,at,updatedAt}]` sorted by
`at` ascending, `commentsDeleted: [{id,deletedAt}]` tombstones, and
`commentary` derived as the comment texts joined by blank lines (capped
at 5000 chars) for older clients. Legacy entries with only `commentary`
migrate deterministically to one comment (`c-legacy-` + stable hash of
the entry id, timestamped at the later of the entry/updated time) on
load, local read, and sync return; tombstoned comments never resurrect.
A discussion question's initial notes become its first comment. Search
covers comment text; Markdown/text exports and copy/share list each
comment with its timestamp.

Pacing reset (v18, 2026-12-14): parity with firmware v1.5.12, replacing
the v17 draft punctuation lead-in (removed entirely -- no factor for the
word after punctuation). Clause x1.5, sentence x2.2, paragraph floor
x2.8 on the last word before the break; length +8%/letter over 7 capped
+60%; proper nouns max(punct, 1.15 x length) and acronyms
max(punct, 1.10 x length), so they never stack with punctuation;
capitalised non-common sentence openers x1.10 on plain tokens only; no
common-word or short-word discounts. Em/en dash between letters splits
into two display tokens (BOM/zero-width stripped; digit ranges stay
joined); hyphen compounds split at 13+ letters. Token counts can shift
slightly in dash-heavy books; saved positions rescale by total.

Long-word bump (v19, 2026-12-14): length +12%/letter over 7 capped +84% (11 letters x1.48, 12 x1.60, 14+ x1.84), parity with firmware v1.5.13; catch-up floor 90% for 8+ letter words so render/timer debt cannot flash them.

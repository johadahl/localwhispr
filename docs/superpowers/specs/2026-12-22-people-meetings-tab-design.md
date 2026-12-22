# People: Meetings tab on a person's page

Mockup (interactive, made-up data): https://claude.ai/artifact/61QVgwPFJeyuqLf8toYdRn

## Intent

A person's page on People is about training their voice today, with a small Meetings card under it. The page should also answer "what have I discussed with this person?": every meeting you had with them, who else was there, when, and what it was about, one click from the meeting itself.

## Goals

- A person's page has two tabs under the header: **Meetings** and **Voice**. Meetings is selected when a person is opened.
- **Voice** holds everything the page shows today (mismatch banners, moved notice, voice card, voice clips, suggested clips, and the training session, group and delete dialogs it opens), unchanged, minus the old Meetings card.
- **Meetings** lists every meeting the person was in (spoke or invited, the same set `buildPeople` collects today), newest first, as cards grouped by month.
- Each card shows: the meeting's title; weekday, day and month; start time and length; who else was there (avatars and names); a short summary of what the meeting was about; whether the person spoke ("Maja spoke · 34 lines") or was only invited; how long the recording is kept.
- Clicking a card opens that note in Notes on its **AI Summary** tab, with a "← <person>" pill above the title that returns to that person's page, on the Meetings tab, with the filters as they were.
- Above the list: a line "8 meetings · 6 h 45 min together · first met Oct 3, 2026", a search box ("Search meetings with Maja"), an All / Spoke / Only invited filter with counts, and up to five "Together with" chips for the people who share the most meetings with this person; a chip shows only the meetings with both.
- The Voice tab label carries a "N to review" badge when the person has useful suggestions waiting.

## Non-goals

- No new AI calls. The summary comes from the note's existing AI Summary.
- No per-person summary ("what Maja said"). The summary is about the meeting.
- No change to which meetings count as "with" someone.
- No change to the note view beyond the back pill.

## Anti-goals

- People must not get slower to open on a large library. The People context deliberately never blocks the main process for long (see `peopleContext.js`); reading AI Summaries for every note on every refresh would break that.
- A card must never show text that isn't in the note. No generated or paraphrased summaries.

## Approaches considered

1. **The first lines of the note's AI Summary (chosen).** Free, offline, and the same text the user sees on opening the meeting. Meetings without an AI Summary say so.
2. A dedicated short summary per meeting, written by the AI model and stored. Even length and coverage for old meetings, but it costs a model run per meeting, needs a background job, and can contradict the AI Summary beside it. Rejected.
3. A summary of only what this person said. A different question from the one asked. Rejected.

## Decisions (from the mockup review)

- List style: **cards** grouped by month (Timeline and Dense were rejected).
- Opening a meeting lands on the **AI Summary** tab. The note's Transcript tab is not changed by this work.
- Tabs: **underline** style, not the segmented pills the note view uses.

## How it works

### Summary text

- Read `notes.enhanced_content` only for the meetings of the person being shown, through a new main-process read keyed by note ids (for example `people-meeting-summaries(noteIds)` returning `{ noteId: string | null }`), never in the People context's note load.
- The excerpt is the body of the **first section** of the AI Summary: the text after the first Markdown heading up to the next heading, or, with no heading, from the start. Built-in templates put "Summary" first, but custom templates and other languages name it differently, so the heading's text is never matched.
- Strip Markdown to plain text (list markers, emphasis, links, checkboxes, mentions), join bullets with spaces, and cut at about 300 characters on a word boundary. The card clamps to two lines.
- `null` (no AI Summary, or an empty first section) shows "No AI summary yet. Open the meeting to write one."
- After the user generates or edits an AI Summary, the card shows the new text the next time the page loads it. It does not need to update live.

### Who else was there

- Extend each `PersonMeeting` with the other people in that meeting: everyone `buildPeople` links to the note (invited or spoke), minus the person shown and minus You, each with key, display name and whether they spoke. Speakers come first.
- The card shows up to four avatars and "With A and B" / "With A, B and N more". With nobody else: "Just you and <first name>".
- "Together with" chips count those same lists across the person's meetings.

### Time and length

- Start time from the note's `created_at`.
- Length from the end of the last transcript segment. If the transcript has no usable timing, the card shows the time without a length, and that meeting adds nothing to the "together" total.

### Navigation

- Going back from a meeting to the person's Meetings tab must be easy and obvious. While a note opened from People is shown, there are three ways back, all to the same place:
  - a "← <person>" pill above the note's title (always shown, not optional);
  - the top bar's title becomes a breadcrumb, **People › <person> › <meeting title>**, whose first two parts are buttons;
  - ⌘[ (the macOS back shortcut).
- "Back" restores the person, the Meetings tab, the search text, the role filter and the "Together with" chip, and scrolls the list back to the meeting that was opened.
- `PeopleView` unmounts when Notes opens, and the selected person lives in `usePeople` state, so it is lost today. `ControlPanel` keeps a return target `{ personKey, tab, query, role, withKey, noteId }`, set when a meeting is opened from People. It passes it to `PersonalNotesView` (pill and breadcrumb) and back to `PeopleView` (restore). Opening another note, any other way, or switching the sidebar view clears it, so the pill never points somewhere stale.

### Strings

- Every new string goes into all 12 locale files under `people.*`. Existing `people.meetings.*` keys are reused where they fit.

### Calls made after the builder check (open to correction)

- **Search** matches the meeting title, the names of who else was there, and the summary excerpt. Excerpts for all of the person's meetings are loaded in one read when the tab opens, not as the list scrolls; one person's meetings are few enough. Full-text search of transcripts stays with the app's global search.
- **Length** is the sum of each recording's span in the note (last end minus first start within one `recordingId`), with times normalised whether they are relative or epoch. A recording whose span can't be worked out adds nothing; a note with no usable span shows no length.
- **Unnamed voices** count as people who were there. `buildPeople` records, per note, how many distinct speakers it couldn't resolve to a person, and the card adds "and N unnamed" (so a meeting with an unnamed speaker never reads "Just you and Maja"). They are left out of the "Together with" chips.
- **Tab selection** resets to Meetings only when the user picks a person (or the page first loads). A `people-changed` refresh keeps the current tab, so answering a suggestion on Voice never jumps to Meetings. Tab state lives with the selection in `usePeople`, keyed by explicit picks.

### Your own page ("You")

Decided: same Meetings tab, adapted. It lists every recorded meeting.

- Stats line: "N meetings · X h recorded since <first date>".
- No All / Spoke / Only invited filter (you are in every meeting).
- Chips are labelled "People you meet most" and count everyone else across all meetings.
- Each card lists everyone else who was there; a meeting with nobody else reads "Just you".
- Search placeholder: "Search your meetings".

## Constraints

- macOS Electron app; React 19 + TypeScript, Tailwind tokens from `design/tokens/colors.json` (no raw palette classes).
- People reads go through `PeopleService` and its slice-and-yield rules; the summary read is a separate, small IPC.
- No comments explaining code (user's standing rule).

## Left to the builder

- Exact IPC names and where the Markdown-to-text helper lives (a pure, unit-tested module).
- Component split (`PersonMeetingsTab`, `MeetingCard`, tab bar).
- Loading state for summaries (skeleton lines or empty until loaded).
- Empty states: a person with no meetings, and filters that match nothing (mockup: "No meetings match" with Clear filters).
- Tests: the excerpt helper, the co-attendee lists in `buildPeople`, and the tab and return behaviour.

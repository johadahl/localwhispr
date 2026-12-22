# People: Meetings Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A person's page on People gets Meetings and Voice tabs. Meetings lists every meeting with that person as cards (who else was there, when, how long, a short excerpt of the AI Summary), and an opened meeting offers three ways back to that list as it was.

**Architecture:** Main process: `buildPeople` adds each meeting's other attendees, unnamed-speaker count and length to `PersonMeeting`; a new `people-meeting-summaries` IPC reads AI Summary excerpts only for the meetings being shown. Renderer: pure helpers in `personMeetings.ts` filter, group and count; `PersonDetail` becomes a tab shell; `ControlPanel` holds a return target that drives the back pill, the top-bar breadcrumb and ⌘[.

**Tech Stack:** Electron 41, React 19 + TypeScript, Tailwind v4 with Figma tokens, react-i18next (12 locales), better-sqlite3, `node --test` with tsx.

**Spec:** `docs/superpowers/specs/2026-12-22-people-meetings-tab-design.md` (mockup: https://claude.ai/artifact/61QVgwPFJeyuqLf8toYdRn)

## Global Constraints

- Every new UI string goes into all 12 `src/locales/*/translation.json` files under `people.*`; `npm run i18n:check` passes.
- Colors only from the Figma tokens (`text-primary`, `bg-surface-primary`, `border-default`, `bg-brand-solid`, `bg-green-surface`, `text-amber`, …); no raw Tailwind palette classes.
- Icons from `src/components/icons/` only.
- No explanatory comments in code or config (user's standing rule).
- People reads stay off the People context's note load: `enhanced_content` is never added to `peopleContext.js`'s `_loadNotes` query.
- A card never shows text that isn't in the note.
- Excerpt length: about 300 characters, cut on a word boundary; cards clamp to 2 lines.
- At most 4 avatars per card; at most 5 "Together with" chips.
- Node 24; don't regenerate `package-lock.json`.

## Review Focus

1. **⌘[ inside the note editor.** A user typing in the note's text or title presses ⌘[ (outdent in many editors). Expected: nothing navigates. Owned by Task 7 (`isBackShortcut` ignores editable targets).
2. **A meeting deleted or moved while you're on it.** The return target's note is deleted, or the user opens another note from the notes list. Expected: the pill and breadcrumb disappear and ⌘[ does nothing. Owned by Task 7 (`keepsPeopleReturn`).
3. **The person you came from is merged or deleted before you go back.** Expected: going back lands on People with its normal first-person selection, no blank page. Owned by Task 6 (`usePeople` with an `initialKey` nobody has).
4. **An AI Summary that is only a heading, only a table, or only action-item checkboxes.** Expected: plain readable text or "No AI summary yet", never Markdown syntax (`|`, `- [ ]`, `**`). Owned by Task 3.
5. **Mixed timestamp units or several recordings in one note.** Expected: length is the sum of each recording's span, never hours inflated by an epoch-vs-seconds mix. Owned by Task 1.

---

### Task 1: Meeting length from a transcript

**Files:**
- Create: `src/helpers/meetingLength.js` (CommonJS)
- Test: `test/helpers/meetingLength.test.js`

**Interfaces:**
- Produces: `meetingLengthMs(transcript: Array<{ timestamp?: number, endTimestamp?: number, recordingId?: string }>): number | null`

Rules: group segments by `recordingId` (missing id = one group). A value over `1e9` is epoch ms, otherwise seconds from the session start (same test as `isEpoch` in `meetingRecordingTimeline.js`; import it). Within a group, convert to ms; a group mixing both kinds is skipped. Span = max(`endTimestamp ?? timestamp`) − min(`timestamp`). Sum spans over 0. Return `null` when no group has a span over 0.

- [ ] **Step 1: Write the failing tests**

```js
test("relative seconds: last end minus first start", () => {
  assert.equal(meetingLengthMs([{ timestamp: 2 }, { timestamp: 60, endTimestamp: 75 }]), 73_000);
});
test("epoch ms in one recording", () => {
  assert.equal(meetingLengthMs([{ timestamp: 1_766_000_000_000 }, { timestamp: 1_766_000_900_000 }]), 900_000);
});
test("two recordings hours apart are summed, not spanned", () => {
  const a = [{ timestamp: 0, recordingId: "a" }, { timestamp: 600, recordingId: "a" }];
  const b = [{ timestamp: 0, recordingId: "b" }, { timestamp: 300, recordingId: "b" }];
  assert.equal(meetingLengthMs([...a, ...b]), 900_000);
});
test("a recording mixing seconds and epoch ms is skipped", () => {
  assert.equal(meetingLengthMs([{ timestamp: 3 }, { timestamp: 1_766_000_000_000 }]), null);
});
test("no timing gives null", () => {
  assert.equal(meetingLengthMs([{ text: "hi" }]), null);
  assert.equal(meetingLengthMs([]), null);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --import tsx --test test/helpers/meetingLength.test.js`
Expected: FAIL, `Cannot find module '../../src/helpers/meetingLength.js'`

- [ ] **Step 3: Implement `meetingLengthMs` in `src/helpers/meetingLength.js`**

- [ ] **Step 4: Run to verify they pass**

Run: `node --import tsx --test test/helpers/meetingLength.test.js`
Expected: 5 passing

- [ ] **Step 5: Commit**

```bash
git add src/helpers/meetingLength.js test/helpers/meetingLength.test.js
git commit -m "feat(people): measure a meeting's length per recording"
```

### Task 2: Who else was there, in `buildPeople`

**Files:**
- Modify: `src/helpers/peopleDirectory.js` (`buildPeople`, `meetingOf`)
- Modify: `src/types/people.ts` (`PersonMeeting`, new `MeetingAttendee`)
- Test: `test/helpers/peopleDirectory.test.js`

**Interfaces:**
- Consumes: `meetingLengthMs` (Task 1)
- Produces, on every `PersonMeeting`:
  - `others: MeetingAttendee[]` where `interface MeetingAttendee { key: string; name: string; spoke: boolean }`. Everyone `buildPeople` links to the note (invited or spoke), minus the person this meeting entry belongs to, minus You. Ordered: spoke first, then by name.
  - `unnamed: number`: distinct `seg.speaker` ids in the note that are not self lines and resolve to no person.
  - `lengthMs: number | null`: `meetingLengthMs(note.transcript)`.
  - For the You entry, `others` holds everyone else; `unnamed` is the same count.

Approach: while looping a note, collect `Map<personKey, { person, spoke }>` and the unresolved speaker ids; after the note's loop, fill `others`/`unnamed`/`lengthMs` on each linked person's meeting entry.

- [ ] **Step 1: Write the failing tests** (use the file's existing `people()` fixture; add `peopleWithUnnamedSpeaker()`: the same inputs plus one note-1 transcript line from speaker `"spk_9"`, a `system` line with no speaker mapping and no name)

```js
test("a meeting lists the other people there, speakers first, never You", () => {
  const kim = people().find((p) => p.name === "Kim");
  const meeting = kim.meetings.find((m) => m.noteId === 1);
  assert.deepEqual(meeting.others.map((o) => [o.name, o.spoke]), [["Tomas Hiermann", true], ["Olle", false]]);
  assert.ok(!meeting.others.some((o) => o.name === "You" || o.name === "Kim"));
});
test("You's meetings list everyone else", () => {
  const you = people().find((p) => p.isSelf);
  assert.ok(you.meetings[0].others.length > 0);
});
test("speakers nobody is linked to are counted as unnamed", () => {
  const tomas = peopleWithUnnamedSpeaker().find((p) => p.key === "p:7");
  assert.equal(tomas.meetings[0].unnamed, 1);
});
test("each meeting carries its length", () => {
  const tomas = people().find((p) => p.key === "p:7");
  assert.equal(typeof tomas.meetings[0].lengthMs, "number");
});
```

Adjust the expected names to the fixture's actual attendees of note 1 after reading it; the assertions' shape (order, exclusions) is what's fixed.

- [ ] **Step 2: Run to verify they fail**

Run: `node --import tsx --test test/helpers/peopleDirectory.test.js`
Expected: the 4 new tests FAIL (`others` undefined)

- [ ] **Step 3: Implement in `buildPeople`; add `MeetingAttendee` and the three fields to `PersonMeeting` in `src/types/people.ts`**

- [ ] **Step 4: Run the People tests**

Run: `node --import tsx --test test/helpers/peopleDirectory.test.js test/helpers/peopleService.test.js test/helpers/peopleServicePerf.test.js`
Expected: all pass (perf test included: the extra work is per note already loaded)

- [ ] **Step 5: Commit**

```bash
git add src/helpers/peopleDirectory.js src/types/people.ts test/helpers/peopleDirectory.test.js
git commit -m "feat(people): record who else was in each meeting and how long it ran"
```

### Task 3: AI Summary excerpt

**Files:**
- Create: `src/helpers/meetingSummaryExcerpt.js` (CommonJS)
- Test: `test/helpers/meetingSummaryExcerpt.test.js`

**Interfaces:**
- Produces: `summaryExcerpt(markdown: string | null | undefined, maxChars = 300): string | null`

Rules: take the body of the first section (text after the first ATX heading up to the next heading; with no heading, from the start). Drop table rows, code fences and horizontal rules. Strip list markers, `- [ ]`/`- [x]`, `**`, `*`, `_`, `` ` ``, `[text](url)` → `text`, `@mention` markup as stored by the editor (keep the name). Join lines with single spaces. Cut to `maxChars` at the last word boundary and add `…` when cut. Empty result → `null`.

- [ ] **Step 1: Write the failing tests**

```js
test("first section's bullets become one plain line", () => {
  const md = "## Summary\n- Parallel agents are **parked** on cost.\n- January: [Product Brain](https://x).\n\n## Discussion\n- Other";
  assert.equal(summaryExcerpt(md), "Parallel agents are parked on cost. January: Product Brain.");
});
test("works whatever the first heading is called", () => {
  assert.equal(summaryExcerpt("## Sammanfattning\nKort text.\n## Beslut\nX"), "Kort text.");
});
test("no heading: from the start", () => {
  assert.equal(summaryExcerpt("Just a paragraph."), "Just a paragraph.");
});
test("checkboxes and tables never show syntax", () => {
  assert.equal(summaryExcerpt("## Actions\n- [ ] Send deck — Maja\n| a | b |\n|---|---|"), "Send deck — Maja");
});
test("long text is cut on a word boundary with an ellipsis", () => {
  const out = summaryExcerpt("## S\n" + "word ".repeat(100));
  assert.ok(out.length <= 301 && out.endsWith("…") && !out.includes("wor…"));
});
test("empty, heading-only or missing gives null", () => {
  assert.equal(summaryExcerpt(""), null);
  assert.equal(summaryExcerpt("## Summary\n\n## Next"), null);
  assert.equal(summaryExcerpt(null), null);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --import tsx --test test/helpers/meetingSummaryExcerpt.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Implement `summaryExcerpt` in `src/helpers/meetingSummaryExcerpt.js`** (line-based; no Markdown library)

- [ ] **Step 4: Run to verify they pass**

Expected: 6 passing

- [ ] **Step 5: Commit**

```bash
git add src/helpers/meetingSummaryExcerpt.js test/helpers/meetingSummaryExcerpt.test.js
git commit -m "feat(people): excerpt a meeting's AI Summary as plain text"
```

### Task 4: `people-meeting-summaries` IPC

**Files:**
- Modify: `src/helpers/peopleService.js` (new method)
- Modify: `src/helpers/ipcHandlers.js` (register beside `people-get`, through `peopleCall`)
- Modify: `preload.js` (beside `peopleGet`)
- Modify: `src/types/electron.ts` (beside `peopleGet`)
- Modify: `test/helpers/harness/sqliteAdapter.js` (add `enhanced_content TEXT` to the test `notes` table)
- Test: `test/helpers/peopleService.test.js`

**Interfaces:**
- Consumes: `summaryExcerpt` (Task 3)
- Produces:
  - `PeopleService#meetingSummaries(noteIds: number[]): Record<number, string | null>` — one `SELECT id, enhanced_content FROM notes WHERE deleted_at IS NULL AND id IN (…)`; ids not integers are dropped; at most 500 ids; a missing note maps to `null`.
  - IPC `people-meeting-summaries` (`noteIds`) → `{ success: true, summaries: Record<number, string | null> }`
  - `window.electronAPI.peopleMeetingSummaries?: (noteIds: number[]) => Promise<{ success: boolean; summaries?: Record<number, string | null>; error?: string }>`

- [ ] **Step 1: Write the failing test** (in `peopleService.test.js`, using `setup(t)`)

```js
test("meeting summaries are excerpts read only for the notes asked", async (t) => {
  const { raw, service } = await setup(t);
  raw.prepare("UPDATE notes SET enhanced_content = ? WHERE id = 1").run("## Summary\n- Agreed the plan.");
  assert.deepEqual(service.meetingSummaries([1, 999, "x"]), { 1: "Agreed the plan.", 999: null });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test test/helpers/peopleService.test.js`
Expected: FAIL (`service.meetingSummaries is not a function`)

- [ ] **Step 3: Add the column to the harness, implement the method, register the IPC, expose it in preload and type it**

- [ ] **Step 4: Run the People tests and typecheck**

Run: `node --import tsx --test test/helpers/peopleService.test.js && npm run typecheck`
Expected: pass, no type errors

- [ ] **Step 5: Commit**

```bash
git add src/helpers/peopleService.js src/helpers/ipcHandlers.js preload.js src/types/electron.ts test/helpers/harness/sqliteAdapter.js test/helpers/peopleService.test.js
git commit -m "feat(people): read AI Summary excerpts for a person's meetings"
```

### Task 5: Meetings tab logic

**Files:**
- Create: `src/components/people/personMeetings.ts`
- Test: `test/components/personMeetings.test.js`

**Interfaces:**
- Consumes: `PersonMeeting`, `MeetingAttendee` (Task 2)
- Produces:
  - `type MeetingRole = "all" | "spoke" | "invited"`
  - `interface MeetingFilters { query: string; role: MeetingRole; withKey: string | null }`
  - `const NO_MEETING_FILTERS: MeetingFilters` = `{ query: "", role: "all", withKey: null }`
  - `filterMeetings(meetings: PersonMeeting[], filters: MeetingFilters, summaries: Record<number, string | null>): PersonMeeting[]` — case-insensitive search over title, `others[].name` and the summary excerpt; role on `spoke`; `withKey` on `others[].key`
  - `groupByMonth(meetings: PersonMeeting[], locale: string): { key: string; label: string; meetings: PersonMeeting[] }[]` — label from `Intl.DateTimeFormat(locale, { month: "long", year: "numeric" })`; meetings without a date go last under key `"undated"`
  - `coAttendees(meetings: PersonMeeting[], limit = 5): { key: string; name: string; count: number }[]` — counts across `others`, most first, then by name
  - `meetingStats(meetings: PersonMeeting[]): { count: number; totalMs: number; firstAt: number | null }` — `totalMs` sums non-null `lengthMs`
  - `roleCounts(meetings: PersonMeeting[]): { all: number; spoke: number; invited: number }`
  - `othersList(others: MeetingAttendee[], unnamed: number): { names: string[]; more: number; unnamed: number }` — first 2 names, `more` = remaining named

- [ ] **Step 1: Write the failing tests** (fixture: 4 meetings across Nov/Dec 2026, one invited-only, one with no length, one with 3 others and 1 unnamed)

```js
test("search covers title, attendee names and summary", () => {
  assert.deepEqual(ids(filterMeetings(M, { ...NO_MEETING_FILTERS, query: "erik" }, {})), [1, 3]);
  assert.deepEqual(ids(filterMeetings(M, { ...NO_MEETING_FILTERS, query: "backlog" }, { 2: "Put it in the backlog." })), [2]);
});
test("role and together-with filters combine", () => {
  assert.deepEqual(ids(filterMeetings(M, { query: "", role: "invited", withKey: null }, {})), [4]);
  assert.deepEqual(ids(filterMeetings(M, { query: "", role: "spoke", withKey: "p:2" }, {})), [1]);
});
test("months group newest first with locale labels", () => {
  assert.deepEqual(groupByMonth(M, "en").map((g) => g.label), ["December 2026", "November 2026"]);
});
test("co-attendees are counted and capped", () => {
  assert.deepEqual(coAttendees(M, 2), [{ key: "p:2", name: "Erik", count: 2 }, { key: "p:3", name: "Lina", count: 1 }]);
});
test("stats sum known lengths and find the first meeting", () => {
  assert.deepEqual(meetingStats(M), { count: 4, totalMs: 6_300_000, firstAt: NOV_3 });
});
test("others list keeps two names, counts the rest and the unnamed", () => {
  assert.deepEqual(othersList(M[2].others, 1), { names: ["Erik", "Lina"], more: 1, unnamed: 1 });
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --import tsx --test test/components/personMeetings.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Implement `personMeetings.ts`**

- [ ] **Step 4: Run to verify they pass**

Expected: 6 passing

- [ ] **Step 5: Commit**

```bash
git add src/components/people/personMeetings.ts test/components/personMeetings.test.js
git commit -m "feat(people): filter, group and count a person's meetings"
```

### Task 6: Tabs and the Meetings tab UI

**Files:**
- Create: `src/components/people/PersonMeetingsTab.tsx`, `src/components/people/MeetingCard.tsx`
- Modify: `src/components/people/PersonDetail.tsx` (tab shell; remove `MeetingsCard`; Voice tab = today's content in today's order)
- Modify: `src/components/people/PeopleView.tsx` (owns `tab` and `filters`; accepts `restore`)
- Modify: `src/components/people/usePeople.ts` (`usePeople(initialKey?: string | null)`)
- Modify: `src/locales/*/translation.json` (12 files)
- Test: `test/components/peopleView.test.js`

**Interfaces:**
- Consumes: Tasks 2, 4, 5
- Produces:
  - `type PersonTab = "meetings" | "voice"` (export from `personMeetings.ts`)
  - `PeopleView` props: `{ onOpenNote: (meeting: PersonMeeting, from: { personKey: string; personName: string; tab: PersonTab; filters: MeetingFilters }) => void; restore?: { personKey: string; tab: PersonTab; filters: MeetingFilters; noteId: number } | null }`
  - `PersonDetail` gains props `tab: PersonTab`, `onTabChange(tab)`, `filters: MeetingFilters`, `onFiltersChange(filters)`, `scrollToNoteId?: number | null`; `onOpenNote(meeting)` unchanged
  - `MeetingCard` root element has `id={\`person-meeting-${noteId}\`}`

Behaviour:
- Tabs: underline style (`role="tablist"`/`role="tab"`, `aria-selected`, arrow keys move between the two). Meetings label shows the meeting count; Voice label shows `people.suggestions.toReview` with the person's `suggestionCount` when over 0, as a `bg-brand-solid text-on-solid` badge.
- `PeopleView`: picking a person in the list sets `tab = "meetings"` and `filters = NO_MEETING_FILTERS`; a `people-changed` refresh changes neither. Initial `tab`, `filters` and selection come from `restore` when given.
- `usePeople(initialKey)`: seeds `selectedRef` with `{ key: initialKey }` so the first `refresh` selects that person if it exists, else falls back as today.
- `PersonMeetingsTab`: calls `peopleMeetingSummaries` once per person with all meeting ids (re-run when the id list changes); renders stats line, search, role filter (hidden for You), chips (`people.meetings.togetherWith`, or `people.meetings.meetMost` for You), month groups of `MeetingCard`, the no-match state with Clear filters, and `people.meetings.empty` when the person has no meetings. When `scrollToNoteId` is set, scroll that card into view (`block: "center"`) after first render.
- `MeetingCard`: a `<button>`; weekday/day/month block; title (truncate); start time and length (`formatDuration`); avatars (max 4, initials, `others`); the "with" phrase built from `othersList` and `Intl.ListFormat(locale, { type: "conjunction" })`; summary (2-line clamp) or `people.meetings.noSummary`; role chip (`people.meetings.spokeLines` in `bg-green-surface text-green`, or `people.meetings.invitedChip` in `bg-amber-surface text-amber`); recording chip from the existing `people.meetings.recordingKept`/`recordingDeleted` keys.

New keys (English shown; translate into the other 11):

```json
"tabs": { "meetings": "Meetings", "voice": "Voice", "label": "Person sections" },
"meetings": {
  "statsTogether_one": "{{count}} meeting · {{duration}} together · first met {{date}}",
  "statsTogether_other": "{{count}} meetings · {{duration}} together · first met {{date}}",
  "statsRecorded_one": "{{count}} meeting · {{duration}} recorded since {{date}}",
  "statsRecorded_other": "{{count}} meetings · {{duration}} recorded since {{date}}",
  "statsCount_one": "{{count}} meeting since {{date}}",
  "statsCount_other": "{{count}} meetings since {{date}}",
  "search": "Search meetings with {{name}}",
  "searchSelf": "Search your meetings",
  "filterLabel": "Took part",
  "filterAll": "All {{count}}",
  "filterSpoke": "Spoke {{count}}",
  "filterInvited": "Only invited {{count}}",
  "togetherWith": "Together with",
  "meetMost": "People you meet most",
  "with": "With {{list}}",
  "justYouAnd": "Just you and {{name}}",
  "justYou": "Just you",
  "moreNamed_one": "{{count}} more",
  "moreNamed_other": "{{count}} more",
  "unnamedCount_one": "{{count}} unnamed",
  "unnamedCount_other": "{{count}} unnamed",
  "noSummary": "No AI summary yet. Open the meeting to write one.",
  "spokeLines_one": "{{name}} spoke · {{count}} line",
  "spokeLines_other": "{{name}} spoke · {{count}} lines",
  "invitedChip": "Invited · didn't speak",
  "noMatches": "No meetings match",
  "noMatchesHint": "Try another word, or clear the filters.",
  "clearFilters": "Clear filters"
}
```

`statsCount_*` is used when `totalMs` is 0. Durations: `"{{h}} h {{m}} min"` style via a `people.meetings.duration*` key set (`durationHours`, `durationMinutes`, `durationHoursMinutes`).

- [ ] **Step 1: Write the failing render tests** (in `peopleView.test.js`, with `renderStatic`)

```js
test("a person's page opens on Meetings with cards, Voice holds the voice card", async () => {
  const html = await renderPerson(detail({ meetings: [meeting({ title: "Kickoff", others: [att("Erik", true)] })] }), { tab: "meetings" });
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Meetings/);
  assert.match(html, /Kickoff/);
  assert.match(html, /With Erik/);
  assert.doesNotMatch(html, /verified clips/);
});
test("the Voice tab shows today's voice content and no meeting cards", async () => {
  const html = await renderPerson(detail({ meetings: [meeting({ title: "Kickoff" })] }), { tab: "voice" });
  assert.match(html, /verified clips|No voice yet/);
  assert.doesNotMatch(html, /person-meeting-/);
});
test("You's Meetings tab has no role filter and says People you meet most", async () => {
  const html = await renderPerson(detail({ isSelf: true, meetings: [meeting({ others: [att("Erik", true)] })] }), { tab: "meetings" });
  assert.doesNotMatch(html, /Only invited/);
  assert.match(html, /People you meet most/);
});
test("an unnamed speaker is never hidden behind 'Just you and'", async () => {
  const html = await renderPerson(detail({ meetings: [meeting({ others: [], unnamed: 1 })] }), { tab: "meetings" });
  assert.doesNotMatch(html, /Just you and/);
  assert.match(html, /1 unnamed/);
});
```

Add a `usePeople` test: `findSamePerson(list, { key: "gone" })` returns `null` so the hook falls back to `list[0]` (pins Review Focus 3).

- [ ] **Step 2: Run to verify they fail**

Run: `node --import tsx --test test/components/peopleView.test.js`
Expected: the new tests FAIL

- [ ] **Step 3: Implement the components, state and strings**

- [ ] **Step 4: Run tests, typecheck, lint and i18n check**

Run: `node --import tsx --test test/components/peopleView.test.js test/components/personMeetings.test.js && npm run typecheck && npm run lint && npm run i18n:check`
Expected: all pass

- [ ] **Step 5: Commit**

```bash
git add src/components/people src/locales test/components/peopleView.test.js
git commit -m "feat(people): Meetings and Voice tabs on a person's page"
```

### Task 7: Getting back to the person

**Files:**
- Create: `src/components/people/peopleReturn.ts`
- Modify: `src/components/ControlPanel.tsx` (return target, back handler, ⌘[, pass props)
- Modify: `src/components/ControlPanelTopBar.tsx` (optional `breadcrumb?: React.ReactNode` rendered in place of the `<h1>` text)
- Modify: `src/components/notes/PersonalNotesView.tsx` and `src/components/notes/NoteEditor.tsx` (optional `backToPerson?: { name: string; onBack: () => void }`, rendered as a pill above the note title)
- Modify: `src/locales/*/translation.json` (12 files)
- Modify: `CLAUDE.md` (§19 People: the tabs, the summary IPC, the return target)
- Test: `test/components/peopleReturn.test.js`, `test/components/controlPanelMeetingNavigation.test.js` (extend if it fits its harness; otherwise the pure tests carry it)

**Interfaces:**
- Consumes: `PeopleView`'s `onOpenNote(meeting, from)` and `restore` (Task 6)
- Produces:
  - `interface PeopleReturn { personKey: string; personName: string; tab: PersonTab; filters: MeetingFilters; noteId: number }`
  - `keepsPeopleReturn(ret: PeopleReturn | null, activeView: string, activeNoteId: number | null): boolean` — true only while `activeView === "personal-notes"` and `activeNoteId === ret.noteId`
  - `isBackShortcut(event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key" | "target">): boolean` — ⌘[ only (no other modifiers), and false when `target` is an `input`, `textarea`, `select` or inside a `[contenteditable="true"]`

Behaviour:
- Opening a meeting from People: `ControlPanel` sets `peopleReturn` from `from` plus `noteId`, then calls `openNoteInNotes`. An effect clears `peopleReturn` whenever `keepsPeopleReturn` is false.
- `goBackToPerson()`: copies `peopleReturn` into `peopleRestore`, clears `peopleReturn`, sets `activeView = "people"`. `PeopleView` gets `restore={peopleRestore}`; `ControlPanel` clears `peopleRestore` once `PeopleView` has mounted with it (pass an `onRestored` callback).
- Top bar while `peopleReturn` is set: `Breadcrumb` (`src/components/ui/Breadcrumb.tsx`, `label = t("people.back.trail")`) with items People → `goBackToPerson`, person name → `goBackToPerson`, note title (current). Restyle `Breadcrumb` only through a `className` prop if its `text-xs mb-2` doesn't fit the bar.
- Pill: `← <initial avatar> <person name>`, `title={t("people.back.tooltip", { name })}`, `aria-label` the same; calls `goBackToPerson`.
- ⌘[: the existing `keydown` listener in `ControlPanel` (beside ⌘K) calls `goBackToPerson()` when `peopleReturn` is set and `isBackShortcut(e)`; it then `preventDefault()`s.
- Opening a meeting needs no tab change: `NoteEditor` already opens on AI Summary when the note has one.

New keys: `"back": { "trail": "Breadcrumb", "tooltip": "Back to {{name}} (⌘[)" }` under `people`.

- [ ] **Step 1: Write the failing tests**

```js
test("the return target lives only while its note is open in Notes", () => {
  const ret = { personKey: "p:1", personName: "Maja", tab: "meetings", filters: NO_MEETING_FILTERS, noteId: 7 };
  assert.equal(keepsPeopleReturn(ret, "personal-notes", 7), true);
  assert.equal(keepsPeopleReturn(ret, "personal-notes", 8), false);
  assert.equal(keepsPeopleReturn(ret, "home", 7), false);
  assert.equal(keepsPeopleReturn(null, "personal-notes", 7), false);
});
test("⌘[ is back, except while typing", () => {
  const key = (over) => ({ metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: "[", target: null, ...over });
  assert.equal(isBackShortcut(key()), true);
  assert.equal(isBackShortcut(key({ shiftKey: true })), false);
  assert.equal(isBackShortcut(key({ key: "]" })), false);
  assert.equal(isBackShortcut(key({ target: { tagName: "INPUT", closest: () => null } })), false);
  assert.equal(isBackShortcut(key({ target: { tagName: "DIV", closest: (s) => (s.includes("contenteditable") ? {} : null) } })), false);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --import tsx --test test/components/peopleReturn.test.js`
Expected: FAIL, module not found

- [ ] **Step 3: Implement `peopleReturn.ts`, then wire `ControlPanel`, the top bar, the pill, the strings and the `CLAUDE.md` section**

- [ ] **Step 4: Run the full suite and checks**

Run: `npm test && npm run typecheck && npm run lint && npm run i18n:check && npm run format:check`
Expected: all pass

- [ ] **Step 5: Commit**

```bash
git add src/components/people/peopleReturn.ts src/components/ControlPanel.tsx src/components/ControlPanelTopBar.tsx src/components/notes/PersonalNotesView.tsx src/components/notes/NoteEditor.tsx src/locales CLAUDE.md test/components/peopleReturn.test.js
git commit -m "feat(people): get back from a meeting to the person you came from"
```

### Task 8: Check it in the real app

**Files:** none

- [ ] **Step 1: Commit everything, then run the branch on a throwaway profile**

Run: `npm run local:smoke -- feat/people-meetings-tab`
Expected: the app starts on a fresh profile without errors in the terminal.

- [ ] **Step 2: Walk the flow** (record or upload two short meetings with an invitee first, so People has data)

Expected:
- People → a person opens on Meetings; cards show who else was there, time and length, and an excerpt or "No AI summary yet".
- Search, the role filter and a "Together with" chip narrow the list; Clear filters brings it back.
- Voice tab shows today's voice content; answering a suggestion there stays on Voice.
- Clicking a card opens the note on AI Summary with the pill and the People › name › title breadcrumb; each of pill, breadcrumb and ⌘[ (outside the editor) returns to the same person, Meetings tab, filters intact, scrolled to that meeting.
- ⌘[ while typing in the note does not navigate.
- Opening another note from the notes list removes the pill and breadcrumb.
- "You" shows all meetings, "People you meet most", no role filter.

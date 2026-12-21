# Voice Training Queue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every answer on the People page sharpens that person's voice and picks the next most useful unsure line. The work includes a focused training session, breaking up voice groups, and transcript hints.

**Architecture:** Each kept recording's lines get their own voiceprint (new `line_voiceprints` table, filled by a background job). A pure module (`voiceQueue.js`) scores every unheard line against every person's clips and builds each person's queue in tiers. `PeopleService` serves that queue instead of `suggestionsFor` and rescores after every answer. The renderer adds a training modal, a group-voices dialog and a transcript hint, all on the existing `people-*` IPC.

**Tech Stack:** Electron main (CommonJS), better-sqlite3, ONNX CAM++ via `speakerEmbeddings.js`, ffmpeg via `meetingRecordings.readRange`, React 19 + TypeScript + Tailwind, i18next, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-21-voice-training-queue-design.md` (UX: `2026-12-21-voice-training-queue-mockup.html` beside it). Read both before starting any task.

## Global Constraints

- Local only, macOS only, no network.
- Voiceprints and scores never reach logs. The renderer sees only a line's voice guess (name, profile id, score), margin and tier.
- Every UI string goes through i18n, with keys in all 12 locales (`src/locales/{en,es,fr,de,pt,it,ru,ja,ar,zh-CN,zh-TW,uk}/translation.json`), under `people.training.*`, `people.groups.*` and `people.suggestions.*`.
- No explanatory code comments (user rule).
- Colors only from theme tokens (`bg-brand-solid`, `text-amber`, …), icons only from `src/components/icons`.
- Transcript names never change unless the user acts (answer, Move, rename).
- Tests: `npm test` (`node --import tsx --test "test/**/*.test.js"`). A single file runs with `node --import tsx --test test/helpers/<file>.test.js`.
- Constants, exported from `src/helpers/voiceQueue.js` and named exactly as listed: `MIN_USEFUL_WORDS = 6`, `MIN_USEFUL_MS = 3000`, `MISMATCH_MARGIN = 0.05`, `CLOSE_MARGIN = 0.05`, `CHECK_BELOW = 0.6`, `HINT_MARGIN = 0.08`, `GROUP_MIN_LINES = 10`, `MOVE_AFTER_YES = 3`, `MAX_SAME_GROUP_RUN = 2`, `MAX_FILLER_RUN = 3`.
- Voiceprint window: lines under 1500 ms get none; longer ones use their middle 10 000 ms at most (reuse `clipWindow` from `voiceClips.js`).

## Review Focus

1. **Double answer:** a key held down or pressed twice must answer the shown card once. The second press applies to the next card or is dropped, never to the same line twice (Task 8 test `answers are serialized`).
2. **Stale line:** the transcript was edited (split, merge, rename) after the queue was built. The answer fails with `line_not_found`, the session shows the next card, and nothing else changes (Task 6 test `answer on an edited line fails cleanly`).
3. **Recording expired mid-session:** the card's audio is gone. The card is dropped from the queue on the next rescore, and playback shows the existing "recording deleted" state instead of an error (Task 5 test `queue skips lines whose recording is gone`).
4. **Talked-over speech:** a line overlapping another speaker (`talkedOver` in `voiceClips.js`) gets no voiceprint, so mixed audio never decides a voice guess (Task 3 test `overlapped lines get no voiceprint`).
5. **Person merged or deleted mid-session:** the session closes with the existing person-not-found state, without throwing (Task 8 test `session closes when the person disappears`).

---

## File Structure

| File | Responsibility |
|---|---|
| `src/helpers/voiceQueue.js` (new, pure) | Usefulness, filler check, line scoring, tiers, ordering, alternatives, group mismatches, transcript hints |
| `src/helpers/lineVoiceprints.js` (new) | Background job: decode tracks in windows, cut lines, embed, store |
| `src/helpers/voiceStore.js` | `line_voiceprints` table; `voice_clips.verified`; queries |
| `src/helpers/peopleDirectory.js` | `isHeard` replaces `isUserConfirmed`; `suggestionsFor` stays for tier-0 samples only |
| `src/helpers/peopleService.js` | Serves the queue, answers (line, sample, clip), undo, move lines, group voices, line hints, voice-guess reviews |
| `src/helpers/voiceClips.js` | `confirmWithEmbedding` fast path |
| `src/helpers/ipcHandlers.js`, `preload.js`, `src/types/electron.ts` | New channels |
| `src/types/people.ts` | `QueueCard`, `GroupVoices`, `LineHint`, `AnswerResult` |
| `src/components/people/TrainingSession.tsx` (new) | The modal |
| `src/components/people/GroupVoicesDialog.tsx` (new) | Break up a group |
| `src/components/people/PersonDetail.tsx`, `SuggestedClips.tsx`, `usePeople.ts` | Voice card progress and Train button, banner, three-answer rows |
| `src/components/notes/MeetingTranscriptChat.tsx`, `LineReviewBar.tsx` | Hint mark, "Find other voices in this group" |

---

### Task 1: "Heard" replaces "locked" in the People queue

**Files:**
- Modify: `src/helpers/peopleDirectory.js`, `src/helpers/voiceStore.js`
- Test: `test/helpers/peopleDirectory.test.js`, `test/helpers/voiceStore.test.js`

**Interfaces:**
- Produces: `isHeard(seg, { reviewed: Set<string>, hasLineClip: (seg) => boolean }) => boolean` exported from `peopleDirectory.js`. `VoiceStore.hasClipFor(profileId, noteId, recordingId, source, startMs, endMs, { origin = null } = {})`: when `origin` is given, only clips of that origin count.

- [ ] **Step 1: Write the failing tests**

```js
test("a line named through its group is not heard", () => {
  const seg = { source: "system", speaker: "speaker_0", timestamp: 4, text: "Long answer about plans",
    speakerName: "Charlotta", speakerNameFromUser: true, speakerLocked: true, speakerLockSource: "user" };
  assert.equal(isHeard(seg, { reviewed: new Set(), hasLineClip: () => false }), false);
});
test("speakerReviewed, a review row or a line clip makes a line heard", () => {
  const seg = { source: "system", timestamp: 4, text: "x" };
  assert.equal(isHeard({ ...seg, speakerReviewed: true }, { reviewed: new Set(), hasLineClip: () => false }), true);
  assert.equal(isHeard(seg, { reviewed: new Set([lineKey(seg)]), hasLineClip: () => false }), true);
  assert.equal(isHeard(seg, { reviewed: new Set(), hasLineClip: () => true }), true);
});
test("hasClipFor with origin ignores clips cut by naming a group", () => {
  // addClip origin "speaker" covering 0–5000, then:
  assert.equal(store.hasClipFor(null, 1, "rec", "system", 0, 5000, { origin: "line" }), false);
  assert.equal(store.hasClipFor(null, 1, "rec", "system", 0, 5000), true);
});
```

Also update the existing `suggestionsFor` test that expects a `speakerLockSource: "user"` line to be skipped: it now appears.

- [ ] **Step 2: Run** `node --import tsx --test test/helpers/peopleDirectory.test.js test/helpers/voiceStore.test.js`. Expected: FAIL (`isHeard is not a function`).
- [ ] **Step 3: Implement.** Replace `isUserConfirmed` uses in `suggestionsFor` with `isHeard` (the context passes `reviewedKeys(noteId)` and a `hasLineClip` built from `hasClip(..., { origin: "line" })`). Delete `isUserConfirmed` if nothing else uses it.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(people): count a line as settled only when it was heard`.

---

### Task 2: Storage for line voiceprints and verified clips

**Files:**
- Modify: `src/helpers/voiceStore.js`
- Test: `test/helpers/voiceStore.test.js`

**Interfaces:**
- Produces, on `VoiceStore`:
  - `upsertLineVoiceprint({ noteId, recordingId, lineKey, source, startMs, endMs, words, speechMs, embedding: Buffer, version })`
  - `lineVoiceprints(version) => Array<{ noteId, recordingId, lineKey, source, startMs, endMs, words, speechMs, embedding: Float32Array }>`
  - `voiceprintedLineKeys(noteId, recordingId, version) => Set<string>`
  - `deleteLineVoiceprints({ noteId?, recordingId?, keepRecordingIds?: string[] }) => number`
  - `unverifiedClips(profileId?) => Array<clip row>`: origin `"speaker"` and `verified` not 1
  - `verifyClip(id, { profileId? })`: sets `verified = 1`, and moves the clip when `profileId` differs
- Schema, in `ensureVoiceSchema`:

```sql
CREATE TABLE IF NOT EXISTS line_voiceprints (
  note_id INTEGER NOT NULL, recording_id TEXT NOT NULL, line_key TEXT NOT NULL,
  source TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
  words INTEGER NOT NULL, speech_ms INTEGER NOT NULL,
  embedding BLOB NOT NULL, embedding_version INTEGER NOT NULL,
  PRIMARY KEY (note_id, recording_id, line_key)
);
ALTER TABLE voice_clips ADD COLUMN verified INTEGER;  -- via addColumn
```

- [ ] **Step 1: Write failing tests:** `upsert then read returns the vector`, `voiceprintedLineKeys is per recording and version`, `deleteLineVoiceprints keepRecordingIds removes the rest`, `unverifiedClips lists speaker-origin clips until verified`, `verifyClip with another profile moves the clip`.
- [ ] **Step 2: Run** `node --import tsx --test test/helpers/voiceStore.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema and methods. In `database.js` note deletion, call `voice.deleteLineVoiceprints({ noteId })` beside the existing voice cleanup.
- [ ] **Step 4: Run** again. Expected: PASS.
- [ ] **Step 5: Commit** `feat(voice): store line voiceprints and clip verification`.

---

### Task 3: The voiceprint job

**Files:**
- Create: `src/helpers/lineVoiceprints.js`
- Modify: `src/helpers/ipcHandlers.js` (getter, wiring), `src/helpers/voiceClips.js` (export `clipWindow`, `talkedOver`, `rms`, `MIN_CLIP_RMS`)
- Test: `test/helpers/lineVoiceprints.test.js`

**Interfaces:**
- Consumes: Task 2's store methods; `timedLines` and `lineKey` from `peopleDirectory.js`; `trackRange` from `meetingRecordingTimeline.js`.
- Produces: `class LineVoiceprintJob { constructor({ database, recordings, embedder, version, isBusy = () => false, onUpdated = () => {} }); enqueue(noteId, recordingId): Promise<void>; backfill(): Promise<void>; stop(): void }` and pure `planLineWindows(timed, { otherLines }) => Array<{ lineKey, source, start, end, words, speechMs }>`.

Behaviour:
- `planLineWindows` drops lines under 1500 ms and lines where `talkedOver` holds against any other line, and applies `clipWindow`. `speechMs` is the window length and `words` is the whitespace-split word count of `seg.text`.
- The job decodes each track in windows of at most 300 000 ms (one `readRange(..., { format: "f32" })` per window), slices each line's samples from the window, trims leading and trailing 20 ms frames whose RMS is below `MIN_CLIP_RMS` (detected speech, spec §2), and skips what's left if it's under 1500 ms or its RMS is below `MIN_CLIP_RMS`. It embeds in batches of 4 and checks `isBusy()` before each batch, waiting 1 s while it returns true. One `onUpdated()` fires per recording.
- It skips lines already in `voiceprintedLineKeys` and handles one recording at a time.

Wiring in `ipcHandlers.js`:
- A `lineVoiceprints` getter like `voiceClips`, with `isBusy: () => this._activeMeetingNoteId != null || this.voiceClips.isBusy()`. Add `isBusy()` to `VoiceClipService`: true while `_queues.size > 0`.
- In `_settleMeetingRecording`, after `finalize`, call `void this.lineVoiceprints.enqueue(noteId, recordingId)`.
- In `_recoverMeetingRecordings`, after `recover()`, call `void this.lineVoiceprints.backfill()`.
- In `_sweepMeetingRecordings`, call `voice.deleteLineVoiceprints({ keepRecordingIds: listAll().map(m => m.id) })`.
- `onUpdated` broadcasts `people-changed`.

- [ ] **Step 1: Write failing tests** with a fake `recordings.readRange` returning a sine per window, a fake embedder returning a fixed vector, and an in-memory `better-sqlite3`:
  - `short lines get no voiceprint` (a 1200 ms line, so 0 rows)
  - `overlapped lines get no voiceprint` (two system lines overlapping in time, so 0 rows for both)
  - `long lines use their middle 10 s` (a 30 s line stores `start_ms`/`end_ms` 10 s apart, centred)
  - `a track is decoded once per window, not once per line` (40 lines in 4 minutes, so `readRange` is called 1 time per track)
  - `enqueue twice does not duplicate rows`
  - `waits while busy` (`isBusy` true for the first check, so `extract` isn't called until it flips)
  - `silence around a line is trimmed before embedding` (a line padded with 1 s of zeros each side, so the embedder receives only the non-silent samples)
  - `a new embedding version recomputes every line` (rows at version 1, job at version 2, so every line is embedded again)
- [ ] **Step 2: Run** `node --import tsx --test test/helpers/lineVoiceprints.test.js`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** the job and the wiring.
- [ ] **Step 4: Run** the test, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(voice): compute a voiceprint for each kept line in the background`.

---

### Task 4: Scoring and usefulness (pure)

**Files:**
- Create: `src/helpers/voiceQueue.js`
- Test: `test/helpers/voiceQueue.test.js`

**Interfaces:**
- Produces:
  - `isFillerOnly(text: string) => boolean`. The list is per language: lowercase tokens with punctuation stripped. True when every token is a filler. Start with en `mm, mhm, hm, uh, um, yeah, yes, ok, okay, right, sure, so` and sv `ja, nej, precis, exakt, okej, mm, jaha, aa, japp`. The other locales' lists are the builder's to fill.
  - `isUseful({ words, speechMs, text }) => boolean`: `words >= MIN_USEFUL_WORDS && speechMs >= MIN_USEFUL_MS && !isFillerOnly(text)`
  - `scoreLines(voiceprints, voices, similarity = cosine) => Map<string, LineScore>`, keyed `${noteId}|${lineKey}`, where `voices: Array<{ key, profileId, name, email, isSelf, clipEmbeddings: Float32Array[] }>` (people with at least one clip) and `LineScore = { best: VoicePick|null, runnerUp: VoicePick|null, margin: number|null }`, `VoicePick = { key, profileId, name, score }`. It scores with `scorePersonVoice`. `margin` is `best.score - runnerUp.score`, or null with fewer than two voices.

- [ ] **Step 1: Write failing tests**

```js
test("fillers are not useful", () => {
  assert.equal(isUseful({ words: 1, speechMs: 2000, text: "Mm" }), false);
  assert.equal(isUseful({ words: 6, speechMs: 4000, text: "ja ja precis precis ja ja" }), false);
  assert.equal(isUseful({ words: 8, speechMs: 4000, text: "Vi behöver ha en tydlig ägare för det" }), true);
  assert.equal(isUseful({ words: 8, speechMs: 2900, text: "Vi behöver ha en tydlig ägare för det" }), false);
});
test("scoreLines picks best and runner-up with a margin", () => {
  const s = scoreLines([vp(1, "a", INGVAR)], [voiceOf("i", INGVAR), voiceOf("c", CHARLOTTA)]);
  assert.equal(s.get("1|a").best.key, "i");
  assert.equal(s.get("1|a").runnerUp.key, "c");
  assert.ok(s.get("1|a").margin > 0.5);
});
test("scoreLines with one voice has no margin", () => {
  assert.equal(scoreLines([vp(1, "a", INGVAR)], [voiceOf("i", INGVAR)]).get("1|a").margin, null);
});
```

- [ ] **Step 2: Run** `node --import tsx --test test/helpers/voiceQueue.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(voice): score each line against every known voice`.

---

### Task 5: Building a person's queue (pure)

**Files:**
- Modify: `src/helpers/voiceQueue.js`
- Test: `test/helpers/voiceQueue.test.js`

**Interfaces:**
- Consumes: Task 4; `isHeard`, `resolvedName`, `timedLines`, `lineKey` from `peopleDirectory.js`.
- Produces: `queueFor(person, ctx) => QueueCard[]`, where `ctx` is today's `suggestionContext` plus `voiceprintsByLine: Map<string, voiceprint>`, `scores: Map<string, LineScore>`, `unverifiedClips: clip rows`, `voices` (Task 4 shape), `isRejected` and `hasLineClip`. `QueueCard` (JS shape, mirrored in `src/types/people.ts` in Task 7) extends today's suggestion object (`id, kind, noteId, noteTitle, noteDate, recordingId, line, lineKey, speakerId, durationMs, certainty, certaintyLabel, appProfileId, appLabel`) with:
  - `kind: "line" | "sample" | "clip"`
  - `tier: "unverified" | 0 | 1 | 2 | 3`
  - `voiceGuess: VoicePick | null`: `scores.best` at build time; null for tier 0 and clips
  - `named: { name, profileId } | null`: `resolvedName` plus mapping
  - `alternative: { name, profileId, email, isSelf } | null`
  - `useful: boolean`
  - `clipId?: number`: kind `"clip"` only
  - `groupKey: string`: `${noteId}|${speakerId ?? source}`
  - `context: { before: {name, text} | null, after: {name, text} | null }`

Rules (spec §3a, §4):
- Candidates: unheard (`isHeard` false), not rejected for this person (`isRejected(keys, noteId, { lineKey })`), recording present (`manifestsByNote`), voiceprint present (except tier 0).
- Tier 1: `named` is someone else and `best.key === person.key` with `margin >= MISMATCH_MARGIN`. Tier 2: `best.key === person.key` or `person`'s score `>= best.score - CLOSE_MARGIN`, and the line isn't tier 1. Tier 3: named this person and their score `< CHECK_BELOW`. Tier 0: the person has no clips. One sample per `speakerId` in meetings they were invited to, the longest useful line of that group, whatever its name. Lines rejected by "Not P · not sure who" for another person stay eligible here only for tiers 1–2.
- `"unverified"` cards come first, one per `unverifiedClips(person.profileId)`, with `alternative` the clip line's runner-up voice.
- `alternative`: tier 1 and tier 0 use `named`. Tiers 2 and 3 use the best voice that isn't this person (`best` or `runnerUp`). If there is none, it's null.
- Order: `"unverified"`, then useful tiers 0, 1, 2, 3, then not-useful cards (longest first). Within a tier: smallest `margin` first (null last), then longer `speechMs`. Then a pass that never puts more than `MAX_SAME_GROUP_RUN` cards with the same `groupKey` in a row (pull the next different-group card forward), and never more than `MAX_FILLER_RUN` not-useful cards.

- [ ] **Step 1: Write failing tests** on a fixture of the Dec 21 meeting's shape: 3 groups named Charlotta/Filip/Filip, Ingvar invited with no clips, then with clips.
  - `a person with no clips gets one sample per group in their meetings` (Ingvar has no clips, so 3 tier-0 cards whatever their names, `alternative.name` = the group's name)
  - `a line named Charlotta that sounds like Ingvar is tier 1 with Charlotta as alternative`
  - `close calls are tier 2 with the runner-up as alternative`
  - `own lines below CHECK_BELOW are tier 3`
  - `heard lines never appear` (`speakerReviewed`, a review row, a line clip)
  - `a group-named line is not heard and appears` (Task 1 regression)
  - `fillers come after every useful card and at most 3 in a row`
  - `no more than 2 cards from one group in a row`
  - `unverified clips come first`
  - `queue skips lines whose recording is gone` (Review Focus 3)
  - `rejected for this person never appears; rejected for another person still appears for this one`
- [ ] **Step 2: Run** `node --import tsx --test test/helpers/voiceQueue.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `queueFor`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(voice): build each person's queue in tiers`.

---

### Task 6: PeopleService serves the queue and answers it

**Files:**
- Modify: `src/helpers/peopleService.js`, `src/helpers/voiceClips.js`, `src/helpers/voiceMatcher.js` (unchanged rule; check only)
- Test: `test/helpers/peopleService.test.js`, `test/helpers/voiceClips.test.js`

**Interfaces:**
- Consumes: Tasks 2, 4, 5.
- Produces, on `PeopleService`:
  - `get(key)` returns `{ ...summary, meetings, clips, suggestions: QueueCard[] }`; `list()` counts `suggestionCount` from `queueFor`. Clips in `clips` gain `verified: boolean`.
  - `answer({ key, suggestion, answer }) => { success, profileId?, clipIds?, undoId: string }`, where `answer` is `"yes" | "not" | VoicePersonAnswer`, as today. The alternative button sends a `VoicePersonAnswer` built from `card.alternative`.
  - `undoAnswer(undoId) => { success }`: main keeps the last 20 undo records in memory.
- On `VoiceClipService`: `confirmWithEmbedding({ noteId, person, line, embedding: Float32Array }) => { profileId, clipId }`. This inserts the clip row with the given embedding and its planned `file_path` at once, then writes the file in the background through `writeClip`. A failed write deletes the row.

Answer rules:
- **kind `"line"`** (tiers 1–3): what today's line path does, with one change. When the line has a voiceprint, use `confirmWithEmbedding` instead of `voiceClips.confirm`. The review records `appProfileId = card.voiceGuess?.profileId ?? null`, `appConfidence = card.voiceGuess?.score ?? null`. Saying it's someone else (the alternative or the picker) also adds a rejection for `person`. "not" adds the rejection and, when `voiceGuess` was this person, a review with `answerProfileId = null`.
- **kind `"sample"`** (tier 0): a yes or a person answer confirms that one line (the line path, with no `setSpeakerMapping` and no group remap) and writes no review. If the group's name is someone else's, the result carries `openGroup: { noteId, speakerId }`. "not" adds a rejection by `speakerId`, as today's speaker "not" does.
- **kind `"clip"`** (unverified): yes runs `verifyClip(clipId)`. A person answer runs `verifyClip(clipId, { profileId })`, resolving or creating the profile as `_existingProfileId` does. "not" runs `removeClip(clipId)`. No review.
- An answer whose `lineKey` no longer exists throws `line_not_found` and writes nothing (Review Focus 2).
- `recordReview` (the transcript review bar) looks up the line's voiceprint and scores it now. That becomes `appProfileId`/`appConfidence`, and the renderer's `appProfileId` is ignored. With no voiceprint, it writes `appProfileId = null`.
- Undo record: `{ noteId, lineKey, previousSegment, clipIds, previousReview, rejectionIds, clipChange: { clipId, previousProfileId, previousVerified } | null, removedClip: row | null }`. Undo restores the segment, deletes the added clips and the review (re-inserting `previousReview`), deletes the rejections and reverts the clip change. A removed clip isn't restored (its file is gone); undo then answers `{ success: false, error: "cannot_undo" }`.

- [ ] **Step 1: Write failing tests** (extend `peopleService.test.js`, with the in-memory db, fake recordings and fake clips service that file already uses):
  - `a yes on a tier-1 line scores right for the voice guess` (named Charlotta, voiceGuess Ingvar; after the yes, `reviewScore(allReviews(), ingvarId).right === 1`)
  - `the alternative answer saves a clip for that person and rejects the line for this one`
  - `a tier-0 yes confirms one line and never renames the group` (`speaker_mappings` unchanged; the other lines keep Charlotta)
  - `a tier-0 yes on someone else's group returns openGroup`
  - `unverified clip yes verifies, person answer moves, not removes`
  - `answer on an edited line fails cleanly` (Review Focus 2)
  - `undo restores the transcript line, clip, review and rejection`
  - `recordReview uses the voice guess, not the renderer's label`
  - In `voiceClips.test.js`: `confirmWithEmbedding inserts the row before the file is written` and `a failed write removes the row`.
- [ ] **Step 2: Run** `node --import tsx --test test/helpers/peopleService.test.js test/helpers/voiceClips.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** `_context()` adds `voiceprints = voice.lineVoiceprints(EMBEDDING_VERSION)`, `scores = scoreLines(...)` and `unverifiedClips`. Cache the context until the next write or `people-changed` (a `_dirty` flag set by every mutating method), so an answer's rescoring costs one context build.
- [ ] **Step 4: Run** the tests, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(people): serve the tiered queue and score answers against the voice guess`.

---

### Task 7: Group voices, moving lines, transcript hints, and the IPC

**Files:**
- Modify: `src/helpers/voiceQueue.js`, `src/helpers/peopleService.js`, `src/helpers/ipcHandlers.js`, `preload.js`, `src/types/electron.ts`, `src/types/people.ts`
- Test: `test/helpers/voiceQueue.test.js`, `test/helpers/peopleService.test.js`

**Interfaces:**
- Produces (pure, `voiceQueue.js`):
  - `groupVoices(noteId, namedKey, ctx) => GroupVoices`. `namedKey` is a person key or a speaker name. Returns `{ noteId, named: { name, profileId }, total, heard, buckets: Array<{ voice: VoicePick | null, lineKeys: string[], samples: string[] /* 2 lineKeys, useful first */, yes: number, no: number, canMove: boolean }> }`. A line goes to the bucket of its `best` when `margin >= HINT_MARGIN`, otherwise to the `voice: null` ("Not sure") bucket. `yes`/`no` count reviews in that bucket answered for the bucket's voice. `canMove = voice != null && voice.key !== named key && yes >= MOVE_AFTER_YES && no === 0`.
  - `groupMismatches(person, ctx) => Array<{ noteId, noteTitle, namedName, count }>`: buckets for this person with `count >= GROUP_MIN_LINES` in groups named for someone else.
  - `lineHints(noteId, ctx) => Array<{ lineKey, name, profileId }>`: unheard lines whose `best` differs from `named` with `margin >= HINT_MARGIN`.
- On `PeopleService`: `groupVoices(noteId, namedKey)`, `moveLines({ noteId, lineKeys, to: VoicePersonAnswer })` (the `lockToName` fields without `speakerReviewed`, no clips, no review; refused with `move_not_allowed` unless the bucket's `canMove`), `lineHints(noteId)`, and `get(key)` adds `groupMismatches`.
- IPC (all through `peopleCall`, broadcasting `people-changed` after writes), with preload names:
  - `people-undo-answer` / `peopleUndoAnswer(undoId)`
  - `people-group-voices` / `peopleGroupVoices(noteId, namedKey)`
  - `people-move-lines` / `peopleMoveLines(request)`
  - `people-line-hints` / `peopleLineHints(noteId)`
- `src/types/people.ts`: `QueueCard` (Task 5 shape; replaces `VoiceSuggestion`, kept as an alias), `GroupVoices`, `GroupMismatch`, `LineHint`, `AnswerResult = { success; error?; undoId?; openGroup?: { noteId: number; speakerId: string } }`. `PersonDetail` gains `groupMismatches: GroupMismatch[]`, and `VoiceClipItem` gains `verified: boolean`.

- [ ] **Step 1: Write failing tests:**
  - `groupVoices splits Charlotta's group into Charlotta, Ingvar and Not sure`
  - `canMove needs 3 yes and no no`
  - `groupMismatches reports 10 or more lines only`
  - `lineHints marks only unheard lines with a clear margin`
  - `moveLines names the lines but leaves them unheard and cuts no clips`
  - `moveLines is refused before canMove`
- [ ] **Step 2: Run** `node --import tsx --test test/helpers/voiceQueue.test.js test/helpers/peopleService.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement**, including the IPC, preload and types.
- [ ] **Step 4: Run**, then `npm run typecheck` and `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(people): break up voice groups and hint mismatched lines`.

---

### Task 8: The training session modal

**Files:**
- Create: `src/components/people/TrainingSession.tsx`
- Modify: `src/components/people/usePeople.ts`, `src/components/people/PersonDetail.tsx`, all 12 locale files
- Test: `test/components/trainingSession.test.js`

**Interfaces:**
- Consumes: `window.api.peopleGet`, `peopleAnswerSuggestion`, `peopleUndoAnswer`, `onPeopleChanged`; `VoicePlayer` (its existing `autoPlay` prop), `SpeakerPicker`.
- Produces: `<TrainingSession person={PersonDetail} people={PersonSummary[]} open onClose onOpenGroup={(noteId, speakerId) => void} />`. `usePeople` gains `answer(card, answer) => Promise<AnswerResult>` (already partly there as `onAnswer`) and `undo(undoId)`.

Behaviour (spec §5, mockup tab 2):
- Shows `person.suggestions[0]`. After every answer it reloads the person (`peopleGet`) and shows the new first card, never a pre-fetched one.
- Buttons, left to right:
  - `1`/`Y` **It's {{name}}**
  - `2` **It's {{alternative}}**: hidden when `card.alternative` is null
  - `3`/`O` **Someone else ▾**: the picker, with **Not {{name}} · not sure who** (`N`) first
  - `S` Skip: moves the card to the end of the session's own skip list, which comes back after the queue is empty
- `Space` replays, `←` undoes the last answer (`peopleUndoAnswer`), and `Esc` closes the picker first, then the modal, returning focus to the Train button.
- Answers are serialized: while one is in flight, keys and buttons are ignored (Review Focus 1).
- The header shows `{{answered}} answered · {{left}} left`, the two progress parts (reviewed lines right `review.right` of `CONFIDENT_MIN_LINES`, meetings with clips `clipMeetings` of `CONFIDENT_MIN_MEETINGS`) and a delta line ("Voice: 7 → 8 clips", or "{{count}} new lines now sound like {{name}}" when cards not seen before reach the top 3).
- Card: the why chip (copy per tier and kind: `people.training.why.unverified|sample|mismatch|close|check`, with names), context before and after, the line, `VoicePlayer` with autoplay, and the meeting, day and duration.
- End state when `suggestions` has no useful card left: `people.training.done.*`.
- When the person disappears (`peopleGet` fails with `person_not_found`), it closes and shows the page's existing not-found state (Review Focus 5).
- `openGroup` from an answer calls `onOpenGroup`.
- `PersonDetail` Voice card: the two progress bars, the "needs clips from N more meetings" hint and the **Train {{name}}'s voice** button, enabled when any card is `useful`.

- [ ] **Step 1: Write failing tests** with the `reactSsr` harness for static render and happy-dom for keys (as `test/components/richTextEditor.test.js` does):
  - `renders three answers with the alternative's name`
  - `hides the alternative button when there is none`
  - `answers are serialized` (two `1` presses while the first answer's promise is pending, so `peopleAnswerSuggestion` is called once)
  - `shows the next card from a fresh peopleGet after an answer`
  - `left arrow undoes the last answer`
  - `session closes when the person disappears`
  - `end state when only fillers remain`
- [ ] **Step 2: Run** `node --import tsx --test test/components/trainingSession.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement**, with i18n keys in all 12 locales (English copy from the mockup; other locales translated).
- [ ] **Step 4: Run**, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(people): focused training session`.

---

### Task 9: Page cards, the group dialog and the transcript hint

**Files:**
- Create: `src/components/people/GroupVoicesDialog.tsx`
- Modify: `src/components/people/SuggestedClips.tsx`, `src/components/people/PersonDetail.tsx`, `src/components/people/VoiceClipList.tsx`, `src/components/notes/MeetingTranscriptChat.tsx`, `src/components/notes/LineReviewBar.tsx`, all 12 locale files
- Test: `test/components/peopleView.test.js`, `test/components/groupVoicesDialog.test.js`, `test/components/meetingTranscriptChat.test.js`

**Interfaces:**
- Consumes: Task 7's IPC and types.
- Produces: `<GroupVoicesDialog noteId namedKey open onClose onReview={(lineKeys) => void} />`. `LineReviewBar` gains `soundsLike?: { name: string; profileId: number | null }`.

Behaviour (spec §6–7, mockup tabs 1, 3 and 4):
- `SuggestedClips` rows show the tier wording (amber for mismatch, blue for close call, secondary for check) and the same three answers as the session.
- `PersonDetail` shows one banner per `groupMismatches` entry ("{{count}} lines named {{namedName}} in {{noteTitle}} sound like {{name}}") with **Review them**, which opens the dialog.
- `VoiceClipList` marks unverified clips ("Unverified").
- Dialog: one row per bucket, each with 2 sample play buttons, counts, **Review** (opens `TrainingSession` restricted to those `lineKeys`; add an optional `lineKeys` prop to it) and **Move {{count}} to {{name}}**, enabled by `canMove` (`peopleMoveLines`).
- Transcript: fetch `peopleLineHints(noteId)` with the transcript (and again on `people-changed`). Show `sounds like {{name}}?` beside the speaker name of hinted lines, and pass `soundsLike` to `LineReviewBar`, which offers that name as its first button.
- The speaker chip menu (`MeetingTranscriptChat.tsx`, beside the merge item) adds **Find other voices in this group**, which opens `GroupVoicesDialog` with that speaker's name, shown only after the call (not while recording).

- [ ] **Step 1: Write failing tests:**
  - `a mismatch row shows "named Charlotta, sounds like Ingvar"`
  - `the banner appears with a groupMismatch and opens the dialog`
  - `Move is disabled until canMove`
  - `hinted lines show the sounds-like mark and the bar offers that name first`
  - `the speaker menu offers Find other voices only after the call`
- [ ] **Step 2: Run** the three test files. Expected: FAIL.
- [ ] **Step 3: Implement**, with i18n in all 12 locales.
- [ ] **Step 4: Run**, then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(people): group voices dialog and transcript hints`.

---

### Task 10: Tune on the Dec 21 meeting and smoke-test

**Files:**
- Modify (constants only, if tuning says so): `src/helpers/voiceQueue.js`, plus the spec's numbers if they change.

- [ ] **Step 1:** Build the branch and run it on a throwaway profile seeded from the backup: copy `~/Library/Application Support/localwhispr-backups/2026-12-21-check-in-ai/transcriptions.db` to the smoke profile's `transcriptions.db`, `meeting-recordings-note-1/` to its `meeting-recordings/1/`, and `voice-clips/` to its `voice-clips/`, then `npm run local:smoke -- feat/voice-training-queue` (see the `local-builds` skill for the smoke profile path). Never touch the installed app's profile.
- [ ] **Step 2:** Wait for the voiceprint job (debug log `line voiceprints`), then open People → Ingvar Hamre. Expected:
  - Ingvar's queue starts with unverified-clip checks for no one (they're Charlotta's and Filip's), then useful tier-1/2 cards.
  - No card has fewer than 6 words.
  - Charlotta's page asks about her unverified clips first.
  - Opening "Find other voices in this group" on Charlotta's chip shows an Ingvar bucket.
- [ ] **Step 3:** Answer 10 cards in a session. Expected:
  - Each next card shows within about 200 ms (time it with the debug log around `people-answer-suggestion`).
  - The delta line updates, and undo works.
- [ ] **Step 4:** If the Ingvar bucket is empty or mostly wrong, adjust `HINT_MARGIN`, `MISMATCH_MARGIN` or `CLOSE_MARGIN` in steps of 0.01 and record the chosen values in the spec's "Left to the builder" section.
- [ ] **Step 5: Commit** `chore(voice): tune queue margins on a real meeting` (only if constants changed).

# Voice training queue: design

Status: reviewed; open questions answered by the user on 2026-12-21. UX mockup: `2026-12-21-voice-training-queue-mockup.html` beside this file.

## Intent

On the People page, every clip the user confirms or corrects should make that person's voice sharper, and the next clip offered should be the one the app is now least sure about. The user can keep training one person for as long as kept recordings have useful lines left. The aim is to get people to "Voice known", so the app names them correctly on its own after a call.

The case that started this: in "Check-in AI inititive" (Dec 21), diarization split the far side of the call into 3 voice groups. Naming those groups put all 455 far-side lines under Charlotta or Filip, Ingvar got none, and his page said "invited, didn't speak". The user had no way to find his lines from the People page, and no way to break a group up.

## What is true today (and why it falls short)

- **Suggestions only come from a small pool** (`suggestionsFor`, `src/helpers/peopleDirectory.js`): lines the app already gave to the person, plus unnamed speakers in meetings they were invited to. A line named for someone else is never offered, even if it is this person.
- **Naming a group marks every line as confirmed by the user.** `normalizeTranscriptSegment` (`src/utils/transcriptSpeakerState.ts`) defaults any locked line's `speakerLockSource` to `"user"`, and `isUserConfirmed` (`peopleDirectory.js`) skips every such line. In the Dec 21 meeting all 455 far-side lines carry `"user"`, but only about 10 have `speakerReviewed`. The meeting therefore offers no suggestions for anyone.
- **Certainty is per voice group, not per line.** `scoreFor` scores a line by its group's voiceprint (`note_speaker_embeddings`, one row per group per meeting). Every line in "Charlotta's" group gets the same score, so a new clip for Ingvar can never move a single line in that group.
- **Fillers come first.** Lines without a score tie, and the tie breaks shortest first. The only floor is 1.5 s. A one-word estimate is 1.2 s (`MIN_LINE_MS`, `meetingRecordingTimeline.js`), but a "Mm" passes whenever the next line starts later or the provider sent its range.

## Goals

1. Each answer (yes, not them, someone else) updates the person's voice and reorders the queue before the next clip shows.
2. Lines that carry someone else's name, or no name, are offered when they sound like the person. This is how Ingvar's lines in Charlotta's group are found.
3. Useful clips come first: whole sentences of real speech. Fillers come last, or not at all.
4. A focused session for answering many clips in a row, quickly, by keyboard.
5. When many lines in a group sound like someone else, the user can review them and then move them in one step (breaking up the group).

## Non-goals

- Re-clustering or regrouping lines automatically (approach B below). Labels never move without the user acting.
- Changing live or post-call diarization.
- Relabelling the transcript from scores. Scores only produce suggestions and hints.
- Anything across devices. Everything stays local.

## Anti-goals (a failure even if it works)

- A line the user already heard is offered again.
- The queue serves fillers ("mm", "yeah", "precis") while real sentences are left.
- Transcript names change behind the user's back.
- Answering stutters: the next clip must be ready within about 200 ms of an answer.
- A not-yet-known voice is trained on lines it guessed itself without the user hearing them.

## Approaches considered

- **A. Rescore after every answer (chosen).** Each line gets its own voiceprint once. After every answer, every unheard line is scored against every person's verified clips, and each person's queue is rebuilt from the closest calls and the mismatches. It's predictable, testable and cheap per answer. Chosen by the user.
- **B. Regroup after every answer.** Confirmed lines act as anchors and unheard lines are re-sorted into groups by how much they sound like each other. More powerful (it would have pulled Ingvar out of Charlotta's group automatically), but labels move under the user, and it's harder to explain and test. It can be added on top of A later.
- **C. A small trained model per person** (yes answers as positives, no answers as negatives). With 5–10 clips per person it performs about like A, with more machinery.

## Design

### 1. "Heard" is separate from "locked"

A line counts as **heard** only if the user heard it. That means one of: it has `speakerReviewed`, it has a `voice_reviews` row, or a clip cut from that single line covers it (origin "line"; a clip cut by naming a group doesn't count). Locking stays as it is for the transcript (diarization must still not relabel a named line), but the People queue uses *heard*, not *locked*. `isUserConfirmed` in `peopleDirectory.js` becomes "heard". It must stop reading `speakerNameFromUser` and `speakerLockSource`, since `lockToName` (`peopleService.js`) sets both on every line of a named group. Lines named through their group become candidates again.

A "Not P" answer settles the line for P only: it is never offered to P again. It stays a candidate for others, but only in tiers 1 and 2, since "not Ingvar" doesn't say who it is. (My call.)

Data from older builds: a line locked one by one before `speakerReviewed` existed will look unheard. It is only offered when its voice disagrees with its name, which is acceptable.

### 2. A voiceprint for each line

New table `line_voiceprints` (note, recording, line key, source, speech start and end, word count, embedding, embedding version). A background job fills it:

- when a meeting recording becomes ready (`meetingRecordings.finalize` / `_settleMeetingRecording`), and
- once for each recording that is already kept (the Dec 21 meeting included).

Rules:
- Lines with less than 1.5 s of speech get no voiceprint. Longer lines use their middle 10 s at most, the same cut as clips (`voiceClips.js`).
- Each track is decoded once per job and cut in memory, never one ffmpeg run per line. Memory stays bounded (decode in windows).
- Embeddings go through the existing ONNX worker (`speakerEmbeddings.extractEmbeddingFromSamples`). Its queue is one FIFO with no priority, so the job feeds it a small batch at a time and pauses while a recording is live or an answer's clip is being cut. Clip cuts must never wait behind a backfill.
- A line's voiceprint is taken from detected speech inside its window where that's cheap, so an estimated window (400 ms a word when the provider sent no end) pulls in less of its neighbours.
- Rows are removed with their recording (retention sweep, note delete, Reset app data) and rebuilt when `EMBEDDING_VERSION` changes, like clips.
- A line whose text or timing was edited (split, merge) gets its voiceprint rebuilt on the next pass. The line key already changes.

### 3. Scoring after every answer

For each unheard line with a voiceprint, score it against every person with verified clips (`scorePersonVoice`, the mean of the 3 nearest clips). From that the app keeps:

- **best**: the person it sounds most like, and the score,
- **margin**: best score minus the runner-up's,
- **named**: who the transcript currently names, if anyone.

This runs in main whenever voices change (`people-changed`). It's dot products only (about 1,000 lines × 20 people × 30 clips is under 10 ms) and is cached until the next change.

### 3a. Unverified clips (decided)

Clips cut by naming a whole group (`origin` "speaker", `voiceClips.js`) were never heard one by one, and in the Dec 21 meeting some of Charlotta's and Filip's may be Ingvar. They are marked **unverified**:

- They still count when scoring, so no one loses their voice.
- They don't make their line heard.
- Each person's session starts with their unverified clips, one card each: "Is this really Charlotta?" (card wording "Unverified clip"). A yes makes the clip verified. "It's {{alternative}}" or "Someone else" moves it to that person. "Not Charlotta · not sure who" removes it.
- Clips that existing data already holds with `origin` "speaker" are unverified from the start. Clips cut from a single heard line (`origin` "line") are verified.

### 3b. What counts toward "Voice known" (decided)

An answer is scored against the app's **voice guess** at the moment it showed the line, not against the transcript's name. The voice guess is the line's *best* person from section 3, recorded with the answer (`voice_reviews.app_profile_id` and `app_confidence`).

- Named Charlotta, sounds like Ingvar, you say Ingvar: right.
- You say someone other than the voice guess: wrong.
- Lines where the app had no voice guess (tier 0 samples, or a time before anyone had clips) and checks of unverified clips don't count either way.

Answers in the existing transcript review bar and Suggested clips card follow the same rule, so "Voice known" means one thing everywhere. The thresholds in `voiceState` (`voiceMatcher.js`) stay as they are.

### 4. What earns a place in a person's queue

A clip is **useful** if it has at least 6 words and at least 3 s of speech (from the provider's range when sent, otherwise the estimate, where the word count is what really decides; my call), and isn't filler only (a short per-language list: mm, yeah, ok, ja, precis, exakt, …). Clips that aren't useful are only offered when no useful ones are left, and then at most 3 in a row, longest first.

Candidates for person P (unheard, not rejected for P, not covered by a clip):

| Tier | Which lines | Card wording |
|---|---|---|
| 1. Mismatch | named Q, but sounds most like P, margin ≥ 0.05 | "Named Charlotta, sounds like Ingvar" |
| 2. Close call | P is the best match or within 0.05 of it | "Could be Ingvar or Filip" |
| 3. Check | named P (by group or by the app), P's score is below strong (0.6) | "Named Ingvar, not sure" |
| 0. First voice | P has no clips yet: one sample per voice group in meetings P was invited to, whatever its name | "Is any of these Ingvar?" |

Order within a tier: smallest margin first, then longer speech first. No more than 2 clips in a row from the same voice group in the same meeting, so one answer's lesson spreads.

Tier 0 replaces today's "unnamed speakers" rule and covers Ingvar's case: he was invited, and every group in the meeting had someone else's name. A tier-0 yes confirms that one line only. Unlike today's speaker-kind yes (`setSpeakerMapping`), it never renames the group. If the group carries someone else's name, the answer opens the group view (section 6) for it. (My call.)

### 5. The training session (focused)

- **Entry:** a "Train {{name}}'s voice" button on the person's Voice card, enabled when the queue has a useful clip. The Suggested voice clips card stays on the page, showing the next 3. Its rows refill as answers come in.
- **One clip at a time.** It plays automatically when shown. The card shows the line's text, a line of context before and after it (dimmed), the meeting, day and time, and why it was picked (the tier wording above, with the two names).
- **Answers: three buttons.**
  1. `1` (or `Y`) **It's {{name}}**.
  2. `2` **It's {{alternative}}**: the most likely other person. That's the line's current name when it's someone else (tier 1), otherwise the runner-up by voice (tiers 2 and 3). For tier 0 it's the group's current name. Answering it saves a clip for that person and counts as "not {{name}}" for this line. The button is left out when there is no alternative (no other person in that meeting has a name or a voice).
  3. `3` (or `O`) **Someone else ▾**: the existing speaker picker, with **Not {{name}} · not sure who** (`N`) as its first item.

  Also: `S` Skip (not recorded, comes back at the end of the session) · `Space` replay · `←` undo the last answer · `Esc` close.
- **Layout:** a modal over the person page (mockup tab 2). Esc closes it and returns focus to the Train button.
- **After each answer** the existing paths run (`people-answer-suggestion`: transcript edit, clip, review, rejection). For the yes case, the line's stored voiceprint is used as the new clip's embedding (it's the same middle-10 s window), so main rescores at once and the clip file is cut afterwards. The session then takes the new top of the queue, never a stale pre-fetched list. (My call: this is what makes the 200 ms possible.) The session's header shows what changed: "Ingvar's voice: 7 → 8 clips" and, when the queue moved, "3 new lines now sound like Ingvar".
- **Progress** toward "Voice known" uses the existing rule (`voiceState`: clips from 3 meetings, 9 of 10 reviewed lines right over the last 3 meetings), shown as its two parts. When one meeting can't get there, the card says so ("Needs clips from 2 more meetings").
- **End:** when no useful clips are left: "Nothing more worth reviewing for Ingvar right now", the session's count, and the voice state.
- A note still recording is never offered (today's rule).

### 6. Breaking up a voice group

When, in one meeting, at least 10 unheard lines named Q sound most like P (margin ≥ 0.08):

- P's page and Q's page show a banner: "38 lines named Charlotta in Check-in AI inititive sound like Ingvar." **Review them** opens the session filtered to those lines.
- After the user has said yes to at least 3 of them and no to none, the banner and the session's end offer **Move the other 35 to Ingvar**. Moved lines get P's name, stay unheard (so they can still be questioned) and are never cut as clips.
- The transcript's speaker chip menu gets **Find other voices in this group**, which opens the same review for that group: one sample per person it sounds like, then their lines.

### 7. Transcript hint

An unheard line whose best match differs from its name, with margin ≥ 0.08, shows a small "sounds like Ingvar?" mark beside the name. Clicking the line opens the existing review bar (`LineReviewBar.tsx`) with Ingvar offered first.

## Constraints

- Local only, macOS only. No network.
- Line voiceprints and their scores never reach logs or the renderer except as a line's best name, margin and tier.
- All UI strings through i18n in all 12 locales.
- Tests: `node --test`. Pure parts (eligibility, tiers, ordering, banner threshold) live in a pure module beside `peopleDirectory.js`, with a test file like `test/helpers/peopleDirectory.test.js`.

## Left to the builder

- The exact numbers (6 words / 3 s, margins 0.05 and 0.08, banner at 10 lines, 3 confirmations) as named constants. Tune them against the Dec 21 meeting, backed up in `~/Library/Application Support/localwhispr-backups/2026-12-21-check-in-ai/`.
- The filler lists per language.
- The table's indexes, and how the job is scheduled and resumed.
- How "back" undoes an answer (likely the inverse of `people-answer-suggestion`).
- Session layout details within the mockup.

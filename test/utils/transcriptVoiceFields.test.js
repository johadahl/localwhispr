const test = require("node:test");
const assert = require("node:assert/strict");

const loadState = () => import("../../src/utils/transcriptSpeakerState.ts");
const loadParse = () => import("../../src/utils/parseTranscriptSegments.ts");

test("a saved transcript keeps each line's recording and reviewed mark", async () => {
  const { serializeTranscriptSegments } = await loadState();
  const { parseTranscriptSegments } = await loadParse();
  const serialized = serializeTranscriptSegments([
    {
      id: "a",
      text: "Hello there",
      source: "system",
      timestamp: 4,
      speaker: "speaker_0",
      recordingId: "rec-1",
      speakerReviewed: true,
    },
    { id: "b", text: "Old note line", source: "mic", timestamp: 9 },
  ]);
  const [reviewed, old] = parseTranscriptSegments(serialized);
  assert.equal(reviewed.recordingId, "rec-1");
  assert.equal(reviewed.speakerReviewed, true);
  assert.equal(old.recordingId, undefined);
  assert.equal(old.speakerReviewed, undefined);
  assert.ok(!serialized.includes('"speakerReviewed":false'));
});

test("diarization keeps a reviewed mark and adds the recording", async () => {
  const { mergeTranscriptSegments } = await loadState();
  const [merged] = mergeTranscriptSegments(
    [
      {
        id: "a",
        text: "Hello there",
        source: "system",
        timestamp: 4,
        speakerName: "Tomas",
        speakerLocked: true,
        speakerLockSource: "user",
        speakerReviewed: true,
      },
    ],
    [
      {
        id: "a",
        text: "Hello there",
        source: "system",
        timestamp: 4,
        speaker: "speaker_1",
        recordingId: "rec-2",
      },
    ]
  );
  assert.equal(merged.recordingId, "rec-2");
  assert.equal(merged.speakerReviewed, true);
  assert.equal(merged.speakerName, "Tomas");
});

test("a line named through its group still sends its review", async () => {
  const { voiceReviewRequest } = await import("../../src/utils/voiceLines.ts");
  const segment = {
    id: "a",
    text: "Hello there everyone",
    source: "system",
    timestamp: 4,
    endTimestamp: 7,
    speaker: "speaker_0",
    recordingId: "rec-1",
    speakerName: "Charlotta",
    speakerNameFromUser: true,
    speakerLocked: true,
    speakerLockSource: "user",
  };
  const answer = { name: "Ingvar", email: null, profileId: 3, isSelf: false };
  assert.deepEqual(voiceReviewRequest(9, segment, { appLabel: "Charlotta", answer }), {
    noteId: 9,
    line: {
      source: "system",
      timestamp: 4,
      end: 7,
      text: "Hello there everyone",
      speaker: "speaker_0",
      recordingId: "rec-1",
    },
    appProfileId: null,
    appLabel: "Charlotta",
    answer,
  });
  assert.equal(
    voiceReviewRequest(9, { ...segment, timestamp: null }, { appLabel: null, answer }),
    null
  );
});

test("the transcript sends every single-line answer for review", () => {
  const source = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../../src/components/notes/NoteEditor.tsx"),
    "utf8"
  );
  assert.doesNotMatch(source, /labelledByOwner/);
  assert.equal(source.match(/voiceReviewRequest\(/g)?.length, 2);
});

test("a line's key is the one main gives it", async () => {
  const { lineKey, voiceLineFromKey } = await import("../../src/utils/voiceLines.ts");
  const main = require("../../src/helpers/peopleDirectory.js");
  const rows = [
    { id: "a", text: "Hello there", source: "system", timestamp: 4, speaker: "speaker_0" },
    { id: "b", text: "  spaced   out\ntext ", source: "mic", timestamp: 12.375 },
    { id: "c", text: "a | pipe", source: "system", timestamp: 0 },
    { id: "d", text: "no time", source: "system" },
  ];
  for (const row of rows) assert.equal(lineKey(row), main.lineKey(row));
  assert.deepEqual(voiceLineFromKey(main.lineKey(rows[2])), {
    source: "system",
    timestamp: 0,
    text: "a | pipe",
    speaker: null,
    recordingId: null,
  });
  assert.equal(voiceLineFromKey(main.lineKey(rows[3])), null);
});

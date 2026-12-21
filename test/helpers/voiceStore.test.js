const test = require("node:test");
const assert = require("node:assert/strict");

const { createSpeakerSqlite } = require("./harness/sqliteAdapter.js");
const { VoiceStore, ensureVoiceSchema } = require("../../src/helpers/voiceStore.js");
const { toFloat32 } = require("../../src/helpers/voiceMatcher.js");

const DIM = 4;
const VERSION = 3;
const vec = (...values) => Buffer.from(new Float32Array(values).buffer);

function setup(t) {
  const { raw, db } = createSpeakerSqlite(t);
  ensureVoiceSchema(db);
  ensureVoiceSchema(db);
  const store = new VoiceStore(db);
  const profileId = Number(
    raw
      .prepare(
        "INSERT INTO speaker_profiles (display_name, email, embedding, embedding_version, sample_count) VALUES ('Tomas', 'tomas@example.com', ?, 3, 1)"
      )
      .run(vec(0, 1, 0, 0)).lastInsertRowid
  );
  return { raw, db, store, profileId };
}

const clip = (profileId, embedding, extra = {}) => ({
  profileId,
  noteId: 1,
  recordingId: "rec-1",
  source: "system",
  startMs: 1000,
  endMs: 4000,
  text: "hello there",
  filePath: "/tmp/clip.ogg",
  embedding,
  embeddingVersion: VERSION,
  ...extra,
});

test("clips are added, listed and removed", (t) => {
  const { store, profileId } = setup(t);
  const added = store.addClip(clip(profileId, vec(1, 0, 0, 0)));
  assert.equal(added.profile_id, profileId);
  assert.equal(store.listClips(profileId).length, 1);
  assert.equal(store.deleteClip(added.id).id, added.id);
  assert.equal(store.listClips(profileId).length, 0);
  assert.equal(store.deleteClip(added.id), null);
});

test("recomputeProfileVoice writes the normalized clip mean and the clip count", (t) => {
  const { raw, store, profileId } = setup(t);
  assert.equal(store.recomputeProfileVoice(profileId, VERSION), false);
  store.addClip(clip(profileId, vec(2, 0, 0, 0)));
  store.addClip(clip(profileId, vec(0, 0, 3, 0), { startMs: 5000, endMs: 8000 }));
  store.addClip(clip(profileId, vec(0, 0, 0, 9), { embeddingVersion: 2 }));
  assert.equal(store.recomputeProfileVoice(profileId, VERSION), true);
  const row = raw.prepare("SELECT * FROM speaker_profiles WHERE id = ?").get(profileId);
  const voice = toFloat32(row.embedding);
  assert.equal(voice.length, DIM);
  assert.ok(Math.abs(voice[0] - Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(voice[2] - Math.SQRT1_2) < 1e-6);
  assert.equal(voice[3], 0);
  assert.equal(row.sample_count, 2);
});

test("hasClipFor finds an overlapping clip from the same recording track", (t) => {
  const { store, profileId } = setup(t);
  store.addClip(clip(profileId, vec(1, 0, 0, 0)));
  assert.equal(store.hasClipFor(profileId, 1, "rec-1", "system", 3500, 6000), true);
  assert.equal(store.hasClipFor(profileId, 1, "rec-1", "system", 4000, 6000), false);
  assert.equal(store.hasClipFor(profileId, 1, "rec-1", "mic", 1000, 4000), false);
});

test("hasClipFor with origin ignores clips cut by naming a group", (t) => {
  const { store, profileId } = setup(t);
  store.addClip(clip(profileId, vec(1, 0, 0, 0), { startMs: 0, endMs: 5000, origin: "speaker" }));
  assert.equal(store.hasClipFor(null, 1, "rec-1", "system", 0, 5000, { origin: "line" }), false);
  assert.equal(store.hasClipFor(null, 1, "rec-1", "system", 0, 5000), true);
  store.addClip(clip(profileId, vec(0, 1, 0, 0), { startMs: 6000, endMs: 9000, origin: "line" }));
  assert.equal(store.hasClipFor(null, 1, "rec-1", "system", 6000, 9000, { origin: "line" }), true);
});

test("deleting a person's voice data removes clips, rejections and queued confirmations", (t) => {
  const { store, profileId } = setup(t);
  store.addClip(clip(profileId, vec(1, 0, 0, 0)));
  store.addRejection({ profileId, noteId: 1, lineKey: "system|3|hi" });
  store.queueConfirmation({
    noteId: 1,
    person: { profileId },
    scope: "line",
    lines: [{ text: "hi" }],
  });
  store.addReview({ noteId: 1, lineKey: "k", appProfileId: profileId, answerProfileId: profileId });
  const removed = store.deleteClipsForProfile(profileId);
  assert.equal(removed.length, 1);
  assert.equal(store.listClips(profileId).length, 0);
  assert.equal(store.rejectionsFor(`p:${profileId}`).length, 0);
  assert.equal(store.pendingConfirmations(1).length, 0);
  assert.equal(store.reviewsFor(profileId).length, 0);
});

test("rejections match a line or a whole speaker within the note", (t) => {
  const { store, profileId } = setup(t);
  const key = `p:${profileId}`;
  store.addRejection({ profileId, noteId: 1, lineKey: "system|3|hi" });
  store.addRejection({ personKey: key, noteId: 1, lineKey: "system|3|hi" });
  store.addRejection({ profileId, noteId: 2, speakerId: "speaker_3" });
  assert.equal(store.rejectionsFor(key).length, 2);
  assert.equal(store.isRejected([key], 1, { lineKey: "system|3|hi" }), true);
  assert.equal(store.isRejected([key], 1, { lineKey: "system|4|other" }), false);
  assert.equal(store.isRejected([key], 2, { speakerId: "speaker_3" }), true);
  assert.equal(store.isRejected([key], 2, { lineKey: "system|9|x", speakerId: "speaker_3" }), true);
  assert.equal(store.isRejected([key], 1, { speakerId: "speaker_3" }), false);
});

test("an invitee's rejections follow them once they become a person", (t) => {
  const { store, profileId } = setup(t);
  store.addRejection({ personKey: "e:kim@example.com", noteId: 4, speakerId: "speaker_2" });
  store.claimEmailRejections("Kim@Example.com", profileId);
  assert.equal(store.isRejected([`p:${profileId}`], 4, { speakerId: "speaker_2" }), true);
  assert.equal(store.rejectionsFor("e:kim@example.com").length, 0);
});

test("a line reviewed twice keeps the latest answer", (t) => {
  const { store, profileId } = setup(t);
  store.addReview({ noteId: 1, lineKey: "k", appProfileId: profileId, answerProfileId: 99 });
  store.addReview({ noteId: 1, lineKey: "k", appProfileId: profileId, answerProfileId: profileId });
  const reviews = store.reviewsFor(profileId);
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].answer_profile_id, profileId);
  assert.deepEqual([...store.reviewedLineKeys(1)], ["k"]);
});

test("queued confirmations round-trip their lines", (t) => {
  const { store, profileId } = setup(t);
  const id = store.queueConfirmation({
    noteId: 7,
    person: { profileId, displayName: "Tomas" },
    scope: "speaker",
    lines: [{ source: "system", start: 1765900000000, end: 1765900003000, text: "a" }],
    otherLines: [{ source: "mic", start: 1765900001000, end: 1765900002000 }],
  });
  const [pending] = store.pendingConfirmations(7);
  assert.equal(pending.id, id);
  assert.equal(pending.person.profileId, profileId);
  assert.equal(pending.person.displayName, "Tomas");
  assert.equal(pending.scope, "speaker");
  assert.equal(pending.lines[0].text, "a");
  assert.equal(pending.otherLines.length, 1);
  store.finishConfirmation(id);
  assert.equal(store.pendingConfirmations(7).length, 0);
});

test("the self profile is created once and marked", (t) => {
  const { raw, store } = setup(t);
  const first = store.ensureSelfProfile(vec(1, 0, 0, 0), { version: VERSION });
  const second = store.ensureSelfProfile(vec(0, 1, 0, 0), {
    version: VERSION,
    email: "Me@Example.com",
  });
  assert.equal(first.id, second.id);
  assert.equal(second.is_self, 1);
  assert.equal(second.email, "me@example.com");
  assert.equal(
    raw.prepare("SELECT COUNT(*) AS n FROM speaker_profiles WHERE is_self = 1").get().n,
    1
  );
  assert.equal(store.getSelfProfile().id, first.id);
});

test("moving voice data follows a merge into another person", (t) => {
  const { raw, store, profileId } = setup(t);
  const otherId = Number(
    raw
      .prepare(
        "INSERT INTO speaker_profiles (display_name, embedding, embedding_version) VALUES ('T. H.', ?, 3)"
      )
      .run(vec(0, 1, 0, 0)).lastInsertRowid
  );
  store.addClip(clip(otherId, vec(1, 0, 0, 0)));
  store.addReview({ noteId: 1, lineKey: "k", appProfileId: otherId, answerProfileId: otherId });
  store.moveProfileData(otherId, profileId);
  assert.equal(store.listClips(profileId).length, 1);
  assert.equal(store.reviewsFor(profileId).length, 1);
});

const lineprint = (extra = {}) => ({
  noteId: 1,
  recordingId: "rec-1",
  lineKey: "system|1000",
  source: "system",
  startMs: 1000,
  endMs: 4000,
  words: 8,
  speechMs: 2800,
  embedding: vec(1, 0, 0, 0),
  version: VERSION,
  ...extra,
});

test("upsert then read returns the vector", (t) => {
  const { store } = setup(t);
  store.upsertLineVoiceprint(lineprint());
  store.upsertLineVoiceprint(lineprint({ embedding: vec(0, 0, 1, 0), words: 9 }));
  const rows = store.lineVoiceprints(VERSION);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].words, 9);
  assert.equal(rows[0].lineKey, "system|1000");
  assert.ok(rows[0].embedding instanceof Float32Array);
  assert.deepEqual(Array.from(rows[0].embedding), [0, 0, 1, 0]);
  assert.equal(store.lineVoiceprints(VERSION + 1).length, 0);
});

test("voiceprintedLineKeys is per recording and version", (t) => {
  const { store } = setup(t);
  store.upsertLineVoiceprint(lineprint());
  store.upsertLineVoiceprint(lineprint({ lineKey: "mic|2000", source: "mic" }));
  store.upsertLineVoiceprint(lineprint({ recordingId: "rec-2", lineKey: "other" }));
  store.upsertLineVoiceprint(lineprint({ lineKey: "old", version: VERSION - 1 }));
  assert.deepEqual(
    [...store.voiceprintedLineKeys(1, "rec-1", VERSION)].sort(),
    ["mic|2000", "system|1000"]
  );
  assert.deepEqual([...store.voiceprintedLineKeys(1, "rec-2", VERSION)], ["other"]);
});

test("deleteLineVoiceprints keepRecordingIds removes the rest", (t) => {
  const { store } = setup(t);
  store.upsertLineVoiceprint(lineprint());
  store.upsertLineVoiceprint(lineprint({ recordingId: "rec-2" }));
  store.upsertLineVoiceprint(lineprint({ noteId: 2, recordingId: "rec-3" }));
  assert.equal(store.deleteLineVoiceprints(), 0);
  assert.equal(store.lineVoiceprints(VERSION).length, 3);
  assert.equal(store.deleteLineVoiceprints({ noteId: 1, keepRecordingIds: ["rec-1"] }), 1);
  assert.equal(store.lineVoiceprints(VERSION).length, 2);
  assert.equal(store.deleteLineVoiceprints({ keepRecordingIds: ["rec-1"] }), 1);
  assert.equal(store.lineVoiceprints(VERSION).length, 1);
  assert.equal(store.deleteLineVoiceprints({ keepRecordingIds: [] }), 1);
  assert.equal(store.lineVoiceprints(VERSION).length, 0);
  store.upsertLineVoiceprint(lineprint());
  store.upsertLineVoiceprint(lineprint({ recordingId: "rec-2" }));
  assert.equal(store.deleteLineVoiceprints({ noteId: 1, recordingId: "rec-2" }), 1);
  assert.equal(store.deleteLineVoiceprints({ keepRecordingIds: [] }), 1);
});

test("unverifiedClips lists speaker-origin clips until verified", (t) => {
  const { store, profileId } = setup(t);
  const spoken = store.addClip(clip(profileId, vec(1, 0, 0, 0), { origin: "speaker" }));
  store.addClip(clip(profileId, vec(1, 0, 0, 0), { origin: "line", startMs: 9000, endMs: 12000 }));
  assert.deepEqual(
    store.unverifiedClips().map((c) => c.id),
    [spoken.id]
  );
  assert.equal(store.unverifiedClips(profileId).length, 1);
  assert.equal(store.unverifiedClips(profileId + 1).length, 0);
  store.verifyClip(spoken.id);
  assert.equal(store.getClip(spoken.id).verified, 1);
  assert.equal(store.unverifiedClips().length, 0);
});

test("verifyClip with another profile moves the clip", (t) => {
  const { raw, store, profileId } = setup(t);
  const otherId = Number(
    raw
      .prepare(
        "INSERT INTO speaker_profiles (display_name, embedding, embedding_version) VALUES ('Other', ?, 3)"
      )
      .run(vec(0, 1, 0, 0)).lastInsertRowid
  );
  const spoken = store.addClip(clip(profileId, vec(1, 0, 0, 0), { origin: "speaker" }));
  store.verifyClip(spoken.id, { profileId: otherId });
  const moved = store.getClip(spoken.id);
  assert.equal(moved.profile_id, otherId);
  assert.equal(moved.verified, 1);
  assert.equal(store.listClips(profileId).length, 0);
});

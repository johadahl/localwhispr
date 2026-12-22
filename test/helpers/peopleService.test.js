const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { installElectronStub } = require("./harness/electronStub.js");
installElectronStub();
const DatabaseManager = require("../../src/helpers/database.js");
const { EMBEDDING_DIM, EMBEDDING_VERSION } = require("../../src/constants/speakerDetection.json");
const { getFFmpegPath } = require("../../src/helpers/ffmpegUtils");
const { MeetingRecordings } = require("../../src/helpers/meetingRecordings.js");
const { VoiceClipService } = require("../../src/helpers/voiceClips.js");
const { PeopleService } = require("../../src/helpers/peopleService.js");
const { isHeard, lineKey } = require("../../src/helpers/peopleDirectory.js");
const { reviewScore, toFloat32 } = require("../../src/helpers/voiceMatcher.js");
const { createSpeakerSqlite } = require("./harness/sqliteAdapter.js");

const ffmpegAvailable = (() => {
  try {
    return fs.existsSync(getFFmpegPath());
  } catch {
    return false;
  }
})();
const skip = ffmpegAvailable ? false : "ffmpeg-static binary not installed in node_modules";

const T0 = 1_765_900_000_000;
const RATE = 24000;

function tonePcm(parts) {
  const total = parts.reduce((sum, part) => sum + part.seconds, 0);
  const buffer = Buffer.alloc(total * RATE * 2);
  let offset = 0;
  for (const { seconds, frequency } of parts) {
    for (let i = 0; i < seconds * RATE; i++) {
      const value = frequency
        ? Math.round(9000 * Math.sin((2 * Math.PI * frequency * i) / RATE))
        : 0;
      buffer.writeInt16LE(value, (offset + i) * 2);
    }
    offset += seconds * RATE;
  }
  return buffer;
}

const vectorFor = (rate) => {
  const vector = new Float32Array(EMBEDDING_DIM);
  vector[0] = rate * 20;
  vector[1] = 1 - rate * 20;
  vector[2] = 0.1;
  return vector;
};

const stubEmbedder = {
  async extractEmbeddingFromSamples(samples, { minSeconds = 1.5 } = {}) {
    if (samples.length < 16000 * minSeconds) return null;
    let crossings = 0;
    for (let i = 1; i < samples.length; i++) {
      if (samples[i - 1] < 0 !== samples[i] < 0) crossings += 1;
    }
    return vectorFor(crossings / samples.length);
  },
};

const LOW = vectorFor((2 * 220) / 16000);
const HIGH = vectorFor((2 * 660) / 16000);
const toBuffer = (vector) => Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-people-"));
  let voiceClips = null;
  t.after(async () => {
    await voiceClips?.whenIdle();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { raw, db } = createSpeakerSqlite(t);
  const database = Object.create(DatabaseManager.prototype);
  database.db = db;
  database.getNote = (id) => raw.prepare("SELECT * FROM notes WHERE id = ?").get(id) ?? null;
  database.updateNote = (id, updates) => {
    raw.prepare("UPDATE notes SET transcript = ? WHERE id = ?").run(updates.transcript, id);
    return { success: true, note: database.getNote(id) };
  };
  void database.voice;
  const tomasId = Number(
    raw
      .prepare(
        "INSERT INTO speaker_profiles (display_name, email, embedding, embedding_version) VALUES ('Tomas', 'tomas@example.com', ?, ?)"
      )
      .run(toBuffer(LOW), EMBEDDING_VERSION).lastInsertRowid
  );
  const recordings = new MeetingRecordings({
    rootDir: path.join(root, "recordings"),
    ffmpegPath: getFFmpegPath,
    now: () => T0,
  });
  const pcmPath = path.join(root, "system.pcm");
  fs.writeFileSync(
    pcmPath,
    tonePcm([
      { seconds: 4, frequency: 220 },
      { seconds: 4, frequency: 660 },
      { seconds: 2, frequency: 0 },
      { seconds: 4, frequency: 220 },
      { seconds: 4, frequency: 660 },
    ])
  );
  const recordingId = recordings.stage({
    noteId: 1,
    tracks: [{ source: "system", pcmPath, startedAt: T0 }],
  });
  const line = (timestamp, end, speaker, text, extra = {}) => ({
    source: "system",
    timestamp,
    endTimestamp: end,
    speaker,
    text,
    recordingId,
    ...extra,
  });
  const transcript = [
    line(0.2, 3.8, "speaker_0", "Yes I posted the link in the chat"),
    line(4.2, 7.8, "speaker_1", "Thanks, I will read it right after lunch"),
    line(10.2, 13.8, "speaker_0", "Then we can decide on Friday"),
    line(14.2, 17.8, "speaker_1", "Friday works for me as well"),
  ];
  raw
    .prepare(
      "INSERT INTO notes (id, title, transcript, participants, created_at) VALUES (1, 'Weekly', ?, ?, '2026-12-10 09:00:00')"
    )
    .run(
      JSON.stringify(transcript),
      JSON.stringify([
        { email: "tomas@example.com", displayName: "Tomas" },
        { email: "kim@example.com", displayName: "Kim" },
      ])
    );
  raw
    .prepare(
      "INSERT INTO speaker_mappings (note_id, speaker_id, profile_id, display_name) VALUES (1, 'speaker_0', ?, 'Tomas')"
    )
    .run(tomasId);
  raw
    .prepare(
      "INSERT INTO note_speaker_embeddings (note_id, speaker_id, embedding, embedding_version) VALUES (1, 'speaker_0', ?, ?), (1, 'speaker_1', ?, ?)"
    )
    .run(toBuffer(LOW), EMBEDDING_VERSION, toBuffer(HIGH), EMBEDDING_VERSION);
  recordings.setTimeline(recordingId, { startMs: T0 });
  await recordings.finalize(recordingId);
  voiceClips = new VoiceClipService({
    database,
    recordings,
    embedder: stubEmbedder,
    clipsDir: path.join(root, "clips"),
  });
  const changed = [];
  const peopleChanged = [];
  let recordingNote = null;
  const service = new PeopleService({
    database,
    recordings,
    voiceClips,
    isNoteRecording: (noteId) => noteId === recordingNote,
    onNoteChanged: (noteId) => changed.push(noteId),
    onPeopleChanged: () => peopleChanged.push(Date.now()),
  });
  const transcriptOf = () => JSON.parse(database.getNote(1).transcript);
  return {
    raw,
    database,
    service,
    voiceClips,
    tomasId,
    recordingId,
    changed,
    peopleChanged,
    transcriptOf,
    setRecording: (id) => {
      recordingNote = id;
    },
  };
}

const mix = (...weights) => {
  const vector = new Float32Array(EMBEDDING_DIM);
  weights.forEach((weight, index) => {
    vector[index] = weight;
  });
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return vector.map((value) => value / norm);
};

function addClip(database, profileId, vector, extra = {}) {
  return database.voice.addClip({
    profileId,
    noteId: 99,
    recordingId: "elsewhere",
    source: "system",
    startMs: 0,
    endMs: 3000,
    filePath: "/nowhere/clip.ogg",
    embedding: toBuffer(vector),
    embeddingVersion: EMBEDDING_VERSION,
    origin: "line",
    ...extra,
  });
}

function addProfile(raw, name, email, vector) {
  return Number(
    raw
      .prepare(
        "INSERT INTO speaker_profiles (display_name, email, embedding, embedding_version) VALUES (?, ?, ?, ?)"
      )
      .run(name, email, toBuffer(vector), EMBEDDING_VERSION).lastInsertRowid
  );
}

function addVoiceprint(fixture, timestamp, vector) {
  const segment = fixture.transcriptOf().find((entry) => entry.timestamp === timestamp);
  fixture.database.voice.upsertLineVoiceprint({
    noteId: 1,
    recordingId: fixture.recordingId,
    lineKey: lineKey(segment),
    source: segment.source,
    startMs: T0 + segment.timestamp * 1000,
    endMs: T0 + segment.endTimestamp * 1000,
    words: segment.text.split(/\s+/).length,
    speechMs: (segment.endTimestamp - segment.timestamp) * 1000,
    embedding: toBuffer(vector),
    version: EMBEDDING_VERSION,
  });
}

async function setupVoices(t) {
  const fixture = await setup(t);
  addClip(fixture.database, fixture.tomasId, mix(1));
  const ingvarId = addProfile(fixture.raw, "Ingvar", "ingvar@example.com", mix(0, 1));
  addClip(fixture.database, ingvarId, mix(0, 1));
  addVoiceprint(fixture, 0.2, mix(0.2, 1));
  addVoiceprint(fixture, 10.2, mix(0.5, 0, 0.866));
  return { ...fixture, ingvarId };
}

const cardAt = (person, timestamp) =>
  person.suggestions.find((entry) => entry.line.timestamp === timestamp);

function snapshot({ raw, transcriptOf }) {
  return {
    transcript: transcriptOf(),
    clips: raw.prepare("SELECT id, profile_id, verified FROM voice_clips ORDER BY id").all(),
    reviews: raw.prepare("SELECT * FROM voice_reviews ORDER BY id").all(),
    rejections: raw.prepare("SELECT * FROM voice_rejections ORDER BY id").all(),
  };
}

test("an existing person and the meeting's invitees are listed", { skip }, async (t) => {
  const { service, tomasId } = await setup(t);
  const people = service.list();
  assert.deepEqual(
    people.map((person) => person.name),
    ["You", "Kim", "Tomas"]
  );
  const tomas = people.find((person) => person.profileId === tomasId);
  assert.equal(tomas.state, "learning");
  assert.equal(tomas.clipCount, 0);
  assert.equal(tomas.suggestionCount, 2);
  const kim = people.find((person) => person.name === "Kim");
  assert.equal(kim.state, "none");
  assert.equal(kim.suggestionCount, 2);
});

test("meeting summaries are excerpts read only for the notes asked", { skip }, async (t) => {
  const { raw, service } = await setup(t);
  raw
    .prepare("UPDATE notes SET enhanced_content = ? WHERE id = 1")
    .run("## Summary\n- Agreed the plan.");
  assert.deepEqual(service.meetingSummaries([1, 999, "x"]), { 1: "Agreed the plan.", 999: null });
});

test("meeting summaries skip deleted notes, repeats and bad ids", { skip }, async (t) => {
  const { raw, service } = await setup(t);
  raw
    .prepare(
      "INSERT INTO notes (id, title, enhanced_content, deleted_at) VALUES (2, 'Gone', '## S\nHidden.', '2026-12-11 09:00:00'), (3, 'Plain', NULL, NULL)"
    )
    .run();
  raw.prepare("UPDATE notes SET enhanced_content = '## S\nKept.' WHERE id = 1").run();
  assert.deepEqual(service.meetingSummaries([1, 1, 2, 3, 1.5, 0, -4, null, "2"]), {
    1: "Kept.",
    2: null,
    3: null,
  });
  assert.deepEqual(service.meetingSummaries([]), {});
  assert.deepEqual(service.meetingSummaries("1"), {});
  const many = Array.from({ length: 600 }, (_, index) => index + 1);
  assert.equal(Object.keys(service.meetingSummaries(many)).length, 500);
});

test(
  "It's Tomas fixes the line, makes a clip and counts as a right review",
  { skip },
  async (t) => {
    const { service, tomasId, transcriptOf, changed, database, voiceClips } = await setupVoices(t);
    const person = service.get(`p:${tomasId}`);
    const suggestion = cardAt(person, 10.2);
    assert.equal(suggestion.tier, 3);
    assert.equal(suggestion.voiceGuess.profileId, tomasId);
    const result = await service.answer({ key: person.key, suggestion, answer: "yes" });
    assert.equal(result.success, true);
    assert.equal(result.clipIds.length, 1);
    assert.equal(typeof result.undoId, "string");
    const third = transcriptOf()[2];
    assert.equal(third.speakerName, "Tomas");
    assert.equal(third.speakerReviewed, true);
    assert.equal(third.speakerLockSource, "user");
    assert.deepEqual(changed, [1]);
    await voiceClips.whenIdle();
    const after = service.get(`p:${tomasId}`);
    assert.equal(after.clipCount, 2);
    const clip = after.clips.find((entry) => entry.id === result.clipIds[0]);
    assert.equal(clip.noteTitle, "Weekly");
    assert.equal(clip.verified, true);
    assert.equal(after.review.right, 1);
    assert.equal(after.review.wrong, 0);
    assert.ok(!cardAt(after, 10.2));
    const audio = service.readClip(clip.id);
    assert.equal(audio.mimeType, "audio/ogg");
    assert.ok(audio.data.length > 0);
    assert.equal(database.voice.allReviews().length, 1);
  }
);

test("Not Tomas is remembered and counts as a wrong review", { skip }, async (t) => {
  const { service, tomasId } = await setupVoices(t);
  const person = service.get(`p:${tomasId}`);
  const suggestion = cardAt(person, 10.2);
  await service.answer({ key: person.key, suggestion, answer: "not" });
  const after = service.get(`p:${tomasId}`);
  assert.ok(!cardAt(after, 10.2));
  assert.equal(after.review.wrong, 1);
  assert.equal(after.clipCount, 1);
});

test("a yes on a tier-1 line scores right for the voice guess", { skip }, async (t) => {
  const { service, ingvarId, tomasId, database, transcriptOf, voiceClips } = await setupVoices(t);
  const ingvar = service.get(`p:${ingvarId}`);
  const card = cardAt(ingvar, 0.2);
  assert.equal(card.kind, "line");
  assert.equal(card.tier, 1);
  assert.equal(card.named.name, "Tomas");
  assert.equal(card.voiceGuess.profileId, ingvarId);
  const result = await service.answer({ key: ingvar.key, suggestion: card, answer: "yes" });
  assert.equal(result.profileId, ingvarId);
  assert.equal(result.clipIds.length, 1);
  const clip = database.voice.getClip(result.clipIds[0]);
  assert.equal(clip.start_ms, T0 + 200);
  assert.equal(clip.end_ms, T0 + 3800);
  assert.deepEqual(Array.from(toFloat32(clip.embedding)), Array.from(mix(0.2, 1)));
  assert.equal(transcriptOf()[0].speakerName, "Ingvar");
  const reviews = database.voice.allReviews();
  assert.equal(reviewScore(reviews, ingvarId).right, 1);
  assert.equal(reviewScore(reviews, tomasId).lines, 0);
  await voiceClips.whenIdle();
  assert.ok(fs.statSync(clip.file_path).size > 0);
});

test(
  "the alternative answer saves a clip for that person and rejects the line for this one",
  { skip },
  async (t) => {
    const { service, ingvarId, tomasId, database, transcriptOf } = await setupVoices(t);
    const ingvar = service.get(`p:${ingvarId}`);
    const card = cardAt(ingvar, 0.2);
    assert.equal(card.alternative.name, "Tomas");
    assert.equal(card.alternative.profileId, tomasId);
    const result = await service.answer({
      key: ingvar.key,
      suggestion: card,
      answer: card.alternative,
    });
    assert.equal(result.profileId, tomasId);
    assert.equal(database.voice.getClip(result.clipIds[0]).profile_id, tomasId);
    assert.equal(transcriptOf()[0].speakerName, "Tomas");
    assert.equal(database.voice.isRejected([`p:${ingvarId}`], 1, { lineKey: card.lineKey }), true);
    assert.equal(reviewScore(database.voice.allReviews(), ingvarId).wrong, 1);
    assert.ok(!cardAt(service.get(`p:${ingvarId}`), 0.2));
  }
);

test("a tier-0 yes confirms one line and never renames the group", { skip }, async (t) => {
  const { service, tomasId, raw, transcriptOf, database } = await setup(t);
  const kim = service.list().find((person) => person.name === "Kim");
  const card = service.get(kim.key).suggestions.find((entry) => entry.speakerId === "speaker_0");
  assert.equal(card.kind, "sample");
  assert.equal(card.tier, 0);
  const result = await service.answer({ key: kim.key, suggestion: card, answer: "yes" });
  assert.equal(result.clipIds.length, 1);
  const mapping = raw
    .prepare("SELECT * FROM speaker_mappings WHERE note_id = 1 AND speaker_id = 'speaker_0'")
    .get();
  assert.equal(mapping.profile_id, tomasId);
  assert.equal(mapping.display_name, "Tomas");
  const transcript = transcriptOf();
  assert.equal(transcript[0].speakerName, "Kim");
  assert.equal(transcript[0].speakerReviewed, true);
  assert.equal(transcript[2].speakerName, undefined);
  assert.equal(database.voice.allReviews().length, 0);
  const listed = service.list().find((person) => person.name === "Kim");
  assert.equal(listed.key, `p:${result.profileId}`);
});

test("a tier-0 yes on someone else's group returns openGroup", { skip }, async (t) => {
  const { service } = await setup(t);
  const kim = service.list().find((person) => person.name === "Kim");
  const cards = service.get(kim.key).suggestions;
  const named = cards.find((entry) => entry.speakerId === "speaker_0");
  const unnamed = cards.find((entry) => entry.speakerId === "speaker_1");
  const first = await service.answer({ key: kim.key, suggestion: named, answer: "yes" });
  assert.deepEqual(first.openGroup, { noteId: 1, speakerId: "speaker_0", namedName: "Tomas" });
  const kimKey = `p:${first.profileId}`;
  const second = await service.answer({ key: kimKey, suggestion: unnamed, answer: "yes" });
  assert.equal(second.openGroup, undefined);
});

test("a tier-0 answer with someone else rejects the line, not the group", { skip }, async (t) => {
  const { service, tomasId, database } = await setup(t);
  const kim = service.list().find((person) => person.name === "Kim");
  const card = service.get(kim.key).suggestions.find((entry) => entry.speakerId === "speaker_0");
  const result = await service.answer({
    key: kim.key,
    suggestion: card,
    answer: { name: "Tomas", profileId: tomasId, email: "tomas@example.com" },
  });
  assert.equal(result.openGroup, undefined);
  assert.equal(result.profileId, tomasId);
  const rejections = database.voice.allRejections();
  assert.equal(rejections.length, 1);
  assert.equal(rejections[0].line_key, card.lineKey);
  assert.equal(rejections[0].speaker_id, null);
});

test("unverified clip yes verifies, person answer moves, not removes", { skip }, async (t) => {
  const { service, tomasId, database, recordingId, raw } = await setup(t);
  const range = (from, to) => ({
    noteId: 1,
    recordingId,
    startMs: T0 + from,
    endMs: T0 + to,
    origin: "speaker",
  });
  const kept = addClip(database, tomasId, mix(1), range(200, 3800)).id;
  const moved = addClip(database, tomasId, mix(1, 0.1), range(4200, 7800)).id;
  const removed = addClip(database, tomasId, mix(1, 0.2), range(10200, 13800)).id;
  const person = service.get(`p:${tomasId}`);
  assert.deepEqual(
    person.clips.map((clip) => clip.verified),
    [false, false, false]
  );
  const card = (clipId) =>
    service.get(`p:${tomasId}`).suggestions.find((entry) => entry.clipId === clipId);
  assert.equal(card(kept).kind, "clip");
  await service.answer({ key: person.key, suggestion: card(kept), answer: "yes" });
  assert.equal(database.voice.getClip(kept).verified, 1);
  const move = await service.answer({
    key: person.key,
    suggestion: card(moved),
    answer: { name: "Kim", email: "kim@example.com" },
  });
  const kimProfile = raw.prepare("SELECT * FROM speaker_profiles WHERE display_name = 'Kim'").get();
  assert.equal(kimProfile.email, "kim@example.com");
  assert.equal(move.profileId, kimProfile.id);
  assert.equal(database.voice.getClip(moved).profile_id, kimProfile.id);
  assert.equal(database.voice.getClip(moved).verified, 1);
  await service.answer({ key: person.key, suggestion: card(removed), answer: "not" });
  assert.equal(database.voice.getClip(removed), null);
  const after = service.get(`p:${tomasId}`);
  assert.deepEqual(
    after.clips.map((clip) => [clip.id, clip.verified]),
    [[kept, true]]
  );
  assert.ok(!after.suggestions.some((entry) => entry.kind === "clip"));
  assert.equal(database.voice.allReviews().length, 0);
});

test("a clip answer for a clip that is gone writes nothing", { skip }, async (t) => {
  const { service, tomasId, database, recordingId } = await setup(t);
  const clip = addClip(database, tomasId, mix(1), {
    noteId: 1,
    recordingId,
    startMs: T0 + 200,
    endMs: T0 + 3800,
    origin: "speaker",
  });
  const person = service.get(`p:${tomasId}`);
  const card = person.suggestions.find((entry) => entry.clipId === clip.id);
  database.voice.deleteClip(clip.id);
  await assert.rejects(
    service.answer({
      key: person.key,
      suggestion: card,
      answer: { name: "Kim", email: "kim@example.com" },
    }),
    { code: "clip_not_found" }
  );
  assert.equal(database.voice.allClips().length, 0);
});

test("moving a person's last clip forgets their voice", { skip }, async (t) => {
  const { service, tomasId, database, recordingId, raw } = await setup(t);
  const clip = addClip(database, tomasId, mix(1), {
    noteId: 1,
    recordingId,
    startMs: T0 + 200,
    endMs: T0 + 3800,
    origin: "speaker",
  });
  const person = service.get(`p:${tomasId}`);
  const card = person.suggestions.find((entry) => entry.clipId === clip.id);
  await service.answer({
    key: person.key,
    suggestion: card,
    answer: { name: "Kim", email: "kim@example.com" },
  });
  const tomas = raw.prepare("SELECT * FROM speaker_profiles WHERE id = ?").get(tomasId);
  assert.equal(tomas.embedding_version, 0);
});

test("answer on an edited line fails cleanly", { skip }, async (t) => {
  const fixture = await setup(t);
  const { service, tomasId, raw, transcriptOf } = fixture;
  const person = service.get(`p:${tomasId}`);
  const card = cardAt(person, 0.2);
  const edited = transcriptOf().map((segment) =>
    segment.timestamp === 0.2 ? { ...segment, text: "Yes I posted it" } : segment
  );
  raw.prepare("UPDATE notes SET transcript = ? WHERE id = 1").run(JSON.stringify(edited));
  const before = snapshot(fixture);
  for (const answer of ["yes", "not", { name: "Kim", email: "kim@example.com" }]) {
    await assert.rejects(service.answer({ key: person.key, suggestion: card, answer }), {
      code: "line_not_found",
    });
  }
  assert.deepEqual(snapshot(fixture), before);
  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM speaker_profiles").get().n, 1);
  assert.ok(
    !service.get(`p:${tomasId}`).suggestions.some((entry) => entry.lineKey === card.lineKey)
  );
});

test("undo restores the transcript line, clip, review and rejection", { skip }, async (t) => {
  const fixture = await setupVoices(t);
  const { service, ingvarId, database, voiceClips, changed } = fixture;
  const before = snapshot(fixture);
  const ingvar = service.get(`p:${ingvarId}`);
  const card = cardAt(ingvar, 0.2);
  const result = await service.answer({
    key: ingvar.key,
    suggestion: card,
    answer: card.alternative,
  });
  const file = database.voice.getClip(result.clipIds[0]).file_path;
  assert.notDeepEqual(snapshot(fixture), before);
  assert.deepEqual(service.undoAnswer(result.undoId), { success: true });
  assert.deepEqual(snapshot(fixture), before);
  assert.deepEqual(changed, [1, 1]);
  await voiceClips.whenIdle();
  assert.equal(fs.existsSync(file), false);
  assert.ok(cardAt(service.get(`p:${ingvarId}`), 0.2));
  assert.deepEqual(service.undoAnswer(result.undoId), {
    success: false,
    error: "undo_not_found",
  });
});

test("undo puts back the review an answer replaced", { skip }, async (t) => {
  const fixture = await setupVoices(t);
  const { service, tomasId, database, transcriptOf } = fixture;
  const person = service.get(`p:${tomasId}`);
  const card = cardAt(person, 10.2);
  service.recordReview({
    noteId: 1,
    line: transcriptOf()[2],
    answer: { name: "Kim", email: "kim@example.com" },
  });
  const before = snapshot(fixture);
  const result = await service.answer({ key: person.key, suggestion: card, answer: "not" });
  assert.equal(database.voice.allReviews().length, 1);
  assert.notDeepEqual(snapshot(fixture), before);
  assert.equal(service.undoAnswer(result.undoId).success, true);
  assert.deepEqual(snapshot(fixture), before);
});

test("undo reverts a clip move and can't bring back a removed clip", { skip }, async (t) => {
  const { service, tomasId, database, recordingId } = await setup(t);
  const range = (from, to) => ({
    noteId: 1,
    recordingId,
    startMs: T0 + from,
    endMs: T0 + to,
    origin: "speaker",
  });
  const moved = addClip(database, tomasId, mix(1), range(200, 3800)).id;
  const removed = addClip(database, tomasId, mix(1, 0.2), range(10200, 13800)).id;
  const card = (clipId) =>
    service.get(`p:${tomasId}`).suggestions.find((entry) => entry.clipId === clipId);
  const move = await service.answer({
    key: `p:${tomasId}`,
    suggestion: card(moved),
    answer: { name: "Kim", email: "kim@example.com" },
  });
  assert.deepEqual(service.undoAnswer(move.undoId), { success: true });
  const back = database.voice.getClip(moved);
  assert.equal(back.profile_id, tomasId);
  assert.equal(back.verified, null);
  const gone = await service.answer({
    key: `p:${tomasId}`,
    suggestion: card(removed),
    answer: "not",
  });
  assert.deepEqual(service.undoAnswer(gone.undoId), { success: false, error: "cannot_undo" });
});

test("Not P on an unverified clip can be undone", { skip }, async (t) => {
  const { service, tomasId, database, recordingId, voiceClips } = await setup(t);
  const filePath = path.join(voiceClips.clipsDir, `${tomasId}`, "kept.ogg");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "ogg");
  const clip = addClip(database, tomasId, mix(1), {
    noteId: 1,
    recordingId,
    startMs: T0 + 200,
    endMs: T0 + 3800,
    origin: "speaker",
    filePath,
  });
  const card = service.get(`p:${tomasId}`).suggestions.find((entry) => entry.clipId === clip.id);
  const gone = await service.answer({ key: `p:${tomasId}`, suggestion: card, answer: "not" });
  assert.equal(database.voice.getClip(clip.id), null);
  assert.equal(fs.existsSync(filePath), false);
  assert.deepEqual(service.undoAnswer(gone.undoId), { success: true });
  assert.deepEqual(database.voice.getClip(clip.id), clip);
  assert.equal(fs.readFileSync(filePath, "utf8"), "ogg");
  assert.deepEqual(heldFiles(voiceClips), []);
});

test("a yes on a clip that belongs to someone else is refused", { skip }, async (t) => {
  const { service, tomasId, database, recordingId, raw } = await setup(t);
  const kimId = addProfile(raw, "Kim", "kim@example.com", mix(0, 1));
  const clip = addClip(database, kimId, mix(0, 1), {
    noteId: 1,
    recordingId,
    startMs: T0 + 4200,
    endMs: T0 + 7800,
    origin: "speaker",
  });
  const card = service.get(`p:${kimId}`).suggestions.find((entry) => entry.clipId === clip.id);
  await assert.rejects(service.answer({ key: `p:${tomasId}`, suggestion: card, answer: "yes" }), {
    code: "clip_not_found",
  });
  assert.equal(database.voice.getClip(clip.id).verified, null);
  assert.equal(database.voice.getClip(clip.id).profile_id, kimId);
});

test("undo says it can't when a held clip won't go back", { skip }, async (t) => {
  const fixture = await answerOverTomasClip(t);
  const { service, result, voiceClips } = fixture;
  await voiceClips.whenIdle();
  voiceClips.restoreClip = () => false;
  const after = snapshot(fixture);
  assert.deepEqual(service.undoAnswer(result.undoId), { success: false, error: "cannot_undo" });
  assert.deepEqual(snapshot(fixture).transcript, after.transcript);
});

test("a clip whose file couldn't be written tells People to reload", { skip }, async (t) => {
  for (const written of [
    () => Promise.resolve(false),
    () => Promise.reject(new Error("disk full")),
  ]) {
    const fixture = await setupVoices(t);
    const { service, ingvarId, voiceClips, peopleChanged } = fixture;
    const confirm = voiceClips.confirmWithEmbedding.bind(voiceClips);
    voiceClips.confirmWithEmbedding = (request) => ({ ...confirm(request), written: written() });
    const card = cardAt(service.get(`p:${ingvarId}`), 0.2);
    await service.answer({ key: `p:${ingvarId}`, suggestion: card, answer: "yes" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(peopleChanged.length, 1);
  }
});

test("recent answers' groups are passed to the queue", { skip }, async (t) => {
  const { service } = await setup(t);
  const kim = service.list().find((person) => person.name === "Kim");
  const plain = service.get(kim.key).suggestions.map((entry) => entry.speakerId);
  assert.deepEqual(plain, ["speaker_0", "speaker_1"]);
  const seeded = service
    .get(kim.key, { recentGroupKeys: ["1|speaker_0", "1|speaker_0"] })
    .suggestions.map((entry) => entry.speakerId);
  assert.deepEqual(seeded, ["speaker_1", "speaker_0"]);
});

test("the context is refreshed once until something changes", { skip }, async (t) => {
  const fixture = await setupVoices(t);
  const { service, ingvarId, database } = fixture;
  let builds = 0;
  let fetched = 0;
  const voiceStates = database.voice.voiceStates.bind(database.voice);
  database.voice.voiceStates = (version) => {
    builds += 1;
    return voiceStates(version);
  };
  const embeddings = database.voice.lineVoiceprintEmbeddings.bind(database.voice);
  database.voice.lineVoiceprintEmbeddings = (rowids) => {
    fetched += rowids.length;
    return embeddings(rowids);
  };
  service.get(`p:${ingvarId}`);
  service.get(`p:${ingvarId}`);
  service.list();
  assert.equal(builds, 1);
  assert.equal(fetched, 2);
  service.invalidate();
  service.get(`p:${ingvarId}`);
  assert.equal(builds, 2);
  assert.equal(fetched, 2);
  assert.equal(cardAt(service.get(`p:${ingvarId}`), 14.2), undefined);
  addVoiceprint(fixture, 14.2, mix(0, 1, 0.1));
  assert.ok(cardAt(service.get(`p:${ingvarId}`), 14.2));
  assert.equal(builds, 3);
  assert.equal(fetched, 3);
});

test("the async reads give what the synchronous ones do", { skip }, async (t) => {
  const fixture = await setupVoices(t);
  const { service, ingvarId, database, voiceClips } = fixture;
  const fresh = new PeopleService({
    database,
    recordings: service.recordings,
    voiceClips,
    isNoteRecording: service.isNoteRecording,
  });
  assert.equal(await service.ready(), true);
  assert.equal(service._builder.matrix.isWarm(), true);
  assert.deepEqual(await service.listWhenReady(), fresh.list());
  assert.deepEqual(await service.getWhenReady(`p:${ingvarId}`), fresh.get(`p:${ingvarId}`));
  assert.equal(await service.getWhenReady("p:nobody"), null);
  assert.deepEqual(await service.lineHintsWhenReady(1), fresh.lineHints(1));
  sameAsFresh(fixture);
});

test("a read sees every change made before it was asked", { skip }, async (t) => {
  const fixture = await setupVoices(t);
  const { service, ingvarId, database } = fixture;
  let builds = 0;
  const voiceStates = database.voice.voiceStates.bind(database.voice);
  database.voice.voiceStates = (version) => {
    builds += 1;
    if (builds === 1) {
      addVoiceprint(fixture, 14.2, mix(0, 1, 0.1));
      service.invalidate();
    }
    return voiceStates(version);
  };
  assert.equal(cardAt(await service.getWhenReady(`p:${ingvarId}`), 14.2), undefined);
  assert.equal(builds, 1);
  assert.ok(cardAt(await service.getWhenReady(`p:${ingvarId}`), 14.2));
  assert.equal(builds, 2);
  await service.getWhenReady(`p:${ingvarId}`);
  assert.equal(builds, 2);
  sameAsFresh(fixture);
});

test("stop() ends a read that is still running and every later one", { skip }, async (t) => {
  const fixture = await setupVoices(t);
  const { service, database, ingvarId } = fixture;
  const voiceStates = database.voice.voiceStates.bind(database.voice);
  database.voice.voiceStates = (version) => {
    service.stop();
    return voiceStates(version);
  };
  await assert.rejects(service.getWhenReady(`p:${ingvarId}`), { code: "stopped" });
  assert.equal(service._cache, null);
  assert.equal(await service.ready(), false);
  await assert.rejects(service.listWhenReady(), { code: "stopped" });
  await assert.rejects(service.lineHintsWhenReady(1), { code: "stopped" });
});

function sameAsFresh(fixture) {
  const { service, database, voiceClips } = fixture;
  const fresh = new PeopleService({
    database,
    recordings: service.recordings,
    voiceClips,
    isNoteRecording: service.isNoteRecording,
  });
  assert.deepEqual(service.list(), fresh.list());
  for (const person of fresh.list()) {
    assert.deepEqual(service.get(person.key), fresh.get(person.key));
    assert.equal(
      service.get(person.key).suggestionCount,
      service.get(person.key).suggestions.filter((card) => card.useful).length
    );
  }
}

test("answers keep the incremental context equal to a fresh build", { skip }, async (t) => {
  const fixture = await setupVoices(t);
  const { service, tomasId, ingvarId, voiceClips } = fixture;
  sameAsFresh(fixture);
  const tomas = service.get(`p:${tomasId}`);
  await service.answer({ key: tomas.key, suggestion: cardAt(tomas, 10.2), answer: "yes" });
  await voiceClips.whenIdle();
  sameAsFresh(fixture);
  const ingvar = service.get(`p:${ingvarId}`);
  const card = cardAt(ingvar, 0.2);
  const answered = await service.answer({ key: ingvar.key, suggestion: card, answer: "not" });
  sameAsFresh(fixture);
  service.undoAnswer(answered.undoId);
  sameAsFresh(fixture);
  addVoiceprint(fixture, 14.2, mix(0, 1, 0.1));
  sameAsFresh(fixture);
});

test("a note that is still recording can't be changed from People", { skip }, async (t) => {
  const { service, tomasId, setRecording } = await setup(t);
  const person = service.get(`p:${tomasId}`);
  setRecording(1);
  await assert.rejects(
    service.answer({ key: person.key, suggestion: person.suggestions[0], answer: "yes" }),
    { code: "recording" }
  );
});

test("a line plays from the kept recording", { skip }, async (t) => {
  const { service, transcriptOf } = await setup(t);
  const [first, second] = transcriptOf();
  const audio = await service.lineAudio(1, { ...first, end: first.endTimestamp }, second);
  assert.equal(audio.mimeType, "audio/wav");
  assert.ok(audio.durationMs > 3500 && audio.durationMs < 4200);
  assert.ok(audio.data.length > 44);
  assert.equal(await service.lineAudio(2, first), null);
});

test("deleting a person removes their clips and unlinks their meetings", { skip }, async (t) => {
  const { service, tomasId, raw, voiceClips } = await setup(t);
  const person = service.get(`p:${tomasId}`);
  await service.answer({ key: person.key, suggestion: person.suggestions[0], answer: "yes" });
  const [clip] = service.get(`p:${tomasId}`).clips;
  const file = voiceClips.voice.getClip(clip.id).file_path;
  assert.ok(fs.existsSync(file));
  assert.equal(service.deletePerson(person.key).success, true);
  assert.ok(!fs.existsSync(file));
  assert.equal(
    raw.prepare("SELECT profile_id FROM speaker_mappings WHERE speaker_id = 'speaker_0'").get()
      .profile_id,
    null
  );
  assert.ok(!service.list().some((entry) => entry.profileId === tomasId));
});

test("the recording info says when the recording is deleted", { skip }, async (t) => {
  const { service } = await setup(t);
  const info = service.recordingInfo(1);
  assert.equal(info.retentionDays, 30);
  assert.equal(info.recordings.length, 1);
  assert.equal(info.recordings[0].expiresAt, T0 + 30 * 24 * 60 * 60 * 1000);
});

test("recordReview uses the voice guess, not the renderer's label", { skip }, async (t) => {
  const { service, tomasId, ingvarId, transcriptOf, raw } = await setupVoices(t);
  const [first, second] = transcriptOf();
  service.recordReview({
    noteId: 1,
    line: first,
    appProfileId: tomasId,
    appLabel: "Tomas",
    appConfidence: 0.9,
    answer: { name: "Ingvar", profileId: ingvarId },
  });
  const review = raw.prepare("SELECT * FROM voice_reviews WHERE line_key = ?").get(lineKey(first));
  assert.equal(review.app_profile_id, ingvarId);
  assert.equal(review.app_label, "Ingvar");
  assert.ok(review.app_confidence > 0.9);
  assert.equal(service.get(`p:${ingvarId}`).review.right, 1);
  assert.equal(service.get(`p:${tomasId}`).review.lines, 0);
  service.recordReview({
    noteId: 1,
    line: second,
    appProfileId: tomasId,
    appLabel: "Tomas",
    answer: { name: "Kim", email: "kim@example.com" },
  });
  const unscored = raw
    .prepare("SELECT * FROM voice_reviews WHERE line_key = ?")
    .get(lineKey(second));
  assert.equal(unscored, undefined);
  assert.equal(service.get(`p:${tomasId}`).review.lines, 0);
});

test(
  "a transcript review on a line with no voiceprint leaves the person's score alone",
  { skip },
  async (t) => {
    const { service, tomasId, transcriptOf, raw } = await setupVoices(t);
    const before = service.get(`p:${tomasId}`).review;
    const result = service.recordReview({
      noteId: 1,
      line: transcriptOf()[1],
      answer: { name: "Tomas", profileId: tomasId },
    });
    assert.equal(result.success, true);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM voice_reviews").get().n, 0);
    assert.deepEqual(service.get(`p:${tomasId}`).review, before);
  }
);

test("two yes answers on the same card make one clip", { skip }, async (t) => {
  const { service, ingvarId, database, voiceClips } = await setupVoices(t);
  const card = cardAt(service.get(`p:${ingvarId}`), 0.2);
  const first = await service.answer({ key: `p:${ingvarId}`, suggestion: card, answer: "yes" });
  const second = await service.answer({ key: `p:${ingvarId}`, suggestion: card, answer: "yes" });
  assert.deepEqual(second.clipIds, first.clipIds);
  const onLine = database.voice
    .allClips()
    .filter((clip) => clip.note_id === 1 && clip.start_ms === T0 + 200);
  assert.equal(onLine.length, 1);
  assert.equal(database.voice.allReviews().length, 1);
  assert.equal(service.undoAnswer(second.undoId).success, true);
  assert.ok(database.voice.getClip(first.clipIds[0]));
  await voiceClips.whenIdle();
});

const heldFiles = (voiceClips) =>
  fs.existsSync(voiceClips.heldDir) ? fs.readdirSync(voiceClips.heldDir) : [];

async function answerOverTomasClip(t, { withoutVoiceprint = false } = {}) {
  const fixture = await setupVoices(t);
  const { service, ingvarId, tomasId, voiceClips, transcriptOf } = fixture;
  const card = cardAt(service.get(`p:${ingvarId}`), 0.2);
  const first = transcriptOf()[0];
  const tomas = await voiceClips.confirm({
    noteId: 1,
    person: { displayName: "Tomas", profileId: tomasId },
    scope: "line",
    lines: [{ ...first, end: first.endTimestamp }],
  });
  const tomasClip = fixture.database.voice.getClip(tomas.clipIds[0]);
  if (withoutVoiceprint) fixture.raw.prepare("DELETE FROM line_voiceprints").run();
  const before = snapshot(fixture);
  const result = await service.answer({ key: `p:${ingvarId}`, suggestion: card, answer: "yes" });
  return { ...fixture, tomasClip, before, result };
}

test(
  "a fast-path yes over someone else's clip removes it, and undo restores it",
  { skip },
  async (t) => {
    const fixture = await answerOverTomasClip(t);
    const { service, database, tomasClip, before, result, voiceClips } = fixture;
    assert.equal(database.voice.getClip(tomasClip.id), null);
    assert.equal(database.voice.getClip(result.clipIds[0]).profile_id, fixture.ingvarId);
    await voiceClips.whenIdle();
    assert.deepEqual(service.undoAnswer(result.undoId), { success: true });
    assert.deepEqual(database.voice.getClip(tomasClip.id), tomasClip);
    assert.ok(fs.existsSync(tomasClip.file_path));
    assert.deepEqual(snapshot(fixture), before);
  }
);

test("a yes cut from the recording over someone else's clip undoes too", { skip }, async (t) => {
  const fixture = await answerOverTomasClip(t, { withoutVoiceprint: true });
  const { service, database, tomasClip, before, result, voiceClips } = fixture;
  assert.equal(database.voice.getClip(tomasClip.id), null);
  assert.equal(fs.existsSync(tomasClip.file_path), false);
  assert.equal(heldFiles(voiceClips).length, 1);
  assert.deepEqual(service.undoAnswer(result.undoId), { success: true });
  assert.deepEqual(database.voice.getClip(tomasClip.id), tomasClip);
  assert.ok(fs.existsSync(tomasClip.file_path));
  assert.deepEqual(heldFiles(voiceClips), []);
  assert.deepEqual(snapshot(fixture), before);
});

test("a held clip file goes when its undo record leaves the log", { skip }, async (t) => {
  const fixture = await answerOverTomasClip(t);
  const { service, tomasId, result, voiceClips } = fixture;
  await voiceClips.whenIdle();
  assert.equal(heldFiles(voiceClips).length, 1);
  const card = cardAt(service.get(`p:${tomasId}`), 10.2);
  for (let count = 0; count < 20; count += 1) {
    await service.answer({ key: `p:${tomasId}`, suggestion: card, answer: "not" });
  }
  assert.deepEqual(heldFiles(voiceClips), []);
  assert.deepEqual(service.undoAnswer(result.undoId), {
    success: false,
    error: "undo_not_found",
  });
});

test("an answer still lands when an old held file can't be released", { skip }, async (t) => {
  const fixture = await answerOverTomasClip(t);
  const { service, tomasId, voiceClips } = fixture;
  await voiceClips.whenIdle();
  voiceClips.releaseHeld = () => {
    throw new Error("EBUSY");
  };
  const card = cardAt(service.get(`p:${tomasId}`), 10.2);
  for (let count = 0; count < 20; count += 1) {
    const result = await service.answer({ key: `p:${tomasId}`, suggestion: card, answer: "not" });
    assert.equal(typeof result.undoId, "string");
  }
});

test("undo can't bring back a dropped clip whose file is gone", { skip }, async (t) => {
  const fixture = await answerOverTomasClip(t);
  const { service, database, tomasClip, result, voiceClips } = fixture;
  await voiceClips.whenIdle();
  for (const name of heldFiles(voiceClips)) fs.rmSync(path.join(voiceClips.heldDir, name));
  const after = snapshot(fixture);
  assert.deepEqual(service.undoAnswer(result.undoId), { success: false, error: "cannot_undo" });
  assert.deepEqual(snapshot(fixture), after);
  assert.equal(database.voice.getClip(tomasClip.id), null);
});

async function setupGroup(t) {
  const fixture = await setup(t);
  addClip(fixture.database, fixture.tomasId, mix(1));
  const ingvarId = addProfile(fixture.raw, "Ingvar", "ingvar@example.com", mix(0, 1));
  addClip(fixture.database, ingvarId, mix(0, 1));
  const entry = (timestamp, endTimestamp, text) => ({
    source: "system",
    timestamp,
    endTimestamp,
    speaker: "speaker_0",
    text,
    recordingId: fixture.recordingId,
  });
  const groupLines = Array.from({ length: 10 }, (_, index) => {
    const timestamp = Math.round((0.2 + index * 1.6) * 10) / 10;
    return entry(timestamp, timestamp + 1.55, `Line ${index + 1} is about the quarterly plan`);
  });
  fixture.raw
    .prepare("UPDATE notes SET transcript = ? WHERE id = 1")
    .run(JSON.stringify([...groupLines, entry(16.2, 17.8, "Then we can decide on Friday")]));
  for (const line of groupLines) addVoiceprint(fixture, line.timestamp, mix(0.1, 1));
  addVoiceprint(fixture, 16.2, mix(1, 0.1));
  return {
    ...fixture,
    ingvarId,
    ingvarKey: `p:${ingvarId}`,
    groupTimes: groupLines.map((line) => line.timestamp),
  };
}

async function answerYes(service, key, timestamps) {
  for (const timestamp of timestamps) {
    const card = cardAt(service.get(key), timestamp);
    assert.equal(card?.tier, 1);
    await service.answer({ key, suggestion: card, answer: "yes" });
  }
}

const bucketFor = (group, profileId) =>
  group.buckets.find((bucket) => bucket.voice?.profileId === profileId);

test("moveLines is refused before canMove", { skip }, async (t) => {
  const fixture = await setupGroup(t);
  const { service, ingvarId, ingvarKey, tomasId, groupTimes, transcriptOf, voiceClips } = fixture;
  const mismatch = {
    noteId: 1,
    noteTitle: "Weekly",
    namedName: "Tomas",
    soundsLike: { name: "Ingvar", profileId: ingvarId },
    count: 10,
    canMove: false,
    moveCount: 10,
  };
  assert.deepEqual(service.get(ingvarKey).groupMismatches, [mismatch]);
  assert.deepEqual(service.get(`p:${tomasId}`).groupMismatches, [mismatch]);
  const inQueue = (bucket) =>
    service.get(ingvarKey).suggestions.filter((card) => bucket.lineKeys.includes(card.lineKey))
      .length;
  const fresh = bucketFor(service.groupVoices(1, "Tomas"), ingvarId);
  assert.equal(fresh.reviewKey, ingvarKey);
  assert.equal(fresh.reviewable, inQueue(fresh));
  assert.ok(fresh.reviewable > 0 && fresh.reviewable < fresh.lineKeys.length);
  await answerYes(service, ingvarKey, groupTimes.slice(0, 2));
  const early = bucketFor(service.groupVoices(1, "Tomas"), ingvarId);
  assert.deepEqual([early.yes, early.no, early.canMove, early.lineKeys.length], [2, 0, false, 8]);
  assert.deepEqual([early.reviewKey, early.reviewable], [ingvarKey, inQueue(early)]);
  const to = { profileId: ingvarId, name: "Ingvar" };
  await voiceClips.whenIdle();
  const beforeYes = snapshot(fixture);
  assert.throws(() => service.moveLines({ noteId: 1, lineKeys: early.lineKeys, to }), {
    code: "move_not_allowed",
  });
  assert.deepEqual(snapshot(fixture), beforeYes);

  await answerYes(service, ingvarKey, groupTimes.slice(2, 3));
  await voiceClips.whenIdle();
  const ready = bucketFor(service.groupVoices(1, "Tomas"), ingvarId);
  assert.equal(ready.canMove, true);
  const tomasLine = lineKey(transcriptOf().find((entry) => entry.timestamp === 16.2));
  const before = snapshot(fixture);
  assert.throws(
    () => service.moveLines({ noteId: 1, lineKeys: [...ready.lineKeys, tomasLine], to }),
    { code: "move_not_allowed" }
  );
  assert.throws(
    () =>
      service.moveLines({
        noteId: 1,
        lineKeys: ready.lineKeys,
        to: { profileId: tomasId, name: "Tomas" },
      }),
    { code: "move_not_allowed" }
  );
  assert.throws(
    () => service.moveLines({ noteId: 1, lineKeys: [...ready.lineKeys, "system|99|gone"], to }),
    { code: "line_not_found" }
  );
  assert.deepEqual(snapshot(fixture), before);

  fixture.setRecording(1);
  assert.throws(() => service.groupVoices(1, "Tomas"), { code: "recording" });
  assert.throws(() => service.moveLines({ noteId: 1, lineKeys: ready.lineKeys, to }), {
    code: "recording",
  });
  assert.deepEqual(service.lineHints(1), []);
});

test("a 'someone else' answer after 3 yes keeps the group from moving", { skip }, async (t) => {
  const fixture = await setupGroup(t);
  const { service, ingvarId, ingvarKey, tomasId, groupTimes } = fixture;
  addVoiceprint(fixture, groupTimes[3], mix(0.8, 1));
  await answerYes(service, ingvarKey, groupTimes.slice(0, 3));
  assert.equal(bucketFor(service.groupVoices(1, "Tomas"), ingvarId).canMove, true);
  const card = cardAt(service.get(ingvarKey), groupTimes[3]);
  assert.equal(card.tier, 1);
  await service.answer({
    key: ingvarKey,
    suggestion: card,
    answer: { profileId: tomasId, name: "Tomas" },
  });
  const bucket = bucketFor(service.groupVoices(1, "Tomas"), ingvarId);
  assert.deepEqual([bucket.yes, bucket.no, bucket.canMove], [3, 1, false]);
});

test("moveLines names the lines but leaves them unheard and cuts no clips", { skip }, async (t) => {
  const fixture = await setupGroup(t);
  const { service, database, ingvarId, ingvarKey, groupTimes, transcriptOf, voiceClips } = fixture;
  await answerYes(service, ingvarKey, groupTimes.slice(0, 3));
  await voiceClips.whenIdle();
  const bucket = bucketFor(service.groupVoices(1, "Tomas"), ingvarId);
  assert.equal(bucket.lineKeys.length, 7);
  assert.deepEqual(
    service.lineHints(1).map((hint) => [hint.lineKey, hint.name, hint.profileId]),
    bucket.lineKeys.map((key) => [key, "Ingvar", ingvarId])
  );
  const before = snapshot(fixture);
  const totalBefore = service.groupVoices(1, "Tomas").total;
  fixture.changed.length = 0;

  const result = service.moveLines({
    noteId: 1,
    lineKeys: bucket.lineKeys,
    to: { profileId: ingvarId, name: "Ingvar" },
  });
  assert.equal(typeof result.undoId, "string");
  assert.deepEqual({ ...result, undoId: null }, { success: true, moved: 7, undoId: null });
  await voiceClips.whenIdle();

  const after = snapshot(fixture);
  assert.deepEqual(after.clips, before.clips);
  assert.deepEqual(after.reviews, before.reviews);
  assert.deepEqual(after.rejections, before.rejections);
  assert.deepEqual(fixture.changed, [1]);
  const reviewed = database.voice.reviewedLineKeys(1);
  const moved = transcriptOf().filter((entry) => bucket.lineKeys.includes(lineKey(entry)));
  assert.equal(moved.length, 7);
  for (const entry of moved) {
    assert.equal(entry.speakerName, "Ingvar");
    assert.equal(entry.speakerLocked, true);
    assert.equal(entry.speakerReviewed, undefined);
    assert.equal(isHeard(entry, { reviewed, hasLineClip: () => false }), false);
  }

  const ingvarGroup = service.groupVoices(1, "Ingvar");
  assert.deepEqual([ingvarGroup.total, ingvarGroup.heard], [10, 3]);
  assert.deepEqual(bucketFor(ingvarGroup, ingvarId).lineKeys, bucket.lineKeys);
  assert.equal(service.groupVoices(1, "Tomas").total, 1);
  assert.deepEqual(service.lineHints(1), []);
  assert.deepEqual(service.get(ingvarKey).groupMismatches, []);
  assert.deepEqual(service.get(`p:${fixture.tomasId}`).groupMismatches, []);

  fixture.changed.length = 0;
  assert.deepEqual(service.undoAnswer(result.undoId), { success: true });
  assert.deepEqual(fixture.changed, [1]);
  const restored = transcriptOf().filter((entry) => bucket.lineKeys.includes(lineKey(entry)));
  assert.deepEqual(
    restored,
    before.transcript.filter((entry) => bucket.lineKeys.includes(lineKey(entry)))
  );
  assert.equal(service.groupVoices(1, "Tomas").total, totalBefore);
  assert.deepEqual(bucketFor(service.groupVoices(1, "Tomas"), ingvarId).lineKeys, bucket.lineKeys);
  assert.deepEqual(service.undoAnswer(result.undoId), { success: false, error: "undo_not_found" });
});

test(
  "a not-sure bucket is reviewed as the named person, counting only lines in their queue",
  { skip },
  async (t) => {
    const fixture = await setupGroup(t);
    const { service, tomasId, groupTimes } = fixture;
    for (const timestamp of groupTimes.slice(0, 4)) addVoiceprint(fixture, timestamp, mix(1, 1));
    const group = service.groupVoices(1, "Tomas");
    const unsure = group.buckets.find((bucket) => bucket.voice == null);
    assert.ok(unsure);
    const inQueue = service
      .get(`p:${tomasId}`)
      .suggestions.filter((card) => unsure.lineKeys.includes(card.lineKey)).length;
    assert.deepEqual([unsure.reviewKey, unsure.reviewable], [`p:${tomasId}`, inQueue]);
    assert.ok(unsure.samples.length > 0);
    for (const sample of unsure.samples) {
      assert.deepEqual(Object.keys(sample).sort(), ["lineKey", "recordingId"]);
      assert.equal(sample.recordingId, fixture.recordingId);
      assert.ok(unsure.lineKeys.includes(sample.lineKey));
    }
  }
);

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { installElectronStub } = require("./harness/electronStub.js");
installElectronStub();
const DatabaseManager = require("../../src/helpers/database.js");
const { EMBEDDING_DIM, EMBEDDING_VERSION } = require("../../src/constants/speakerDetection.json");
const { VoiceClipService } = require("../../src/helpers/voiceClips.js");
const { PeopleService } = require("../../src/helpers/peopleService.js");
const { lineKey } = require("../../src/helpers/peopleDirectory.js");
const { createSpeakerSqlite } = require("./harness/sqliteAdapter.js");

const NOTES = 300;
const LINES_PER_NOTE = 100;
const PEOPLE = 20;
const CLIPS_PER_PERSON = 20;
const SPEAKERS_PER_NOTE = 4;
const LINE_SECONDS = 6;
const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
const WORDS = "we should decide the plan for next week and share it with the team today".split(" ");

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const toBuffer = (vector) => Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);

function near(center, next, spread) {
  const vector = new Float32Array(EMBEDDING_DIM);
  let norm = 0;
  for (let i = 0; i < EMBEDDING_DIM; i++) {
    vector[i] = center[i] + (next() * 2 - 1) * spread;
    norm += vector[i] * vector[i];
  }
  norm = Math.sqrt(norm);
  for (let i = 0; i < EMBEDDING_DIM; i++) vector[i] /= norm;
  return vector;
}

function buildLibrary(t) {
  const next = random(42);
  const { raw, db } = createSpeakerSqlite(t);
  const database = Object.create(DatabaseManager.prototype);
  database.db = db;
  database.getNote = (id) => raw.prepare("SELECT * FROM notes WHERE id = ?").get(id) ?? null;
  database.updateNote = (id, updates) => {
    raw.prepare("UPDATE notes SET transcript = ? WHERE id = ?").run(updates.transcript, id);
    return { success: true, note: database.getNote(id) };
  };
  void database.voice;
  const centers = Array.from({ length: PEOPLE }, () =>
    near(new Float32Array(EMBEDDING_DIM), next, 1)
  );
  const manifests = new Map();
  raw.exec("BEGIN");
  const profileIds = centers.map((center, index) =>
    Number(
      raw
        .prepare(
          "INSERT INTO speaker_profiles (display_name, email, embedding, embedding_version) VALUES (?, ?, ?, ?)"
        )
        .run(`Person ${index}`, `person${index}@example.com`, toBuffer(center), EMBEDDING_VERSION)
        .lastInsertRowid
    )
  );
  const addClip = raw.prepare(
    "INSERT INTO voice_clips (profile_id, note_id, recording_id, source, start_ms, end_ms, text, file_path, embedding, embedding_version, origin, verified) VALUES (?, 0, 'elsewhere', 'system', 0, 3000, 'clip', '/nowhere.ogg', ?, ?, 'line', 1)"
  );
  centers.forEach((center, index) => {
    for (let c = 0; c < CLIPS_PER_PERSON; c++) {
      addClip.run(profileIds[index], toBuffer(near(center, next, 0.06)), EMBEDDING_VERSION);
    }
  });
  const addNote = raw.prepare(
    "INSERT INTO notes (id, title, transcript, participants, created_at) VALUES (?, ?, ?, ?, ?)"
  );
  const addMapping = raw.prepare(
    "INSERT INTO speaker_mappings (note_id, speaker_id, profile_id, display_name) VALUES (?, ?, ?, ?)"
  );
  const addVoiceprint = raw.prepare(
    "INSERT INTO line_voiceprints (note_id, recording_id, line_key, source, start_ms, end_ms, words, speech_ms, embedding, embedding_version) VALUES (?, ?, ?, 'system', ?, ?, ?, ?, ?, ?)"
  );
  for (let noteId = 1; noteId <= NOTES; noteId++) {
    const recordingId = `rec${noteId}`;
    const startMs = T0 + noteId * 86400000;
    const attendees = new Set();
    while (attendees.size < SPEAKERS_PER_NOTE) attendees.add(Math.floor(next() * PEOPLE));
    const cast = [...attendees];
    const transcript = [];
    const lineRanges = {};
    for (let i = 0; i < LINES_PER_NOTE; i++) {
      const speaker = Math.floor(next() * SPEAKERS_PER_NOTE);
      const timestamp = i * LINE_SECONDS;
      const count = next() < 0.15 ? 1 : 6 + Math.floor(next() * 8);
      const text =
        count === 1
          ? "yeah"
          : Array.from({ length: count }, () => WORDS[Math.floor(next() * WORDS.length)]).join(" ");
      transcript.push({
        source: "system",
        speaker: `speaker_${speaker}`,
        timestamp,
        text,
        recordingId,
      });
      lineRanges[`system|${timestamp.toFixed(2)}`] = timestamp + LINE_SECONDS - 0.5;
    }
    addNote.run(
      noteId,
      `Meeting ${noteId}`,
      JSON.stringify(transcript),
      JSON.stringify(
        cast.map((index) => ({
          email: `person${index}@example.com`,
          displayName: `Person ${index}`,
        }))
      ),
      new Date(startMs).toISOString().replace("T", " ").slice(0, 19)
    );
    cast.forEach((person, speaker) =>
      addMapping.run(noteId, `speaker_${speaker}`, profileIds[person], `Person ${person}`)
    );
    for (const seg of transcript) {
      const speaker = Number(seg.speaker.split("_")[1]);
      const actual = next() < 0.1 ? Math.floor(next() * PEOPLE) : cast[speaker];
      const words = seg.text.split(" ").length;
      addVoiceprint.run(
        noteId,
        recordingId,
        lineKey(seg),
        startMs + seg.timestamp * 1000,
        startMs + (seg.timestamp + LINE_SECONDS - 0.5) * 1000,
        words,
        (LINE_SECONDS - 0.5) * 1000,
        toBuffer(near(centers[actual], next, 0.12)),
        EMBEDDING_VERSION
      );
    }
    manifests.set(noteId, {
      id: recordingId,
      noteId,
      status: "ready",
      createdAt: startMs,
      startMs,
      lineRanges,
      tracks: {
        system: {
          firstSampleAt: startMs,
          gaps: [],
          durationMs: LINES_PER_NOTE * LINE_SECONDS * 1000,
        },
      },
    });
  }
  raw.exec("COMMIT");
  const recordings = {
    listAll: () => [...manifests.values()],
    listForNote: (noteId) => (manifests.has(noteId) ? [manifests.get(noteId)] : []),
    getManifest: (noteId, recordingId) =>
      manifests.get(noteId)?.id === recordingId ? manifests.get(noteId) : null,
    expiresAt: () => null,
    writeClip: async () => true,
    readRange: async () => null,
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ow-people-perf-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const voiceClips = new VoiceClipService({
    database,
    recordings,
    embedder: { extractEmbeddingFromSamples: async () => null },
    clipsDir: path.join(root, "clips"),
  });
  const service = new PeopleService({ database, recordings, voiceClips });
  t.after(() => service.stop());
  return { service, voiceClips, profileIds, raw };
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const round = (value) => Math.round(value);

function cpuMs() {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

function watchEventLoop() {
  let last = cpuMs();
  let longest = 0;
  let running = true;
  const tick = () => {
    const now = cpuMs();
    longest = Math.max(longest, now - last);
    last = now;
    if (running) setImmediate(tick);
  };
  setImmediate(tick);
  return () => {
    running = false;
    return Math.max(longest, cpuMs() - last);
  };
}

const filledCells = (matrix) =>
  [...matrix.columns.values()].reduce(
    (sum, column) => sum + column.filled.reduce((count, cell) => count + cell, 0),
    0
  );

test("the first line hints, list and get never hold the event loop for 50 ms", async (t) => {
  const { service, profileIds } = buildLibrary(t);
  const stopWatching = watchEventLoop();
  const started = performance.now();
  const hints = await service.lineHintsWhenReady(5);
  const matrix = service._builder.matrix;
  const hintsAt = performance.now() - started;
  assert.ok(filledCells(matrix) <= LINES_PER_NOTE * matrix.columns.size);
  const person = await service.getWhenReady(`p:${profileIds[3]}`);
  const people = await service.listWhenReady();
  const warmAt = performance.now() - started;
  const longest = stopWatching();
  assert.ok(hints.length > 0);
  assert.ok(people.length >= PEOPLE);
  assert.ok(person.suggestions.length > 0);
  assert.equal(filledCells(matrix), NOTES * LINES_PER_NOTE * matrix.columns.size);
  t.diagnostic(
    `line hints after ${round(hintsAt)} ms, list and get after ${round(warmAt)} ms; longest blocking slice ${round(longest)} ms of CPU`
  );
  assert.ok(longest < 50, `longest blocking slice ${longest} ms`);
});

test("one answer's rescore on a 30k-line library stays under 200 ms", async (t) => {
  const { service, voiceClips, profileIds } = buildLibrary(t);
  const key = `p:${profileIds[3]}`;
  let person = await service.getWhenReady(key);
  await service.listWhenReady();
  const stopWatching = watchEventLoop();
  const incremental = [];
  const lists = [];
  for (let round = 0; round < 7; round++) {
    const card = person.suggestions.find((entry) => entry.kind === "line");
    assert.ok(card, "the queue offers a line");
    let started = performance.now();
    await service.answer({ key, suggestion: card, answer: round % 3 === 2 ? "not" : "yes" });
    person = await service.getWhenReady(key);
    incremental.push(performance.now() - started);
    started = performance.now();
    await service.listWhenReady();
    lists.push(performance.now() - started);
    await voiceClips.whenIdle();
  }
  const longest = stopWatching();
  t.diagnostic(
    `answer → get ${incremental.map(round).join(", ")} ms (median ${round(
      median(incremental)
    )}); list after answer ${lists.map(round).join(", ")} ms; longest blocking slice ${round(longest)} ms of CPU`
  );
  assert.ok(median(incremental) < 200, `median answer → get ${median(incremental)} ms`);
});

function writeEvery(ms, write) {
  const timer = setInterval(write, ms);
  return () => clearInterval(timer);
}

async function timed(read) {
  const started = performance.now();
  await read();
  return performance.now() - started;
}

for (const kind of ["unrelated rows", "line voiceprints"]) {
  test(`reads resolve while ${kind} are written every 50 ms`, { timeout: 30000 }, async (t) => {
    const { service, profileIds, raw } = buildLibrary(t);
    let write;
    if (kind === "unrelated rows") {
      raw.exec("CREATE TABLE unrelated (x INTEGER)");
      const insert = raw.prepare("INSERT INTO unrelated (x) VALUES (1)");
      write = () => insert.run();
    } else {
      const insert = raw.prepare(
        "INSERT INTO line_voiceprints (note_id, recording_id, line_key, source, start_ms, end_ms, words, speech_ms, embedding, embedding_version) VALUES (1, 'rec1', ?, 'system', 0, 1000, 6, 3000, ?, ?)"
      );
      const embedding = toBuffer(near(new Float32Array(EMBEDDING_DIM), random(7), 1));
      let rows = 0;
      write = () => {
        for (let i = 0; i < 4; i++) insert.run(`extra-${rows++}`, embedding, EMBEDDING_VERSION);
        if (rows % 80 === 0) service.invalidate();
      };
    }
    const stopWriting = writeEvery(50, write);
    const stopWatching = watchEventLoop();
    const key = `p:${profileIds[3]}`;
    const cold = await timed(() => service.getWhenReady(key));
    const warm = [];
    for (let i = 0; i < 4; i++) {
      warm.push(await timed(() => service.getWhenReady(key)));
      warm.push(await timed(() => service.listWhenReady()));
      warm.push(await timed(() => service.lineHintsWhenReady(5)));
    }
    stopWriting();
    const longest = stopWatching();
    t.diagnostic(
      `cold get ${round(cold)} ms; then get, list, hints ${warm.map(round).join(", ")} ms; longest blocking slice ${round(longest)} ms of CPU`
    );
    assert.ok(cold < 6000, `cold get ${cold} ms`);
    assert.ok(Math.max(...warm) < 2000, `slowest read after the warm ${Math.max(...warm)} ms`);
    assert.ok(longest < 50, `longest blocking slice ${longest} ms`);
  });
}

for (const read of ["get", "list", "hints"]) {
  test(`stop() during a cold ${read} ends it without blocking`, { timeout: 30000 }, async (t) => {
    const { service, profileIds } = buildLibrary(t);
    const pending =
      read === "get"
        ? service.getWhenReady(`p:${profileIds[3]}`)
        : read === "list"
          ? service.listWhenReady()
          : service.lineHintsWhenReady(5);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const stopWatching = watchEventLoop();
    const started = performance.now();
    service.stop();
    await assert.rejects(pending, { code: "stopped" });
    const elapsed = performance.now() - started;
    const longest = stopWatching();
    t.diagnostic(
      `${read} ended ${round(elapsed)} ms after stop(); longest slice ${round(longest)} ms of CPU`
    );
    assert.ok(longest < 50, `longest blocking slice ${longest} ms`);
  });
}

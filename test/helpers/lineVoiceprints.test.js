const test = require("node:test");
const assert = require("node:assert/strict");

const { installElectronStub } = require("./harness/electronStub.js");
installElectronStub();
const DatabaseManager = require("../../src/helpers/database.js");
const { createSpeakerSqlite } = require("./harness/sqliteAdapter.js");
const { LineVoiceprintJob, planLineWindows } = require("../../src/helpers/lineVoiceprints.js");
const { lineKey, timedLines, prepareNote } = require("../../src/helpers/peopleDirectory.js");

const T0 = 1_765_900_000_000;
const RATE = 16;

const tone = (ms) => 0.5 * Math.sin((2 * Math.PI * 220 * ms) / 1000);
const always = () => tone;

function seg(id, source, startSec, endSec, text = "one two three four") {
  return { id, source, timestamp: startSec, endSec, recordingId: "rec-1", text };
}

function stored(s) {
  const copy = { ...s };
  delete copy.endSec;
  return copy;
}

function setup(t, { segments, signal = always, durationMs = 600000, version = 3, ...options }) {
  const { raw, db } = createSpeakerSqlite(t);
  const database = Object.create(DatabaseManager.prototype);
  database.db = db;
  const transcript = segments.map(stored);
  raw
    .prepare("INSERT INTO notes (id, title, transcript) VALUES (1, 'Weekly', ?)")
    .run(JSON.stringify(transcript));
  const lineRanges = {};
  for (const s of segments) lineRanges[`${s.source}|${s.timestamp.toFixed(2)}`] = s.endSec;
  const manifest = {
    id: "rec-1",
    noteId: 1,
    status: "ready",
    createdAt: T0,
    startMs: T0,
    lineRanges,
    tracks: {
      system: { firstSampleAt: T0, gaps: [], durationMs },
      mic: { firstSampleAt: T0, gaps: [], durationMs },
    },
  };
  const reads = [];
  const recordings = {
    getManifest: (noteId, id) => (Number(noteId) === 1 && id === "rec-1" ? manifest : null),
    listForNote: (noteId) => (Number(noteId) === 1 ? [manifest] : []),
    listAll: () => [manifest],
    async readRange(noteId, id, source, offsetMs, length, opts) {
      reads.push({ noteId, id, source, offsetMs, length, opts });
      const fn = signal(source);
      const samples = new Float32Array(Math.round(length * RATE));
      for (let i = 0; i < samples.length; i++) samples[i] = fn(offsetMs + i / RATE);
      return samples;
    },
  };
  const extracted = [];
  const embedder = {
    async extractEmbeddingFromSamples(samples) {
      extracted.push(samples);
      return new Float32Array([1, 0, 0, 0]);
    },
  };
  const updates = [];
  const job = new LineVoiceprintJob({
    database,
    recordings,
    embedder,
    version,
    onUpdated: () => updates.push(1),
    wait: async () => {},
    ...options,
  });
  const rows = () => raw.prepare("SELECT * FROM line_voiceprints ORDER BY start_ms").all();
  return { raw, database, recordings, reads, extracted, updates, job, rows, manifest };
}

test("short lines get no voiceprint", async (t) => {
  const { job, rows, extracted } = setup(t, { segments: [seg(1, "system", 0, 1.2)] });
  await job.enqueue(1, "rec-1");
  assert.equal(rows().length, 0);
  assert.equal(extracted.length, 0);
});

test("overlapped lines get no voiceprint", async (t) => {
  const { job, rows } = setup(t, {
    segments: [seg(1, "system", 0, 5), seg(2, "system", 3, 8, "five six seven")],
  });
  await job.enqueue(1, "rec-1");
  assert.equal(rows().length, 0);
});

test("a mic line under a system line gets no voiceprint, the system line keeps one", async (t) => {
  const { job, rows } = setup(t, {
    segments: [seg(1, "system", 0, 5), seg(2, "mic", 2, 4, "yes")],
  });
  await job.enqueue(1, "rec-1");
  assert.deepEqual(
    rows().map((row) => row.source),
    ["system"]
  );
});

test("long lines use their middle 10 s", async (t) => {
  const segments = [seg(1, "system", 0, 30, "a long line with many words in it")];
  const { job, rows, extracted } = setup(t, { segments });
  await job.enqueue(1, "rec-1");
  const [row] = rows();
  assert.equal(row.start_ms, T0 + 10000);
  assert.equal(row.end_ms, T0 + 20000);
  assert.equal(row.speech_ms, 10000);
  assert.equal(row.words, 8);
  assert.equal(row.embedding_version, 3);
  assert.equal(
    row.line_key,
    lineKey(prepareNote({ transcript: JSON.stringify(segments) }).transcript[0])
  );
  assert.equal(extracted[0].length, 10000 * RATE);
});

test("a track is decoded once per window, not once per line", async (t) => {
  const segments = [];
  for (let i = 0; i < 40; i++) {
    const source = i % 2 === 0 ? "system" : "mic";
    segments.push(seg(i + 1, source, i * 6, i * 6 + 5, `line ${i}`));
  }
  const { job, rows, reads } = setup(t, { segments });
  await job.enqueue(1, "rec-1");
  assert.equal(rows().length, 40);
  assert.equal(reads.filter((read) => read.source === "system").length, 1);
  assert.equal(reads.filter((read) => read.source === "mic").length, 1);
  assert.ok(reads.every((read) => read.opts?.format === "f32"));
});

test("a long track is decoded in windows of at most five minutes", async (t) => {
  const segments = [];
  for (let i = 0; i < 70; i++) segments.push(seg(i + 1, "system", i * 6, i * 6 + 5, `line ${i}`));
  const { job, rows, reads } = setup(t, { segments });
  await job.enqueue(1, "rec-1");
  assert.equal(rows().length, 70);
  assert.equal(reads.length, 2);
  assert.ok(reads.every((read) => read.length <= 300000));
});

test("enqueue twice does not duplicate rows", async (t) => {
  const segments = [seg(1, "system", 0, 4), seg(2, "system", 5, 9, "and more")];
  const { job, rows, extracted, updates } = setup(t, { segments });
  await Promise.all([job.enqueue(1, "rec-1"), job.enqueue(1, "rec-1")]);
  await job.enqueue(1, "rec-1");
  assert.equal(rows().length, 2);
  assert.equal(extracted.length, 2);
  assert.equal(updates.length, 1);
});

test("waits while busy", async (t) => {
  let busy = true;
  let checks = 0;
  const waits = [];
  const segments = [seg(1, "system", 0, 4)];
  const ctx = setup(t, {
    segments,
    isBusy: () => {
      checks += 1;
      return busy;
    },
    wait: async (ms) => {
      waits.push(ms);
      assert.equal(ctx.reads.length, 0, "nothing is decoded while busy");
      assert.equal(ctx.extracted.length, 0);
      busy = false;
    },
  });
  await ctx.job.enqueue(1, "rec-1");
  assert.deepEqual(waits, [1000]);
  assert.ok(checks >= 2);
  assert.equal(ctx.extracted.length, 1);
});

test("embeds in batches of four, checking busy before decoding and before each batch", async (t) => {
  const segments = [];
  for (let i = 0; i < 9; i++) segments.push(seg(i + 1, "system", i * 6, i * 6 + 5, `line ${i}`));
  let checks = 0;
  const { job, rows } = setup(t, {
    segments,
    isBusy: () => {
      checks += 1;
      return false;
    },
  });
  await job.enqueue(1, "rec-1");
  assert.equal(rows().length, 9);
  assert.equal(checks, 4);
});

test("silence around a line is trimmed before embedding", async (t) => {
  const segments = [seg(1, "system", 0, 5)];
  const signal = () => (ms) => (ms >= 1000 && ms < 4000 ? tone(ms) : 0);
  const { job, rows, extracted } = setup(t, { segments, signal });
  await job.enqueue(1, "rec-1");
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].length, 3000 * RATE);
  assert.ok(extracted[0].every((value, i) => value === Math.fround(tone(1000 + i / RATE))));
  const [row] = rows();
  assert.equal(row.start_ms, T0 + 1000);
  assert.equal(row.end_ms, T0 + 4000);
  assert.equal(row.speech_ms, 3000);
});

test("a line with too little speech after trimming gets no voiceprint", async (t) => {
  const segments = [seg(1, "system", 0, 5)];
  const signal = () => (ms) => (ms >= 1000 && ms < 2000 ? tone(ms) : 0);
  const { job, rows, extracted, reads, database } = setup(t, { segments, signal });
  await job.enqueue(1, "rec-1");
  assert.equal(extracted.length, 0);
  assert.equal(rows().length, 1, "a marker keeps the line from being decoded again");
  assert.equal(rows()[0].embedding.length, 0);
  assert.deepEqual(database.voice.lineVoiceprints(3), []);
  assert.equal(database.voice.lineVoiceprintStamp(3), "0|0|0");
  await job.enqueue(1, "rec-1");
  assert.equal(reads.length, 1);
});

test("a note deleted while its lines embed stores nothing more", async (t) => {
  const segments = [];
  for (let i = 0; i < 6; i++) segments.push(seg(i + 1, "system", i * 6, i * 6 + 5, `line ${i}`));
  const ctx = setup(t, { segments });
  ctx.database.getNote = (id) =>
    ctx.raw.prepare("SELECT * FROM notes WHERE id = ?").get(id) ?? null;
  const extract = ctx.job.embedder.extractEmbeddingFromSamples;
  ctx.job.embedder.extractEmbeddingFromSamples = async (samples) => {
    ctx.raw.prepare("DELETE FROM notes WHERE id = 1").run();
    return extract(samples);
  };
  await ctx.job.enqueue(1, "rec-1");
  assert.equal(ctx.rows().length, 0);
});

test("lines edited away lose their voiceprints on the next pass", async (t) => {
  const segments = [seg(1, "system", 0, 4), seg(2, "system", 5, 9, "and more")];
  const ctx = setup(t, { segments });
  await ctx.job.enqueue(1, "rec-1");
  assert.equal(ctx.rows().length, 2);
  const edited = [stored(segments[0]), { ...stored(segments[1]), text: "and more words" }];
  ctx.raw.prepare("UPDATE notes SET transcript = ? WHERE id = 1").run(JSON.stringify(edited));
  await ctx.job.enqueue(1, "rec-1");
  const keys = prepareNote({ transcript: JSON.stringify(edited) }).transcript.map(lineKey);
  assert.deepEqual(
    ctx
      .rows()
      .map((row) => row.line_key)
      .sort(),
    [...keys].sort()
  );
});

test("a new embedding version recomputes every line", async (t) => {
  const segments = [seg(1, "system", 0, 4), seg(2, "system", 5, 9, "and more")];
  const ctx = setup(t, { segments, version: 2 });
  const note = prepareNote({ transcript: JSON.stringify(segments) });
  for (const s of note.transcript) {
    ctx.database.voice.upsertLineVoiceprint({
      noteId: 1,
      recordingId: "rec-1",
      lineKey: lineKey(s),
      source: s.source,
      startMs: T0,
      endMs: T0 + 1000,
      words: 1,
      speechMs: 1000,
      embedding: Buffer.from(new Float32Array([0, 1, 0, 0]).buffer),
      version: 1,
    });
  }
  await ctx.job.enqueue(1, "rec-1");
  assert.equal(ctx.extracted.length, 2);
  const rows = ctx.rows();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.embedding_version === 2));
});

test("backfill enqueues every kept recording", async (t) => {
  const segments = [seg(1, "system", 0, 4)];
  const { job, rows } = setup(t, { segments });
  await job.backfill();
  assert.equal(rows().length, 1);
});

test("stop ends the job before the next batch", async (t) => {
  const segments = [seg(1, "system", 0, 4)];
  const ctx = setup(t, {
    segments,
    isBusy: () => {
      ctx.job.stop();
      return false;
    },
  });
  await ctx.job.enqueue(1, "rec-1");
  assert.equal(ctx.extracted.length, 0);
});

test("planLineWindows drops short and talked-over lines and keeps the middle", () => {
  const segments = [
    seg(1, "system", 0, 1),
    seg(2, "system", 10, 40, "a b c"),
    seg(3, "mic", 50, 55),
    seg(4, "system", 52, 54),
  ];
  const note = prepareNote({ transcript: JSON.stringify(segments.map(stored)) });
  const manifest = {
    id: "rec-1",
    startMs: T0,
    lineRanges: Object.fromEntries(
      segments.map((s) => [`${s.source}|${s.timestamp.toFixed(2)}`, s.endSec])
    ),
    tracks: { system: { firstSampleAt: T0 }, mic: { firstSampleAt: T0 } },
  };
  const timed = timedLines(note, [manifest]);
  const plan = planLineWindows(timed, { otherLines: timed });
  assert.deepEqual(plan, [
    {
      lineKey: lineKey(note.transcript[1]),
      source: "system",
      start: T0 + 20000,
      end: T0 + 30000,
      words: 3,
      speechMs: 10000,
    },
    {
      lineKey: lineKey(note.transcript[3]),
      source: "system",
      start: T0 + 52000,
      end: T0 + 54000,
      words: 4,
      speechMs: 2000,
    },
  ]);
});

test("updates go out at most every 2 s while the job runs, and once at the end", async (t) => {
  let clock = 0;
  const timers = [];
  const { job, updates } = setup(t, {
    segments: [seg("a", "system", 0, 4)],
    now: () => clock,
    setTimer: (run, ms) => {
      const timer = { run, ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      timer.cleared = true;
    },
  });
  const steps = [
    () => {
      clock = 0;
    },
    () => {
      clock = 500;
    },
    () => {
      clock = 2000;
      timers.at(-1).run();
    },
    () => {
      clock = 2100;
    },
  ];
  let step = 0;
  job._run = async () => {
    steps[step++]();
    job._updated();
  };
  await Promise.all(["r1", "r2", "r3", "r4"].map((id) => job.enqueue(1, id)));
  assert.equal(step, 4);
  assert.equal(updates.length, 3);
  assert.equal(timers[0].ms, 1500);
  assert.equal(timers.at(-1).cleared, true);
});

test("enqueueNote passes every kept recording of an edited note through the job", async (t) => {
  const segments = [seg(1, "system", 0, 4), seg(2, "system", 5, 9, "and more")];
  const ctx = setup(t, { segments });
  await ctx.job.enqueueNote(1);
  assert.equal(ctx.rows().length, 2);
  const edited = [stored(segments[0])];
  ctx.raw.prepare("UPDATE notes SET transcript = ? WHERE id = 1").run(JSON.stringify(edited));
  await ctx.job.enqueueNote(1);
  assert.equal(ctx.rows().length, 1);
  await ctx.job.enqueueNote(2);
});

test("deleting a note's speaker rows takes its line voiceprints too", async (t) => {
  const ctx = setup(t, { segments: [seg(1, "system", 0, 4)] });
  await ctx.job.enqueue(1, "rec-1");
  assert.equal(ctx.rows().length, 1);
  ctx.database._deleteSpeakerRowsForNotes("SELECT id FROM notes WHERE id = ?", 1);
  assert.equal(ctx.rows().length, 0);
});

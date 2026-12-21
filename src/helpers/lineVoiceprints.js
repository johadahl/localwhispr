const debugLogger = require("./debugLogger");
const { EMBEDDING_VERSION } = require("../constants/speakerDetection.json");
const { trackRange } = require("./meetingRecordingTimeline");
const { lineKey, prepareNote, timedLines } = require("./peopleDirectory");
const { normalizeVoice } = require("./voiceMatcher");
const { countWords } = require("./wordCount");
const {
  MIN_CLIP_MS,
  MIN_CLIP_RMS,
  clipWindow,
  float32ToBuffer,
  rms,
  talkedOver,
} = require("./voiceClips");

const WINDOW_MS = 300000;
const BATCH_SIZE = 4;
const BUSY_WAIT_MS = 1000;
const SAMPLES_PER_MS = 16;
const FRAME_SAMPLES = 320;
const NOTIFY_EVERY_MS = 2000;

const defaultWait = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

function defaultTimer(run, ms) {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return timer;
}

const asRange = (entry) => ({
  source: entry.seg?.source ?? entry.source,
  start: entry.start,
  end: entry.end,
});

function planLineWindows(timed, { otherLines = timed } = {}) {
  const plan = [];
  for (const entry of timed) {
    if (!(entry.end - entry.start >= MIN_CLIP_MS)) continue;
    const line = asRange(entry);
    const overlapped = otherLines.some(
      (other) =>
        other !== entry &&
        !(other.index != null && other.index === entry.index) &&
        talkedOver(line, asRange(other))
    );
    if (overlapped) continue;
    const window = clipWindow(line);
    plan.push({
      lineKey: lineKey(entry.seg),
      source: line.source,
      start: window.start,
      end: window.end,
      words: countWords(entry.seg.text),
      speechMs: window.end - window.start,
    });
  }
  return plan;
}

function decodeWindows(lines) {
  const bySource = new Map();
  for (const line of lines) {
    const list = bySource.get(line.source) ?? [];
    list.push(line);
    bySource.set(line.source, list);
  }
  const windows = [];
  for (const [source, list] of bySource) {
    list.sort((a, b) => a.range.offsetMs - b.range.offsetMs);
    let current = null;
    for (const line of list) {
      const end = line.range.offsetMs + line.range.durationMs;
      if (current && end - current.offsetMs <= WINDOW_MS) {
        current.lines.push(line);
        current.endMs = Math.max(current.endMs, end);
        continue;
      }
      current = { source, offsetMs: line.range.offsetMs, endMs: end, lines: [line] };
      windows.push(current);
    }
  }
  return windows;
}

function trimSilence(samples, from, to) {
  let start = from;
  let end = to;
  while (
    end - start >= FRAME_SAMPLES &&
    rms(samples.subarray(start, start + FRAME_SAMPLES)) < MIN_CLIP_RMS
  ) {
    start += FRAME_SAMPLES;
  }
  while (
    end - start >= FRAME_SAMPLES &&
    rms(samples.subarray(end - FRAME_SAMPLES, end)) < MIN_CLIP_RMS
  ) {
    end -= FRAME_SAMPLES;
  }
  const speech = samples.subarray(start, end);
  const speechMs = speech.length / SAMPLES_PER_MS;
  if (speechMs < MIN_CLIP_MS || rms(speech) < MIN_CLIP_RMS) return null;
  return { samples: speech, leadMs: (start - from) / SAMPLES_PER_MS, speechMs };
}

class LineVoiceprintJob {
  constructor({
    database,
    recordings,
    embedder,
    version = EMBEDDING_VERSION,
    isBusy = () => false,
    onUpdated = () => {},
    wait = defaultWait,
    notifyEveryMs = NOTIFY_EVERY_MS,
    now = Date.now,
    setTimer = defaultTimer,
    clearTimer = clearTimeout,
  }) {
    this.database = database;
    this.recordings = recordings;
    this.embedder = embedder;
    this.version = version;
    this.isBusy = isBusy;
    this.onUpdated = onUpdated;
    this.wait = wait;
    this.notifyEveryMs = notifyEveryMs;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this._lastNotified = -Infinity;
    this._unsent = false;
    this._timer = null;
    this._chain = Promise.resolve();
    this._pending = new Map();
    this._stopped = false;
  }

  get voice() {
    return this.database.voice;
  }

  enqueue(noteId, recordingId) {
    if (this._stopped || noteId == null || !recordingId) return Promise.resolve();
    const key = `${noteId}|${recordingId}`;
    const queued = this._pending.get(key);
    if (queued) return queued;
    const run = this._chain
      .then(() => {
        this._pending.delete(key);
        return this._run(noteId, recordingId);
      })
      .catch((error) => {
        this._pending.delete(key);
        debugLogger.warn("Line voiceprints failed", { error: error.message }, "speaker");
      })
      .then(() => {
        if (this._pending.size === 0) this._flushUpdate();
      });
    this._pending.set(key, run);
    this._chain = run;
    return run;
  }

  async enqueueNote(noteId) {
    if (this._stopped || noteId == null) return;
    const manifests = this.recordings
      .listForNote(noteId)
      .filter((manifest) => manifest.status === "ready");
    await Promise.all(manifests.map((manifest) => this.enqueue(noteId, manifest.id)));
  }

  async backfill() {
    if (this._stopped) return;
    const manifests = this.recordings.listAll().filter((manifest) => manifest.status === "ready");
    await Promise.all(manifests.map((manifest) => this.enqueue(manifest.noteId, manifest.id)));
  }

  stop() {
    this._stopped = true;
    if (this._timer) this.clearTimer(this._timer);
    this._timer = null;
  }

  _updated() {
    this._unsent = true;
    const wait = this._lastNotified + this.notifyEveryMs - this.now();
    if (wait <= 0) {
      this._flushUpdate();
      return;
    }
    if (!this._timer) {
      this._timer = this.setTimer(() => {
        this._timer = null;
        this._flushUpdate();
      }, wait);
    }
  }

  _flushUpdate() {
    if (this._timer) this.clearTimer(this._timer);
    this._timer = null;
    if (!this._unsent || this._stopped) return;
    this._unsent = false;
    this._lastNotified = this.now();
    this.onUpdated();
  }

  async _run(noteId, recordingId) {
    if (this._stopped) return;
    const manifest = this.recordings.getManifest(noteId, recordingId);
    if (!manifest || manifest.status !== "ready") return;
    const row = this.database.getNote(noteId);
    if (!row) return;
    const timed = timedLines(prepareNote(row), this.recordings.listForNote(noteId));
    const mine = timed.filter((entry) => entry.manifest.id === recordingId);
    const seen = new Set(this.voice.voiceprintedLineKeys(noteId, recordingId, this.version));
    const lines = [];
    for (const line of planLineWindows(mine, { otherLines: timed })) {
      if (seen.has(line.lineKey)) continue;
      seen.add(line.lineKey);
      const range = trackRange(manifest, line.source, line.start, line.end);
      if (!range || range.durationMs < MIN_CLIP_MS) continue;
      lines.push({ ...line, range });
    }
    let stored = this.voice.pruneLineVoiceprints(
      noteId,
      recordingId,
      mine.map((entry) => lineKey(entry.seg))
    );
    for (const window of decodeWindows(lines)) {
      if (this._stopped) break;
      stored += await this._processWindow(noteId, recordingId, window);
    }
    if (stored > 0) {
      debugLogger.debug("Stored line voiceprints", { stored, planned: lines.length }, "speaker");
      this._updated();
    }
  }

  _store(noteId, recordingId, line, { startMs, speechMs, embedding }) {
    this.voice.upsertLineVoiceprint({
      noteId,
      recordingId,
      lineKey: line.lineKey,
      source: line.source,
      startMs,
      endMs: startMs + speechMs,
      words: line.words,
      speechMs,
      embedding,
      version: this.version,
    });
  }

  async _processWindow(noteId, recordingId, window) {
    if (!(await this._waitUntilIdle())) return 0;
    let samples;
    try {
      samples = await this.recordings.readRange(
        noteId,
        recordingId,
        window.source,
        window.offsetMs,
        window.endMs - window.offsetMs,
        { format: "f32" }
      );
    } catch (error) {
      debugLogger.warn("Line voiceprint decode failed", { error: error.message }, "speaker");
      return 0;
    }
    if (!samples) return 0;
    const cuts = [];
    const silent = [];
    for (const line of window.lines) {
      const from = Math.round((line.range.offsetMs - window.offsetMs) * SAMPLES_PER_MS);
      const to = Math.min(
        samples.length,
        from + Math.round(line.range.durationMs * SAMPLES_PER_MS)
      );
      const speech = from < to ? trimSilence(samples, from, to) : null;
      if (speech) cuts.push({ line, ...speech });
      else silent.push(line);
    }
    if (!this._noteExists(noteId)) return 0;
    for (const line of silent) {
      this._store(noteId, recordingId, line, {
        startMs: line.start,
        speechMs: 0,
        embedding: Buffer.alloc(0),
      });
    }
    let stored = 0;
    for (let i = 0; i < cuts.length; i += BATCH_SIZE) {
      if (!(await this._waitUntilIdle())) break;
      const batch = cuts.slice(i, i + BATCH_SIZE);
      const embeddings = await Promise.all(batch.map((cut) => this._embed(cut.samples)));
      if (this._stopped || !this._noteExists(noteId)) break;
      batch.forEach((cut, index) => {
        const embedding = embeddings[index];
        if (!embedding) return;
        this._store(noteId, recordingId, cut.line, {
          startMs: cut.line.start + cut.leadMs,
          speechMs: cut.speechMs,
          embedding: float32ToBuffer(embedding),
        });
        stored += 1;
      });
    }
    return stored;
  }

  _noteExists(noteId) {
    return Boolean(this.database.getNote(noteId));
  }

  async _embed(samples) {
    try {
      return normalizeVoice(
        await this.embedder.extractEmbeddingFromSamples(samples, {
          minSeconds: MIN_CLIP_MS / 1000,
        })
      );
    } catch (error) {
      debugLogger.warn("Line voiceprint embedding failed", { error: error.message }, "speaker");
      return null;
    }
  }

  async _waitUntilIdle() {
    while (!this._stopped && this.isBusy()) await this.wait(BUSY_WAIT_MS);
    return !this._stopped;
  }
}

module.exports = { LineVoiceprintJob, planLineWindows };

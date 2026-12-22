const { randomUUID } = require("crypto");
const debugLogger = require("./debugLogger");
const {
  SELF_KEY,
  lineKey,
  normalizeEmail,
  profileKey,
  resolvedName,
} = require("./peopleDirectory");
const { PeopleContext } = require("./peopleContext");
const { cosine, toFloat32 } = require("./voiceMatcher");
const { queueFor, usefulCounts, usefulCountsSteps } = require("./voiceQueue");
const {
  analyseNote,
  bucketForLines,
  groupMismatches,
  groupVoices,
  lineHints,
} = require("./voiceGroups");
const {
  lineEpochRange,
  manifestForLine,
  toEpoch,
  trackRange,
} = require("./meetingRecordingTimeline");
const { summaryExcerpt } = require("./meetingSummaryExcerpt");

const LINE_MARGIN_MS = 250;
const MAX_LINE_AUDIO_MS = 60000;
const UNDO_LIMIT = 20;
const SLICE_MS = 8;
const MAX_SUMMARY_NOTES = 500;

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const SUPERSEDED = Symbol("superseded");
const YOU = "You";

const sameName = (a, b) =>
  Boolean(a && b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

function parseSegments(transcript) {
  if (typeof transcript !== "string" || !transcript.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(transcript);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function lockToName(segment, name) {
  const next = {
    ...segment,
    speakerName: name,
    speakerNameFromUser: true,
    speakerIsPlaceholder: false,
    speakerLocked: true,
    speakerLockSource: "user",
    speakerStatus: "locked",
  };
  delete next.suggestedName;
  delete next.suggestedProfileId;
  return next;
}

const groupKeysFrom = (keys) =>
  Array.isArray(keys) ? keys.filter((groupKey) => typeof groupKey === "string") : [];

function personError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function asLine(entry) {
  return {
    source: entry.source,
    timestamp: entry.timestamp,
    ...(Number.isFinite(entry.endTimestamp) ? { end: entry.endTimestamp } : {}),
    text: entry.text,
    recordingId: entry.recordingId,
  };
}

function voiceGuessOf(suggestion) {
  const guess = suggestion?.voiceGuess;
  if (!guess || typeof guess !== "object") return null;
  return {
    key: typeof guess.key === "string" ? guess.key : null,
    profileId: Number.isInteger(guess.profileId) ? guess.profileId : null,
    name: typeof guess.name === "string" ? guess.name : null,
    score: Number.isFinite(guess.score) ? guess.score : null,
  };
}

function guessIsPerson(guess, person) {
  if (!guess) return false;
  if (guess.key && guess.key === person.key) return true;
  return guess.profileId != null && guess.profileId === person.profileId;
}

function isSamePerson(person, target, profileId, answer) {
  if (answer === "yes") return true;
  if (target.isSelf || person.isSelf) return Boolean(target.isSelf) === Boolean(person.isSelf);
  if (person.profileId != null && profileId != null) return person.profileId === profileId;
  if (person.email && target.email) return person.email === target.email;
  return sameName(person.name, target.name);
}

const emptyRecord = (noteId, key = null) => ({
  noteId,
  lineKey: key,
  previousSegment: null,
  clipIds: [],
  droppedClips: [],
  reviewed: false,
  previousReview: null,
  rejectionIds: [],
  clipChange: null,
  movedSegments: [],
});

class PeopleService {
  constructor({
    database,
    recordings,
    voiceClips,
    getRetentionDays = () => 30,
    isNoteRecording = () => false,
    onNoteChanged = () => {},
    onPeopleChanged = () => {},
    similarity = cosine,
  }) {
    this.database = database;
    this.recordings = recordings;
    this.voiceClips = voiceClips;
    this.getRetentionDays = getRetentionDays;
    this.isNoteRecording = isNoteRecording;
    this.onNoteChanged = onNoteChanged;
    this.onPeopleChanged = onPeopleChanged;
    this.similarity = similarity;
    this._cache = null;
    this._marks = 0;
    this._manifestsStale = true;
    this._builder = null;
    this._undo = [];
    this._stopped = false;
    this._lock = Promise.resolve();
    this._warming = null;
    this._generation = 0;
  }

  stop() {
    this._stopped = true;
  }

  _checkRunning() {
    if (this._stopped) throw personError("stopped");
  }

  _slicer() {
    let started = performance.now();
    return {
      overDeadline: () => performance.now() - started > SLICE_MS,
      pause: async () => {
        if (performance.now() - started > SLICE_MS) {
          await nextTurn();
          started = performance.now();
        }
        this._checkRunning();
      },
      yield: async () => {
        await nextTurn();
        started = performance.now();
        this._checkRunning();
      },
    };
  }

  _need() {
    return { stamp: this._changeStamp(), marks: this._marks };
  }

  _covers(ctx, need) {
    return (
      Boolean(ctx) &&
      ctx.stamp >= need.stamp &&
      ctx.marks >= need.marks &&
      ctx.retentionDays === this.getRetentionDays()
    );
  }

  _fresh(ctx) {
    return ctx === this._cache && this._covers(ctx, this._need());
  }

  _exclusive(work) {
    const run = this._lock.then(nextTurn).then(() => {
      this._checkRunning();
      return work(this._slicer());
    });
    this._lock = run.catch(() => {});
    return run;
  }

  async _built(need, slicer) {
    for (;;) {
      this._checkRunning();
      if (this._covers(this._cache, need)) return this._cache;
      await slicer.yield();
      await this._ensureBuilder().prepare(slicer);
      await slicer.yield();
      const job = this._beginRefresh();
      let step = job.steps.next();
      while (!step.done) {
        await slicer.yield();
        if (job.generation !== this._generation) break;
        step = job.steps.next();
      }
      if (step.done) this._install(job, step.value);
      await slicer.yield();
    }
  }

  _warmMatrix() {
    this._warming ??= (async () => {
      try {
        const slicer = this._slicer();
        const matrix = this._ensureBuilder().matrix;
        while (!matrix.warmStep(slicer.overDeadline)) await slicer.yield();
      } finally {
        this._warming = null;
      }
    })();
    return this._warming;
  }

  async _settled(need, work) {
    await this._exclusive((slicer) => this._built(need, slicer));
    await this._warmMatrix();
    return this._exclusive(async (slicer) => {
      for (;;) {
        const ctx = await this._built(need, slicer);
        const current = async (wait) => {
          await wait();
          if (this._cache !== ctx) throw SUPERSEDED;
        };
        try {
          const matrix = this._builder.matrix;
          while (!matrix.warmStep(slicer.overDeadline)) await current(slicer.yield);
          for (const note of ctx.queue.notes) {
            ctx.queue.viewsOf(note);
            analyseNote(note, ctx.queue);
            await current(slicer.pause);
          }
          await current(slicer.yield);
          return await work(
            ctx,
            () => current(slicer.pause),
            () => current(slicer.yield)
          );
        } catch (error) {
          if (error !== SUPERSEDED) throw error;
        }
      }
    });
  }

  async ready() {
    try {
      await this._exclusive((slicer) => this._built(this._need(), slicer));
      await this._warmMatrix();
      return true;
    } catch (error) {
      if (error.code === "stopped") return false;
      throw error;
    }
  }

  _ensureBuilder() {
    if (!this._builder || this._builder.db !== this.db) {
      this._builder = new PeopleContext({
        db: this.db,
        voice: this.voice,
        recordings: this.recordings,
        similarity: this.similarity,
      });
      this._manifestsStale = true;
    }
    return this._builder;
  }

  get db() {
    return this.database.db;
  }

  get voice() {
    return this.database.voice;
  }

  invalidate() {
    this._marks += 1;
    this._manifestsStale = true;
  }

  _touch() {
    this._marks += 1;
  }

  _changeStamp() {
    return this.db.prepare("SELECT total_changes() AS n").get().n;
  }

  _context() {
    if (this._cache && this._fresh(this._cache)) return this._cache;
    const job = this._beginRefresh();
    let step = job.steps.next();
    while (!step.done) step = job.steps.next();
    return this._install(job, step.value);
  }

  _beginRefresh() {
    this._ensureBuilder();
    const retentionDays = this.getRetentionDays();
    this._generation += 1;
    return {
      generation: this._generation,
      stamp: this._changeStamp(),
      marks: this._marks,
      retentionDays,
      steps: this._builder.refreshSteps({
        retentionDays,
        reloadManifests: () => {
          const reload = this._manifestsStale;
          this._manifestsStale = false;
          return reload;
        },
        isNoteRecording: (noteId) => this.isNoteRecording(noteId),
      }),
    };
  }

  _install(job, result) {
    if (job.generation !== this._generation) return this._cache;
    this._cache = {
      stamp: job.stamp,
      marks: job.marks,
      retentionDays: job.retentionDays,
      queues: new Map(),
      mismatches: new Map(),
      counts: new Map(),
      ...result,
    };
    return this._cache;
  }

  _recordingKey(ctx) {
    return ctx.notes
      .filter((note) => this.isNoteRecording(note.id))
      .map((note) => note.id)
      .join(",");
  }

  _queue(ctx, person, recentGroupKeys = []) {
    const key = `${person.key}\n${this._recordingKey(ctx)}\n${recentGroupKeys.join("\n")}`;
    if (!ctx.queues.has(key)) {
      ctx.queues.set(key, queueFor(person, { ...ctx.queue, recentGroupKeys }));
    }
    return ctx.queues.get(key);
  }

  _mismatches(ctx, person) {
    const key = `${person.key}\n${this._recordingKey(ctx)}`;
    if (!ctx.mismatches.has(key)) ctx.mismatches.set(key, groupMismatches(person, ctx.queue));
    return ctx.mismatches.get(key);
  }

  _usefulCounts(ctx) {
    const key = this._recordingKey(ctx);
    if (!ctx.counts.has(key)) ctx.counts.set(key, usefulCounts(ctx.people, ctx.queue));
    return ctx.counts.get(key);
  }

  _summary(person, suggestionCount) {
    return {
      key: person.key,
      profileId: person.profileId,
      name: person.name,
      email: person.email,
      isSelf: person.isSelf,
      state: person.state,
      clipCount: person.clipCount,
      clipMeetings: person.clipMeetings,
      review: person.review,
      meetingCount: person.meetingCount,
      lastMetAt: person.lastMetAt,
      suggestionCount,
    };
  }

  async listWhenReady() {
    const need = this._need();
    return this._settled(need, async (ctx, pause) => {
      const key = this._recordingKey(ctx);
      if (!ctx.counts.has(key)) {
        const counting = usefulCountsSteps(ctx.people, ctx.queue);
        while (!counting.done()) {
          counting.step();
          await pause();
        }
        ctx.counts.set(key, counting.counts);
      }
      return this._list(ctx);
    });
  }

  async getWhenReady(key, options = {}) {
    const need = this._need();
    const recentGroupKeys = groupKeysFrom(options.recentGroupKeys);
    return this._settled(need, async (ctx, _pause, step) => {
      const person = ctx.people.find((entry) => entry.key === key);
      if (!person) return null;
      this._queue(ctx, person, recentGroupKeys);
      await step();
      this._mismatches(ctx, person);
      await step();
      return this._get(ctx, key, recentGroupKeys);
    });
  }

  async lineHintsWhenReady(noteId) {
    if (!Number.isInteger(noteId) || this.isNoteRecording(noteId)) return [];
    const need = this._need();
    return this._exclusive(async (slicer) => {
      const ctx = await this._built(need, slicer);
      return lineHints(noteId, ctx.queue);
    });
  }

  async groupVoicesWhenReady(noteId, namedName) {
    this._checkGroupRequest(noteId, namedName);
    const need = this._need();
    return this._settled(need, async (ctx) => this._groupVoices(ctx, noteId, namedName));
  }

  list() {
    return this._list(this._context());
  }

  _list(ctx) {
    const counts = this._usefulCounts(ctx);
    return ctx.people.map((person) => this._summary(person, counts.get(person.key) ?? 0));
  }

  get(key, { recentGroupKeys } = {}) {
    return this._get(this._context(), key, groupKeysFrom(recentGroupKeys));
  }

  _get(ctx, key, recentGroupKeys) {
    const person = ctx.people.find((entry) => entry.key === key);
    if (!person) return null;
    const suggestions = this._queue(ctx, person, recentGroupKeys);
    const clips =
      person.profileId == null
        ? []
        : this.voice.listClips(person.profileId).map((clip) => ({
            id: clip.id,
            noteId: clip.note_id,
            noteTitle: ctx.noteById.get(clip.note_id)?.title ?? null,
            text: clip.text || "",
            source: clip.source,
            durationMs:
              Number.isFinite(clip.end_ms) && Number.isFinite(clip.start_ms)
                ? clip.end_ms - clip.start_ms
                : null,
            createdAt: clip.created_at,
            verified: clip.origin !== "speaker" || clip.verified === 1,
          }));
    return {
      ...this._summary(person, suggestions.filter((card) => card.useful).length),
      meetings: person.meetings,
      clips,
      suggestions,
      groupMismatches: this._mismatches(ctx, person),
    };
  }

  _checkGroupRequest(noteId, namedName) {
    if (!Number.isInteger(noteId) || typeof namedName !== "string" || !namedName.trim()) {
      throw personError("bad_request");
    }
    if (this.isNoteRecording(noteId)) throw personError("recording");
  }

  groupVoices(noteId, namedName) {
    this._checkGroupRequest(noteId, namedName);
    return this._groupVoices(this._context(), noteId, namedName);
  }

  _groupVoices(ctx, noteId, namedName) {
    const group = groupVoices(noteId, namedName, ctx.queue);
    if (!group) throw personError("note_not_found");
    return {
      ...group,
      buckets: group.buckets.map((bucket) => {
        const person = this._reviewPerson(ctx, bucket.voice ?? group.named);
        const keys = new Set(bucket.lineKeys);
        return {
          ...bucket,
          reviewKey: person?.key ?? null,
          reviewable: person
            ? this._queue(ctx, person).filter((card) => keys.has(card.lineKey)).length
            : 0,
        };
      }),
    };
  }

  _reviewPerson(ctx, who) {
    if (who.key) {
      const byKey = ctx.people.find((person) => person.key === who.key);
      if (byKey) return byKey;
    }
    if (who.profileId != null) {
      const byProfile = ctx.people.find((person) => person.profileId === who.profileId);
      if (byProfile) return byProfile;
    }
    if (sameName(who.name, YOU)) return ctx.people.find((person) => person.isSelf) ?? null;
    return ctx.people.find((person) => sameName(person.name, who.name)) ?? null;
  }

  lineHints(noteId) {
    if (!Number.isInteger(noteId) || this.isNoteRecording(noteId)) return [];
    return lineHints(noteId, this._context().queue);
  }

  meetingSummaries(noteIds) {
    if (!Array.isArray(noteIds)) return {};
    const ids = [...new Set(noteIds.filter((id) => Number.isSafeInteger(id) && id > 0))].slice(
      0,
      MAX_SUMMARY_NOTES
    );
    if (!ids.length) return {};
    const summaries = Object.fromEntries(ids.map((id) => [id, null]));
    const rows = this.db
      .prepare(
        `SELECT id, enhanced_content FROM notes WHERE deleted_at IS NULL AND id IN (${ids.map(() => "?").join(", ")})`
      )
      .all(...ids);
    for (const row of rows) summaries[row.id] = summaryExcerpt(row.enhanced_content);
    return summaries;
  }

  moveLines({ noteId, lineKeys, to } = {}) {
    if (
      !Number.isInteger(noteId) ||
      !Array.isArray(lineKeys) ||
      lineKeys.length === 0 ||
      !lineKeys.every((key) => typeof key === "string") ||
      !to ||
      typeof to !== "object"
    ) {
      throw personError("bad_request");
    }
    if (this.isNoteRecording(noteId)) throw personError("recording");
    const keys = [...new Set(lineKeys)];
    let segments;
    let indexes;
    try {
      ({ segments } = this._readTranscript(noteId));
      indexes = keys.map((key) => segments.findIndex((entry) => lineKey(entry) === key));
      if (indexes.some((index) => index < 0)) throw personError("line_not_found");
    } catch (error) {
      this._touch();
      throw error;
    }
    const ctx = this._context().queue;
    const bucket = bucketForLines(noteId, keys, ctx);
    const voice = bucket?.voice ? ctx.voices.find((entry) => entry.key === bucket.voice.key) : null;
    if (!bucket?.canMove || !voice || !this._isVoice(voice, to)) {
      throw personError("move_not_allowed");
    }
    const name = voice.isSelf ? YOU : voice.name;
    const next = [...segments];
    for (const index of indexes) next[index] = lockToName(segments[index], name);
    this._writeTranscript(noteId, next);
    const record = emptyRecord(noteId);
    record.movedSegments = indexes.map((index) => ({
      lineKey: lineKey(segments[index]),
      previousSegment: segments[index],
    }));
    return { success: true, moved: indexes.length, undoId: this._remember(record) };
  }

  _isVoice(voice, to) {
    if (Number.isInteger(to.profileId)) return to.profileId === voice.profileId;
    if (to.isSelf) return Boolean(voice.isSelf);
    return sameName(to.name, voice.name);
  }

  _readTranscript(noteId) {
    const note = this.database.getNote(noteId);
    if (!note) throw personError("note_not_found");
    const segments = parseSegments(note.transcript);
    if (!segments) throw personError("line_not_found");
    return { note, segments };
  }

  _writeTranscript(noteId, segments) {
    const result = this.database.updateNote(noteId, { transcript: JSON.stringify(segments) });
    if (result?.success === false) throw personError(result.error || "note_not_saved");
    this.onNoteChanged(noteId, result?.note ?? this.database.getNote(noteId));
  }

  _resolveTarget(person, answer) {
    if (answer === "yes") {
      return {
        profileId: person.profileId,
        name: person.isSelf ? YOU : person.name,
        email: person.email,
        isSelf: person.isSelf,
      };
    }
    if (answer && typeof answer === "object") {
      const isSelf = Boolean(answer.isSelf);
      const name = isSelf ? YOU : String(answer.name || "").trim();
      if (!name) throw personError("missing_name");
      return {
        profileId: Number.isInteger(answer.profileId) ? answer.profileId : null,
        name,
        email: normalizeEmail(answer.email),
        isSelf,
      };
    }
    return null;
  }

  _existingProfileId(target) {
    if (target.isSelf) return this.voice.getSelfProfile()?.id ?? null;
    if (target.profileId != null) return target.profileId;
    return this.database.linkSpeakerProfile(target.name, target.email, null)?.id ?? null;
  }

  _remember(record) {
    const undoId = randomUUID();
    this._undo.push({ undoId, ...record });
    if (this._undo.length > UNDO_LIMIT) {
      for (const evicted of this._undo.splice(0, this._undo.length - UNDO_LIMIT)) {
        this._discard(evicted);
      }
    }
    this._touch();
    return undoId;
  }

  _discard(record) {
    try {
      this.voiceClips.releaseHeld(record.droppedClips);
    } catch (error) {
      debugLogger.warn(
        "Held voice clips could not be released",
        { error: error.message },
        "speaker"
      );
    }
  }

  _reject(person, noteId, scope) {
    const id = this.voice.addRejection({
      personKey: person.key,
      profileId: person.profileId,
      noteId,
      ...scope,
    });
    return id == null ? [] : [id];
  }

  async answer({ key, suggestion, answer } = {}) {
    if (!suggestion || typeof suggestion !== "object") throw personError("bad_suggestion");
    const ctx = this._context();
    const person = ctx.people.find((entry) => entry.key === key);
    if (!person) throw personError("person_not_found");
    if (suggestion.kind === "clip") return this._answerClip(person, suggestion, answer);
    if (suggestion.kind !== "line" && suggestion.kind !== "sample") {
      throw personError("bad_suggestion");
    }
    if (!Number.isInteger(suggestion.noteId)) throw personError("bad_suggestion");
    const noteId = suggestion.noteId;
    if (this.isNoteRecording(noteId)) throw personError("recording");
    const target = answer === "not" ? null : this._resolveTarget(person, answer);
    if (answer !== "not" && !target) throw personError("bad_answer");
    let segments;
    let index;
    try {
      ({ segments } = this._readTranscript(noteId));
      index = segments.findIndex((entry) => lineKey(entry) === suggestion.lineKey);
      if (index < 0) throw personError("line_not_found");
    } catch (error) {
      this._touch();
      throw error;
    }
    const guess = suggestion.kind === "line" ? voiceGuessOf(suggestion) : null;
    if (answer === "not") return this._answerNot(person, suggestion, guess);
    return this._answerLine(ctx, person, suggestion, { answer, target, guess, segments, index });
  }

  _answerNot(person, suggestion, guess) {
    const { noteId, lineKey: key } = suggestion;
    const record = emptyRecord(noteId, key);
    record.rejectionIds = this._reject(
      person,
      noteId,
      suggestion.kind === "sample" && suggestion.speakerId
        ? { speakerId: suggestion.speakerId }
        : { lineKey: key }
    );
    if (guessIsPerson(guess, person) && person.profileId != null) {
      record.previousReview = this.voice.getReview(noteId, key);
      record.reviewed = true;
      this.voice.addReview({
        noteId,
        lineKey: key,
        appProfileId: person.profileId,
        appLabel: guess.name,
        appConfidence: guess.score,
      });
    }
    return { success: true, undoId: this._remember(record) };
  }

  _confirmWithVoiceprint(ctx, noteId, segment, person) {
    const voiceprint = ctx.voiceprintsByLine.get(`${noteId}|${lineKey(segment)}`);
    if (!voiceprint?.embedding) return null;
    const result = this.voiceClips.confirmWithEmbedding({
      noteId,
      person,
      line: { ...asLine(segment), recordingId: voiceprint.recordingId },
      embedding: voiceprint.embedding,
      window: { start: voiceprint.startMs, end: voiceprint.endMs },
    });
    if (!result) return null;
    const failed = () => {
      this._touch();
      this.onPeopleChanged();
    };
    void Promise.resolve(result.written).then((ok) => {
      if (!ok) failed();
    }, failed);
    return {
      profileId: result.profileId,
      clipIds: result.clipId != null ? [result.clipId] : [],
      createdClipIds: result.created ? [result.clipId] : [],
      droppedClips: result.droppedClips,
    };
  }

  async _answerLine(ctx, person, suggestion, { answer, target, guess, segments, index }) {
    const { noteId, lineKey: key } = suggestion;
    const segment = segments[index];
    const next = [...segments];
    next[index] = { ...lockToName(segment, target.name), speakerReviewed: true };
    this._writeTranscript(noteId, next);
    const record = emptyRecord(noteId, key);
    record.previousSegment = segment;
    const existingProfileId = this._existingProfileId(target);
    const clipPerson = { ...target, displayName: target.name, profileId: existingProfileId };
    const result =
      this._confirmWithVoiceprint(ctx, noteId, segment, clipPerson) ??
      (await this.voiceClips.confirm({
        noteId,
        person: clipPerson,
        scope: "line",
        lines: [asLine(segment)],
        otherLines: segments.filter((_, position) => position !== index).map(asLine),
        holdDroppedFiles: true,
      }));
    const profileId = result?.profileId ?? existingProfileId;
    const clipIds = result?.clipIds ?? [];
    record.clipIds = result?.createdClipIds ?? clipIds;
    record.droppedClips = result?.droppedClips ?? result?.heldClips ?? [];
    if (!isSamePerson(person, target, profileId, answer)) {
      record.rejectionIds = this._reject(person, noteId, { lineKey: key });
    }
    if (suggestion.kind === "line" && guess?.profileId != null) {
      record.previousReview = this.voice.getReview(noteId, key);
      record.reviewed = true;
      this.voice.addReview({
        noteId,
        lineKey: key,
        appProfileId: guess?.profileId ?? null,
        appLabel: guess?.name ?? null,
        appConfidence: guess?.score ?? null,
        answerProfileId: profileId,
        answerLabel: target.name,
      });
    }
    if (profileId != null && answer === "yes" && person.email) {
      this.voice.claimEmailRejections(person.email, profileId);
    }
    const openGroup =
      suggestion.kind === "sample" ? this._openGroup(noteId, segment, target) : null;
    return {
      success: true,
      profileId,
      clipIds,
      undoId: this._remember(record),
      ...(openGroup ? { openGroup } : {}),
    };
  }

  _openGroup(noteId, segment, target) {
    if (!segment.speaker) return null;
    const mapping = this.db
      .prepare(
        "SELECT speaker_id, profile_id, display_name FROM speaker_mappings WHERE note_id = ? AND speaker_id = ?"
      )
      .get(noteId, segment.speaker);
    const name = resolvedName(segment, new Map(mapping ? [[segment.speaker, mapping]] : []));
    if (!name || sameName(name, target.name)) return null;
    return { noteId, speakerId: segment.speaker, namedName: name };
  }

  _answerClip(person, suggestion, answer) {
    const clip = Number.isInteger(suggestion.clipId) ? this.voice.getClip(suggestion.clipId) : null;
    if (!clip) {
      this._touch();
      throw personError("clip_not_found");
    }
    if (clip.note_id != null && this.isNoteRecording(clip.note_id)) throw personError("recording");
    const record = emptyRecord(clip.note_id);
    if (!this._clipBelongsTo(clip, person)) {
      this._touch();
      throw personError("clip_not_found");
    }
    if (answer === "not") {
      const held = this.voiceClips.removeClip(clip.id, { hold: true });
      if (held) record.droppedClips = [held];
      return { success: true, clipIds: [], undoId: this._remember(record) };
    }
    const target = this._resolveTarget(person, answer);
    if (!target) throw personError("bad_answer");
    const profileId = answer === "yes" ? clip.profile_id : this._clipTargetProfileId(target, clip);
    if (profileId == null) throw personError("no_voice");
    if (!this.voice.verifyClip(clip.id, { profileId })) {
      this._touch();
      throw personError("clip_not_found");
    }
    if (profileId !== clip.profile_id) {
      this.voiceClips.refreshProfileVoice(profileId);
      this.voiceClips.refreshProfileVoice(clip.profile_id);
    }
    record.clipChange = {
      clipId: clip.id,
      previousProfileId: clip.profile_id,
      previousVerified: clip.verified ?? null,
    };
    return { success: true, profileId, clipIds: [clip.id], undoId: this._remember(record) };
  }

  _clipBelongsTo(clip, person) {
    if (person.isSelf) return clip.profile_id === (this.voice.getSelfProfile()?.id ?? null);
    return person.profileId != null && clip.profile_id === person.profileId;
  }

  _clipTargetProfileId(target, clip) {
    const existing = this._existingProfileId(target);
    if (existing != null) return existing;
    const embedding = toFloat32(clip.embedding);
    if (!embedding) return null;
    return (
      this.voiceClips.ensureProfile({ ...target, displayName: target.name }, embedding)?.id ?? null
    );
  }

  _restoreSegments(noteId, entries) {
    const { segments } = this._readTranscript(noteId);
    const next = [...segments];
    for (const entry of entries) {
      const at = segments.findIndex((segment) => lineKey(segment) === entry.lineKey);
      if (at < 0) throw personError("line_not_found");
      next[at] = entry.previousSegment;
    }
    this._writeTranscript(noteId, next);
  }

  _revertClipChange({ clipId, previousProfileId, previousVerified }) {
    const clip = this.voice.getClip(clipId);
    if (!clip) return;
    this.voice.setClipOwner(clipId, previousProfileId, previousVerified);
    if (clip.profile_id !== previousProfileId) {
      this.voiceClips.refreshProfileVoice(previousProfileId);
      this.voiceClips.refreshProfileVoice(clip.profile_id);
    }
  }

  undoAnswer(undoId) {
    const index = this._undo.findIndex((record) => record.undoId === undoId);
    if (index < 0) return { success: false, error: "undo_not_found" };
    const record = this._undo[index];
    if (record.noteId != null && this.isNoteRecording(record.noteId)) {
      return { success: false, error: "recording" };
    }
    this._undo.splice(index, 1);
    if (!record.droppedClips.every((row) => this.voiceClips.canRestoreClip(row))) {
      this._discard(record);
      return { success: false, error: "cannot_undo" };
    }
    if (!record.droppedClips.every((row) => this.voiceClips.restoreClip(row))) {
      this._discard(record);
      this._touch();
      return { success: false, error: "cannot_undo" };
    }
    const restoring = record.previousSegment
      ? [{ lineKey: record.lineKey, previousSegment: record.previousSegment }]
      : record.movedSegments;
    if (restoring.length > 0) {
      try {
        this._restoreSegments(record.noteId, restoring);
      } catch (error) {
        this._discard(record);
        this._touch();
        return { success: false, error: error.code || error.message };
      }
    }
    for (const clipId of record.clipIds) this.voiceClips.removeClip(clipId);
    if (record.reviewed) {
      this.voice.restoreReview(record.noteId, record.lineKey, record.previousReview);
    }
    for (const rejectionId of record.rejectionIds) this.voice.deleteRejection(rejectionId);
    if (record.clipChange) this._revertClipChange(record.clipChange);
    this._touch();
    return { success: true };
  }

  recordReview({ noteId, line, answer }) {
    if (!Number.isInteger(noteId) || !line) return { success: false };
    const target = answer?.isSelf
      ? { isSelf: true, name: YOU }
      : { name: String(answer?.name || "").trim(), email: normalizeEmail(answer?.email) };
    const answerProfileId = target.isSelf
      ? (this.voice.getSelfProfile()?.id ?? null)
      : Number.isInteger(answer?.profileId)
        ? answer.profileId
        : target.name
          ? (this.database.linkSpeakerProfile(target.name, target.email, null)?.id ?? null)
          : null;
    const key = lineKey(line);
    const guess = this._context().scores.get(`${noteId}|${key}`)?.best ?? null;
    if (guess?.profileId == null) return { success: true };
    this.voice.addReview({
      noteId,
      lineKey: key,
      appProfileId: guess.profileId,
      appLabel: guess.name ?? null,
      appConfidence: guess.score ?? null,
      answerProfileId,
      answerLabel: target.name || null,
    });
    this._touch();
    return { success: true };
  }

  removeClip(clipId) {
    const clip = this.voiceClips.removeClip(clipId);
    this._touch();
    return { success: Boolean(clip) };
  }

  readClip(clipId) {
    const result = this.voiceClips.readClip(clipId);
    if (!result) return null;
    return { mimeType: "audio/ogg", data: result.data };
  }

  deletePerson(key) {
    const ctx = this._context();
    const person = ctx.people.find((entry) => entry.key === key);
    if (!person || person.profileId == null) return { success: false, error: "person_not_found" };
    const notes = this.db
      .prepare("SELECT DISTINCT note_id FROM speaker_mappings WHERE profile_id = ?")
      .all(person.profileId)
      .map((row) => row.note_id);
    const result = this.database.deleteSpeakerProfile(person.profileId);
    this._touch();
    this.voiceClips.removeFiles(result?.clipFiles ?? []);
    for (const noteId of notes) this.onNoteChanged(noteId, this.database.getNote(noteId));
    return { success: Boolean(result?.deleted) };
  }

  merge(fromKey, intoKey) {
    const ctx = this._context();
    const from = ctx.people.find((entry) => entry.key === fromKey);
    const into = ctx.people.find((entry) => entry.key === intoKey);
    if (!from || !into || from.key === into.key)
      return { success: false, error: "person_not_found" };
    if (from.profileId == null || into.profileId == null) {
      return { success: false, error: "no_voice" };
    }
    const profile = this.database.mergeSpeakerProfilesById(into.profileId, from.profileId);
    this._touch();
    return { success: true, profileId: profile?.id ?? into.profileId };
  }

  recordingInfo(noteId) {
    const retentionDays = this.getRetentionDays();
    const recordings = this.recordings.listForNote(noteId).map((manifest) => ({
      id: manifest.id,
      createdAt: manifest.createdAt,
      status: manifest.status,
      expiresAt: this.recordings.expiresAt(manifest, retentionDays),
      sources: Object.keys(manifest.tracks || {}),
    }));
    return { retentionDays, recordings };
  }

  async lineAudio(noteId, line, nextLine = null) {
    if (!Number.isInteger(noteId) || !line || !line.source) return null;
    const manifests = this.recordings.listForNote(noteId);
    const manifest = manifestForLine(manifests, line);
    if (!manifest || !manifest.tracks?.[line.source]) return null;
    const nextStart =
      nextLine &&
      nextLine.source === line.source &&
      manifestForLine(manifests, nextLine) === manifest
        ? nextLine.timestamp
        : null;
    const startEpoch = toEpoch(manifest, line.timestamp);
    const endEpoch = toEpoch(manifest, line.end);
    const range =
      startEpoch != null && endEpoch != null && endEpoch > startEpoch
        ? { start: startEpoch, end: endEpoch }
        : lineEpochRange(manifest, line, nextStart);
    if (!range) return null;
    const start = range.start - LINE_MARGIN_MS;
    const end = Math.min(range.end + LINE_MARGIN_MS, range.start + MAX_LINE_AUDIO_MS);
    const window = trackRange(manifest, line.source, start, end);
    if (!window) return null;
    const data = await this.recordings.readRange(
      noteId,
      manifest.id,
      line.source,
      window.offsetMs,
      window.durationMs,
      { format: "wav" }
    );
    if (!data || data.length === 0) return null;
    return { mimeType: "audio/wav", data, durationMs: window.durationMs };
  }
}

module.exports = { PeopleService, SELF_KEY, profileKey };

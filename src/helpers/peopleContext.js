const { EMBEDDING_VERSION } = require("../constants/speakerDetection.json");
const { buildPeople, lineKey, prepareNote, sortPeople } = require("./peopleDirectory");
const { cosine } = require("./voiceMatcher");
const { ScoreMatrix, matrixVoices } = require("./scoreMatrix");
const { noteViews } = require("./voiceQueue");

const NO_KEYS = new Set();
const ROW_PAGE = 2000;
const EMBEDDING_CHUNK = 1000;
const NOTE_FIELDS = ["title", "created_at", "participants", "transcript", "folder_id", "space_id"];

const trackKey = (noteId, recordingId, source) => `${noteId}|${recordingId}|${source}`;

function indexClips(clips) {
  const byTrack = new Map();
  for (const clip of clips) {
    const key = trackKey(clip.note_id, clip.recording_id, clip.source);
    const list = byTrack.get(key) ?? [];
    list.push(clip);
    byTrack.set(key, list);
  }
  return (noteId, recordingId, source, startMs, endMs, origin = null) =>
    (byTrack.get(trackKey(noteId, recordingId, source)) ?? []).some(
      (clip) =>
        (!origin || clip.origin === origin) && clip.start_ms < endMs && clip.end_ms > startMs
    );
}

function indexRejections(rows) {
  const byPerson = new Map();
  for (const row of rows) {
    const key = `${row.person_key}|${row.note_id}`;
    const list = byPerson.get(key) ?? [];
    list.push(row);
    byPerson.set(key, list);
  }
  return (personKeys, noteId, { lineKey: key = null, speakerId = null } = {}) =>
    (Array.isArray(personKeys) ? personKeys : [personKeys]).filter(Boolean).some((personKey) =>
      (byPerson.get(`${personKey}|${noteId}`) ?? []).some((row) => {
        if (key && row.line_key === key) return true;
        return Boolean(speakerId && row.speaker_id === speakerId && !row.line_key);
      })
    );
}

function indexReviews(reviews) {
  const byNote = new Map();
  const byLine = new Map();
  for (const review of reviews) {
    const keys = byNote.get(review.note_id) ?? new Set();
    keys.add(review.line_key);
    byNote.set(review.note_id, keys);
    byLine.set(`${review.note_id}|${review.line_key}`, review);
  }
  return {
    reviewedKeys: (noteId) => byNote.get(noteId) ?? NO_KEYS,
    reviewOf: (noteId, key) => byLine.get(`${noteId}|${key}`) ?? null,
  };
}

function groupBy(rows, keyOf) {
  const grouped = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(row);
  }
  return grouped;
}

function sameFields(a, b) {
  return NOTE_FIELDS.every((field) => a[field] === b[field]);
}

function reuseGroups(previous, rows, keyOf) {
  const next = new Map();
  for (const [key, list] of groupBy(rows, keyOf)) {
    const signature = JSON.stringify(list);
    const old = previous.get(key);
    next.set(key, old && old.signature === signature ? old : { signature, list });
  }
  return next;
}

class PeopleContext {
  constructor({ db, voice, recordings, similarity = cosine, version = EMBEDDING_VERSION }) {
    this.db = db;
    this.voice = voice;
    this.recordings = recordings;
    this.similarity = similarity;
    this.version = version;
    this.matrix = new ScoreMatrix({ similarity });
    this.notes = new Map();
    this.lineKeys = new WeakMap();
    this.mappings = new Map();
    this.manifests = null;
    this.clipEmbeddings = new Map();
    this.voiceprintStamp = null;
    this.voiceprintRows = new Map();
    this.voiceprintsByLine = new Map();
    this.views = new Map();
  }

  _loadNotes() {
    const rows = this.db
      .prepare(
        "SELECT id, title, created_at, participants, transcript, folder_id, space_id FROM notes WHERE deleted_at IS NULL AND transcript IS NOT NULL AND transcript != '' ORDER BY created_at DESC"
      )
      .all();
    const next = new Map();
    const notes = rows.map((row) => {
      const old = this.notes.get(row.id);
      const entry = old && sameFields(old.row, row) ? old : { row, note: prepareNote(row) };
      next.set(row.id, entry);
      return entry.note;
    });
    this.notes = next;
    return notes;
  }

  _keysOf(note) {
    let keys = this.lineKeys.get(note);
    if (!keys) {
      keys = new Set(note.transcript.filter(Boolean).map((seg) => lineKey(seg)));
      this.lineKeys.set(note, keys);
    }
    return keys;
  }

  _loadMappings() {
    this.mappings = reuseGroups(
      this.mappings,
      this.db
        .prepare(
          "SELECT note_id, speaker_id, profile_id, display_name FROM speaker_mappings ORDER BY rowid"
        )
        .all(),
      (row) => row.note_id
    );
    for (const entry of this.mappings.values()) {
      entry.map ??= new Map(entry.list.map((row) => [row.speaker_id, row]));
    }
    return new Map([...this.mappings].map(([noteId, entry]) => [noteId, entry.map]));
  }

  _loadManifests(reload) {
    if (reload || !this.manifests) {
      this.manifests = reuseGroups(
        this.manifests ?? new Map(),
        this.recordings.listAll(),
        (manifest) => manifest.noteId
      );
    }
    return new Map([...this.manifests].map(([noteId, entry]) => [noteId, entry.list]));
  }

  _loadClips() {
    const refs = this.voice.clipRefs(this.version);
    const missing = refs.map((ref) => ref.id).filter((id) => !this.clipEmbeddings.has(id));
    const fetched = missing.length > 0 ? this.voice.clipEmbeddingsById(missing) : new Map();
    const next = new Map();
    const byProfile = new Map();
    for (const ref of refs) {
      const embedding = this.clipEmbeddings.has(ref.id)
        ? this.clipEmbeddings.get(ref.id)
        : (fetched.get(ref.id) ?? null);
      next.set(ref.id, embedding);
      if (!embedding) continue;
      const list = byProfile.get(ref.profile_id) ?? [];
      list.push({ id: ref.id, embedding });
      byProfile.set(ref.profile_id, list);
    }
    this.clipEmbeddings = next;
    return byProfile;
  }

  *_voiceprintSteps() {
    const stamp = this.voice.lineVoiceprintStamp(this.version);
    if (stamp === this.voiceprintStamp) return;
    const next = new Map();
    const missing = [];
    let after = 0;
    for (;;) {
      const rows = this.voice.lineVoiceprintRows(this.version, { after, limit: ROW_PAGE });
      for (const row of rows) {
        const old = this.voiceprintRows.get(row.rowid);
        if (old && old.lineKey === row.line_key && old.noteId === row.note_id) {
          next.set(row.rowid, old);
        } else {
          next.set(row.rowid, null);
          missing.push(row);
        }
      }
      if (rows.length < ROW_PAGE) break;
      after = rows[rows.length - 1].rowid;
      yield;
    }
    for (let i = 0; i < missing.length; i += EMBEDDING_CHUNK) {
      yield;
      const chunk = missing.slice(i, i + EMBEDDING_CHUNK);
      const fetched = this.voice.lineVoiceprintEmbeddings(chunk.map((row) => row.rowid));
      for (const row of chunk) {
        const embedding = fetched.get(row.rowid);
        if (!embedding) continue;
        next.set(row.rowid, {
          noteId: row.note_id,
          recordingId: row.recording_id,
          lineKey: row.line_key,
          source: row.source,
          startMs: row.start_ms,
          endMs: row.end_ms,
          words: row.words,
          speechMs: row.speech_ms,
          embedding,
        });
      }
    }
    this.voiceprintRows = next;
    this.voiceprintStamp = stamp;
  }

  _loadVoiceprints() {
    const steps = this._voiceprintSteps();
    while (!steps.next().done);
  }

  async prepare(slicer) {
    for (const note of this._loadNotes()) {
      this._keysOf(note);
      if (!(await slicer.pause())) return false;
    }
    const steps = this._voiceprintSteps();
    while (!steps.next().done) {
      if (!(await slicer.pause())) return false;
    }
    return true;
  }

  _currentVoiceprints() {
    const byLine = new Map();
    for (const voiceprint of this.voiceprintRows.values()) {
      if (!voiceprint) continue;
      const note = this.notes.get(voiceprint.noteId)?.note;
      if (!note || !this._keysOf(note).has(voiceprint.lineKey)) continue;
      byLine.set(`${voiceprint.noteId}|${voiceprint.lineKey}`, voiceprint);
    }
    return byLine;
  }

  _viewsOf(voices, manifestsByNote, mappingsByNote) {
    const voicesKey = voices
      .map((voice) => `${voice.key}|${voice.profileId}|${voice.name}|${voice.isSelf ? 1 : 0}`)
      .join("\n");
    const seen = new Set();
    const viewsOf = (note) => {
      const manifests = manifestsByNote.get(note.id) || [];
      const mappings = mappingsByNote.get(note.id) || null;
      const cached = this.views.get(note.id);
      seen.add(note.id);
      if (
        cached &&
        cached.note === note &&
        cached.manifests === manifests &&
        cached.mappings === mappings &&
        cached.voicesKey === voicesKey
      ) {
        return cached.views;
      }
      const views = noteViews(note, {
        manifestsByNote: new Map([[note.id, manifests]]),
        mappingsByNote: mappings ? new Map([[note.id, mappings]]) : new Map(),
        voices,
      });
      this.views.set(note.id, { note, manifests, mappings, voicesKey, views });
      return views;
    };
    for (const noteId of [...this.views.keys()]) {
      if (!this.notes.has(noteId)) this.views.delete(noteId);
    }
    return viewsOf;
  }

  refresh(options) {
    const steps = this.refreshSteps(options);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  *refreshSteps({
    retentionDays = 30,
    reloadManifests = false,
    isNoteRecording = () => false,
  } = {}) {
    const notes = this._loadNotes();
    yield;
    const mappingsByNote = this._loadMappings();
    const manifestsByNote = this._loadManifests(
      typeof reloadManifests === "function" ? reloadManifests() : reloadManifests
    );
    const clipsByProfile = this._loadClips();
    this._loadVoiceprints();
    yield;
    const profiles = this.db
      .prepare("SELECT id, display_name, email, is_self FROM speaker_profiles")
      .all();
    const people = sortPeople(
      buildPeople({
        profiles,
        states: this.voice.voiceStates(this.version),
        notes,
        mappingsByNote,
        manifestsByNote,
        retentionDays,
      })
    );
    const voices = people.map((person) => {
      const clips = person.profileId != null ? (clipsByProfile.get(person.profileId) ?? []) : [];
      return {
        key: person.key,
        profileId: person.profileId,
        name: person.name,
        email: person.email,
        isSelf: person.isSelf,
        clipEmbeddings: clips.map((clip) => clip.embedding),
        clipIds: clips.map((clip) => clip.id),
      };
    });
    yield;
    const voiceprintsByLine = this._currentVoiceprints();
    const lines = new Map(
      [...voiceprintsByLine].map(([id, voiceprint]) => [id, voiceprint.embedding])
    );
    yield;
    this.matrix.sync({ lines, voices: matrixVoices(voices) });
    yield;
    const scores = this.matrix.scores();
    const covered = indexClips(this.voice.allClips());
    const matrix = this.matrix;
    return {
      people,
      notes,
      noteById: new Map(notes.map((note) => [note.id, note])),
      voiceprintsByLine,
      scores,
      queue: {
        notes,
        mappingsByNote,
        manifestsByNote,
        voiceprintsByLine,
        scores,
        personScore: (id, key) => matrix.score(id, key),
        viewsOf: this._viewsOf(voices, manifestsByNote, mappingsByNote),
        openMemo: new Map(),
        analysed: new Map(),
        voices,
        similarity: this.similarity,
        isNoteRecording,
        unverifiedClips: this.voice.unverifiedClips(),
        isRejected: indexRejections(this.voice.allRejections()),
        ...indexReviews(this.voice.allReviews()),
        hasClip: (noteId, recordingId, source, startMs, endMs) =>
          covered(noteId, recordingId, source, startMs, endMs),
        hasLineClip: (noteId, recordingId, source, startMs, endMs) =>
          covered(noteId, recordingId, source, startMs, endMs, "line"),
      },
    };
  }
}

function buildPeopleContext({ db, voice, recordings, retentionDays, similarity, isNoteRecording }) {
  return new PeopleContext({ db, voice, recordings, similarity }).refresh({
    retentionDays,
    reloadManifests: true,
    isNoteRecording,
  });
}

module.exports = { PeopleContext, buildPeopleContext };

const { EMBEDDING_VERSION } = require("../constants/speakerDetection.json");
const { buildPeople, prepareNote, sortPeople } = require("./peopleDirectory");
const { toFloat32 } = require("./voiceMatcher");
const { scoreLines } = require("./voiceQueue");

const NO_KEYS = new Set();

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
  return (personKeys, noteId, { lineKey = null, speakerId = null } = {}) =>
    (Array.isArray(personKeys) ? personKeys : [personKeys]).filter(Boolean).some((key) =>
      (byPerson.get(`${key}|${noteId}`) ?? []).some((row) => {
        if (lineKey && row.line_key === lineKey) return true;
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
    reviewOf: (noteId, lineKey) => byLine.get(`${noteId}|${lineKey}`) ?? null,
  };
}

function loadProfiles(db, clipsByProfile) {
  return db
    .prepare(
      "SELECT id, display_name, email, embedding, embedding_version, is_self FROM speaker_profiles"
    )
    .all()
    .map((profile) => ({
      id: profile.id,
      display_name: profile.display_name,
      email: profile.email,
      is_self: profile.is_self,
      voice: profile.embedding_version === EMBEDDING_VERSION ? toFloat32(profile.embedding) : null,
      clipEmbeddings: clipsByProfile.get(profile.id) ?? [],
    }));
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

function buildPeopleContext({ db, voice, recordings, retentionDays, similarity, isNoteRecording }) {
  const profiles = loadProfiles(db, voice.clipEmbeddingsByProfile(EMBEDDING_VERSION));
  const notes = db
    .prepare(
      "SELECT id, title, created_at, participants, transcript, folder_id, space_id FROM notes WHERE deleted_at IS NULL AND transcript IS NOT NULL AND transcript != '' ORDER BY created_at DESC"
    )
    .all()
    .map(prepareNote);
  const mappingsByNote = new Map();
  for (const row of db
    .prepare("SELECT note_id, speaker_id, profile_id, display_name FROM speaker_mappings")
    .all()) {
    if (!mappingsByNote.has(row.note_id)) mappingsByNote.set(row.note_id, new Map());
    mappingsByNote.get(row.note_id).set(row.speaker_id, row);
  }
  const manifestsByNote = groupBy(recordings.listAll(), (manifest) => manifest.noteId);
  const people = sortPeople(
    buildPeople({
      profiles,
      states: voice.voiceStates(EMBEDDING_VERSION),
      notes,
      mappingsByNote,
      manifestsByNote,
      retentionDays,
    })
  );
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  const voices = people.map((person) => ({
    key: person.key,
    profileId: person.profileId,
    name: person.name,
    email: person.email,
    isSelf: person.isSelf,
    clipEmbeddings:
      person.profileId != null ? (profileById.get(person.profileId)?.clipEmbeddings ?? []) : [],
  }));
  const voiceprints = voice.lineVoiceprints(EMBEDDING_VERSION);
  const voiceprintsByLine = new Map(
    voiceprints.map((voiceprint) => [`${voiceprint.noteId}|${voiceprint.lineKey}`, voiceprint])
  );
  const scores = scoreLines(voiceprints, voices, similarity);
  const covered = indexClips(voice.allClips());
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
      voices,
      similarity,
      isNoteRecording,
      unverifiedClips: voice.unverifiedClips(),
      isRejected: indexRejections(voice.allRejections()),
      ...indexReviews(voice.allReviews()),
      hasClip: (noteId, recordingId, source, startMs, endMs) =>
        covered(noteId, recordingId, source, startMs, endMs),
      hasLineClip: (noteId, recordingId, source, startMs, endMs) =>
        covered(noteId, recordingId, source, startMs, endMs, "line"),
    },
  };
}

module.exports = { buildPeopleContext };

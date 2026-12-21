const {
  emailKey,
  isHeard,
  lineKey,
  normalizeName,
  prepareNote,
  timedLines,
} = require("./peopleDirectory");
const { GROUP_MIN_LINES, HINT_MARGIN, MOVE_AFTER_YES, isUseful, namedOf } = require("./voiceQueue");

const SAMPLE_COUNT = 2;
const NO_KEYS = new Set();

const sameName = (a, b) => Boolean(a) && normalizeName(a) === normalizeName(b);
const wordCount = (text) =>
  String(text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;

function clearPick(score) {
  const best = score?.best;
  if (!best || score.margin == null || score.margin < HINT_MARGIN) return null;
  return { key: best.key, profileId: best.profileId, name: best.name };
}

function isPerson(named, voice) {
  if (!named || !voice) return false;
  if (named.profileId != null && voice.profileId != null) {
    return named.profileId === voice.profileId;
  }
  return sameName(named.name, voice.name);
}

function analyse(note, ctx) {
  const noteId = note.id;
  const manifests = ctx.manifestsByNote?.get(noteId) || [];
  if (manifests.length === 0) return { note, lines: [] };
  const mappings = ctx.mappingsByNote?.get(noteId) || new Map();
  const reviewed = ctx.reviewedKeys ? ctx.reviewedKeys(noteId) : NO_KEYS;
  const hasLineClip = ctx.hasLineClip || (() => false);
  const env = { voices: ctx.voices || [] };
  const lines = timedLines(note, manifests).map((entry) => {
    const { seg } = entry;
    const key = lineKey(seg);
    const id = `${noteId}|${key}`;
    const voiceprint = ctx.voiceprintsByLine?.get(id) ?? null;
    const text = seg.text || "";
    const speechMs = voiceprint?.speechMs ?? entry.durationMs;
    return {
      entry,
      seg,
      key,
      named: namedOf(seg, mappings, env),
      heard: isHeard(seg, {
        reviewed,
        hasLineClip: () =>
          hasLineClip(noteId, entry.manifest.id, seg.source, entry.start, entry.end),
      }),
      voice: clearPick(ctx.scores?.get(id)),
      speechMs,
      useful: isUseful({ words: voiceprint?.words ?? wordCount(text), speechMs, text }),
    };
  });
  return { note, lines };
}

function noteLines(noteId, ctx) {
  if (ctx.isNoteRecording?.(noteId)) return null;
  const note = (ctx.notes || []).find((entry) => entry.id === noteId);
  return note ? analyse(prepareNote(note), ctx) : null;
}

function voiceKeys(voice, ctx) {
  const entry = (ctx.voices || []).find((candidate) => candidate.key === voice.key);
  return [voice.key, entry?.email ? emailKey(entry.email) : null].filter(Boolean);
}

function answersVoice(review, voice) {
  if (review.answer_profile_id != null) return review.answer_profile_id === voice.profileId;
  return sameName(review.answer_label, voice.name);
}

function verdictFor(noteId, line, voice, ctx) {
  const review = ctx.reviewOf?.(noteId, line.key) ?? null;
  if (review) {
    const answered = review.answer_profile_id != null || Boolean(review.answer_label);
    const guessed =
      review.app_profile_id != null
        ? review.app_profile_id === voice.profileId
        : line.voice?.key === voice.key && answered;
    if (guessed) return answersVoice(review, voice) ? "yes" : "no";
  }
  if (ctx.isRejected?.(voiceKeys(voice, ctx), noteId, { lineKey: line.key })) return "no";
  return null;
}

const bySample = (a, b) =>
  Number(b.useful) - Number(a.useful) || b.speechMs - a.speechMs || a.entry.index - b.entry.index;

function buildGroup({ note, lines }, namedName, ctx) {
  const inGroup = lines.filter((line) => sameName(line.named?.name, namedName));
  const named = inGroup[0]?.named ?? { name: String(namedName ?? "").trim(), profileId: null };
  const members = new Set(inGroup);
  const speakers = new Set(inGroup.map((line) => line.seg.speaker).filter(Boolean));
  const answeredAway = lines.filter(
    (line) => !members.has(line) && line.heard && speakers.has(line.seg.speaker)
  );
  const buckets = new Map();
  for (const line of inGroup) {
    const bucketKey = line.voice?.key ?? null;
    if (!buckets.has(bucketKey)) {
      buckets.set(bucketKey, { voice: line.voice, lines: [], yes: 0, no: 0 });
    }
    buckets.get(bucketKey).lines.push(line);
  }
  for (const bucket of buckets.values()) {
    if (!bucket.voice) continue;
    for (const line of [...inGroup, ...answeredAway]) {
      const verdict = verdictFor(note.id, line, bucket.voice, ctx);
      if (verdict) bucket[verdict] += 1;
    }
  }
  const rank = (bucket) => {
    if (!bucket.voice) return 2;
    return isPerson(named, bucket.voice) ? 0 : 1;
  };
  return {
    noteId: note.id,
    named,
    total: inGroup.length,
    heard: inGroup.filter((line) => line.heard).length,
    buckets: [...buckets.values()]
      .sort((a, b) => rank(a) - rank(b) || b.lines.length - a.lines.length)
      .map(({ voice, lines: bucketLines, yes, no }) => {
        const open = bucketLines.filter((line) => !line.heard);
        return {
          voice,
          lineKeys: open.map((line) => line.key),
          samples: [...open]
            .sort(bySample)
            .slice(0, SAMPLE_COUNT)
            .map((line) => line.key),
          yes,
          no,
          canMove: voice != null && !isPerson(named, voice) && yes >= MOVE_AFTER_YES && no === 0,
        };
      }),
  };
}

function groupVoices(noteId, namedName, ctx = {}) {
  const analysed = noteLines(noteId, ctx);
  return analysed ? buildGroup(analysed, namedName, ctx) : null;
}

function groupMismatches(person, ctx = {}) {
  const self = { key: person.key, profileId: person.profileId ?? null, name: person.name };
  const isSelfVoice = (voice) => voice?.key === person.key;
  const mismatches = [];
  for (const note of ctx.notes || []) {
    if (ctx.isNoteRecording?.(note.id)) continue;
    const analysed = analyse(prepareNote(note), ctx);
    const names = new Map();
    for (const line of analysed.lines) {
      if (line.heard || !line.named || !line.voice) continue;
      if (isSelfVoice(line.voice) === isPerson(line.named, self)) continue;
      const nameKey = normalizeName(line.named.name);
      if (!names.has(nameKey)) names.set(nameKey, line.named.name);
    }
    for (const name of names.values()) {
      const group = buildGroup(analysed, name, ctx);
      const namedForPerson = isPerson(group.named, self);
      for (const bucket of group.buckets) {
        if (!bucket.voice || isPerson(group.named, bucket.voice)) continue;
        if (!namedForPerson && !isSelfVoice(bucket.voice)) continue;
        if (bucket.lineKeys.length < GROUP_MIN_LINES) continue;
        mismatches.push({
          noteId: note.id,
          noteTitle: analysed.note.title,
          namedName: group.named.name,
          soundsLike: { name: bucket.voice.name, profileId: bucket.voice.profileId },
          count: bucket.lineKeys.length,
        });
      }
    }
  }
  return mismatches;
}

function lineHints(noteId, ctx = {}) {
  const analysed = noteLines(noteId, ctx);
  if (!analysed) return [];
  return analysed.lines
    .filter((line) => !line.heard && line.voice && !isPerson(line.named, line.voice))
    .map((line) => ({ lineKey: line.key, name: line.voice.name, profileId: line.voice.profileId }));
}

function bucketForLines(noteId, lineKeys, ctx = {}) {
  const analysed = noteLines(noteId, ctx);
  if (!analysed || lineKeys.length === 0) return null;
  const lines = lineKeys.map((key) => analysed.lines.find((line) => line.key === key));
  if (lines.some((line) => !line?.named)) return null;
  const name = lines[0].named.name;
  if (!lines.every((line) => sameName(line.named.name, name))) return null;
  const group = buildGroup(analysed, name, ctx);
  return (
    group.buckets.find((bucket) => lineKeys.every((key) => bucket.lineKeys.includes(key))) ?? null
  );
}

module.exports = { bucketForLines, groupMismatches, groupVoices, lineHints };

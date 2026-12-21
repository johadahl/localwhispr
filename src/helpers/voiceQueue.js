const { cosine, scorePersonVoice } = require("./voiceMatcher");
const {
  MIN_SUGGESTION_MS,
  certaintyLabel,
  emailKey,
  isHeard,
  isSelfLine,
  lineKey,
  normalizeEmail,
  normalizeName,
  prepareNote,
  resolvedName,
  timedLines,
} = require("./peopleDirectory");

const MIN_USEFUL_WORDS = 6;
const MIN_USEFUL_MS = 3000;
const MISMATCH_MARGIN = 0.05;
const CLOSE_MARGIN = 0.05;
const CHECK_BELOW = 0.6;
const HINT_MARGIN = 0.08;
const GROUP_MIN_LINES = 10;
const MOVE_AFTER_YES = 3;
const MAX_SAME_GROUP_RUN = 2;
const MAX_FILLER_RUN = 3;

const FILLER_WORDS = new Set([
  "mm",
  "mhm",
  "hm",
  "uh",
  "um",
  "yeah",
  "yes",
  "ok",
  "okay",
  "right",
  "sure",
  "so",
  "ja",
  "nej",
  "precis",
  "exakt",
  "okej",
  "jaha",
  "aa",
  "japp",
  "äh",
  "ähm",
  "genau",
  "jo",
  "klar",
  "vale",
  "bueno",
  "sí",
  "si",
  "claro",
  "euh",
  "ouais",
  "oui",
  "non",
  "voilà",
  "bon",
  "ben",
  "allora",
  "sì",
  "certo",
  "esatto",
  "pois",
  "sim",
  "né",
  "pronto",
  "nå",
  "nee",
  "oké",
  "inderdaad",
  "nei",
  "akkurat",
  "ну",
  "так",
  "ага",
  "угу",
  "да",
  "нет",
  "ладно",
  "ок",
  "добре",
  "ні",
  "ґаразд",
]);

function isFillerOnly(text) {
  const tokens = String(text ?? "")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((token) => FILLER_WORDS.has(token));
}

function isUseful({ words, speechMs, text }) {
  return words >= MIN_USEFUL_WORDS && speechMs >= MIN_USEFUL_MS && !isFillerOnly(text);
}

function scoreLines(voiceprints, voices, similarity = cosine) {
  const scorable = (voices || []).filter(
    (voice) => Array.isArray(voice.clipEmbeddings) && voice.clipEmbeddings.length > 0
  );
  const result = new Map();
  for (const voiceprint of voiceprints || []) {
    const picks = scorable.map((voice) => ({
      key: voice.key,
      profileId: voice.profileId,
      name: voice.name,
      score: scorePersonVoice(voiceprint.embedding, voice, similarity),
    }));
    let best = null;
    let runnerUp = null;
    for (const pick of picks) {
      if (!best || pick.score > best.score) {
        runnerUp = best;
        best = pick;
      } else if (!runnerUp || pick.score > runnerUp.score) {
        runnerUp = pick;
      }
    }
    result.set(`${voiceprint.noteId}|${voiceprint.lineKey}`, {
      best,
      runnerUp,
      margin: best && runnerUp ? best.score - runnerUp.score : null,
    });
  }
  return result;
}

const SELF_NAME = "You";
const CLIP_SECTION = "clip";
const LINE_SECTION = "line";

const wordCount = (text) =>
  String(text ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
const keysOf = (entry) => [entry.key, entry.email ? emailKey(entry.email) : null].filter(Boolean);
const sameName = (a, b) => Boolean(a) && normalizeName(a) === normalizeName(b);

function queueEnv(person, ctx) {
  const voices = ctx.voices || [];
  const ownVoice = voices.find((voice) => voice.key === person.key) || null;
  const isNoteRecording = ctx.isNoteRecording || (() => false);
  const notes = (ctx.notes || []).map(prepareNote).filter((note) => !isNoteRecording(note.id));
  return {
    person,
    notes,
    noteById: new Map(notes.map((note) => [note.id, note])),
    mappingsByNote: ctx.mappingsByNote || new Map(),
    manifestsByNote: ctx.manifestsByNote || new Map(),
    voiceprintsByLine: ctx.voiceprintsByLine || new Map(),
    scores: ctx.scores || new Map(),
    isRejected: ctx.isRejected || (() => false),
    reviewedKeys: ctx.reviewedKeys || (() => new Set()),
    hasLineClip: ctx.hasLineClip || (() => false),
    hasClip: ctx.hasClip || (() => false),
    similarity: ctx.similarity ?? cosine,
    voices,
    ownVoice,
    hasVoice: Boolean(ownVoice?.clipEmbeddings?.length),
    keys: keysOf(person),
    otherKeys: voices.filter((voice) => voice.key !== person.key).flatMap(keysOf),
    unverifiedClips:
      person.profileId == null
        ? []
        : (ctx.unverifiedClips || []).filter((clip) => clip.profile_id === person.profileId),
    viewsByNote: new Map(),
  };
}

function voiceNamed(env, name) {
  return env.voices.find((voice) => sameName(voice.name, name)) || null;
}

function namedOf(seg, mappings, env) {
  const name = resolvedName(seg, mappings);
  if (name) {
    const mapping = seg.speaker ? mappings.get(seg.speaker) : null;
    const mapped =
      mapping?.profile_id != null && sameName(mapping.display_name, name)
        ? mapping.profile_id
        : null;
    return { name, profileId: mapped ?? voiceNamed(env, name)?.profileId ?? null };
  }
  if (isSelfLine(seg, mappings)) {
    const self = env.voices.find((voice) => voice.isSelf);
    return { name: SELF_NAME, profileId: self?.profileId ?? null };
  }
  return null;
}

function namesPerson(seg, named, mappings, person) {
  if (person.isSelf) return isSelfLine(seg, mappings);
  if (!named) return false;
  if (named.profileId != null && person.profileId != null) {
    return named.profileId === person.profileId;
  }
  return sameName(named.name, person.name);
}

function contextLine(seg, mappings, env) {
  if (!seg) return null;
  return { name: namedOf(seg, mappings, env)?.name ?? null, text: seg.text || "" };
}

function viewsFor(note, env) {
  if (env.viewsByNote.has(note.id)) return env.viewsByNote.get(note.id);
  const manifests = env.manifestsByNote.get(note.id) || [];
  const mappings = env.mappingsByNote.get(note.id) || new Map();
  const views =
    manifests.length === 0
      ? []
      : timedLines(note, manifests).map((entry) => {
          const { seg } = entry;
          const key = lineKey(seg);
          const named = namedOf(seg, mappings, env);
          return {
            note,
            entry,
            seg,
            key,
            id: `${note.id}|${key}`,
            named,
            namesPerson: namesPerson(seg, named, mappings, env.person),
            selfLine: isSelfLine(seg, mappings),
            groupKey: `${note.id}|${seg.speaker || seg.source}`,
            context: {
              before: contextLine(note.transcript[entry.index - 1], mappings, env),
              after: contextLine(note.transcript[entry.index + 1], mappings, env),
            },
          };
        });
  env.viewsByNote.set(note.id, views);
  return views;
}

function isOpen(view, env) {
  const { note, entry, seg } = view;
  const covers = (check) => check(note.id, entry.manifest.id, seg.source, entry.start, entry.end);
  const heard = isHeard(seg, {
    reviewed: env.reviewedKeys(note.id),
    hasLineClip: () => covers(env.hasLineClip),
  });
  return !heard && !covers(env.hasClip);
}

function rejectedFor(keys, view, env) {
  return keys.length > 0 && env.isRejected(keys, view.note.id, { lineKey: view.key });
}

function usefulnessOf(view, env) {
  const voiceprint = env.voiceprintsByLine.get(view.id);
  const text = view.seg.text || "";
  const speechMs = voiceprint?.speechMs ?? view.entry.durationMs;
  const words = voiceprint?.words ?? wordCount(text);
  return { useful: isUseful({ words, speechMs, text }), speechMs };
}

function personDetails(voice, name, profileId) {
  return {
    name,
    profileId: profileId ?? null,
    email: voice?.email ?? null,
    isSelf: Boolean(voice?.isSelf),
  };
}

function namedAlternative(view, env) {
  const { named } = view;
  if (!named || view.namesPerson) return null;
  const voice =
    (named.profileId != null && env.voices.find((entry) => entry.profileId === named.profileId)) ||
    voiceNamed(env, named.name);
  return personDetails(voice, named.name, named.profileId);
}

function voiceAlternative(score, env) {
  const pick = [score?.best, score?.runnerUp].find(
    (entry) => entry && entry.key !== env.person.key
  );
  if (!pick) return null;
  const voice = env.voices.find((entry) => entry.key === pick.key);
  return personDetails(voice, pick.name, pick.profileId);
}

function tierOf(view, score, own, personKey) {
  const { best, margin } = score;
  const isBest = best.key === personKey;
  const mismatch = margin == null ? own >= CHECK_BELOW : margin >= MISMATCH_MARGIN;
  if (view.named && !view.namesPerson && isBest && mismatch) return 1;
  if (isBest && (!view.named || (margin != null && margin < CLOSE_MARGIN))) return 2;
  if (!isBest && own >= best.score - CLOSE_MARGIN) return 2;
  if (view.namesPerson && own < CHECK_BELOW) return 3;
  return null;
}

function lineFields(view) {
  const { note, entry, seg } = view;
  return {
    noteId: note.id,
    noteTitle: note.title,
    noteDate: note.date,
    recordingId: entry.manifest.id,
    line: {
      source: seg.source,
      timestamp: seg.timestamp,
      text: seg.text || "",
      speaker: seg.speaker || null,
      recordingId: entry.manifest.id,
    },
    lineKey: view.key,
    speakerId: seg.speaker || null,
    durationMs: entry.durationMs,
    named: view.named,
    groupKey: view.groupKey,
    context: view.context,
  };
}

function card(
  { id, kind, tier, certainty = null, voiceGuess = null, alternative, useful },
  fields
) {
  return {
    id,
    kind,
    tier,
    ...fields,
    certainty,
    certaintyLabel: certaintyLabel(certainty),
    appProfileId: voiceGuess?.profileId ?? null,
    appLabel: voiceGuess?.name ?? null,
    voiceGuess,
    alternative,
    useful,
  };
}

function lineItem(view, details, env) {
  const { useful, speechMs } = usefulnessOf(view, env);
  return {
    section: LINE_SECTION,
    tier: details.tier,
    margin: details.margin ?? null,
    speechMs,
    noteDate: view.note.date ?? 0,
    index: view.entry.index,
    card: card({ ...details, useful }, lineFields(view)),
  };
}

function tieredItems(views, env) {
  const items = [];
  for (const view of views) {
    const voiceprint = env.voiceprintsByLine.get(view.id);
    const score = env.scores.get(view.id);
    if (!voiceprint || !score?.best) continue;
    const own = scorePersonVoice(voiceprint.embedding, env.ownVoice, env.similarity);
    const tier = tierOf(view, score, own, env.person.key);
    if (!tier || !isOpen(view, env) || rejectedFor(env.keys, view, env)) continue;
    if (tier === 3 && rejectedFor(env.otherKeys, view, env)) continue;
    items.push(
      lineItem(
        view,
        {
          id: `line:${view.id}`,
          kind: "line",
          tier,
          margin: score.margin,
          certainty: own,
          voiceGuess: score.best,
          alternative: tier === 1 ? namedAlternative(view, env) : voiceAlternative(score, env),
        },
        env
      )
    );
  }
  return items;
}

function isInvited(person, note) {
  if (person.isSelf) return true;
  const email = normalizeEmail(person.email);
  return (
    Boolean(email) && note.participants.some((entry) => normalizeEmail(entry?.email) === email)
  );
}

function sampleGroups(views, person) {
  const groups = new Map();
  for (const view of views) {
    if (!person.isSelf && view.selfLine) continue;
    const group = groups.get(view.groupKey) ?? [];
    group.push(view);
    groups.set(view.groupKey, group);
  }
  return [...groups.values()].filter(
    (group) => !person.isSelf || group.every((view) => view.seg.source === "mic")
  );
}

function pickSample(group, env) {
  const candidates = group
    .filter(
      (view) =>
        view.entry.durationMs >= MIN_SUGGESTION_MS &&
        isOpen(view, env) &&
        !rejectedFor(env.keys, view, env) &&
        !rejectedFor(env.otherKeys, view, env)
    )
    .map((view) => ({ view, ...usefulnessOf(view, env) }))
    .sort((a, b) => b.speechMs - a.speechMs || a.view.entry.index - b.view.entry.index);
  return candidates.find((candidate) => candidate.useful) || candidates[0] || null;
}

function sampleItems(note, views, env) {
  if (!isInvited(env.person, note)) return [];
  const items = [];
  for (const group of sampleGroups(views, env.person)) {
    const speakerId = group[0].seg.speaker || null;
    if (speakerId && env.isRejected(env.keys, note.id, { speakerId })) continue;
    const sample = pickSample(group, env);
    if (!sample) continue;
    const { view } = sample;
    const item = lineItem(
      view,
      {
        id: `sample:${view.groupKey}`,
        kind: "sample",
        tier: 0,
        alternative: namedAlternative(view, env),
      },
      env
    );
    item.card.lineCount = group.length;
    items.push(item);
  }
  return items;
}

function clipLine(clip, env) {
  const note = env.noteById.get(clip.note_id);
  if (!note) return null;
  let match = null;
  let matchOverlap = 0;
  for (const view of viewsFor(note, env)) {
    if (view.entry.manifest.id !== clip.recording_id || view.seg.source !== clip.source) continue;
    const overlap =
      Math.min(view.entry.end, clip.end_ms) - Math.max(view.entry.start, clip.start_ms);
    if (overlap > matchOverlap) {
      match = view;
      matchOverlap = overlap;
    }
  }
  return match;
}

function clipItems(env) {
  const items = [];
  for (const clip of env.unverifiedClips) {
    if (clip.note_id != null && !env.noteById.has(clip.note_id)) continue;
    const view = clipLine(clip, env);
    const note = env.noteById.get(clip.note_id);
    const durationMs = clip.end_ms - clip.start_ms;
    const text = clip.text || "";
    const fields = view
      ? lineFields(view)
      : {
          noteId: clip.note_id,
          noteTitle: note?.title ?? null,
          noteDate: note?.date ?? null,
          line: {
            source: clip.source,
            timestamp: null,
            text,
            speaker: null,
            recordingId: clip.recording_id,
          },
          lineKey: null,
          speakerId: null,
          named: null,
          groupKey: `${clip.note_id}|${clip.source}`,
          context: { before: null, after: null },
        };
    const voiceprint = view ? env.voiceprintsByLine.get(view.id) : null;
    const item = card(
      {
        id: `clip:${clip.id}`,
        kind: "clip",
        tier: "unverified",
        certainty: voiceprint
          ? scorePersonVoice(voiceprint.embedding, env.ownVoice, env.similarity)
          : null,
        alternative: view ? voiceAlternative(env.scores.get(view.id), env) : null,
        useful: isUseful({ words: wordCount(text), speechMs: durationMs, text }),
      },
      { ...fields, recordingId: clip.recording_id, durationMs }
    );
    item.clipId = clip.id;
    items.push({ section: CLIP_SECTION, card: item });
  }
  return items;
}

const byMargin = (a, b) => {
  if (a.margin == null || b.margin == null) return (a.margin == null) - (b.margin == null);
  return a.margin - b.margin;
};
const byPosition = (a, b) => b.noteDate - a.noteDate || a.index - b.index;

function sortLineItems(items) {
  const useful = items
    .filter((item) => item.card.useful)
    .sort(
      (a, b) => a.tier - b.tier || byMargin(a, b) || b.speechMs - a.speechMs || byPosition(a, b)
    );
  const rest = items
    .filter((item) => !item.card.useful)
    .sort((a, b) => b.speechMs - a.speechMs || byPosition(a, b))
    .slice(0, MAX_FILLER_RUN);
  return [...useful, ...rest];
}

function repeatsGroup(placed, item) {
  return (
    placed.length >= MAX_SAME_GROUP_RUN &&
    placed.slice(-MAX_SAME_GROUP_RUN).every((entry) => entry.card.groupKey === item.card.groupKey)
  );
}

function extendsFillerRun(placed, item) {
  return (
    !item.card.useful &&
    placed.length >= MAX_FILLER_RUN &&
    placed.slice(-MAX_FILLER_RUN).every((entry) => !entry.card.useful)
  );
}

function spreadRuns(items, recentGroupKeys = []) {
  const remaining = [...items];
  const seeds = recentGroupKeys
    .slice(-MAX_SAME_GROUP_RUN)
    .map((groupKey) => ({ seed: true, card: { groupKey, useful: true } }));
  const placed = [...seeds];
  while (remaining.length > 0) {
    const head = remaining[0];
    const rules = [
      (item) =>
        item.card.useful === head.card.useful &&
        !repeatsGroup(placed, item) &&
        !extendsFillerRun(placed, item),
      (item) => !extendsFillerRun(placed, item),
    ];
    const index =
      rules
        .map((rule) => remaining.findIndex((item) => item.section === head.section && rule(item)))
        .find((found) => found >= 0) ?? 0;
    placed.push(remaining.splice(index, 1)[0]);
  }
  return placed.slice(seeds.length);
}

function queueFor(person, ctx = {}) {
  const env = queueEnv(person, ctx);
  const lineItems = [];
  for (const note of env.notes) {
    const views = viewsFor(note, env);
    if (views.length === 0) continue;
    lineItems.push(...(env.hasVoice ? tieredItems(views, env) : sampleItems(note, views, env)));
  }
  return spreadRuns(
    [...clipItems(env), ...sortLineItems(lineItems)],
    ctx.recentGroupKeys || []
  ).map((item) => item.card);
}

module.exports = {
  CHECK_BELOW,
  CLOSE_MARGIN,
  GROUP_MIN_LINES,
  HINT_MARGIN,
  MAX_FILLER_RUN,
  MAX_SAME_GROUP_RUN,
  MIN_USEFUL_MS,
  MIN_USEFUL_WORDS,
  MISMATCH_MARGIN,
  MOVE_AFTER_YES,
  isFillerOnly,
  isUseful,
  namedOf,
  queueFor,
  scoreLines,
};

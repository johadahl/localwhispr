const { cosine, scorePersonVoice } = require("./voiceMatcher");
const { countWords } = require("./wordCount");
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
    .normalize("NFC")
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

const keysOf = (entry) => [entry.key, entry.email ? emailKey(entry.email) : null].filter(Boolean);
const sameName = (a, b) => Boolean(a) && normalizeName(a) === normalizeName(b);

function sharedEnv(ctx) {
  const isNoteRecording = ctx.isNoteRecording || (() => false);
  const notes = (ctx.notes || []).map(prepareNote).filter((note) => !isNoteRecording(note.id));
  const voices = ctx.voices || [];
  return {
    notes,
    noteById: new Map(notes.map((note) => [note.id, note])),
    mappingsByNote: ctx.mappingsByNote || new Map(),
    manifestsByNote: ctx.manifestsByNote || new Map(),
    voiceprintsByLine: ctx.voiceprintsByLine || new Map(),
    scores: ctx.scores || new Map(),
    personScore: ctx.personScore || null,
    isRejected: ctx.isRejected || (() => false),
    reviewedKeys: ctx.reviewedKeys || (() => new Set()),
    hasLineClip: ctx.hasLineClip || (() => false),
    hasClip: ctx.hasClip || (() => false),
    similarity: ctx.similarity ?? cosine,
    voices,
    viewsOf: ctx.viewsOf || null,
    viewsByNote: new Map(),
    openMemo: ctx.openMemo || new Map(),
  };
}

function personEnv(person, shared, ctx) {
  const ownVoice = shared.voices.find((voice) => voice.key === person.key) || null;
  return {
    ...shared,
    person,
    ownVoice,
    hasVoice: Boolean(ownVoice?.clipEmbeddings?.length),
    keys: keysOf(person),
    otherKeys: shared.voices.filter((voice) => voice.key !== person.key).flatMap(keysOf),
    unverifiedClips:
      person.profileId == null
        ? []
        : (ctx.unverifiedClips || []).filter((clip) => clip.profile_id === person.profileId),
  };
}

function queueEnv(person, ctx) {
  return personEnv(person, sharedEnv(ctx), ctx);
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

function namesPersonOf(view, person) {
  return namesPerson(view.seg, view.named, view.mappings, person);
}

function contextLine(seg, mappings, env) {
  if (!seg) return null;
  return { name: namedOf(seg, mappings, env)?.name ?? null, text: seg.text || "" };
}

function buildViews(note, manifests, mappings, voices) {
  if (!manifests || manifests.length === 0) return [];
  const env = { voices };
  return timedLines(note, manifests).map((entry) => {
    const { seg } = entry;
    const key = lineKey(seg);
    return {
      note,
      entry,
      seg,
      key,
      id: `${note.id}|${key}`,
      named: namedOf(seg, mappings, env),
      mappings,
      selfLine: isSelfLine(seg, mappings),
      groupKey: `${note.id}|${seg.speaker || seg.source}`,
      context: {
        before: contextLine(note.transcript[entry.index - 1], mappings, env),
        after: contextLine(note.transcript[entry.index + 1], mappings, env),
      },
    };
  });
}

function noteViews(note, ctx) {
  return buildViews(
    note,
    ctx.manifestsByNote?.get(note.id) || [],
    ctx.mappingsByNote?.get(note.id) || new Map(),
    ctx.voices || []
  );
}

function viewsFor(note, env) {
  if (env.viewsOf) return env.viewsOf(note);
  if (env.viewsByNote.has(note.id)) return env.viewsByNote.get(note.id);
  const views = noteViews(note, env);
  env.viewsByNote.set(note.id, views);
  return views;
}

function isOpen(view, env) {
  const memo = env.openMemo.get(view);
  if (memo !== undefined) return memo;
  const { note, entry, seg } = view;
  const covers = (check) => check(note.id, entry.manifest.id, seg.source, entry.start, entry.end);
  const heard = isHeard(seg, {
    reviewed: env.reviewedKeys(note.id),
    hasLineClip: () => covers(env.hasLineClip),
  });
  const open = !heard && !covers(env.hasClip);
  env.openMemo.set(view, open);
  return open;
}

function rejectedFor(keys, view, env) {
  return keys.length > 0 && env.isRejected(keys, view.note.id, { lineKey: view.key });
}

function textOf(view) {
  if (!view.textInfo) {
    const text = view.seg.text || "";
    view.textInfo = { words: countWords(text), filler: isFillerOnly(text) };
  }
  return view.textInfo;
}

function viewUsefulness(view, voiceprintsByLine) {
  const voiceprint = voiceprintsByLine.get(view.id);
  const speechMs = voiceprint?.speechMs ?? view.entry.durationMs;
  const text = textOf(view);
  return {
    useful: text.words >= MIN_USEFUL_WORDS && speechMs >= MIN_USEFUL_MS && !text.filler,
    speechMs,
  };
}

function usefulnessOf(view, env) {
  return viewUsefulness(view, env.voiceprintsByLine);
}

function personDetails(voice, name, profileId) {
  return {
    name,
    profileId: profileId ?? null,
    email: voice?.email ?? null,
    isSelf: Boolean(voice?.isSelf),
  };
}

function namedAlternative(view, names, env) {
  const { named } = view;
  if (!named || names) return null;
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

function ownScore(view, voiceprint, env) {
  const stored = env.personScore ? env.personScore(view.id, env.person.key) : undefined;
  return stored ?? scorePersonVoice(voiceprint.embedding, env.ownVoice, env.similarity);
}

function tierOf(named, names, score, own, personKey) {
  const { best, margin } = score;
  const isBest = best.key === personKey;
  const mismatch = margin == null ? own >= CHECK_BELOW : margin >= MISMATCH_MARGIN;
  if (named && !names && isBest && mismatch) return 1;
  if (isBest && (!named || (margin != null && margin < CLOSE_MARGIN))) return 2;
  if (!isBest && own >= best.score - CLOSE_MARGIN) return 2;
  if (names && own < CHECK_BELOW) return 3;
  return null;
}

function tierCandidate(view, env) {
  const voiceprint = env.voiceprintsByLine.get(view.id);
  const score = env.scores.get(view.id);
  if (!voiceprint || !score?.best) return null;
  const own = ownScore(view, voiceprint, env);
  const names = namesPersonOf(view, env.person);
  const tier = tierOf(view.named, names, score, own, env.person.key);
  if (!tier || !isOpen(view, env) || rejectedFor(env.keys, view, env)) return null;
  if (tier === 3 && rejectedFor(env.otherKeys, view, env)) return null;
  return { score, own, tier, names };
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
    const found = tierCandidate(view, env);
    if (!found) continue;
    const { score, own, tier, names } = found;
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
          alternative:
            tier === 1 ? namedAlternative(view, names, env) : voiceAlternative(score, env),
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
        alternative: namedAlternative(view, namesPersonOf(view, env.person), env),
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
        certainty: voiceprint ? ownScore(view, voiceprint, env) : null,
        alternative: view ? voiceAlternative(env.scores.get(view.id), env) : null,
        useful: true,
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

class HeadHeap {
  constructor() {
    this.nodes = [];
  }

  _less(a, b) {
    return this.nodes[a].at < this.nodes[b].at;
  }

  _swap(a, b) {
    const nodes = this.nodes;
    [nodes[a], nodes[b]] = [nodes[b], nodes[a]];
    nodes[a].pos = a;
    nodes[b].pos = b;
  }

  _up(index) {
    let at = index;
    while (at > 0) {
      const parent = (at - 1) >> 1;
      if (!this._less(at, parent)) break;
      this._swap(at, parent);
      at = parent;
    }
  }

  _down(index) {
    let at = index;
    for (;;) {
      const left = at * 2 + 1;
      const right = left + 1;
      let smallest = at;
      if (left < this.nodes.length && this._less(left, smallest)) smallest = left;
      if (right < this.nodes.length && this._less(right, smallest)) smallest = right;
      if (smallest === at) return;
      this._swap(at, smallest);
      at = smallest;
    }
  }

  push(node) {
    node.pos = this.nodes.length;
    this.nodes.push(node);
    this._up(node.pos);
  }

  update(node) {
    this._up(node.pos);
    this._down(node.pos);
  }

  remove(node) {
    const last = this.nodes.length - 1;
    const at = node.pos;
    if (at !== last) this._swap(at, last);
    this.nodes.pop();
    if (at < this.nodes.length) this.update(this.nodes[at]);
  }

  first(skipGroup) {
    const [top, left, right] = [this.nodes[0], this.nodes[1], this.nodes[2]];
    if (!top) return null;
    if (skipGroup == null || top.groupKey !== skipGroup) return top;
    if (left && right) return left.at < right.at ? left : right;
    return left || right || null;
  }
}

function itemClasses(items) {
  const classes = new Map();
  items.forEach((item, at) => {
    const classKey = `${item.section}|${item.card.useful ? 1 : 0}`;
    let entry = classes.get(classKey);
    if (!entry) {
      entry = {
        section: item.section,
        useful: Boolean(item.card.useful),
        heap: new HeadHeap(),
        groups: new Map(),
      };
      classes.set(classKey, entry);
    }
    const groupKey = item.card.groupKey;
    let group = entry.groups.get(groupKey);
    if (!group) {
      group = { groupKey, queue: [], next: 0, at };
      entry.groups.set(groupKey, group);
      entry.heap.push(group);
    }
    group.queue.push(at);
  });
  return [...classes.values()];
}

function takeFrom(entry, group) {
  const at = group.queue[group.next];
  group.next += 1;
  if (group.next < group.queue.length) {
    group.at = group.queue[group.next];
    entry.heap.update(group);
  } else {
    entry.heap.remove(group);
  }
  return at;
}

function spreadRuns(items, recentGroupKeys = []) {
  const classes = itemClasses(items);
  const lastGroups = recentGroupKeys.slice(-MAX_SAME_GROUP_RUN);
  const lastUseful = lastGroups.map(() => true);
  const placed = [];
  while (placed.length < items.length) {
    let headClass = null;
    for (const entry of classes) {
      const top = entry.heap.first(null);
      if (top && (!headClass || top.at < headClass.heap.first(null).at)) headClass = entry;
    }
    const blocked =
      lastGroups.length >= MAX_SAME_GROUP_RUN &&
      lastGroups.slice(-MAX_SAME_GROUP_RUN).every((key) => key === lastGroups.at(-1))
        ? lastGroups.at(-1)
        : null;
    const fillerFull =
      lastUseful.length >= MAX_FILLER_RUN &&
      lastUseful.slice(-MAX_FILLER_RUN).every((useful) => !useful);
    const extendsRun = (entry) => !entry.useful && fillerFull;
    let chosen = null;
    let chosenClass = null;
    if (!extendsRun(headClass)) {
      chosen = headClass.heap.first(blocked);
      chosenClass = chosen ? headClass : null;
    }
    if (!chosen) {
      for (const entry of classes) {
        if (entry.section !== headClass.section || extendsRun(entry)) continue;
        const top = entry.heap.first(null);
        if (top && (!chosen || top.at < chosen.at)) {
          chosen = top;
          chosenClass = entry;
        }
      }
    }
    if (!chosen) {
      chosen = headClass.heap.first(null);
      chosenClass = headClass;
    }
    const item = items[takeFrom(chosenClass, chosen)];
    placed.push(item);
    lastGroups.push(item.card.groupKey);
    lastUseful.push(Boolean(item.card.useful));
    if (lastGroups.length > MAX_SAME_GROUP_RUN) lastGroups.shift();
    if (lastUseful.length > MAX_FILLER_RUN) lastUseful.shift();
  }
  return placed;
}

function personLineItems(env) {
  const lineItems = [];
  for (const note of env.notes) {
    const views = viewsFor(note, env);
    if (views.length === 0) continue;
    lineItems.push(...(env.hasVoice ? tieredItems(views, env) : sampleItems(note, views, env)));
  }
  return lineItems;
}

function queueFor(person, ctx = {}) {
  const env = queueEnv(person, ctx);
  return spreadRuns(
    [...clipItems(env), ...sortLineItems(personLineItems(env))],
    ctx.recentGroupKeys || []
  ).map((item) => item.card);
}

function usefulCountsSteps(people, ctx = {}) {
  const shared = sharedEnv(ctx);
  const envs = (people || []).map((person) => personEnv(person, shared, ctx));
  const counts = new Map();
  for (const env of envs) {
    let count = clipItems(env).filter((item) => item.card.useful).length;
    if (!env.hasVoice) {
      count += personLineItems(env).filter((item) => item.card.useful).length;
    }
    counts.set(env.person.key, count);
  }
  const voiced = envs.filter((env) => env.hasVoice);
  const notes = voiced.length === 0 ? [] : shared.notes;
  let index = 0;
  return {
    counts,
    done: () => index >= notes.length,
    step() {
      const note = notes[index++];
      for (const view of viewsFor(note, shared)) {
        const voiceprint = shared.voiceprintsByLine.get(view.id);
        const score = shared.scores.get(view.id);
        if (!voiceprint || !score?.best) continue;
        let useful;
        for (const env of voiced) {
          if (!tierCandidate(view, env)) continue;
          if (useful === undefined) useful = usefulnessOf(view, shared).useful;
          if (useful) counts.set(env.person.key, counts.get(env.person.key) + 1);
        }
      }
    },
  };
}

function usefulCounts(people, ctx = {}) {
  const counting = usefulCountsSteps(people, ctx);
  while (!counting.done()) counting.step();
  return counting.counts;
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
  noteViews,
  queueFor,
  scoreLines,
  spreadRuns,
  usefulCounts,
  usefulCountsSteps,
  viewUsefulness,
};

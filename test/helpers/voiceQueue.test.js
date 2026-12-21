const test = require("node:test");
const assert = require("node:assert/strict");

const {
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
  queueFor: fullQueueFor,
  scoreLines,
  usefulCounts,
} = require("../../src/helpers/voiceQueue.js");
const { lineKey } = require("../../src/helpers/peopleDirectory.js");
const { ScoreMatrix, matrixVoices } = require("../../src/helpers/scoreMatrix.js");
const voiceGroups = require("../../src/helpers/voiceGroups.js");

function matrixCtx(ctx) {
  const lines = new Map(
    [...(ctx.voiceprintsByLine || new Map())].map(([id, voiceprint]) => [id, voiceprint.embedding])
  );
  const matrix = new ScoreMatrix({ similarity: ctx.similarity }).sync({
    lines,
    voices: matrixVoices(ctx.voices),
  });
  return { ...ctx, scores: matrix.scores(), personScore: (id, key) => matrix.score(id, key) };
}

function queueFor(person, ctx = {}) {
  const full = fullQueueFor(person, ctx);
  assert.deepEqual(fullQueueFor(person, matrixCtx(ctx)), full);
  const useful = full.filter((card) => card.useful).length;
  assert.equal(usefulCounts([person], ctx).get(person.key), useful);
  assert.equal(usefulCounts([person], matrixCtx(ctx)).get(person.key), useful);
  return full;
}

const sameOnMatrix =
  (name) =>
  (...args) => {
    const ctx = args.at(-1);
    const full = voiceGroups[name](...args);
    assert.deepEqual(voiceGroups[name](...args.slice(0, -1), matrixCtx(ctx)), full);
    return full;
  };

const axis = (index, dim = 4) => {
  const vector = new Float32Array(dim);
  vector[index] = 1;
  return vector;
};
const INGVAR = axis(0);
const CHARLOTTA = axis(1);
const vp = (noteId, lineKey, embedding) => ({ noteId, lineKey, embedding });
const voiceOf = (key, ...clipEmbeddings) => ({
  key,
  profileId: `p-${key}`,
  name: key,
  email: null,
  isSelf: false,
  clipEmbeddings,
});

test("constants have the specified values", () => {
  assert.deepEqual(
    [MIN_USEFUL_WORDS, MIN_USEFUL_MS, MISMATCH_MARGIN, CLOSE_MARGIN, CHECK_BELOW, HINT_MARGIN],
    [6, 3000, 0.05, 0.05, 0.6, 0.08]
  );
  assert.deepEqual(
    [GROUP_MIN_LINES, MOVE_AFTER_YES, MAX_SAME_GROUP_RUN, MAX_FILLER_RUN],
    [10, 3, 2, 3]
  );
});

test("fillers are not useful", () => {
  assert.equal(isUseful({ words: 1, speechMs: 2000, text: "Mm" }), false);
  assert.equal(isUseful({ words: 6, speechMs: 4000, text: "ja ja precis precis ja ja" }), false);
  assert.equal(
    isUseful({ words: 8, speechMs: 4000, text: "Vi behöver ha en tydlig ägare för det" }),
    true
  );
  assert.equal(
    isUseful({ words: 8, speechMs: 2900, text: "Vi behöver ha en tydlig ägare för det" }),
    false
  );
  assert.equal(isUseful({ words: 5, speechMs: 4000, text: "Vi behöver ha en ägare" }), false);
});

test("isFillerOnly strips punctuation, ignores case and covers other languages", () => {
  assert.equal(isFillerOnly("Okay, right. Sure!"), true);
  assert.equal(isFillerOnly("Äh, genau"), true);
  assert.equal(isFillerOnly("A\u0308h, genau"), true);
  assert.equal(isFillerOnly("Si\u0301, claro"), true);
  assert.equal(isFillerOnly("Ну так, ага"), true);
  assert.equal(isFillerOnly(""), true);
  assert.equal(isFillerOnly("   "), true);
  assert.equal(isFillerOnly("yeah we should ship it"), false);
});

test("scoreLines picks best and runner-up with a margin", () => {
  const s = scoreLines([vp(1, "a", INGVAR)], [voiceOf("i", INGVAR), voiceOf("c", CHARLOTTA)]);
  assert.equal(s.get("1|a").best.key, "i");
  assert.equal(s.get("1|a").best.profileId, "p-i");
  assert.equal(s.get("1|a").runnerUp.key, "c");
  assert.ok(s.get("1|a").margin > 0.5);
});

test("scoreLines with one voice has no margin", () => {
  const score = scoreLines([vp(1, "a", INGVAR)], [voiceOf("i", INGVAR)]).get("1|a");
  assert.equal(score.margin, null);
  assert.equal(score.best.key, "i");
  assert.equal(score.runnerUp, null);
});

test("scoreLines with no voices returns empty picks for every line", () => {
  const score = scoreLines([vp(1, "a", INGVAR)], []).get("1|a");
  assert.deepEqual(score, { best: null, runnerUp: null, margin: null });
});

test("scoreLines skips voices without clips and keeps first on ties", () => {
  const s = scoreLines(
    [vp(1, "a", INGVAR)],
    [voiceOf("empty"), voiceOf("x", INGVAR), voiceOf("y", INGVAR)]
  );
  assert.equal(s.get("1|a").best.key, "x");
  assert.equal(s.get("1|a").runnerUp.key, "y");
  assert.equal(s.get("1|a").margin, 0);
});

test("scoreLines passes an injected similarity through", () => {
  const sim = (_a, clip) => clip.score;
  const s = scoreLines(
    [vp(2, "b", INGVAR)],
    [voiceOf("lo", { score: 0.2 }), voiceOf("hi", { score: 0.9 })],
    sim
  );
  assert.equal(s.get("2|b").best.key, "hi");
  assert.ok(Math.abs(s.get("2|b").margin - 0.7) < 1e-9);
});

const NOTE_ID = 21;
const REC = "rec21";
const T0 = Date.UTC(2026, 11, 21, 9, 0, 0);
const GROUP_SIMS = {
  speaker_0: { c: 0.8, f: 0.2, i: 0.1 },
  speaker_1: { c: 0.2, f: 0.8, i: 0.1 },
  speaker_2: { c: 0.1, f: 0.75, i: 0.2 },
};
const SOUNDS_LIKE_INGVAR = { c: 0.4, f: 0.2, i: 0.8 };

const line = (speaker, t, text, { dur = 6, sims, seg = {} } = {}) => ({
  seg: { source: "system", speaker, timestamp: t, text, recordingId: REC, ...seg },
  dur,
  sims: sims ?? GROUP_SIMS[speaker],
});

const BASE_LINES = [
  line("speaker_0", 0, "Välkomna allihop, vi börjar med en snabb runda"),
  line("speaker_1", 10, "Jag har tittat på datan från förra veckan och den ser bra ut"),
  line("speaker_2", 20, "Vi borde prata om hur vi tar det här vidare", { dur: 8 }),
  line("speaker_0", 30, "Ja precis", { dur: 1.6 }),
  line("speaker_2", 40, "Och vem tar ansvar för nästa steg i planen framåt", { dur: 10 }),
  line("speaker_1", 55, "Det låter som en rimlig plan för oss alla", { dur: 5 }),
];

const PEOPLE = {
  charlotta: { key: "p:1", profileId: 1, name: "Charlotta", email: "charlotta@example.com" },
  filip: { key: "p:2", profileId: 2, name: "Filip", email: "filip@example.com" },
  ingvar: { key: "p:3", profileId: 3, name: "Ingvar", email: "ingvar@example.com" },
};
const INGVAR_PERSON = { ...PEOPLE.ingvar, isSelf: false };

const keyOf = (entry) => lineKey(entry.seg);
const wordCount = (text) => text.trim().split(/\s+/).length;

function build(
  extra = [],
  { ingvarClips = true, otherClips = true, clips = [], lines = null, ...overrides } = {}
) {
  const all = [...(lines ?? BASE_LINES), ...extra];
  const note = {
    id: NOTE_ID,
    title: "Check-in AI inititive",
    created_at: "2026-12-21 09:00:00",
    participants: JSON.stringify([
      { email: "charlotta@example.com", displayName: "Charlotta" },
      { email: "filip@example.com", displayName: "Filip" },
      { email: "ingvar@example.com", displayName: "Ingvar" },
      { email: "me@example.com", displayName: "Me", self: true },
    ]),
    transcript: JSON.stringify(all.map((entry) => entry.seg)),
  };
  const manifest = {
    id: REC,
    noteId: NOTE_ID,
    createdAt: T0,
    startMs: T0,
    lineRanges: Object.fromEntries(
      all.map((entry) => [
        `system|${entry.seg.timestamp.toFixed(2)}`,
        entry.seg.timestamp + entry.dur,
      ])
    ),
    tracks: { system: { firstSampleAt: T0, gaps: [], durationMs: 600000 } },
  };
  const voiceprints = all
    .filter((entry) => entry.dur >= 1.5)
    .map((entry) => ({
      noteId: NOTE_ID,
      recordingId: REC,
      lineKey: keyOf(entry),
      source: "system",
      startMs: T0 + entry.seg.timestamp * 1000,
      endMs: T0 + (entry.seg.timestamp + entry.dur) * 1000,
      words: wordCount(entry.seg.text),
      speechMs: entry.dur * 1000,
      embedding: entry.sims,
    }));
  const voices = [
    { ...PEOPLE.charlotta, isSelf: false, clipEmbeddings: otherClips ? [{ who: "c" }] : [] },
    { ...PEOPLE.filip, isSelf: false, clipEmbeddings: otherClips ? [{ who: "f" }] : [] },
    { ...PEOPLE.ingvar, isSelf: false, clipEmbeddings: ingvarClips ? [{ who: "i" }] : [] },
  ];
  const similarity = (embedding, clip) => embedding?.[clip.who] ?? 0;
  return {
    person: INGVAR_PERSON,
    ctx: {
      notes: [note],
      mappingsByNote: new Map([
        [
          NOTE_ID,
          new Map([
            ["speaker_0", { profile_id: 1, display_name: "Charlotta" }],
            ["speaker_1", { profile_id: 2, display_name: "Filip" }],
            ["speaker_2", { profile_id: 2, display_name: "Filip" }],
          ]),
        ],
      ]),
      manifestsByNote: new Map([[NOTE_ID, [manifest]]]),
      similarity,
      voices,
      voiceprintsByLine: new Map(voiceprints.map((vp) => [`${vp.noteId}|${vp.lineKey}`, vp])),
      scores: scoreLines(voiceprints, voices, similarity),
      unverifiedClips: clips.filter((clip) => clip.origin === "speaker" && !clip.verified),
      hasClip: (noteId, recordingId, source, start, end) =>
        clips.some(
          (clip) =>
            clip.note_id === noteId &&
            clip.recording_id === recordingId &&
            clip.source === source &&
            clip.start_ms < end &&
            clip.end_ms > start
        ),
      ...overrides,
    },
  };
}

const clipRow = (id, profileId, t, dur, text, extra = {}) => ({
  id,
  profile_id: profileId,
  note_id: NOTE_ID,
  recording_id: REC,
  source: "system",
  start_ms: T0 + t * 1000,
  end_ms: T0 + (t + dur) * 1000,
  text,
  origin: "speaker",
  verified: null,
  ...extra,
});

const times = (cards) => cards.map((card) => card.line.timestamp);
const maxRun = (cards, same) => {
  let best = 0;
  let run = 0;
  cards.forEach((card, index) => {
    run = index > 0 && same(cards[index - 1], card) ? run + 1 : 1;
    best = Math.max(best, run);
  });
  return best;
};
const mismatchLine = (t = 70, speaker = "speaker_0") =>
  line(speaker, t, "Jag tror att vi kan landa det här innan jul", { sims: SOUNDS_LIKE_INGVAR });

test("a person with no clips gets one sample per group in their meetings", () => {
  const { person, ctx } = build([], { ingvarClips: false });
  const cards = queueFor(person, ctx);
  assert.deepEqual(
    cards.map((card) => [card.kind, card.tier, card.speakerId, card.line.timestamp]),
    [
      ["sample", 0, "speaker_2", 40],
      ["sample", 0, "speaker_0", 0],
      ["sample", 0, "speaker_1", 10],
    ]
  );
  assert.deepEqual(
    cards.map((card) => card.alternative?.name),
    ["Filip", "Charlotta", "Filip"]
  );
  assert.deepEqual(cards[1].alternative, {
    name: "Charlotta",
    profileId: 1,
    email: "charlotta@example.com",
    isSelf: false,
  });
  assert.deepEqual(cards[1].named, { name: "Charlotta", profileId: 1 });
  assert.ok(cards.every((card) => card.voiceGuess === null && card.useful));
  assert.equal(cards[0].id, `sample:${NOTE_ID}|speaker_2`);
  assert.equal(cards[0].groupKey, `${NOTE_ID}|speaker_2`);
  assert.equal(cards[0].lineCount, 2);
  assert.equal(cards[0].recordingId, REC);
  assert.equal(cards[0].appProfileId, null);
});

test("a group with no useful line offers its longest line last", () => {
  const { person, ctx } = build([], {
    ingvarClips: false,
    lines: [
      ...BASE_LINES.filter((entry) => entry.seg.speaker !== "speaker_0"),
      line("speaker_0", 60, "Ja precis", { dur: 1.6 }),
      line("speaker_0", 70, "Mm okej", { dur: 2.4 }),
      line("speaker_0", 80, "Ja", { dur: 1 }),
    ],
  });
  const cards = queueFor(person, ctx);
  assert.deepEqual(
    cards.map((card) => [card.speakerId, card.line.timestamp, card.useful]),
    [
      ["speaker_2", 40, true],
      ["speaker_1", 10, true],
      ["speaker_0", 70, false],
    ]
  );
});

test("a line named Charlotta that sounds like Ingvar is tier 1 with Charlotta as alternative", () => {
  const mismatch = mismatchLine();
  const { person, ctx } = build([mismatch]);
  const cards = queueFor(person, ctx);
  assert.equal(cards.length, 1);
  const [card] = cards;
  assert.equal(card.id, `line:${NOTE_ID}|${keyOf(mismatch)}`);
  assert.equal(card.kind, "line");
  assert.equal(card.tier, 1);
  assert.deepEqual(card.named, { name: "Charlotta", profileId: 1 });
  assert.deepEqual(card.alternative, {
    name: "Charlotta",
    profileId: 1,
    email: "charlotta@example.com",
    isSelf: false,
  });
  assert.equal(card.voiceGuess.key, "p:3");
  assert.equal(card.voiceGuess.name, "Ingvar");
  assert.equal(card.appProfileId, 3);
  assert.equal(card.useful, true);
  assert.equal(card.groupKey, `${NOTE_ID}|speaker_0`);
  assert.equal(card.lineKey, keyOf(mismatch));
  assert.equal(card.durationMs, 6000);
  assert.equal(card.certaintyLabel, "strong");
  assert.deepEqual(card.context, {
    before: { name: "Filip", text: "Det låter som en rimlig plan för oss alla" },
    after: null,
  });
  assert.equal(queueFor(person, build([mismatch]).ctx)[0].id, card.id);
});

test("close calls are tier 2 with the runner-up as alternative", () => {
  const filipBest = line("speaker_1", 70, "Vi kan nog använda samma mall som förra gången", {
    sims: { c: 0.2, f: 0.7, i: 0.68 },
  });
  const ingvarBest = line("speaker_2", 80, "Jag skickar ut en sammanfattning efter mötet", {
    sims: { c: 0.65, f: 0.3, i: 0.68 },
  });
  const { person, ctx } = build([ingvarBest, filipBest]);
  const cards = queueFor(person, ctx);
  assert.deepEqual(times(cards), [70, 80]);
  assert.ok(cards.every((card) => card.tier === 2));
  assert.deepEqual(
    cards.map((card) => [card.voiceGuess.name, card.alternative.name]),
    [
      ["Filip", "Filip"],
      ["Ingvar", "Charlotta"],
    ]
  );
});

test("own lines below CHECK_BELOW are tier 3", () => {
  const unsure = line("speaker_2", 70, "Jag håller med om att vi behöver en tydligare plan", {
    sims: { c: 0.3, f: 0.2, i: 0.5 },
    seg: { speakerName: "Ingvar" },
  });
  const sure = line("speaker_2", 80, "Det tar jag hand om direkt efter lunch idag", {
    sims: { c: 0.2, f: 0.1, i: 0.8 },
    seg: { speakerName: "Ingvar" },
  });
  const { person, ctx } = build([unsure, sure]);
  const cards = queueFor(person, ctx);
  assert.deepEqual(times(cards), [70]);
  assert.equal(cards[0].tier, 3);
  assert.deepEqual(cards[0].named, { name: "Ingvar", profileId: 3 });
  assert.equal(cards[0].alternative.name, "Charlotta");
  assert.equal(cards[0].certaintyLabel, "unsure");
});

test("with only P's voice known, a line named someone else that scores strong for P is tier 1", () => {
  const charlottaLine = line("speaker_0", 70, "Jag tror att vi kan landa det här innan jul", {
    sims: { i: 0.7 },
  });
  const filipLine = line("speaker_1", 80, "Vi får se hur det går med budgeten i år", {
    dur: 9,
    sims: { i: 0.65 },
  });
  const unnamed = line("speaker_9", 90, "Någon okänd säger något längre om planen här", {
    sims: { i: 0.3 },
  });
  const { person, ctx } = build([charlottaLine, filipLine, unnamed], { otherClips: false });
  const cards = queueFor(person, ctx);
  assert.deepEqual(
    cards.map((card) => [card.line.timestamp, card.tier]),
    [
      [80, 1],
      [70, 1],
      [90, 2],
    ]
  );
  assert.deepEqual(
    cards.map((card) => card.alternative?.name ?? null),
    ["Filip", "Charlotta", null]
  );
  assert.ok(cards.every((card) => card.voiceGuess.key === "p:3"));
});

test("with only P's voice known, a line named someone else that scores weak for P is in no tier", () => {
  const weak = line("speaker_0", 70, "Jag tror att vi kan landa det här innan jul", {
    sims: { i: 0.5 },
  });
  const ownWeak = line("speaker_2", 80, "Jag håller med om att vi behöver en tydligare plan", {
    sims: { i: 0.5 },
    seg: { speakerName: "Ingvar" },
  });
  const { person, ctx } = build([weak, ownWeak], { otherClips: false });
  const cards = queueFor(person, ctx);
  assert.deepEqual(
    cards.map((card) => [card.line.timestamp, card.tier]),
    [[80, 3]]
  );
});

test("heard lines never appear", () => {
  const reviewed = line("speaker_0", 70, "Jag tror att vi kan landa det här innan jul", {
    sims: SOUNDS_LIKE_INGVAR,
    seg: { speakerReviewed: true },
  });
  const inReview = line("speaker_0", 80, "Vi får se hur det går med budgeten i år", {
    sims: SOUNDS_LIKE_INGVAR,
  });
  const clipped = line("speaker_0", 90, "Jag kollar med ekonomi om siffrorna stämmer", {
    sims: SOUNDS_LIKE_INGVAR,
  });
  const open = line("speaker_0", 100, "Sen behöver vi boka ett uppföljningsmöte snart", {
    sims: SOUNDS_LIKE_INGVAR,
  });
  const { person, ctx } = build([reviewed, inReview, clipped, open], {
    reviewedKeys: (noteId) => new Set(noteId === NOTE_ID ? [keyOf(inReview)] : []),
    hasLineClip: (noteId, recordingId, source, start) =>
      noteId === NOTE_ID && recordingId === REC && start === T0 + 90000,
  });
  assert.deepEqual(times(queueFor(person, ctx)), [100]);
});

test("a group-named line is not heard and appears", () => {
  const groupNamed = line("speaker_0", 70, "Jag tror att vi kan landa det här innan jul", {
    sims: SOUNDS_LIKE_INGVAR,
    seg: {
      speakerName: "Charlotta",
      speakerNameFromUser: true,
      speakerLocked: true,
      speakerLockSource: "user",
    },
  });
  const { person, ctx } = build([groupNamed]);
  const cards = queueFor(person, ctx);
  assert.deepEqual(times(cards), [70]);
  assert.equal(cards[0].tier, 1);
});

test("words are counted by segmenting the text, so CJK and Thai sentences can be useful", () => {
  const { countWords } = require("../../src/helpers/wordCount.js");
  assert.equal(countWords("我们应该在下周之前讨论这个计划。") >= 6, true);
  assert.equal(countWords("私たちは来週までにこの計画について話し合うべきです。") >= 6, true);
  assert.equal(countWords("เราควรคุยเรื่องแผนนี้ก่อนสัปดาห์หน้า") >= 6, true);
  assert.equal(countWords("我们好") < 6, true);
  assert.equal(countWords("はい") < 6, true);
  assert.equal(countWords("ใช่ครับ") < 6, true);
  assert.equal(countWords("ok, sure."), 2);
  const sentences = [
    "我们应该在下周之前讨论这个计划。",
    "私たちは来週までにこの計画について話し合うべきです。",
    "เราควรคุยเรื่องแผนนี้ก่อนสัปดาห์หน้า",
    "我们好",
  ];
  const lines = sentences.map((text, index) =>
    line("speaker_0", 70 + index * 10, text, { sims: SOUNDS_LIKE_INGVAR })
  );
  const { person, ctx } = build(lines);
  const useful = new Map(queueFor(person, ctx).map((card) => [card.line.text, card.useful]));
  assert.deepEqual(
    sentences.map((text) => useful.get(text)),
    [true, true, true, false]
  );
});

test("fillers come after every useful card and at most 3 in a row", () => {
  const extra = [
    line("speaker_0", 70, "Ja precis", { dur: 2, sims: SOUNDS_LIKE_INGVAR }),
    mismatchLine(80),
    line("speaker_1", 90, "Mm okej", { dur: 2.5, sims: SOUNDS_LIKE_INGVAR }),
    line("speaker_2", 100, "Precis exakt", { dur: 3, sims: SOUNDS_LIKE_INGVAR }),
    line("speaker_1", 110, "Vi får se hur det går med budgeten i år", {
      sims: SOUNDS_LIKE_INGVAR,
    }),
    line("speaker_0", 120, "Kort sagt", { dur: 1.8, sims: SOUNDS_LIKE_INGVAR }),
    line("speaker_2", 130, "Ok ok", { dur: 1.7, sims: SOUNDS_LIKE_INGVAR }),
  ];
  const clips = [
    clipRow(1, 3, 200, 2, "Ja"),
    clipRow(2, 3, 210, 2, "Mm"),
    clipRow(3, 3, 220, 2, "Okej"),
    clipRow(4, 3, 230, 2, "Precis"),
    clipRow(5, 3, 240, 6, "Det här är ett riktigt långt och användbart klipp"),
  ];
  const { person, ctx } = build(extra, { clips });
  const cards = queueFor(person, ctx);
  const clipCards = cards.filter((card) => card.kind === "clip");
  assert.deepEqual(
    clipCards.map((card) => card.clipId),
    [1, 2, 3, 4, 5]
  );
  assert.ok(
    clipCards.every((card) => card.useful),
    "an unverified clip is always worth a check"
  );
  const lineCards = cards.filter((card) => card.kind === "line");
  assert.deepEqual(
    lineCards.map((card) => card.useful),
    [true, true, false, false, false]
  );
  assert.deepEqual(times(lineCards.slice(2)), [100, 90, 70]);
  assert.equal(lineCards.filter((card) => !card.useful).length, MAX_FILLER_RUN);
  let run = 0;
  cards.forEach((card, index) => {
    run = card.useful ? 0 : run + 1;
    if (cards.slice(index + 1).some((later) => later.useful)) {
      assert.ok(run <= MAX_FILLER_RUN);
    }
  });
});

test("no more than 2 cards from one group in a row", () => {
  const extra = [
    line("speaker_0", 70, "Första raden som låter som Ingvar i mötet", {
      sims: { c: 0.7, f: 0.1, i: 0.8 },
    }),
    line("speaker_0", 80, "Andra raden som låter som Ingvar i mötet", {
      sims: { c: 0.65, f: 0.1, i: 0.8 },
    }),
    line("speaker_0", 90, "Tredje raden som låter som Ingvar i mötet", {
      sims: { c: 0.6, f: 0.1, i: 0.8 },
    }),
    line("speaker_0", 100, "Fjärde raden som låter som Ingvar i mötet", {
      sims: { c: 0.55, f: 0.1, i: 0.8 },
    }),
    line("speaker_1", 110, "En rad från Filips grupp som låter som Ingvar", {
      sims: { c: 0.1, f: 0.4, i: 0.8 },
    }),
  ];
  const { person, ctx } = build(extra);
  const cards = queueFor(person, ctx);
  assert.deepEqual(times(cards), [70, 80, 110, 90, 100]);
  assert.ok(maxRun(cards, (a, b) => a.groupKey === b.groupKey) <= MAX_SAME_GROUP_RUN);
});

const fourUsefulInOneGroup = () => [
  line("speaker_0", 70, "Första raden som låter som Ingvar i mötet", {
    sims: { c: 0.7, f: 0.1, i: 0.8 },
  }),
  line("speaker_0", 80, "Andra raden som låter som Ingvar i mötet", {
    sims: { c: 0.65, f: 0.1, i: 0.8 },
  }),
  line("speaker_0", 90, "Tredje raden som låter som Ingvar i mötet", {
    sims: { c: 0.6, f: 0.1, i: 0.8 },
  }),
  line("speaker_0", 100, "Fjärde raden som låter som Ingvar i mötet", {
    sims: { c: 0.55, f: 0.1, i: 0.8 },
  }),
];

test("the group rule never pulls a filler ahead of a useful card", () => {
  const extra = [
    ...fourUsefulInOneGroup(),
    line("speaker_1", 110, "Mm okej", { dur: 2.5, sims: SOUNDS_LIKE_INGVAR }),
    line("speaker_2", 120, "Ja precis", { dur: 2, sims: SOUNDS_LIKE_INGVAR }),
  ];
  const { person, ctx } = build(extra);
  const cards = queueFor(person, ctx);
  assert.deepEqual(times(cards), [70, 80, 90, 100, 110, 120]);
  assert.deepEqual(
    cards.map((card) => card.useful),
    [true, true, true, true, false, false]
  );
});

test("recent answers seed the group run across rebuilds", () => {
  const extra = [
    ...fourUsefulInOneGroup(),
    line("speaker_1", 110, "En rad från Filips grupp som låter som Ingvar", {
      sims: { c: 0.1, f: 0.4, i: 0.8 },
    }),
  ];
  const groupA = `${NOTE_ID}|speaker_0`;
  const groupB = `${NOTE_ID}|speaker_1`;
  const seeded = (recentGroupKeys) =>
    times(queueFor(INGVAR_PERSON, build(extra, { recentGroupKeys }).ctx));
  assert.deepEqual(seeded([groupB, groupA, groupA]), [110, 70, 80, 90, 100]);
  assert.deepEqual(seeded([groupA]), [70, 110, 80, 90, 100]);
  assert.deepEqual(seeded([]), [70, 80, 110, 90, 100]);
  assert.deepEqual(
    times(
      queueFor(
        INGVAR_PERSON,
        build(fourUsefulInOneGroup(), { recentGroupKeys: [groupA, groupA] }).ctx
      )
    ),
    [70, 80, 90, 100]
  );
});

test("unverified clips come first", () => {
  const clips = [
    clipRow(7, 3, 41, 6, "Och vem tar ansvar för nästa steg"),
    clipRow(8, 1, 0, 6, "Välkomna allihop"),
    clipRow(9, 3, 900, 4, "Ett klipp utan rad"),
    clipRow(10, 3, 10, 6, "Verifierat", { verified: 1 }),
  ];
  const { person, ctx } = build([mismatchLine()], { clips });
  const cards = queueFor(person, ctx);
  assert.deepEqual(
    cards.map((card) => [card.kind, card.tier, card.clipId ?? null]),
    [
      ["clip", "unverified", 7],
      ["clip", "unverified", 9],
      ["line", 1, null],
    ]
  );
  const [matched, orphan] = cards;
  assert.equal(matched.id, "clip:7");
  assert.equal(matched.line.timestamp, 40);
  assert.equal(matched.speakerId, "speaker_2");
  assert.equal(matched.groupKey, `${NOTE_ID}|speaker_2`);
  assert.equal(matched.voiceGuess, null);
  assert.deepEqual(matched.named, { name: "Filip", profileId: 2 });
  assert.equal(matched.alternative.name, "Filip");
  assert.equal(matched.context.before.text, "Ja precis");
  assert.equal(orphan.alternative, null);
  assert.deepEqual(orphan.context, { before: null, after: null });
  assert.equal(orphan.line.text, "Ett klipp utan rad");
  assert.equal(orphan.durationMs, 4000);
});

test("lines covered by any clip only appear as clip cards", () => {
  const { person, ctx } = build([mismatchLine()], {
    clips: [clipRow(4, 1, 71, 3, "Jag tror", { verified: 1 })],
  });
  assert.deepEqual(queueFor(person, ctx), []);
});

test("queue skips lines whose recording is gone", () => {
  const other = { id: "rec-other", noteId: NOTE_ID, startMs: T0, tracks: {} };
  for (const manifestsByNote of [new Map(), new Map([[NOTE_ID, [other]]])]) {
    assert.deepEqual(queueFor(INGVAR_PERSON, build([mismatchLine()], { manifestsByNote }).ctx), []);
    assert.deepEqual(
      queueFor(INGVAR_PERSON, build([], { ingvarClips: false, manifestsByNote }).ctx),
      []
    );
  }
});

test("notes still recording are never offered", () => {
  const isNoteRecording = (noteId) => noteId === NOTE_ID;
  assert.deepEqual(queueFor(INGVAR_PERSON, build([mismatchLine()], { isNoteRecording }).ctx), []);
  assert.deepEqual(
    queueFor(INGVAR_PERSON, build([], { ingvarClips: false, isNoteRecording }).ctx),
    []
  );
});

test("rejected for this person never appears; rejected for another person still appears for this one", () => {
  const notIngvar = mismatchLine(70);
  const notCharlotta = line("speaker_0", 80, "Vi får se hur det går med budgeten i år", {
    sims: SOUNDS_LIKE_INGVAR,
  });
  const checkRejected = line("speaker_2", 90, "Jag håller med om att vi behöver en plan", {
    sims: { c: 0.3, f: 0.2, i: 0.5 },
    seg: { speakerName: "Ingvar" },
  });
  const rejectedBy =
    (rejections) =>
    (keys, noteId, { lineKey: key, speakerId } = {}) =>
      noteId === NOTE_ID &&
      (rejections.some(([who, rejected]) => keys.includes(who) && key === rejected) ||
        (keys.includes("p:3") && speakerId === "speaker_1" && !key));
  const { person, ctx } = build([notIngvar, notCharlotta, checkRejected], {
    isRejected: rejectedBy([
      ["p:3", keyOf(notIngvar)],
      ["p:1", keyOf(notCharlotta)],
      ["e:filip@example.com", keyOf(checkRejected)],
    ]),
  });
  const cards = queueFor(person, ctx);
  assert.deepEqual(times(cards), [80]);
  assert.equal(cards[0].tier, 1);

  const samples = queueFor(
    person,
    build([], {
      ingvarClips: false,
      isRejected: rejectedBy([["p:2", keyOf(BASE_LINES[4])]]),
    }).ctx
  );
  assert.deepEqual(
    samples.map((card) => [card.speakerId, card.line.timestamp]),
    [
      ["speaker_2", 20],
      ["speaker_0", 0],
    ]
  );
});

const groupMismatches = sameOnMatrix("groupMismatches");
const groupVoices = sameOnMatrix("groupVoices");
const lineHints = sameOnMatrix("lineHints");

const NOT_SURE = { c: 0.5, f: 0.1, i: 0.45 };

function withReviews(rows) {
  const byKey = new Map(
    rows.map(([entry, answerProfileId, appProfileId = 3]) => [
      keyOf(entry),
      {
        note_id: NOTE_ID,
        line_key: keyOf(entry),
        app_profile_id: appProfileId,
        answer_profile_id: answerProfileId,
        answer_label: null,
      },
    ])
  );
  return {
    reviewOf: (noteId, key) => (noteId === NOTE_ID ? (byKey.get(key) ?? null) : null),
    reviewedKeys: (noteId) => new Set(noteId === NOTE_ID ? byKey.keys() : []),
  };
}

const answeredIngvar = (t) =>
  line("speaker_0", t, "Jag tar det med ekonomi efter mötet idag", {
    sims: SOUNDS_LIKE_INGVAR,
    seg: { speakerName: "Ingvar", speakerReviewed: true },
  });
const bucketOf = (group, name) => group.buckets.find((bucket) => bucket.voice?.name === name);
const notSure = (group) => group.buckets.find((bucket) => bucket.voice === null);

test("groupVoices splits Charlotta's group into Charlotta, Ingvar and Not sure", () => {
  const heard = line("speaker_0", 120, "Vi kör en runda till på fredag förmiddag", {
    sims: SOUNDS_LIKE_INGVAR,
    seg: { speakerReviewed: true },
  });
  const unsure = line("speaker_0", 100, "Jag vet inte riktigt vad vi ska göra här", {
    sims: NOT_SURE,
  });
  const short = line("speaker_0", 110, "Okej då kör vi", { dur: 1.2 });
  const mismatches = [mismatchLine(70), mismatchLine(80), mismatchLine(90)];
  const { ctx } = build([...mismatches, unsure, short, heard]);
  const group = groupVoices(NOTE_ID, "charlotta", ctx);
  assert.equal(group.noteId, NOTE_ID);
  assert.deepEqual(group.named, { name: "Charlotta", profileId: 1 });
  assert.equal(group.total, 8);
  assert.equal(group.heard, 1);
  assert.deepEqual(
    group.buckets.map((bucket) => [bucket.voice?.name ?? null, bucket.lineKeys.length]),
    [
      ["Charlotta", 2],
      ["Ingvar", 3],
      [null, 2],
    ]
  );
  assert.deepEqual(bucketOf(group, "Charlotta").voice, {
    key: "p:1",
    profileId: 1,
    name: "Charlotta",
  });
  const samplesOf = (entries) =>
    entries.map((entry) => ({ lineKey: keyOf(entry), recordingId: REC }));
  assert.deepEqual(bucketOf(group, "Charlotta").samples, samplesOf([BASE_LINES[0], BASE_LINES[3]]));
  assert.deepEqual(
    bucketOf(group, "Ingvar").lineKeys,
    mismatches.map((entry) => keyOf(entry))
  );
  assert.deepEqual(bucketOf(group, "Ingvar").samples, samplesOf(mismatches.slice(0, 2)));
  assert.deepEqual(notSure(group).lineKeys, [keyOf(unsure), keyOf(short)]);
  assert.deepEqual(notSure(group).samples, samplesOf([unsure, short]));
  assert.ok(group.buckets.every((bucket) => !bucket.canMove));
  assert.equal(groupVoices(NOTE_ID, "Nobody", ctx).total, 0);
  assert.equal(groupVoices(999, "Charlotta", ctx), null);
});

test("canMove needs 3 yes and no no", () => {
  const open = [mismatchLine(70), mismatchLine(80)];
  const answered = [answeredIngvar(130), answeredIngvar(140), answeredIngvar(150)];
  const heardCharlotta = line("speaker_0", 160, "Det där sa jag faktiskt själv i förra veckan", {
    sims: SOUNDS_LIKE_INGVAR,
    seg: { speakerReviewed: true },
  });
  const ingvarBucket = (rows, overrides = {}) =>
    bucketOf(
      groupVoices(
        NOTE_ID,
        "Charlotta",
        build([...open, ...answered, heardCharlotta], { ...withReviews(rows), ...overrides }).ctx
      ),
      "Ingvar"
    );

  const twoYes = ingvarBucket(answered.slice(0, 2).map((entry) => [entry, 3]));
  assert.deepEqual([twoYes.yes, twoYes.no, twoYes.canMove], [2, 0, false]);

  const threeYes = answered.map((entry) => [entry, 3]);
  const ready = ingvarBucket(threeYes);
  assert.deepEqual([ready.yes, ready.no, ready.canMove], [3, 0, true]);
  assert.deepEqual(
    ready.lineKeys,
    open.map((entry) => keyOf(entry))
  );

  const toldCharlotta = ingvarBucket([...threeYes, [heardCharlotta, 1]]);
  assert.deepEqual([toldCharlotta.yes, toldCharlotta.no, toldCharlotta.canMove], [3, 1, false]);

  const toldNotIngvar = ingvarBucket([...threeYes, [heardCharlotta, null]]);
  assert.deepEqual([toldNotIngvar.no, toldNotIngvar.canMove], [1, false]);

  const rejected = ingvarBucket(threeYes, {
    isRejected: (keys, noteId, { lineKey: key } = {}) =>
      noteId === NOTE_ID && keys.includes("p:3") && key === keyOf(open[0]),
  });
  assert.deepEqual([rejected.yes, rejected.no, rejected.canMove], [3, 1, false]);

  const charlotta = bucketOf(
    groupVoices(
      NOTE_ID,
      "Charlotta",
      build(
        [...open],
        withReviews([
          [BASE_LINES[0], 1, 1],
          [BASE_LINES[3], 1, 1],
          [open[0], 1],
        ])
      ).ctx
    ),
    "Charlotta"
  );
  assert.equal(charlotta.yes, 2);
  assert.equal(charlotta.canMove, false);
});

test("a no counts for the voice the app guessed, wherever the line's voice moved since", () => {
  const open = [mismatchLine(70), mismatchLine(80)];
  const answered = [answeredIngvar(130), answeredIngvar(140), answeredIngvar(150)];
  const threeYes = answered.map((entry) => [entry, 3]);
  const nowCharlotta = line("speaker_0", 160, "Det där sa jag faktiskt själv i förra veckan", {
    seg: { speakerReviewed: true },
  });
  const nowUnsure = line("speaker_0", 170, "Jag tar nästa punkt på listan efter lunch", {
    sims: NOT_SURE,
  });
  const nowFilip = line("speaker_0", 180, "Jag tar fram underlaget till nästa vecka", {
    sims: GROUP_SIMS.speaker_1,
    seg: { speakerName: "Filip", speakerReviewed: true },
  });
  const ingvarBucket = (extra, rows, overrides = {}) =>
    bucketOf(
      groupVoices(
        NOTE_ID,
        "Charlotta",
        build([...open, ...answered, extra], { ...withReviews(rows), ...overrides }).ctx
      ),
      "Ingvar"
    );

  const flipped = ingvarBucket(nowCharlotta, [...threeYes, [nowCharlotta, 1]]);
  assert.deepEqual([flipped.yes, flipped.no, flipped.canMove], [3, 1, false]);

  const unsure = ingvarBucket(nowUnsure, threeYes, {
    isRejected: (keys, noteId, { lineKey: key } = {}) =>
      noteId === NOTE_ID && keys.includes("p:3") && key === keyOf(nowUnsure),
  });
  assert.deepEqual([unsure.yes, unsure.no, unsure.canMove], [3, 1, false]);

  const away = ingvarBucket(nowFilip, [...threeYes, [nowFilip, 2]]);
  assert.deepEqual([away.yes, away.no, away.canMove], [3, 1, false]);

  const otherGuess = ingvarBucket(nowCharlotta, [...threeYes, [nowCharlotta, 1, 1]]);
  assert.deepEqual([otherGuess.yes, otherGuess.no, otherGuess.canMove], [3, 0, true]);
});

test("groupMismatches reports 10 or more lines only", () => {
  const mismatches = (count, from = 200) =>
    Array.from({ length: count }, (_, index) => mismatchLine(from + index * 10));
  const ownLines = Array.from({ length: GROUP_MIN_LINES }, (_, index) =>
    line("speaker_2", 400 + index * 10, "Jag tror att vi kan landa det här innan jul", {
      sims: SOUNDS_LIKE_INGVAR,
      seg: { speakerName: "Ingvar" },
    })
  );

  const ten = build([...mismatches(GROUP_MIN_LINES), ...ownLines]).ctx;
  assert.deepEqual(groupMismatches(INGVAR_PERSON, ten), [
    {
      noteId: NOTE_ID,
      noteTitle: "Check-in AI inititive",
      namedName: "Charlotta",
      soundsLike: { name: "Ingvar", profileId: 3 },
      count: GROUP_MIN_LINES,
      canMove: false,
      moveCount: GROUP_MIN_LINES,
    },
  ]);
  assert.deepEqual(groupMismatches({ ...PEOPLE.filip, isSelf: false }, ten), []);

  const nine = build(mismatches(GROUP_MIN_LINES - 1)).ctx;
  assert.deepEqual(groupMismatches(INGVAR_PERSON, nine), []);
  assert.deepEqual(groupMismatches({ ...PEOPLE.charlotta, isSelf: false }, nine), []);

  const all = mismatches(GROUP_MIN_LINES);
  const oneHeard = build(all, withReviews([[all[0], 1, 1]])).ctx;
  assert.deepEqual(groupMismatches(INGVAR_PERSON, oneHeard), []);

  const recording = build(all, { isNoteRecording: (noteId) => noteId === NOTE_ID }).ctx;
  assert.deepEqual(groupMismatches(INGVAR_PERSON, recording), []);
});

test("groupMismatches offers the move once 3 lines were confirmed and none refused", () => {
  const all = Array.from({ length: GROUP_MIN_LINES + 4 }, (_, index) =>
    mismatchLine(200 + index * 10)
  );
  const yes = (count) => all.slice(0, count).map((entry) => [entry, 3]);
  const offer = (reviews) =>
    groupMismatches(INGVAR_PERSON, build(all, withReviews(reviews)).ctx).map((entry) => [
      entry.canMove,
      entry.moveCount,
    ]);
  assert.deepEqual(offer([]), [[false, GROUP_MIN_LINES + 4]]);
  assert.deepEqual(offer(yes(2)), [[false, GROUP_MIN_LINES + 2]]);
  assert.deepEqual(offer(yes(3)), [[true, GROUP_MIN_LINES + 1]]);
  assert.deepEqual(offer([...yes(3), [all[3], 1]]), [[false, GROUP_MIN_LINES]]);
});

test("groupMismatches shows the same entry on the named person's page and the voice's", () => {
  const lines = Array.from({ length: GROUP_MIN_LINES }, (_, index) =>
    mismatchLine(200 + index * 10)
  );
  const { ctx } = build(lines);
  const entry = {
    noteId: NOTE_ID,
    noteTitle: "Check-in AI inititive",
    namedName: "Charlotta",
    soundsLike: { name: "Ingvar", profileId: 3 },
    count: GROUP_MIN_LINES,
    canMove: false,
    moveCount: GROUP_MIN_LINES,
  };
  const charlottaPage = groupMismatches({ ...PEOPLE.charlotta, isSelf: false }, ctx);
  assert.equal(charlottaPage[0].soundsLike.name, "Ingvar");
  assert.deepEqual(charlottaPage, [entry]);
  assert.deepEqual(groupMismatches(INGVAR_PERSON, ctx), [entry]);
  assert.deepEqual(groupMismatches({ ...PEOPLE.filip, isSelf: false }, ctx), []);
});

test("lineHints marks only unheard lines with a clear margin", () => {
  const open = mismatchLine(70);
  const heard = line("speaker_0", 80, "Vi får se hur det går med budgeten i år", {
    sims: SOUNDS_LIKE_INGVAR,
    seg: { speakerReviewed: true },
  });
  const close = line("speaker_0", 90, "Jag vet inte riktigt vad vi ska göra här", {
    sims: { c: 0.45, f: 0.1, i: 0.5 },
  });
  const ownName = line("speaker_2", 100, "Jag håller med om att vi behöver en plan", {
    sims: SOUNDS_LIKE_INGVAR,
    seg: { speakerName: "ingvar" },
  });
  const unnamed = line("speaker_9", 110, "Kan någon dela skärmen så vi ser siffrorna", {
    sims: { c: 0.1, f: 0.8, i: 0.2 },
  });
  const { ctx } = build([open, heard, close, ownName, unnamed]);
  assert.deepEqual(lineHints(NOTE_ID, ctx), [
    { lineKey: keyOf(open), name: "Ingvar", profileId: 3 },
    { lineKey: keyOf(unnamed), name: "Filip", profileId: 2 },
  ]);
  const recording = build([open], { isNoteRecording: (noteId) => noteId === NOTE_ID }).ctx;
  assert.deepEqual(lineHints(NOTE_ID, recording), []);
  assert.deepEqual(lineHints(999, ctx), []);
});

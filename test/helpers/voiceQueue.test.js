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
  scoreLines,
} = require("../../src/helpers/voiceQueue.js");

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
  assert.equal(isUseful({ words: 8, speechMs: 4000, text: "Vi behöver ha en tydlig ägare för det" }), true);
  assert.equal(isUseful({ words: 8, speechMs: 2900, text: "Vi behöver ha en tydlig ägare för det" }), false);
  assert.equal(isUseful({ words: 5, speechMs: 4000, text: "Vi behöver ha en ägare" }), false);
});

test("isFillerOnly strips punctuation, ignores case and covers other languages", () => {
  assert.equal(isFillerOnly("Okay, right. Sure!"), true);
  assert.equal(isFillerOnly("Äh, genau"), true);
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

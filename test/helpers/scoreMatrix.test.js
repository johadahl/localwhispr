const test = require("node:test");
const assert = require("node:assert/strict");

const { ScoreMatrix, matrixVoices } = require("../../src/helpers/scoreMatrix.js");
const { scoreLines, spreadRuns } = require("../../src/helpers/voiceQueue.js");
const { cosine, scorePersonVoice } = require("../../src/helpers/voiceMatcher.js");

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function vectorFrom(next, dim = 24) {
  const vector = new Float32Array(dim);
  for (let i = 0; i < dim; i++) vector[i] = next() * 2 - 1;
  return vector;
}

function library(next, { lines = 40, voices = 5, clips = 6 } = {}) {
  const voiceprints = [];
  for (let i = 0; i < lines; i++) {
    voiceprints.push({ noteId: 1 + (i % 3), lineKey: `l${i}`, embedding: vectorFrom(next) });
  }
  const people = [];
  let clipId = 1;
  for (let v = 0; v < voices; v++) {
    const ids = [];
    const embeddings = [];
    for (let c = 0; c < clips; c++) {
      ids.push(clipId++);
      embeddings.push(vectorFrom(next));
    }
    people.push({
      key: `p:${v}`,
      profileId: v,
      name: `P${v}`,
      clipIds: ids,
      clipEmbeddings: embeddings,
    });
  }
  return { voiceprints, people, nextClipId: () => clipId++ };
}

const linesOf = (voiceprints) =>
  new Map(voiceprints.map((entry) => [`${entry.noteId}|${entry.lineKey}`, entry.embedding]));

function assertSameAsFull(matrix, voiceprints, people) {
  const full = scoreLines(voiceprints, people, cosine);
  const scores = matrix.scores();
  for (const [id, expected] of full) assert.deepEqual(scores.get(id), expected);
  for (const voiceprint of voiceprints) {
    const id = `${voiceprint.noteId}|${voiceprint.lineKey}`;
    for (const person of people.filter((entry) => entry.clipEmbeddings.length > 0)) {
      assert.equal(matrix.score(id, person.key), scorePersonVoice(voiceprint.embedding, person));
    }
  }
}

test("a cold matrix gives exactly the full path's scores", () => {
  const { voiceprints, people } = library(random(1));
  const matrix = new ScoreMatrix().sync({
    lines: linesOf(voiceprints),
    voices: matrixVoices(people),
  });
  assertSameAsFull(matrix, voiceprints, people);
});

test("adding, removing and moving clips and lines keeps the scores exact", () => {
  const next = random(7);
  const { voiceprints, people, nextClipId } = library(next);
  const matrix = new ScoreMatrix().sync({
    lines: linesOf(voiceprints),
    voices: matrixVoices(people),
  });
  for (let round = 0; round < 40; round++) {
    const roll = next();
    const person = people[Math.floor(next() * people.length)];
    if (roll < 0.3) {
      person.clipIds.push(nextClipId());
      person.clipEmbeddings.push(vectorFrom(next));
    } else if (roll < 0.5 && person.clipIds.length > 0) {
      const at = Math.floor(next() * person.clipIds.length);
      person.clipIds.splice(at, 1);
      person.clipEmbeddings.splice(at, 1);
    } else if (roll < 0.6 && person.clipIds.length > 0) {
      const other = people[Math.floor(next() * people.length)];
      const at = Math.floor(next() * person.clipIds.length);
      other.clipIds.push(person.clipIds.splice(at, 1)[0]);
      other.clipEmbeddings.push(person.clipEmbeddings.splice(at, 1)[0]);
    } else if (roll < 0.75) {
      voiceprints.push({ noteId: 9, lineKey: `n${round}`, embedding: vectorFrom(next) });
    } else if (roll < 0.85 && voiceprints.length > 1) {
      voiceprints.splice(Math.floor(next() * voiceprints.length), 1);
    } else if (roll < 0.95) {
      const at = Math.floor(next() * voiceprints.length);
      voiceprints[at] = { ...voiceprints[at], embedding: vectorFrom(next) };
    } else {
      people.push(people.shift());
    }
    matrix.sync({ lines: linesOf(voiceprints), voices: matrixVoices(people) });
    assertSameAsFull(matrix, voiceprints, people);
  }
});

test("ties and non-finite similarities match the full path", () => {
  const similarity = (_line, clip) => clip.value;
  const voiceprints = [{ noteId: 1, lineKey: "a", embedding: {} }];
  const people = [
    { key: "a", profileId: 1, name: "A", clipEmbeddings: [{ value: 0.5 }, { value: 0.5 }] },
    { key: "b", profileId: 2, name: "B", clipEmbeddings: [{ value: NaN }, { value: 0.5 }] },
    { key: "c", profileId: 3, name: "C", clipEmbeddings: [{ value: Infinity }] },
    { key: "d", profileId: 4, name: "D", clipEmbeddings: [] },
  ];
  const matrix = new ScoreMatrix({ similarity }).sync({
    lines: linesOf(voiceprints),
    voices: matrixVoices(people),
  });
  assert.deepEqual(
    matrix.scores().get("1|a"),
    scoreLines(voiceprints, people, similarity).get("1|a")
  );
  assert.equal(matrix.score("1|a", "d"), undefined);
});

function referenceSpreadRuns(items, recentGroupKeys = []) {
  const repeatsGroup = (placed, item) =>
    placed.length >= 2 &&
    placed.slice(-2).every((entry) => entry.card.groupKey === item.card.groupKey);
  const extendsFillerRun = (placed, item) =>
    !item.card.useful &&
    placed.length >= 3 &&
    placed.slice(-3).every((entry) => !entry.card.useful);
  const remaining = [...items];
  const seeds = recentGroupKeys
    .slice(-2)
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

test("spreadRuns places items exactly as the quadratic reference does", () => {
  const next = random(11);
  for (let round = 0; round < 300; round++) {
    const count = Math.floor(next() * 30);
    const groups = 1 + Math.floor(next() * 5);
    const items = [];
    for (let i = 0; i < count; i++) {
      items.push({
        id: i,
        section: next() < 0.3 ? "clip" : "line",
        card: { groupKey: `g${Math.floor(next() * groups)}`, useful: next() < 0.6 },
      });
    }
    if (next() < 0.5)
      items.sort((a, b) => (a.section === b.section ? 0 : a.section === "clip" ? -1 : 1));
    const recent = Array.from(
      { length: Math.floor(next() * 3) },
      () => `g${Math.floor(next() * groups)}`
    );
    assert.deepEqual(
      spreadRuns(items, recent).map((item) => item.id),
      referenceSpreadRuns(items, recent).map((item) => item.id)
    );
  }
});

test("spreadRuns is not quadratic", () => {
  const items = [];
  for (let i = 0; i < 40000; i++) {
    items.push({
      section: "line",
      card: { groupKey: i < 30000 ? "a" : `b${i % 7}`, useful: i < 39000 },
    });
  }
  const started = performance.now();
  assert.equal(spreadRuns(items).length, items.length);
  assert.ok(performance.now() - started < 1000);
});

function countingSimilarity() {
  const calls = { n: 0 };
  const similarity = (a, b) => {
    calls.n += 1;
    return cosine(a, b);
  };
  return { calls, similarity };
}

function warmAll(matrix) {
  let steps = 0;
  while (!matrix.warmStep(() => false)) steps += 1;
  return steps;
}

function cells(matrix) {
  const out = {};
  for (const [id, slot] of matrix.slots) {
    for (const [key, column] of matrix.columns) {
      const base = slot * 3;
      out[`${id}|${key}`] = {
        count: column.counts[slot],
        top: [...column.top.slice(base, base + column.counts[slot])],
        ordinals: [...column.ordinals.slice(base, base + column.counts[slot])],
        mean: column.means[slot],
      };
    }
  }
  return out;
}

test("a matrix scores nothing until asked, and one line costs one row", () => {
  const { voiceprints, people } = library(random(3));
  const { calls, similarity } = countingSimilarity();
  const matrix = new ScoreMatrix({ similarity }).sync({
    lines: linesOf(voiceprints),
    voices: matrixVoices(people),
  });
  assert.equal(calls.n, 0);
  assert.equal(matrix.isWarm(), false);
  matrix.pick("1|l0");
  const clipCount = people.reduce((sum, person) => sum + person.clipEmbeddings.length, 0);
  assert.equal(calls.n, clipCount);
  matrix.pick("1|l0");
  matrix.score("1|l0", "p:1");
  assert.equal(calls.n, clipCount);
});

test("warmStep stops at its deadline and picks up where it stopped", () => {
  const { voiceprints, people } = library(random(4));
  const matrix = new ScoreMatrix().sync({
    lines: linesOf(voiceprints),
    voices: matrixVoices(people),
  });
  let budget = 3;
  assert.equal(
    matrix.warmStep(() => --budget < 0),
    false
  );
  assert.ok(warmAll(matrix) >= 0);
  assert.equal(matrix.isWarm(), true);
  assertSameAsFull(matrix, voiceprints, people);
});

test("lazy fill with a full warm gives the same matrix as filling every change at once", () => {
  const next = random(13);
  const { voiceprints, people, nextClipId } = library(next, { lines: 60 });
  const lazy = new ScoreMatrix();
  const eager = new ScoreMatrix();
  const syncBoth = () => {
    const state = { lines: linesOf(voiceprints), voices: matrixVoices(people) };
    lazy.sync(state);
    eager.sync(state);
    warmAll(eager);
  };
  syncBoth();
  for (let round = 0; round < 60; round++) {
    const roll = next();
    const person = people[Math.floor(next() * people.length)];
    if (roll < 0.3) {
      person.clipIds.push(nextClipId());
      person.clipEmbeddings.push(vectorFrom(next));
    } else if (roll < 0.5 && person.clipIds.length > 0) {
      const at = Math.floor(next() * person.clipIds.length);
      person.clipIds.splice(at, 1);
      person.clipEmbeddings.splice(at, 1);
    } else if (roll < 0.65) {
      voiceprints.push({ noteId: 9, lineKey: `n${round}`, embedding: vectorFrom(next) });
    } else if (roll < 0.75 && voiceprints.length > 1) {
      voiceprints.splice(Math.floor(next() * voiceprints.length), 1);
    } else if (roll < 0.8) {
      people.push({
        key: `q:${round}`,
        profileId: 100 + round,
        name: `Q${round}`,
        clipIds: [nextClipId()],
        clipEmbeddings: [vectorFrom(next)],
      });
    }
    syncBoth();
    const some = voiceprints[Math.floor(next() * voiceprints.length)];
    lazy.pick(`${some.noteId}|${some.lineKey}`);
    if (next() < 0.2) lazy.warmStep(() => next() < 0.3);
  }
  warmAll(lazy);
  assert.deepEqual(cells(lazy), cells(eager));
  assertSameAsFull(lazy, voiceprints, people);
});

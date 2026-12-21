const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { createRendererServer } = require("../lib/rendererTestHarness");

const DOM_GLOBALS = [
  "document",
  "navigator",
  "localStorage",
  "Node",
  "NodeFilter",
  "Element",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "MutationObserver",
  "getComputedStyle",
  "KeyboardEvent",
  "MouseEvent",
  "PointerEvent",
  "FocusEvent",
  "Event",
  "CustomEvent",
  "ResizeObserver",
  "DOMRect",
];

const DAY = 86_400_000;
const NOW = Date.now();

let TrainingSession;
let createRoot;
let happyWindow;

test.before(async (t) => {
  const { Window } = await import("happy-dom");
  happyWindow = new Window({ url: "http://localhost/" });
  const define = (name, value) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("window", happyWindow);
  for (const name of DOM_GLOBALS) define(name, happyWindow[name]);
  for (const name of ["requestAnimationFrame", "cancelAnimationFrame"]) {
    define(name, happyWindow[name].bind(happyWindow));
  }
  define("IS_REACT_ACT_ENVIRONMENT", true);
  ({ createRoot } = require("react-dom/client"));
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-training-session-",
    mockModules: {
      "/VoicePlayer": `
        import React from "react";
        export function VoicePlayer(props) {
          return React.createElement("span", {
            "data-player": props.source ? props.source.key : "none",
            "data-autoplay": String(Boolean(props.autoPlay)),
            "data-replay": String(props.replaySignal ?? 0),
          });
        }
      `,
    },
  });
  const [{ default: i18next }, { initReactI18next }] = await Promise.all([
    vite.ssrLoadModule("i18next"),
    vite.ssrLoadModule("react-i18next"),
  ]);
  if (!i18next.isInitialized) {
    const translation = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../../src/locales/en/translation.json"), "utf8")
    );
    await i18next.use(initReactI18next).init({
      lng: "en",
      resources: { en: { translation } },
      interpolation: { escapeValue: false },
    });
  }
  ({ TrainingSession } = await vite.ssrLoadModule("/components/people/TrainingSession.tsx"));
});

test.after(async () => {
  await happyWindow.happyDOM.close();
});

const doc = () => happyWindow.document;
const dialog = () => doc().querySelector('[role="dialog"]');
const dialogText = () => dialog()?.textContent ?? "";
const buttons = () => [...doc().querySelectorAll("button")];
const button = (label) => buttons().find((el) => el.textContent.includes(label));
const act = (fn) => React.act(async () => fn());
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(() => {});
};
const press = (key, init = {}) =>
  act(() =>
    (doc().activeElement && doc().activeElement !== doc().body
      ? doc().activeElement
      : dialog()
    ).dispatchEvent(
      new happyWindow.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })
    )
  );
const click = (element) => {
  assert.ok(element, "the control exists");
  return act(() => element.dispatchEvent(new happyWindow.MouseEvent("click", { bubbles: true })));
};

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const card = (id, overrides = {}) => ({
  id: `line:${id}`,
  kind: "line",
  tier: 1,
  noteId: 4,
  noteTitle: "Check-in",
  noteDate: NOW - DAY,
  recordingId: "rec1",
  durationMs: 6000,
  named: { name: "Charlotta", profileId: 2 },
  groupKey: `4|${id}`,
  context: {
    before: { name: "Filip", text: `Before ${id}` },
    after: { name: "Charlotta", text: `After ${id}` },
  },
  certaintyLabel: "unsure",
  appProfileId: 1,
  appLabel: "Ingvar",
  alternative: { name: "Charlotta", profileId: 2, email: null, isSelf: false },
  useful: true,
  line: {
    source: "system",
    timestamp: 10,
    text: `Line ${id}`,
    speaker: "speaker_0",
    recordingId: "rec1",
  },
  lineKey: `system|${id}`,
  speakerId: "speaker_0",
  certainty: 0.6,
  voiceGuess: { key: "p:1", profileId: 1, name: "Ingvar", score: 0.7 },
  ...overrides,
});

const person = (suggestions, overrides = {}) => ({
  key: "p:1",
  profileId: 1,
  name: "Ingvar",
  email: "ingvar@example.com",
  isSelf: false,
  state: "learning",
  clipCount: 7,
  clipMeetings: 1,
  review: { right: 7, wrong: 1, lines: 8, meetings: 1, score: 7 / 8 },
  meetingCount: 1,
  lastMetAt: NOW - DAY,
  suggestionCount: suggestions.filter((entry) => entry.useful).length,
  meetings: [],
  clips: [],
  suggestions,
  groupMismatches: [],
  ...overrides,
});

const PEOPLE = [
  { key: "p:1", profileId: 1, name: "Ingvar", email: "ingvar@example.com", isSelf: false },
  { key: "p:2", profileId: 2, name: "Charlotta", email: null, isSelf: false },
  { key: "self", profileId: null, name: "You", email: null, isSelf: true },
];

async function mount(t, { start, api = {}, props = {} }) {
  const calls = { answer: [], get: [], undo: [], close: 0, group: [] };
  const changed = new Set();
  happyWindow.electronAPI = {
    peopleAnswerSuggestion: async (request) => {
      calls.answer.push(request);
      return api.answer ? api.answer(request, calls.answer.length) : { success: true };
    },
    peopleGet: async (key, options) => {
      calls.get.push({ key, options });
      return api.get ? api.get(key, calls.get.length) : { success: true, person: start };
    },
    peopleUndoAnswer: async (undoId) => {
      calls.undo.push(undoId);
      return api.undo ? api.undo(undoId) : { success: true };
    },
    onPeopleChanged: (callback) => {
      changed.add(callback);
      return () => changed.delete(callback);
    },
    ...api.extra,
  };
  const container = doc().createElement("div");
  doc().body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await act(() => root.unmount());
    container.remove();
  });
  const element = (extra = {}) =>
    React.createElement(TrainingSession, {
      person: start,
      people: PEOPLE,
      open: true,
      onClose: () => {
        calls.close += 1;
      },
      onOpenGroup: (noteId, namedName) => calls.group.push({ noteId, namedName }),
      ...props,
      ...extra,
    });
  await act(() => root.render(element()));
  await settle();
  calls.rerender = (extra) => act(() => root.render(element(extra)));
  calls.fireChanged = () => act(() => [...changed].forEach((callback) => callback()));
  return calls;
}

test("renders three answers with the alternative's name", async (t) => {
  await mount(t, { start: person([card("a"), card("b")]) });
  assert.ok(dialogText().includes("Training Ingvar's voice"));
  assert.ok(dialogText().includes("Named Charlotta, sounds like Ingvar"));
  assert.ok(dialogText().includes("Line a"));
  assert.ok(dialogText().includes("Before a"));
  assert.ok(dialogText().includes("After a"));
  assert.ok(button("It's Ingvar"));
  assert.ok(button("It's Charlotta"));
  assert.ok(button("Someone else"));
  assert.ok(button("Skip"));
  assert.ok(dialogText().includes("0 answered · 2 left"));
  assert.ok(dialogText().includes("7 of 10"));
  assert.ok(dialogText().includes("1 of 3"));
  const player = doc().querySelector("[data-player]");
  assert.equal(player.getAttribute("data-autoplay"), "true");
  assert.notEqual(player.getAttribute("data-player"), "none");
});

test("hides the alternative button when there is none", async (t) => {
  const calls = await mount(t, {
    start: person([
      card("a", { tier: 3, named: { name: "Ingvar", profileId: 1 }, alternative: null }),
    ]),
  });
  assert.ok(dialogText().includes("Named Ingvar, not sure"));
  assert.ok(button("It's Ingvar"));
  assert.equal(button("It's Charlotta"), undefined);
  assert.ok(button("Someone else"));
  await press("2");
  await settle();
  assert.equal(calls.answer.length, 0, "2 answers nothing without an alternative");
});

test("answers are serialized", async (t) => {
  const first = deferred();
  const start = person([card("a"), card("b"), card("c")]);
  const calls = await mount(t, {
    start,
    api: {
      answer: (request, n) => (n === 1 ? first.promise : { success: true, undoId: `u${n}` }),
      get: (_key, n) => ({
        success: true,
        person: person([card("b"), card("c"), card("d")].slice(n - 1)),
      }),
    },
  });
  await press("1");
  await press("1");
  await press("y");
  await click(button("It's Charlotta"));
  assert.equal(calls.answer.length, 1);
  assert.equal(calls.answer[0].suggestion.id, "line:a");
  assert.equal(calls.answer[0].answer, "yes");
  first.resolve({ success: true, undoId: "u1" });
  await settle();
  assert.ok(dialogText().includes("Line b"));
  await press("1", { repeat: true });
  assert.equal(calls.answer.length, 1, "a held key answers once");
  await press("1");
  await settle();
  assert.equal(calls.answer.length, 2);
  assert.equal(calls.answer[1].suggestion.id, "line:b");
  await press("2");
  await settle();
  assert.equal(calls.answer.length, 3);
  assert.equal(calls.answer[2].suggestion.id, "line:c");
  assert.deepEqual(calls.answer[2].answer, {
    name: "Charlotta",
    email: null,
    profileId: 2,
  });
  assert.deepEqual(calls.get.at(-1).options, { recentGroupKeys: ["4|b", "4|c"] });
});

test("shows the next card from a fresh peopleGet after an answer", async (t) => {
  const start = person([card("a"), card("x"), card("y")]);
  const calls = await mount(t, {
    start,
    api: {
      answer: () => ({ success: true, undoId: "u1", profileId: 1 }),
      get: () => ({
        success: true,
        person: person([card("b"), card("x"), card("y")], { clipCount: 8 }),
      }),
    },
  });
  await click(button("It's Ingvar"));
  await settle();
  assert.deepEqual(calls.get, [{ key: "p:1", options: { recentGroupKeys: ["4|a"] } }]);
  assert.ok(dialogText().includes("Line b"));
  assert.ok(!dialogText().includes("Line x"));
  assert.ok(dialogText().includes("1 answered · 3 left"));
  assert.ok(dialogText().includes("Voice: 7 → 8 clips"));
  assert.ok(dialogText().includes("1 new line now sounds like Ingvar"));
});

test("left arrow undoes the last answer", async (t) => {
  const calls = await mount(t, {
    start: person([card("a"), card("b")]),
    api: {
      answer: () => ({ success: true, undoId: "u1" }),
      get: (_key, n) => ({
        success: true,
        person: n === 1 ? person([card("b")]) : person([card("b"), card("a")]),
      }),
    },
  });
  await press("1");
  await settle();
  assert.ok(dialogText().includes("Line b"));
  assert.ok(dialogText().includes("1 answered"));
  await press("ArrowLeft");
  await settle();
  assert.deepEqual(calls.undo, ["u1"]);
  assert.equal(calls.get.length, 2);
  assert.ok(dialogText().includes("Line a"), "the undone card comes back");
  assert.ok(dialogText().includes("0 answered · 2 left"));
  await press("ArrowLeft");
  await settle();
  assert.deepEqual(calls.undo, ["u1"], "nothing more to undo");
});

test("session closes when the person disappears", async (t) => {
  const calls = await mount(t, {
    start: person([card("a")]),
    api: {
      answer: () => ({ success: true, undoId: "u1" }),
      get: () => ({ success: false, error: "person_not_found" }),
    },
  });
  await press("1");
  await settle();
  assert.equal(calls.close, 1);

  const external = await mount(t, {
    start: person([card("a")]),
    api: { get: () => ({ success: false, error: "person_not_found" }) },
  });
  await external.fireChanged();
  await settle();
  assert.equal(external.close, 1);
});

test("end state when only fillers remain", async (t) => {
  await mount(t, {
    start: person([card("mm", { useful: false }), card("ja", { useful: false })]),
  });
  assert.ok(dialogText().includes("Nothing more worth reviewing for Ingvar right now"));
  assert.ok(!dialogText().includes("Line mm"));
  assert.equal(button("It's Ingvar"), undefined);
  assert.ok(button("Done"));
});

test("skipped cards come back once the queue has nothing else", async (t) => {
  const calls = await mount(t, {
    start: person([card("a"), card("b")]),
    api: {
      answer: () => ({ success: true, undoId: "u1" }),
      get: () => ({ success: true, person: person([card("a")]) }),
    },
  });
  await press("s");
  assert.ok(dialogText().includes("Line b"));
  assert.equal(calls.answer.length, 0, "a skip is not recorded");
  await press("1");
  await settle();
  assert.equal(calls.answer[0].suggestion.id, "line:b");
  assert.ok(dialogText().includes("Line a"));
});

test("a stale line shows the next card without counting an answer", async (t) => {
  const calls = await mount(t, {
    start: person([card("a"), card("b")]),
    api: {
      answer: () => ({ success: false, error: "line_not_found" }),
      get: () => ({ success: true, person: person([card("b")]) }),
    },
  });
  await press("1");
  await settle();
  assert.equal(calls.answer.length, 1);
  assert.ok(dialogText().includes("Line b"));
  assert.ok(dialogText().includes("0 answered · 1 left"));
});

test("a sample answer that opens the group calls onOpenGroup", async (t) => {
  const calls = await mount(t, {
    start: person([card("a", { kind: "sample", tier: 0 })]),
    api: {
      answer: () => ({
        success: true,
        undoId: "u1",
        openGroup: { noteId: 4, speakerId: "s2", namedName: "Charlotta" },
      }),
      get: () => ({ success: true, person: person([]) }),
    },
  });
  await press("y");
  await settle();
  assert.deepEqual(calls.group, [{ noteId: 4, namedName: "Charlotta" }]);
});

test("a group answer that lands after the session closed opens nothing", async (t) => {
  const pending = deferred();
  const calls = await mount(t, {
    start: person([card("a", { kind: "sample", tier: 0 })]),
    api: {
      answer: () => pending.promise,
      get: () => ({ success: true, person: person([]) }),
    },
  });
  await press("y");
  await calls.rerender({ open: false });
  pending.resolve({
    success: true,
    undoId: "u1",
    openGroup: { noteId: 4, speakerId: "s2", namedName: "Charlotta" },
  });
  await settle();
  assert.deepEqual(calls.group, []);
});

test("a review of a group's lines shows only those lines, in queue order", async (t) => {
  const calls = await mount(t, {
    start: person([card("a"), card("b"), card("c", { useful: false }), card("d")]),
    props: { lineKeys: ["system|d", "system|c", "system|b"] },
    api: {
      get: (_key, n) => ({
        success: true,
        person: person(
          [card("a"), card("c", { useful: false }), card("d")].slice(0, n === 1 ? 3 : 1)
        ),
      }),
    },
  });
  assert.ok(dialogText().includes("Line b"));
  assert.ok(dialogText().includes("0 answered · 3 left"));
  await press("1");
  await settle();
  assert.equal(calls.answer[0].suggestion.id, "line:b");
  assert.ok(dialogText().includes("Line c"), "a filler in the group is still offered");
  await press("1");
  await settle();
  assert.ok(dialogText().includes("Nothing more worth reviewing for Ingvar right now"));
});

test("the Someone else picker shows no N key it can't take", async (t) => {
  await mount(t, { start: person([card("a")]) });
  await press("3");
  await settle();
  const row = button("Not Ingvar · not sure who");
  assert.ok(row);
  assert.equal(row.querySelector("kbd"), null);
});

test("Space replays, and Escape closes the picker before the session", async (t) => {
  const calls = await mount(t, { start: person([card("a")]) });
  await press(" ");
  assert.equal(doc().querySelector("[data-player]").getAttribute("data-replay"), "1");
  await press("3");
  await settle();
  assert.ok(button("Not Ingvar · not sure who"), "the picker is open");
  await press("Escape");
  await settle();
  assert.equal(button("Not Ingvar · not sure who"), undefined);
  assert.equal(calls.close, 0);
  await press("Escape");
  await settle();
  assert.equal(calls.close, 1);
});

test("a failed reload after an answer never answers the same line again", async (t) => {
  const calls = await mount(t, {
    start: person([card("a"), card("b")]),
    api: {
      answer: (_request, n) => ({ success: true, undoId: `u${n}` }),
      get: (_key, n) =>
        n === 1 ? { success: false, error: "x" } : { success: true, person: person([card("c")]) },
    },
  });
  await press("1");
  await settle();
  assert.ok(dialogText().includes("Something went wrong. Try again."));
  assert.ok(!dialogText().includes("Line a"));
  assert.ok(dialogText().includes("Line b"));
  assert.ok(dialogText().includes("1 answered · 1 left"));
  await press("1");
  await settle();
  assert.deepEqual(
    calls.answer.map((request) => request.suggestion.id),
    ["line:a", "line:b"]
  );
  assert.ok(dialogText().includes("Line c"));
  assert.ok(!dialogText().includes("Something went wrong"));
});

test("an undone card can be shown and answered again", async (t) => {
  const calls = await mount(t, {
    start: person([card("a"), card("b")]),
    api: {
      answer: (_request, n) => ({ success: true, undoId: `u${n}` }),
      get: (_key, n) =>
        n === 1
          ? { success: false, error: "x" }
          : { success: true, person: person([card("a"), card("b")]) },
    },
  });
  await press("1");
  await settle();
  assert.ok(!dialogText().includes("Line a"));
  await press("ArrowLeft");
  await settle();
  assert.deepEqual(calls.undo, ["u1"]);
  assert.ok(dialogText().includes("Line a"));
  await press("1");
  await settle();
  assert.deepEqual(
    calls.answer.map((request) => request.suggestion.id),
    ["line:a", "line:a"]
  );
});

test("after an answer the session waits for the fresh queue before showing or playing", async (t) => {
  const pending = deferred();
  const calls = await mount(t, {
    start: person([card("a"), card("b")]),
    api: {
      answer: () => ({ success: true, undoId: "u1" }),
      get: () => pending.promise,
    },
  });
  await press("1");
  await settle();
  assert.equal(doc().querySelector("[data-player]"), null, "no clip plays from the old queue");
  assert.ok(!dialogText().includes("Line b"));
  await press(" ");
  await press("1");
  assert.equal(calls.answer.length, 1);
  pending.resolve({ success: true, person: person([card("c")]) });
  await settle();
  assert.ok(dialogText().includes("Line c"));
  assert.equal(doc().querySelector("[data-player]").getAttribute("data-replay"), "0");
});

test("Space on a focused button is left to the button", async (t) => {
  await mount(t, { start: person([card("a")]) });
  await act(() => button("Skip").focus());
  await press(" ");
  assert.equal(doc().querySelector("[data-player]").getAttribute("data-replay"), "0");
});

test("the key hints are translated", async (t) => {
  await mount(t, { start: person([card("a")]) });
  const hints = [...doc().querySelectorAll("kbd")].map((el) => el.textContent);
  assert.ok(hints.includes("Space"));
  assert.ok(hints.includes("Esc"));
  const translation = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../../src/locales/de/translation.json"), "utf8")
  );
  assert.equal(translation.people.training.keys.space, "Leertaste");
});

test("a review of a movable bucket offers the move at its end, with undo", async (t) => {
  const moved = [];
  const undone = [];
  const ingvar = { key: "p:1", profileId: 1, name: "Ingvar" };
  await mount(t, {
    start: person([card("z")]),
    props: {
      lineKeys: ["system|a"],
      moveOffer: { noteId: 4, namedName: "Charlotta", voice: ingvar },
    },
    api: {
      undo: (undoId) => {
        undone.push(undoId);
        return { success: true };
      },
      extra: {
        peopleGroupVoices: async () => ({
          success: true,
          group: {
            noteId: 4,
            named: { name: "Charlotta", profileId: 2 },
            total: 10,
            heard: 3,
            buckets: [
              {
                voice: ingvar,
                lineKeys: ["system|x", "system|y"],
                samples: [],
                yes: 3,
                no: 0,
                canMove: true,
                reviewKey: "p:1",
                reviewable: 0,
              },
            ],
          },
        }),
        peopleMoveLines: async (request) => {
          moved.push(request);
          return { success: true, moved: 2, undoId: "m1" };
        },
      },
    },
  });
  await settle();
  assert.ok(dialogText().includes("Nothing more worth reviewing for Ingvar right now"));
  await click(button("Move the other 2 to Ingvar"));
  await settle();
  assert.deepEqual(moved, [
    {
      noteId: 4,
      lineKeys: ["system|x", "system|y"],
      to: { profileId: 1, name: "Ingvar", isSelf: false },
    },
  ]);
  assert.ok(dialogText().includes("Moved 2 lines to Ingvar"));
  await click(button("Undo"));
  await settle();
  assert.deepEqual(undone, ["m1"]);
});

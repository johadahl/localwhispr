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

let GroupVoicesDialog;
let PersonDetail;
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
    cachePrefix: "openwhispr-group-voices-",
    mockModules: {
      "/VoicePlayer": `
        import React from "react";
        export function VoicePlayer(props) {
          return React.createElement("span", {
            "data-player": props.source ? props.source.key : "none",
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
  ({ GroupVoicesDialog } = await vite.ssrLoadModule("/components/people/GroupVoicesDialog.tsx"));
  ({ PersonDetail } = await vite.ssrLoadModule("/components/people/PersonDetail.tsx"));
});

test.after(async () => {
  await happyWindow.happyDOM.close();
});

const doc = () => happyWindow.document;
const dialog = () => doc().querySelector('[role="dialog"]');
const dialogText = () => dialog()?.textContent ?? "";
const button = (label) =>
  [...doc().querySelectorAll("button")].find((el) => el.textContent.includes(label));
const act = (fn) => React.act(async () => fn());
const settle = async () => {
  for (let i = 0; i < 5; i++) await act(() => {});
};
const click = (element) => {
  assert.ok(element, "the control exists");
  return act(() => element.dispatchEvent(new happyWindow.MouseEvent("click", { bubbles: true })));
};

const INGVAR = { key: "p:1", profileId: 1, name: "Ingvar" };
const CHARLOTTA = { key: "p:2", profileId: 2, name: "Charlotta" };
const PEOPLE = [
  { key: "p:1", profileId: 1, name: "Ingvar", email: "ingvar@example.com", isSelf: false },
  { key: "p:2", profileId: 2, name: "Charlotta", email: null, isSelf: false },
  { key: "self", profileId: null, name: "You", email: null, isSelf: true },
];
const reviewButtons = () =>
  [...doc().querySelectorAll("button")].filter((el) => el.textContent.trim() === "Review");

const card = (key, text) => ({
  id: `line:${key}`,
  kind: "line",
  tier: 1,
  noteId: 4,
  noteTitle: "Check-in",
  noteDate: NOW - DAY,
  recordingId: "rec1",
  durationMs: 6000,
  named: { name: "Charlotta", profileId: 2 },
  groupKey: `4|${key}`,
  context: { before: null, after: null },
  certaintyLabel: "unsure",
  appProfileId: 1,
  appLabel: "Ingvar",
  alternative: { name: "Charlotta", profileId: 2, email: null, isSelf: false },
  useful: true,
  line: { source: "system", timestamp: 10, text, speaker: "speaker_0", recordingId: "rec1" },
  lineKey: key,
  speakerId: "speaker_0",
  certainty: 0.6,
  voiceGuess: { key: "p:1", profileId: 1, name: "Ingvar", score: 0.7 },
});

const group = (canMove) => ({
  noteId: 4,
  named: { name: "Charlotta", profileId: 2 },
  total: 50,
  heard: 4,
  buckets: [
    {
      voice: CHARLOTTA,
      lineKeys: ["system|1|a", "system|2|b"],
      samples: ["system|1|a", "system|2|b"],
      yes: 0,
      no: 0,
      canMove: false,
    },
    {
      voice: INGVAR,
      lineKeys: ["system|3|c", "system|4|d", "system|5|e"],
      samples: ["system|3|c", "system|4|d"],
      yes: canMove ? 3 : 1,
      no: 0,
      canMove,
    },
    {
      voice: null,
      lineKeys: ["system|6|f"],
      samples: ["system|6|f"],
      yes: 0,
      no: 0,
      canMove: false,
    },
  ],
});

function installApi(api = {}) {
  const calls = { group: [], move: [], get: [] };
  const changed = new Set();
  happyWindow.electronAPI = {
    peopleGroupVoices: async (noteId, namedName) => {
      calls.group.push({ noteId, namedName });
      return api.group ? api.group(calls.group.length) : { success: true, group: group(false) };
    },
    peopleMoveLines: async (request) => {
      calls.move.push(request);
      return api.move ? api.move(request) : { success: true, moved: request.lineKeys.length };
    },
    peopleGet: async (key, options) => {
      calls.get.push(key);
      return api.get ? api.get(key, options) : { success: false, error: "person_not_found" };
    },
    onPeopleChanged: (callback) => {
      changed.add(callback);
      return () => changed.delete(callback);
    },
  };
  calls.fireChanged = () => act(() => [...changed].forEach((callback) => callback()));
  return calls;
}

async function render(t, element) {
  const container = doc().createElement("div");
  doc().body.appendChild(container);
  const root = createRoot(container);
  t.after(async () => {
    await act(() => root.unmount());
    container.remove();
  });
  await act(() => root.render(element));
  await settle();
}

const person = (overrides = {}) => ({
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
  suggestionCount: 0,
  meetings: [],
  clips: [],
  suggestions: [],
  groupMismatches: [],
  ...overrides,
});

test("the banner appears with a groupMismatch and opens the dialog", async (t) => {
  const calls = installApi();
  await render(
    t,
    React.createElement(PersonDetail, {
      person: person({
        groupMismatches: [
          {
            noteId: 4,
            noteTitle: "Check-in",
            namedName: "Charlotta",
            soundsLike: { name: "Ingvar", profileId: 1 },
            count: 38,
          },
        ],
      }),
      people: [],
      onAnswer: async () => {},
      onRemoveClip: () => {},
      onDelete: () => {},
      onMerge: () => {},
      onOpenNote: () => {},
    })
  );
  assert.ok(
    doc().body.textContent.includes("38 lines named Charlotta in Check-in sound like Ingvar")
  );
  assert.equal(dialog(), null);
  await click(button("Review them"));
  await settle();
  assert.deepEqual(calls.group, [{ noteId: 4, namedName: "Charlotta" }]);
  assert.ok(dialogText().includes("Break up a voice group"));
  assert.ok(dialogText().includes("Sounds like Ingvar"));
  assert.ok(dialogText().includes("Matches name"));
  assert.ok(dialogText().includes("Not sure"));
});

test("Move is disabled until canMove", async (t) => {
  const calls = installApi();
  const reviews = [];
  await render(
    t,
    React.createElement(GroupVoicesDialog, {
      noteId: 4,
      namedName: "Charlotta",
      open: true,
      people: PEOPLE,
      onClose: () => {},
      onReview: (lineKeys, personKey) => reviews.push({ lineKeys, personKey }),
    })
  );
  const move = () => button("Move 3 to Ingvar");
  assert.ok(move(), "the voice that isn't the name offers Move");
  assert.equal(move().disabled, true);
  await click(move());
  assert.equal(calls.move.length, 0);

  await click(reviewButtons()[0]);
  assert.deepEqual(reviews, [
    { lineKeys: ["system|3|c", "system|4|d", "system|5|e"], personKey: "p:1" },
  ]);

  const next = installApi({ group: () => ({ success: true, group: group(true) }) });
  await calls.fireChanged();
  await settle();
  assert.equal(move().disabled, false);
  await click(move());
  await settle();
  assert.deepEqual(next.move, [
    {
      noteId: 4,
      lineKeys: ["system|3|c", "system|4|d", "system|5|e"],
      to: { profileId: 1, name: "Ingvar", isSelf: false },
    },
  ]);
  assert.equal(next.group.length, 2, "the group reloads after the move");
});

test("a refused move shows the error and reloads the group", async (t) => {
  const calls = installApi({
    group: () => ({ success: true, group: group(true) }),
    move: () => ({ success: false, error: "move_not_allowed" }),
  });
  await render(
    t,
    React.createElement(GroupVoicesDialog, {
      noteId: 4,
      namedName: "Charlotta",
      open: true,
      people: PEOPLE,
      onClose: () => {},
      onReview: () => {},
    })
  );
  await click(button("Move 3 to Ingvar"));
  await settle();
  assert.equal(calls.move.length, 1);
  assert.equal(calls.group.length, 2);
  assert.ok(dialogText().includes("Something went wrong. Try again."));
});

test("on Charlotta's page, Review on the Ingvar bucket opens Ingvar's session with that bucket's lines", async (t) => {
  const calls = installApi({
    get: () => ({
      success: true,
      person: person({
        suggestions: [card("system|9|z", "Line z"), card("system|4|d", "Line d")],
        suggestionCount: 2,
      }),
    }),
  });
  await render(
    t,
    React.createElement(PersonDetail, {
      person: person({
        key: "p:2",
        profileId: 2,
        name: "Charlotta",
        email: null,
        groupMismatches: [
          {
            noteId: 4,
            noteTitle: "Check-in",
            namedName: "Charlotta",
            soundsLike: { name: "Ingvar", profileId: 1 },
            count: 3,
          },
        ],
      }),
      people: PEOPLE,
      onAnswer: async () => {},
      onRemoveClip: () => {},
      onDelete: () => {},
      onMerge: () => {},
      onOpenNote: () => {},
    })
  );
  await click(button("Review them"));
  await settle();
  await click(reviewButtons()[0]);
  await settle();
  assert.deepEqual(calls.get, ["p:1"]);
  assert.ok(dialogText().includes("Training Ingvar's voice"));
  assert.ok(dialogText().includes("Line d"), "the bucket's line is asked about");
  assert.ok(!dialogText().includes("Line z"), "a line outside the bucket is not");
  assert.ok(dialogText().includes("0 answered · 1 left"));
});

test("Review is off for a voice that isn't in the people list", async (t) => {
  installApi();
  await render(
    t,
    React.createElement(GroupVoicesDialog, {
      noteId: 4,
      namedName: "Charlotta",
      open: true,
      people: PEOPLE.filter((entry) => entry.key !== "p:1"),
      onClose: () => {},
      onReview: () => {},
    })
  );
  const [ingvar, notSure] = reviewButtons();
  assert.equal(ingvar.disabled, true);
  assert.equal(notSure.disabled, false, "Not sure reviews the named person, who is listed");
});

test("the summary counts the lines named and the ones the user has heard", async (t) => {
  installApi();
  await render(
    t,
    React.createElement(GroupVoicesDialog, {
      noteId: 4,
      namedName: "Charlotta",
      open: true,
      people: PEOPLE,
      onClose: () => {},
      onReview: () => {},
    })
  );
  assert.ok(dialogText().includes("50 lines named Charlotta, 4 heard by you"));
});

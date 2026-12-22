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
  "MutationObserver",
  "getComputedStyle",
  "KeyboardEvent",
  "MouseEvent",
  "Event",
  "CustomEvent",
  "ResizeObserver",
  "DOMRect",
];

let PeopleView;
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
    cachePrefix: "openwhispr-people-view-restore-",
    mockModules: {
      "/ui/useToast": `export function useToast() { return { toast() {} }; }`,
      "/PersonDetail": `
        import React from "react";
        export function PersonDetail(props) {
          globalThis.__personDetailProps = props;
          return React.createElement("div", {
            id: "detail",
            "data-key": props.person.key,
            "data-tab": props.tab,
            "data-query": "q:" + props.filters.query,
            "data-role": props.filters.role,
            "data-with": String(props.filters.withKey),
            "data-scroll": String(props.scrollToNoteId),
          });
        }`,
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
  ({ default: PeopleView } = await vite.ssrLoadModule("/components/people/PeopleView.tsx"));
});

test.after(async () => {
  await happyWindow.happyDOM.close();
});

const act = (fn) => React.act(async () => fn());

const person = (key, name, overrides = {}) => ({
  key,
  profileId: Number(key.slice(2)),
  name,
  email: `${name.toLowerCase()}@example.com`,
  isSelf: false,
  state: "learning",
  clipCount: 0,
  clipMeetings: 0,
  review: null,
  meetingCount: 1,
  lastMetAt: 0,
  suggestionCount: 0,
  ...overrides,
});

const ANNA = person("p:1", "Anna");
const BOB = person("p:2", "Bob");
const RESTORE = {
  personKey: "p:1",
  tab: "voice",
  filters: { query: "budget", role: "invited", withKey: "p:2" },
  noteId: 4,
};

function inOrderServer(people) {
  const queue = [];
  const serve = (value) => new Promise((resolve) => queue.push(() => resolve(value)));
  const api = {
    changed: null,
    peopleList: () => serve({ success: true, people }),
    peopleGet: (key) =>
      serve({
        success: true,
        person: {
          ...people.find((entry) => entry.key === key),
          meetings: [],
          clips: [],
          suggestions: [],
          groupMismatches: [],
        },
      }),
    peopleMerge: async () => ({ success: true }),
    peopleDelete: async () => ({ success: true }),
    onPeopleChanged: (callback) => {
      api.changed = callback;
      return () => {};
    },
  };
  const drain = async () => {
    for (let i = 0; i < 20; i++) {
      const next = queue.shift();
      await act(() => next?.());
    }
  };
  return { api, drain };
}

async function mount(element, server) {
  happyWindow.electronAPI = server.api;
  const container = happyWindow.document.createElement("div");
  happyWindow.document.body.appendChild(container);
  const root = createRoot(container);
  await act(() => root.render(element));
  const shown = () => ({ ...container.querySelector("#detail")?.dataset });
  return { shown, unmount: () => act(() => root.unmount()) };
}

const RESTORED = {
  key: "p:1",
  tab: "voice",
  query: "q:budget",
  role: "invited",
  with: "p:2",
  scroll: "4",
};

for (const [label, strict, broadcast] of [
  ["one load", false, false],
  ["a people-changed broadcast during the first load", false, true],
  ["StrictMode's double mount", true, false],
]) {
  test(`going back keeps the tab, filters and scroll through ${label}`, async () => {
    const server = inOrderServer([ANNA, BOB]);
    const view = React.createElement(PeopleView, { onOpenNote() {}, restore: RESTORE });
    const { shown, unmount } = await mount(
      strict ? React.createElement(React.StrictMode, null, view) : view,
      server
    );
    if (broadcast) server.api.changed();
    await server.drain();
    assert.deepEqual(shown(), RESTORED);
    await unmount();
  });
}

test("merging into someone else starts their page on Meetings with no filters", async () => {
  const server = inOrderServer([ANNA, BOB]);
  const { shown, unmount } = await mount(
    React.createElement(PeopleView, { onOpenNote() {}, restore: RESTORE }),
    server
  );
  await server.drain();
  await act(() => globalThis.__personDetailProps.onMerge("p:2"));
  await server.drain();
  assert.deepEqual(shown(), {
    key: "p:2",
    tab: "meetings",
    query: "q:",
    role: "all",
    with: "null",
    scroll: "null",
  });
  await unmount();
});

test("deleting a person clears the filters before the page moves on", async () => {
  const server = inOrderServer([ANNA, BOB]);
  const { shown, unmount } = await mount(
    React.createElement(PeopleView, { onOpenNote() {}, restore: RESTORE }),
    server
  );
  await server.drain();
  await act(() => globalThis.__personDetailProps.onDelete());
  const after = shown();
  assert.equal(after.tab, "meetings");
  assert.equal(after.query, "q:");
  assert.equal(after.role, "all");
  assert.equal(after.with, "null");
  await unmount();
});

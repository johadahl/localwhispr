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

let PersonMeetingsTab;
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
    cachePrefix: "openwhispr-person-meetings-tab-",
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
  ({ PersonMeetingsTab } = await vite.ssrLoadModule("/components/people/PersonMeetingsTab.tsx"));
});

test.after(async () => {
  await happyWindow.happyDOM.close();
});

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

const meeting = (noteId) => ({
  noteId,
  title: `Meeting ${noteId}`,
  date: NOW - noteId * DAY,
  folderId: null,
  spaceId: 1,
  spoke: true,
  invited: false,
  lines: 2,
  recordingExpiresAt: null,
  others: [],
  unnamed: 0,
  lengthMs: 30 * 60_000,
});

test("every meeting gets its summary, however many there are", async () => {
  const meetings = Array.from({ length: 620 }, (_, i) => meeting(i + 1));
  const calls = [];
  happyWindow.electronAPI = {
    peopleMeetingSummaries: async (ids) => {
      calls.push(ids.length);
      return {
        success: true,
        summaries: Object.fromEntries(ids.slice(0, 500).map((id) => [id, `Summary of ${id}`])),
      };
    },
  };
  const container = happyWindow.document.createElement("div");
  happyWindow.document.body.appendChild(container);
  const root = createRoot(container);
  await React.act(async () =>
    root.render(
      React.createElement(PersonMeetingsTab, {
        person: {
          key: "self",
          profileId: null,
          name: "You",
          email: null,
          isSelf: true,
          meetings,
        },
        people: [],
        filters: { query: "", role: "all", withKey: null },
        onFiltersChange() {},
        onOpenNote() {},
      })
    )
  );
  await React.act(async () => {});
  assert.deepEqual(calls, [500, 120]);
  const last = container.querySelector("#person-meeting-620");
  assert.match(last.textContent, /Summary of 620/);
  assert.doesNotMatch(container.textContent, /No AI summary yet/);
  await React.act(async () => root.unmount());
});

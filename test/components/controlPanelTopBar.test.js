const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const i18next = require("i18next");
const { initReactI18next } = require("react-i18next");
const { renderStatic } = require("../helpers/harness/reactSsr");

async function topBar(props) {
  if (!i18next.isInitialized) {
    const en = JSON.parse(
      fs.readFileSync(path.join(__dirname, "../../src/locales/en/translation.json"), "utf8")
    );
    await i18next.use(initReactI18next).init({
      lng: "en",
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    });
  }
  const module = await import("../../src/components/ControlPanelTopBar.tsx");
  const ControlPanelTopBar = module.default.default ?? module.default;
  return renderStatic(ControlPanelTopBar, {
    title: "Notes",
    sidebarCollapsed: false,
    onToggleSidebar() {},
    onOpenSearch() {},
    onExitSidePanel() {},
    breadcrumb: React.createElement("nav", { id: "people-trail" }, "People › Anna › Weekly"),
    ...props,
  });
}

test("the People trail shows in place of the title in the normal layout", async () => {
  const html = await topBar({ isSidePanelLayout: false });
  assert.match(html, /id="people-trail"/);
  assert.doesNotMatch(html, /<h1/);
});

test("the People trail shows beside Back to notes in the side-panel layout", async () => {
  const html = await topBar({ isSidePanelLayout: true });
  assert.match(html, /Back to notes/);
  assert.match(html, /id="people-trail"/);
  assert.match(html, /class="[^"]*col-span-2/);
});

test("the side-panel layout shows no trail when nothing was opened from People", async () => {
  const html = await topBar({ isSidePanelLayout: true, breadcrumb: undefined });
  assert.match(html, /Back to notes/);
  assert.doesNotMatch(html, /people-trail/);
});

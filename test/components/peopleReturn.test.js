const test = require("node:test");
const assert = require("node:assert/strict");

const NO_FILTERS = { query: "", role: "all", withKey: null };

test("the return target lives only while its note is open in Notes", async () => {
  const { keepsPeopleReturn } = await import("../../src/components/people/peopleReturn.ts");
  const ret = {
    personKey: "p:1",
    personName: "Maja",
    tab: "meetings",
    filters: NO_FILTERS,
    noteId: 7,
  };
  assert.equal(keepsPeopleReturn(ret, "personal-notes", 7), true);
  assert.equal(keepsPeopleReturn(ret, "personal-notes", 8), false);
  assert.equal(keepsPeopleReturn(ret, "personal-notes", null), false);
  assert.equal(keepsPeopleReturn(ret, "home", 7), false);
  assert.equal(keepsPeopleReturn(ret, "people", 7), false);
  assert.equal(keepsPeopleReturn(null, "personal-notes", 7), false);
});

test("⌘[ is back, except while typing", async () => {
  const { isBackShortcut } = await import("../../src/components/people/peopleReturn.ts");
  const key = (over) => ({
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    key: "[",
    target: null,
    ...over,
  });
  assert.equal(isBackShortcut(key()), true);
  assert.equal(isBackShortcut(key({ target: { tagName: "BUTTON", closest: () => null } })), true);
  assert.equal(isBackShortcut(key({ metaKey: false })), false);
  assert.equal(isBackShortcut(key({ metaKey: false, ctrlKey: true })), false);
  assert.equal(isBackShortcut(key({ shiftKey: true })), false);
  assert.equal(isBackShortcut(key({ altKey: true })), false);
  assert.equal(isBackShortcut(key({ key: "]" })), false);
  assert.equal(isBackShortcut(key({ target: { tagName: "INPUT", closest: () => null } })), false);
  assert.equal(
    isBackShortcut(key({ target: { tagName: "textarea", closest: () => null } })),
    false
  );
  assert.equal(isBackShortcut(key({ target: { tagName: "SELECT", closest: () => null } })), false);
  assert.equal(
    isBackShortcut(
      key({
        target: {
          tagName: "P",
          closest: (selector) => (selector.includes("contenteditable") ? {} : null),
        },
      })
    ),
    false
  );
  assert.equal(
    isBackShortcut(
      key({ target: { tagName: "DIV", isContentEditable: true, closest: () => null } })
    ),
    false
  );
});

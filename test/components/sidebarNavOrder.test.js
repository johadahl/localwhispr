const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/components/sidebarNavOrder.ts");

const items = (...ids) => ids.map((id) => ({ id }));
const idsOf = (list) => list.map((item) => item.id);

test("no saved order keeps the default order", async () => {
  const { applyNavOrder } = await load();
  const defaults = items("home", "chat", "notes");
  assert.equal(applyNavOrder(defaults, []), defaults);
  assert.equal(applyNavOrder(defaults, null), defaults);
  assert.equal(applyNavOrder(defaults, "home"), defaults);
});

test("a saved order is applied and unknown or repeated ids are ignored", async () => {
  const { applyNavOrder } = await load();
  const result = applyNavOrder(items("home", "chat", "notes"), [
    "notes",
    "gone",
    "home",
    "notes",
    7,
    "chat",
  ]);
  assert.deepEqual(idsOf(result), ["notes", "home", "chat"]);
});

test("a tab added after the order was saved lands after its default predecessor", async () => {
  const { applyNavOrder } = await load();
  const defaults = items("home", "insights", "chat", "people", "upload");
  assert.deepEqual(idsOf(applyNavOrder(defaults, ["upload", "chat", "home", "insights"])), [
    "upload",
    "chat",
    "people",
    "home",
    "insights",
  ]);
  assert.deepEqual(idsOf(applyNavOrder(items("first", "a", "b"), ["b", "a"])), ["first", "b", "a"]);
});

test("moveToGap moves an id into the gap before the given index", async () => {
  const { moveToGap } = await load();
  const ids = ["a", "b", "c", "d"];
  assert.deepEqual(moveToGap(ids, "a", 4), ["b", "c", "d", "a"]);
  assert.deepEqual(moveToGap(ids, "d", 0), ["d", "a", "b", "c"]);
  assert.deepEqual(moveToGap(ids, "b", 3), ["a", "c", "b", "d"]);
  assert.deepEqual(moveToGap(ids, "c", 1), ["a", "c", "b", "d"]);
  assert.equal(moveToGap(ids, "b", 1), ids);
  assert.equal(moveToGap(ids, "b", 2), ids);
  assert.equal(moveToGap(ids, "x", 0), ids);
  assert.deepEqual(moveToGap(ids, "a", 99), ["b", "c", "d", "a"]);
});

test("gapFromPointer picks the gap the pointer is closest to", async () => {
  const { gapFromPointer, isNoOpGap } = await load();
  const midpoints = [16, 50, 84];
  assert.equal(gapFromPointer(midpoints, 0), 0);
  assert.equal(gapFromPointer(midpoints, 30), 1);
  assert.equal(gapFromPointer(midpoints, 70), 2);
  assert.equal(gapFromPointer(midpoints, 200), 3);
  assert.equal(isNoOpGap(["a", "b", "c"], "b", 1), true);
  assert.equal(isNoOpGap(["a", "b", "c"], "b", 2), true);
  assert.equal(isNoOpGap(["a", "b", "c"], "b", 0), false);
});

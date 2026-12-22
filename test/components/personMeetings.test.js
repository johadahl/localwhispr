const test = require("node:test");
const assert = require("node:assert/strict");

const DEC_15 = new Date(2026, 11, 15, 10, 0).getTime();
const DEC_8 = new Date(2026, 11, 8, 14, 30).getTime();
const NOV_20 = new Date(2026, 10, 20, 9, 0).getTime();
const NOV_3 = new Date(2026, 10, 3, 9, 0).getTime();

const att = (key, name, spoke) => ({ key, name, spoke });

const meeting = (overrides) => ({
  noteId: 0,
  title: "",
  date: null,
  folderId: null,
  spaceId: null,
  spoke: true,
  invited: false,
  lines: 4,
  recordingExpiresAt: null,
  others: [],
  unnamed: 0,
  lengthMs: null,
  ...overrides,
});

const M = [
  meeting({
    noteId: 1,
    title: "Kickoff",
    date: DEC_15,
    others: [att("p:2", "Erik", true)],
    lengthMs: 3_600_000,
  }),
  meeting({ noteId: 2, title: "Planning", date: DEC_8, lengthMs: null }),
  meeting({
    noteId: 3,
    title: "Design review",
    date: NOV_20,
    spoke: false,
    lines: 0,
    others: [att("p:2", "Erik", true), att("p:3", "Lina", false), att("p:4", "Olle", false)],
    unnamed: 1,
    lengthMs: 1_800_000,
  }),
  meeting({
    noteId: 4,
    title: "All hands",
    date: NOV_3,
    spoke: false,
    invited: true,
    lines: 0,
    lengthMs: 900_000,
  }),
];

const ids = (meetings) => meetings.map((m) => m.noteId);

const load = () => import("../../src/components/people/personMeetings.ts");

test("search covers title, attendee names and summary", async () => {
  const { filterMeetings, NO_MEETING_FILTERS } = await load();
  assert.deepEqual(ids(filterMeetings(M, { ...NO_MEETING_FILTERS, query: "erik" }, {})), [1, 3]);
  assert.deepEqual(
    ids(
      filterMeetings(
        M,
        { ...NO_MEETING_FILTERS, query: "backlog" },
        { 2: "Put it in the backlog." }
      )
    ),
    [2]
  );
  assert.deepEqual(ids(filterMeetings(M, { ...NO_MEETING_FILTERS, query: "  DESIGN " }, {})), [3]);
});

test("role and together-with filters combine", async () => {
  const { filterMeetings } = await load();
  assert.deepEqual(ids(filterMeetings(M, { query: "", role: "invited", withKey: null }, {})), [4]);
  assert.deepEqual(ids(filterMeetings(M, { query: "", role: "spoke", withKey: "p:2" }, {})), [1]);
});

test("months group newest first with locale labels", async () => {
  const { groupByMonth } = await load();
  assert.deepEqual(
    groupByMonth(M, "en").map((g) => g.label),
    ["December 2026", "November 2026"]
  );
});

test("meetings without a date are grouped last as undated", async () => {
  const { groupByMonth } = await load();
  const groups = groupByMonth([meeting({ noteId: 9 }), ...[...M].reverse()], "en");
  assert.deepEqual(
    groups.map((g) => [g.key, g.label, ids(g.meetings)]),
    [
      ["2026-12", "December 2026", [1, 2]],
      ["2026-11", "November 2026", [3, 4]],
      ["undated", "", [9]],
    ]
  );
});

test("co-attendees are counted and capped", async () => {
  const { coAttendees } = await load();
  assert.deepEqual(coAttendees(M, 2), [
    { key: "p:2", name: "Erik", count: 2 },
    { key: "p:3", name: "Lina", count: 1 },
  ]);
});

test("stats sum known lengths and find the first meeting", async () => {
  const { meetingStats } = await load();
  assert.deepEqual(meetingStats(M), { count: 4, totalMs: 6_300_000, firstAt: NOV_3 });
  assert.deepEqual(meetingStats([]), { count: 0, totalMs: 0, firstAt: null });
});

test("role counts follow the role filter", async () => {
  const { roleCounts } = await load();
  assert.deepEqual(roleCounts(M), { all: 4, spoke: 2, invited: 1 });
});

test("others list keeps two names, counts the rest and the unnamed", async () => {
  const { othersList } = await load();
  assert.deepEqual(othersList(M[2].others, 1), { names: ["Erik", "Lina"], more: 1, unnamed: 1 });
});

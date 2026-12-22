const test = require("node:test");
const assert = require("node:assert/strict");

const { meetingLengthMs } = require("../../src/helpers/meetingLength.js");

test("relative seconds: last end minus first start", () => {
  assert.equal(meetingLengthMs([{ timestamp: 2 }, { timestamp: 60, endTimestamp: 75 }]), 73_000);
});

test("epoch ms in one recording", () => {
  assert.equal(
    meetingLengthMs([{ timestamp: 1_766_000_000_000 }, { timestamp: 1_766_000_900_000 }]),
    900_000
  );
});

test("two recordings hours apart are summed, not spanned", () => {
  const a = [
    { timestamp: 0, recordingId: "a" },
    { timestamp: 600, recordingId: "a" },
  ];
  const b = [
    { timestamp: 0, recordingId: "b" },
    { timestamp: 300, recordingId: "b" },
  ];
  assert.equal(meetingLengthMs([...a, ...b]), 900_000);
});

test("a recording mixing seconds and epoch ms is skipped", () => {
  assert.equal(meetingLengthMs([{ timestamp: 3 }, { timestamp: 1_766_000_000_000 }]), null);
});

test("no timing gives null", () => {
  assert.equal(meetingLengthMs([{ text: "hi" }]), null);
  assert.equal(meetingLengthMs([]), null);
});

test("an end stored as end counts, and non-finite times are ignored", () => {
  assert.equal(
    meetingLengthMs([
      { timestamp: 10 },
      { timestamp: 20, end: 40 },
      { timestamp: Number.NaN, endTimestamp: Infinity },
      { timestamp: "5" },
    ]),
    30_000
  );
});

test("a mixed recording is skipped while the others still count", () => {
  assert.equal(
    meetingLengthMs([
      { timestamp: 3, recordingId: "mixed" },
      { timestamp: 1_766_000_000_000, recordingId: "mixed" },
      { timestamp: 0, recordingId: "ok" },
      { timestamp: 120, recordingId: "ok" },
    ]),
    120_000
  );
});

test("a missing transcript gives null", () => {
  assert.equal(meetingLengthMs(null), null);
  assert.equal(meetingLengthMs(undefined), null);
});

test("a resumed note without recording ids counts each session, not the day between", () => {
  const monday = Date.UTC(2026, 11, 14, 10, 0, 0);
  const tuesday = monday + 24 * 3_600_000;
  const session = (start) =>
    Array.from({ length: 7 }, (_, i) => ({ timestamp: start + i * 5 * 60_000 }));
  assert.equal(meetingLengthMs([...session(monday), ...session(tuesday)]), 60 * 60_000);
});

test("a pause of a few minutes inside one session still counts", () => {
  assert.equal(
    meetingLengthMs([
      { timestamp: 0, recordingId: "r" },
      { timestamp: 600, recordingId: "r" },
    ]),
    600_000
  );
});

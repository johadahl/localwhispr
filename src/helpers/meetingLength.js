const { isEpoch } = require("./meetingRecordingTimeline");

const SESSION_GAP_MS = 15 * 60_000;

const finite = (value) => (Number.isFinite(value) ? value : null);

function meetingLengthMs(transcript) {
  if (!Array.isArray(transcript)) return null;
  const groups = new Map();
  for (const seg of transcript) {
    const start = finite(seg?.timestamp);
    if (start == null) continue;
    const end = finite(seg.endTimestamp) ?? finite(seg.end) ?? start;
    const id = seg.recordingId ?? null;
    let group = groups.get(id);
    if (!group) {
      group = { spans: [], epoch: 0, relative: 0 };
      groups.set(id, group);
    }
    for (const value of [start, end]) {
      if (isEpoch(value)) group.epoch += 1;
      else group.relative += 1;
    }
    group.spans.push([start, Math.max(start, end)]);
  }
  let total = 0;
  for (const group of groups.values()) {
    if (group.epoch > 0 && group.relative > 0) continue;
    const scale = group.epoch > 0 ? 1 : 1000;
    const spans = group.spans
      .map(([start, end]) => [start * scale, end * scale])
      .sort((a, b) => a[0] - b[0]);
    let [from, to] = spans[0];
    for (const [start, end] of spans.slice(1)) {
      if (start - to > SESSION_GAP_MS) {
        total += to - from;
        from = start;
      }
      to = Math.max(to, end);
    }
    total += to - from;
  }
  total = Math.round(total);
  return total > 0 ? total : null;
}

module.exports = { meetingLengthMs };

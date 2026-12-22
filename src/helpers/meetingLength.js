const { isEpoch } = require("./meetingRecordingTimeline");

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
      group = { min: Infinity, max: -Infinity, epoch: 0, relative: 0 };
      groups.set(id, group);
    }
    for (const value of [start, end]) {
      if (isEpoch(value)) group.epoch += 1;
      else group.relative += 1;
    }
    group.min = Math.min(group.min, start);
    group.max = Math.max(group.max, end);
  }
  let total = 0;
  for (const group of groups.values()) {
    if (group.epoch > 0 && group.relative > 0) continue;
    const span = Math.round((group.max - group.min) * (group.epoch > 0 ? 1 : 1000));
    if (span > 0) total += span;
  }
  return total > 0 ? total : null;
}

module.exports = { meetingLengthMs };

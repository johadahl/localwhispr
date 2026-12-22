import type { TranscriptSegment } from "../stores/meetingRecordingStore";
import type { VoiceLine, VoicePersonAnswer } from "../types/people";

export function toVoiceLine(segment: TranscriptSegment | undefined | null): VoiceLine | null {
  if (!segment || !Number.isFinite(segment.timestamp)) return null;
  return {
    source: segment.source,
    timestamp: segment.timestamp as number,
    ...(Number.isFinite(segment.endTimestamp) ? { end: segment.endTimestamp } : {}),
    text: segment.text,
    speaker: segment.speaker ?? null,
    recordingId: segment.recordingId ?? null,
  };
}

type KeyedLine = Pick<TranscriptSegment, "source" | "text"> & { timestamp?: number | null };

export const lineKey = (segment: KeyedLine) =>
  [
    segment.source,
    segment.timestamp ?? "",
    String(segment.text || "")
      .trim()
      .replace(/\s+/g, " "),
  ].join("|");

export function voiceLineFromKey(key: string): VoiceLine | null {
  const first = key.indexOf("|");
  const second = first < 0 ? -1 : key.indexOf("|", first + 1);
  if (second < 0) return null;
  const source = key.slice(0, first);
  const stamp = key.slice(first + 1, second);
  const timestamp = Number(stamp);
  if ((source !== "mic" && source !== "system") || stamp === "" || !Number.isFinite(timestamp)) {
    return null;
  }
  return { source, timestamp, text: key.slice(second + 1), speaker: null, recordingId: null };
}

export const voiceLines = (rows: TranscriptSegment[]) =>
  rows.map(toVoiceLine).filter((line): line is VoiceLine => Boolean(line));

export function voiceReviewRequest(
  noteId: number,
  segment: TranscriptSegment | undefined | null,
  { appLabel, answer }: { appLabel: string | null; answer: VoicePersonAnswer }
) {
  const line = toVoiceLine(segment);
  if (!segment || !line) return null;
  return {
    noteId,
    line,
    appProfileId: !segment.speakerName ? (segment.suggestedProfileId ?? null) : null,
    appLabel,
    answer,
  };
}

export type VoiceState = "none" | "learning" | "confident";

export interface VoiceReviewScore {
  right: number;
  wrong: number;
  lines: number;
  meetings: number;
  score: number | null;
}

export interface PersonSummary {
  key: string;
  profileId: number | null;
  name: string;
  email: string | null;
  isSelf: boolean;
  state: VoiceState;
  clipCount: number;
  clipMeetings: number;
  review: VoiceReviewScore | null;
  meetingCount: number;
  lastMetAt: number | null;
  suggestionCount: number;
}

export interface MeetingAttendee {
  key: string;
  name: string;
  spoke: boolean;
}

export interface PersonMeeting {
  noteId: number;
  title: string;
  date: number | null;
  folderId: number | null;
  spaceId: number | null;
  spoke: boolean;
  invited: boolean;
  lines: number;
  recordingExpiresAt: number | null;
  others: MeetingAttendee[];
  unnamed: number;
  lengthMs: number | null;
}

export interface VoiceClipItem {
  id: number;
  noteId: number | null;
  noteTitle: string | null;
  text: string;
  source: "mic" | "system" | null;
  durationMs: number | null;
  createdAt: string;
  verified: boolean;
}

export interface VoiceLine {
  source: "mic" | "system";
  timestamp: number;
  end?: number;
  text: string;
  speaker?: string | null;
  recordingId?: string | null;
}

export interface VoicePick {
  key: string;
  profileId: number | null;
  name: string;
}

export interface VoiceGuess extends VoicePick {
  score: number;
}

export interface QueueNamed {
  name: string;
  profileId: number | null;
}

export interface QueueAlternative {
  name: string;
  profileId: number | null;
  email: string | null;
  isSelf: boolean;
}

export interface QueueContextLine {
  name: string | null;
  text: string;
}

export interface QueueCardLine {
  source: "mic" | "system";
  timestamp: number;
  text: string;
  speaker: string | null;
  recordingId: string;
}

interface QueueCardBase {
  id: string;
  noteTitle: string | null;
  noteDate: number | null;
  recordingId: string;
  durationMs: number;
  named: QueueNamed | null;
  groupKey: string;
  context: { before: QueueContextLine | null; after: QueueContextLine | null };
  certaintyLabel: "strong" | "unsure";
  appProfileId: number | null;
  appLabel: string | null;
  alternative: QueueAlternative | null;
  useful: boolean;
}

export interface LineQueueCard extends QueueCardBase {
  kind: "line";
  tier: 1 | 2 | 3;
  noteId: number;
  noteTitle: string | null;
  line: QueueCardLine;
  lineKey: string;
  speakerId: string | null;
  certainty: number;
  voiceGuess: VoiceGuess;
}

export interface SampleQueueCard extends QueueCardBase {
  kind: "sample";
  tier: 0;
  noteId: number;
  noteTitle: string | null;
  line: QueueCardLine;
  lineKey: string;
  speakerId: string | null;
  lineCount: number;
  certainty: null;
  voiceGuess: null;
}

export interface ClipQueueCard extends QueueCardBase {
  kind: "clip";
  tier: "unverified";
  clipId: number;
  noteId: number | null;
  line: Omit<QueueCardLine, "timestamp"> & { timestamp: number | null };
  lineKey: string | null;
  speakerId: string | null;
  certainty: number | null;
  voiceGuess: null;
}

export type QueueCard = LineQueueCard | SampleQueueCard | ClipQueueCard;

export type VoiceSuggestion = QueueCard;

export interface GroupMismatch {
  noteId: number;
  noteTitle: string | null;
  namedName: string;
  soundsLike: { name: string; profileId: number | null };
  count: number;
  canMove: boolean;
  moveCount: number;
}

export interface GroupVoicesBucket {
  voice: VoicePick | null;
  lineKeys: string[];
  samples: { lineKey: string; recordingId: string | null }[];
  yes: number;
  no: number;
  canMove: boolean;
  reviewKey: string | null;
  reviewable: number;
}

export interface GroupVoices {
  noteId: number;
  named: QueueNamed;
  total: number;
  heard: number;
  buckets: GroupVoicesBucket[];
}

export interface LineHint {
  lineKey: string;
  name: string;
  profileId: number | null;
}

export interface PersonDetail extends PersonSummary {
  meetings: PersonMeeting[];
  clips: VoiceClipItem[];
  suggestions: QueueCard[];
  groupMismatches: GroupMismatch[];
}

export interface VoicePersonAnswer {
  profileId?: number | null;
  name?: string;
  email?: string | null;
  isSelf?: boolean;
}

export type VoiceSuggestionAnswer = "yes" | "not" | VoicePersonAnswer;

export interface AnswerResult {
  success: boolean;
  error?: string;
  profileId?: number | null;
  clipIds?: number[];
  undoId?: string;
  openGroup?: { noteId: number; speakerId: string; namedName: string };
}

export interface MoveLinesRequest {
  noteId: number;
  lineKeys: string[];
  to: VoicePersonAnswer;
}

export interface VoiceConfirmPerson {
  profileId?: number | null;
  displayName: string;
  email?: string | null;
  isSelf?: boolean;
}

export interface VoiceConfirmation {
  lines: VoiceLine[];
  otherLines?: VoiceLine[];
  isSelf?: boolean;
}

export interface MeetingRecordingInfo {
  retentionDays: number;
  recordings: Array<{
    id: string;
    createdAt: number;
    status: "staged" | "ready";
    expiresAt: number | null;
    sources: Array<"mic" | "system">;
  }>;
}

export interface PeopleResult {
  success: boolean;
  error?: string;
}

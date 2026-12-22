import type { MeetingAttendee, PersonMeeting } from "../../types/people";

export type PersonTab = "meetings" | "voice";

export type MeetingRole = "all" | "spoke" | "invited";

export interface MeetingFilters {
  query: string;
  role: MeetingRole;
  withKey: string | null;
}

export const NO_MEETING_FILTERS: MeetingFilters = { query: "", role: "all", withKey: null };

export interface MeetingMonth {
  key: string;
  label: string;
  meetings: PersonMeeting[];
}

export interface CoAttendee {
  key: string;
  name: string;
  count: number;
}

export interface MeetingStats {
  count: number;
  totalMs: number;
  firstAt: number | null;
}

export interface RoleCounts {
  all: number;
  spoke: number;
  invited: number;
}

export interface OthersList {
  names: string[];
  more: number;
  unnamed: number;
}

const UNDATED = "undated";

function hasDate(date: number | null): date is number {
  return date != null && Number.isFinite(date);
}

function matchesRole(meeting: PersonMeeting, role: MeetingRole) {
  if (role === "spoke") return meeting.spoke;
  if (role === "invited") return meeting.invited && !meeting.spoke;
  return true;
}

function matchesQuery(meeting: PersonMeeting, query: string, summary: string | null | undefined) {
  if (!query) return true;
  if (meeting.title?.toLocaleLowerCase().includes(query)) return true;
  if (meeting.others.some((other) => other.name.toLocaleLowerCase().includes(query))) return true;
  return !!summary && summary.toLocaleLowerCase().includes(query);
}

export function filterMeetings(
  meetings: PersonMeeting[],
  filters: MeetingFilters,
  summaries: Record<number, string | null>
): PersonMeeting[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return meetings.filter(
    (meeting) =>
      matchesRole(meeting, filters.role) &&
      (filters.withKey == null || meeting.others.some((other) => other.key === filters.withKey)) &&
      matchesQuery(meeting, query, summaries[meeting.noteId])
  );
}

function monthKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function groupByMonth(meetings: PersonMeeting[], locale: string): MeetingMonth[] {
  const format = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" });
  const sorted = [...meetings].sort((a, b) => {
    const aDated = hasDate(a.date);
    const bDated = hasDate(b.date);
    if (aDated && bDated) return (b.date as number) - (a.date as number);
    if (aDated !== bDated) return aDated ? -1 : 1;
    return 0;
  });
  const groups: MeetingMonth[] = [];
  const byKey = new Map<string, MeetingMonth>();
  for (const meeting of sorted) {
    let key = UNDATED;
    let label = "";
    if (hasDate(meeting.date)) {
      const date = new Date(meeting.date);
      key = monthKey(date);
      label = format.format(date);
    }
    let group = byKey.get(key);
    if (!group) {
      group = { key, label, meetings: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.meetings.push(meeting);
  }
  return groups;
}

export function coAttendees(meetings: PersonMeeting[], limit = 5): CoAttendee[] {
  const counts = new Map<string, CoAttendee>();
  for (const meeting of meetings) {
    for (const other of meeting.others) {
      const entry = counts.get(other.key);
      if (entry) entry.count += 1;
      else counts.set(other.key, { key: other.key, name: other.name, count: 1 });
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, limit));
}

export function meetingStats(meetings: PersonMeeting[]): MeetingStats {
  let totalMs = 0;
  let firstAt: number | null = null;
  for (const meeting of meetings) {
    if (meeting.lengthMs != null && Number.isFinite(meeting.lengthMs)) totalMs += meeting.lengthMs;
    if (hasDate(meeting.date) && (firstAt == null || meeting.date < firstAt))
      firstAt = meeting.date;
  }
  return { count: meetings.length, totalMs, firstAt };
}

export function roleCounts(meetings: PersonMeeting[]): RoleCounts {
  return {
    all: meetings.length,
    spoke: meetings.filter((meeting) => matchesRole(meeting, "spoke")).length,
    invited: meetings.filter((meeting) => matchesRole(meeting, "invited")).length,
  };
}

export function othersList(others: MeetingAttendee[], unnamed: number): OthersList {
  const names = others.slice(0, 2).map((other) => other.name);
  return { names, more: Math.max(0, others.length - names.length), unnamed: Math.max(0, unnamed) };
}

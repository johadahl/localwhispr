import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "../icons";
import { cn } from "../lib/utils";
import PersonAvatar from "../ui/PersonAvatar";
import { MeetingCard } from "./MeetingCard";
import {
  NO_MEETING_FILTERS,
  coAttendees,
  filterMeetings,
  groupByMonth,
  meetingStats,
  roleCounts,
  type MeetingFilters,
  type MeetingRole,
} from "./personMeetings";
import { firstName, formatDuration, formatFullDay } from "./peopleFormat";
import type { PersonDetail, PersonMeeting, PersonSummary } from "../../types/people";

const MAX_CHIPS = 5;
const SUMMARY_BATCH = 500;

interface PersonMeetingsTabProps {
  person: PersonDetail;
  people: PersonSummary[];
  filters: MeetingFilters;
  onFiltersChange: (filters: MeetingFilters) => void;
  onOpenNote: (meeting: PersonMeeting) => void;
  scrollToNoteId?: number | null;
}

function useMeetingSummaries(noteIds: number[]) {
  const idsKey = noteIds.join(",");
  const [state, setState] = useState<{
    key: string;
    summaries: Record<number, string | null> | null;
  }>({ key: "", summaries: null });

  useEffect(() => {
    let cancelled = false;
    const ids = idsKey ? idsKey.split(",").map(Number) : [];
    if (ids.length === 0) {
      setState({ key: idsKey, summaries: {} });
      return;
    }
    const load = window.electronAPI?.peopleMeetingSummaries;
    if (!load) {
      setState({ key: idsKey, summaries: {} });
      return;
    }
    const batches: number[][] = [];
    for (let start = 0; start < ids.length; start += SUMMARY_BATCH) {
      batches.push(ids.slice(start, start + SUMMARY_BATCH));
    }
    Promise.all(batches.map((batch) => load(batch)))
      .then((results) => {
        if (cancelled) return;
        const summaries: Record<number, string | null> = {};
        for (const result of results) {
          if (result?.success) Object.assign(summaries, result.summaries ?? {});
        }
        setState({ key: idsKey, summaries });
      })
      .catch(() => {
        if (!cancelled) setState({ key: idsKey, summaries: {} });
      });
    return () => {
      cancelled = true;
    };
  }, [idsKey]);

  return state.key === idsKey ? state.summaries : null;
}

export function PersonMeetingsTab({
  person,
  people,
  filters,
  onFiltersChange,
  onOpenNote,
  scrollToNoteId,
}: PersonMeetingsTabProps) {
  const { t, i18n } = useTranslation();
  const meetings = person.meetings;
  const noteIds = useMemo(() => meetings.map((meeting) => meeting.noteId), [meetings]);
  const summaries = useMeetingSummaries(noteIds);
  const emails = useMemo(
    () => new Map(people.map((entry) => [entry.key, entry.email ?? null])),
    [people]
  );
  const emailFor = (key: string) => emails.get(key) ?? (key.startsWith("e:") ? key.slice(2) : null);
  const name = person.isSelf ? t("notes.speaker.you") : firstName(person.name);
  const visible = useMemo(
    () => filterMeetings(meetings, filters, summaries ?? {}),
    [meetings, filters, summaries]
  );
  const groups = useMemo(() => groupByMonth(visible, i18n.language), [visible, i18n.language]);
  const chips = useMemo(() => coAttendees(meetings, MAX_CHIPS), [meetings]);
  const stats = useMemo(() => meetingStats(meetings), [meetings]);
  const counts = useMemo(() => roleCounts(meetings), [meetings]);
  const scrolledRef = useRef<number | null>(null);

  useEffect(() => {
    if (scrollToNoteId == null || scrolledRef.current === scrollToNoteId) return;
    const card = document.getElementById(`person-meeting-${scrollToNoteId}`);
    if (!card) return;
    scrolledRef.current = scrollToNoteId;
    card.scrollIntoView({ block: "center" });
    card.focus({ preventScroll: true });
  }, [scrollToNoteId, visible]);

  if (meetings.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-default px-4 py-8 text-center">
        <p className="text-sm text-tertiary">{t("people.meetings.empty")}</p>
      </div>
    );
  }

  const statsLine = (() => {
    const date = formatFullDay(stats.firstAt, i18n.language);
    const duration = formatDuration(stats.totalMs, t);
    if (!date) return t("people.meetings.statsOnly", { count: stats.count });
    if (!duration) return t("people.meetings.statsCount", { count: stats.count, date });
    return person.isSelf
      ? t("people.meetings.statsRecorded", { count: stats.count, duration, date })
      : t("people.meetings.statsTogether", { count: stats.count, duration, date });
  })();
  const filtered =
    filters.query.trim() !== "" || filters.role !== "all" || filters.withKey !== null;
  const roles: { role: MeetingRole; label: string }[] = [
    { role: "all", label: t("people.meetings.filterAll", { count: counts.all }) },
    { role: "spoke", label: t("people.meetings.filterSpoke", { count: counts.spoke }) },
    { role: "invited", label: t("people.meetings.filterInvited", { count: counts.invited }) },
  ];
  const searchLabel = person.isSelf
    ? t("people.meetings.searchSelf")
    : t("people.meetings.search", { name });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-secondary">{statsLine}</p>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-48 flex-1 items-center gap-2 rounded-md border border-default bg-surface-primary px-2 py-1.5 focus-within:ring-1 focus-within:ring-focus">
            <Search size={14} className="shrink-0 text-tertiary" />
            <input
              type="search"
              dir="auto"
              value={filters.query}
              onChange={(event) => onFiltersChange({ ...filters, query: event.target.value })}
              placeholder={searchLabel}
              aria-label={searchLabel}
              className="input-inline min-w-0 flex-1 bg-transparent text-sm text-primary placeholder:text-tertiary outline-none"
            />
          </label>
          {!person.isSelf && (
            <div
              role="group"
              aria-label={t("people.meetings.filterLabel")}
              className="flex shrink-0 rounded-md border border-default bg-text-primary/3 p-0.5"
            >
              {roles.map(({ role, label }) => (
                <button
                  key={role}
                  type="button"
                  aria-pressed={filters.role === role}
                  onClick={() => onFiltersChange({ ...filters, role })}
                  className={cn(
                    "rounded-sm px-2.5 py-1 text-xs whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus",
                    filters.role === role
                      ? "bg-surface-primary font-medium text-primary shadow-xs"
                      : "text-secondary hover:text-primary"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {chips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="me-1 text-[11px] font-medium uppercase tracking-wide text-tertiary">
              {person.isSelf ? t("people.meetings.meetMost") : t("people.meetings.togetherWith")}
            </span>
            {chips.map((chip) => {
              const active = filters.withKey === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onFiltersChange({ ...filters, withKey: active ? null : chip.key })}
                  className={cn(
                    "inline-flex max-w-48 items-center gap-1.5 rounded-full border py-0.5 ps-0.5 pe-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus",
                    active
                      ? "border-brand bg-brand-surface text-primary"
                      : "border-default text-secondary hover:bg-text-primary/4 hover:text-primary"
                  )}
                >
                  <PersonAvatar email={emailFor(chip.key)} displayName={chip.name} size={18} />
                  <span dir="auto" className="min-w-0 truncate">
                    {chip.name}
                  </span>
                  <span className="text-tertiary tabular-nums">{chip.count}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {visible.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-default px-4 py-8 text-center">
          <p className="text-sm font-medium text-primary">{t("people.meetings.noMatches")}</p>
          <p className="text-xs text-secondary">{t("people.meetings.noMatchesHint")}</p>
          {filtered && (
            <button
              type="button"
              onClick={() => onFiltersChange(NO_MEETING_FILTERS)}
              className="mt-1 inline-flex items-center gap-1 rounded-md border border-default px-2.5 py-1 text-xs font-medium text-primary hover:bg-text-primary/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus"
            >
              <X size={12} />
              {t("people.meetings.clearFilters")}
            </button>
          )}
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.key} className="flex flex-col gap-2">
            <h3 className="text-[11px] font-medium uppercase tracking-wide text-tertiary">
              {group.key === "undated" ? t("people.meetings.undated") : group.label}
            </h3>
            {group.meetings.map((meeting) => (
              <MeetingCard
                key={meeting.noteId}
                meeting={meeting}
                personName={name}
                isSelf={person.isSelf}
                summary={summaries ? (summaries[meeting.noteId] ?? null) : undefined}
                emailFor={emailFor}
                onOpen={onOpenNote}
              />
            ))}
          </section>
        ))
      )}
    </div>
  );
}

import { useTranslation } from "react-i18next";
import { cn } from "../lib/utils";
import PersonAvatar from "../ui/PersonAvatar";
import { othersList } from "./personMeetings";
import { dayParts, daysUntil, formatClock, formatDuration } from "./peopleFormat";
import type { PersonMeeting } from "../../types/people";

const MAX_AVATARS = 4;

interface MeetingCardProps {
  meeting: PersonMeeting;
  personName: string;
  isSelf: boolean;
  summary: string | null | undefined;
  emailFor: (key: string) => string | null;
  onOpen: (meeting: PersonMeeting) => void;
}

function useOthersPhrase() {
  const { t, i18n } = useTranslation();
  return (meeting: PersonMeeting, personName: string, isSelf: boolean) => {
    const { names, more, unnamed } = othersList(meeting.others, meeting.unnamed);
    if (names.length === 0 && unnamed === 0) {
      return isSelf
        ? t("people.meetings.justYou")
        : t("people.meetings.justYouAnd", { name: personName });
    }
    const parts = [
      ...names,
      ...(more > 0 ? [t("people.meetings.moreNamed", { count: more })] : []),
      ...(unnamed > 0 ? [t("people.meetings.unnamedCount", { count: unnamed })] : []),
    ];
    let list: string;
    try {
      list = new Intl.ListFormat(i18n.language, { type: "conjunction" }).format(parts);
    } catch {
      list = parts.join(", ");
    }
    return t("people.meetings.with", { list });
  };
}

export function MeetingCard({
  meeting,
  personName,
  isSelf,
  summary,
  emailFor,
  onOpen,
}: MeetingCardProps) {
  const { t, i18n } = useTranslation();
  const othersPhrase = useOthersPhrase();
  const parts = dayParts(meeting.date, i18n.language);
  const time = [formatClock(meeting.date, i18n.language), formatDuration(meeting.lengthMs, t)]
    .filter(Boolean)
    .join(" · ");
  const days = daysUntil(meeting.recordingExpiresAt);
  const kept =
    days == null
      ? null
      : days <= 0
        ? t("people.meetings.recordingDeleted")
        : t("people.meetings.recordingKept", { count: days });
  const avatars = meeting.others.slice(0, MAX_AVATARS);
  const speaker = isSelf ? t("notes.speaker.you") : personName;

  return (
    <button
      type="button"
      id={`person-meeting-${meeting.noteId}`}
      onClick={() => onOpen(meeting)}
      className="flex w-full gap-3.5 rounded-lg border border-default bg-surface-primary px-3.5 py-3 text-start transition-colors hover:border-hover hover:bg-text-primary/2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
    >
      <span
        aria-hidden="true"
        className="flex w-11 shrink-0 flex-col items-center rounded-md bg-text-primary/4 py-1.5 leading-none"
      >
        {parts ? (
          <>
            <span className="text-[10px] uppercase tracking-wide text-tertiary">
              {parts.weekday}
            </span>
            <span className="mt-1 text-lg font-semibold text-primary tabular-nums">
              {parts.day}
            </span>
            <span className="mt-0.5 text-[10px] text-secondary">{parts.month}</span>
          </>
        ) : (
          <span className="py-2 text-sm text-tertiary">—</span>
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          <span dir="auto" className="min-w-0 truncate text-sm font-medium text-primary">
            {meeting.title || t("people.untitledMeeting")}
          </span>
          {time && <span className="shrink-0 text-[11px] text-tertiary tabular-nums">{time}</span>}
        </span>
        <span className="mt-1.5 flex items-center gap-2">
          {avatars.length > 0 && (
            <span className="flex shrink-0 -space-x-1.5">
              {avatars.map((other) => (
                <PersonAvatar
                  key={other.key}
                  email={emailFor(other.key)}
                  displayName={other.name}
                  size={20}
                  className="ring-2 ring-surface-primary"
                />
              ))}
            </span>
          )}
          <span dir="auto" className="min-w-0 truncate text-xs text-secondary">
            {othersPhrase(meeting, personName, isSelf)}
          </span>
        </span>
        {summary === undefined ? (
          <span aria-hidden="true" className="mt-2 flex flex-col gap-1.5">
            <span className="h-2.5 w-11/12 animate-pulse rounded-sm bg-text-primary/6" />
            <span className="h-2.5 w-2/3 animate-pulse rounded-sm bg-text-primary/6" />
          </span>
        ) : (
          <span
            dir="auto"
            className={cn(
              "mt-1.5 line-clamp-2 text-xs leading-relaxed",
              summary ? "text-primary/85" : "italic text-tertiary"
            )}
          >
            {summary || t("people.meetings.noSummary")}
          </span>
        )}
        <span className="mt-2 flex flex-wrap items-center gap-1.5">
          {meeting.spoke ? (
            <span className="rounded-full bg-green-surface px-2 py-0.5 text-[11px] text-green">
              {t("people.meetings.spokeLines", { name: speaker, count: meeting.lines })}
            </span>
          ) : meeting.invited ? (
            <span className="rounded-full bg-amber-surface px-2 py-0.5 text-[11px] text-amber">
              {t("people.meetings.invitedChip")}
            </span>
          ) : null}
          {kept && (
            <span className="rounded-full bg-text-primary/5 px-2 py-0.5 text-[11px] text-tertiary">
              {kept}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}

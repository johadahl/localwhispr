import type { TFunction } from "i18next";
import { isYouSpeakerName } from "../../utils/transcriptSpeakerState";
import type {
  PersonSummary,
  QueueCard,
  VoicePersonAnswer,
  VoiceSuggestion,
  VoiceSuggestionAnswer,
} from "../../types/people";

const DAY_MS = 86_400_000;

export function formatDay(ms: number | null | undefined, locale?: string) {
  if (ms == null || !Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

export function formatFullDay(ms: number | null | undefined, locale?: string) {
  if (ms == null || !Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleDateString(locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatClock(ms: number | null | undefined, locale?: string) {
  if (ms == null || !Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

export function dayParts(ms: number | null | undefined, locale?: string) {
  if (ms == null || !Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return {
    weekday: date.toLocaleDateString(locale, { weekday: "short" }),
    day: date.toLocaleDateString(locale, { day: "numeric" }),
    month: date.toLocaleDateString(locale, { month: "short" }),
  };
}

export function formatDuration(ms: number | null | undefined, t: TFunction) {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "";
  const totalMinutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return t("people.meetings.durationMinutes", { minutes });
  if (minutes === 0) return t("people.meetings.durationHours", { hours });
  return t("people.meetings.durationHoursMinutes", { hours, minutes });
}

export function firstName(name: string) {
  const trimmed = name.trim();
  if (!trimmed || trimmed.includes("@")) return trimmed;
  return trimmed.split(/\s+/)[0];
}

export function daysUntil(ms: number | null | undefined, now = Date.now()) {
  if (ms == null || !Number.isFinite(ms)) return null;
  return Math.ceil((ms - now) / DAY_MS);
}

export function suggestionsShown(total: number, shown: number) {
  return Math.min(total, Math.max(3, shown));
}

export function suggestionKey(suggestion: VoiceSuggestion) {
  return suggestion.id;
}

export function speakerPickerChoices(
  person: PersonSummary,
  people: PersonSummary[],
  youLabel: string
) {
  const others = people.filter((entry) => entry.key !== person.key && !entry.isSelf);
  const speakerProfiles = others
    .filter((entry) => entry.profileId != null)
    .map((entry) => ({
      id: entry.profileId as number,
      display_name: entry.name,
      email: entry.email,
    }));
  const participants = others
    .filter((entry) => entry.profileId == null && entry.email)
    .map((entry) => ({ email: entry.email as string, displayName: entry.name }));
  const selfPerson = people.find((entry) => entry.isSelf);
  return {
    participants,
    speakerProfiles:
      !person.isSelf && selfPerson
        ? [
            ...speakerProfiles,
            {
              id: selfPerson.profileId ?? undefined,
              display_name: youLabel,
              email: selfPerson.email,
            },
          ]
        : speakerProfiles,
  };
}

export function pickedPerson(
  name: string,
  email: string | null | undefined,
  profileId: number | undefined,
  youLabel: string
): VoicePersonAnswer {
  return isYouSpeakerName(name, youLabel)
    ? { isSelf: true }
    : { name, email: email ?? null, profileId: profileId ?? null };
}

export function voiceStateLabel(person: PersonSummary, t: TFunction) {
  if (person.state === "confident") {
    return person.isSelf
      ? t("people.voice.confidentSelf")
      : t("people.voice.confident", { name: person.name });
  }
  if (person.state === "learning") {
    return person.isSelf
      ? t("people.voice.learningSelf")
      : t("people.voice.learning", { name: person.name });
  }
  return t("people.voice.none");
}

export function alternativeAnswer(card: QueueCard): VoiceSuggestionAnswer | null {
  const alternative = card.alternative;
  if (!alternative) return null;
  return alternative.isSelf
    ? { isSelf: true }
    : { name: alternative.name, email: alternative.email, profileId: alternative.profileId };
}

export type CardReason = "unverified" | "sample" | "mismatch" | "close" | "maybe" | "check";

export function cardReason(card: QueueCard, youLabel: string) {
  const alternative = card.alternative
    ? card.alternative.isSelf
      ? youLabel
      : card.alternative.name
    : null;
  let reason: CardReason = "maybe";
  let other: string | null = null;
  let tone: "mismatch" | "close" | "plain" = "plain";
  if (card.kind === "clip") reason = "unverified";
  else if (card.kind === "sample") reason = "sample";
  else if (card.tier === 1 && card.named) {
    reason = "mismatch";
    other = card.named.name;
    tone = "mismatch";
  } else if (card.tier === 2) {
    tone = "close";
    if (alternative) {
      reason = "close";
      other = alternative;
    }
  } else if (card.tier === 3) reason = "check";
  return { reason, other, tone };
}

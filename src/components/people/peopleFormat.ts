import type { TFunction } from "i18next";
import { isYouSpeakerName } from "../../utils/transcriptSpeakerState";
import type { PersonSummary, VoicePersonAnswer, VoiceSuggestion } from "../../types/people";

const DAY_MS = 86_400_000;

export function formatDay(ms: number | null | undefined, locale?: string) {
  if (ms == null || !Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleDateString(locale, { month: "short", day: "numeric" });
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

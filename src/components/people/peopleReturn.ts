import type { MeetingFilters, PersonTab } from "./personMeetings";

export interface PeopleReturn {
  personKey: string;
  personName: string;
  personEmail?: string | null;
  tab: PersonTab;
  filters: MeetingFilters;
  noteId: number;
}

type BackTarget = {
  tagName?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
} | null;

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const EDITABLE_SELECTOR =
  '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

export function keepsPeopleReturn(
  ret: PeopleReturn | null,
  activeView: string,
  activeNoteId: number | null
) {
  return ret != null && activeView === "personal-notes" && activeNoteId === ret.noteId;
}

function isEditableTarget(target: BackTarget) {
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.tagName && EDITABLE_TAGS.has(target.tagName.toUpperCase())) return true;
  return typeof target.closest === "function" && target.closest(EDITABLE_SELECTOR) != null;
}

export function isBackShortcut(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key"> & {
    target: EventTarget | BackTarget;
  }
) {
  if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
  if (event.key !== "[") return false;
  return !isEditableTarget(event.target as BackTarget);
}

import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, MoreHorizontal, Play, Trash2, Users } from "../icons";
import { cn } from "../lib/utils";
import { ConfirmDialog } from "../ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { GroupVoicesFlow, type GroupTarget } from "./GroupVoicesDialog";
import { MovedNotice } from "./MovedNotice";
import { bucketFor, loadGroup, useLineMove } from "./groupMove";
import { SuggestedClips } from "./SuggestedClips";
import { ProgressBar, TrainingSession } from "./TrainingSession";
import { VoiceClipList } from "./VoiceClipList";
import { formatDay, voiceStateLabel } from "./peopleFormat";
import { PersonMeetingsTab } from "./PersonMeetingsTab";
import { NO_MEETING_FILTERS, type MeetingFilters, type PersonTab } from "./personMeetings";
import { isYouSpeakerName } from "../../utils/transcriptSpeakerState";
import { CONFIDENT_MIN_MEETINGS, progressPart, rightPart } from "./voiceProgress";
import type {
  AnswerResult,
  GroupMismatch,
  PersonDetail as PersonDetailData,
  PersonMeeting,
  PersonSummary,
  VoiceSuggestion,
  VoiceSuggestionAnswer,
} from "../../types/people";

interface PersonDetailProps {
  person: PersonDetailData;
  people: PersonSummary[];
  onAnswer: (
    suggestion: VoiceSuggestion,
    answer: VoiceSuggestionAnswer
  ) => Promise<AnswerResult | void>;
  onRemoveClip: (clipId: number) => void;
  onDelete: () => void;
  onMerge: (intoKey: string) => void;
  onOpenNote: (meeting: PersonMeeting) => void;
  tab?: PersonTab;
  onTabChange?: (tab: PersonTab) => void;
  filters?: MeetingFilters;
  onFiltersChange?: (filters: MeetingFilters) => void;
  scrollToNoteId?: number | null;
}

const TABS: PersonTab[] = ["meetings", "voice"];

export function PersonDetail({
  person,
  people,
  onAnswer,
  onRemoveClip,
  onDelete,
  onMerge,
  onOpenNote,
  tab = "meetings",
  onTabChange,
  filters = NO_MEETING_FILTERS,
  onFiltersChange,
  scrollToNoteId = null,
}: PersonDetailProps) {
  const { t, i18n } = useTranslation();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [training, setTraining] = useState(false);
  const [group, setGroup] = useState<GroupTarget | null>(null);
  const { moving, moved, error: moveError, move, undo } = useLineMove();
  const youLabel = t("notes.speaker.you");
  const moveMismatch = async (mismatch: GroupMismatch) => {
    if (moving) return;
    const found = await loadGroup(mismatch.noteId, mismatch.namedName);
    const bucket = found ? bucketFor(found, mismatch.soundsLike) : null;
    if (!bucket?.canMove || !bucket.voice) return;
    const name = isYouSpeakerName(bucket.voice.name, youLabel) ? youLabel : bucket.voice.name;
    await move(mismatch.noteId, bucket, name);
  };
  const displayName = person.isSelf ? t("notes.speaker.you") : person.name;
  const subtitle = [
    person.email,
    t("people.meetingCount", { count: person.meetingCount }),
    person.lastMetAt
      ? t("people.lastMet", { date: formatDay(person.lastMetAt, i18n.language) })
      : null,
  ].filter(Boolean);
  const mergeTargets = people.filter(
    (entry) => entry.key !== person.key && entry.profileId != null
  );
  const canMerge = person.profileId != null && !person.isSelf && mergeTargets.length > 0;
  const canDelete = person.profileId != null && !person.isSelf;
  const answerRow = async (suggestion: VoiceSuggestion, answer: VoiceSuggestionAnswer) => {
    const result = await onAnswer(suggestion, answer);
    if (result && result.success && result.openGroup) {
      setGroup({ noteId: result.openGroup.noteId, namedName: result.openGroup.namedName });
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-5">
      <div className="mb-4 flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 dir="auto" className="truncate text-2xl font-semibold text-primary">
            {displayName}
          </h2>
          <p className="mt-0.5 truncate text-sm text-secondary">{subtitle.join(" · ")}</p>
        </div>
        {(canMerge || canDelete) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={t("people.actions.more")}
                title={t("people.actions.more")}
                className="rounded-md p-1.5 text-secondary hover:bg-text-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus"
              >
                <MoreHorizontal size={16} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              {canMerge && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="gap-2 text-xs">
                    <Users size={13} />
                    {t("people.actions.samePersonAs")}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="max-h-72 overflow-y-auto">
                    {mergeTargets.map((target) => (
                      <DropdownMenuItem
                        key={target.key}
                        className="text-xs"
                        onSelect={() => onMerge(target.key)}
                      >
                        <span dir="auto" className="truncate">
                          {target.isSelf ? t("notes.speaker.you") : target.name}
                        </span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
              {canMerge && canDelete && <DropdownMenuSeparator />}
              {canDelete && (
                <DropdownMenuItem
                  className="gap-2 text-xs text-red focus:text-red"
                  onSelect={() => setConfirmDelete(true)}
                >
                  <Trash2 size={13} />
                  {t("people.actions.delete")}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <PersonTabs
        tab={tab}
        meetingCount={person.meetings.length}
        reviewCount={person.suggestionCount}
        onChange={(next) => onTabChange?.(next)}
      />

      {tab === "meetings" ? (
        <div role="tabpanel" id="person-tabpanel-meetings" aria-labelledby="person-tab-meetings">
          <PersonMeetingsTab
            person={person}
            people={people}
            filters={filters}
            onFiltersChange={(next) => onFiltersChange?.(next)}
            onOpenNote={onOpenNote}
            scrollToNoteId={scrollToNoteId}
          />
        </div>
      ) : (
        <div
          role="tabpanel"
          id="person-tabpanel-voice"
          aria-labelledby="person-tab-voice"
          className="flex flex-col gap-3"
        >
          <MovedNotice moved={moved} error={moveError} busy={moving} onUndo={() => void undo()} />
          {person.groupMismatches.map((mismatch) => (
            <MismatchBanner
              key={`${mismatch.noteId}|${mismatch.namedName}|${mismatch.soundsLike.profileId ?? mismatch.soundsLike.name}`}
              mismatch={mismatch}
              moving={moving}
              onMove={() => void moveMismatch(mismatch)}
              onReview={() =>
                setGroup({
                  noteId: mismatch.noteId,
                  namedName: mismatch.namedName,
                  noteTitle: mismatch.noteTitle ?? "",
                })
              }
            />
          ))}
          <VoiceCard person={person} onTrain={() => setTraining(true)} />
          <VoiceClipList clips={person.clips} onRemove={onRemoveClip} />
          <SuggestedClips person={person} people={people} onAnswer={answerRow} />
        </div>
      )}

      <TrainingSession
        person={person}
        people={people}
        open={training}
        onClose={() => setTraining(false)}
        onOpenGroup={(noteId, namedName) => {
          setTraining(false);
          setGroup({ noteId, namedName });
        }}
      />

      <GroupVoicesFlow
        target={group}
        people={people}
        onClose={() => setGroup(null)}
        onOpenGroup={setGroup}
      />

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("people.delete.title", { name: person.name })}
        description={t("people.delete.description")}
        confirmText={t("people.delete.confirm")}
        variant="destructive"
        onConfirm={() => {
          setConfirmDelete(false);
          onDelete();
        }}
      />
    </div>
  );
}

function MismatchBanner({
  mismatch,
  moving,
  onMove,
  onReview,
}: {
  mismatch: GroupMismatch;
  moving: boolean;
  onMove: () => void;
  onReview: () => void;
}) {
  const { t } = useTranslation();
  const youLabel = t("notes.speaker.you");
  const label = (name: string) => (isYouSpeakerName(name, youLabel) ? youLabel : name);
  return (
    <section className="flex flex-wrap items-center gap-3 rounded-lg border border-amber bg-amber-surface px-3.5 py-3">
      <AlertTriangle size={16} className="shrink-0 text-amber-solid" />
      <div className="min-w-0 flex-1 basis-56">
        <p dir="auto" className="text-sm text-primary">
          {t("people.groups.banner", {
            count: mismatch.count,
            namedName: label(mismatch.namedName),
            noteTitle: mismatch.noteTitle || t("people.untitledMeeting"),
            name: label(mismatch.soundsLike.name),
          })}
        </p>
        <p className="mt-0.5 text-[11px] text-secondary">{t("people.groups.bannerHint")}</p>
      </div>
      <button
        type="button"
        onClick={onReview}
        className="shrink-0 rounded-md border border-default bg-surface-primary px-3 py-1.5 text-xs font-medium text-primary hover:bg-text-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {t("people.groups.reviewThem")}
      </button>
      {mismatch.canMove && mismatch.moveCount > 0 && (
        <button
          type="button"
          disabled={moving}
          onClick={onMove}
          className="shrink-0 rounded-md bg-brand-solid px-3 py-1.5 text-xs font-medium text-on-solid hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <span dir="auto">
            {t("people.groups.moveOther", {
              count: mismatch.moveCount,
              name: label(mismatch.soundsLike.name),
            })}
          </span>
        </button>
      )}
    </section>
  );
}

function VoiceCard({ person, onTrain }: { person: PersonDetailData; onTrain: () => void }) {
  const { t } = useTranslation();
  const state = person.state;
  const canTrain = person.suggestions.some((card) => card.useful);
  const right = rightPart(person.review);
  const meetings = progressPart(person.clipMeetings, CONFIDENT_MIN_MEETINGS);
  const missingMeetings = CONFIDENT_MIN_MEETINGS - person.clipMeetings;

  return (
    <section className="rounded-lg border border-default bg-surface-primary px-3.5 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-medium uppercase tracking-wide text-secondary">
          {t("people.voice.title")}
        </h3>
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-[11px] whitespace-nowrap",
            state === "confident" && "bg-green-surface text-green",
            state === "learning" && "bg-amber-surface text-amber",
            state === "none" && "bg-text-primary/5 text-tertiary"
          )}
        >
          {voiceStateLabel(person, t)}
        </span>
      </div>
      {state === "none" ? (
        <p className="mt-1.5 text-xs text-tertiary">
          {person.isSelf
            ? t("people.voice.startSelf")
            : t("people.voice.start", { name: person.name })}
        </p>
      ) : (
        <>
          <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
            <Stat value={String(person.clipCount)} label={t("people.voice.clipsLabel")} />
            {person.review && person.review.lines > 0 ? (
              <Stat
                value={t("people.voice.reviewValue", {
                  right: person.review.right,
                  total: person.review.lines,
                })}
                label={t("people.voice.reviewLabel", { count: person.review.meetings })}
              />
            ) : (
              <Stat value="—" label={t("people.voice.noReviews")} />
            )}
          </dl>
          <div className="mt-3 grid grid-cols-2 gap-4">
            <ProgressBar
              label={t("people.training.progress.right")}
              value={t("people.training.progress.value", right)}
              part={right}
            />
            <ProgressBar
              label={t("people.training.progress.meetings")}
              value={t("people.training.progress.value", meetings)}
              part={meetings}
            />
          </div>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {state !== "none" && missingMeetings > 0 && (
          <p className="min-w-0 flex-1 text-[11px] text-tertiary">
            {t("people.training.progress.needsMeetings", { count: missingMeetings })}
          </p>
        )}
        <button
          type="button"
          onClick={onTrain}
          disabled={!canTrain}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-brand-solid px-3 py-1.5 text-xs font-medium text-on-solid hover:opacity-90 disabled:opacity-50 disabled:hover:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Play size={11} />
          <span dir="auto">
            {person.isSelf
              ? t("people.training.trainSelf")
              : t("people.training.train", { name: person.name })}
          </span>
        </button>
      </div>
    </section>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div>
      <dd className="text-lg font-semibold text-primary tabular-nums">{value}</dd>
      <dt className="text-[11px] text-tertiary">{label}</dt>
    </div>
  );
}

function PersonTabs({
  tab,
  meetingCount,
  reviewCount,
  onChange,
}: {
  tab: PersonTab;
  meetingCount: number;
  reviewCount: number;
  onChange: (tab: PersonTab) => void;
}) {
  const { t } = useTranslation();
  const refs = useRef<Record<PersonTab, HTMLButtonElement | null>>({ meetings: null, voice: null });
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = TABS.indexOf(tab);
    let next: PersonTab | null = null;
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
      const forward = (event.key === "ArrowRight") !== rtl;
      next = TABS[(index + (forward ? 1 : TABS.length - 1)) % TABS.length];
    } else if (event.key === "Home") next = TABS[0];
    else if (event.key === "End") next = TABS[TABS.length - 1];
    if (!next) return;
    event.preventDefault();
    onChange(next);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label={t("people.tabs.label")}
      onKeyDown={onKeyDown}
      className="mb-4 flex gap-5 border-b border-default"
    >
      {TABS.map((id) => {
        const selected = tab === id;
        return (
          <button
            key={id}
            ref={(element) => {
              refs.current[id] = element;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            id={`person-tab-${id}`}
            aria-controls={`person-tabpanel-${id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(id)}
            className={cn(
              "-mb-px inline-flex items-center gap-1.5 border-b-2 pt-1 pb-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus",
              selected
                ? "border-brand-solid font-medium text-primary"
                : "border-transparent text-secondary hover:text-primary"
            )}
          >
            {t(`people.tabs.${id}`)}
            {id === "meetings" && meetingCount > 0 && (
              <span className="text-xs text-tertiary tabular-nums">{meetingCount}</span>
            )}
            {id === "voice" && reviewCount > 0 && (
              <span className="rounded-full bg-brand-solid px-1.5 py-px text-[10px] font-medium text-on-solid tabular-nums">
                {t("people.suggestions.toReview", { count: reviewCount })}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

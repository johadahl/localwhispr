import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { CheckCircle2, ChevronDown, Loader2, UserXmark } from "../icons";
import { cn } from "../lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import PersonAvatar from "../ui/PersonAvatar";
import { SpeakerPicker } from "../notes/MeetingSpeakerControls";
import { VoicePlayer } from "./VoicePlayer";
import { MovedNotice } from "./MovedNotice";
import { bucketFor, loadGroup, useLineMove } from "./groupMove";
import {
  alternativeAnswer,
  cardReason,
  formatDay,
  pickedPerson,
  speakerPickerChoices,
  voiceStateLabel,
} from "./peopleFormat";
import { CONFIDENT_MIN_MEETINGS, progressPart, rightPart } from "./voiceProgress";
import { cardAudioSource, formatClock } from "../../hooks/useLineAudio";
import type {
  AnswerResult,
  GroupVoicesBucket,
  PersonDetail,
  PersonSummary,
  QueueCard,
  VoicePick,
  VoiceSuggestionAnswer,
} from "../../types/people";

const RECENT_GROUPS_SENT = 2;
const TOP_CARDS = 3;

export interface TrainingSessionProps {
  person: PersonDetail;
  people: PersonSummary[];
  open: boolean;
  onClose: () => void;
  onOpenGroup: (noteId: number, namedName: string) => void;
  lineKeys?: string[];
  moveOffer?: MoveOffer | null;
}

export interface MoveOffer {
  noteId: number;
  namedName: string;
  voice: VoicePick;
}

interface SessionDelta {
  clips?: { from: number; to: number };
  newLines?: number;
  undone?: boolean;
}

type SessionAnswer = VoiceSuggestionAnswer | "alternative";

interface AnsweredEntry {
  undoId: string | null;
  cardId: string;
  groupKey: string;
}

export function TrainingSession({ open, onClose, ...rest }: TrainingSessionProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {open && <SessionBody onClose={onClose} {...rest} />}
    </Dialog>
  );
}

function pickSessionCard(
  cards: QueueCard[],
  skipped: string[],
  pinned: string | null
): QueueCard | null {
  if (pinned) {
    const kept = cards.find((card) => card.id === pinned);
    if (kept) return kept;
  }
  const fresh = cards.find((card) => !skipped.includes(card.id));
  if (fresh) return fresh;
  for (const id of skipped) {
    const again = cards.find((card) => card.id === id);
    if (again) return again;
  }
  return null;
}

function sessionDelta(before: PersonDetail, after: PersonDetail): SessionDelta {
  const delta: SessionDelta = {};
  if (before.clipCount !== after.clipCount) {
    delta.clips = { from: before.clipCount, to: after.clipCount };
  }
  const seen = new Set(before.suggestions.map((card) => card.id));
  const newLines = usefulCards(after)
    .slice(0, TOP_CARDS)
    .filter((card) => !seen.has(card.id)).length;
  if (newLines > 0) delta.newLines = newLines;
  return delta;
}

const NO_IDS: ReadonlySet<string> = new Set();

function usefulCards(person: PersonDetail, answered: ReadonlySet<string> = NO_IDS) {
  return person.suggestions.filter((card) => card.useful && !answered.has(card.id));
}

function sessionCards(
  person: PersonDetail,
  answered: ReadonlySet<string>,
  only: ReadonlySet<string> | null
) {
  if (!only) return usefulCards(person, answered);
  return person.suggestions.filter(
    (card) => card.lineKey != null && only.has(card.lineKey) && !answered.has(card.id)
  );
}

function isButton(target: EventTarget | null) {
  return target instanceof HTMLElement && target.closest("button") != null;
}

function isTyping(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  );
}

function answerFor(card: QueueCard, choice: SessionAnswer): VoiceSuggestionAnswer | null {
  return choice === "alternative" ? alternativeAnswer(card) : choice;
}

function SessionBody({
  person: initial,
  people,
  onClose,
  onOpenGroup,
  lineKeys,
  moveOffer = null,
}: Omit<TrainingSessionProps, "open">) {
  const { t, i18n } = useTranslation();
  const youLabel = t("notes.speaker.you");
  const onlyRef = useRef<ReadonlySet<string> | null>(lineKeys ? new Set(lineKeys) : null);
  const only = onlyRef.current;
  const [current, setCurrent] = useState(initial);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [pinned, setPinned] = useState<string | null>(
    () => pickSessionCard(sessionCards(initial, NO_IDS, only), [], null)?.id ?? null
  );
  const [answered, setAnswered] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [delta, setDelta] = useState<SessionDelta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replaySignal, setReplaySignal] = useState(0);
  const [answeredIds, setAnsweredIds] = useState<ReadonlySet<string>>(NO_IDS);
  const [refreshing, setRefreshing] = useState(false);

  const contentRef = useRef<HTMLDivElement | null>(null);
  const keyRef = useRef(initial.key);
  const currentRef = useRef(initial);
  const skippedRef = useRef<string[]>([]);
  const shownRef = useRef<QueueCard | null>(
    pickSessionCard(sessionCards(initial, NO_IDS, only), [], null)
  );
  const historyRef = useRef<AnsweredEntry[]>([]);
  const answeredIdsRef = useRef<ReadonlySet<string>>(NO_IDS);
  const busyRef = useRef(false);
  const pendingReloadRef = useRef(false);
  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onOpenGroupRef = useRef(onOpenGroup);
  onOpenGroupRef.current = onOpenGroup;

  const cards = useMemo(
    () => sessionCards(current, answeredIds, only),
    [current, answeredIds, only]
  );
  const card = pickSessionCard(cards, skipped, pinned);
  const name = current.isSelf ? youLabel : current.name;

  const show = useCallback((person: PersonDetail, pin: string | null) => {
    shownRef.current = pickSessionCard(
      sessionCards(person, answeredIdsRef.current, onlyRef.current),
      skippedRef.current,
      pin
    );
    currentRef.current = person;
    setCurrent(person);
    setPinned(shownRef.current?.id ?? null);
  }, []);

  const setAnsweredId = useCallback((id: string, isAnswered: boolean) => {
    const next = new Set(answeredIdsRef.current);
    if (isAnswered) next.add(id);
    else next.delete(id);
    answeredIdsRef.current = next;
    setAnsweredIds(next);
  }, []);

  const load = useCallback(
    async (pin: string | null): Promise<PersonDetail | null> => {
      pendingReloadRef.current = false;
      const recentGroupKeys = historyRef.current
        .slice(-RECENT_GROUPS_SENT)
        .map((entry) => entry.groupKey);
      let result: { success: boolean; error?: string; person?: PersonDetail } | null;
      try {
        result =
          (await window.electronAPI?.peopleGet?.(keyRef.current, { recentGroupKeys })) ?? null;
      } catch {
        result = null;
      }
      if (!mountedRef.current) return null;
      if (!result?.success || !result.person) {
        if (result?.error === "person_not_found") onCloseRef.current();
        else setError((current) => current ?? "generic");
        return null;
      }
      keyRef.current = result.person.key;
      show(result.person, pin);
      return result.person;
    },
    [show]
  );

  const exclusive = useCallback(
    async (run: () => Promise<void>) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      try {
        await run();
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setBusy(false);
        if (pendingReloadRef.current && mountedRef.current) {
          void exclusive(async () => {
            await load(shownRef.current?.id ?? null);
          });
        }
      }
    },
    [load]
  );

  useEffect(() => {
    mountedRef.current = true;
    const off = window.electronAPI?.onPeopleChanged?.(() => {
      if (busyRef.current) {
        pendingReloadRef.current = true;
        return;
      }
      void exclusive(async () => {
        await load(shownRef.current?.id ?? null);
      });
    });
    return () => {
      mountedRef.current = false;
      off?.();
    };
  }, [exclusive, load]);

  const answer = (choice: SessionAnswer) => {
    const shown = shownRef.current;
    if (!shown || busyRef.current) return;
    const value = answerFor(shown, choice);
    if (!value) return;
    setPickerOpen(false);
    void exclusive(async () => {
      setError(null);
      const before = currentRef.current;
      let result: AnswerResult;
      try {
        result = (await window.electronAPI?.peopleAnswerSuggestion?.({
          key: keyRef.current,
          suggestion: shown,
          answer: value,
        })) ?? { success: false, error: "unavailable" };
      } catch {
        result = { success: false, error: "unavailable" };
      }
      if (!mountedRef.current) return;
      if (result.success) {
        historyRef.current.push({
          undoId: result.undoId ?? null,
          cardId: shown.id,
          groupKey: shown.groupKey,
        });
        setCanUndo(historyRef.current.some((entry) => entry.undoId));
        setAnswered((count) => count + 1);
        skippedRef.current = skippedRef.current.filter((id) => id !== shown.id);
        setSkipped(skippedRef.current);
        setAnsweredId(shown.id, true);
        show(before, null);
        setRefreshing(true);
        if (value === "yes" && before.profileId == null && result.profileId != null) {
          keyRef.current = `p:${result.profileId}`;
        }
      } else if (result.error !== "line_not_found") {
        setError(result.error === "recording" ? "recording" : "generic");
      }
      const after = await load(null);
      if (!mountedRef.current) return;
      setRefreshing(false);
      if (after && result.success) setDelta(sessionDelta(before, after));
      if (result.success && result.openGroup) {
        onOpenGroupRef.current(result.openGroup.noteId, result.openGroup.namedName);
      }
    });
  };

  const undo = () => {
    if (busyRef.current) return;
    const index = historyRef.current.map((entry) => Boolean(entry.undoId)).lastIndexOf(true);
    if (index < 0) return;
    void exclusive(async () => {
      setError(null);
      const entry = historyRef.current[index];
      let result: { success: boolean; error?: string } | undefined;
      try {
        result = await window.electronAPI?.peopleUndoAnswer?.(entry.undoId as string);
      } catch {
        result = undefined;
      }
      if (!mountedRef.current) return;
      if (result?.success || result?.error !== "recording") historyRef.current.splice(index, 1);
      setCanUndo(historyRef.current.some((item) => item.undoId));
      if (result?.success) {
        setAnsweredId(entry.cardId, false);
        setAnswered((count) => Math.max(0, count - 1));
        setDelta({ undone: true });
      } else {
        setError("undo");
      }
      await load(result?.success ? entry.cardId : (shownRef.current?.id ?? null));
    });
  };

  const skip = () => {
    const shown = shownRef.current;
    if (!shown || busyRef.current) return;
    skippedRef.current = [...skippedRef.current.filter((id) => id !== shown.id), shown.id];
    setSkipped(skippedRef.current);
    setDelta(null);
    shownRef.current = pickSessionCard(
      sessionCards(currentRef.current, answeredIdsRef.current, onlyRef.current),
      skippedRef.current,
      null
    );
    setPinned(shownRef.current?.id ?? null);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (isTyping(event.target)) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (pickerOpen) {
      if (key === "n" && !event.repeat) {
        event.preventDefault();
        answer("not");
      }
      return;
    }
    if (key === " ") {
      if (isButton(event.target)) return;
      event.preventDefault();
      if (!refreshing) setReplaySignal((value) => value + 1);
      return;
    }
    if (key === "ArrowLeft") {
      if ((event.target as HTMLElement).getAttribute?.("role") === "slider") return;
      event.preventDefault();
      if (!event.repeat) undo();
      return;
    }
    if (event.repeat || !shownRef.current || refreshing) return;
    if (key === "1" || key === "y") answer("yes");
    else if (key === "2") answer("alternative");
    else if (key === "3" || key === "o") {
      if (!busyRef.current) setPickerOpen(true);
    } else if (key === "n") answer("not");
    else if (key === "s") skip();
    else return;
    event.preventDefault();
  };

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === " " && !isTyping(event.target) && !isButton(event.target)) {
      event.preventDefault();
    }
  };

  const right = rightPart(current.review);
  const meetings = progressPart(current.clipMeetings, CONFIDENT_MIN_MEETINGS);

  return (
    <DialogContent
      ref={contentRef}
      className="max-w-3xl gap-0 p-0"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        contentRef.current?.focus();
      }}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
    >
      <div className="flex items-center gap-3 border-b border-default py-3.5 ps-5 pe-12">
        <PersonAvatar email={current.email} displayName={name} size={32} />
        <div className="min-w-0 flex-1">
          <DialogTitle dir="auto" className="truncate text-base">
            {current.isSelf
              ? t("people.training.titleSelf")
              : t("people.training.title", { name: current.name })}
          </DialogTitle>
          <DialogDescription className="mt-0.5 text-xs text-tertiary">
            {t("people.training.subtitle")}
          </DialogDescription>
        </div>
        <span className="shrink-0 text-xs tabular-nums text-secondary">
          {t("people.training.count", { answered, left: cards.length })}
        </span>
      </div>

      <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-4 border-b border-default px-5 py-3">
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
        <p aria-live="polite" className="min-h-4 max-w-56 text-xs text-green">
          {delta ? deltaText(delta, name, t) : null}
        </p>
      </div>

      {refreshing ? (
        <div role="status" className="flex min-h-48 items-center justify-center px-5 py-10">
          <Loader2 size={16} className="animate-spin text-tertiary" />
          <span className="sr-only">{t("people.training.loadingNext")}</span>
        </div>
      ) : card ? (
        <div className="px-5 pt-4 pb-3">
          <WhyChip card={card} name={name} youLabel={youLabel} />
          <ContextLine line={card.context.before} />
          <p dir="auto" className="my-1.5 text-lg leading-snug text-primary">
            “{card.line.text}”
          </p>
          <ContextLine line={card.context.after} />
          <VoicePlayer
            key={card.id}
            className="mt-3"
            autoPlay
            replaySignal={replaySignal}
            source={cardAudioSource(card)}
            fallbackDurationMs={card.durationMs}
          />
          <p className="mt-2 text-[11px] text-tertiary">
            {[
              card.noteTitle || t("people.untitledMeeting"),
              formatDay(card.noteDate, i18n.language),
              formatClock(card.durationMs),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {error && (
            <p role="alert" className="mt-2 text-xs text-red">
              {errorText(error, t)}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <AnswerButton primary keys="1" aria-disabled={busy} onClick={() => answer("yes")}>
              {current.isSelf
                ? t("people.suggestions.itsMe")
                : t("people.suggestions.itsPerson", { name: current.name })}
            </AnswerButton>
            {card.alternative && (
              <AnswerButton keys="2" aria-disabled={busy} onClick={() => answer("alternative")}>
                {card.alternative.isSelf
                  ? t("people.suggestions.itsMe")
                  : t("people.suggestions.itsPerson", { name: card.alternative.name })}
              </AnswerButton>
            )}
            <Popover open={pickerOpen} onOpenChange={(next) => setPickerOpen(next && !busy)}>
              <PopoverTrigger asChild>
                <AnswerButton keys="3" aria-disabled={busy}>
                  {t("people.suggestions.someoneElse")}
                  <ChevronDown size={12} />
                </AnswerButton>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-64 p-0">
                <SomeoneElse
                  person={current}
                  people={people}
                  youLabel={youLabel}
                  onAnswer={answer}
                />
              </PopoverContent>
            </Popover>
            <span className="flex-1" />
            <AnswerButton ghost keys="S" aria-disabled={busy} onClick={skip}>
              {t("people.training.skip")}
            </AnswerButton>
          </div>
        </div>
      ) : (
        <DoneState
          person={current}
          answered={answered}
          error={error ? errorText(error, t) : null}
          moveOffer={moveOffer}
          onClose={onClose}
        />
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-default px-5 py-2.5 text-[11px] text-tertiary">
        <span>
          <Kbd>{t("people.training.keys.space")}</Kbd> {t("people.training.keys.replay")}
        </span>
        <button
          type="button"
          onClick={undo}
          aria-disabled={!canUndo || busy}
          className="rounded-sm hover:text-primary aria-disabled:opacity-50 aria-disabled:hover:text-tertiary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus"
        >
          <Kbd>←</Kbd> {t("people.training.keys.undo")}
        </button>
        <span>
          <Kbd>{t("people.training.keys.esc")}</Kbd> {t("people.training.keys.close")}
        </span>
      </div>
    </DialogContent>
  );
}

function deltaText(delta: SessionDelta, name: string, t: TFunction) {
  if (delta.undone) return t("people.training.delta.undone");
  return [
    delta.clips ? t("people.training.delta.clips", delta.clips) : null,
    delta.newLines ? t("people.training.delta.newLines", { count: delta.newLines, name }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function errorText(error: string, t: TFunction) {
  if (error === "recording") return t("people.errors.recording");
  if (error === "undo") return t("people.training.errors.undo");
  return t("people.errors.generic");
}

export function ProgressBar({
  label,
  value,
  part,
}: {
  label: string;
  value: string;
  part: { value: number; target: number; fraction: number };
}) {
  const fraction = part.fraction;
  return (
    <div className="min-w-0">
      <div
        aria-hidden="true"
        className="mb-1 flex justify-between gap-2 text-[11px] text-secondary"
      >
        <span className="truncate">{label}</span>
        <span className="shrink-0 tabular-nums">{value}</span>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuenow={part.value}
        aria-valuemax={part.target}
        aria-valuetext={value}
        className="h-1.5 overflow-hidden rounded-full bg-text-primary/10"
      >
        <div
          className="h-full rounded-full bg-brand-solid"
          style={{ width: `${fraction * 100}%` }}
        />
      </div>
    </div>
  );
}

function WhyChip({ card, name, youLabel }: { card: QueueCard; name: string; youLabel: string }) {
  const { t } = useTranslation();
  const { reason, other, tone } = cardReason(card, youLabel);
  return (
    <span
      dir="auto"
      className={cn(
        "mb-3 inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs",
        tone === "mismatch" && "border-amber bg-amber-surface text-amber",
        tone === "close" && "border-brand bg-brand-surface text-brand",
        tone === "plain" && "border-default bg-surface-secondary text-secondary"
      )}
    >
      {t(`people.training.why.${reason}`, { name, other })}
    </span>
  );
}

function ContextLine({ line }: { line: QueueCard["context"]["before"] }) {
  if (!line) return null;
  return (
    <p dir="auto" className="text-[13px] text-tertiary">
      {line.name && <span className="font-medium">{line.name}: </span>}
      {line.text}
    </p>
  );
}

function Kbd({ children, onSolid = false }: { children: ReactNode; onSolid?: boolean }) {
  return (
    <kbd
      className={cn(
        "inline-flex min-w-4 justify-center rounded border px-1 font-sans text-[10px] font-medium leading-4",
        onSolid ? "border-current/40 text-on-solid" : "border-default text-tertiary"
      )}
    >
      {children}
    </kbd>
  );
}

const AnswerButton = ({
  primary = false,
  ghost = false,
  keys,
  children,
  ...props
}: {
  primary?: boolean;
  ghost?: boolean;
  keys: string;
  children: ReactNode;
} & ComponentProps<"button">) => (
  <button
    type="button"
    {...props}
    className={cn(
      "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium aria-disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus",
      primary && "bg-brand-solid text-on-solid hover:opacity-90",
      !primary &&
        !ghost &&
        "border border-default bg-surface-primary text-primary hover:bg-text-primary/5",
      ghost && "text-secondary hover:bg-text-primary/5 hover:text-primary"
    )}
  >
    <Kbd onSolid={primary}>{keys}</Kbd>
    <span dir="auto" className="inline-flex items-center gap-1">
      {children}
    </span>
  </button>
);

function SomeoneElse({
  person,
  people,
  youLabel,
  onAnswer,
}: {
  person: PersonDetail;
  people: PersonSummary[];
  youLabel: string;
  onAnswer: (value: VoiceSuggestionAnswer) => void;
}) {
  const { t } = useTranslation();
  const { speakerProfiles, participants } = speakerPickerChoices(person, people, youLabel);
  return (
    <>
      <button
        type="button"
        onClick={() => onAnswer("not")}
        className="flex w-full items-center gap-2 border-b border-default px-3 py-2 text-start text-xs text-primary hover:bg-text-primary/5 focus-visible:outline-none focus-visible:bg-text-primary/5"
      >
        <UserXmark size={13} className="shrink-0 text-secondary" />
        <span dir="auto">
          {person.isSelf
            ? t("people.training.notSureSelf")
            : t("people.training.notSure", { name: person.name })}
        </span>
      </button>
      <SpeakerPicker
        speakerProfiles={speakerProfiles}
        participants={participants}
        self={person.isSelf ? "exclude" : "offer"}
        onSelectName={(name, email, profileId) =>
          onAnswer(pickedPerson(name, email, profileId, youLabel))
        }
        t={t}
      />
    </>
  );
}

function DoneState({
  person,
  answered,
  error,
  moveOffer,
  onClose,
}: {
  person: PersonDetail;
  answered: number;
  error: string | null;
  moveOffer: MoveOffer | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const youLabel = t("notes.speaker.you");
  const [bucket, setBucket] = useState<GroupVoicesBucket | null>(null);
  const { moving, moved, error: moveError, move, undo } = useLineMove();

  useEffect(() => {
    if (!moveOffer) return;
    let cancelled = false;
    const load = async () => {
      const group = await loadGroup(moveOffer.noteId, moveOffer.namedName);
      if (!cancelled) setBucket(group ? bucketFor(group, moveOffer.voice) : null);
    };
    void load();
    const off = window.electronAPI?.onPeopleChanged?.(() => void load());
    return () => {
      cancelled = true;
      off?.();
    };
  }, [moveOffer]);

  const voiceLabel = moveOffer
    ? moveOffer.voice.key === "self"
      ? youLabel
      : moveOffer.voice.name
    : "";
  const canMove = Boolean(bucket?.canMove && bucket.lineKeys.length > 0);
  const summary = [
    t("people.training.done.answered", { count: answered }),
    t("people.training.done.clips", { count: person.clipCount }),
    voiceStateLabel(person, t),
  ];
  return (
    <div className="flex flex-col items-center px-6 py-10 text-center">
      <CheckCircle2 size={28} className="text-green" />
      <h3 dir="auto" className="mt-3 text-base font-semibold text-primary">
        {person.isSelf
          ? t("people.training.done.titleSelf")
          : t("people.training.done.title", { name: person.name })}
      </h3>
      <p className="mt-1 text-xs text-secondary">{summary.join(" · ")}</p>
      <p className="mt-2 max-w-md text-xs text-tertiary">
        {person.isSelf
          ? t("people.training.done.hintSelf")
          : t("people.training.done.hint", { name: person.name })}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red">
          {error}
        </p>
      )}
      {moveOffer && bucket && canMove && (
        <button
          type="button"
          disabled={moving}
          onClick={() => void move(moveOffer.noteId, bucket, voiceLabel)}
          className="mt-4 rounded-md border border-default bg-surface-primary px-3 py-1.5 text-xs font-medium text-primary hover:bg-text-primary/5 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
        >
          <span dir="auto">
            {t("people.groups.moveOther", { count: bucket.lineKeys.length, name: voiceLabel })}
          </span>
        </button>
      )}
      <div className="mt-2">
        <MovedNotice moved={moved} error={moveError} busy={moving} onUndo={() => void undo()} />
      </div>
      <button
        type="button"
        autoFocus
        onClick={onClose}
        className="mt-5 rounded-md bg-brand-solid px-4 py-1.5 text-sm font-medium text-on-solid hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {t("people.training.done.close")}
      </button>
    </div>
  );
}

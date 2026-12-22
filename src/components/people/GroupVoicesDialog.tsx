import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "../icons";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import PersonAvatar from "../ui/PersonAvatar";
import { TrainingSession, type MoveOffer } from "./TrainingSession";
import { VoicePlayer } from "./VoicePlayer";
import { MovedNotice } from "./MovedNotice";
import { useLineMove } from "./groupMove";
import { lineAudioSource } from "../../hooks/useLineAudio";
import { isYouSpeakerName } from "../../utils/transcriptSpeakerState";
import { voiceLineFromKey } from "../../utils/voiceLines";
import type {
  GroupVoices,
  GroupVoicesBucket,
  PersonDetail,
  PersonSummary,
  QueueNamed,
  VoicePick,
} from "../../types/people";

const SELF_KEY = "self";
const SAMPLES_SHOWN = 2;

export interface GroupTarget {
  noteId: number;
  namedName: string;
  noteTitle?: string | null;
}

export interface GroupVoicesDialogProps {
  noteId: number;
  namedName: string;
  noteTitle?: string | null;
  open: boolean;
  people: PersonSummary[] | null;
  onClose: () => void;
  onReview: (lineKeys: string[], personKey: string, voice: VoicePick | null) => void;
}

const sameName = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a) &&
  String(a).trim().toLowerCase() ===
    String(b ?? "")
      .trim()
      .toLowerCase();

function matchesName(named: QueueNamed, voice: VoicePick) {
  if (named.profileId != null && voice.profileId != null) {
    return named.profileId === voice.profileId;
  }
  return sameName(named.name, voice.name);
}

function sampleLine(sample: GroupVoicesBucket["samples"][number]) {
  const line = voiceLineFromKey(sample.lineKey);
  return line ? { ...line, recordingId: sample.recordingId } : null;
}

export function GroupVoicesDialog({ open, onClose, ...rest }: GroupVoicesDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      {open && <GroupBody key={`${rest.noteId}|${rest.namedName}`} {...rest} />}
    </Dialog>
  );
}

function GroupBody({
  noteId,
  namedName,
  noteTitle,
  onReview,
}: Omit<GroupVoicesDialogProps, "open" | "onClose">) {
  const { t } = useTranslation();
  const youLabel = t("notes.speaker.you");
  const idBase = useId();
  const [group, setGroup] = useState<GroupVoices | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const { moving, moved, error: moveError, move, undo } = useLineMove();
  const mountedRef = useRef(true);
  const loadIdRef = useRef(0);

  const load = useCallback(async () => {
    const id = ++loadIdRef.current;
    let result: { success: boolean; error?: string; group?: GroupVoices } | null;
    try {
      result = (await window.electronAPI?.peopleGroupVoices?.(noteId, namedName)) ?? null;
    } catch {
      result = null;
    }
    if (!mountedRef.current || id !== loadIdRef.current) return;
    if (result?.success && result.group) {
      setGroup(result.group);
      setLoadError(null);
    } else {
      setLoadError(result?.error === "recording" ? "recording" : "generic");
    }
  }, [noteId, namedName]);

  useEffect(() => {
    mountedRef.current = true;
    void load();
    const off = window.electronAPI?.onPeopleChanged?.(() => void load());
    return () => {
      mountedRef.current = false;
      off?.();
    };
  }, [load]);

  const voiceName = (voice: VoicePick) => (voice.key === SELF_KEY ? youLabel : voice.name);

  const moveBucket = async (bucket: GroupVoicesBucket) => {
    if (!bucket.voice || !bucket.canMove || moving) return;
    await move(noteId, bucket, voiceName(bucket.voice));
    if (mountedRef.current) await load();
  };

  const undoMove = async () => {
    await undo();
    if (mountedRef.current) await load();
  };

  const errorText = (error: string) =>
    error === "recording" ? t("people.errors.recording") : t("people.errors.generic");
  const named = group?.named ?? { name: namedName, profileId: null };
  const namedLabel = isYouSpeakerName(named.name, youLabel) ? youLabel : named.name;

  return (
    <DialogContent className="max-w-2xl gap-0 p-0">
      <div className="border-b border-default py-3.5 ps-5 pe-12">
        <DialogTitle className="text-base">{t("people.groups.title")}</DialogTitle>
        <p dir="auto" className="mt-1 text-sm text-primary">
          {noteTitle != null
            ? t("people.groups.headingIn", {
                name: namedLabel,
                noteTitle: noteTitle || t("people.untitledMeeting"),
              })
            : t("people.groups.heading", { name: namedLabel })}
        </p>
        <DialogDescription className="mt-0.5 text-xs text-tertiary">
          {group
            ? t("people.groups.summary", {
                count: group.total,
                name: namedLabel,
                heard: group.heard,
              })
            : null}
        </DialogDescription>
      </div>
      <div className="px-5 pb-4">
        {!group && !loadError && (
          <div className="flex justify-center py-8">
            <Loader2 size={16} className="animate-spin text-tertiary" />
          </div>
        )}
        {!group && loadError && (
          <p role="alert" className="py-6 text-xs text-red">
            {errorText(loadError)}
          </p>
        )}
        {group && group.buckets.length === 0 && (
          <p className="py-6 text-xs text-tertiary">
            {t("people.groups.empty", { name: namedLabel })}
          </p>
        )}
        {group && group.buckets.length > 0 && (
          <ul>
            {group.buckets.map((bucket, index) => {
              const voice = bucket.voice;
              const label = voice ? voiceName(voice) : null;
              const matches = voice ? matchesName(group.named, voice) : false;
              const answered = bucket.yes + bucket.no;
              const hasLines = bucket.lineKeys.length > 0;
              const canReview = Boolean(bucket.reviewKey) && bucket.reviewable > 0;
              const showMove = Boolean(voice) && hasLines;
              const reviewReasonId = `${idBase}-review-${index}`;
              const moveReasonId = `${idBase}-move-${index}`;
              const reasons = [
                hasLines && !canReview
                  ? { id: reviewReasonId, text: t("people.groups.reviewNone") }
                  : null,
                showMove && !bucket.canMove
                  ? { id: moveReasonId, text: t("people.groups.moveLocked") }
                  : null,
              ].filter((reason): reason is { id: string; text: string } => reason != null);
              const meta = [
                t("people.groups.lines", { count: bucket.lineKeys.length }),
                voice
                  ? answered > 0
                    ? t("people.groups.answers", { yes: bucket.yes, total: answered })
                    : null
                  : t("people.groups.notSureHint"),
              ].filter(Boolean);
              return (
                <li
                  key={voice?.key ?? "unsure"}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-default py-2.5 first:border-t-0"
                >
                  {voice ? (
                    <PersonAvatar displayName={label ?? ""} email={null} size={28} />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-text-primary/10 text-xs text-secondary"
                    >
                      ?
                    </span>
                  )}
                  <div className="min-w-0 flex-1 basis-40">
                    <p dir="auto" className="truncate text-sm text-primary">
                      {voice
                        ? t("people.groups.soundsLike", { name: label })
                        : t("people.groups.notSure")}
                    </p>
                    <p className="text-[11px] text-tertiary">{meta.join(" · ")}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {bucket.samples.slice(0, SAMPLES_SHOWN).map((sample) => (
                      <VoicePlayer
                        key={sample.lineKey}
                        compact
                        showUnavailable={false}
                        source={lineAudioSource(noteId, sampleLine(sample), null)}
                      />
                    ))}
                  </div>
                  {matches ? (
                    <span className="shrink-0 rounded-full bg-green-surface px-2 py-0.5 text-[11px] text-green">
                      {t("people.groups.matchesName")}
                    </span>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {hasLines && (
                        <button
                          type="button"
                          disabled={!canReview}
                          aria-describedby={canReview ? undefined : reviewReasonId}
                          onClick={() => {
                            if (canReview && bucket.reviewKey) {
                              onReview(bucket.lineKeys, bucket.reviewKey, voice);
                            }
                          }}
                          className="rounded-md border border-default bg-surface-primary px-2.5 py-1 text-xs font-medium text-primary hover:bg-text-primary/5 disabled:opacity-50 disabled:hover:bg-surface-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          {t("people.groups.reviewCount", { count: bucket.reviewable })}
                        </button>
                      )}
                      {showMove && (
                        <button
                          type="button"
                          disabled={!bucket.canMove || moving}
                          aria-describedby={bucket.canMove ? undefined : moveReasonId}
                          onClick={() => void moveBucket(bucket)}
                          className="rounded-md bg-brand-solid px-2.5 py-1 text-xs font-medium text-on-solid hover:opacity-90 disabled:opacity-50 disabled:hover:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          <span dir="auto">
                            {t("people.groups.move", {
                              count: bucket.lineKeys.length,
                              name: label,
                            })}
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                  {!matches && reasons.length > 0 && (
                    <div className="basis-full ps-10 text-[11px] text-tertiary">
                      {reasons.map((reason) => (
                        <p key={reason.id} id={reason.id}>
                          {reason.text}
                        </p>
                      ))}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {group && (
          <div className="mt-2">
            <MovedNotice
              moved={moved}
              error={moveError}
              busy={moving}
              onUndo={() => void undoMove()}
            />
          </div>
        )}
      </div>
    </DialogContent>
  );
}

interface ReviewState {
  person: PersonDetail;
  people: PersonSummary[];
  lineKeys: string[];
  moveOffer: MoveOffer | null;
}

export function GroupVoicesFlow({
  target,
  people,
  onClose,
  onOpenGroup,
}: {
  target: GroupTarget | null;
  people?: PersonSummary[];
  onClose: () => void;
  onOpenGroup: (target: GroupTarget) => void;
}) {
  const [review, setReview] = useState<ReviewState | null>(null);
  const [fetched, setFetched] = useState<PersonSummary[] | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const list = people ?? fetched;
  const open = target != null;

  useEffect(() => {
    if (!target) setReview(null);
  }, [target]);

  useEffect(() => {
    if (people || !open) return;
    let cancelled = false;
    const load = () => {
      window.electronAPI
        ?.peopleList?.()
        .then((result) => {
          if (!cancelled) setFetched(result?.success ? (result.people ?? []) : []);
        })
        .catch(() => {
          if (!cancelled) setFetched([]);
        });
    };
    load();
    const off = window.electronAPI?.onPeopleChanged?.(load);
    return () => {
      cancelled = true;
      off?.();
    };
  }, [people, open]);

  const startReview = async (lineKeys: string[], personKey: string, voice: VoicePick | null) => {
    const asked = targetRef.current;
    if (!list || !asked) return;
    try {
      const result = await window.electronAPI?.peopleGet?.(personKey);
      if (!result?.success || !result.person || targetRef.current !== asked) return;
      setReview({
        person: result.person,
        people: list,
        lineKeys,
        moveOffer: voice ? { noteId: asked.noteId, namedName: asked.namedName, voice } : null,
      });
    } catch {
      return;
    }
  };

  return (
    <>
      {target && (
        <GroupVoicesDialog
          noteId={target.noteId}
          namedName={target.namedName}
          noteTitle={target.noteTitle}
          open={!review}
          people={list}
          onClose={onClose}
          onReview={(lineKeys, personKey, voice) => void startReview(lineKeys, personKey, voice)}
        />
      )}
      {review && (
        <TrainingSession
          person={review.person}
          people={review.people}
          lineKeys={review.lineKeys}
          moveOffer={review.moveOffer}
          open
          onClose={() => setReview(null)}
          onOpenGroup={(noteId, namedName) => {
            setReview(null);
            onOpenGroup({ noteId, namedName });
          }}
        />
      )}
    </>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "../icons";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../ui/dialog";
import PersonAvatar from "../ui/PersonAvatar";
import { TrainingSession } from "./TrainingSession";
import { VoicePlayer } from "./VoicePlayer";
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

interface ReviewWho {
  key: string | null;
  profileId: number | null;
  name: string;
}

export interface GroupVoicesDialogProps {
  noteId: number;
  namedName: string;
  noteTitle?: string | null;
  open: boolean;
  people: PersonSummary[] | null;
  onClose: () => void;
  onReview: (lineKeys: string[], personKey: string) => void;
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
  people,
  onReview,
}: Omit<GroupVoicesDialogProps, "open" | "onClose">) {
  const { t } = useTranslation();
  const youLabel = t("notes.speaker.you");
  const [group, setGroup] = useState<GroupVoices | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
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

  const move = async (bucket: GroupVoicesBucket) => {
    const voice = bucket.voice;
    if (!voice || !bucket.canMove || moving) return;
    setMoveError(null);
    setMoving(true);
    let result: { success: boolean; error?: string } | null;
    try {
      result =
        (await window.electronAPI?.peopleMoveLines?.({
          noteId,
          lineKeys: bucket.lineKeys,
          to: { profileId: voice.profileId, name: voice.name, isSelf: voice.key === SELF_KEY },
        })) ?? null;
    } catch {
      result = null;
    }
    if (!mountedRef.current) return;
    setMoving(false);
    if (!result?.success) setMoveError(result?.error === "recording" ? "recording" : "generic");
    await load();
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
            {group.buckets.map((bucket) => {
              const voice = bucket.voice;
              const label = voice ? voiceName(voice) : null;
              const matches = voice ? matchesName(group.named, voice) : false;
              const answered = bucket.yes + bucket.no;
              const reviewKey = people
                ? personKeyFor(
                    people,
                    voice ?? {
                      key: null,
                      profileId: group.named.profileId,
                      name: group.named.name,
                    },
                    youLabel
                  )
                : null;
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
                    {bucket.samples.slice(0, SAMPLES_SHOWN).map((key) => (
                      <VoicePlayer
                        key={key}
                        compact
                        showUnavailable={false}
                        source={lineAudioSource(noteId, voiceLineFromKey(key), null)}
                      />
                    ))}
                  </div>
                  {matches ? (
                    <span className="shrink-0 rounded-full bg-green-surface px-2 py-0.5 text-[11px] text-green">
                      {t("people.groups.matchesName")}
                    </span>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1.5">
                      {bucket.lineKeys.length > 0 && (
                        <button
                          type="button"
                          disabled={!reviewKey}
                          onClick={() => reviewKey && onReview(bucket.lineKeys, reviewKey)}
                          className="rounded-md border border-default bg-surface-primary px-2.5 py-1 text-xs font-medium text-primary hover:bg-text-primary/5 disabled:opacity-50 disabled:hover:bg-surface-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                        >
                          {t("people.groups.review")}
                        </button>
                      )}
                      {voice && bucket.lineKeys.length > 0 && (
                        <button
                          type="button"
                          disabled={!bucket.canMove || moving}
                          title={bucket.canMove ? undefined : t("people.groups.moveLocked")}
                          onClick={() => void move(bucket)}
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
                </li>
              );
            })}
          </ul>
        )}
        {group && moveError && (
          <p role="alert" className="mt-2 text-xs text-red">
            {errorText(moveError)}
          </p>
        )}
      </div>
    </DialogContent>
  );
}

function personKeyFor(people: PersonSummary[], who: ReviewWho, youLabel: string) {
  if (who.profileId != null) {
    const byProfile = people.find((person) => person.profileId === who.profileId);
    if (byProfile) return byProfile.key;
  }
  if (who.key && people.some((person) => person.key === who.key)) return who.key;
  if (isYouSpeakerName(who.name, youLabel)) {
    return people.find((person) => person.isSelf)?.key ?? null;
  }
  return people.find((person) => sameName(person.name, who.name))?.key ?? null;
}

interface ReviewState {
  person: PersonDetail;
  people: PersonSummary[];
  lineKeys: string[];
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

  const startReview = async (lineKeys: string[], personKey: string) => {
    const asked = targetRef.current;
    if (!list) return;
    try {
      const result = await window.electronAPI?.peopleGet?.(personKey);
      if (!result?.success || !result.person || targetRef.current !== asked) return;
      setReview({ person: result.person, people: list, lineKeys });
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
          onReview={(lineKeys, personKey) => void startReview(lineKeys, personKey)}
        />
      )}
      {review && (
        <TrainingSession
          person={review.person}
          people={review.people}
          lineKeys={review.lineKeys}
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

import { useCallback, useEffect, useRef, useState } from "react";
import type { GroupVoices, GroupVoicesBucket } from "../../types/people";

const SELF_KEY = "self";

export interface MovedLines {
  undoId: string | null;
  count: number;
  name: string;
}

export type MoveError = "recording" | "generic" | "undo";

export interface SoundsLike {
  key?: string | null;
  profileId: number | null;
  name: string;
}

const sameName = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a) &&
  String(a).trim().toLowerCase() ===
    String(b ?? "")
      .trim()
      .toLowerCase();

export function bucketFor(group: GroupVoices, who: SoundsLike): GroupVoicesBucket | null {
  return (
    group.buckets.find((bucket) => {
      const voice = bucket.voice;
      if (!voice) return false;
      if (who.key && voice.key === who.key) return true;
      if (who.profileId != null && voice.profileId != null) {
        return who.profileId === voice.profileId;
      }
      return sameName(voice.name, who.name);
    }) ?? null
  );
}

export async function loadGroup(noteId: number, namedName: string) {
  try {
    const result = await window.electronAPI?.peopleGroupVoices?.(noteId, namedName);
    return result?.success && result.group ? result.group : null;
  } catch {
    return null;
  }
}

export function useLineMove() {
  const [moving, setMoving] = useState(false);
  const [moved, setMoved] = useState<MovedLines | null>(null);
  const [error, setError] = useState<MoveError | null>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = useCallback(async (task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setMoving(true);
    setError(null);
    try {
      await task();
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setMoving(false);
    }
  }, []);

  const move = useCallback(
    (noteId: number, bucket: GroupVoicesBucket, name: string) =>
      run(async () => {
        const voice = bucket.voice;
        if (!voice || !bucket.canMove || bucket.lineKeys.length === 0) return;
        let result: { success: boolean; error?: string; moved?: number; undoId?: string } | null;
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
        if (result?.success) {
          setMoved({
            undoId: result.undoId ?? null,
            count: result.moved ?? bucket.lineKeys.length,
            name,
          });
        } else {
          setError(result?.error === "recording" ? "recording" : "generic");
        }
      }),
    [run]
  );

  const undo = useCallback(
    () =>
      run(async () => {
        const undoId = moved?.undoId;
        if (!undoId) return;
        let result: { success: boolean; error?: string } | null;
        try {
          result = (await window.electronAPI?.peopleUndoAnswer?.(undoId)) ?? null;
        } catch {
          result = null;
        }
        if (!mountedRef.current) return;
        if (result?.success) setMoved(null);
        else {
          if (result?.error !== "recording") setMoved({ ...moved, undoId: null });
          setError(result?.error === "recording" ? "recording" : "undo");
        }
      }),
    [moved, run]
  );

  return { moving, moved, error, move, undo };
}

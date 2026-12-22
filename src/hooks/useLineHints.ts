import { useEffect, useState } from "react";
import type { LineHint } from "../types/people";

const NO_HINTS: LineHint[] = [];

export function useLineHints(noteId: number | undefined, enabled: boolean, revision?: unknown) {
  const [hints, setHints] = useState<LineHint[]>(NO_HINTS);

  useEffect(() => {
    if (noteId == null || !enabled) {
      setHints(NO_HINTS);
      return;
    }
    let cancelled = false;
    let loadId = 0;
    const load = () => {
      const id = ++loadId;
      window.electronAPI
        ?.peopleLineHints?.(noteId)
        .then((result) => {
          if (!cancelled && id === loadId) {
            setHints(result?.success && result.hints ? result.hints : NO_HINTS);
          }
        })
        .catch(() => {
          if (!cancelled && id === loadId) setHints(NO_HINTS);
        });
    };
    load();
    const off = window.electronAPI?.onPeopleChanged?.(load);
    return () => {
      cancelled = true;
      off?.();
    };
  }, [noteId, enabled, revision]);

  return hints;
}

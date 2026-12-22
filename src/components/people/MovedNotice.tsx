import { useTranslation } from "react-i18next";
import type { MoveError, MovedLines } from "./groupMove";

export function MovedNotice({
  moved,
  error,
  busy,
  onUndo,
}: {
  moved: MovedLines | null;
  error: MoveError | null;
  busy: boolean;
  onUndo: () => void;
}) {
  const { t } = useTranslation();
  if (!moved && !error) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {moved && (
        <p role="status" dir="auto" className="text-secondary">
          {t("people.groups.moved", { count: moved.count, name: moved.name })}
        </p>
      )}
      {moved?.undoId && (
        <button
          type="button"
          disabled={busy}
          onClick={onUndo}
          className="rounded-md px-1.5 py-0.5 font-medium text-brand hover:bg-text-primary/5 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus"
        >
          {t("people.groups.undoMove")}
        </button>
      )}
      {error && (
        <p role="alert" className="text-red">
          {error === "recording"
            ? t("people.errors.recording")
            : error === "undo"
              ? t("people.groups.undoFailed")
              : t("people.errors.generic")}
        </p>
      )}
    </div>
  );
}

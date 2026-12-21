import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Settings } from "./icons";
import { useTranslation } from "react-i18next";
import { cn } from "./lib/utils";
import type { SettingsNavigationStore } from "../stores/settingsNavigationStore";
import { useControlPanelNavItems, type ControlPanelView } from "./controlPanelNav";
import { useLocalStorage } from "../hooks/useLocalStorage";
import {
  SIDEBAR_NAV_ORDER_KEY,
  applyNavOrder,
  gapFromPointer,
  isNoOpGap,
  moveToGap,
} from "./sidebarNavOrder";

export type { ControlPanelView };

const rowIconClass =
  "shrink-0 text-primary/70 group-hover:text-primary/90 dark:text-primary/65 dark:group-hover:text-primary/85 transition-colors duration-150";
const rowLabelClass =
  "text-[13px] text-primary/90 group-hover:text-primary dark:text-primary/85 transition-colors duration-150";
const NAV_DRAG_TYPE = "application/x-localwhispr-sidebar-item";
const REORDER_HINT_ID = "sidebar-reorder-hint";

const rowButtonClass =
  "group flex items-center gap-2.5 w-full h-8 px-2.5 rounded-md text-start outline-none hover:bg-text-primary/4 focus-visible:ring-1 focus-visible:ring-brand-solid/30 transition-colors duration-150";

interface ControlPanelSidebarProps {
  activeView: ControlPanelView;
  chatNeedsAttention?: boolean;
  onViewChange: (view: ControlPanelView) => void;
  onOpenSettings: () => void;
  updateAction?: React.ReactNode;
  settingsNavigation: SettingsNavigationStore;
  /** False when the layout has no room for it; the intro also waits while Settings is open. */
}

export default function ControlPanelSidebar({
  activeView,
  chatNeedsAttention = false,
  onViewChange,
  onOpenSettings,
  updateAction,
  settingsNavigation,
}: ControlPanelSidebarProps) {
  const { t } = useTranslation();
  // Subscribed here, not in ControlPanel, so opening Settings re-renders only the sidebar.

  const defaultNavItems = useControlPanelNavItems();
  const [savedOrder, setSavedOrder] = useLocalStorage<unknown>(SIDEBAR_NAV_ORDER_KEY, []);
  const navItems = useMemo(
    () => applyNavOrder(defaultNavItems, savedOrder),
    [defaultNavItems, savedOrder]
  );
  const ids = useMemo(() => navItems.map((item) => item.id), [navItems]);

  const [draggingId, setDraggingId] = useState<ControlPanelView | null>(null);
  const [dropGap, setDropGap] = useState<number | null>(null);
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocusId = useRef<string | null>(null);

  useLayoutEffect(() => {
    const id = pendingFocusId.current;
    if (!id) return;
    pendingFocusId.current = null;
    buttonRefs.current.get(id)?.focus();
  });

  const commitMove = useCallback(
    (id: string, gap: number) => {
      const next = moveToGap(ids, id, gap);
      if (next !== ids) setSavedOrder(next);
    },
    [ids, setSavedOrder]
  );

  const endDrag = () => {
    setDraggingId(null);
    setDropGap(null);
  };

  const handleNavDragOver = (event: React.DragEvent<HTMLElement>) => {
    if (!draggingId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const midpoints = ids.map((id) => {
      const rect = buttonRefs.current.get(id)?.getBoundingClientRect();
      return rect ? rect.top + rect.height / 2 : Number.POSITIVE_INFINITY;
    });
    const gap = gapFromPointer(midpoints, event.clientY);
    setDropGap(isNoOpGap(ids, draggingId, gap) ? null : gap);
  };

  const handleNavDrop = (event: React.DragEvent<HTMLElement>) => {
    if (!draggingId) return;
    event.preventDefault();
    if (dropGap !== null) commitMove(draggingId, dropGap);
    endDrag();
  };

  const handleNavDragLeave = (event: React.DragEvent<HTMLElement>) => {
    const next = event.relatedTarget as Node | null;
    if (!next || !event.currentTarget.contains(next)) setDropGap(null);
  };

  const handleRowKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    id: ControlPanelView
  ) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const from = ids.indexOf(id);
    const gap = event.key === "ArrowUp" ? from - 1 : from + 2;
    if (gap < 0 || gap > ids.length) return;
    pendingFocusId.current = id;
    commitMove(id, gap);
  };

  return (
    <div className="w-48 h-full shrink-0 flex flex-col bg-surface-secondary">
      <div
        className="w-full h-10 shrink-0"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      />

      <span id={REORDER_HINT_ID} className="sr-only">
        {t("sidebar.reorderHint")}
      </span>
      <nav
        className="flex flex-col gap-0.5 px-2 pt-2 pb-2"
        onDragOver={handleNavDragOver}
        onDrop={handleNavDrop}
        onDragLeave={handleNavDragLeave}
      >
        {navItems.map((item, index) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          const showLineAbove = dropGap === index;
          const showLineBelow = dropGap === navItems.length && index === navItems.length - 1;

          return (
            <button
              key={item.id}
              ref={(node) => {
                if (node) buttonRefs.current.set(item.id, node);
                else buttonRefs.current.delete(item.id);
              }}
              draggable
              aria-describedby={REORDER_HINT_ID}
              onClick={() => onViewChange(item.id)}
              onKeyDown={(event) => handleRowKeyDown(event, item.id)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData(NAV_DRAG_TYPE, item.id);
                setDraggingId(item.id);
              }}
              onDragEnd={endDrag}
              className={cn(
                "group relative flex items-center gap-2.5 w-full h-8 px-2.5 rounded-md outline-none transition-colors duration-150 text-start",
                "focus-visible:ring-1 focus-visible:ring-brand-solid/30",
                isActive
                  ? "bg-brand-solid/8 dark:bg-brand-solid/10"
                  : "hover:bg-text-primary/4 active:bg-text-primary/6",
                draggingId === item.id && "opacity-50"
              )}
            >
              {(showLineAbove || showLineBelow) && (
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-brand-solid",
                    showLineAbove ? "-top-[2px]" : "-bottom-[2px]"
                  )}
                />
              )}
              <Icon
                size={16}
                className={cn(
                  "shrink-0 transition-colors duration-150",
                  isActive
                    ? "text-brand-solid"
                    : "text-primary/70 group-hover:text-primary/90 dark:text-primary/65 dark:group-hover:text-primary/85"
                )}
              />
              <span
                className={cn(
                  "text-[13px] transition-colors duration-150",
                  isActive
                    ? "text-primary font-medium"
                    : "text-primary/90 group-hover:text-primary dark:text-primary/85"
                )}
              >
                {item.label}
              </span>
              {item.id === "chat" && chatNeedsAttention && (
                <span
                  role="status"
                  aria-label={t("agentWindow.waitingForAnswer")}
                  title={t("agentWindow.waitingForAnswer")}
                  className="ms-auto size-1.5 shrink-0 rounded-full bg-brand-solid"
                />
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex-1" />

      <div className="px-2 pb-2 space-y-0.5">
        {updateAction && (
          <div className="px-1 pb-1" style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}>
            {updateAction}
          </div>
        )}

        <button
          onClick={onOpenSettings}
          aria-label={t("sidebar.settings")}
          className={rowButtonClass}
        >
          <Settings size={16} className={rowIconClass} />
          <span className={rowLabelClass}>{t("sidebar.settings")}</span>
        </button>
      </div>
    </div>
  );
}

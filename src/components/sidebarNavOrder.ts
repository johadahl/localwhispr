export const SIDEBAR_NAV_ORDER_KEY = "sidebarNavOrder";

export function parseNavOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string" || seen.has(value)) continue;
    seen.add(value);
    ids.push(value);
  }
  return ids;
}

export function applyNavOrder<T extends { id: string }>(items: T[], savedOrder: unknown): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const ordered = parseNavOrder(savedOrder).filter((id) => byId.has(id));
  if (ordered.length === 0) return items;

  const placed = new Set(ordered);
  items.forEach((item, defaultIndex) => {
    if (placed.has(item.id)) return;
    let insertAt = 0;
    for (let i = defaultIndex - 1; i >= 0; i--) {
      const predecessor = ordered.indexOf(items[i].id);
      if (predecessor !== -1) {
        insertAt = predecessor + 1;
        break;
      }
    }
    ordered.splice(insertAt, 0, item.id);
    placed.add(item.id);
  });

  return ordered.map((id) => byId.get(id) as T);
}

export function moveToGap(ids: string[], id: string, gap: number): string[] {
  const from = ids.indexOf(id);
  if (from === -1) return ids;
  const clamped = Math.max(0, Math.min(gap, ids.length));
  if (clamped === from || clamped === from + 1) return ids;
  const next = ids.filter((other) => other !== id);
  next.splice(clamped > from ? clamped - 1 : clamped, 0, id);
  return next;
}

export function isNoOpGap(ids: string[], id: string, gap: number): boolean {
  const from = ids.indexOf(id);
  return from === -1 || gap === from || gap === from + 1;
}

export function gapFromPointer(midpoints: number[], clientY: number): number {
  let gap = 0;
  while (gap < midpoints.length && clientY > midpoints[gap]) gap++;
  return gap;
}

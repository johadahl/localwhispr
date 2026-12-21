export const CONFIDENT_MIN_LINES = 10;
export const CONFIDENT_MIN_MEETINGS = 3;

export function progressPart(value: number, target: number) {
  const shown = Math.max(0, Math.min(value, target));
  return { value: shown, target, fraction: target > 0 ? shown / target : 0 };
}

export function rightPart(review: { right: number; lines: number } | null | undefined) {
  return progressPart(review?.right ?? 0, Math.max(CONFIDENT_MIN_LINES, review?.lines ?? 0));
}

export const CONFIDENT_MIN_LINES = 10;
export const CONFIDENT_MIN_MEETINGS = 3;

export function progressPart(value: number, target: number) {
  const shown = Math.max(0, Math.min(value, target));
  return { value: shown, target, fraction: target > 0 ? shown / target : 0 };
}

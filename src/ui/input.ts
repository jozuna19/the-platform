/* Pure helpers for form inputs, kept apart from the components so they can be tested without a DOM. */

/* What a typed stepper value means: a number at or above min, or null while it isn't one yet ("", "2.", "-"). */
export function stepperValue(raw: string, min = 0): number | null {
  const t = String(raw ?? "").trim();
  if (!t || !/^-?\d*\.?\d+$/.test(t)) return null;
  const n = parseFloat(t);
  return isFinite(n) ? Math.max(min, Math.round(n * 100) / 100) : null;
}

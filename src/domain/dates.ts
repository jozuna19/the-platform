export const iso = (d: Date) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
/* noon, so adding days never crosses a DST edge */
export const fromIso = (k: string) => new Date(k + "T12:00:00");
export const addDays = (k: string, n: number) => { const d = fromIso(k); d.setDate(d.getDate() + n); return iso(d); };
export const gapDays = (a: string, b: string) => Math.round((fromIso(b).getTime() - fromIso(a).getTime()) / 86400000);
export const dowOf = (k: string) => fromIso(k).getDay();
export const mondayOf = (k: string) => addDays(k, -((dowOf(k) + 6) % 7));
export const weekOf = (k: string) => Array.from({ length: 7 }, (_, i) => addDays(mondayOf(k), i));
export const niceDate = (k: string, o?: Intl.DateTimeFormatOptions) => fromIso(k).toLocaleDateString("en-US", o || { weekday: "short", month: "short", day: "numeric" });
export const todayKey = (now = new Date()) => iso(now);

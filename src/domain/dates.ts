/* Two different things live here. A day key ("2027-01-08") is a calendar date: its arithmetic runs in UTC, so the
 * device's time zone and daylight saving can't move it. A moment (a timestamp) becomes a day or a clock time in
 * John's time zone, whatever zone the phone is set to, the same one the Worker and the Coach use. */
export const TZ = "America/New_York";
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const clockFormat = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/* the calendar date of a Date made by fromIso */
export const iso = (d: Date) => d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
/* a day key as a Date, at noon UTC: read it with getUTC* or format it with timeZone "UTC" */
export const fromIso = (k: string) => new Date(k + "T12:00:00Z");
export const addDays = (k: string, n: number) => { const d = fromIso(k); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
export const gapDays = (a: string, b: string) => Math.round((fromIso(b).getTime() - fromIso(a).getTime()) / 86400000);
export const dowOf = (k: string) => fromIso(k).getUTCDay();
export const mondayOf = (k: string) => addDays(k, -((dowOf(k) + 6) % 7));
export const weekOf = (k: string) => Array.from({ length: 7 }, (_, i) => addDays(mondayOf(k), i));
export const niceDate = (k: string, o?: Intl.DateTimeFormatOptions) => fromIso(k).toLocaleDateString("en-US", { ...(o || { weekday: "short", month: "short", day: "numeric" }), timeZone: "UTC" });

/* the day a moment falls on in New York */
export const dayKey = (at: number | Date) => dayFormat.format(at);
/* its clock time there, "19:30" */
export const clockTime = (at: number | Date) => clockFormat.format(at);
export const hourOf = (at: number | Date) => +clockTime(at).slice(0, 2);
export const todayKey = (now: number | Date = new Date()) => dayKey(now);

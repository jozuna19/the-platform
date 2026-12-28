/* Browser speech recognition. Safari only ships the prefixed constructor. */
export const Recognition: any = typeof window !== "undefined" ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition : undefined;

export interface Dictation { stop(): void; abort(): void }

export function dictate(opts: { onText(text: string): void; onEnd(): void; onBlocked?(): void; silenceMs?: number }): Dictation | null {
  if (!Recognition) return null;
  const rec = new Recognition();
  let final = "", silence = 0;
  rec.lang = "en-US";
  rec.interimResults = true;
  rec.continuous = true;
  rec.onresult = (e: any) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) final += r[0].transcript + " ";
      else interim += r[0].transcript;
    }
    opts.onText((final + interim).trim());
    if (!opts.silenceMs) return;
    window.clearTimeout(silence);
    silence = window.setTimeout(() => rec.stop(), opts.silenceMs);
  };
  rec.onerror = (e: any) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") opts.onBlocked?.(); };
  rec.onend = () => { window.clearTimeout(silence); opts.onEnd(); };
  try { rec.start(); } catch { return null; }
  return { stop: () => rec.stop(), abort: () => rec.abort() };
}

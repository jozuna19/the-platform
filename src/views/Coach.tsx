import { useEffect, useRef, useState } from "preact/hooks";
import { today, toast, useStore } from "../data/app";
import { mdlite } from "../domain/coach";
import { weighIns } from "../domain/body";
import { useAtom } from "../ui/atom";
import { Icon } from "../ui/icons";
import { Sheet, Stat } from "../ui/kit";
import { draft, mic, preview, send, speakOnDevice, stopVoice, thinking, toggleConversation, unlockAudio } from "./coachSession";
import { dayBudget } from "./Fuel";
import { PlanUpdates, UndoBar } from "./suggestions";

const CHIPS = ["Should I run today?", "How's my running week looking?", "How much protein do I have left?", "What's my workout today?", "Am I overdoing it?", "What should I eat for dinner?"];
const ELEVEN_PREF = ["Brian", "Daniel", "George", "Adam", "Bill", "Chris", "Eric", "Roger", "Liam", "Will", "Callum", "Charlie"];
const LINK = /(https?:\/\/[^\s<]+[^\s<.,;:)!?\u2019'"])/g;

function Linked({ text }: { text: string }) {
  return (
    <>
      {text.split(LINK).map((part, i) => {
        if (i % 2 === 0) return part;
        const shown = part.replace(/^https?:\/\/(www\.)?/, "");
        return <a key={i} href={part} target="_blank" rel="noopener">{shown.length > 48 ? shown.slice(0, 45) + "…" : shown}</a>;
      })}
    </>
  );
}

interface Voice { id: string; name: string; labels?: Record<string, string>; preview?: string }

function VoicePicker() {
  const store = useStore();
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const s = store.db.settings;
  const current = s.voiceEngine === "eleven" ? s.elevenVoiceId : "device";
  const pick = (id: string, name: string) => store.update((db) => {
    if (id === "device") db.settings.voiceEngine = "device";
    else Object.assign(db.settings, { voiceEngine: "eleven", elevenVoiceId: id, elevenVoiceName: name });
  });
  useEffect(() => {
    if (!store.connected()) return setVoices([]);
    void store.api<{ voices?: Voice[]; configured?: boolean }>("/ai/voices", undefined, "GET").then((d) => {
      const male = (d?.voices || []).filter((v) => !v.labels?.gender || (/male/i.test(v.labels.gender) && !/female/i.test(v.labels.gender)));
      const rank = (v: Voice) => (ELEVEN_PREF.indexOf(v.name) + 1) || 99;
      male.sort((a, b) => rank(a) - rank(b));
      setVoices(male);
      if (d?.configured && male.length && !store.db.settings.elevenVoiceId) pick(male[0].id, male[0].name);
    });
  }, []);
  const row = (id: string, name: string, sub: string, play: () => void) => (
    <div class="voice" key={id} data-on={current === id || undefined}>
      <button class="grow" aria-pressed={current === id} onClick={() => pick(id, name)}><b>{name}</b><small>{sub}</small></button>
      <button class="iconbtn" aria-label={"Preview " + name} onClick={play}>▶</button>
    </div>
  );
  return (
    <div class="voicepicker">
      <label class="check"><input type="checkbox" checked={!!s.voiceReplies} onChange={() => store.update((db) => { db.settings.voiceReplies = !db.settings.voiceReplies; })} /> Read every reply out loud</label>
      {row("device", "iPhone voice", "Free, works offline", () => { unlockAudio(); speakOnDevice("Hey John. This is the free iPhone voice.", false); })}
      {voices === null && <p class="muted small">Loading voices…</p>}
      {voices?.length === 0 && <p class="muted small">ElevenLabs voices show up here once the API key is added on the server.</p>}
      {voices?.map((v) => row(v.id, v.name, [v.labels?.accent, v.labels?.age, v.labels?.description || v.labels?.["use case"] || v.labels?.use_case].filter(Boolean).join(" · ") || "ElevenLabs", () => v.preview && preview(v.preview)))}
    </div>
  );
}

export function CoachSheet({ send: opening }: { send?: string }) {
  const store = useStore();
  const [voice, setVoice] = useState(false);
  const busy = useAtom(thinking), text = useAtom(draft), state = useAtom(mic), k = useAtom(today);
  const list = useRef<HTMLDivElement>(null);
  const db = store.db, chat = db.chat;
  const tone = db.settings.coachTone || "encouraging";
  const budget = dayBudget(store, k);
  const w = weighIns(db, store.health), protein = budget.target.p - Math.round(budget.eaten.p);

  useEffect(() => {
    if (opening) void send(opening);
    return stopVoice;
  }, []);
  useEffect(() => { list.current?.scrollTo(0, list.current.scrollHeight); }, [chat.length, busy, voice]);

  const toggleTone = () => {
    const next = tone === "direct" ? "encouraging" : "direct";
    store.update((d) => { d.settings.coachTone = next; });
    toast("Coach tone: " + (next === "direct" ? "Direct" : "Encouraging"));
  };

  return (
    <Sheet full title="Rocky" sub="Your coach" actions={
      <>
        <button class="chip" aria-pressed={voice} onClick={() => setVoice(!voice)}>Voice: {db.settings.voiceEngine === "eleven" && db.settings.elevenVoiceName ? db.settings.elevenVoiceName : "iPhone"}</button>
        <button class="chip" onClick={toggleTone}>{tone === "direct" ? "Direct" : "Encouraging"}</button>
      </>
    }>
      <div class="stats coach-strip">
        <Stat v={budget.left} l="cal left" />
        <Stat v={protein > 0 ? protein : "done"} l="protein left" />
        <Stat v={budget.burned} l="burned" />
        {w.length > 0 && <Stat v={w[w.length - 1].v.toFixed(1)} l="weight" />}
      </div>
      <div class="messages" ref={list} aria-live="polite">
        {voice ? <VoicePicker /> : chat.length ? chat.map((m, i) => (
          <div key={i} class="msg" data-role={m.role === "user" ? "user" : m.role === "act" ? "act" : "coach"}><Linked text={mdlite(m.content)} /></div>
        )) : (
          <div class="coach-empty">
            <p>It's Rocky. I know your training, your plan, your week, and what you tell me here.</p>
            <div class="chips">{CHIPS.map((c) => <button key={c} class="chip" onClick={() => void send(c)}>{c}</button>)}</div>
          </div>
        )}
        {busy && !voice && <div class="msg thinking" data-role="coach">Rocky is thinking…</div>}
        {!busy && !voice && <PlanUpdates coach />}
      </div>
      <UndoBar inline />
      <form class="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <button type="button" class="iconbtn" data-state={state} aria-label={state === "idle" ? "Talk to Rocky" : "Stop"} onClick={toggleConversation}><Icon name="mic" /></button>
        <textarea rows={1} aria-label="Message" placeholder={state === "listening" ? "Listening…" : "Message Rocky"} value={text}
          onInput={(e) => draft.set((e.target as HTMLTextAreaElement).value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }} />
        <button type="submit" class="iconbtn send" aria-label="Send" disabled={busy || !text.trim()}><Icon name="send" /></button>
      </form>
    </Sheet>
  );
}

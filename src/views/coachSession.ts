/* The conversation with Rocky: sending, applying what he asks for, and voice. Lives outside the
 * sheet so closing it mid-reply loses nothing. */
import { offerUndo, refreshCoachCard, store, today, toast } from "../data/app";
import { chatTurn, trimChat } from "../domain/coach";
import { atom } from "../ui/atom";
import { dictate, Recognition, type Dictation } from "../ui/speech";

export const thinking = atom(false);
export const draft = atom("");
export const mic = atom<"idle" | "listening" | "speaking">("idle");

let conversation = false; // tap the mic once: listen, answer out loud, listen again
let dictation: Dictation | null = null;
let listenTimer = 0;
let voiceEpoch = 0; // bumped when the sheet closes: replies that land later stay silent

/* the chat lives on the device too, so it is capped (sync.js keeps the same window in the cloud) */
const push = (role: "user" | "assistant" | "act" | "bot", content: string) =>
  store.cache((db) => { db.chat.push({ role, content, ts: Date.now() }); db.chat = trimChat(db.chat); });

const FAILED: Record<string, string> = {
  timeout: "Rocky took too long to answer, so I stopped waiting. Try again.",
  auth: "The backend rejected the sync token. Check it in settings.",
  offline: "Connect cloud sync first (settings). The coach runs through your synced backend.",
};

export async function send(text = draft.get(), viaVoice = false) {
  const content = text.trim();
  if (!content || thinking.get()) return;
  if (!store.connected()) return push("bot", FAILED.offline);
  const day = today.get(); // before any await: a reply after midnight still belongs to this day
  const epoch = voiceEpoch;
  push("user", content);
  draft.set("");
  thinking.set(true);
  let turn: Awaited<ReturnType<typeof chatTurn>>;
  try {
    turn = await chatTurn(store, day, { voice: viaVoice });
  } catch {
    turn = { ok: false, notes: [], felt: false, error: "network", undos: [], suggested: false };
  } finally {
    thinking.set(false); // always, or a failed call would lock the coach on "thinking"
  }
  const spoken = epoch === voiceEpoch;
  offerUndo(turn.undos); // the changes he asked to have made right away
  if (!turn.ok) {
    push("bot", FAILED[turn.error || ""] || "Something went wrong reaching the coach. Try again.");
    if (viaVoice && spoken) speak("Sorry, I couldn't reach the server. Try again.", false);
    return;
  }
  if (turn.reply) push("assistant", turn.reply);
  turn.notes.forEach((note) => push("act", note));
  store.save();
  if (turn.felt && day === today.get()) void refreshCoachCard(true);
  if (spoken && turn.reply && (viaVoice || store.db.settings.voiceReplies)) speak(turn.reply, viaVoice && conversation);
}

/* ---------- voice ---------- */
const DEVICE_PREF = ["Daniel", "Arthur", "Oliver", "Rocko", "Reed", "Aaron", "Fred", "Alex", "Tom"];
const SILENT_MP3 = "data:audio/mpeg;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA//tQxAADB8AhSmxhIIEVCSiJrDCQBTcu3UrAIwUdkRgQbFAZC1CQEwTJ9mjRvBA4UOLD8nKVOWfh+UlK3z/177OXrfOdKl7pyn3Xf//WreyTRUoAWgBgkOAGbZHBgG1OF6zM82DWbZaUmMBptgQhGjsyYqc9ae9XFz280948NMBWInljyzsNRFLPWdnZGWrddDsjK1unuSrVN9jJsK8KuQtQCtMBjCEtImISdNKJOopIpBFpNSMbIHCSRpRR5iakjTiyzLhchUUBwCgyKiweBv/7UsQbg8isVNoMPMjAAAA0gAAABEVFGmgqK////9bP/6XCykxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";
let player: HTMLAudioElement | null = null;
let primed = false, spoken = false, speaking = 0;

/* iOS only lets audio play after a tap has started it once */
export function unlockAudio() {
  player ||= Object.assign(new Audio(), { playsInline: true });
  if (!primed) { player.src = SILENT_MP3; void player.play().then(() => (primed = true), () => {}); }
  if (!spoken && "speechSynthesis" in window) {
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    speechSynthesis.speak(u);
    spoken = true;
  }
}

export const speakable = (t: string) => String(t || "")
  .replace(/https?:\/\/\S+/g, "").replace(/^Sources:[\s\S]*$/m, "").replace(/\[(.*?)\]\(.*?\)/g, "$1").replace(/[*_#`>|]/g, "")
  .replace(/\p{Extended_Pictographic}/gu, "").replace(/\s*[—–]\s*/g, ", ").replace(/\n{2,}/g, ". ").replace(/\n/g, ", ").replace(/\s{2,}/g, " ").trim();

function deviceVoice() {
  const voices = speechSynthesis.getVoices();
  const wanted = voices.find((v) => v.name === store.db.settings.voiceName);
  if (wanted) return wanted;
  const score = (v: SpeechSynthesisVoice) => {
    const i = DEVICE_PREF.findIndex((p) => v.name.startsWith(p));
    return (i >= 0 ? 100 - i * 5 : 0) + (/en[-_]GB/i.test(v.lang) ? 20 : /en[-_](US|AU)/i.test(v.lang) ? 10 : /^en/i.test(v.lang) ? 1 : -200) + (/premium|enhanced|natural/i.test(v.name) ? 40 : 0);
  };
  return voices.slice().sort((a, b) => score(b) - score(a))[0];
}

function finished(turn: number, thenListen: boolean) {
  if (turn !== speaking) return;
  mic.set("idle");
  if (thenListen && conversation) {
    window.clearTimeout(listenTimer);
    listenTimer = window.setTimeout(() => { if (conversation) listen(); }, 250);
  }
}

export function speakOnDevice(text: string, thenListen: boolean) {
  const t = speakable(text);
  if (!("speechSynthesis" in window) || !t) { if (thenListen) listen(); return; }
  stopSpeaking();
  const turn = ++speaking;
  mic.set("speaking");
  const parts = t.match(/[^.!?]+[.!?]*/g) || [t]; // long replies get cut off on iOS unless split
  const voice = deviceVoice();
  let i = 0;
  const next = () => {
    if (turn !== speaking) return;
    if (i >= parts.length) return finished(turn, thenListen);
    const u = new SpeechSynthesisUtterance(parts[i++].trim());
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.onend = next;
    u.onerror = next;
    speechSynthesis.speak(u);
  };
  next();
}

export function speak(text: string, thenListen: boolean) {
  const s = store.db.settings;
  if (s.voiceEngine !== "eleven" || !s.elevenVoiceId || !store.connected()) return speakOnDevice(text, thenListen);
  const t = speakable(text);
  if (!t) { if (thenListen) listen(); return; }
  stopSpeaking();
  const turn = ++speaking;
  mic.set("speaking");
  const fallback = () => { if (turn === speaking) speakOnDevice(text, thenListen); }; // quota, offline: the free voice
  void store.fetchRaw("/ai/tts", { method: "POST", body: JSON.stringify({ text: t, voiceId: s.elevenVoiceId }) })
    .then((r) => { if (!r.ok) throw new Error("tts " + r.status); return r.blob(); })
    .then((blob) => {
      if (turn !== speaking) return;
      player ||= new Audio();
      if (player.src.startsWith("blob:")) URL.revokeObjectURL(player.src);
      player.onended = () => finished(turn, thenListen);
      player.onerror = fallback;
      player.src = URL.createObjectURL(blob);
      return player.play();
    })
    .catch(fallback);
}

export function preview(url: string) {
  unlockAudio();
  stopSpeaking();
  player!.onended = null;
  player!.onerror = null;
  player!.src = url;
  void player!.play().catch(() => toast("Couldn't play the preview"));
}

function stopSpeaking() {
  speaking++;
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  player?.pause();
  if (mic.get() === "speaking") mic.set("idle");
}

/* Closing the coach: stop talking, stop listening, and cancel a listen that was about to restart. */
export function stopVoice() {
  conversation = false;
  voiceEpoch++;
  window.clearTimeout(listenTimer);
  stopSpeaking();
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  dictation?.abort();
  dictation = null;
  mic.set("idle");
}

function listen() {
  if (thinking.get()) return;
  dictation?.abort();
  dictation = dictate({
    silenceMs: 1600, // about this much quiet means he's done talking
    onText: (t) => draft.set(t),
    onBlocked: () => { conversation = false; toast("Mic blocked. Allow microphone access for this app in Settings."); },
    onEnd: () => {
      mic.set("idle");
      if (draft.get().trim() && conversation) void send(draft.get(), true);
      else conversation = false;
    },
  });
  if (dictation) mic.set("listening");
}

export function toggleConversation() {
  unlockAudio();
  if (conversation || mic.get() !== "idle") return stopVoice();
  if (!Recognition) return toast("Voice input isn't supported here. Use the mic on your keyboard.");
  conversation = true;
  listen();
}

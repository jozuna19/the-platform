/* The rest timer between sets. It runs off a wall-clock end time kept in storage, so it survives a locked
 * phone, a tab switch, and Safari being closed and reopened mid-rest: on boot it resumes with the seconds
 * that are actually left, and it clears itself once it has finished or been dismissed. */
import { atom, type Atom } from "../ui/atom";

export const REST_KEY = "platform.rest";
/* how long "Go" stays up after the countdown ends */
export const REST_DONE_MS = 4000;
export const REST_MIN_SEC = 5;

export interface RestState { left: number; total: number }
interface Saved { endAt: number; total: number }

export interface RestEnv {
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  now: () => number;
  setInterval: (fn: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  /* the countdown reached zero while the app was open */
  onDone?: () => void;
}

export interface RestTimer {
  state: Atom<RestState | null>;
  start(sec: number): void;
  adjust(delta: number): void;
  stop(): void;
  /* pick up a rest that was running when the page was closed; true when one was resumed */
  resume(): boolean;
  /* recompute from the clock (also runs on an interval while a rest is active) */
  tick(): void;
}

function read(env: RestEnv): Saved | null {
  try {
    const raw = env.storage.getItem(REST_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!Number.isFinite(j?.endAt) || !Number.isFinite(j?.total) || j.total <= 0) return null;
    return { endAt: j.endAt, total: j.total };
  } catch { return null; }
}

export function createRestTimer(env: RestEnv): RestTimer {
  const state = atom<RestState | null>(null);
  let endAt = 0, interval = 0, doneTimer = 0;

  const save = (total: number) => { try { env.storage.setItem(REST_KEY, JSON.stringify({ endAt, total })); } catch { /* storage full or private mode */ } };
  const forget = () => { try { env.storage.removeItem(REST_KEY); } catch { /* unavailable */ } };
  const secondsLeft = () => Math.max(0, Math.ceil((endAt - env.now()) / 1000));
  const halt = () => {
    env.clearInterval(interval);
    env.clearTimeout(doneTimer);
    interval = doneTimer = 0;
  };

  function run(total: number) {
    halt();
    state.set({ left: secondsLeft(), total });
    interval = env.setInterval(tick, 250);
  }

  function tick() {
    const cur = state.get();
    if (!cur || cur.left === 0) return;
    const left = secondsLeft();
    if (left === cur.left) return;
    state.set({ ...cur, left });
    if (left > 0) return;
    env.clearInterval(interval);
    interval = 0;
    forget(); // a reload after this point starts clean
    env.onDone?.();
    doneTimer = env.setTimeout(() => { doneTimer = 0; if (state.get()?.left === 0) state.set(null); }, REST_DONE_MS);
  }

  function start(sec: number) {
    const total = Math.max(1, Math.round(sec));
    endAt = env.now() + total * 1000;
    save(total);
    run(total);
  }

  function adjust(delta: number) {
    const cur = state.get();
    if (!cur) return;
    const left = Math.max(REST_MIN_SEC, cur.left + delta);
    if (cur.left === 0) return start(left);
    endAt = env.now() + left * 1000;
    const total = Math.max(cur.total, left);
    save(total);
    state.set({ left, total });
  }

  function stop() {
    halt();
    forget();
    state.set(null);
  }

  function resume() {
    const saved = read(env);
    if (!saved) { forget(); return false; }
    if (saved.endAt <= env.now()) { forget(); return false; } // finished while closed: nothing to show
    endAt = saved.endAt;
    run(saved.total);
    return true;
  }

  return { state, start, adjust, stop, resume, tick };
}

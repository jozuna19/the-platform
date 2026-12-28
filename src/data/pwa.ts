/* Service worker registration and the update hand-off. A new worker installs in the background and waits;
 * the update bar offers it, and it only takes over (and the page reloads) when John taps Update, so an
 * update never lands in the middle of a set. */
import { atom } from "../ui/atom";

/* a newer service worker is installed and waiting for the go-ahead */
export const swWaiting = atom(false);

export interface PwaEnv {
  sw: ServiceWorkerContainer | undefined;
  base: string;
  reload: () => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
}

export const RELOAD_FALLBACK_MS = 4000;

export function createPwa(env: PwaEnv) {
  let registration: ServiceWorkerRegistration | null = null;
  let wantReload = false, reloading = false;
  const reload = () => { if (reloading) return; reloading = true; env.reload(); };

  /* waiting only counts as an update when a worker already controls this page (not on first install) */
  const check = (reg: ServiceWorkerRegistration) => { if (reg.waiting && env.sw?.controller) swWaiting.set(true); };

  function watch(reg: ServiceWorkerRegistration) {
    registration = reg;
    check(reg);
    reg.addEventListener("updatefound", () => {
      const next = reg.installing;
      next?.addEventListener("statechange", () => { if (next.state === "installed") check(reg); });
    });
  }

  return {
    async register(): Promise<ServiceWorkerRegistration | null> {
      if (!env.sw) return null;
      env.sw.addEventListener("controllerchange", () => { if (wantReload) reload(); });
      try {
        const reg = await env.sw.register(env.base + "sw.js", { scope: env.base });
        watch(reg);
        return reg;
      } catch { return null; } // unsupported or blocked: the app works online as before
    },
    /* ask the browser to look for a new sw.js now (it otherwise checks on navigation) */
    async check() {
      try { await registration?.update(); } catch { /* offline */ }
      if (registration) check(registration);
    },
    /* take the waiting worker and reload into it; without one a plain reload picks up the new page */
    apply() {
      const waiting = registration?.waiting;
      if (!waiting || !env.sw?.controller) return reload();
      wantReload = true;
      waiting.postMessage({ type: "SKIP_WAITING" });
      env.setTimeout(reload, RELOAD_FALLBACK_MS); // in case controllerchange never fires
    },
  };
}

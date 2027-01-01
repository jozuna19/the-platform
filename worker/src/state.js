/**
 * The synced app document (GET/PUT /state), with a revision so two devices cannot silently overwrite
 * each other.
 *
 * Every successful PUT bumps the revision. GET returns it in the X-State-Rev header. A PUT that sends
 * X-State-Rev is applied only if that is still the current revision; otherwise the reply is 409 with the
 * current document and revision, so the app can merge and try again. A PUT without the header (an old
 * cached app) is treated as having read nothing: it is applied only while the cloud copy is still empty,
 * and otherwise gets the same 409, so it can never blindly replace newer data.
 *
 * The app also says which build it is, in X-App-Version. Builds before 62 have a fixed weekly split: they would put
 * the run plan back on their own days and drop lift days they don't know. Once John has edited the split or a lift
 * day, a PUT from such a build (or one that doesn't say) gets 426 and saves nothing. It keeps its data on the device
 * and syncs it after the update. Deploy this Worker before an app that sends the header (see SETUP.md).
 *
 * StateStore is a Durable Object: requests run one at a time and its storage is the source of truth.
 * On its very first request it copies whatever KV "state:john" holds into its own storage (as revision 1,
 * or 0 when KV is empty) and from then on never reads KV again, so a lagging or older KV copy can never
 * roll it back. KV stays a mirror in the same format. Without the binding, stateFallback() does the same
 * check against KV, one request at a time per isolate.
 */

export const STATE_KEY = "state:john";
export const REV_HEADER = "X-State-Rev";
export const APP_HEADER = "X-App-Version";
export const SPLIT_APP = 62; // the first build that reads the weekly split and the lift programs from the document
const WRITER = "state-store";
const CHUNK = 500000; // Durable Object storage caps a value at 2 MB

const isObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);

/* null when the client did not ask for a check, else the revision it last read */
export function wantedRev(request) {
  const h = request.headers.get(REV_HEADER);
  if (h == null || h.trim() === "") return null;
  const n = Number(h);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
}

function reply(body, status, rev) {
  const headers = { "Content-Type": "application/json" };
  if (rev != null) headers[REV_HEADER] = String(rev);
  return new Response(body, { status, headers });
}
const conflict = (text, rev) => reply('{"error":"conflict","rev":' + rev + ',"state":' + (text || "{}") + "}", 409, rev);

/* parses and checks a PUT body: the document must be a JSON object */
function readDoc(body) {
  let doc;
  try { doc = JSON.parse(body); } catch { return null; }
  return isObj(doc) ? doc : null;
}

const isEmpty = (text) => !text || text === "{}" || Object.keys(readDoc(text) || {}).length === 0;
/* true when this PUT was based on an older copy than the current one. No header means "read nothing",
 * which is only current while nothing has been saved. */
function stale(want, cur) {
  if (want === null) return cur.rev !== 0 || !isEmpty(cur.text);
  return want !== cur.rev;
}

/* Would this client damage the stored plan? Only an edited split day or lift day carries a ts; the defaults don't. */
function tooOld(request, cur) {
  if (Number(request.headers.get(APP_HEADER)) >= SPLIT_APP) return false;
  const doc = readDoc(cur.text) || {};
  return ["split", "programs"].some((f) => isObj(doc[f]) && Object.values(doc[f]).some((e) => isObj(e) && Number(e.ts) > 0));
}
const outdated = (rev) => reply(JSON.stringify({ error: "update the app: this version can't read the saved weekly split", minApp: SPLIT_APP }), 426, rev);

export class StateStore {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.queue = Promise.resolve();
  }

  fetch(request) {
    // storage and KV awaits would otherwise let a read slip between another request's check and write
    const run = this.queue.then(() => this.handle(request));
    this.queue = run.catch(() => {});
    return run;
  }

  async handle(request) {
    try {
      const cur = await this.load();
      if (request.method === "GET") return reply(cur.text || "{}", 200, cur.rev);
      if (request.method !== "PUT") return reply('{"error":"method"}', 405);
      const body = await request.text();
      if (!readDoc(body)) return reply('{"error":"the state must be a JSON object"}', 400, cur.rev);
      const want = wantedRev(request);
      if (Number.isNaN(want)) return reply('{"error":"bad ' + REV_HEADER + '"}', 400, cur.rev);
      if (tooOld(request, cur)) return outdated(cur.rev);
      if (stale(want, cur)) return conflict(cur.text, cur.rev);
      const rev = cur.rev + 1;
      await this.save(body, rev);
      return reply(JSON.stringify({ ok: true, rev, savedAt: new Date().toISOString() }), 200, rev);
    } catch (e) {
      return reply(JSON.stringify({ error: String((e && e.message) || e) }), 500);
    }
  }

  async load() {
    const meta = await this.ctx.storage.get("meta");
    if (!meta) return this.migrate();
    const keys = Array.from({ length: meta.chunks }, (_, i) => "c" + i);
    const parts = await this.ctx.storage.get(keys);
    return { text: keys.map((k) => parts.get(k) || "").join("") || "{}", rev: meta.rev };
  }

  /* First request only: whatever KV holds (the previous Worker's document, or nothing) becomes this
   * object's own copy right away, so every later read sees one revision history and KV is never consulted
   * again. A stored document starts at revision 1, so a client that read nothing cannot replace it. */
  async migrate() {
    const kv = await this.env.PLATFORM_STATE.getWithMetadata(STATE_KEY);
    const text = kv.value && readDoc(kv.value) ? kv.value : "{}";
    const mirrored = kv.metadata && kv.metadata.writer === WRITER && Number.isInteger(kv.metadata.rev) ? kv.metadata.rev : 0;
    const rev = text === "{}" ? mirrored : Math.max(1, mirrored);
    await this.store(text, rev);
    return { text, rev };
  }

  /* `migrated` marks that KV has been copied in; its presence is what stops load() reading KV again */
  async store(text, rev) {
    const entries = { meta: { chunks: Math.ceil(text.length / CHUNK) || 1, rev, migrated: true } };
    for (let i = 0; i * CHUNK < text.length; i++) entries["c" + i] = text.slice(i * CHUNK, (i + 1) * CHUNK);
    await this.ctx.storage.put(entries);
  }

  async save(text, rev) {
    await this.store(text, rev);
    // The mirror is a backup copy: storage above is the truth, so a failed mirror write is not an error.
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        return await this.env.PLATFORM_STATE.put(STATE_KEY, text, { metadata: { writer: WRITER, rev } });
      } catch (e) {
        if (attempt === 4) { console.error("state mirror write failed", e); return; }
        await new Promise((resolve) => setTimeout(resolve, 1100 * attempt)); // KV allows one write per second per key
      }
    }
  }
}

/* /state when no StateStore binding is deployed: the same contract, checked against KV metadata.
 * Requests for one namespace run one at a time, so two saves from the same revision can't both pass the
 * check before either writes. (Workers in other isolates are not covered; that is what StateStore is for.) */
const fallbackQueues = new WeakMap();
export function stateFallback(request, env) {
  const ns = env.PLATFORM_STATE;
  const run = (fallbackQueues.get(ns) || Promise.resolve()).then(() => fallbackOnce(request, ns));
  fallbackQueues.set(ns, run.catch(() => {}));
  return run;
}

/* /state, one writer at a time with a revision check */
export const stateRequest = (env, method, headers, body) => (env.STATE_STORE
  ? env.STATE_STORE.get(env.STATE_STORE.idFromName("john")).fetch("https://state-store/", { method, headers, body })
  : stateFallback(new Request("https://state-store/", { method, headers, body }), env));

async function fallbackOnce(request, ns) {
  const kv = ns.getWithMetadata
    ? await ns.getWithMetadata(STATE_KEY)
    : { value: await ns.get(STATE_KEY), metadata: null };
  const cur = { text: kv.value || "{}", rev: (kv.metadata && kv.metadata.rev) || 0 };
  if (request.method === "GET") return reply(cur.text, 200, cur.rev);
  const body = await request.text();
  if (!readDoc(body)) return reply('{"error":"the state must be a JSON object"}', 400, cur.rev);
  const want = wantedRev(request);
  if (Number.isNaN(want)) return reply('{"error":"bad ' + REV_HEADER + '"}', 400, cur.rev);
  if (tooOld(request, cur)) return outdated(cur.rev);
  if (stale(want, cur)) return conflict(cur.text, cur.rev);
  const rev = cur.rev + 1;
  await ns.put(STATE_KEY, body, { metadata: { writer: "kv", rev } });
  return reply(JSON.stringify({ ok: true, rev, savedAt: new Date().toISOString() }), 200, rev);
}

// PR 2: WebGL context-loss recovery, the matte physique, view presets, recovering colour, and the back mesh.
import { describe, expect, test, vi } from "vitest";
import { MUSCLES } from "../src/domain/muscles";
import { BOUNDS, field, PRIMS } from "../src/three/anatomy";
import { DEFAULT_ANGLE, facingFor, facingForMuscle, PHYSIQUE, TONES, VIEW_ANGLES } from "../src/three/BodyScene";
import { guardContext } from "../src/three/glContext";
import { buildBody } from "../src/three/surfaceNets";

const lost = () => new Event("webglcontextlost", { cancelable: true });
const restored = () => new Event("webglcontextrestored");

describe("WebGL context guard", () => {
  test("cancels the default on loss, which is what lets the browser restore the context", () => {
    const canvas = new EventTarget();
    guardContext(canvas);
    const e = lost();
    canvas.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });

  test("reports lost and restored, and runs the scene's hooks in order", () => {
    const canvas = new EventTarget(), calls: string[] = [];
    const guard = guardContext(canvas, { lost: () => calls.push("stop"), restored: () => calls.push("rebuild") });
    const seen: string[] = [];
    guard.subscribe((s) => seen.push(s));
    expect(guard.status).toBe("ok");
    canvas.dispatchEvent(lost());
    expect(guard.status).toBe("lost");
    canvas.dispatchEvent(restored());
    expect(guard.status).toBe("ok");
    expect(calls).toEqual(["stop", "rebuild"]);
    expect(seen).toEqual(["lost", "ok"]);
  });

  test("survives repeated losses and only notifies on real changes", () => {
    const canvas = new EventTarget();
    const guard = guardContext(canvas);
    const fn = vi.fn();
    guard.subscribe(fn);
    canvas.dispatchEvent(lost());
    canvas.dispatchEvent(lost());
    canvas.dispatchEvent(restored());
    canvas.dispatchEvent(lost());
    canvas.dispatchEvent(restored());
    expect(fn.mock.calls.map((c) => c[0])).toEqual(["lost", "ok", "lost", "ok"]);
  });

  test("resumes only after the status is back to ok, so a scene's guarded render() and start() actually run", () => {
    const canvas = new EventTarget(), calls: string[] = [];
    const guard: ReturnType<typeof guardContext> = guardContext(canvas, {
      restored: () => calls.push("rebuild while " + guard.status),
      resumed: () => calls.push("resume while " + guard.status),
    });
    guard.subscribe((s) => calls.push("notify " + s));
    canvas.dispatchEvent(lost());
    canvas.dispatchEvent(restored());
    expect(calls).toEqual(["notify lost", "rebuild while lost", "notify ok", "resume while ok"]);
  });

  test("a failed rebuild never resumes; a throwing resume still leaves the context marked ok", () => {
    const canvas = new EventTarget();
    const resumed = vi.fn();
    const failed = guardContext(canvas, { restored: () => { throw new Error("oom"); }, resumed });
    canvas.dispatchEvent(lost());
    canvas.dispatchEvent(restored());
    expect(resumed).not.toHaveBeenCalled();
    failed.dispose();
    const other = new EventTarget();
    const guard = guardContext(other, { resumed: () => { throw new Error("draw failed"); } });
    other.dispatchEvent(lost());
    expect(() => other.dispatchEvent(restored())).not.toThrow();
    expect(guard.status).toBe("ok");
  });

  test("a failed rebuild stays in the fallback instead of showing a broken canvas", () => {
    const canvas = new EventTarget();
    const guard = guardContext(canvas, { restored: () => { throw new Error("out of memory"); } });
    canvas.dispatchEvent(lost());
    canvas.dispatchEvent(restored());
    expect(guard.status).toBe("lost");
  });

  test("still reports the loss when the stop hook throws, and one bad listener doesn't starve the rest", () => {
    const canvas = new EventTarget();
    const guard = guardContext(canvas, { lost: () => { throw new Error("boom"); } });
    const good = vi.fn();
    guard.subscribe(() => { throw new Error("bad listener"); });
    guard.subscribe(good);
    expect(() => canvas.dispatchEvent(lost())).not.toThrow();
    expect(guard.status).toBe("lost");
    expect(good).toHaveBeenCalledWith("lost");
  });

  test("unsubscribe and dispose remove every listener", () => {
    const canvas = new EventTarget();
    const add = vi.spyOn(canvas, "addEventListener"), remove = vi.spyOn(canvas, "removeEventListener");
    const hooks = { lost: vi.fn(), restored: vi.fn() };
    const guard = guardContext(canvas, hooks);
    const fn = vi.fn();
    const off = guard.subscribe(fn);
    off();
    canvas.dispatchEvent(lost());
    expect(fn).not.toHaveBeenCalled();
    guard.dispose();
    guard.dispose(); // idempotent
    expect(remove.mock.calls.map((c) => c[0]).sort()).toEqual(add.mock.calls.map((c) => c[0]).sort());
    expect(remove.mock.calls[0][1]).toBe(add.mock.calls[0][1]);
    canvas.dispatchEvent(restored());
    expect(hooks.restored).not.toHaveBeenCalled();
  });
});

describe("matte obsidian physique", () => {
  test("is matte, not glossy plastic", () => {
    expect(PHYSIQUE.metalness).toBeLessThanOrEqual(0.1);
    expect(PHYSIQUE.roughness).toBeGreaterThanOrEqual(0.75);
    expect(PHYSIQUE.envMapIntensity).toBeLessThan(0.5);
  });
  test("recovering has its own hue in both themes, far from trained, secondary and selected", () => {
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const dist = (a: string, b: string) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]));
    for (const tone of Object.values(TONES)) {
      for (const other of [tone.primary, tone.secondary, tone.selected]) expect(dist(tone.recovering, other)).toBeGreaterThan(90);
    }
  });
});

describe("view presets and facing", () => {
  test("Front, Back and Side are a quarter turn apart", () => {
    expect(VIEW_ANGLES.front).toBe(0);
    expect(VIEW_ANGLES.back).toBeCloseTo(Math.PI);
    expect(VIEW_ANGLES.side).toBeCloseTo(Math.PI / 2);
  });
  test("the resting angle faces the front", () => {
    expect(Math.abs(DEFAULT_ANGLE)).toBeLessThan(0.5);
  });
  test("a lower-body day is back-dominant, which is why the first view no longer follows facingFor", () => {
    // the Monday Lower muscles turned the figure round on load; mount() now always opens on the front
    expect(facingFor(["quads", "glutes", "hamstrings", "calves"])).toBeCloseTo(Math.PI - DEFAULT_ANGLE);
    expect(facingFor(["quads", "glutes"])).toBe(DEFAULT_ANGLE);
    expect(facingFor([])).toBe(DEFAULT_ANGLE);
    expect(facingForMuscle("lats")).toBeCloseTo(Math.PI - DEFAULT_ANGLE);
    expect(facingForMuscle("upperChest")).toBe(DEFAULT_ANGLE);
  });
});

describe("anatomy mesh", () => {
  const mesh = buildBody();
  const n = mesh.position.length / 3;
  const lats = MUSCLES.indexOf("lats") + 1;

  test("is a closed, finite surface", () => {
    expect(n).toBeGreaterThan(20000);
    for (let i = 0; i < mesh.position.length; i++) expect(Number.isFinite(mesh.position[i])).toBe(true);
    for (const v of mesh.index) expect(v).toBeLessThan(n);
  });

  test("the centre of the back is covered by the back muscles (no dark hole between shoulder blades and lumbar)", () => {
    /* the back-most surface point in each small cell across the mid and lower back */
    const holes: string[] = [];
    for (let y = 1.14; y <= 1.44; y += 0.02) {
      for (let x = -0.05; x <= 0.0501; x += 0.01) {
        let best = -1, bz = Infinity;
        for (let v = 0; v < n; v++) {
          const px = mesh.position[v * 3], py = mesh.position[v * 3 + 1], pz = mesh.position[v * 3 + 2];
          if (Math.abs(px - x) < 0.005 && Math.abs(py - y) < 0.01 && pz < bz) { bz = pz; best = v; }
        }
        if (best < 0) { holes.push(`no surface at ${x.toFixed(2)},${y.toFixed(2)}`); continue; }
        if (mesh.muscle[best] !== lats) holes.push(`unlabelled at ${x.toFixed(2)},${y.toFixed(2)}`);
        else if (mesh.edge[best] > 0.6) holes.push(`dark seam at ${x.toFixed(2)},${y.toFixed(2)}`);
      }
    }
    expect(holes).toEqual([]);
  });

  /* depth of the back surface (most negative z) at x, y */
  const backZ = (list: typeof PRIMS, x: number, y: number) => {
    for (let z = BOUNDS.min[2]; z < 0; z += 0.0005) if (field(list, x, y, z) < 0) return z;
    return 0;
  };
  const mid = PRIMS.find((p) => p.m === lats && p.c[0] === 0 && !p.b)!;
  const without = PRIMS.filter((p) => p !== mid);

  test("the spine is no longer a recessed pit between the shoulder blades and the lumbar strips", () => {
    expect(mid).toBeTruthy();
    const pit = (list: typeof PRIMS, y: number) => backZ(list, 0, y) - Math.min(backZ(list, 0.05, y), backZ(list, -0.05, y));
    const before = [1.18, 1.2].map((y) => pit(without, y));
    expect(Math.max(...before)).toBeGreaterThan(0.006); // the old shape: a pit several millimetres deep
    for (let y = 1.14; y <= 1.3; y += 0.02) expect(pit(PRIMS, y)).toBeLessThan(0.004);
  });

  test("the mid-back piece only touches the mid back: shoulders, waist and front are unchanged", () => {
    for (const y of [1.0, 1.08, 1.5]) for (const x of [0, 0.04, 0.08]) expect(backZ(PRIMS, x, y)).toBe(backZ(without, x, y));
    const frontZ = (list: typeof PRIMS, y: number) => { for (let z = BOUNDS.max[2]; z > 0; z -= 0.0005) if (field(list, 0, y, z) < 0) return z; return 0; };
    for (const y of [1.15, 1.25, 1.35]) expect(frontZ(PRIMS, y)).toBe(frontZ(without, y));
  });
});

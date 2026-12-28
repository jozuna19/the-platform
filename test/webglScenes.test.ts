// @vitest-environment happy-dom
// PR 2 review fix: after a WebGL context is restored, both scenes must draw a frame and restart their loop.
// The real scenes run here against a stand-in renderer (happy-dom has no WebGL), so the test exercises the
// scenes' own render()/start() guards rather than only the guard's notifications.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const renderers: { render: ReturnType<typeof vi.fn>; domElement: HTMLCanvasElement }[] = [];

vi.mock("three", async (importOriginal) => {
  const three = await importOriginal<typeof import("three")>();
  class FakeRenderer {
    domElement = document.createElement("canvas");
    toneMapping = 0;
    toneMappingExposure = 1;
    render = vi.fn();
    setPixelRatio = vi.fn();
    setSize = vi.fn();
    dispose = vi.fn();
    constructor() { renderers.push(this); }
  }
  class FakePMREM {
    fromScene() { return { texture: new three.Texture() }; }
    dispose() {}
  }
  return { ...three, WebGLRenderer: FakeRenderer, PMREMGenerator: FakePMREM };
});

/* a hand-cranked animation clock */
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
const runFrames = (n = 1) => {
  for (let i = 0; i < n; i++) {
    const due = [...frames.entries()];
    frames = new Map();
    due.forEach(([, cb]) => cb(performance.now()));
  }
};

beforeEach(() => {
  renderers.length = 0;
  frames = new Map();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { const id = nextFrame++; frames.set(id, cb); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => void frames.delete(id));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("Worker", class { onmessage = null; onerror = null; terminate() {} }); // the mesh never arrives; not needed here
  const ctx = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {}, fillStyle: "" };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const lose = (canvas: HTMLCanvasElement) => canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
const restore = (canvas: HTMLCanvasElement) => canvas.dispatchEvent(new Event("webglcontextrestored"));

describe.each([
  ["OrbitScene", async () => { const { OrbitScene } = await import("../src/three/OrbitScene"); const s = new OrbitScene(); s.mount(document.createElement("div")); return s; }],
  ["BodyScene", async () => { const { BodyScene } = await import("../src/three/BodyScene"); const s = new BodyScene(); s.mount(document.createElement("div"), { onPick() {} }); return s; }],
])("%s after a lost GPU context", (_name, make) => {
  test("stops drawing while lost, then draws a frame and restarts its loop as soon as the context is back", async () => {
    const scene = await make();
    const gl = renderers[0];
    runFrames();
    expect(gl.render).toHaveBeenCalled(); // mounted and drawing
    lose(scene.canvas);
    expect(scene.status).toBe("lost");
    gl.render.mockClear();
    runFrames(3);
    expect(gl.render).not.toHaveBeenCalled(); // loop stopped, nothing drawn into a dead context

    restore(scene.canvas);
    expect(scene.status).toBe("ok");
    expect(gl.render).toHaveBeenCalledTimes(1); // the fallback disappears onto a drawn canvas, not a blank one
    runFrames();
    expect(gl.render).toHaveBeenCalledTimes(2); // and the animation loop is running again
    scene.dispose();
  });

  test("recovers the same way after repeated losses", async () => {
    const scene = await make();
    const gl = renderers[0];
    for (let i = 0; i < 3; i++) {
      lose(scene.canvas);
      gl.render.mockClear();
      restore(scene.canvas);
      expect(gl.render).toHaveBeenCalledTimes(1);
      runFrames();
      expect(gl.render).toHaveBeenCalledTimes(2);
    }
    scene.dispose();
  });

  test("a restore after dispose does nothing", async () => {
    const scene = await make();
    const gl = renderers[0];
    lose(scene.canvas);
    scene.dispose();
    gl.render.mockClear();
    restore(scene.canvas);
    runFrames(3);
    expect(gl.render).not.toHaveBeenCalled();
  });
});

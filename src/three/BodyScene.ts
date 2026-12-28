/* The rotatable muscle model. One renderer for the life of the app; views borrow its canvas. */
import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, CanvasTexture, Color, DirectionalLight, Group, HemisphereLight,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Raycaster, Scene,
  Vector2, Vector4, WebGLRenderer, type Texture,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import gsap from "gsap";
import { MUSCLES, type Muscle } from "../domain/muscles";
import { guardContext, type GlGuard, type GlStatus } from "./glContext";
import type { MeshData } from "./surfaceNets";

export interface Highlight { primary: Muscle[]; secondary: Muscle[]; recovering?: Muscle[]; selected?: Muscle | null }

/* Matte obsidian: almost no metal, high roughness, a faint environment, so the form reads from the key
 * light and a soft rim instead of plastic-looking reflections. */
export const PHYSIQUE = {
  metalness: 0.04,
  roughness: 0.86,
  envMapIntensity: 0.32,
  rim: 0.32,
  dark: { body: "#1c2029", rimColor: "#35587c" },
  light: { body: "#474f5e", rimColor: "#8fb3d9" },
} as const;

/* Highlight colours. Recovering has its own hue (violet), well apart from trained (ember), secondary (cyan)
 * and the selected-muscle ice, in both themes. Kept in step with --ember/--cyan/--recover in styles.css. */
export const TONES = {
  dark: { primary: "#FF5A2C", secondary: "#38BDF8", recovering: "#A78BFA", selected: "#DCEBFF" },
  light: { primary: "#E8461A", secondary: "#0EA5E9", recovering: "#8B5CF6", selected: "#DCEBFF" },
} as const;

/* camera presets, as the figure's turn about its vertical axis (it faces the camera at 0) */
export type ViewPreset = "front" | "back" | "side";
export const VIEW_ANGLES: Record<ViewPreset, number> = { front: 0, back: Math.PI, side: Math.PI / 2 };
/* the resting angle: front, turned a touch so the form has depth */
export const DEFAULT_ANGLE = 0.3;

const BACK_SIDE: Muscle[] = ["lats", "triceps", "hamstrings", "glutes", "calves"];
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/* where the figure turns to show a set of muscles: the back when most of them are on the back */
export function facingFor(primary: Muscle[]): number {
  const back = primary.filter((m) => BACK_SIDE.includes(m)).length;
  return primary.length && back > primary.length / 2 ? Math.PI - DEFAULT_ANGLE : DEFAULT_ANGLE;
}
export const facingForMuscle = (m: Muscle) => (BACK_SIDE.includes(m) ? Math.PI - DEFAULT_ANGLE : DEFAULT_ANGLE);

let meshData: Promise<MeshData> | null = null;
function loadMesh() {
  meshData ||= new Promise<MeshData>((resolve, reject) => {
    const worker = new Worker(new URL("./anatomy.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => { resolve(e.data); worker.terminate(); };
    worker.onerror = (e) => { meshData = null; reject(e); worker.terminate(); };
  });
  return meshData;
}

function shadowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, "rgba(0,0,0,.5)");
  grad.addColorStop(0.45, "rgba(0,0,0,.2)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new CanvasTexture(c);
}

const PULSE_MS = 5000;

export interface MountOptions {
  onPick: (m: Muscle | null) => void;
  /* the user turned the figure by hand, so no preset is showing any more */
  onTurn?: () => void;
}

export class BodyScene {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(30, 1, 0.1, 20);
  private turn = new Group();
  private mesh: Mesh | null = null;
  private floor: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private envMap: Texture | null = null;
  private material = new MeshStandardMaterial({
    color: PHYSIQUE.dark.body, metalness: PHYSIQUE.metalness, roughness: PHYSIQUE.roughness, envMapIntensity: PHYSIQUE.envMapIntensity,
  });
  private glow = Array.from({ length: MUSCLES.length + 1 }, () => new Vector4());
  private want = Array.from({ length: MUSCLES.length + 1 }, () => new Vector4());
  private uniforms = { uGlow: { value: this.glow }, uPulse: { value: 0 }, uRim: { value: new Color(PHYSIQUE.dark.rimColor) } };
  private frame = 0;
  private pulseUntil = 0;
  private visible = false;
  private velocity = 0;
  private drag: { id: number; x: number; y: number; moved: number } | null = null;
  private observers: { disconnect(): void }[] = [];
  private options: MountOptions | null = null;
  private light = false;
  private last: Highlight | null = null;
  private facing: string | null = null;
  private userTurned = false;
  private guard: GlGuard;
  private disposed = false;
  ready: Promise<void>;

  constructor() {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.canvas = this.renderer.domElement;
    this.canvas.className = "body-canvas";
    this.canvas.setAttribute("aria-label", "3D muscle model. Drag to rotate, tap a muscle for details.");
    this.canvas.setAttribute("role", "img");
    this.buildEnvironment();

    /* soft key from the front-left, a cool and a warm rim behind: shape without gloss */
    const key = new DirectionalLight("#ffffff", 1.45);
    key.position.set(-1.6, 2.4, 2.2);
    const fill = new DirectionalLight("#c9d8ff", 0.35);
    fill.position.set(1.8, 0.6, 2.4);
    const rimCool = new DirectionalLight("#38BDF8", 1.7);
    rimCool.position.set(2.4, 1.6, -2);
    const rimWarm = new DirectionalLight("#ff8a5c", 0.8);
    rimWarm.position.set(-2.4, 0.8, -1.8);
    this.scene.add(new HemisphereLight("#cfe0ff", "#0a0c12", 0.55), key, fill, rimCool, rimWarm, this.turn);

    this.floor = new Mesh(new PlaneGeometry(1.1, 0.7), new MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.008;
    this.turn.add(this.floor);
    this.camera.position.set(0, 1.08, 3.7);
    this.camera.lookAt(0, 0.9, 0);
    this.turn.rotation.y = DEFAULT_ANGLE;

    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = "attribute float muscle;\nattribute float edge;\nuniform vec4 uGlow[11];\nvarying vec4 vGlow;\nvarying float vEdge;\nvarying float vBody;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vGlow = uGlow[int(muscle + 0.5)];\n  vEdge = edge;\n  vBody = step(0.5, muscle);");
      shader.fragmentShader = "uniform float uPulse;\nuniform vec3 uRim;\nvarying vec4 vGlow;\nvarying float vEdge;\nvarying float vBody;\n" +
        shader.fragmentShader
          .replace("#include <color_fragment>", "#include <color_fragment>\n  diffuseColor.rgb *= 1.0 + 0.2 * vBody - 0.4 * vEdge;\n  diffuseColor.rgb = mix(diffuseColor.rgb, vGlow.rgb * 0.36, vGlow.a * (1.0 - 0.5 * vEdge));")
          .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n  totalEmissiveRadiance += vGlow.rgb * vGlow.a * (0.2 + 0.12 * uPulse) * (1.0 - 0.7 * vEdge);")
          .replace("#include <opaque_fragment>", `float fres = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);\n  outgoingLight += uRim * fres * ${PHYSIQUE.rim.toFixed(2)};\n  #include <opaque_fragment>`);
    };

    this.canvas.addEventListener("pointerdown", this.onDown);
    this.canvas.addEventListener("pointermove", this.onMove);
    this.canvas.addEventListener("pointerup", this.onUp);
    this.canvas.addEventListener("pointercancel", this.onCancel);
    document.addEventListener("visibilitychange", this.onVisibility);
    this.guard = guardContext(this.canvas, {
      lost: () => { this.stop(); this.drag = null; this.velocity = 0; gsap.killTweensOf(this.turn.rotation); },
      /* three.js re-creates its GL state itself; the environment map lived only on the GPU, so rebuild it */
      restored: () => { this.buildEnvironment(); this.floor.material.map!.needsUpdate = true; },
      /* runs once the status is "ok" again, so the first frame and the loop are not refused */
      resumed: () => { this.render(); this.start(); },
    });

    this.ready = loadMesh().then((data) => {
      if (this.disposed) return;
      const geometry = new BufferGeometry();
      geometry.setAttribute("position", new BufferAttribute(data.position, 3));
      geometry.setAttribute("normal", new BufferAttribute(data.normal, 3));
      geometry.setAttribute("muscle", new BufferAttribute(data.muscle, 1));
      geometry.setAttribute("edge", new BufferAttribute(data.edge, 1));
      geometry.setIndex(new BufferAttribute(data.index, 1));
      this.mesh = new Mesh(geometry, this.material);
      this.turn.add(this.mesh);
      this.start();
    });
  }

  get status(): GlStatus { return this.guard.status; }
  onStatus(fn: (s: GlStatus) => void) { return this.guard.subscribe(fn); }

  private buildEnvironment() {
    const pmrem = new PMREMGenerator(this.renderer);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.envMap?.dispose();
    this.envMap = this.scene.environment = env;
  }

  setTheme(light: boolean) {
    this.light = light;
    const look = light ? PHYSIQUE.light : PHYSIQUE.dark;
    this.material.color.set(look.body);
    this.uniforms.uRim.value.set(look.rimColor);
    if (this.last) this.paint(this.last);
    this.start();
  }

  mount(host: HTMLElement, options: MountOptions) {
    this.options = options;
    /* every view opens on the front, whatever it shows; presets and dragging take it from there */
    this.facing = null;
    this.userTurned = false;
    gsap.killTweensOf(this.turn.rotation);
    this.velocity = 0;
    this.turn.rotation.y = DEFAULT_ANGLE;
    host.appendChild(this.canvas);
    const resize = () => {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      /* keep the whole figure in frame on narrow and short containers */
      this.camera.fov = 30 * Math.max(1, 0.62 / (w / h));
      this.camera.updateProjectionMatrix();
      this.render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    const io = new IntersectionObserver(([entry]) => { this.visible = entry.isIntersecting; this.visible ? this.start() : this.stop(); });
    io.observe(host);
    this.observers = [ro, io];
    this.visible = true;
    resize();
    this.start();
  }

  unmount() {
    this.observers.forEach((o) => o.disconnect());
    this.observers = [];
    this.options = null;
    this.drag = null;
    gsap.killTweensOf(this.turn.rotation);
    this.stop();
    this.canvas.remove();
  }

  highlight(h: Highlight) {
    this.last = h;
    this.paint(h);
    if (reduced()) this.glow.forEach((v, i) => v.copy(this.want[i]));
    this.pulseUntil = performance.now() + PULSE_MS;
    const facing = h.primary.join();
    /* the first highlight after mounting keeps the front view; later changes turn to the worked side
     * unless the user has turned the figure themselves */
    if (this.facing === null) this.facing = facing;
    else if (facing !== this.facing && h.primary.length) {
      this.facing = facing;
      if (!this.userTurned) this.face(facingFor(h.primary));
    }
    this.start();
  }

  private paint({ primary, secondary, recovering = [], selected }: Highlight) {
    const tone = this.light ? TONES.light : TONES.dark;
    const color = (hex: string) => new Color(hex);
    this.want.forEach((v) => v.set(0, 0, 0, 0));
    const set = (m: Muscle, c: Color, a: number) => this.want[MUSCLES.indexOf(m) + 1].set(c.r, c.g, c.b, a);
    recovering.forEach((m) => set(m, color(tone.recovering), 0.6));
    secondary.forEach((m) => set(m, color(tone.secondary), 0.75));
    primary.forEach((m) => set(m, color(tone.primary), 1));
    if (selected) {
      const v = this.want[MUSCLES.indexOf(selected) + 1];
      if (v.w) v.w = 1.25;
      else set(selected, color(tone.selected), 0.7);
    }
  }

  /* turn the figure to show a muscle that was chosen from a list */
  show(muscle: Muscle) {
    this.userTurned = true;
    this.face(facingForMuscle(muscle));
  }

  /* Front / Back / Side */
  view(preset: ViewPreset) {
    this.userTurned = true;
    this.face(VIEW_ANGLES[preset]);
  }

  private face(angle: number) {
    const current = this.turn.rotation.y;
    const target = current + Math.atan2(Math.sin(angle - current), Math.cos(angle - current)); // shortest way round
    this.velocity = 0;
    gsap.killTweensOf(this.turn.rotation);
    if (reduced()) { this.turn.rotation.y = target; this.render(); return; }
    gsap.to(this.turn.rotation, { y: target, duration: 0.9, ease: "power3.inOut", onUpdate: () => this.start() });
  }

  private onVisibility = () => (document.hidden ? this.stop() : this.start());

  private onDown = (e: PointerEvent) => {
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
    this.velocity = 0;
    gsap.killTweensOf(this.turn.rotation);
    this.canvas.setPointerCapture(e.pointerId);
    this.start();
  };
  private onMove = (e: PointerEvent) => {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    d.moved += Math.abs(dx) + Math.abs(e.clientY - d.y);
    d.x = e.clientX;
    d.y = e.clientY;
    this.velocity = dx * 0.011;
    this.turn.rotation.y += this.velocity;
    if (d.moved > 6) { this.userTurned = true; this.options?.onTurn?.(); }
    this.start();
  };
  private onUp = (e: PointerEvent) => {
    const d = this.drag;
    this.drag = null;
    if (!d || d.moved > 6 || !this.mesh) return;
    const box = this.canvas.getBoundingClientRect();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(((e.clientX - box.left) / box.width) * 2 - 1, -((e.clientY - box.top) / box.height) * 2 + 1), this.camera);
    const hit = ray.intersectObject(this.mesh)[0];
    const id = hit?.face ? Math.round(this.mesh.geometry.getAttribute("muscle").getX(hit.face.a)) : 0;
    this.velocity = 0;
    this.options?.onPick(id ? MUSCLES[id - 1] : null);
  };
  private onCancel = () => { this.drag = null; }; // the page took over to scroll

  private render() {
    if (this.guard.status === "lost" || this.disposed) return;
    this.renderer.render(this.scene, this.camera);
  }
  private tick = (t: number) => {
    this.frame = 0;
    if (!this.drag && Math.abs(this.velocity) > 0.0004) {
      this.turn.rotation.y += this.velocity;
      this.velocity *= 0.94;
    }
    let lit = false;
    this.glow.forEach((v, i) => { v.lerp(this.want[i], 0.12); lit ||= v.w > 0.01; });
    /* breathes for a few seconds after a change, then rests to spare the battery */
    const breath = reduced() ? 0 : Math.max(0, Math.min(1, (this.pulseUntil - t) / 1500));
    this.uniforms.uPulse.value = Math.sin(t / 620) * breath;
    this.render();
    const settling = this.drag || Math.abs(this.velocity) > 0.0004 || gsap.isTweening(this.turn.rotation) || this.glow.some((v, i) => Math.abs(v.w - this.want[i].w) > 0.005);
    if (settling || (lit && breath > 0)) this.start(); // nothing moving: stop drawing
  };
  private start() {
    if (!this.frame && this.visible && !document.hidden && this.guard.status === "ok" && !this.disposed) this.frame = requestAnimationFrame(this.tick);
  }
  private stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /* releases the GPU and every listener; the next bodyScene() call builds a fresh one */
  dispose() {
    if (this.disposed) return;
    this.unmount();
    this.disposed = true;
    this.canvas.removeEventListener("pointerdown", this.onDown);
    this.canvas.removeEventListener("pointermove", this.onMove);
    this.canvas.removeEventListener("pointerup", this.onUp);
    this.canvas.removeEventListener("pointercancel", this.onCancel);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.guard.dispose();
    this.mesh?.geometry.dispose();
    this.floor.geometry.dispose();
    this.floor.material.map?.dispose();
    this.floor.material.dispose();
    this.material.dispose();
    this.envMap?.dispose();
    this.renderer.dispose();
    if (shared === this) shared = null;
  }
}

let shared: BodyScene | null = null;
/* null when the device has no WebGL */
export function bodyScene(): BodyScene | null {
  try { return (shared ||= new BodyScene()); } catch { return null; }
}

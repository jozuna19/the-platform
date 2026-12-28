/* The rotatable muscle model. One renderer for the life of the app; views borrow its canvas. */
import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, CanvasTexture, Color, DirectionalLight, Group, HemisphereLight,
  Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Raycaster, Scene,
  Vector2, Vector4, WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import gsap from "gsap";
import { MUSCLES, type Muscle } from "../domain/muscles";
import type { MeshData } from "./surfaceNets";

export interface Highlight { primary: Muscle[]; secondary: Muscle[]; recovering?: Muscle[]; selected?: Muscle | null }

const EMBER = new Color("#FF5A2C"), CYAN = new Color("#38BDF8"), ICE = new Color("#DCEBFF");
const BACK_SIDE: Muscle[] = ["lats", "triceps", "hamstrings", "glutes", "calves"];
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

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
  grad.addColorStop(0, "rgba(0,0,0,.55)");
  grad.addColorStop(0.45, "rgba(0,0,0,.22)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new CanvasTexture(c);
}

const PULSE_MS = 5000;

export class BodyScene {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(30, 1, 0.1, 20);
  private turn = new Group();
  private mesh: Mesh | null = null;
  private material = new MeshStandardMaterial({ color: "#2b303b", metalness: 0.35, roughness: 0.5, envMapIntensity: 0.75 });
  private glow = Array.from({ length: MUSCLES.length + 1 }, () => new Vector4());
  private want = Array.from({ length: MUSCLES.length + 1 }, () => new Vector4());
  private uniforms = { uGlow: { value: this.glow }, uPulse: { value: 0 }, uRim: { value: new Color("#3b6f9e") } };
  private frame = 0;
  private pulseUntil = 0;
  private visible = false;
  private velocity = 0;
  private drag: { id: number; x: number; y: number; moved: number } | null = null;
  private observers: { disconnect(): void }[] = [];
  private pick: ((m: Muscle | null) => void) | null = null;
  private facing = "";
  ready: Promise<void>;

  constructor() {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.canvas = this.renderer.domElement;
    this.canvas.className = "body-canvas";
    this.canvas.setAttribute("aria-label", "3D muscle model. Drag to rotate, tap a muscle for details.");
    this.canvas.setAttribute("role", "img");

    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const key = new DirectionalLight("#ffffff", 1.6);
    key.position.set(-1.6, 2.4, 2.2);
    const rimCool = new DirectionalLight("#38BDF8", 2.4);
    rimCool.position.set(2.4, 1.6, -2);
    const rimWarm = new DirectionalLight("#ff8a5c", 1.1);
    rimWarm.position.set(-2.4, 0.8, -1.8);
    this.scene.add(new HemisphereLight("#cfe0ff", "#0a0c12", 0.45), key, rimCool, rimWarm, this.turn);

    const floor = new Mesh(new PlaneGeometry(1.1, 0.7), new MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.008;
    this.turn.add(floor);
    this.camera.position.set(0, 1.08, 3.7);
    this.camera.lookAt(0, 0.9, 0);
    this.turn.rotation.y = 0.35;

    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = "attribute float muscle;\nattribute float edge;\nuniform vec4 uGlow[11];\nvarying vec4 vGlow;\nvarying float vEdge;\nvarying float vBody;\n" +
        shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vGlow = uGlow[int(muscle + 0.5)];\n  vEdge = edge;\n  vBody = step(0.5, muscle);");
      shader.fragmentShader = "uniform float uPulse;\nuniform vec3 uRim;\nvarying vec4 vGlow;\nvarying float vEdge;\nvarying float vBody;\n" +
        shader.fragmentShader
          .replace("#include <color_fragment>", "#include <color_fragment>\n  diffuseColor.rgb *= 1.0 + 0.22 * vBody - 0.55 * vEdge;\n  diffuseColor.rgb = mix(diffuseColor.rgb, vGlow.rgb * 0.34, vGlow.a * (1.0 - 0.6 * vEdge));")
          .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n  totalEmissiveRadiance += vGlow.rgb * vGlow.a * (0.2 + 0.12 * uPulse) * (1.0 - 0.75 * vEdge);")
          .replace("#include <opaque_fragment>", "float fres = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);\n  outgoingLight += uRim * fres * 0.55;\n  #include <opaque_fragment>");
    };

    this.canvas.addEventListener("pointerdown", this.onDown);
    this.canvas.addEventListener("pointermove", this.onMove);
    this.canvas.addEventListener("pointerup", this.onUp);
    this.canvas.addEventListener("pointercancel", this.onCancel);
    document.addEventListener("visibilitychange", () => (document.hidden ? this.stop() : this.start()));

    this.ready = loadMesh().then((data) => {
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

  setTheme(light: boolean) {
    this.material.color.set(light ? "#566074" : "#2b303b");
    this.uniforms.uRim.value.set(light ? "#9cc6ee" : "#3b6f9e");
    this.start();
  }

  mount(host: HTMLElement, onPick: (m: Muscle | null) => void) {
    this.pick = onPick;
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
    this.pick = null;
    this.stop();
    this.canvas.remove();
  }

  highlight({ primary, secondary, recovering = [], selected }: Highlight) {
    this.want.forEach((v) => v.set(0, 0, 0, 0));
    const paint = (m: Muscle, c: Color, a: number) => this.want[MUSCLES.indexOf(m) + 1].set(c.r, c.g, c.b, a);
    recovering.forEach((m) => paint(m, CYAN, 0.45));
    secondary.forEach((m) => paint(m, CYAN, 0.75));
    primary.forEach((m) => paint(m, EMBER, 1));
    if (selected) {
      const v = this.want[MUSCLES.indexOf(selected) + 1];
      if (v.w) v.w = 1.25;
      else paint(selected, ICE, 0.7);
    }
    if (reduced()) this.glow.forEach((v, i) => v.copy(this.want[i]));
    this.pulseUntil = performance.now() + PULSE_MS;
    const facing = primary.join();
    if (facing !== this.facing && primary.length) {
      this.facing = facing;
      const back = primary.filter((m) => BACK_SIDE.includes(m)).length;
      this.face(back > primary.length / 2 ? Math.PI - 0.35 : 0.35);
    }
    this.start();
  }

  /* turn the figure to show a muscle that was chosen from a list */
  show(muscle: Muscle) {
    this.face(BACK_SIDE.includes(muscle) ? Math.PI - 0.35 : 0.35);
  }

  private face(angle: number) {
    const current = this.turn.rotation.y;
    const target = current + Math.atan2(Math.sin(angle - current), Math.cos(angle - current)); // shortest way round
    this.velocity = 0;
    gsap.killTweensOf(this.turn.rotation);
    if (reduced()) { this.turn.rotation.y = target; this.render(); return; }
    gsap.to(this.turn.rotation, { y: target, duration: 1.1, ease: "power3.inOut", onUpdate: () => this.start() });
  }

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
    this.pick?.(id ? MUSCLES[id - 1] : null);
  };
  private onCancel = () => { this.drag = null; }; // the page took over to scroll

  private render() {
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
    if (!this.frame && this.visible && !document.hidden) this.frame = requestAnimationFrame(this.tick);
  }
  private stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }
}

let shared: BodyScene | null = null;
/* null when the device has no WebGL */
export function bodyScene(): BodyScene | null {
  try { return (shared ||= new BodyScene()); } catch { return null; }
}

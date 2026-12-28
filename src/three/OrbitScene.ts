/* Three orbital rings, one per daily pillar. Each arc is that pillar's progress. */
import {
  BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial,
  PerspectiveCamera, Scene, ShaderMaterial, SphereGeometry, TorusGeometry, WebGLRenderer,
} from "three";
import gsap from "gsap";
import { guardContext, type GlGuard, type GlStatus } from "./glContext";

export const RING_COLORS = ["#FF5A2C", "#38BDF8", "#34D399"];
const RADII = [1.0, 0.8, 0.6];
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function arc(radius: number, color: string) {
  return new ShaderMaterial({
    uniforms: { uProgress: { value: 0 }, uColor: { value: new Color(color) } },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: "uniform float uProgress; uniform vec3 uColor; varying vec2 vUv; void main(){ if (vUv.x > uProgress) discard; float head = smoothstep(uProgress - 0.2, uProgress, vUv.x); gl_FragColor = vec4(mix(uColor * 0.82, uColor * 1.12, head), 1.0); }",
    side: DoubleSide,
    name: "arc" + radius,
  });
}

export class OrbitScene {
  readonly canvas: HTMLCanvasElement;
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private camera = new PerspectiveCamera(30, 1, 0.1, 30);
  private rig = new Group();
  private rings: { arc: ShaderMaterial; track: MeshBasicMaterial; dot: Mesh; radius: number; value: { p: number } }[] = [];
  private ticks: LineBasicMaterial;
  private frame = 0;
  private restAt = 0;
  private visible = false;
  private observers: { disconnect(): void }[] = [];
  private guard: GlGuard;
  private disposed = false;

  constructor() {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    this.canvas = this.renderer.domElement;
    this.canvas.className = "orbit-canvas";
    this.canvas.setAttribute("aria-hidden", "true");
    this.camera.position.z = 4.5;
    this.scene.add(this.rig);

    RADII.forEach((radius, i) => {
      const track = new MeshBasicMaterial({ color: RING_COLORS[i], transparent: true, opacity: 0.16 });
      const material = arc(radius, RING_COLORS[i]);
      const group = new Group();
      const fill = new Mesh(new TorusGeometry(radius, 0.036, 10, 160), material);
      fill.scale.x = -1; // run clockwise from twelve o'clock
      fill.rotation.z = -Math.PI / 2;
      const dot = new Mesh(new SphereGeometry(0.052, 20, 20), new MeshBasicMaterial({ color: RING_COLORS[i] }));
      group.add(new Mesh(new TorusGeometry(radius, 0.012, 8, 120), track), fill, dot);
      group.rotation.x = (i - 1) * 0.07;
      group.rotation.y = (1 - i) * 0.09;
      this.rig.add(group);
      this.rings.push({ arc: material, track, dot, radius, value: { p: 0 } });
    });

    const points: number[] = [];
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2, r = i % 6 ? 1.13 : 1.11;
      points.push(Math.sin(a) * r, Math.cos(a) * r, 0, Math.sin(a) * 1.16, Math.cos(a) * 1.16, 0);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(points, 3));
    this.ticks = new LineBasicMaterial({ color: "#94B4FF", transparent: true, opacity: 0.28 });
    this.rig.add(new LineSegments(geometry, this.ticks));
    this.rig.rotation.x = -0.32;
    document.addEventListener("visibilitychange", this.onVisibility);
    /* the rings use only plain geometry and shader materials, which three.js re-uploads by itself */
    this.guard = guardContext(this.canvas, { lost: () => this.stop(), resumed: () => { this.render(); this.wake(); } });
  }

  get status(): GlStatus { return this.guard.status; }
  onStatus(fn: (s: GlStatus) => void) { return this.guard.subscribe(fn); }
  private onVisibility = () => (document.hidden ? this.stop() : this.start());

  setTheme(light: boolean) {
    this.ticks.color.set(light ? "#3B5378" : "#94B4FF");
    this.rings.forEach((r) => (r.track.opacity = light ? 0.22 : 0.16));
    this.render();
  }

  set(progress: number[]) {
    this.wake();
    this.rings.forEach((ring, i) => {
      const p = progress[i] || 0;
      const apply = () => {
        ring.arc.uniforms.uProgress.value = ring.value.p;
        const a = ring.value.p * Math.PI * 2;
        ring.dot.position.set(Math.sin(a) * ring.radius, Math.cos(a) * ring.radius, 0);
        this.start();
      };
      gsap.killTweensOf(ring.value);
      if (reduced()) { ring.value.p = p; apply(); this.render(); }
      else gsap.to(ring.value, { p, duration: 1.3, delay: i * 0.08, ease: "power3.out", onUpdate: apply, onStart: apply });
    });
  }

  mount(host: HTMLElement) {
    host.appendChild(this.canvas);
    const resize = () => {
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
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
    this.wake();
  }

  unmount() {
    this.observers.forEach((o) => o.disconnect());
    this.observers = [];
    this.stop();
    this.canvas.remove();
    this.rings.forEach((r) => { gsap.killTweensOf(r.value); r.value.p = 0; r.arc.uniforms.uProgress.value = 0; });
  }

  private render() { if (this.guard.status === "ok" && !this.disposed) this.renderer.render(this.scene, this.camera); }
  private tick = (t: number) => {
    this.frame = 0;
    /* sways after a change, then eases to rest to spare the battery */
    const sway = reduced() ? 0 : Math.max(0, Math.min(1, (this.restAt - t) / 2000));
    this.rig.rotation.x = -0.32 + Math.sin(t / 2600) * 0.06 * sway;
    this.rig.rotation.y = Math.sin(t / 3400) * 0.12 * sway;
    this.render();
    if (sway > 0) this.start();
  };
  private wake() {
    this.restAt = performance.now() + 8000;
    this.start();
  }
  private start() {
    if (!this.frame && this.visible && !document.hidden && this.guard.status === "ok" && !this.disposed) this.frame = requestAnimationFrame(this.tick);
  }
  private stop() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /* releases the GPU and every listener; the next orbitScene() call builds a fresh one */
  dispose() {
    if (this.disposed) return;
    this.unmount();
    this.disposed = true;
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.guard.dispose();
    this.scene.traverse((o) => {
      const m = o as Mesh;
      m.geometry?.dispose();
      (Array.isArray(m.material) ? m.material : m.material ? [m.material] : []).forEach((x) => x.dispose());
    });
    this.renderer.dispose();
    if (shared === this) shared = null;
  }
}

let shared: OrbitScene | null = null;
export function orbitScene(): OrbitScene | null {
  try { return (shared ||= new OrbitScene()); } catch { return null; }
}

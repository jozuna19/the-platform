/* The physique, sculpted as a signed distance field: smooth-blended ellipsoids and tapered limbs,
 * each tagged with the muscle group it belongs to (1 + index in MUSCLES, 0 for plain body).
 * Metres, y up, the figure faces +z. */
import { MUSCLES, type Muscle } from "../domain/muscles";

type V = [number, number, number];
interface Prim {
  m: number; // muscle id
  k: number; // blend radius
  c: V; // centre (ellipsoid) or start (cone)
  r: V; // ellipsoid radii
  b?: V; // cone end
  r1?: number;
  r2?: number;
  cos?: number; // ellipsoid tilt about z
  sin?: number;
}

const prims: Prim[] = [];
const id = (m?: Muscle) => (m ? MUSCLES.indexOf(m) + 1 : 0);
function blob(c: V, r: V, m?: Muscle, tilt = 0, k = m ? 0.012 : 0.03) {
  prims.push({ m: id(m), k, c, r, cos: Math.cos(tilt), sin: Math.sin(tilt) });
}
function limb(a: V, b: V, r1: number, r2: number, m?: Muscle, k = m ? 0.014 : 0.026) {
  prims.push({ m: id(m), k, c: a, b, r1, r2, r: [r1, r1, r1] });
}
const mirror = (fn: (s: 1 | -1) => void) => { fn(1); fn(-1); };

/* trunk and head */
blob([0, 1.685, 0], [0.078, 0.108, 0.092]);
blob([0, 1.632, 0.022], [0.052, 0.045, 0.062]);
limb([0, 1.5, -0.008], [0, 1.62, 0.004], 0.062, 0.05);
blob([0, 1.33, -0.008], [0.152, 0.17, 0.102]);
limb([-0.16, 1.445, -0.006], [0.16, 1.445, -0.006], 0.052, 0.052);
blob([0, 1.14, -0.004], [0.108, 0.17, 0.078]);
blob([0, 0.955, -0.008], [0.14, 0.1, 0.092]);
/* mid-back, between the shoulder blades and the lumbar strips: sits just under the skin so the lat
 * group covers the spine continuously (without it the centre of the back was unlabelled and rendered
 * as a dark hole whenever the lats were lit) */
blob([0, 1.275, -0.08], [0.048, 0.165, 0.022], "lats", 0, 0.01);

mirror((s) => {
  blob([s * 0.079, 1.366, 0.067], [0.094, 0.063, 0.043], "upperChest", s * 0.2);
  blob([s * 0.13, 1.392, 0.052], [0.062, 0.038, 0.034], "upperChest", s * 0.42);

  blob([s * 0.035, 1.228, 0.064], [0.035, 0.035, 0.019], "core", 0, 0.008);
  blob([s * 0.035, 1.16, 0.064], [0.034, 0.035, 0.019], "core", 0, 0.008);
  blob([s * 0.033, 1.092, 0.061], [0.033, 0.035, 0.019], "core", 0, 0.008);
  blob([s * 0.029, 1.015, 0.058], [0.032, 0.05, 0.019], "core", 0, 0.008);
  blob([s * 0.094, 1.12, 0.034], [0.032, 0.095, 0.046], "core", s * -0.06);

  limb([s * 0.016, 1.55, -0.032], [s * 0.17, 1.464, -0.032], 0.038, 0.031, "lats");
  blob([s * 0.062, 1.472, -0.052], [0.066, 0.046, 0.036], "lats", s * -0.4);
  blob([s * 0.052, 1.372, -0.082], [0.056, 0.105, 0.032], "lats", s * -0.25);
  blob([s * 0.108, 1.242, -0.066], [0.062, 0.14, 0.036], "lats", s * -0.34);
  blob([s * 0.034, 1.12, -0.066], [0.028, 0.14, 0.028], "lats");

  blob([s * 0.076, 0.928, -0.066], [0.084, 0.088, 0.064], "glutes", s * 0.2);

  /* legs */
  limb([s * 0.088, 0.91, -0.004], [s * 0.112, 0.515, 0.002], 0.078, 0.046);
  blob([s * 0.096, 0.725, 0.04], [0.036, 0.175, 0.038], "quads", s * 0.05);
  blob([s * 0.142, 0.72, 0.012], [0.036, 0.165, 0.042], "quads", s * -0.02);
  blob([s * 0.079, 0.595, 0.03], [0.034, 0.072, 0.034], "quads", s * -0.3);
  blob([s * 0.083, 0.71, -0.046], [0.038, 0.17, 0.036], "hamstrings", s * 0.06);
  blob([s * 0.13, 0.7, -0.04], [0.034, 0.158, 0.036], "hamstrings", s * 0.02);
  blob([s * 0.113, 0.505, 0.008], [0.046, 0.056, 0.048]);
  limb([s * 0.113, 0.5, -0.002], [s * 0.122, 0.095, -0.012], 0.049, 0.031);
  blob([s * 0.127, 0.35, 0.006], [0.028, 0.13, 0.03]);
  blob([s * 0.101, 0.362, -0.033], [0.041, 0.108, 0.044], "calves", s * 0.03);
  blob([s * 0.138, 0.372, -0.029], [0.035, 0.098, 0.04], "calves", s * -0.04);
  blob([s * 0.126, 0.04, 0.032], [0.045, 0.034, 0.108]);
  blob([s * 0.122, 0.082, -0.014], [0.033, 0.036, 0.04]);

  /* arms, held slightly away from the body */
  blob([s * 0.21, 1.413, -0.004], [0.066, 0.09, 0.072], "delts", s * 0.45);
  limb([s * 0.212, 1.412, -0.004], [s * 0.298, 1.135, -0.008], 0.05, 0.036);
  blob([s * 0.256, 1.278, 0.023], [0.038, 0.088, 0.038], "biceps", s * 0.29);
  blob([s * 0.263, 1.29, -0.035], [0.041, 0.106, 0.039], "triceps", s * 0.29);
  blob([s * 0.299, 1.135, -0.009], [0.033, 0.037, 0.033]);
  limb([s * 0.3, 1.13, -0.006], [s * 0.366, 0.885, 0.016], 0.042, 0.024);
  blob([s * 0.317, 1.062, 0.001], [0.041, 0.09, 0.039], undefined, s * 0.27);
  blob([s * 0.386, 0.812, 0.026], [0.02, 0.062, 0.036], undefined, s * 0.22);
  limb([s * 0.374, 0.845, 0.045], [s * 0.376, 0.8, 0.066], 0.014, 0.01);
});

export const PRIMS = prims;
export const BOUNDS = { min: [-0.46, -0.015, -0.17] as V, max: [0.46, 1.81, 0.17] as V };

export function distance(p: Prim, x: number, y: number, z: number): number {
  const px = x - p.c[0], py = y - p.c[1], pz = z - p.c[2];
  if (p.b) {
    const bx = p.b[0] - p.c[0], by = p.b[1] - p.c[1], bz = p.b[2] - p.c[2];
    const l2 = bx * bx + by * by + bz * bz, rr = p.r1! - p.r2!, a2 = l2 - rr * rr, il2 = 1 / l2;
    const yy = px * bx + py * by + pz * bz, zz = yy - l2;
    const qx = px * l2 - bx * yy, qy = py * l2 - by * yy, qz = pz * l2 - bz * yy;
    const x2 = qx * qx + qy * qy + qz * qz, y2 = yy * yy * l2, z2 = zz * zz * l2;
    const k = Math.sign(rr) * rr * rr * x2;
    if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - p.r2!;
    if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - p.r1!;
    return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - p.r1!;
  }
  const tx = px * p.cos! + py * p.sin!, ty = -px * p.sin! + py * p.cos!;
  const [rx, ry, rz] = p.r;
  const k0 = Math.hypot(tx / rx, ty / ry, pz / rz);
  const k1 = Math.hypot(tx / (rx * rx), ty / (ry * ry), pz / (rz * rz));
  return k1 ? (k0 * (k0 - 1)) / k1 : -Math.min(rx, ry, rz);
}

/* smooth union of every primitive in the list */
export function field(list: Prim[], x: number, y: number, z: number): number {
  let d = 1;
  for (let i = 0; i < list.length; i++) {
    const p = list[i], e = distance(p, x, y, z);
    const h = p.k - Math.abs(d - e);
    d = Math.min(d, e) - (h > 0 ? (h * h) / (4 * p.k) : 0);
  }
  return d;
}

/* which muscle a surface point belongs to, and how close it is to the seam with a neighbour */
export function labelAt(x: number, y: number, z: number): { muscle: number; edge: number } {
  let d1 = 1, d2 = 1, m1 = 0;
  for (const p of prims) {
    if (!p.m) continue;
    const e = distance(p, x, y, z);
    const same = p.m === m1 && x * p.c[0] >= 0;
    if (e < d1) {
      if (!same) d2 = d1;
      d1 = e;
      m1 = p.m;
    } else if (e < d2 && !same) d2 = e;
  }
  if (d1 > 0.016) return { muscle: 0, edge: 0 };
  return { muscle: m1, edge: Math.max(0, 1 - (d2 - d1) / 0.006) };
}

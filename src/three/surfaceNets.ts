/* Turns the anatomy field into a triangle mesh (naive surface nets). */
import { BOUNDS, distance, field, labelAt, PRIMS } from "./anatomy";

export interface MeshData {
  position: Float32Array;
  normal: Float32Array;
  muscle: Float32Array;
  edge: Float32Array;
  index: Uint32Array;
}

const BLOCK = 8;

function sample(cell: number) {
  const [x0, y0, z0] = BOUNDS.min;
  const nx = Math.ceil((BOUNDS.max[0] - x0) / cell) + 1;
  const ny = Math.ceil((BOUNDS.max[1] - y0) / cell) + 1;
  const nz = Math.ceil((BOUNDS.max[2] - z0) / cell) + 1;
  const values = new Float32Array(nx * ny * nz).fill(1);
  const reach = (BLOCK * cell * Math.sqrt(3)) / 2;

  for (let bz = 0; bz < nz; bz += BLOCK)
    for (let by = 0; by < ny; by += BLOCK)
      for (let bx = 0; bx < nx; bx += BLOCK) {
        const cx = x0 + (bx + BLOCK / 2) * cell, cy = y0 + (by + BLOCK / 2) * cell, cz = z0 + (bz + BLOCK / 2) * cell;
        /* only the parts that can touch this block */
        const near = PRIMS.filter((p) => distance(p, cx, cy, cz) < reach * 1.6 + p.k);
        const mid = near.length ? field(near, cx, cy, cz) : 1;
        const skip = Math.abs(mid) > reach * 1.6;
        for (let k = bz; k < Math.min(bz + BLOCK, nz); k++)
          for (let j = by; j < Math.min(by + BLOCK, ny); j++)
            for (let i = bx; i < Math.min(bx + BLOCK, nx); i++)
              values[i + nx * (j + ny * k)] = skip ? Math.sign(mid) : field(near, x0 + i * cell, y0 + j * cell, z0 + k * cell);
      }
  return { values, nx, ny, nz };
}

export function buildBody(cell = 0.0065): MeshData {
  const { values, nx, ny, nz } = sample(cell);
  const [x0, y0, z0] = BOUNDS.min;
  const at = (i: number, j: number, k: number) => values[i + nx * (j + ny * k)];
  const cellVertex = new Int32Array(nx * ny * nz).fill(-1);
  const points: number[] = [];
  const corner = [0, 0, 0, 0, 0, 0, 0, 0];
  const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];

  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          corner[c] = at(i + (c & 1), j + ((c >> 1) & 1), k + (c >> 2));
          if (corner[c] < 0) inside++;
        }
        if (!inside || inside === 8) continue;
        let x = 0, y = 0, z = 0, n = 0;
        for (const [a, b] of EDGES) {
          if (corner[a] < 0 === corner[b] < 0) continue;
          const t = corner[a] / (corner[a] - corner[b]);
          x += (a & 1) + t * ((b & 1) - (a & 1));
          y += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
          z += (a >> 2) + t * ((b >> 2) - (a >> 2));
          n++;
        }
        cellVertex[i + nx * (j + ny * k)] = points.length / 3;
        points.push(x0 + (i + x / n) * cell, y0 + (j + y / n) * cell, z0 + (k + z / n) * cell);
      }

  const index: number[] = [];
  const vertex = (i: number, j: number, k: number) => cellVertex[i + nx * (j + ny * k)];
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) index.push(a, c, b, a, d, c);
    else index.push(a, b, c, a, c, d);
  };
  for (let k = 1; k < nz - 1; k++)
    for (let j = 1; j < ny - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const here = at(i, j, k) < 0;
        if (here !== at(i + 1, j, k) < 0) quad(vertex(i, j - 1, k - 1), vertex(i, j, k - 1), vertex(i, j, k), vertex(i, j - 1, k), !here);
        if (here !== at(i, j + 1, k) < 0) quad(vertex(i - 1, j, k - 1), vertex(i - 1, j, k), vertex(i, j, k), vertex(i, j, k - 1), !here);
        if (here !== at(i, j, k + 1) < 0) quad(vertex(i - 1, j - 1, k), vertex(i, j - 1, k), vertex(i, j, k), vertex(i - 1, j, k), !here);
      }

  const count = points.length / 3;
  const position = new Float32Array(points), normal = new Float32Array(count * 3);
  const muscle = new Float32Array(count), edge = new Float32Array(count);
  const h = cell * 0.5;
  for (let v = 0; v < count; v++) {
    let x = position[v * 3], y = position[v * 3 + 1], z = position[v * 3 + 2];
    const near = PRIMS.filter((p) => distance(p, x, y, z) < p.k + cell * 3);
    const gx = field(near, x + h, y, z) - field(near, x - h, y, z);
    const gy = field(near, x, y + h, z) - field(near, x, y - h, z);
    const gz = field(near, x, y, z + h) - field(near, x, y, z - h);
    const len = Math.hypot(gx, gy, gz) || 1;
    const d = field(near, x, y, z); // one step onto the true surface smooths the voxel stair-steps
    x -= (gx / len) * d;
    y -= (gy / len) * d;
    z -= (gz / len) * d;
    position.set([x, y, z], v * 3);
    normal.set([gx / len, gy / len, gz / len], v * 3);
    const label = labelAt(x, y, z);
    muscle[v] = label.muscle;
    edge[v] = label.edge;
  }
  return { position, normal, muscle, edge, index: new Uint32Array(index) };
}

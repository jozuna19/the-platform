import { buildBody } from "./surfaceNets";

const mesh = buildBody();
(self as unknown as Worker).postMessage(mesh, [mesh.position.buffer, mesh.normal.buffer, mesh.muscle.buffer, mesh.edge.buffer, mesh.index.buffer] as Transferable[]);

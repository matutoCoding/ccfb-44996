import type { MeshData } from './types';

/** 紧凑二进制网格格式（便于 IndexedDB / 结构化克隆 / 传输） */
export interface SerializedMesh {
  version: 1;
  name: string;
  vertexCount: number;
  triangleCount: number;
  /** positions Float32 原始字节 + indices Uint32 原始字节 */
  buffer: ArrayBuffer;
}

export function serializeMesh(mesh: MeshData): SerializedMesh {
  const pBytes = mesh.positions.byteLength;
  const iBytes = mesh.indices.byteLength;
  const buffer = new ArrayBuffer(pBytes + iBytes);
  new Float32Array(buffer, 0, mesh.positions.length).set(mesh.positions);
  new Uint32Array(buffer, pBytes, mesh.indices.length).set(mesh.indices);
  return {
    version: 1,
    name: mesh.name ?? 'mesh',
    vertexCount: mesh.positions.length / 3,
    triangleCount: mesh.indices.length / 3,
    buffer,
  };
}

export function deserializeMesh(s: SerializedMesh): MeshData {
  const pBytes = s.vertexCount * 3 * 4;
  const positions = new Float32Array(s.buffer, 0, s.vertexCount * 3).slice();
  const indices = new Uint32Array(s.buffer, pBytes, s.triangleCount * 3).slice();
  return { positions, indices, name: s.name };
}

export function meshStats(mesh: MeshData) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1]; if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2]; if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return {
    triangles: mesh.indices.length / 3,
    vertices: p.length / 3,
    size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
  };
}

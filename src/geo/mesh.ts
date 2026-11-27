import type { MeshData, MeshReport, RepairResult, Vec3 } from './types';
import { bbox, signedVolume6, triNormal, groundToPlate } from './math3d';

/** 边键：用有序顶点对的 32 位组合（顶点数 ≤ 2^21 时安全，超出走 BigInt 分支） */
function edgeKey(a: number, b: number): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

export interface TopologyInfo {
  /** 每条无向边出现的三角形列表（长度 1=边界, 2=流形, >2=非流形） */
  edgeTris: Map<string, number[]>;
  /** 重复面数量（同顶点集合出现多次） */
  duplicatedFaces: number;
  /** 连通壳数量 */
  shells: number;
}

export function analyzeTopology(mesh: MeshData): TopologyInfo {
  const { indices } = mesh;
  const edgeTris = new Map<string, number[]>();
  const faceKeys = new Set<string>();
  let duplicatedFaces = 0;

  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    const tri = t / 3;
    const ka = edgeKey(a, b), kb = edgeKey(b, c), kc = edgeKey(c, a);
    for (const k of [ka, kb, kc]) {
      let arr = edgeTris.get(k);
      if (!arr) { arr = []; edgeTris.set(k, arr); }
      arr.push(tri);
    }
    const fk = [a, b, c].sort((x, y) => x - y).join('|');
    if (faceKeys.has(fk)) duplicatedFaces++;
    else faceKeys.add(fk);
  }

  // 连通壳：三角形为节点，共享边即连通（并查集）
  const triCount = indices.length / 3;
  const parent = new Int32Array(triCount);
  for (let i = 0; i < triCount; i++) parent[i] = i;
  const find = (x: number): number => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const union = (x: number, y: number) => { const rx = find(x), ry = find(y); if (rx !== ry) parent[rx] = ry; };
  for (const arr of edgeTris.values()) {
    for (let i = 1; i < arr.length; i++) union(arr[0], arr[i]);
  }
  const roots = new Set<number>();
  for (let i = 0; i < triCount; i++) roots.add(find(i));

  return { edgeTris, duplicatedFaces, shells: roots.size };
}

/** 全量体检 */
export function inspectMesh(mesh: MeshData): MeshReport {
  const topo = analyzeTopology(mesh);
  let boundaryEdges = 0, nonManifoldEdges = 0;
  for (const arr of topo.edgeTris.values()) {
    if (arr.length === 1) boundaryEdges++;
    else if (arr.length > 2) nonManifoldEdges++;
  }

  const v6 = signedVolume6(mesh.positions, mesh.indices);
  const normalsInward = v6 < 0;

  // 法线翻转统计：与邻面法线方向相反（点积<0）且该边为流形边
  let flippedNormals = 0;
  const { positions, indices } = mesh;
  for (const arr of topo.edgeTris.values()) {
    if (arr.length !== 2) continue;
    const t0 = arr[0] * 3, t1 = arr[1] * 3;
    const n0 = triNormal(positions, indices[t0], indices[t0 + 1], indices[t0 + 2]);
    const n1 = triNormal(positions, indices[t1], indices[t1 + 1], indices[t1 + 2]);
    if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] < 0) flippedNormals++;
  }

  const b = bbox(positions);
  const issues: string[] = [];
  if (boundaryEdges > 0) issues.push(`存在 ${boundaryEdges} 条边界边（开口/坏面）`);
  if (nonManifoldEdges > 0) issues.push(`存在 ${nonManifoldEdges} 条非流形边（>2 面共享）`);
  if (topo.duplicatedFaces > 0) issues.push(`存在 ${topo.duplicatedFaces} 个重复面`);
  if (flippedNormals > 0) issues.push(`约 ${flippedNormals} 条邻接边两侧法线反向（疑似法线翻转）`);
  if (normalsInward) issues.push('整体法线朝内（有符号体积为负）');
  if (topo.shells > 1) issues.push(`网格含 ${topo.shells} 个独立壳`);
  if (issues.length === 0) issues.push('未发现缺陷');

  return {
    triangleCount: indices.length / 3,
    vertexCount: positions.length / 3,
    boundaryEdges,
    nonManifoldEdges,
    duplicatedFaces: topo.duplicatedFaces,
    flippedNormals,
    signedVolume: v6 / 6,
    normalsInward,
    shells: topo.shells,
    bbox: { min: { x: b.min[0], y: b.min[1], z: b.min[2] }, max: { x: b.max[0], y: b.max[1], z: b.max[2] } },
    issues,
  };
}

/**
 * 焊接重合顶点（距离容差内）。先用量化网格做近邻桶，避免 O(n²)。
 * 返回新网格（索引重映射）。
 */
export function weldVertices(mesh: MeshData, tolerance = 1e-4): MeshData {
  const { positions, indices } = mesh;
  const n = positions.length / 3;
  const q = Math.max(tolerance, 1e-9);
  const buckets = new Map<string, number[]>();
  const remap = new Int32Array(n);

  const bucketKey = (x: number, y: number, z: number) =>
    `${Math.round(x / q)}|${Math.round(y / q)}|${Math.round(z / q)}`;

  for (let i = 0; i < n; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const key = bucketKey(x, y, z);
    let found = -1;
    // 检查本桶与 26 邻桶
    const bx = Math.round(x / q), by = Math.round(y / q), bz = Math.round(z / q);
    outer: for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const arr = buckets.get(`${bx + dx}|${by + dy}|${bz + dz}`);
      if (!arr) continue;
      for (const j of arr) {
        const ddx = positions[j * 3] - x, ddy = positions[j * 3 + 1] - y, ddz = positions[j * 3 + 2] - z;
        if (ddx * ddx + ddy * ddy + ddz * ddz <= tolerance * tolerance) { found = j; break outer; }
      }
    }
    if (found < 0) {
      remap[i] = i;
      let arr = buckets.get(key);
      if (!arr) { arr = []; buckets.set(key, arr); }
      arr.push(i);
    } else {
      remap[i] = found;
    }
  }

  // 压缩顶点数组
  const uniqueOld = new Set<number>();
  for (let i = 0; i < n; i++) uniqueOld.add(remap[i]);
  const oldToNew = new Map<number, number>();
  const newPositions = new Float32Array(uniqueOld.size * 3);
  let ni = 0;
  for (const old of uniqueOld) {
    oldToNew.set(old, ni);
    newPositions[ni * 3] = positions[old * 3];
    newPositions[ni * 3 + 1] = positions[old * 3 + 1];
    newPositions[ni * 3 + 2] = positions[old * 3 + 2];
    ni++;
  }
  const newIndices = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) newIndices[i] = oldToNew.get(remap[indices[i]])!;
  return { positions: newPositions, indices: newIndices, name: mesh.name };
}

/** 翻转全部三角形绕序（法线朝外修复） */
export function flipWinding(mesh: MeshData): MeshData {
  const idx = new Uint32Array(mesh.indices);
  for (let i = 0; i < idx.length; i += 3) {
    const tmp = idx[i + 1];
    idx[i + 1] = idx[i + 2];
    idx[i + 2] = tmp;
  }
  return { positions: mesh.positions, indices: idx, name: mesh.name };
}

/** 删除退化三角形（三点共线/重合）与重复面，返回紧凑网格 */
export function removeDegenerateAndDuplicates(mesh: MeshData): MeshData {
  const { positions, indices } = mesh;
  const keep: number[] = [];
  const seen = new Set<string>();
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t], b = indices[t + 1], c = indices[t + 2];
    if (a === b || b === c || c === a) continue;
    const [nx, ny, nz] = triNormal(positions, a, b, c);
    if (nx * nx + ny * ny + nz * nz < 1e-20) continue; // 零面积
    const fk = [a, b, c].sort((x, y) => x - y).join('|');
    if (seen.has(fk)) continue;
    seen.add(fk);
    keep.push(a, b, c);
  }
  return { positions, indices: Uint32Array.from(keep), name: mesh.name };
}

/**
 * 补洞：将每条边界边按端点连接成边界环，每个环扇形三角化（质心法）。
 * 复杂孔洞（自交环）跳过并记录。返回新增三角形（追加到现有网格）。
 */
export function fillHoles(mesh: MeshData): { mesh: MeshData; filled: number; skipped: number } {
  const topo = analyzeTopology(mesh);
  // 收集有向边界半边：方向必须来自三角形绕序，不能用排序后的无向边
  const boundary: Array<[number, number]> = [];
  const { indices } = mesh;
  for (let t = 0; t < indices.length; t += 3) {
    const ring: Array<[number, number]> = [
      [indices[t], indices[t + 1]],
      [indices[t + 1], indices[t + 2]],
      [indices[t + 2], indices[t]],
    ];
    for (const [a, b] of ring) {
      const k = edgeKey(a, b);
      if (topo.edgeTris.get(k)?.length === 1) boundary.push([a, b]);
    }
  }
  if (boundary.length === 0) return { mesh, filled: 0, skipped: 0 };

  // 串成环（半边方向首尾相接）
  const next = new Map<number, number>();
  for (const [a, b] of boundary) next.set(a, b);
  const loops: number[][] = [];
  const used = new Set<number>();
  for (const [start] of boundary) {
    if (used.has(start)) continue;
    const loop: number[] = [];
    let cur = start;
    let guard = 0;
    while (!used.has(cur) && guard++ < boundary.length + 1) {
      used.add(cur);
      loop.push(cur);
      const nxt = next.get(cur);
      if (nxt === undefined || nxt === start) break;
      cur = nxt;
    }
    if (loop.length >= 3 && next.get(loop[loop.length - 1]) === loop[0]) loops.push(loop);
  }

  const { positions } = mesh;
  const newTris: number[] = [];
  const newVerts: number[] = [];
  let filled = 0, skipped = 0;
  const baseVertexCount = positions.length / 3;
  for (const loop of loops) {
    if (loop.length > 200) { skipped++; continue; } // 大洞不做扇形，避免劣化
    // 质心
    let cx = 0, cy = 0, cz = 0;
    for (const v of loop) { cx += positions[v * 3]; cy += positions[v * 3 + 1]; cz += positions[v * 3 + 2]; }
    cx /= loop.length; cy /= loop.length; cz /= loop.length;
    const center = baseVertexCount + newVerts.length / 3;
    newVerts.push(cx, cy, cz);
    // 判定绕序：Newell 法线与质心径向方向同向则当前环绕序朝外
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      nx += (positions[a * 3 + 1] - positions[b * 3 + 1]) * (positions[a * 3 + 2] + positions[b * 3 + 2]);
      ny += (positions[a * 3 + 2] - positions[b * 3 + 2]) * (positions[a * 3] + positions[b * 3]);
      nz += (positions[a * 3] - positions[b * 3]) * (positions[a * 3 + 1] + positions[b * 3 + 1]);
    }
    const outward = nx * cx + ny * cy + nz * cz >= 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      if (outward) newTris.push(center, a, b);
      else newTris.push(center, b, a);
    }
    filled++;
  }

  const grown = new Float32Array(positions.length + newVerts.length);
  grown.set(positions);
  grown.set(newVerts, positions.length);
  const outIndices = new Uint32Array(mesh.indices.length + newTris.length);
  outIndices.set(mesh.indices);
  outIndices.set(newTris, mesh.indices.length);
  return { mesh: { positions: grown, indices: outIndices, name: mesh.name }, filled, skipped };
}

/** 一键修复流水线：焊接 → 退化/重复 → 补洞 → 法线统一（按有符号体积） */
export function repairMesh(input: MeshData): RepairResult {
  const reportBefore = inspectMesh(input);
  const fixed: string[] = [];

  let mesh = weldVertices(input, 1e-4);
  fixed.push('焊接重合顶点');

  mesh = removeDegenerateAndDuplicates(mesh);
  fixed.push('移除退化/重复三角形');

  const fill = fillHoles(mesh);
  mesh = fill.mesh;
  if (fill.filled > 0) fixed.push(`扇形补洞 ${fill.filled} 个`);
  if (fill.skipped > 0) fixed.push(`跳过 ${fill.skipped} 个超大洞（建议手工处理）`);

  const v6 = signedVolume6(mesh.positions, mesh.indices);
  if (v6 < 0) {
    mesh = flipWinding(mesh);
    fixed.push('统一法线朝外（整体翻转绕序）');
  }

  const reportAfter = inspectMesh(mesh);
  return { mesh, reportBefore, reportAfter, fixed };
}

/** 网格整体落地：minZ→0 且 XY 居中，返回新网格 */
export function groundMesh(mesh: MeshData): MeshData {
  const positions = new Float32Array(mesh.positions);
  groundToPlate(positions, true);
  return { positions, indices: mesh.indices, name: mesh.name };
}

/** 三角形法线数组（每面一个），支撑/摆角复用 */
export function faceNormals(mesh: MeshData): Float32Array {
  const { positions, indices } = mesh;
  const out = new Float32Array((indices.length / 3) * 3);
  for (let t = 0; t < indices.length; t += 3) {
    const [nx, ny, nz] = triNormal(positions, indices[t], indices[t + 1], indices[t + 2]);
    const i = (t / 3) * 3;
    out[i] = nx; out[i + 1] = ny; out[i + 2] = nz;
  }
  return out;
}

/** 三角形重心 */
export function faceCentroid(mesh: MeshData, tri: number, out: Float32Array, off: number): void {
  const { positions, indices } = mesh;
  const a = indices[tri * 3] * 3, b = indices[tri * 3 + 1] * 3, c = indices[tri * 3 + 2] * 3;
  out[off] = (positions[a] + positions[b] + positions[c]) / 3;
  out[off + 1] = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
  out[off + 2] = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
}

export function vec3ToObj(v: { x: number; y: number; z: number }): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

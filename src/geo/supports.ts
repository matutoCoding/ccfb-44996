import type { MeshData, SupportContact, SupportParams, SupportSegment, SupportStructure } from './types';
import { triArea, triNormal } from './math3d';

interface Cell { x: number; y: number; z: number; nx: number; ny: number; nz: number; tri: number; }

/**
 * 自动触点：只在朝下三角面（nz < cos(临界角)）上撒点，
 * 按接触间距做 XY 栅格去重，同一栅格保留最低点（最需要托举）。
 */
export function generateAutoContacts(mesh: MeshData, params: SupportParams): SupportContact[] {
  const { positions: p, indices: idx } = mesh;
  const triCount = idx.length / 3;
  const crit = Math.cos((params.overhangAngle * Math.PI) / 180);
  const spacing = params.contactSpacing;
  const grid = new Map<string, Cell>();
  const b = meshBBox(mesh);
  const minZ = b.minZ;

  for (let t = 0; t < triCount; t++) {
    const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
    const [nx, ny, nz] = triNormal(p, ia, ib, ic);
    if (nz >= crit) continue; // 非悬垂面
    const area = triArea(p, ia, ib, ic);
    // 每个候选面按面积决定采样数（+1 保证小悬垂也有触点）
    const samples = Math.max(1, Math.round(area / (spacing * spacing)));
    for (let s = 0; s < samples; s++) {
      // 重心抖动采样：低差异分层随机（确定性，避免 Math.random 不可复现）
      const r1 = hammersley(t * 7 + s * 3 + 1, 2);
      const r2 = hammersley(t * 13 + s * 5 + 1, 3);
      const [w0, w1, w2] = barycentric(r1, r2);
      const x = p[ia * 3] * w0 + p[ib * 3] * w1 + p[ic * 3] * w2;
      const y = p[ia * 3 + 1] * w0 + p[ib * 3 + 1] * w1 + p[ic * 3 + 1] * w2;
      const z = p[ia * 3 + 2] * w0 + p[ib * 3 + 2] * w1 + p[ic * 3 + 2] * w2;
      if (z - minZ < params.minLength) continue; // 贴板区域不需要支撑
      const key = `${Math.floor(x / spacing)}|${Math.floor(y / spacing)}`;
      const existing = grid.get(key);
      if (!existing || z < existing.z) {
        grid.set(key, { x, y, z, nx, ny, nz, tri: t });
      }
    }
  }

  const r = params.contactDiameter / 2;
  let id = 0;
  const contacts: SupportContact[] = [];
  for (const c of grid.values()) {
    contacts.push({ id: id++, x: c.x, y: c.y, z: c.z, nx: c.nx, ny: c.ny, nz: c.nz, radius: r, manual: false, tri: c.tri });
  }
  return contacts;
}

function hammersley(i: number, base: number): number {
  let f = 1, r = 0, n = i;
  while (n > 0) { f /= base; r += f * (n % base); n = Math.floor(n / base); }
  return r;
}

function barycentric(r1: number, r2: number): [number, number, number] {
  if (r1 + r2 >= 1) { r1 = 1 - r1; r2 = 1 - r2; }
  return [1 - r1 - r2, r1, r2];
}

function meshBBox(mesh: MeshData) {
  const p = mesh.positions;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i]; if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1]; if (p[i + 1] > maxY) maxY = p[i + 1];
    if (p[i + 2] < minZ) minZ = p[i + 2]; if (p[i + 2] > maxZ) maxZ = p[i + 2];
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

interface Node { x: number; y: number; z: number; parent: number; root: number; }

/**
 * 树状支撑：触点自高向低生长，每步垂直下降并向邻近枝倾斜（限制最大倾角），
 * 进入合并距离即并枝，到底板生成底座。空间哈希保证近邻查询 O(1)。
 */
function buildTree(contacts: SupportContact[], params: SupportParams): SupportSegment[] {
  const segments: SupportSegment[] = [];
  const pillarR = params.pillarDiameter / 2;
  const tipR = params.contactDiameter / 2;
  const step = Math.max(0.8, params.pillarDiameter * 1.5);
  const maxStepXY = step * Math.tan((params.treeMaxAngle * Math.PI) / 180);
  const merge2 = params.treeMergeDistance * params.treeMergeDistance;
  const cellSize = Math.max(params.treeMergeDistance * 2, params.pillarDiameter * 2);

  // 每个触点起一条枝
  const nodes: Node[] = [];
  const active: number[] = []; // 仍在生长的枝的末端节点索引
  const hash = new Map<string, number[]>();
  const keyOf = (x: number, y: number) => `${Math.floor(x / cellSize)}|${Math.floor(y / cellSize)}`;
  const put = (ni: number) => {
    const nd = nodes[ni];
    const k = keyOf(nd.x, nd.y);
    let arr = hash.get(k);
    if (!arr) { arr = []; hash.set(k, arr); }
    arr.push(ni);
  };
  const neighbors = (x: number, y: number, z: number): number[] => {
    const cx = Math.floor(x / cellSize), cy = Math.floor(y / cellSize);
    const out: number[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const arr = hash.get(`${cx + dx}|${cy + dy}`);
      if (!arr) continue;
      for (const ni of arr) if (nodes[ni].z >= z) out.push(ni); // 只向更低/同高的枝合并
    }
    return out;
  };

  const roots: number[] = [];
  const ordered = [...contacts].sort((a, b) => b.z - a.z); // 高的先生长
  for (const c of ordered) {
    // 触点尖端小段（细颈）
    const tipLen = Math.max(0.6, tipR * 3);
    const nx = c.x, ny = c.y, nz = c.z - tipLen;
    const tipNode: Node = { x: nx, y: ny, z: nz, parent: -1, root: -1 };
    const tipIdx = nodes.length;
    nodes.push(tipNode);
    segments.push({ ax: c.x, ay: c.y, az: c.z, bx: nx, by: ny, bz: nz, rA: tipR, rB: pillarR });

    // 起点即检查合并
    let cur = tipIdx;
    let merged = false;
    for (const other of neighbors(nx, ny, nz)) {
      if (other === cur) continue;
      const o = nodes[other];
      if ((o.x - nx) ** 2 + (o.y - ny) ** 2 <= merge2) {
        segments.push({ ax: nx, ay: ny, az: nz, bx: o.x, by: o.y, bz: o.z, rA: pillarR, rB: pillarR });
        // 尖端节点吸附到目标，保证连通
        tipNode.x = o.x; tipNode.y = o.y; tipNode.z = o.z;
        tipNode.root = o.root;
        merged = true;
        break;
      }
    }
    if (merged) continue;

    tipNode.root = roots.length;
    roots.push(tipIdx);
    active.push(cur);
    put(cur);

    let guard = 0;
    while (nodes[cur].z > 0 && guard++ < 500) {
      const nd = nodes[cur];
      // 找最近低枝，倾斜方向
      let best: number = -1, bestD2 = Infinity;
      for (const other of neighbors(nd.x, nd.y, nd.z)) {
        if (other === cur) continue;
        const o = nodes[other];
        const d2 = (o.x - nd.x) ** 2 + (o.y - nd.y) ** 2;
        if (d2 < bestD2) { bestD2 = d2; best = other; }
      }
      let dx = 0, dy = 0;
      if (best >= 0) {
        const o = nodes[best];
        const dxy = Math.hypot(o.x - nd.x, o.y - nd.y) || 1;
        const want = Math.min(maxStepXY, dxy * 0.5);
        dx = ((o.x - nd.x) / dxy) * want;
        dy = ((o.y - nd.y) / dxy) * want;
      }
      const next: Node = { x: nd.x + dx, y: nd.y + dy, z: Math.max(0, nd.z - step), parent: cur, root: nd.root };
      const ni = nodes.length;
      nodes.push(next);
      segments.push({ ax: nd.x, ay: nd.y, az: nd.z, bx: next.x, by: next.y, bz: next.z, rA: pillarR, rB: pillarR });

      // 到底
      if (next.z <= 0) {
        const baseR = params.baseDiameter / 2;
        segments.push({ ax: next.x, ay: next.y, az: 0, bx: next.x, by: next.y, bz: params.baseHeight, rA: baseR, rB: pillarR });
        active.splice(active.indexOf(cur), 1);
        break;
      }
      // 合并判定
      let hit = false;
      for (const other of neighbors(next.x, next.y, next.z)) {
        if (other === ni || other === cur) continue;
        const o = nodes[other];
        if ((o.x - next.x) ** 2 + (o.y - next.y) ** 2 <= merge2) {
          // 斜段准确终止在目标节点（同一点位），保证段图在该节点真正连通
          segments.push({ ax: next.x, ay: next.y, az: next.z, bx: o.x, by: o.y, bz: o.z, rA: pillarR, rB: pillarR });
          // 把新节点空间位置吸附到目标节点，后续哈希查询视为同一点
          next.x = o.x; next.y = o.y; next.z = o.z;
          next.root = o.root;
          hit = true;
          break;
        }
      }
      if (hit) {
        active.splice(active.indexOf(cur), 1);
        break;
      }
      // 注册为新的活动末端
      active.splice(active.indexOf(cur), 1, ni);
      hash.get(keyOf(nd.x, nd.y))!.splice(hash.get(keyOf(nd.x, nd.y))!.indexOf(cur), 1);
      put(ni);
      cur = ni;
    }
  }
  return segments;
}

/** 直柱支撑：每个触点一根垂直柱 + 底座 */
function buildStraight(contacts: SupportContact[], params: SupportParams): SupportSegment[] {
  const segments: SupportSegment[] = [];
  const pillarR = params.pillarDiameter / 2;
  const tipR = params.contactDiameter / 2;
  const tipLen = Math.max(0.6, tipR * 3);
  for (const c of contacts) {
    const zTip = c.z - tipLen;
    segments.push({ ax: c.x, ay: c.y, az: c.z, bx: c.x, by: c.y, bz: zTip, rA: tipR, rB: pillarR });
    if (zTip > params.baseHeight) {
      segments.push({ ax: c.x, ay: c.y, az: zTip, bx: c.x, by: c.y, bz: params.baseHeight, rA: pillarR, rB: pillarR });
    }
    segments.push({ ax: c.x, ay: c.y, az: 0, bx: c.x, by: c.y, bz: params.baseHeight, rA: params.baseDiameter / 2, rB: pillarR });
  }
  return segments;
}

/**
 * 支撑生成总入口。
 * @param manual 手动触点（优先保留，不参与栅格去重）
 */
export function generateSupports(
  mesh: MeshData,
  params: SupportParams,
  manual: SupportContact[] = [],
  onProgress?: (pct: number) => void,
): SupportStructure {
  onProgress?.(10);
  const auto = generateAutoContacts(mesh, params);
  onProgress?.(55);
  // 手动触点给稳定负 id，自动触点重排
  const contacts: SupportContact[] = [
    ...auto.map((c, i) => ({ ...c, id: i + 1 })),
    ...manual.map((c, i) => ({ ...c, id: -(i + 1), manual: true, radius: c.radius || params.contactDiameter / 2 })),
  ];
  const segments = params.mode === 'tree' ? buildTree(contacts, params) : buildStraight(contacts, params);
  onProgress?.(100);
  return { contacts, segments, mode: params.mode, params };
}

/** 在指定射线与网格交点处生成手动触点（主线程拾取后调用） */
export function makeManualContact(
  mesh: MeshData,
  hit: { x: number; y: number; z: number; tri: number },
  params: SupportParams,
): SupportContact {
  const [nx, ny, nz] = triNormal(mesh.positions, mesh.indices[hit.tri * 3], mesh.indices[hit.tri * 3 + 1], mesh.indices[hit.tri * 3 + 2]);
  return {
    id: -1, // 由 generateSupports 重新编号
    x: hit.x, y: hit.y, z: hit.z,
    nx, ny, nz,
    radius: params.contactDiameter / 2,
    manual: true,
    tri: hit.tri,
  };
}

/** 支撑体积（圆台积分），用于耗材估算与切片自检 */
export function supportVolume(structure: SupportStructure): number {
  let v = 0;
  for (const s of structure.segments) {
    const h = Math.hypot(s.bx - s.ax, s.by - s.ay, s.bz - s.az);
    v += (Math.PI * h / 3) * (s.rA * s.rA + s.rA * s.rB + s.rB * s.rB);
  }
  return v;
}

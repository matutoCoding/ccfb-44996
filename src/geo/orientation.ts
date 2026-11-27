import type { MeshData, OrientationScore } from './types';
import { bbox, rayTri, rotateX, rotateY, triArea, triNormal } from './math3d';

/** 预烘焙的三角形数据，避免候选角度里重复开方 */
interface TriCache {
  area: Float32Array;
  nx: Float32Array; ny: Float32Array; nz: Float32Array;
  cx: Float32Array; cy: Float32Array; cz: Float32Array;
}

function buildTriCache(mesh: MeshData): TriCache {
  const n = mesh.indices.length / 3;
  const area = new Float32Array(n);
  const nx = new Float32Array(n), ny = new Float32Array(n), nz = new Float32Array(n);
  const cx = new Float32Array(n), cy = new Float32Array(n), cz = new Float32Array(n);
  const { positions: p, indices: idx } = mesh;
  for (let t = 0; t < n; t++) {
    const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
    area[t] = triArea(p, ia, ib, ic);
    const [x, y, z] = triNormal(p, ia, ib, ic);
    nx[t] = x; ny[t] = y; nz[t] = z;
    cx[t] = (p[ia * 3] + p[ib * 3] + p[ic * 3]) / 3;
    cy[t] = (p[ia * 3 + 1] + p[ib * 3 + 1] + p[ic * 3 + 1]) / 3;
    cz[t] = (p[ia * 3 + 2] + p[ib * 3 + 2] + p[ic * 3 + 2]) / 3;
  }
  return { area, nx, ny, nz, cx, cy, cz };
}

/** 对缓存法线/重心施加 Rx 再 Ry（与位置旋转顺序一致） */
function rotCache(c: TriCache, rx: number, ry: number) {
  const cx0 = Math.cos(rx), sx = Math.sin(rx), cy0 = Math.cos(ry), sy = Math.sin(ry);
  const n = c.area.length;
  const out = {
    nx: new Float32Array(n), ny: new Float32Array(n), nz: new Float32Array(n),
    cx: new Float32Array(n), cy: new Float32Array(n), cz: new Float32Array(n),
  };
  for (let t = 0; t < n; t++) {
    // Rx
    const n1y = c.ny[t] * cx0 - c.nz[t] * sx;
    const n1z = c.ny[t] * sx + c.nz[t] * cx0;
    const p1y = c.cy[t] * cx0 - c.cz[t] * sx;
    const p1z = c.cy[t] * sx + c.cz[t] * cx0;
    // Ry
    out.nx[t] = c.nx[t] * cy0 + n1z * sy;
    out.ny[t] = n1y;
    out.nz[t] = -c.nx[t] * sy + n1z * cy0;
    out.cx[t] = c.cx[t] * cy0 + p1z * sy;
    out.cy[t] = p1y;
    out.cz[t] = -c.cx[t] * sy + p1z * cy0;
  }
  return out;
}

/**
 * 吸盘面积：朝上近水平三角面（杯底），其重心沿 +Z 射线再次命中本网格 → 封闭凹腔表面。
 * 用均匀网格做 broadphase，只对短名单候选执行。
 */
function suctionArea(mesh: MeshData, rotated: ReturnType<typeof rotCache>, flatCos = 0.9): number {
  const n = rotated.nx.length;
  const { positions: p, indices: idx } = mesh;
  const b = bbox(p);
  const extent = Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  const cells = 48;
  const cell = extent / cells;
  const gx = Math.max(1, Math.ceil((b.max[0] - b.min[0]) / cell));
  const gy = Math.max(1, Math.ceil((b.max[1] - b.min[1]) / cell));
  const grid: number[][] = Array.from({ length: gx * gy }, () => []);
  const triCache = new TriCacheLite(mesh);
  for (let t = 0; t < n; t++) {
    const tminx = triCache.minX[t], tmaxx = triCache.maxX[t], tminy = triCache.minY[t], tmaxy = triCache.maxY[t];
    const x0 = Math.max(0, Math.floor((tminx - b.min[0]) / cell));
    const x1 = Math.min(gx - 1, Math.floor((tmaxx - b.min[0]) / cell));
    const y0 = Math.max(0, Math.floor((tminy - b.min[1]) / cell));
    const y1 = Math.min(gy - 1, Math.floor((tmaxy - b.min[1]) / cell));
    for (let ix = x0; ix <= x1; ix++) for (let iy = y0; iy <= y1; iy++) grid[ix * gy + iy].push(t);
  }

  let area = 0;
  for (let t = 0; t < n; t++) {
    if (rotated.nz[t] < flatCos) continue; // 只看朝上杯底
    const x = rotated.cx[t], y = rotated.cy[t], z = rotated.cz[t];
    const gxi = Math.floor((x - b.min[0]) / cell), gyi = Math.floor((y - b.min[1]) / cell);
    if (gxi < 0 || gxi >= gx || gyi < 0 || gyi >= gy) continue;
    let hit = false;
    for (const q of grid[gxi * gy + gyi]) {
      if (q === t) continue;
      const tt = rayTri(x, y, z + 1e-6, 0, 0, 1, p, idx[q * 3], idx[q * 3 + 1], idx[q * 3 + 2]);
      if (Number.isFinite(tt)) { hit = true; break; }
    }
    if (hit) area += triCache.area[t];
  }
  return area;
}

class TriCacheLite {
  minX: Float32Array; maxX: Float32Array; minY: Float32Array; maxY: Float32Array; area: Float32Array;
  constructor(mesh: MeshData) {
    const n = mesh.indices.length / 3;
    this.minX = new Float32Array(n); this.maxX = new Float32Array(n);
    this.minY = new Float32Array(n); this.maxY = new Float32Array(n);
    this.area = new Float32Array(n);
    const { positions: p, indices: idx } = mesh;
    for (let t = 0; t < n; t++) {
      const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
      const x0 = Math.min(p[ia * 3], p[ib * 3], p[ic * 3]), x1 = Math.max(p[ia * 3], p[ib * 3], p[ic * 3]);
      const y0 = Math.min(p[ia * 3 + 1], p[ib * 3 + 1], p[ic * 3 + 1]), y1 = Math.max(p[ia * 3 + 1], p[ib * 3 + 1], p[ic * 3 + 1]);
      this.minX[t] = x0; this.maxX[t] = x1; this.minY[t] = y0; this.maxY[t] = y1;
      this.area[t] = triArea(p, ia, ib, ic);
    }
  }
}

export interface OrientationOptions {
  /** 悬垂临界角（度） */
  overhangAngleDeg?: number;
  /** 角度步长（度），越小越精细越慢 */
  stepDeg?: number;
  /** 权重 */
  wOverhang?: number;
  wSuction?: number;
  wHeight?: number;
  onProgress?: (pct: number) => void;
}

/**
 * 全姿态扫描：rotX ∈ [-90,90]，rotY ∈ [0,180)。
 * 先按悬垂面积粗筛，再对前若干名做昂贵的吸盘射线评估。
 */
export function findBestOrientation(mesh: MeshData, opts: OrientationOptions = {}): {
  scores: OrientationScore[];
  best: OrientationScore;
} {
  const step = opts.stepDeg ?? 15;
  const crit = Math.cos(((opts.overhangAngleDeg ?? 45) * Math.PI) / 180);
  const wO = opts.wOverhang ?? 0.45, wS = opts.wSuction ?? 0.35, wH = opts.wHeight ?? 0.2;

  const cache = buildTriCache(mesh);
  const n = cache.area.length;
  const candidates: OrientationScore[] = [];
  let count = 0;
  const total = Math.round(180 / step) * Math.round(180 / step) + 1;

  for (let rx = -90; rx <= 90; rx += step) {
    for (let ry = 0; ry < 180; ry += step) {
      const r = rotCache(cache, (rx * Math.PI) / 180, (ry * Math.PI) / 180);
      let overhang = 0;
      let zMin = Infinity, zMax = -Infinity, xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
      for (let t = 0; t < n; t++) {
        if (r.nz[t] < crit) overhang += cache.area[t];
        const z = r.cz[t], x = r.cx[t], y = r.cy[t];
        if (z < zMin) zMin = z; if (z > zMax) zMax = z;
        if (x < xMin) xMin = x; if (x > xMax) xMax = x;
        if (y < yMin) yMin = y; if (y > yMax) yMax = y;
      }
      candidates.push({
        rotX: rx, rotY: ry, cost: 0,
        overhangArea: overhang,
        suctionArea: 0,
        supportedContactEstimate: 0,
        bboxHeight: zMax - zMin,
        bboxFootprint: (xMax - xMin) * (yMax - yMin),
      });
      count++;
      opts.onProgress?.(Math.round((count / total) * 60));
    }
  }

  // 粗筛前 8 名做吸盘评估（旋转后的位置用于射线：这里直接变换网格副本）
  const shortlist = [...candidates].sort((a, b) => a.overhangArea - b.overhangArea).slice(0, 8);
  shortlist.forEach((sc, i) => {
    const rotated = mesh.positions.slice();
    rotateX(rotated, (sc.rotX * Math.PI) / 180);
    rotateY(rotated, (sc.rotY * Math.PI) / 180);
    const rotMesh: MeshData = { positions: rotated, indices: mesh.indices };
    const rc = rotCache(buildTriCache(rotMesh), 0, 0);
    sc.suctionArea = suctionArea(rotMesh, rc);
    opts.onProgress?.(60 + Math.round(((i + 1) / shortlist.length) * 40));
  });

  // 归一化打分
  const maxO = Math.max(...candidates.map(c => c.overhangArea), 1);
  const maxS = Math.max(...shortlist.map(c => c.suctionArea), 1);
  const maxH = Math.max(...candidates.map(c => c.bboxHeight), 1);
  for (const c of candidates) {
    const sNorm = shortlist.includes(c) ? c.suctionArea / maxS : 1; // 未细评的按最差计，避免漏选
    c.cost = wO * (c.overhangArea / maxO) + wS * sNorm + wH * (c.bboxHeight / maxH);
    c.supportedContactEstimate = Math.ceil(c.overhangArea / 4); // 粗估，真实值由支撑模块给出
  }
  const scores = candidates.sort((a, b) => a.cost - b.cost);
  return { scores, best: scores[0] };
}

/** 将选定姿态应用到网格并落到构建板（z=0，XY 居中） */
export function applyOrientation(mesh: MeshData, rotXDeg: number, rotYDeg: number): MeshData {
  const positions = mesh.positions.slice();
  rotateX(positions, (rotXDeg * Math.PI) / 180);
  rotateY(positions, (rotYDeg * Math.PI) / 180);
  const b = bbox(positions);
  const sx = -(b.min[0] + b.max[0]) / 2;
  const sy = -(b.min[1] + b.max[1]) / 2;
  const sz = -b.min[2];
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] += sx;
    positions[i + 1] += sy;
    positions[i + 2] += sz;
  }
  return { positions, indices: mesh.indices, name: mesh.name };
}

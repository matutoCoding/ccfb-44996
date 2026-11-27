import type { MeshData, SliceIsland, SliceLayer, SliceLoop, SliceParams, SliceResult, SupportStructure } from './types';
import { bbox, polygonArea2, signedVolume6 } from './math3d';

const WELD_EPS = 1e-5;

interface ActiveTri {
  tri: number;
  zMin: number;
  zMax: number;
}

/** 有向截面线段 */
interface Seg {
  x1: number; y1: number; x2: number; y2: number;
}

function sliceOnePlane(mesh: MeshData, active: ActiveTri[], z: number): Seg[] {
  const { positions: p, indices: idx } = mesh;
  const segs: Seg[] = [];
  for (const at of active) {
    const t = at.tri;
    const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
    const ax = p[ia * 3], ay = p[ia * 3 + 1], az = p[ia * 3 + 2];
    const bx = p[ib * 3], by = p[ib * 3 + 1], bz = p[ib * 3 + 2];
    const cx = p[ic * 3], cy = p[ic * 3 + 1], cz = p[ic * 3 + 2];
    // 顶点相对平面的高度
    const da = az - z, db = bz - z, dc = cz - z;
    const pts: Array<[number, number]> = [];
    // 半开区间规则：du>0 且 dv<=0，或 du<=0 且 dv>0，保证共享边的两个三角形
    // 在任意层都得到同一个交点（包括平面恰好过顶点的情形，且每三角形恰 2 交点）
    const edge = (ux: number, uy: number, du: number, vx: number, vy: number, dv: number) => {
      if ((du > 0 && dv <= 0) || (du <= 0 && dv > 0)) {
        const t0 = du / (du - dv);
        pts.push([ux + (vx - ux) * t0, uy + (vy - uy) * t0]);
      }
    };
    edge(ax, ay, da, bx, by, db);
    edge(bx, by, db, cx, cy, dc);
    edge(cx, cy, dc, ax, ay, da);
    if (pts.length >= 2) {
      // 有向：使线段左侧为实体内部（沿三角形逆时针方向的截线）
      segs.push({ x1: pts[0][0], y1: pts[0][1], x2: pts[1][0], y2: pts[1][1] });
    }
  }
  return segs;
}

/** 端点焊接：空间哈希 + 距离判定，容差内的截面点归一（STL 分离顶点也能闭合） */
class PointWelder {
  private cells = new Map<string, number[]>();
  coords: number[] = [];
  private tol: number;
  constructor(tol = 1e-4) { this.tol = tol; }
  private key(cx: number, cy: number) { return `${cx}|${cy}`; }
  get(x: number, y: number): number {
    const cx = Math.floor(x / this.tol), cy = Math.floor(y / this.tol);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const arr = this.cells.get(this.key(cx + dx, cy + dy));
      if (!arr) continue;
      for (const id of arr) {
        const px = this.coords[id * 2], py = this.coords[id * 2 + 1];
        if (Math.hypot(px - x, py - y) <= this.tol) return id;
      }
    }
    const id = this.coords.length / 2;
    this.coords.push(x, y);
    const k = this.key(cx, cy);
    let arr = this.cells.get(k);
    if (!arr) { arr = []; this.cells.set(k, arr); }
    arr.push(id);
    return id;
  }
  point(id: number): [number, number] { return [this.coords[id * 2], this.coords[id * 2 + 1]]; }
}

/**
 * 把截面线段拼成闭合环（与三角形绕序完全无关）。
 * 重叠壳相交会产生非流形节点（一点 2k 条无向边，k>1）。
 * 策略：所有线段视为无向边并焊接端点；每个节点把关联半边按方向角排序，
 * 相邻半边两两配对（0-1, 2-3, …），等价于在交点处把交叉轮廓解绕；
 * 再沿配对关系走回起点。奇数度节点只可能来自真实开口网格，计为坏环。
 */
function weldLoops(segs: Seg[], welder: PointWelder): { loops: SliceLoop[]; broken: number } {
  const edges: Array<[number, number]> = [];
  const incident = new Map<number, number[]>(); // 节点 → 边 id
  const addIncident = (node: number, eid: number) => {
    let arr = incident.get(node); if (!arr) { arr = []; incident.set(node, arr); } arr.push(eid);
  };
  for (const s of segs) {
    const a = welder.get(s.x1, s.y1), b = welder.get(s.x2, s.y2);
    if (a === b) continue;
    const eid = edges.length;
    edges.push([a, b]);
    addIncident(a, eid);
    addIncident(b, eid);
  }

  // 配对表：从 (边 eid, 当前所在节点 node) 出发，下一条边 id；用 eid*2+端序 编码
  // endCode: eid*2 = 从 edges[eid][0] 侧，eid*2+1 = 从 [1] 侧
  const pairNext = new Map<number, number>(); // 当前端码 → 下一条边 id
  const pairNode = new Map<number, number>(); // 下一条边所在的另一端节点
  const angleFrom = (node: number, eid: number) => {
    const [a, b] = edges[eid];
    const other = a === node ? b : a;
    return Math.atan2(welder.coords[other * 2 + 1] - welder.coords[node * 2 + 1],
                      welder.coords[other * 2] - welder.coords[node * 2]);
  };
  for (const [node, eids] of incident) {
    const sorted = [...eids].sort((e1, e2) => angleFrom(node, e1) - angleFrom(node, e2));
    // 相邻配对：sorted[0]-sorted[1], sorted[2]-sorted[3] ...
    for (let k = 0; k + 1 < sorted.length; k += 2) {
      const eA = sorted[k], eB = sorted[k + 1];
      // 从 eA 的 node 端进入，应从 eB 离开 node；记录双向
      const codeA = eA * 2 + (edges[eA][0] === node ? 0 : 1);
      const codeB = eB * 2 + (edges[eB][0] === node ? 0 : 1);
      const otherB = edges[eB][0] === node ? edges[eB][1] : edges[eB][0];
      const otherA = edges[eA][0] === node ? edges[eA][1] : edges[eA][0];
      pairNext.set(codeA, eB); pairNode.set(codeA, otherB);
      pairNext.set(codeB, eA); pairNode.set(codeB, otherA);
    }
  }

  const used = new Uint8Array(edges.length);
  const loops: SliceLoop[] = [];
  let broken = 0;

  for (let e0 = 0; e0 < edges.length; e0++) {
    if (used[e0]) continue;
    const chain: number[] = [];
    let curEdge = e0;
    // 起点：取 e0 的 0 端
    let curNode = edges[e0][0];
    chain.push(curNode);
    let guard = 0;
    let closed = false;
    while (guard++ < edges.length + 2) {
      used[curEdge] = 1;
      const [a, b] = edges[curEdge];
      const nextNode = a === curNode ? b : a;
      chain.push(nextNode);
      if (nextNode === edges[e0][0]) { closed = true; break; }
      const code = curEdge * 2 + (edges[curEdge][0] === nextNode ? 0 : 1);
      const nx = pairNext.get(code);
      if (nx === undefined || used[nx]) break;
      curEdge = nx;
      curNode = nextNode;
    }
    if (!closed) broken++;
    const n = closed ? chain.length - 1 : chain.length;
    if (n < 3) continue;
    const points = new Float32Array(n * 2);
    const all = welder.coords;
    for (let i = 0; i < n; i++) {
      points[i * 2] = all[chain[i] * 2];
      points[i * 2 + 1] = all[chain[i] * 2 + 1];
    }
    loops.push({ points, isHole: false, island: -1 });
  }
  return { loops, broken };
}

/**
 * 按包含层级判定外轮廓/孔（与三角形绕序完全无关）：
 * 1. 每环取轴对齐包围盒；
 * 2. 环 A 被 B 包含 ⇔ A 包围盒在 B 内 且 A 任一顶点在 B 多边形内；
 * 3. 直接父环 = 包含 A 的最小环；父链长度奇偶决定孔/外轮廓。
 */
function classifyLoops(loops: SliceLoop[]): void {
  const boxes = loops.map(l => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < l.points.length; i += 2) {
      const x = l.points[i], y = l.points[i + 1];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY };
  });
  const boxInside = (i: number, j: number) =>
    boxes[i].minX >= boxes[j].minX - 1e-7 && boxes[i].maxX <= boxes[j].maxX + 1e-7 &&
    boxes[i].minY >= boxes[j].minY - 1e-7 && boxes[i].maxY <= boxes[j].maxY + 1e-7;

  for (let i = 0; i < loops.length; i++) {
    // 找直接父环：所有包含 i 的环中包围盒面积最小的
    let parent = -1;
    let parentArea = Infinity;
    for (let j = 0; j < loops.length; j++) {
      if (i === j || !boxInside(i, j)) continue;
      const vx = loops[i].points[0], vy = loops[i].points[1];
      if (!loopContains(loops[j], vx, vy)) continue;
      const area = (boxes[j].maxX - boxes[j].minX) * (boxes[j].maxY - boxes[j].minY);
      if (area < parentArea) { parentArea = area; parent = j; }
    }
    // 沿父链数深度
    let depth = 0, cur = parent, guard = 0;
    while (cur >= 0 && guard++ < loops.length + 1) {
      depth++;
      // 父环的父环需重算（缓存到数组避免重复）
      let gp = -1, gpArea = Infinity;
      const k = cur;
      for (let j = 0; j < loops.length; j++) {
        if (k === j || !boxInside(k, j)) continue;
        if (!loopContains(loops[j], loops[k].points[0], loops[k].points[1])) continue;
        const area = (boxes[j].maxX - boxes[j].minX) * (boxes[j].maxY - boxes[j].minY);
        if (area < gpArea) { gpArea = area; gp = j; }
      }
      cur = gp;
    }
    loops[i].isHole = depth % 2 === 1; // 深度 0=外轮廓，1=孔，2=外轮廓……
  }
}

/** 环之间包含关系：点在多边形内 */
function loopContains(outer: SliceLoop, x: number, y: number): boolean {
  const poly = outer.points;
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

interface GridImage {
  width: number; height: number; scale: number; ox: number; oy: number;
  solid: Uint8Array;
  support: Uint8Array;
  unsupported: Uint8Array;
}

/** 栅格化环并做洪水填充，输出实体/支撑/未支撑三张掩膜与孤岛列表 */
function rasterizeAndFlood(
  loops: SliceLoop[],
  supportCircles: Array<[number, number, number]>,
  params: SliceParams,
  bminX: number, bminY: number, bmaxX: number, bmaxY: number,
): { image: GridImage; islands: SliceIsland[]; area: number; perimeter: number; unsupportedArea: number; supportArea: number } {
  const scale = params.gridResolution;
  const width = Math.max(2, Math.ceil((bmaxX - bminX) / scale) + 2);
  const height = Math.max(2, Math.ceil((bmaxY - bminY) / scale) + 2);
  const ox = bminX - scale, oy = bminY - scale;
  const solid = new Uint8Array(width * height);
  const supportMask = new Uint8Array(width * height);

  // 1) 实体：扫描线填充所有环，用环绕数奇偶判定（天然支持孔）
  for (let row = 0; row < height; row++) {
    const y = oy + (row + 0.5) * scale;
    const xs: number[] = [];
    for (const loop of loops) {
      const poly = loop.points;
      for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
        const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
        if ((yi > y) !== (yj > y)) xs.push(xi + ((xj - xi) * (y - yi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.floor((xs[k] - ox) / scale));
      const c1 = Math.min(width - 1, Math.floor((xs[k + 1] - ox) / scale));
      for (let col = c0; col <= c1; col++) solid[row * width + col] = 1;
    }
  }

  // 2) 支撑圆覆盖
  for (const [cx, cy, r] of supportCircles) {
    const rPx = Math.max(1, r / scale);
    const c0 = Math.max(0, Math.floor((cx - r - ox) / scale)), c1 = Math.min(width - 1, Math.ceil((cx + r - ox) / scale));
    const r0 = Math.max(0, Math.floor((cy - r - oy) / scale)), r1 = Math.min(height - 1, Math.ceil((cy + r - oy) / scale));
    for (let row = r0; row <= r1; row++) {
      const py = oy + (row + 0.5) * scale;
      for (let col = c0; col <= c1; col++) {
        const px = ox + (col + 0.5) * scale;
        if ((px - cx) ** 2 + (py - cy) ** 2 <= r * r) supportMask[row * width + col] = 1;
      }
    }
  }

  // 3) 洪水填充实体连通域 = 孤岛（4 邻域）
  const labels = new Int32Array(width * height).fill(-1);
  void labels;
  const islands: SliceIsland[] = [];
  const stack: number[] = [];
  let label = 0;
  for (let i = 0; i < solid.length; i++) {
    if (solid[i] !== 1 || labels[i] !== -1) continue;
    labels[i] = label;
    stack.length = 0;
    stack.push(i);
    let cells = 0, supportedCells = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, sumX = 0, sumY = 0;
    const loopSet = new Set<number>();
    while (stack.length) {
      const id = stack.pop()!;
      cells++;
      const col = id % width, row = (id / width) | 0;
      const wx = ox + (col + 0.5) * scale, wy = oy + (row + 0.5) * scale;
      if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
      sumX += wx; sumY += wy;
      if (supportMask[id]) supportedCells++;
      // 邻域
      if (col > 0) { const n = id - 1; if (solid[n] && labels[n] === -1) { labels[n] = label; stack.push(n); } }
      if (col < width - 1) { const n = id + 1; if (solid[n] && labels[n] === -1) { labels[n] = label; stack.push(n); } }
      if (row > 0) { const n = id - width; if (solid[n] && labels[n] === -1) { labels[n] = label; stack.push(n); } }
      if (row < height - 1) { const n = id + width; if (solid[n] && labels[n] === -1) { labels[n] = label; stack.push(n); } }
    }
    // 关联环：重心落在哪些环内
    const ccx = sumX / cells, ccy = sumY / cells;
    loops.forEach((loop, li) => { if (loopContains(loop, ccx, ccy)) loopSet.add(li); });
    const supportedRatio = supportedCells / cells;
    islands.push({
      id: label,
      area: cells * scale * scale,
      minX, minY, maxX, maxY,
      cx: ccx, cy: ccy,
      supported: supportedRatio >= 0.25,
      unsupportedReason: supportedRatio < 0.25 ? `支撑覆盖率仅 ${(supportedRatio * 100).toFixed(1)}%` : undefined,
      loops: [...loopSet],
    });
    label++;
  }

  // 4) 未支撑实体掩膜（仅实体且无支撑覆盖；贴板 z≈0 层视为天然托底）
  const unsupported = new Uint8Array(width * height);
  let unsupportedCells = 0, supportCells = 0;
  for (let i = 0; i < solid.length; i++) {
    if (supportMask[i]) supportCells++;
    if (solid[i] && !supportMask[i]) { unsupported[i] = 1; unsupportedCells++; }
  }

  // 5) 精确面积/周长（矢量环，不依赖栅格）
  let area = 0, perimeter = 0;
  for (const loop of loops) {
    const a = Math.abs(polygonArea2(loop.points));
    area += loop.isHole ? -a : a;
    const poly = loop.points;
    for (let i = 0; i < poly.length; i += 2) {
      const j = (i + 2) % poly.length;
      perimeter += Math.hypot(poly[j] - poly[i], poly[j + 1] - poly[i + 1]);
    }
  }

  return {
    image: { width, height, scale, ox, oy, solid, support: supportMask, unsupported },
    islands,
    area: Math.max(0, area),
    perimeter,
    unsupportedArea: unsupportedCells * scale * scale,
    supportArea: supportCells * scale * scale,
  };
}

function encodeRLE(mask: Uint8Array, width: number, height: number): number[] {
  // 逐行行程编码，每行以 -1 行首标记开头，随后是 [start, len, ...]（值为 1 的段）
  const runs: number[] = [];
  for (let row = 0; row < height; row++) {
    runs.push(-1);
    const base = row * width;
    let col = 0;
    while (col < width) {
      if (mask[base + col] === 1) {
        const start = col;
        while (col < width && mask[base + col] === 1) col++;
        runs.push(start, col - start);
      } else col++;
    }
  }
  return runs;
}

/** 支撑在该 z 层的截面圆：扫描所有跨越该层的段，线性插值半径 */
function supportCirclesAt(structure: SupportStructure | undefined, z: number): Array<[number, number, number]> {
  if (!structure) return [];
  const out: Array<[number, number, number]> = [];
  const eps = 1e-6;
  for (const s of structure.segments) {
    const z0 = Math.min(s.az, s.bz), z1 = Math.max(s.az, s.bz);
    if (z < z0 - eps || z > z1 + eps) continue;
    const t = z1 === z0 ? 0 : (z - z0) / (z1 - z0);
    const x = s.ax + (s.bx - s.ax) * t;
    const y = s.ay + (s.by - s.ay) * t;
    const r = s.rA + (s.rB - s.rA) * t;
    out.push([x, y, r]);
  }
  return out;
}

export interface SliceOptions {
  params: SliceParams;
  supports?: SupportStructure;
  onProgress?: (pct: number, layer: number, total: number) => void;
}

/**
 * 主切片流程。
 * 关键正确性：
 * 1. 活动三角形按 zMin 分桶、zMax 淘汰，每层只处理跨层三角形；
 * 2. 截线端点焊接成环，坏环计数上报；
 * 3. 孤岛由栅格洪水填充给出，未支撑覆盖率 <25% 标红；
 * 4. 切片积分体积与网格有符号体积交叉校验。
 */
export function sliceMesh(mesh: MeshData, opts: SliceOptions): SliceResult {
  const { params } = opts;
  const b = bbox(mesh.positions);
  const zMin = b.min[2], zMax = b.max[2];
  const layerCount = Math.max(1, Math.ceil((zMax - zMin) / params.layerHeight));
  const triCount = mesh.indices.length / 3;

  // 三角形 z 范围 + 分桶
  const tris: ActiveTri[] = new Array(triCount);
  const buckets = new Map<number, ActiveTri[]>();
  for (let t = 0; t < triCount; t++) {
    const ia = mesh.indices[t * 3] * 3, ib = mesh.indices[t * 3 + 1] * 3, ic = mesh.indices[t * 3 + 2] * 3;
    const p = mesh.positions;
    const lo = Math.min(p[ia + 2], p[ib + 2], p[ic + 2]);
    const hi = Math.max(p[ia + 2], p[ib + 2], p[ic + 2]);
    const at: ActiveTri = { tri: t, zMin: lo, zMax: hi };
    tris[t] = at;
    const bucket = Math.floor((lo - zMin) / params.layerHeight);
    let arr = buckets.get(bucket);
    if (!arr) { arr = []; buckets.set(bucket, arr); }
    arr.push(at);
  }

  const layers: SliceLayer[] = [];
  let active: ActiveTri[] = [];
  let totalVolume = 0;
  let totalSupportVolume = 0;
  let maxPeel = -1, maxPeelLayer = 0;
  let totalBroken = 0;

  for (let L = 0; L < layerCount; L++) {
    const z = zMin + (L + 0.5) * params.layerHeight;
    const add = buckets.get(L);
    if (add) active = active.concat(add);
    active = active.filter(at => at.zMax >= z); // 淘汰
    // 按 zMax 排序可加速 filter，但 filter 已是线性；保持简单

    const segs = sliceOnePlane(mesh, active, z);
    const welder = new PointWelder();
    const { loops, broken } = weldLoops(segs, welder);
    classifyLoops(loops);
    totalBroken += broken;

    const circles = supportCirclesAt(opts.supports, z);
    const pad = params.gridResolution * 2;
    const r = rasterizeAndFlood(
      loops, circles, params,
      b.min[0] - pad, b.min[1] - pad, b.max[0] + pad, b.max[1] + pad,
    );
    // 把孤岛编号写回环
    for (const isl of r.islands) for (const li of isl.loops) loops[li].island = isl.id;

    const onPlate = z - zMin <= params.layerHeight * 1.5;
    // 剥离力：面积项（含大截面吸盘惩罚）+ 周长项；贴底层不受剥离影响
    const bigAreaFactor = 1 + params.suctionPenalty * Math.min(1, r.area / 400);
    const peelForce = onPlate ? 0
      : params.peelForcePerArea * r.area * bigAreaFactor + params.peelForcePerPerimeter * r.perimeter;
    if (peelForce > maxPeel) { maxPeel = peelForce; maxPeelLayer = L; }

    const areaWithSupports = r.area + r.supportArea;
    totalVolume += r.area * params.layerHeight;
    totalSupportVolume += r.supportArea * params.layerHeight;

    const layer: SliceLayer = {
      index: L,
      z,
      loops,
      islands: r.islands,
      area: r.area,
      perimeter: r.perimeter,
      peelForce,
      areaWithSupports,
      unsupportedArea: onPlate ? 0 : r.unsupportedArea,
    };
    if (params.generateDiag) {
      layer.diagImage = {
        width: r.image.width, height: r.image.height, scale: r.image.scale, ox: r.image.ox, oy: r.image.oy,
        solidRLE: encodeRLE(r.image.solid, r.image.width, r.image.height),
        supportRLE: encodeRLE(r.image.support, r.image.width, r.image.height),
        unsupportedRLE: onPlate ? [] : encodeRLE(r.image.unsupported, r.image.width, r.image.height),
      };
    }
    layers.push(layer);
    opts.onProgress?.(Math.round(((L + 1) / layerCount) * 100), L + 1, layerCount);
  }

  const meshVol = Math.abs(signedVolume6(mesh.positions, mesh.indices) / 6);
  const volumeCheckError = meshVol > 0 ? Math.abs(totalVolume - meshVol) / meshVol : 0;

  return {
    layerHeight: params.layerHeight,
    layerCount,
    layers,
    totalVolume,
    supportVolume: totalSupportVolume,
    meshVolume: meshVol,
    volumeCheckError,
    brokenLoops: totalBroken,
    bbox: {
      min: { x: b.min[0], y: b.min[1], z: b.min[2] },
      max: { x: b.max[0], y: b.max[1], z: b.max[2] },
    },
    maxPeelLayer,
  };
}

/** 打印时间与耗材估算 */
export function estimatePrint(
  slice: SliceResult,
  resin: {
    normalExposureSec: number; bottomExposureSec: number; bottomLayers: number;
    liftMm: number; liftSpeedMmPerMin: number; retractSpeedMmPerMin: number; layerOverheadSec: number;
    density: number; shrinkagePercent: number; costPerKg: number;
  },
  copies: number,
): { timeSec: number; massG: number; costYuan: number; shrinkCompensation: number } {
  const n = slice.layerCount;
  const bottom = Math.min(resin.bottomLayers, n);
  const liftTime = (resin.liftMm / resin.liftSpeedMmPerMin) * 60;
  const retractTime = (resin.liftMm / resin.retractSpeedMmPerMin) * 60;
  const motion = liftTime + retractTime + resin.layerOverheadSec;
  const timeSec = copies * (
    bottom * (resin.bottomExposureSec + motion) +
    (n - bottom) * (resin.normalExposureSec + motion)
  );
  const volCm3 = (slice.totalVolume + slice.supportVolume) / 1000;
  const massG = volCm3 * resin.density * copies;
  const costYuan = (massG / 1000) * resin.costPerKg;
  return {
    timeSec,
    massG,
    costYuan,
    shrinkCompensation: 1 + resin.shrinkagePercent / 100,
  };
}

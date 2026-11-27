import type { MeshData } from './types';

interface Builder {
  positions: number[];
  indices: number[];
}

function builder(): Builder { return { positions: [], indices: [] }; }
function addVertex(b: Builder, x: number, y: number, z: number): number {
  b.positions.push(x, y, z);
  return b.positions.length / 3 - 1;
}
function toMesh(b: Builder, name?: string): MeshData {
  return { positions: Float32Array.from(b.positions), indices: Uint32Array.from(b.indices), name };
}

/** UV 球（两极三角扇 + 经纬四边），法线天然朝外 */
function uvSphere(b: Builder, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, segU: number, segV: number): void {
  const base = b.positions.length / 3;
  for (let v = 0; v <= segV; v++) {
    const phi = (v / segV) * Math.PI; // 0=北极
    for (let u = 0; u <= segU; u++) {
      const theta = (u / segU) * Math.PI * 2;
      addVertex(b, cx + rx * Math.sin(phi) * Math.cos(theta), cy + ry * Math.sin(phi) * Math.sin(theta), cz + rz * Math.cos(phi));
    }
  }
  const row = segU + 1;
  for (let v = 0; v < segV; v++) {
    for (let u = 0; u < segU; u++) {
      const a = base + v * row + u, bb = a + 1, c = a + row, d = c + 1;
      if (v > 0) b.indices.push(a, c, bb);
      if (v < segV - 1) b.indices.push(bb, c, d);
    }
  }
}

/** 车削体（绕 Z 轴），rings: [z, 半径][]，保证封盖水密 */
function lathe(b: Builder, rings: Array<[number, number]>, seg: number): void {
  const base = b.positions.length / 3;
  for (const [z, r] of rings) {
    for (let u = 0; u < seg; u++) {
      const theta = (u / seg) * Math.PI * 2;
      addVertex(b, r * Math.cos(theta), r * Math.sin(theta), z);
    }
  }
  for (let v = 0; v < rings.length - 1; v++) {
    for (let u = 0; u < seg; u++) {
      const a = base + v * seg + u;
      const bb = base + v * seg + ((u + 1) % seg);
      const c = base + (v + 1) * seg + u;
      const d = base + (v + 1) * seg + ((u + 1) % seg);
      // 法线朝外：e_z × e_θ = -e_r，故绕序取 (a,bb,c)
      b.indices.push(a, bb, c, bb, d, c);
    }
  }
  // 底盖（朝下）与顶盖（朝上）
  const bottomCenter = addVertex(b, 0, 0, rings[0][0]);
  for (let u = 0; u < seg; u++) b.indices.push(bottomCenter, base + ((u + 1) % seg), base + u);
  const topBase = base + (rings.length - 1) * seg;
  const topCenter = addVertex(b, 0, 0, rings[rings.length - 1][0]);
  for (let u = 0; u < seg; u++) b.indices.push(topCenter, topBase + u, topBase + ((u + 1) % seg));
}

/** 立方体（12 三角形，法线朝外） */
function box(b: Builder, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number): void {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  const base = b.positions.length / 3;
  const corners: Array<[number, number, number]> = [
    [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz], [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
    [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz], [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
  ];
  for (const c of corners) addVertex(b, ...c);
  const faces: Array<[number, number, number]> = [
    [0, 3, 2], [0, 2, 1], // 底 -Z
    [4, 5, 6], [4, 6, 7], // 顶 +Z
    [0, 1, 5], [0, 5, 4], // -Y
    [2, 3, 7], [2, 7, 6], // +Y
    [1, 2, 6], [1, 6, 5], // +X
    [0, 4, 7], [0, 7, 3], // -X
  ];
  for (const f of faces) b.indices.push(base + f[0], base + f[1], base + f[2]);
}

/**
 * 带悬垂的人像胸像：
 * - 头（球）+ 鼻子（水平突出，底面朝下 → 悬垂）
 * - 双耳（侧向突出，下半悬垂）
 * - 下巴/下颌（朝下区域）
 * - 肩膀外沿（朝下三角面）
 * 全部水密并集由多体相交组成（视觉与分析用途，重叠体不影响切片/体积判定）。
 */
export function makeBust(seg = 48): MeshData {
  const b = builder();
  // 躯干+脖子：车削轮廓（肩宽 → 收腰 → 颈）
  lathe(b, [
    [0, 7], [2, 7.2], [6, 6.4], [10, 5.2], [12.5, 3.2], [13.5, 1.7], // 身体到脖子
    [15.5, 1.7], [16, 2.2],
  ], seg);
  // 头部
  uvSphere(b, 0, 0, 20.5, 3.4, 3.2, 4.2, seg, Math.floor(seg / 2));
  // 鼻子：水平前伸（+Y），底面朝下形成悬垂
  uvSphere(b, 0, 3.0, 20.2, 0.85, 1.5, 0.75, Math.floor(seg / 2), Math.floor(seg / 4));
  // 耳朵：左右侧向突出
  uvSphere(b, 3.3, 0, 20.8, 0.55, 0.9, 1.2, Math.floor(seg / 2), Math.floor(seg / 4));
  uvSphere(b, -3.3, 0, 20.8, 0.55, 0.9, 1.2, Math.floor(seg / 2), Math.floor(seg / 4));
  // 下巴块（朝下悬垂面）
  uvSphere(b, 0, 1.6, 17.4, 1.7, 1.4, 0.9, Math.floor(seg / 2), Math.floor(seg / 4));
  // 肩膀两端加球，做出肩底朝下悬垂
  uvSphere(b, 6.4, 0, 9.8, 1.6, 1.6, 1.4, Math.floor(seg / 2), Math.floor(seg / 4));
  uvSphere(b, -6.4, 0, 9.8, 1.6, 1.6, 1.4, Math.floor(seg / 2), Math.floor(seg / 4));
  return toMesh(b, '带悬垂人像胸像');
}

/**
 * 牙模（马蹄形牙弓 + 牙齿）。
 * 牙龈用沿马蹄曲线扫掠的椭圆截面，14 颗牙齿沿曲线均布，
 * 每颗牙为带锥度的车削小体；整体是多封闭壳（牙齿与牙龈相交）。
 */
export function makeDentalModel(seg = 40): MeshData {
  const b = builder();
  const archR = 12;
  // 马蹄牙龈底座：扫掠，theta 从 20° 到 340°（前侧留口）
  const path: Array<[number, number]> = [];
  const start = (25 * Math.PI) / 180, end = (335 * Math.PI) / 180;
  const steps = 36;
  for (let i = 0; i <= steps; i++) {
    const t = start + (end - start) * (i / steps);
    path.push([archR * Math.cos(t), archR * Math.sin(t)]);
  }
  sweepTube(b, path, 3.4, 2.6, 3.2, seg, true);

  // 14 颗牙（每侧 7），沿牙弓布置
  const toothCount = 14;
  for (let i = 0; i < toothCount; i++) {
    const t = start + (end - start) * ((i + 0.5) / toothCount);
    const x = archR * Math.cos(t), y = archR * Math.sin(t);
    const big = i === 6 || i === 7; // 门牙
    const r = big ? 1.5 : 1.15;
    const h = big ? 4.2 : 3.4;
    const tb = builder();
    lathe(tb, [[0, r * 0.85], [0.6, r], [h * 0.55, r * 0.92], [h, r * 0.45], [h + 0.25, 0.05]], Math.floor(seg / 2));
    // 放到牙弓上，沿径向倾斜少许
    translate(tb, x, y, 2.4);
    merge(b, tb);
  }
  return toMesh(b, '牙模');
}

/** 沿 2D 路径扫掠椭圆管（带端盖，水密） */
function sweepTube(b: Builder, path: Array<[number, number]>, rx: number, ry: number, rz: number, seg: number, capped: boolean): void {
  const base = b.positions.length / 3;
  for (let i = 0; i < path.length; i++) {
    const [px, py] = path[i];
    const prev = path[Math.max(0, i - 1)], next = path[Math.min(path.length - 1, i + 1)];
    const tx = next[0] - prev[0], ty = next[1] - prev[1];
    const tl = Math.hypot(tx, ty) || 1;
    const nx = ty / tl, ny = -tx / tl; // 法向
    for (let u = 0; u < seg; u++) {
      const a = (u / seg) * Math.PI * 2;
      addVertex(b, px + nx * rx * Math.cos(a), py + ny * ry * Math.cos(a), rz * Math.sin(a));
    }
  }
  for (let i = 0; i < path.length - 1; i++) {
    for (let u = 0; u < seg; u++) {
      const a0 = base + i * seg + u, a1 = base + i * seg + ((u + 1) % seg);
      const c0 = base + (i + 1) * seg + u, c1 = base + (i + 1) * seg + ((u + 1) % seg);
      b.indices.push(a0, c0, a1, a1, c0, c1);
    }
  }
  if (capped) {
    // 起点端盖朝 -T，终点端盖朝 +T
    const cStart = addVertex(b, path[0][0], path[0][1], 0);
    for (let u = 0; u < seg; u++) b.indices.push(cStart, base + u, base + ((u + 1) % seg));
    const endBase = base + (path.length - 1) * seg;
    const cEnd = addVertex(b, path[path.length - 1][0], path[path.length - 1][1], 0);
    for (let u = 0; u < seg; u++) b.indices.push(cEnd, endBase + ((u + 1) % seg), endBase + u);
  }
}

function translate(b: Builder, dx: number, dy: number, dz: number): void {
  for (let i = 0; i < b.positions.length; i += 3) {
    b.positions[i] += dx; b.positions[i + 1] += dy; b.positions[i + 2] += dz;
  }
}
function merge(dst: Builder, src: Builder): void {
  const off = dst.positions.length / 3;
  dst.positions.push(...src.positions);
  for (const ix of src.indices) dst.indices.push(ix + off);
}

/**
 * 空心件：外壳（带开盖内腔的杯体）—— 外壳与内腔两套车削面在杯口焊合，
 * 真正的封闭空腔（吸盘效应测试对象），并带一个侧耳悬垂。
 */
export function makeHollowPart(seg = 48): MeshData {
  const b = builder();
  // 外轮廓（底→口沿）
  const outer: Array<[number, number]> = [[0, 0], [0.6, 4.5], [3, 5], [10, 5], [12, 4.4], [12.4, 4.6]];
  // 内轮廓（口沿内腔→内底），壁厚 1.2
  const inner: Array<[number, number]> = [[12.4, 3.4], [11.4, 3.2], [9.6, 3.8], [2.4, 3.8], [1.8, 3.3], [1.8, 0]];
  const base = b.positions.length / 3;
  const rings = [...outer, ...inner];
  for (const [z, r] of rings) {
    for (let u = 0; u < seg; u++) {
      const theta = (u / seg) * Math.PI * 2;
      addVertex(b, r * Math.cos(theta), r * Math.sin(theta), z);
    }
  }
  for (let v = 0; v < rings.length - 1; v++) {
    const outward = v < outer.length - 1;
    for (let u = 0; u < seg; u++) {
      const a = base + v * seg + u;
      const bb = base + v * seg + ((u + 1) % seg);
      const c = base + (v + 1) * seg + u;
      const d = base + (v + 1) * seg + ((u + 1) % seg);
      if (outward) b.indices.push(a, bb, c, bb, d, c); // 外壁朝外
      else b.indices.push(a, c, bb, bb, c, d); // 内壁朝内
    }
  }
  // 外底盖
  const bottomCenter = addVertex(b, 0, 0, 0);
  for (let u = 0; u < seg; u++) b.indices.push(bottomCenter, base + ((u + 1) % seg), base + u);
  // 内腔底盖（朝内腔方向）
  const innerBottomBase = base + (rings.length - 1) * seg;
  const innerCenter = addVertex(b, 0, 0, rings[rings.length - 1][0]);
  for (let u = 0; u < seg; u++) b.indices.push(innerCenter, innerBottomBase + u, innerBottomBase + ((u + 1) % seg));
  // 侧耳（悬垂凸缘）：水平圆环 + 实心化用扁球
  uvSphere(b, 5.6, 0, 7.5, 1.8, 1.4, 0.7, Math.floor(seg / 2), Math.floor(seg / 4));
  return toMesh(b, '空心杯体件');
}

/** 用细分参数造高面数模型（性能基准用）：球面细分到约 targetFaces 面 */
export function makeHighPolySphere(targetFaces: number): MeshData {
  const segV = Math.max(8, Math.round(Math.sqrt(targetFaces / 2)));
  const b = builder();
  uvSphere(b, 0, 0, 10, 15, 15, 15, segV * 2, segV);
  return toMesh(b, `高面数球(${(b.indices.length / 3 / 1000).toFixed(0)}k面)`);
}

export const TEST_MODEL_FACTORIES = {
  bust: makeBust,
  dental: makeDentalModel,
  hollow: makeHollowPart,
};

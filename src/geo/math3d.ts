/** 轻量向量数学，全部针对显式 number / Float32Array，避免对象分配热点。 */

export function sub(ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] {
  return [ax - bx, ay - by, az - bz];
}

export function cross(ax: number, ay: number, az: number, bx: number, by: number, bz: number): [number, number, number] {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

export function dot3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return ax * bx + ay * by + az * bz;
}

export function len3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z);
}

export function dist3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return len3(ax - bx, ay - by, az - bz);
}

export function normalize3(x: number, y: number, z: number): [number, number, number] {
  const l = len3(x, y, z) || 1;
  return [x / l, y / l, z / l];
}

/** 三角形面积 */
export function triArea(p: Float32Array, ia: number, ib: number, ic: number): number {
  const [ux, uy, uz] = sub(p[ib * 3], p[ib * 3 + 1], p[ib * 3 + 2], p[ia * 3], p[ia * 3 + 1], p[ia * 3 + 2]);
  const [vx, vy, vz] = sub(p[ic * 3], p[ic * 3 + 1], p[ic * 3 + 2], p[ia * 3], p[ia * 3 + 1], p[ia * 3 + 2]);
  const [cx, cy, cz] = cross(ux, uy, uz, vx, vy, vz);
  return len3(cx, cy, cz) * 0.5;
}

/** 三角形单位法线（逆时针面） */
export function triNormal(p: Float32Array, ia: number, ib: number, ic: number): [number, number, number] {
  const [ux, uy, uz] = sub(p[ib * 3], p[ib * 3 + 1], p[ib * 3 + 2], p[ia * 3], p[ia * 3 + 1], p[ia * 3 + 2]);
  const [vx, vy, vz] = sub(p[ic * 3], p[ic * 3 + 1], p[ic * 3 + 2], p[ia * 3], p[ia * 3 + 1], p[ia * 3 + 2]);
  return normalize3(...cross(ux, uy, uz, vx, vy, vz));
}

/** 有符号体积（六倍体积累加，散度定理） */
export function signedVolume6(p: Float32Array, idx: Uint32Array): number {
  let v = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
       - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
       + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v;
}

export function bbox(p: Float32Array): { min: [number, number, number]; max: [number, number, number] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min: min as [number, number, number], max: max as [number, number, number] };
}

/** 绕 X 轴旋转（就地，角度弧度），返回同一数组 */
export function rotateX(p: Float32Array, rad: number): Float32Array {
  const c = Math.cos(rad), s = Math.sin(rad);
  for (let i = 0; i < p.length; i += 3) {
    const y = p[i + 1], z = p[i + 2];
    p[i + 1] = y * c - z * s;
    p[i + 2] = y * s + z * c;
  }
  return p;
}

export function rotateY(p: Float32Array, rad: number): Float32Array {
  const c = Math.cos(rad), s = Math.sin(rad);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], z = p[i + 2];
    p[i] = x * c + z * s;
    p[i + 2] = -x * s + z * c;
  }
  return p;
}

/** 平移使 minZ 落到 z=0，并可选居中 XY */
export function groundToPlate(p: Float32Array, centerXY = true): Float32Array {
  const b = bbox(p);
  const sx = centerXY ? -(b.min[0] + b.max[0]) / 2 : 0;
  const sy = centerXY ? -(b.min[1] + b.max[1]) / 2 : 0;
  const sz = -b.min[2];
  for (let i = 0; i < p.length; i += 3) {
    p[i] += sx;
    p[i + 1] += sy;
    p[i + 2] += sz;
  }
  return p;
}

/** 原地施加欧拉旋转（度，顺序 Rx→Ry→Rz）后平移 */
export function transformMesh(p: Float32Array, degX: number, degY: number, degZ: number, tx = 0, ty = 0): Float32Array {
  if (degX !== 0) rotateX(p, (degX * Math.PI) / 180);
  if (degY !== 0) rotateY(p, (degY * Math.PI) / 180);
  if (degZ !== 0) {
    const r = (degZ * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1];
      p[i] = x * c - y * s;
      p[i + 1] = x * s + y * c;
    }
  }
  if (tx !== 0 || ty !== 0) for (let i = 0; i < p.length; i += 3) { p[i] += tx; p[i + 1] += ty; }
  return p;
}

/** 射线与三角形相交（Möller–Trumbore），返回 t 或 NaN；射线 o + t*d */
export function rayTri(
  ox: number, oy: number, oz: number, dx: number, dy: number, dz: number,
  p: Float32Array, ia: number, ib: number, ic: number,
): number {
  const a = ia * 3, b = ib * 3, c = ic * 3;
  const ax = p[a], ay = p[a + 1], az = p[a + 2];
  const bx = p[b], by = p[b + 1], bz = p[b + 2];
  const cx = p[c], cy = p[c + 1], cz = p[c + 2];
  const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
  const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
  const [hx, hy, hz] = cross(dx, dy, dz, e2x, e2y, e2z);
  const det = dot3(e1x, e1y, e1z, hx, hy, hz);
  if (Math.abs(det) < 1e-12) return NaN;
  const inv = 1 / det;
  const sx = ox - ax, sy = oy - ay, sz = oz - az;
  const u = dot3(sx, sy, sz, hx, hy, hz) * inv;
  if (u < 0 || u > 1) return NaN;
  const [qx, qy, qz] = cross(sx, sy, sz, e1x, e1y, e1z);
  const v = dot3(dx, dy, dz, qx, qy, qz) * inv;
  if (v < 0 || u + v > 1) return NaN;
  const t = dot3(e2x, e2y, e2z, qx, qy, qz) * inv;
  return t > 1e-9 ? t : NaN;
}

/** 点是否在 2D 多边形内（射线法），poly 为 [x0,y0,...] */
export function pointInPoly(x: number, y: number, poly: Float32Array): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1];
    const xj = poly[j], yj = poly[j + 1];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 鞋带公式有符号面积 */
export function polygonArea2(poly: Float32Array): number {
  let a = 0;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    a += poly[j] * poly[i + 1] - poly[i] * poly[j + 1];
  }
  return a * 0.5;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

import type { MeshData, ParsedModel } from './types';

/** 二进制 STL：80 字节头 + 4 字节三角数 + 每三角形 50 字节 */
function parseBinarySTL(buffer: ArrayBuffer): MeshData {
  const view = new DataView(buffer);
  const triCount = view.getUint32(80, true);
  if (84 + triCount * 50 !== buffer.byteLength) {
    throw new Error('二进制 STL 长度与三角形数不符，文件可能已损坏');
  }
  const positions = new Float32Array(triCount * 9);
  const indices = new Uint32Array(triCount * 3);
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    off += 12; // 跳过法向
    const vBase = t * 9;
    for (let k = 0; k < 9; k++) {
      positions[vBase + k] = view.getFloat32(off, true);
      off += 4;
    }
    off += 2; // 属性字节
    indices[t * 3] = t * 3;
    indices[t * 3 + 1] = t * 3 + 1;
    indices[t * 3 + 2] = t * 3 + 2;
  }
  return { positions, indices };
}

function parseASCIISTL(text: string): MeshData {
  const pos: number[] = [];
  const idx: number[] = [];
  const vertRe = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
  let m: RegExpExecArray | null;
  let v = 0;
  while ((m = vertRe.exec(text)) !== null) {
    pos.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
    idx.push(v++);
  }
  if (idx.length === 0) throw new Error('ASCII STL 中未解析到任何 vertex');
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

export function parseSTL(buffer: ArrayBuffer): ParsedModel {
  const warnings: string[] = [];
  const head = new Uint8Array(buffer, 0, Math.min(5, buffer.byteLength));
  const isAscii = head[0] === 0x73 && head[1] === 0x6f && head[2] === 0x6c && head[3] === 0x69 && head[4] === 0x64; // "solid"
  let mesh: MeshData;
  if (isAscii) {
    // 有些二进制 STL 头部也以 solid 开头，用长度校验兜底
    try {
      mesh = parseASCIISTL(new TextDecoder().decode(buffer));
    } catch {
      mesh = parseBinarySTL(buffer);
      warnings.push('solid 头但按二进制 STL 解析成功');
    }
  } else {
    mesh = parseBinarySTL(buffer);
  }
  if (mesh.indices.length === 0) throw new Error('STL 无三角形数据');
  return { mesh, warnings };
}

/** OBJ：支持 v / f（v、v/vt、v//vn、v/vt/vn）、负索引、多边形扇形三角化 */
export function parseOBJ(text: string): ParsedModel {
  const warnings: string[] = [];
  const verts: number[] = [];
  const indices: number[] = [];
  const lines = text.split(/\r?\n/);
  let ignoredFaces = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('v ')) {
      const p = line.split(/\s+/);
      verts.push(parseFloat(p[1]), parseFloat(p[2]), parseFloat(p[3] ?? '0'));
    } else if (line.startsWith('f ')) {
      const tokens = line.split(/\s+/).slice(1);
      const faceVerts: number[] = [];
      for (const tok of tokens) {
        const vStr = tok.split('/')[0];
        let vi = parseInt(vStr, 10);
        if (!Number.isFinite(vi)) continue;
        if (vi < 0) vi = verts.length / 3 + vi + 1; // OBJ 负索引
        faceVerts.push(vi - 1);
      }
      if (faceVerts.length < 3) { ignoredFaces++; continue; }
      for (let i = 1; i < faceVerts.length - 1; i++) {
        indices.push(faceVerts[0], faceVerts[i], faceVerts[i + 1]);
      }
    }
    // vt / vn / g / o / usemtl / mtllib 等忽略
  }

  if (indices.length === 0) throw new Error('OBJ 中未解析到任何面');
  if (ignoredFaces > 0) warnings.push(`忽略 ${ignoredFaces} 个顶点不足的面`);

  const positions = Float32Array.from(verts);
  const maxIndex = Math.max(...indices);
  if (maxIndex >= positions.length / 3) {
    throw new Error(`OBJ 面引用了不存在的顶点 #${maxIndex + 1}`);
  }
  return { mesh: { positions, indices: Uint32Array.from(indices) }, warnings };
}

export function parseModel(fileName: string, buffer: ArrayBuffer): ParsedModel {
  const lower = fileName.toLowerCase();
  const result = lower.endsWith('.stl') ? parseSTL(buffer)
    : lower.endsWith('.obj') ? parseOBJ(new TextDecoder().decode(buffer))
    : (() => { throw new Error(`不支持的格式：${fileName}（仅 STL / OBJ）`); })();
  result.mesh.name = fileName;
  return result;
}

/** 导出二进制 STL（用于工程外的模型交换） */
export function exportBinarySTL(mesh: MeshData): Blob {
  const { positions, indices } = mesh;
  const triCount = indices.length / 3;
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buffer);
  let off = 84;
  for (let t = 0; t < triCount; t++) {
    const ia = indices[t * 3], ib = indices[t * 3 + 1], ic = indices[t * 3 + 2];
    // 法向
    const ux = positions[ib * 3] - positions[ia * 3];
    const uy = positions[ib * 3 + 1] - positions[ia * 3 + 1];
    const uz = positions[ib * 3 + 2] - positions[ia * 3 + 2];
    const vx = positions[ic * 3] - positions[ia * 3];
    const vy = positions[ic * 3 + 1] - positions[ia * 3 + 1];
    const vz = positions[ic * 3 + 2] - positions[ia * 3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    view.setFloat32(off, nx, true); view.setFloat32(off + 4, ny, true); view.setFloat32(off + 8, nz, true);
    off += 12;
    for (const vi of [ia, ib, ic]) {
      view.setFloat32(off, positions[vi * 3], true);
      view.setFloat32(off + 4, positions[vi * 3 + 1], true);
      view.setFloat32(off + 8, positions[vi * 3 + 2], true);
      off += 12;
    }
    view.setUint16(off, 0, true);
    off += 2;
  }
  view.setUint32(80, triCount, true);
  return new Blob([buffer], { type: 'application/sla' });
}

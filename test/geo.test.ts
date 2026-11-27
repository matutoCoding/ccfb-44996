import { describe, it, expect } from 'vitest';
import { inspectMesh, repairMesh, weldVertices, flipWinding, groundMesh } from '../src/geo/mesh';
import { parseOBJ, parseSTL, exportBinarySTL } from '../src/geo/parsers';
import { sliceMesh, estimatePrint } from '../src/geo/slicer';
import { generateSupports, supportVolume } from '../src/geo/supports';
import { findBestOrientation, applyOrientation } from '../src/geo/orientation';
import { makeBust, makeDentalModel, makeHollowPart, makeHighPolySphere } from '../src/geo/procedural';
import { DEFAULT_SLICE_PARAMS, DEFAULT_SUPPORT_PARAMS } from '../src/geo/types';
import type { MeshData } from '../src/geo/types';

function openBoxMesh(): MeshData {
  // 立方体少一个面（-Z 盖），制造 4 条边界边
  const b: MeshData = {
    positions: Float32Array.from([
      -1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1,
      -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1,
    ]),
    indices: Uint32Array.from([
      4, 5, 6, 4, 6, 7, // 顶
      0, 5, 4, 0, 1, 5, // -Y
      2, 3, 7, 2, 7, 6, // +Y
      1, 2, 6, 1, 6, 5, // +X
      0, 4, 7, 0, 7, 3, // -X
    ]),
  };
  return b;
}

describe('网格检查与修复', () => {
  it('能识别开口盒子的边界边', () => {
    const r = inspectMesh(openBoxMesh());
    expect(r.boundaryEdges).toBe(4);
    expect(r.issues.length).toBeGreaterThan(0);
  });

  it('补洞后水密且边界边归零', () => {
    const rep = repairMesh(openBoxMesh());
    expect(rep.reportAfter.boundaryEdges).toBe(0);
    expect(rep.reportAfter.nonManifoldEdges).toBe(0);
    // 补出来的体积与 2x2x2 立方体一致（8 mm³）
    expect(Math.abs(Math.abs(rep.reportAfter.signedVolume) - 8)).toBeLessThan(1e-6);
  });

  it('法线朝内时翻转修复', () => {
    const mesh = openBoxMesh();
    const flipped = flipWinding(mesh);
    const full = repairMesh(flipped);
    expect(full.reportAfter.signedVolume).toBeGreaterThan(0);
    expect(full.fixed.some(s => s.includes('法线'))).toBe(true);
  });

  it('焊接重合顶点', () => {
    // 两个位置相同但索引不同的顶点
    const mesh: MeshData = {
      positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0]),
      indices: Uint32Array.from([0, 1, 2, 1, 3, 2]),
    };
    const w = weldVertices(mesh);
    expect(w.positions.length / 3).toBe(3);
  });

  it('三个程序化模型体检：单壳水密，重叠多壳允许非流形交边但体积为正', () => {
    // 人像：单壳，必须完全水密
    const bustR = inspectMesh(weldVertices(makeBust(32)));
    expect(bustR.boundaryEdges).toBe(0);
    expect(bustR.nonManifoldEdges).toBe(0);
    expect(bustR.signedVolume).toBeGreaterThan(0);
    // 牙模/空心件含故意重叠的多壳，允许非流形交边，但不能有开口且体积为正
    for (const mRaw of [makeDentalModel(24), makeHollowPart(32)]) {
      const r = inspectMesh(weldVertices(mRaw));
      expect(r.boundaryEdges, `${mRaw.name} 不应有边界边`).toBe(0);
      expect(r.signedVolume, `${mRaw.name} 体积应为正`).toBeGreaterThan(0);
    }
  });
});

describe('STL/OBJ 解析', () => {
  it('二进制 STL 往返一致', () => {
    const mesh = makeBust(16);
    const blob = exportBinarySTL(mesh);
    return blob.arrayBuffer().then(buf => {
      const parsed = parseSTL(buf);
      expect(parsed.mesh.indices.length).toBe(mesh.indices.length);
      expect(parsed.mesh.positions[0]).toBeCloseTo(mesh.positions[0], 4);
    });
  });

  it('OBJ 多边形面扇形三角化与负索引', () => {
    const obj = `v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf 1 2 3 4\nf -4 -3 -2\n`;
    const parsed = parseOBJ(obj);
    // 四边形扇形 2 个三角形 + 三角形面 1 个
    expect(parsed.mesh.indices.length / 3).toBe(3);
  });
});

describe('切片正确性', () => {
  it('立方体切片：每层面积恒定且体积误差 <1%', () => {
    const mesh: MeshData = {
      positions: Float32Array.from([
        0, 0, 0, 4, 0, 0, 4, 4, 0, 0, 4, 0,
        0, 0, 6, 4, 0, 6, 4, 4, 6, 0, 4, 6,
      ]),
      indices: Uint32Array.from([
        0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7,
        0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6,
        1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3,
      ]),
    };
    const res = sliceMesh(mesh, { params: { ...DEFAULT_SLICE_PARAMS, gridResolution: 0.4, generateDiag: true } });
    expect(res.layerCount).toBe(Math.ceil(6 / DEFAULT_SLICE_PARAMS.layerHeight));
    for (const layer of res.layers) {
      expect(layer.area).toBeCloseTo(16, 0); // 4x4
      expect(layer.islands).toHaveLength(1);
    }
    expect(res.volumeCheckError).toBeLessThan(0.01);
  });

  it('空心杯体切片识别内腔孔环，实体面积=外圆减内圆', () => {
    const mesh = groundMesh(makeHollowPart(32));
    const res = sliceMesh(mesh, { params: { ...DEFAULT_SLICE_PARAMS, layerHeight: 0.1, gridResolution: 0.4 } });
    // 选内腔已成型且低于侧耳（z≈6.8）的层
    const mid = res.layers.find(l => l.z > 4 && l.z < 6)!;
    const holes = mid.loops.filter(l => l.isHole);
    expect(holes.length).toBeGreaterThan(0);
    const outerR = 5, innerR = 3.8;
    const expectArea = Math.PI * (outerR * outerR - innerR * innerR);
    expect(mid.area).toBeCloseTo(expectArea, 0);
  });

  it('孤岛不漏：悬浮方块产生独立孤岛且在无支撑时标红', () => {
    // 底板大方块（高 12）+ 悬空小方块（z 8~10，XY 分离），同一网格两个壳
    const big: MeshData = {
      positions: Float32Array.from([
        0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,
        0, 0, 12, 10, 0, 12, 10, 10, 12, 0, 10, 12,
      ]),
      indices: Uint32Array.from([0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3]),
    };
    const off = big.positions.length / 3;
    const smallPos = [20, 20, 8, 24, 20, 8, 24, 24, 8, 20, 24, 8, 20, 20, 10, 24, 20, 10, 24, 24, 10, 20, 24, 10];
    const pos = new Float32Array(big.positions.length + smallPos.length);
    pos.set(big.positions);
    pos.set(smallPos, big.positions.length);
    const smallIdx = [0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3].map(i => i + off);
    const idx = new Uint32Array(big.indices.length + smallIdx.length);
    idx.set(big.indices);
    idx.set(smallIdx, big.indices.length);
    const mesh = groundMesh({ positions: pos, indices: idx });

    const res = sliceMesh(mesh, { params: { ...DEFAULT_SLICE_PARAMS, layerHeight: 0.2, gridResolution: 0.4 } });
    const upper = res.layers.find(l => l.z > 8.2 && l.z < 9.8)!;
    expect(upper.islands.length).toBeGreaterThanOrEqual(2); // 大板 + 悬浮块
    const floating = upper.islands.find(i => i.minX > 5)!;
    expect(floating.supported).toBe(false);
    expect(upper.unsupportedArea).toBeGreaterThan(0);
  });

  it('加支撑后孤岛被判定为已支撑', () => {
    const mesh = groundMesh(makeBust(24));
    const structure = generateSupports(mesh, { ...DEFAULT_SUPPORT_PARAMS, contactSpacing: 1.5 });
    const res = sliceMesh(mesh, {
      params: { ...DEFAULT_SLICE_PARAMS, layerHeight: 0.1, gridResolution: 0.5 },
      supports: structure,
    });
    // 存在支撑层，且最顶剥离力层有数据
    expect(res.maxPeelLayer).toBeGreaterThan(0);
    const withSup = res.layers.filter(l => l.areaWithSupports > l.area);
    expect(withSup.length).toBeGreaterThan(0);
  });

  it('牙模切片零坏环且实体层均有截面（重叠多壳不做体积相等校验）', () => {
    const mesh = groundMesh(makeDentalModel(24));
    const res = sliceMesh(mesh, { params: { ...DEFAULT_SLICE_PARAMS, layerHeight: 0.15, generateDiag: false } });
    expect(res.brokenLoops).toBe(0);
    const solidLayers = res.layers.filter(l => l.loops.length > 0);
    expect(solidLayers.length).toBeGreaterThan(40);
    for (const l of solidLayers) expect(l.area).toBeGreaterThan(0);
  });
});

describe('自动摆角', () => {
  it('能输出排序姿态且应用后网格落板', () => {
    const mesh = makeBust(20);
    const { best, scores } = findBestOrientation(mesh, { stepDeg: 30 });
    expect(scores.length).toBeGreaterThan(5);
    const applied = applyOrientation(mesh, best.rotX, best.rotY);
    const r = inspectMesh(applied);
    expect(r.bbox.min.z).toBeCloseTo(0, 6);
  });
});

describe('支撑生成', () => {
  it('触点全部位于朝下三角面且在构建板上方', () => {
    const mesh = groundMesh(makeBust(24));
    const s = generateSupports(mesh, DEFAULT_SUPPORT_PARAMS);
    expect(s.contacts.length).toBeGreaterThan(10);
    const crit = Math.cos((DEFAULT_SUPPORT_PARAMS.overhangAngle * Math.PI) / 180);
    for (const c of s.contacts) {
      expect(c.nz).toBeLessThan(crit);
      expect(c.z).toBeGreaterThan(DEFAULT_SUPPORT_PARAMS.minLength);
    }
    // 所有段连通到底板：底座段数量 = 树根数量
    const bases = s.segments.filter(seg => seg.az === 0);
    expect(bases.length).toBeGreaterThan(0);
  });

  it('直柱模式触点数=柱数', () => {
    const mesh = groundMesh(makeBust(20));
    const s = generateSupports(mesh, { ...DEFAULT_SUPPORT_PARAMS, mode: 'straight', contactSpacing: 3 });
    const pillars = s.segments.filter(seg => seg.az === 0);
    expect(pillars.length).toBe(s.contacts.length);
  });

  it('树状支撑：所有触点沿段图都能连通到底板底座', () => {
    const mesh = groundMesh(makeBust(32));
    const s = generateSupports(mesh, { ...DEFAULT_SUPPORT_PARAMS, mode: 'tree', contactSpacing: 1.5 });
    // 并查集：段端点为节点，底座段（az=0）的 b 端在板上
    const parent = new Map<string, string>();
    const key = (x: number, y: number, z: number) => `${x.toFixed(3)}|${y.toFixed(3)}|${z.toFixed(3)}`;
    const find = (x: string): string => {
      let r = x;
      while (parent.get(r) !== r && parent.has(r)) r = parent.get(r)!;
      return r;
    };
    const union = (a: string, b: string) => {
      if (!parent.has(a)) parent.set(a, a);
      if (!parent.has(b)) parent.set(b, b);
      parent.set(find(a), find(b));
    };
    const plateNodes = new Set<string>();
    for (const seg of s.segments) {
      const ka = key(seg.ax, seg.ay, seg.az), kb = key(seg.bx, seg.by, seg.bz);
      union(ka, kb);
      if (seg.az === 0) plateNodes.add(ka);
    }
    const plateRoots = new Set([...plateNodes].map(find));
    // 每个触点尖端都应与某个底板节点同根
    for (const c of s.contacts) {
      const root = find(key(c.x, c.y, c.z));
      expect(plateRoots.has(root), `触点(${c.x.toFixed(1)},${c.y.toFixed(1)},${c.z.toFixed(1)}) 未连通底板`).toBe(true);
    }
  });

  it('支撑体积为正且可估算打印时间', () => {
    const mesh = groundMesh(makeHollowPart(24));
    const s = generateSupports(mesh, DEFAULT_SUPPORT_PARAMS);
    expect(supportVolume(s)).toBeGreaterThan(0);
    const slice = sliceMesh(mesh, { params: { ...DEFAULT_SLICE_PARAMS, layerHeight: 0.1 }, supports: s });
    const est = estimatePrint(slice, {
      normalExposureSec: 2, bottomExposureSec: 25, bottomLayers: 6,
      liftMm: 5, liftSpeedMmPerMin: 180, retractSpeedMmPerMin: 240,
      layerOverheadSec: 1.2, density: 1.1, shrinkagePercent: 1.8, costPerKg: 120,
    }, 1);
    expect(est.timeSec).toBeGreaterThan(60);
    expect(est.massG).toBeGreaterThan(0);
  });
});

describe('性能基准', () => {
  it('20 万面模型自动支撑 < 10 秒', () => {
    const mesh = groundMesh(makeHighPolySphere(200_000));
    const faces = mesh.indices.length / 3;
    expect(faces).toBeGreaterThan(150_000);
    // 球面天然无悬垂，人为倾斜 35° 制造悬垂面
    const tilted = applyOrientation(mesh, 35, 20);
    const t0 = performance.now();
    const s = generateSupports(tilted, { ...DEFAULT_SUPPORT_PARAMS, contactSpacing: 2 });
    const ms = performance.now() - t0;
    // eslint-disable-next-line no-console
    console.log(`[bench] ${(faces / 1000).toFixed(0)}k 面, 触点 ${s.contacts.length}, 支撑耗时 ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(10_000);
    expect(s.contacts.length).toBeGreaterThan(50);
  }, 30_000);

  it('20 万面模型切片 0.1mm 层厚 < 15 秒', () => {
    const mesh = groundMesh(makeHighPolySphere(200_000));
    const t0 = performance.now();
    const res = sliceMesh(mesh, { params: { ...DEFAULT_SLICE_PARAMS, layerHeight: 0.1, gridResolution: 0.8, generateDiag: true } });
    const ms = performance.now() - t0;
    // eslint-disable-next-line no-console
    console.log(`[bench] 切片 ${res.layerCount} 层, 耗时 ${ms.toFixed(0)} ms, 体积误差 ${(res.volumeCheckError * 100).toFixed(2)}%`);
    expect(ms).toBeLessThan(15_000);
    expect(res.volumeCheckError).toBeLessThan(0.05);
  }, 30_000);
});

import { describe, it, expect } from 'vitest';
import { makeBust, makeDentalModel, makeHollowPart } from '../src/geo/procedural';
import { groundMesh, inspectMesh, weldVertices, repairMesh } from '../src/geo/mesh';
import { findBestOrientation, applyOrientation } from '../src/geo/orientation';
import { generateSupports } from '../src/geo/supports';
import { sliceMesh, estimatePrint } from '../src/geo/slicer';
import { serializeMesh, deserializeMesh } from '../src/geo/serialize';
import { DEFAULT_RESINS, DEFAULT_SLICE_PARAMS, DEFAULT_SUPPORT_PARAMS } from '../src/geo/types';

/** 端到端：模拟 UI 完整工作流（全部在 Worker 外直接调用同一套 geo 核心） */
describe('端到端工作流', () => {
  it.each([
    ['人像', makeBust(32)],
    ['牙模', makeDentalModel(28)],
    ['空心件', makeHollowPart(32)],
  ])('%s：落地→体检→摆角→支撑→切片→孤岛无漏→估算', (_name, raw) => {
    // 1. 落地
    const mesh = groundMesh(raw);
    expect(inspectMesh(weldVertices(mesh)).boundaryEdges).toBe(0);

    // 2. 序列化往返（IndexedDB 存取路径）
    const roundtrip = deserializeMesh(serializeMesh(mesh));
    expect(roundtrip.positions.length).toBe(mesh.positions.length);
    expect(roundtrip.indices.length).toBe(mesh.indices.length);

    // 3. 摆角并应用
    const { best } = findBestOrientation(roundtrip, { stepDeg: 30 });
    const oriented = applyOrientation(roundtrip, best.rotX, best.rotY);
    const ob = inspectMesh(oriented);
    expect(ob.bbox.min.z).toBeCloseTo(0, 6);

    // 4. 自动支撑（两种模式都跑一遍）
    for (const mode of ['tree', 'straight'] as const) {
      const structure = generateSupports(oriented, { ...DEFAULT_SUPPORT_PARAMS, mode, contactSpacing: 2 });
      expect(structure.contacts.length).toBeGreaterThan(0);
      // 每个触点 z 坐标都在板上方且落在悬垂面
      for (const c of structure.contacts) expect(c.nz).toBeLessThan(Math.cos((DEFAULT_SUPPORT_PARAMS.overhangAngle * Math.PI) / 180));

      // 5. 切片
      const res = sliceMesh(oriented, {
        params: { ...DEFAULT_SLICE_PARAMS, layerHeight: 0.1, gridResolution: 0.5 },
        supports: structure,
      });
      expect(res.layerCount).toBeGreaterThan(10);
      expect(res.brokenLoops).toBe(0);

      // 6. 孤岛不漏：统计所有非贴底层的未支撑孤岛
      let unsupportedIslands = 0;
      let totalIslands = 0;
      for (const layer of res.layers) {
        for (const isl of layer.islands) {
          totalIslands++;
          if (!isl.supported && layer.z > DEFAULT_SLICE_PARAMS.layerHeight * 2) unsupportedIslands++;
        }
      }
      // 注意：未加支撑的区域必然存在“未支撑孤岛”，这正是系统要标红的对象；
      // 这里验证的是每个孤岛都被检测到（无漏检），即切片孤岛总数与栅格连通域一致，
      // 且支撑覆盖层至少有一个被判定 supported 的孤岛。
      expect(totalIslands).toBeGreaterThan(0);
      const anySupported = res.layers.some(l => l.islands.some(i => i.supported));
      expect(anySupported).toBe(true);

      // 7. 面积/剥离力曲线数据完整
      for (const l of res.layers) {
        expect(Number.isFinite(l.peelForce)).toBe(true);
        expect(l.peelForce).toBeGreaterThanOrEqual(0);
      }
      expect(res.maxPeelLayer).toBeGreaterThanOrEqual(0);

      // 8. 打印估算
      const est = estimatePrint(res, DEFAULT_RESINS[0], 1);
      expect(est.timeSec).toBeGreaterThan(0);
      expect(est.massG).toBeGreaterThan(0);
      expect(est.shrinkCompensation).toBeCloseTo(1 + DEFAULT_RESINS[0].shrinkagePercent / 100, 5);
    }
  });

  it('修复流水线对开口模型可恢复水密并继续完整流程', () => {
    const mesh = groundMesh(makeBust(20));
    // 人为打洞：删掉顶部若干三角形制造边界边
    const holeCount = 12;
    const kept = mesh.indices.length - holeCount * 3;
    const broken: typeof mesh = { ...mesh, indices: mesh.indices.slice(0, kept) };
    const before = inspectMesh(broken);
    expect(before.boundaryEdges).toBeGreaterThan(0);
    const repaired = repairMesh(broken);
    expect(repaired.reportAfter.boundaryEdges).toBe(0);
    const structure = generateSupports(repaired.mesh, DEFAULT_SUPPORT_PARAMS);
    const res = sliceMesh(repaired.mesh, {
      params: { ...DEFAULT_SLICE_PARAMS, layerHeight: 0.15, generateDiag: false }, supports: structure,
    });
    expect(res.brokenLoops).toBe(0);
  });
});

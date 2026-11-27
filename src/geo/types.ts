/** 三角网格（单位：毫米）。位置数组长度 = 顶点数*3，索引数组长度 = 三角形数*3。 */
export interface MeshData {
  positions: Float32Array;
  indices: Uint32Array;
  name?: string;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 解析结果 */
export interface ParsedModel {
  mesh: MeshData;
  warnings: string[];
}

/** 网格体检报告 */
export interface MeshReport {
  triangleCount: number;
  vertexCount: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  duplicatedFaces: number;
  flippedNormals: number;
  signedVolume: number;
  /** 法线是否整体朝内（依据有符号体积判断） */
  normalsInward: boolean;
  /** 连通壳数量（按边连接） */
  shells: number;
  bbox: { min: Vec3; max: Vec3 };
  issues: string[];
}

/** 自动修复结果 */
export interface RepairResult {
  mesh: MeshData;
  reportBefore: MeshReport;
  reportAfter: MeshReport;
  fixed: string[];
}

/** 支撑触点 */
export interface SupportContact {
  id: number;
  x: number;
  y: number;
  z: number;
  /** 触点处三角形法线（用于触点锥方向） */
  nx: number;
  ny: number;
  nz: number;
  /** 触点半径 mm */
  radius: number;
  /** 来源：自动/手动 */
  manual: boolean;
  /** 所在三角形索引 */
  tri: number;
}

/** 支撑段（两个端点 + 两端半径），直柱与树状都用它表达 */
export interface SupportSegment {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  rA: number;
  rB: number;
}

export interface SupportStructure {
  contacts: SupportContact[];
  segments: SupportSegment[];
  /** 每个触点到构建板 z=0 的连通路径是否存在（理论上都应存在） */
  mode: 'tree' | 'straight';
  params: SupportParams;
}

export interface SupportParams {
  mode: 'tree' | 'straight';
  /** 临界悬垂角（度），法线与 +Z 夹角大于该值的朝下三角面才需要支撑 */
  overhangAngle: number;
  /** 触点网格间距 mm（密度的倒数：越小越密） */
  contactSpacing: number;
  /** 触点（尖端）直径 mm */
  contactDiameter: number;
  /** 柱身/主干直径 mm */
  pillarDiameter: number;
  /** 树状支撑最大倾斜角（度） */
  treeMaxAngle: number;
  /** 树状合并间距 mm */
  treeMergeDistance: number;
  /** 支撑底座直径 mm */
  baseDiameter: number;
  /** 底座高度 mm */
  baseHeight: number;
  /** 最小支撑长度，短于它的触点不生成（贴着板的区域） */
  minLength: number;
}

export const DEFAULT_SUPPORT_PARAMS: SupportParams = {
  mode: 'tree',
  overhangAngle: 45,
  contactSpacing: 2.0,
  contactDiameter: 0.4,
  pillarDiameter: 1.0,
  treeMaxAngle: 40,
  treeMergeDistance: 1.2,
  baseDiameter: 3.0,
  baseHeight: 0.6,
  minLength: 1.5,
};

/** 摆角评估结果 */
export interface OrientationScore {
  /** 欧拉旋转（先绕 X 再绕 Y，度） */
  rotX: number;
  rotY: number;
  /** 综合成本（越小越好） */
  cost: number;
  overhangArea: number;
  suctionArea: number;
  supportedContactEstimate: number;
  bboxHeight: number;
  bboxFootprint: number;
}

/** 单层切片环：一条闭合 2D 折线（外轮廓或孔），点在 XY 平面 */
export interface SliceLoop {
  points: Float32Array; // [x0,y0,x1,y1,...]
  /** true = 孔环 */
  isHole: boolean;
  /** 所属孤岛编号（-1 表示尚未归属） */
  island: number;
}

export interface SliceIsland {
  id: number;
  area: number;
  /** 包围盒（XY） */
  minX: number; minY: number; maxX: number; maxY: number;
  /** 重心 */
  cx: number; cy: number;
  /** 是否被支撑/板托住 */
  supported: boolean;
  unsupportedReason?: string;
  loops: number[];
}

export interface SliceLayer {
  index: number;
  z: number;
  loops: SliceLoop[];
  islands: SliceIsland[];
  /** 实体截面积 mm²（外轮廓减孔） */
  area: number;
  /** 周长 mm */
  perimeter: number;
  /** 剥离力估计 N */
  peelForce: number;
  /** 含支撑的截面面积 mm² */
  areaWithSupports: number;
  /** 未被支撑覆盖的孤岛面积 mm²（0 = 全部托住） */
  unsupportedArea: number;
  /** 栅格诊断图（压缩行程编码），空表示未生成 */
  diagImage?: {
    width: number;
    height: number;
    scale: number; // mm / px
    ox: number; oy: number; // 栅格原点（世界 XY）
    /** 行程编码：[run0开始, run0长度, run1开始, run1长度,...]，1=实体 0=空，逐行拼接 */
    solidRLE: number[];
    /** 与 solidRLE 同结构，1=有支撑覆盖 */
    supportRLE: number[];
    /** 1=未支撑实体（红色告警） */
    unsupportedRLE: number[];
  };
}

export interface SliceResult {
  layerHeight: number;
  layerCount: number;
  layers: SliceLayer[];
  totalVolume: number;
  supportVolume: number;
  meshVolume: number;
  /** 切片积分体积与网格有符号体积的相对误差（|Δ|/V）；重叠多壳模型该值天然偏大 */
  volumeCheckError: number;
  /** 切片过程中未能闭合的残段环数量（0 = 网格截面完全闭合） */
  brokenLoops: number;
  bbox: { min: Vec3; max: Vec3 };
  maxPeelLayer: number;
  resinName?: string;
  timeEstimateSec?: number;
  massEstimateG?: number;
}

/** 打印/切片参数 */
export interface SliceParams {
  layerHeight: number; // mm
  peelForcePerArea: number; // N/mm²  FEP 典型 0.008~0.02
  peelForcePerPerimeter: number; // N/mm
  suctionPenalty: number; // 大截面吸盘效应附加系数
  /** 栅格诊断分辨率 mm/px */
  gridResolution: number;
  /** 是否生成诊断栅格图 */
  generateDiag: boolean;
  /** 支撑截面是否参与剥离力计算 */
  includeSupports: boolean;
}

export const DEFAULT_SLICE_PARAMS: SliceParams = {
  layerHeight: 0.05,
  peelForcePerArea: 0.012,
  peelForcePerPerimeter: 0.005,
  suctionPenalty: 0.35,
  gridResolution: 0.5,
  generateDiag: true,
  includeSupports: true,
};

export interface ResinProfile {
  id: string;
  name: string;
  vendor?: string;
  /** 体积收缩率 %（打印后 vs 液态） */
  shrinkagePercent: number;
  density: number; // g/cm³
  costPerKg: number; // 元/kg
  /** 曝光参数 */
  normalExposureSec: number;
  bottomExposureSec: number;
  bottomLayers: number;
  liftMm: number;
  liftSpeedMmPerMin: number;
  retractSpeedMmPerMin: number;
  /** 剥离等待/曝光外附加时间 s/层 */
  layerOverheadSec: number;
  color?: string;
}

export const DEFAULT_RESINS: ResinProfile[] = [
  {
    id: 'resin-standard-gray',
    name: '标准灰树脂 405nm',
    vendor: '通用',
    shrinkagePercent: 1.8,
    density: 1.1,
    costPerKg: 120,
    normalExposureSec: 2.0,
    bottomExposureSec: 25,
    bottomLayers: 6,
    liftMm: 5,
    liftSpeedMmPerMin: 180,
    retractSpeedMmPerMin: 240,
    layerOverheadSec: 1.2,
    color: '#8a93a6',
  },
  {
    id: 'resin-dental',
    name: '牙科铸造树脂',
    vendor: '通用',
    shrinkagePercent: 0.9,
    density: 1.05,
    costPerKg: 680,
    normalExposureSec: 2.6,
    bottomExposureSec: 30,
    bottomLayers: 8,
    liftMm: 6,
    liftSpeedMmPerMin: 120,
    retractSpeedMmPerMin: 180,
    layerOverheadSec: 1.5,
    color: '#d98c5f',
  },
  {
    id: 'resin-tough',
    name: '高韧树脂',
    vendor: '通用',
    shrinkagePercent: 2.4,
    density: 1.18,
    costPerKg: 260,
    normalExposureSec: 2.4,
    bottomExposureSec: 28,
    bottomLayers: 7,
    liftMm: 5,
    liftSpeedMmPerMin: 150,
    retractSpeedMmPerMin: 220,
    layerOverheadSec: 1.4,
    color: '#4f8f6b',
  },
];

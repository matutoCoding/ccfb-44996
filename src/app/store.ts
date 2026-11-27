import type {
  MeshData, MeshReport, ResinProfile, SliceParams, SliceResult,
  SupportParams, SupportStructure,
} from '../geo/types';
import { DEFAULT_RESINS, DEFAULT_SLICE_PARAMS, DEFAULT_SUPPORT_PARAMS } from '../geo/types';
import { idb, uid } from './db';
import { serializeMesh, deserializeMesh, type SerializedMesh } from '../geo/serialize';

export type PageId = 'library' | 'layout' | 'support' | 'slice' | 'simulate' | 'settings';

export interface ModelRecord {
  id: string;
  name: string;
  createdAt: number;
  triangleCount: number;
  vertexCount: number;
  sizeX: number; sizeY: number; sizeZ: number;
  /** 紧凑网格（IndexedDB 结构化克隆可直接存 ArrayBuffer） */
  mesh: SerializedMesh;
  /** 最近一次体检报告（可选） */
  report?: MeshReport;
  source: 'import' | 'procedural';
}

export interface SceneInstance {
  id: string;
  modelId: string;
  name: string;
  /** 场景内变换（摆放页编辑），位置/旋转（度） */
  x: number; y: number; z: number;
  rotX: number; rotY: number; rotZ: number;
  /** 落地后的工作网格（已应用变换与摆角，支撑/切片都基于它） */
  workMesh: SerializedMesh;
  /** 该实例的支撑结构（可选） */
  support?: SupportStructure;
  supportParams?: SupportParams;
  /** 摆角结果 */
  orientRotX?: number;
  orientRotY?: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  updatedAt: number;
  instances: SceneInstance[];
  supportParams: SupportParams;
  sliceParams: SliceParams;
  selectedResinId: string;
  copies: number;
  lastSlice?: SliceResult;
}

const PROJECT_KEY = 'active-project-v1';

/** 轻量发布订阅 store */
export class Store {
  page: PageId = 'library';
  models: ModelRecord[] = [];
  project: ProjectRecord = this.blankProject();
  resins: ResinProfile[] = [...DEFAULT_RESINS];
  selectedInstanceId: string | null = null;
  busy = false;
  progress = { pct: 0, label: '' };
  private listeners = new Set<() => void>();

  private blankProject(): ProjectRecord {
    return {
      id: uid('proj'),
      name: '未命名工程',
      updatedAt: Date.now(),
      instances: [],
      supportParams: { ...DEFAULT_SUPPORT_PARAMS },
      sliceParams: { ...DEFAULT_SLICE_PARAMS },
      selectedResinId: DEFAULT_RESINS[0].id,
      copies: 1,
    };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit() { for (const fn of this.listeners) fn(); }

  setPage(p: PageId) { this.page = p; this.emit(); }
  setBusy(busy: boolean, label = '', pct = 0) {
    this.busy = busy; this.progress = { pct, label }; this.emit();
  }
  setProgress(pct: number, label: string) { this.progress = { pct, label }; this.emit(); }

  get selectedInstance(): SceneInstance | null {
    return this.project.instances.find(i => i.id === this.selectedInstanceId) ?? null;
  }
  get selectedResin(): ResinProfile {
    return this.resins.find(r => r.id === this.project.selectedResinId) ?? this.resins[0];
  }

  // ---- 模型库 ----
  async loadModels() {
    this.models = await idb.getAll<ModelRecord>('models');
    this.emit();
  }
  async saveModel(name: string, mesh: MeshData, source: ModelRecord['source'], report?: MeshReport): Promise<ModelRecord> {
    const p = mesh.positions;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
      minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
      minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
    }
    const rec: ModelRecord = {
      id: uid('mdl'),
      name,
      createdAt: Date.now(),
      triangleCount: mesh.indices.length / 3,
      vertexCount: p.length / 3,
      sizeX: maxX - minX, sizeY: maxY - minY, sizeZ: maxZ - minZ,
      mesh: serializeMesh(mesh),
      report,
      source,
    };
    await idb.put('models', rec);
    await this.loadModels();
    return rec;
  }
  async deleteModel(id: string) {
    await idb.delete('models', id);
    await this.loadModels();
  }
  meshOf(rec: ModelRecord): MeshData { return deserializeMesh(rec.mesh); }

  // ---- 工程 ----
  async loadProject() {
    const saved = localStorage.getItem(PROJECT_KEY);
    if (saved) {
      try {
        const id = JSON.parse(saved) as string;
        const proj = await idb.get<ProjectRecord>('projects', id);
        if (proj) { this.project = proj; this.selectedInstanceId = proj.instances[0]?.id ?? null; this.emit(); return; }
      } catch { /* 损坏则新建 */ }
    }
    this.project = this.blankProject();
    this.emit();
  }
  async persistProject() {
    this.project.updatedAt = Date.now();
    await idb.put('projects', this.project);
    localStorage.setItem(PROJECT_KEY, JSON.stringify(this.project.id));
  }
  newProject() {
    this.project = this.blankProject();
    this.selectedInstanceId = null;
    localStorage.removeItem(PROJECT_KEY);
    this.emit();
  }

  addInstance(rec: ModelRecord): SceneInstance {
    const mesh = this.meshOf(rec);
    const inst: SceneInstance = {
      id: uid('inst'),
      modelId: rec.id,
      name: rec.name,
      x: 0, y: 0, z: 0, rotX: 0, rotY: 0, rotZ: 0,
      workMesh: serializeMesh(mesh),
    };
    this.project.instances.push(inst);
    this.selectedInstanceId = inst.id;
    void this.persistProject();
    this.emit();
    return inst;
  }
  removeInstance(id: string) {
    this.project.instances = this.project.instances.filter(i => i.id !== id);
    if (this.selectedInstanceId === id) this.selectedInstanceId = this.project.instances[0]?.id ?? null;
    void this.persistProject();
    this.emit();
  }
  updateInstance(id: string, patch: Partial<SceneInstance>) {
    const inst = this.project.instances.find(i => i.id === id);
    if (!inst) return;
    Object.assign(inst, patch);
    void this.persistProject();
    this.emit();
  }
  selectInstance(id: string) { this.selectedInstanceId = id; this.emit(); }

  // ---- 树脂库 ----
  async loadResins() {
    const saved = await idb.getAll<ResinProfile>('resins');
    if (saved.length > 0) { this.resins = saved; this.emit(); }
  }
  async saveResin(r: ResinProfile) {
    await idb.put('resins', r);
    await this.loadResins();
  }
  async deleteResin(id: string) {
    await idb.delete('resins', id);
    await this.loadResins();
  }
}

export const store = new Store();

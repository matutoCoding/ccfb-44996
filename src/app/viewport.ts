import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { MeshData, SupportContact, SupportStructure } from '../geo/types';

export interface ViewportOptions {
  plateSize: number;
}

/** three.js 视口：场景、相机、轨道控制、构建板、模型/支撑/触点渲染、射线拾取 */
export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  private plate: THREE.Mesh;
  private modelGroup = new THREE.Group();
  private supportGroup = new THREE.Group();
  private contactGroup = new THREE.Group();
  private raycaster = new THREE.Raycaster();
  private modelMeshes = new Map<string, THREE.Mesh>();
  private pickables: THREE.Object3D[] = [];
  onPick?: (hit: { modelId: string; point: THREE.Vector3; tri: number; faceNormal: THREE.Vector3 }) => void;
  private highlightMarks: THREE.Group | null = null;

  constructor(container: HTMLElement, opts: ViewportOptions = { plateSize: 100 }) {
    const w = container.clientWidth || 800;
    const h = container.clientHeight || 600;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x1a1d24);
    this.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 2000);
    this.camera.position.set(90, -110, 80);
    this.camera.up.set(0, 0, 1); // Z-up，与切片坐标一致

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 15);
    this.controls.enableDamping = true;

    // 灯光
    const amb = new THREE.AmbientLight(0xffffff, 0.55);
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(60, -80, 120);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    const fill = new THREE.DirectionalLight(0x88aaff, 0.35);
    fill.position.set(-70, 50, 40);
    this.scene.add(amb, key, fill);

    // 构建板
    const plateGeo = new THREE.PlaneGeometry(opts.plateSize, opts.plateSize);
    const plateMat = new THREE.MeshStandardMaterial({ color: 0x2b303b, roughness: 0.85, metalness: 0.2 });
    this.plate = new THREE.Mesh(plateGeo, plateMat);
    this.plate.receiveShadow = true;
    this.scene.add(this.plate);
    const grid = new THREE.GridHelper(opts.plateSize, 20, 0x4a5263, 0x353b47);
    grid.rotation.x = Math.PI / 2; // GridHelper 默认 XY 平面，转到 XY（Z-up）
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.5;
    this.scene.add(grid);

    this.scene.add(this.modelGroup, this.supportGroup, this.contactGroup);

    // 拾取交互
    const down = new THREE.Vector2();
    this.renderer.domElement.addEventListener('pointerdown', e => {
      down.set(e.clientX, e.clientY);
    });
    this.renderer.domElement.addEventListener('pointerup', e => {
      const up = new THREE.Vector2(e.clientX, e.clientY);
      if (down.distanceTo(up) > 4) return; // 拖拽视角不触发拾取
      this.handlePick(e);
    });

    new ResizeObserver(() => this.resize(container.clientWidth, container.clientHeight)).observe(container);
    this.animate();
  }

  private animate = () => {
    requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  resize(w: number, h: number) {
    if (w === 0 || h === 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  /** 画布被移动到新宿主后重建 OrbitControls（旧实例缓存了失效的 domElement） */
  reattachControls(host: HTMLElement) {
    this.controls.dispose();
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, 0, 15);
    this.controls.enableDamping = true;
    const w = host.clientWidth || 800, h = host.clientHeight || 600;
    this.resize(w, h);
  }

  /** 添加/替换一个模型。colorMode: solid=纯色, overhang=按悬垂着色, contact=显示触点凹痕 */
  setModel(id: string, mesh: MeshData, mode: 'solid' | 'overhang' = 'solid') {
    this.removeModel(id);
    const geo = this.toBufferGeometry(mesh);
    if (mode === 'overhang') {
      geo.setAttribute('color', new THREE.BufferAttribute(this.overhangColors(mesh), 3));
    }
    const mat = mode === 'overhang'
      ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial({ color: 0x9fb4d8, roughness: 0.55, metalness: 0.08, side: THREE.DoubleSide });
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    m.userData.modelId = id;
    this.modelGroup.add(m);
    this.modelMeshes.set(id, m);
    this.pickables = [...this.modelMeshes.values()];
  }

  removeModel(id: string) {
    const old = this.modelMeshes.get(id);
    if (old) {
      this.modelGroup.remove(old);
      old.geometry.dispose();
      (old.material as THREE.Material).dispose();
      this.modelMeshes.delete(id);
      this.pickables = [...this.modelMeshes.values()];
    }
  }

  clearAll() {
    for (const id of [...this.modelMeshes.keys()]) this.removeModel(id);
    this.clearSupports();
    this.clearContacts();
  }

  private toBufferGeometry(mesh: MeshData): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
  }

  /** 悬垂着色：朝下三角面（nz<cos45°）红色渐变，正常面蓝色，颜色按面写入每顶点 */
  private overhangColors(mesh: MeshData): Float32Array {
    const triCount = mesh.indices.length / 3;
    const colors = new Float32Array(triCount * 3 * 3);
    const p = mesh.positions, idx = mesh.indices;
    const low = new THREE.Color(0xd8645a);
    const high = new THREE.Color(0x6f93d6);
    const crit = Math.cos((45 * Math.PI) / 180);
    for (let t = 0; t < triCount; t++) {
      const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
      const ux = p[ib * 3] - p[ia * 3], uy = p[ib * 3 + 1] - p[ia * 3 + 1], uz = p[ib * 3 + 2] - p[ia * 3 + 2];
      const vx = p[ic * 3] - p[ia * 3], vy = p[ic * 3 + 1] - p[ia * 3 + 1], vz = p[ic * 3 + 2] - p[ia * 3 + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
      const danger = THREE.MathUtils.clamp((crit - nz) / (crit + 1), 0, 1);
      const c = high.clone().lerp(low, danger);
      for (const vi of [t * 3, t * 3 + 1, t * 3 + 2]) {
        colors[vi * 3] = c.r; colors[vi * 3 + 1] = c.g; colors[vi * 3 + 2] = c.b;
      }
    }
    return colors;
  }

  /** 渲染支撑结构：段用圆柱，触点用小球，底座用扁圆柱 */
  showSupports(structure: SupportStructure) {
    this.clearSupports();
    const mat = new THREE.MeshStandardMaterial({ color: 0xd9a441, roughness: 0.5, metalness: 0.3 });
    const tipMat = new THREE.MeshStandardMaterial({ color: 0xff7b5e, roughness: 0.4 });
    for (const seg of structure.segments) {
      const a = new THREE.Vector3(seg.ax, seg.ay, seg.az);
      const b = new THREE.Vector3(seg.bx, seg.by, seg.bz);
      const dir = b.clone().sub(a);
      const len = dir.length();
      if (len < 1e-6) continue;
      const r = Math.max(seg.rA, seg.rB);
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(seg.rB, seg.rA, len, 10, 1, false), mat);
      cyl.position.copy(a).add(b).multiplyScalar(0.5);
      cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      this.supportGroup.add(cyl);
    }
    for (const c of structure.contacts) {
      const s = new THREE.Mesh(new THREE.SphereGeometry(c.radius * 1.4, 10, 8), c.manual ? new THREE.MeshStandardMaterial({ color: 0x67e8a0 }) : tipMat);
      s.position.set(c.x, c.y, c.z);
      this.contactGroup.add(s);
    }
  }

  clearSupports() {
    this.supportGroup.clear();
    disposeGroup(this.supportGroup);
  }
  clearContacts() {
    this.contactGroup.clear();
    disposeGroup(this.contactGroup);
  }
  clearContactMarks() {
    if (this.highlightMarks) {
      this.scene.remove(this.highlightMarks);
      disposeGroup(this.highlightMarks);
      this.highlightMarks = null;
    }
  }

  /** 在模型表面绘制触点凹痕（深色微凸点，模拟支撑痕迹） */
  showContactMarks(contacts: SupportContact[]) {
    if (this.highlightMarks) { this.scene.remove(this.highlightMarks); disposeGroup(this.highlightMarks); }
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0x3a2418, roughness: 0.9 });
    for (const c of contacts) {
      const disc = new THREE.Mesh(new THREE.CircleGeometry(c.radius, 14), mat);
      disc.position.set(c.x, c.y, c.z);
      // 圆盘面朝触点法线
      const n = new THREE.Vector3(c.nx, c.ny, c.nz).normalize();
      disc.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
      disc.position.addScaledVector(n, 0.02);
      g.add(disc);
    }
    this.highlightMarks = g;
    this.scene.add(g);
  }

  private handlePick(e: PointerEvent) {
    if (!this.onPick || this.pickables.length === 0) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickables, false);
    if (hits.length === 0) return;
    const hit = hits[0];
    const mesh = hit.object as THREE.Mesh;
    const tri = hit.faceIndex ?? 0;
    const normal = hit.face?.normal ? hit.face.normal.clone() : new THREE.Vector3(0, 0, 1);
    this.onPick({
      modelId: mesh.userData.modelId as string,
      point: hit.point.clone(),
      tri,
      faceNormal: normal,
    });
  }

  frameAll() {
    const box = new THREE.Box3();
    for (const m of this.modelMeshes.values()) box.expandByObject(m);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 10);
    this.controls.target.copy(center);
    this.camera.position.set(center.x + maxDim * 1.2, center.y - maxDim * 1.4, center.z + maxDim * 0.9);
    this.controls.update();
  }
}

function disposeGroup(group: THREE.Object3D) {
  group.traverse(o => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    if (m.material) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach(x => x.dispose());
    }
  });
  group.clear();
}

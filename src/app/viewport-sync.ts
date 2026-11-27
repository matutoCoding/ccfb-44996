import { Viewport } from './viewport';
import { store, type SceneInstance } from './store';
import { deserializeMesh } from '../geo/serialize';
import type { SupportStructure } from '../geo/types';

/**
 * 视口在页面间复用同一个 WebGL 上下文，但每次进入页面都重新绑定 OrbitControls
 * （three.js 的 controls 会缓存 domElement 引用，换宿主后必须重建）。
 */
let viewport: Viewport | null = null;

export function getViewport(host: HTMLElement): Viewport {
  if (!viewport) {
    viewport = new Viewport(host, { plateSize: 120 });
  } else {
    host.append(viewport.renderer.domElement);
    viewport.reattachControls(host);
    viewport.resize(host.clientWidth || 800, host.clientHeight || 600);
  }
  return viewport;
}

export function detachViewport() {
  if (viewport?.renderer.domElement.parentElement) {
    viewport.renderer.domElement.parentElement.removeChild(viewport.renderer.domElement);
  }
}

/** 把当前工程全部实例同步到视口 */
export function syncScene(vp: Viewport, opts: { overhang?: boolean; supports?: boolean } = {}) {
  vp.clearAll();
  vp.clearContactMarks();
  for (const inst of store.project.instances) {
    const mesh = deserializeMesh(inst.workMesh);
    vp.setModel(inst.id, mesh, opts.overhang ? 'overhang' : 'solid');
    if (opts.supports && inst.support) vp.showSupports(inst.support as SupportStructure);
  }
  vp.frameAll();
}

export function syncOneInstance(vp: Viewport, inst: SceneInstance, overhang = false) {
  vp.removeModel(inst.id);
  const mesh = deserializeMesh(inst.workMesh);
  vp.setModel(inst.id, mesh, overhang ? 'overhang' : 'solid');
  if (inst.support) vp.showSupports(inst.support);
}

export function emptyHintIfNoInstance(vpHost: HTMLElement) {
  if (store.project.instances.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'empty-hint';
    hint.innerHTML = '<div class="big">场景为空</div><div>先到「模型库」把模型加入工程</div>';
    vpHost.append(hint);
  }
}

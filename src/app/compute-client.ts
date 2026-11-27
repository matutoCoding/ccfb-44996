import type { WorkerRequest, WorkerResponse } from '../workers/compute.worker';

/** Worker RPC 客户端：Promise 化 + 进度回调 */
export class ComputeClient {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, {
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    onProgress?: (pct: number, label: string) => void;
  }>();

  constructor() {
    this.worker = new Worker(new URL('../workers/compute.worker.ts', import.meta.url), { type: 'module' });
    this.pending = new Map();
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      if (msg.progress) {
        entry.onProgress?.(msg.progress.pct, msg.progress.label);
        return;
      }
      this.pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error ?? 'Worker 任务失败'));
    };
    this.worker.onerror = e => {
      for (const [, entry] of this.pending) entry.reject(new Error(e.message));
      this.pending.clear();
    };
  }

  private call<T>(type: WorkerRequest['type'], payload: unknown, onProgress?: (pct: number, label: string) => void): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, onProgress });
      // ArrayBuffer 转移所有权，零拷贝
      const transfer: Transferable[] = [];
      if (payload && typeof payload === 'object' && 'buffer' in payload && payload.buffer instanceof ArrayBuffer) {
        transfer.push(payload.buffer);
      }
      this.worker.postMessage({ id, type, payload } as WorkerRequest, transfer);
    });
  }

  parse(fileName: string, buffer: ArrayBuffer) {
    return this.call<{ mesh: import('../geo/types').MeshData; warnings: string[] }>('parse', { fileName, buffer }, undefined);
  }
  inspect(mesh: import('../geo/types').MeshData) { return this.call<import('../geo/types').MeshReport>('inspect', mesh); }
  repair(mesh: import('../geo/types').MeshData) { return this.call<import('../geo/types').RepairResult>('repair', mesh); }
  orient(mesh: import('../geo/types').MeshData, overhangAngle: number, stepDeg: number, onProgress?: (p: number, l: string) => void) {
    return this.call<{ scores: import('../geo/types').OrientationScore[]; best: import('../geo/types').OrientationScore }>('orient', { mesh, overhangAngle, stepDeg }, onProgress);
  }
  applyOrient(mesh: import('../geo/types').MeshData, rotX: number, rotY: number) {
    return this.call<import('../geo/types').MeshData>('applyOrient', { mesh, rotX, rotY });
  }
  supports(mesh: import('../geo/types').MeshData, params: import('../geo/types').SupportParams, onProgress?: (p: number, l: string) => void) {
    return this.call<import('../geo/types').SupportStructure>('supports', { mesh, params }, onProgress);
  }
  slice(mesh: import('../geo/types').MeshData, params: import('../geo/types').SliceParams,
        supports: import('../geo/types').SupportStructure | undefined,
        resin: import('../geo/types').ResinProfile | undefined, copies: number,
        onProgress?: (p: number, l: string) => void) {
    return this.call<import('../geo/types').SliceResult>('slice', { mesh, params, supports, resin, copies }, onProgress);
  }
  procedural(kind: 'bust' | 'dental' | 'hollow' | 'sphere', detail: number) {
    return this.call<import('../geo/types').MeshData>('procedural', { kind, detail });
  }
}

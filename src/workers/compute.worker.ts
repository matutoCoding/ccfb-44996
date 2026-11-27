import type {
  MeshData, MeshReport, OrientationScore, RepairResult, ResinProfile,
  SliceParams, SliceResult, SupportParams, SupportStructure,
} from '../geo/types';
import { parseModel } from '../geo/parsers';
import { inspectMesh, repairMesh } from '../geo/mesh';
import { findBestOrientation, applyOrientation } from '../geo/orientation';
import { generateSupports } from '../geo/supports';
import { sliceMesh, estimatePrint } from '../geo/slicer';
import { makeBust, makeDentalModel, makeHollowPart, makeHighPolySphere } from '../geo/procedural';
import { groundMesh } from '../geo/mesh';

export interface WorkerRequest {
  id: number;
  type:
    | 'parse' | 'inspect' | 'repair' | 'orient' | 'applyOrient'
    | 'supports' | 'slice' | 'procedural' | 'estimate';
  payload: unknown;
}

export interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  progress?: { pct: number; label: string };
}

interface ParseP { fileName: string; buffer: ArrayBuffer }
interface OrientP { mesh: MeshData; overhangAngle: number; stepDeg: number }
interface SupportsP { mesh: MeshData; params: SupportParams }
interface SliceP { mesh: MeshData; params: SliceParams; supports?: SupportStructure; resin?: ResinProfile; copies: number }

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  const post = (r: Partial<WorkerResponse>) => ctx.postMessage({ id: req.id, ok: true, ...r } as WorkerResponse);
  const progress = (pct: number, label: string) => ctx.postMessage({ id: req.id, ok: true, progress: { pct, label } } as WorkerResponse);
  try {
    switch (req.type) {
      case 'parse': {
        const { fileName, buffer } = req.payload as ParseP;
        const parsed = parseModel(fileName, buffer);
        post({ result: parsed });
        break;
      }
      case 'inspect': {
        const report: MeshReport = inspectMesh(req.payload as MeshData);
        post({ result: report });
        break;
      }
      case 'repair': {
        const result: RepairResult = repairMesh(req.payload as MeshData);
        post({ result });
        break;
      }
      case 'orient': {
        const { mesh, overhangAngle, stepDeg } = req.payload as OrientP;
        const r = findBestOrientation(mesh, { overhangAngleDeg: overhangAngle, stepDeg, onProgress: pct => progress(pct, '评估姿态') });
        post({ result: r });
        break;
      }
      case 'applyOrient': {
        const { mesh, rotX, rotY } = req.payload as { mesh: MeshData; rotX: number; rotY: number };
        post({ result: applyOrientation(mesh, rotX, rotY) });
        break;
      }
      case 'supports': {
        const { mesh, params } = req.payload as SupportsP;
        const structure = generateSupports(mesh, params, [], pct => progress(pct, '生成支撑'));
        post({ result: structure });
        break;
      }
      case 'slice': {
        const { mesh, params, supports, resin, copies } = req.payload as SliceP;
        const result: SliceResult = sliceMesh(mesh, {
          params, supports, onProgress: (pct, layer, total) => progress(pct, `切片 ${layer}/${total}`),
        });
        if (resin) {
          const est = estimatePrint(result, resin, copies);
          result.resinName = resin.name;
          result.timeEstimateSec = est.timeSec;
          result.massEstimateG = est.massG;
        }
        post({ result });
        break;
      }
      case 'procedural': {
        const { kind, detail } = req.payload as { kind: 'bust' | 'dental' | 'hollow' | 'sphere'; detail: number };
        const factory = kind === 'bust' ? makeBust : kind === 'dental' ? makeDentalModel : kind === 'hollow' ? makeHollowPart : makeHighPolySphere;
        const mesh = groundMesh(kind === 'sphere' ? factory(detail ?? 200_000) : factory(detail ?? 40));
        post({ result: mesh });
        break;
      }
      case 'estimate': {
        const { slice, resin, copies } = req.payload as { slice: SliceResult; resin: ResinProfile; copies: number };
        post({ result: estimatePrint(slice, resin, copies) });
        break;
      }
      default:
        throw new Error(`未知任务类型: ${req.type}`);
    }
  } catch (e) {
    ctx.postMessage({ id: req.id, ok: false, error: (e as Error).message } as WorkerResponse);
  }
};

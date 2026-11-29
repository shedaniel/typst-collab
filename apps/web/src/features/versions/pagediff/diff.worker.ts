/// <reference lib="webworker" />
import { diffRasters, type DiffResult, type Raster } from "./diff";

declare const self: DedicatedWorkerGlobalScope;

export interface DiffRequest { id: number; a: Raster | null; b: Raster | null }
export interface DiffResponse { id: number; result: DiffResult }

self.onmessage = (e: MessageEvent<DiffRequest>) => {
  const { id, a, b } = e.data;
  self.postMessage({ id, result: diffRasters(a, b) } satisfies DiffResponse);
};

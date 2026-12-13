import type { Plugin } from 'esbuild';

export interface VditorPatch {
  name: string;
  find: string;
  replace: string;
}

export const VDITOR_PATCHES: VditorPatch[];
export function applyVditorPatches(source: string): string;
export function vditorPatchPlugin(): Plugin;

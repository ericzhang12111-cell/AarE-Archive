import { clampExplodeProgress, type SectionalSeparateMode } from './detailPolicy.ts'

export interface PocketDisassemblyState {
  progress: number
  cutawayRotY: number
  cutawayRotX: number
  locksZ: number
  stackZ: number
  heatsinkY: number
  indexY: number
  guideOpacity: number
  depthScale: number
}

const MODE_DEPTH_SCALE: Record<SectionalSeparateMode, number> = {
  inspect: 0.48,
  single: 0.62,
  unbox: 0.34
}

function window01(t: number, start: number, end: number): number {
  if (end <= start) return t >= end ? 1 : 0
  return clampExplodeProgress((t - start) / (end - start))
}

function easeOutCubic(x: number): number {
  const c = clampExplodeProgress(x)
  return 1 - (1 - c) ** 3
}

/**
 * Pocket-Arcade inspired 2-phase mechanical disassembly choreography:
 * - Phase 1 (0.00 -> 0.56): smoothly rotate into 3/4 isometric cutaway angle,
 *   unseat captive corner fasteners first (`locksZ`), spread the main Z-stack
 *   (`stackZ`), and reveal dotted blueprint guide lines (`guideOpacity`).
 * - Phase 2 (0.48 -> 1.00): only AFTER the main plates clear along Z, eject the
 *   heat exchanger upward (+Y, `heatsinkY`) and slide the index cartridge downward
 *   (-Y, `indexY`) along dotted insertion axes.
 */
export function evaluatePocketDisassembly(
  progress: number,
  mode: SectionalSeparateMode
): PocketDisassemblyState {
  const p = clampExplodeProgress(progress)
  const cutaway = easeOutCubic(window01(p, 0.0, 0.48))
  return {
    progress: p,
    cutawayRotY: cutaway === 0 ? 0 : -0.54 * cutaway,
    cutawayRotX: cutaway === 0 ? 0 : 0.18 * cutaway,
    locksZ: easeOutCubic(window01(p, 0.0, 0.28)),
    stackZ: easeOutCubic(window01(p, 0.12, 0.56)),
    heatsinkY: easeOutCubic(window01(p, 0.48, 0.90)),
    indexY: easeOutCubic(window01(p, 0.54, 1.0)),
    guideOpacity: easeOutCubic(window01(p, 0.14, 0.34)),
    depthScale: MODE_DEPTH_SCALE[mode]
  }
}

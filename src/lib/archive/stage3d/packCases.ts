import type { CaseSummary } from '../../../shared/ipc.ts'
import { ATLAS_TILES } from './coverAtlas.ts'
import { BASE_WIN_H, BASE_WIN_W } from './geometry.ts'

export interface PackedRoomItem {
  index: number
  summary: CaseSummary
  shelfIndex: number
  slotIndex: number
  zSlot: number
  x: number
  z: number
  winW: number
  winH: number
  caseW: number
  caseH: number
  atlasTile: number
  isLabShell: boolean
  isEmptyFiller: boolean
}

export interface PackedRoomLayout {
  items: PackedRoomItem[]
  realCount: number
  shelfCount: number
  shelfNames: string[]
}

export const SLOTS_PER_SHELF = 36
// Keep whole shelves resident. Never alias one case's tile onto another.
export const SHELVES_PER_WINDOW = Math.floor(ATLAS_TILES / SLOTS_PER_SHELF)
export const WINDOW_CAPACITY = SLOTS_PER_SHELF * SHELVES_PER_WINDOW

export function shelfWindow(total: number, selectedIndex: number) {
  const anchor = Math.max(0, Math.min(total - 1, selectedIndex))
  const start = Math.floor(anchor / WINDOW_CAPACITY) * WINDOW_CAPACITY
  return { start, end: Math.min(start + WINDOW_CAPACITY, total), firstShelf: start / SLOTS_PER_SHELF }
}
export const DEFAULT_SHELF_PITCH_X = 4.55
export const DEFAULT_SLOT_PITCH_Z = 0.60

const KIND_RATIO: Record<CaseSummary['kind'], number> = {
  audio: 1.0,
  photo: 1.22,
  video: 1.38,
  mixed: 1.08,
  artbook: 0.85
}

function dimsForKind(kind: CaseSummary['kind']): {
  winW: number
  winH: number
  caseW: number
  caseH: number
} {
  const ratio = KIND_RATIO[kind] ?? 1.0
  let winW = BASE_WIN_W
  let winH = BASE_WIN_H
  if (ratio >= 1) {
    winW = Math.min(3.15, BASE_WIN_W * Math.sqrt(ratio))
    winH = winW / ratio
  } else {
    winH = Math.min(3.10, BASE_WIN_H / Math.sqrt(ratio))
    winW = winH * ratio
  }
  return {
    winW,
    winH,
    caseW: 3.74 + (winW - BASE_WIN_W),
    caseH: 3.28 + (winH - BASE_WIN_H)
  }
}

export function packRealCases(
  cases: CaseSummary[],
  includeFillers = true,
  slotPitchZ = DEFAULT_SLOT_PITCH_Z,
  shelfPitchX = DEFAULT_SHELF_PITCH_X
): PackedRoomLayout {
  const n = cases.length
  if (n === 0) {
    return { items: [], realCount: 0, shelfCount: 0, shelfNames: [] }
  }

  // Compact showcase stack for Style studio preview
  if (!includeFillers) {
    const items: PackedRoomItem[] = []
    for (let i = 0; i < n; i++) {
      const summary = cases[i]
      const { winW, winH, caseW, caseH } = dimsForKind(summary.kind)
      const tile = i % ATLAS_TILES
      items.push({
        index: i,
        summary,
        shelfIndex: 0,
        slotIndex: i,
        zSlot: i,
        x: 0,
        z: ((n - 1) * 0.5 - i) * 1.05,
        winW,
        winH,
        caseW,
        caseH,
        atlasTile: tile,
        isLabShell: summary.caseStyle === 'lab',
        isEmptyFiller: false
      })
    }
    return { items, realCount: n, shelfCount: 1, shelfNames: ['STUDIO SHOWCASE'] }
  }

  // Architectural gallery shelf layout (36 cases/shelf + balanced rear/front fillers for incomplete rows)
  const shelfCount = Math.max(1, Math.ceil(n / SLOTS_PER_SHELF))
  const items: PackedRoomItem[] = []
  const shelfNames: string[] = []

  for (let s = 0; s < shelfCount; s++) {
    const start = s * SLOTS_PER_SHELF
    const end = Math.min(n, start + SLOTS_PER_SHELF)
    const slice = cases.slice(start, end)
    const primaryKind = slice[0]?.kind.toUpperCase() ?? 'ARCHIVE'
    shelfNames.push(`SHELF ${String(s + 1).padStart(2, '0')} · ${primaryKind}`)

    const realOnShelf = slice.length
    const fillerCount = Math.max(0, SLOTS_PER_SHELF - realOnShelf)
    const rearFillers = Math.floor(fillerCount / 2)

    for (let j = 0; j < realOnShelf; j++) {
      const summary = slice[j]
      const { winW, winH, caseW, caseH } = dimsForKind(summary.kind)
      const stableTile = (start + j) % ATLAS_TILES
      const zSlot = rearFillers + j

      items.push({
        index: start + j,
        summary,
        shelfIndex: s,
        slotIndex: j,
        zSlot,
        x: s * shelfPitchX,
        z: zSlot * slotPitchZ,
        winW,
        winH,
        caseW,
        caseH,
        atlasTile: stableTile,
        isLabShell: summary.caseStyle === 'lab',
        isEmptyFiller: false
      })
    }
  }

  const realCount = items.length
  const emptyDims = dimsForKind('audio')
  let fillerIdx = realCount

  const pushFiller = (s: number, slot: number, zSlot: number): void => {
    items.push({
      index: fillerIdx++,
      summary: {
        caseId: `empty-${s}-${zSlot}`,
        archiveNo: 'ARC-0000',
        title: 'VAULT SLOT',
        kind: 'audio',
        itemCount: 0,
        pickedCount: 0,
        online: false
      },
      shelfIndex: s,
      slotIndex: slot,
      zSlot,
      x: s * shelfPitchX,
      z: zSlot * slotPitchZ,
      ...emptyDims,
      atlasTile: 0,
      isLabShell: false,
      isEmptyFiller: true
    })
  }

  for (let s = 0; s < shelfCount; s++) {
    const realOnShelf = Math.min(SLOTS_PER_SHELF, Math.max(0, n - s * SLOTS_PER_SHELF))
    const fillerCount = Math.max(0, SLOTS_PER_SHELF - realOnShelf)
    const rearFillers = Math.floor(fillerCount / 2)
    const frontFillers = fillerCount - rearFillers
    for (let k = 0; k < rearFillers; k++) {
      // Rear-end placeholders occupy zSlot 0..rearFillers-1 behind centered real cases
      pushFiller(s, k - rearFillers, k)
    }
    for (let f = 0; f < frontFillers; f++) {
      // Front-end placeholders occupy zSlot rearFillers+realOnShelf..35 in front of real cases
      pushFiller(s, realOnShelf + f, rearFillers + realOnShelf + f)
    }
  }

  return { items, realCount, shelfCount, shelfNames }
}

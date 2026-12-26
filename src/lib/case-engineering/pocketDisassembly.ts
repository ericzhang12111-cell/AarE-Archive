import * as THREE from 'three'
import type { SectionalSeparateMode } from './detailPolicy.ts'
import {
  evaluatePocketDisassembly,
  type PocketDisassemblyState
} from './pocketDisassemblyMath.ts'

export { evaluatePocketDisassembly, type PocketDisassemblyState }

export interface DisassemblyGuideHandle {
  lines: THREE.LineSegments
  update: (groups: THREE.Group[], opacity: number, yCenterOffset?: number) => void
  setTheme: (darkTheme: boolean) => void
  dispose: () => void
}

/**
 * Applies the 2-phase Pocket-Arcade disassembly choreography to the 9 sectional
 * layers (`list[0..8]`) using their authored `travel` axes.
 */
export function applyPocketDisassembly(
  assembly: { list: THREE.Group[]; travel: THREE.Vector3[] },
  progress: number,
  mode: SectionalSeparateMode
): { state: PocketDisassemblyState; mediaCarrierZ: number } {
  const state = evaluatePocketDisassembly(progress, mode)
  const depthScale = state.depthScale
  const { list, travel } = assembly

  for (let i = 0; i < list.length && i < travel.length; i++) {
    const group = list[i]
    const tv = travel[i]
    if (i === 8) {
      group.position.set(0, 0, tv.z * depthScale * state.locksZ)
    } else if (i === 1) {
      group.position.set(0, tv.y * state.heatsinkY, tv.z * depthScale * state.stackZ)
    } else if (i === 5) {
      group.position.set(0, tv.y * state.indexY, tv.z * depthScale * state.stackZ)
    } else {
      group.position.set(0, 0, tv.z * depthScale * state.stackZ)
    }
  }

  return {
    state,
    mediaCarrierZ: list[4]?.position.z ?? 0
  }
}

/**
 * Dotted blueprint assembly/insertion guide lines matching Pocket Arcade & AarE Case Lab:
 * - 4 corner lock axes connecting 01 Backplate -> 09 Captive locks
 * - 1 heatsink axis connecting 01 Backplate -> 02 Heat sink
 * - 1 index cartridge axis connecting 07 Aperture bezel -> 06 Index module
 */
export function createDisassemblyGuides(
  isRhineLab: boolean,
  darkTheme: boolean
): DisassemblyGuideHandle {
  const geo = new THREE.BufferGeometry()
  const posAttr = new THREE.BufferAttribute(new Float32Array(6 * 2 * 3), 3)
  const distAttr = new THREE.BufferAttribute(new Float32Array(6 * 2), 1)
  geo.setAttribute('position', posAttr)
  geo.setAttribute('lineDistance', distAttr)

  const mat = new THREE.LineDashedMaterial({
    color: darkTheme ? 0x9ec4d0 : 0x4b595b,
    dashSize: 0.06,
    gapSize: 0.075,
    transparent: true,
    depthWrite: false,
    opacity: 0
  })

  const lines = new THREE.LineSegments(geo, mat)
  lines.frustumCulled = false
  lines.renderOrder = 6
  lines.visible = false

  const x = (isRhineLab ? 2.25 : 2.0) - 0.115
  const y = (isRhineLab ? 1.75 : 1.65) - 0.115
  const indexX = isRhineLab ? -1.235 : 1.46
  const segments: Array<[number, number, number, number]> = [
    [-x, y, 0, 8],
    [x, y, 0, 8],
    [-x, -y, 0, 8],
    [x, -y, 0, 8],
    [0, 0.9, 0, 1],
    [indexX, 0, 6, 5]
  ]
  const tmpA = new THREE.Vector3()
  const tmpB = new THREE.Vector3()

  return {
    lines,
    update(groups: THREE.Group[], opacity: number, yCenterOffset = 0) {
      const clamped = Math.max(0, Math.min(1, opacity))
      mat.opacity = clamped
      lines.visible = clamped > 0.01 && groups.length >= 9
      if (!lines.visible) return

      for (let i = 0; i < segments.length; i++) {
        const [ax, ay, idxA, idxB] = segments[i]
        const a = groups[idxA].position
        const b = groups[idxB].position
        tmpA.set(ax + a.x, ay + yCenterOffset + a.y, a.z)
        tmpB.set(ax + b.x, ay + yCenterOffset + b.y, b.z)
        posAttr.setXYZ(2 * i, tmpA.x, tmpA.y, tmpA.z)
        posAttr.setXYZ(2 * i + 1, tmpB.x, tmpB.y, tmpB.z)
        distAttr.setX(2 * i, 0)
        distAttr.setX(2 * i + 1, tmpA.distanceTo(tmpB))
      }
      posAttr.needsUpdate = true
      distAttr.needsUpdate = true
    },
    setTheme(nextDark: boolean) {
      mat.color.setHex(nextDark ? 0x9ec4d0 : 0x4b595b)
    },
    dispose() {
      lines.removeFromParent()
      geo.dispose()
      mat.dispose()
    }
  }
}

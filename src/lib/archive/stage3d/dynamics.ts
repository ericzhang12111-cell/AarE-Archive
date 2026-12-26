export interface SpringState {
  value: number
  target: number
  velocity: number
  stiffness: number
  damping: number
}

export function createSpring(initial = 0, stiffness = 190, damping = 25): SpringState {
  return { value: initial, target: initial, velocity: 0, stiffness, damping }
}

export function stepSpring(s: SpringState, dt: number): boolean {
  const diff = s.target - s.value
  if (Math.abs(diff) < 0.00035 && Math.abs(s.velocity) < 0.00035) {
    s.value = s.target
    s.velocity = 0
    return false
  }
  const accel = s.stiffness * diff - s.damping * s.velocity
  s.velocity += accel * dt
  s.value += s.velocity * dt
  return true
}

export const SHELF_WAVE_PHASE_SLOTS = 2.4
const WAVE_RINGS = 4

export function roomSwell(
  dSlot: number,
  dShelf: number,
  amp = 1.25,
  staggerSlots = SHELF_WAVE_PHASE_SLOTS
): number {
  const staggeredSlot = dSlot + dShelf * staggerSlots
  return amp * Math.exp(-(staggeredSlot * staggeredSlot) / 36.0 - (dShelf * dShelf) / 1.9)
}

export type CameraPreset = 'room' | 'overview' | 'close'

export class RoomDynamics {
  readonly totalCount: number
  readonly lift: Float32Array
  readonly liftVel: Float32Array
  readonly zOffset: Float32Array
  readonly zOffsetVel: Float32Array
  readonly clear: Float32Array
  readonly clearVel: Float32Array

  focusX = createSpring(0, 145, 23)
  focusZ = createSpring(0, 145, 23)
  panX = createSpring(0, 145, 23)
  panY = createSpring(0, 145, 23)
  panZ = createSpring(0, 145, 23)
  inspect = createSpring(0, 64, 16.0)
  inspectOffsetX = createSpring(0, 72, 17)
  inspectScaleMul = createSpring(1, 72, 17)

  camYaw = createSpring(-0.96, 130, 22)
  camPitch = createSpring(0.145, 130, 22)
  camDist = createSpring(43.0, 130, 22)
  camFov = createSpring(12.2, 130, 22)

  swellHeight = 1.25
  selectLift = 1.55
  waveStagger = SHELF_WAVE_PHASE_SLOTS

  hoverShelf = -1
  hoverSlotSpring = createSpring(0, 180, 24)
  hoverAmp = createSpring(0, 150, 22)

  selectedIndex = 0
  hoveredIndex = -1
  inspectOn = false
  isIdlePaused = false

  private waveSlotInitialized = false
  private readonly centerWaveSlot = createSpring(0, 220, 27)
  private readonly posWaveSlots: SpringState[] = [
    createSpring(0, 58, 13.6),
    createSpring(0, 40, 11.4),
    createSpring(0, 30, 9.9),
    createSpring(0, 24, 8.9)
  ]
  private readonly negWaveSlots: SpringState[] = [
    createSpring(0, 44, 12.0),
    createSpring(0, 32, 10.2),
    createSpring(0, 25, 9.1),
    createSpring(0, 20, 8.2)
  ]

  getWaveCrestSlot(dShelf: number, selSlot: number): number {
    if (dShelf === 0) return selSlot
    const idx = Math.min(WAVE_RINGS - 1, Math.abs(dShelf) - 1)
    return dShelf > 0 ? this.posWaveSlots[idx].value : this.negWaveSlots[idx].value
  }

  constructor(totalCount: number) {
    this.totalCount = totalCount
    this.lift = new Float32Array(totalCount)
    this.liftVel = new Float32Array(totalCount)
    this.zOffset = new Float32Array(totalCount)
    this.zOffsetVel = new Float32Array(totalCount)
    this.clear = new Float32Array(totalCount)
    this.clearVel = new Float32Array(totalCount)
    if (totalCount > 0) {
      this.clear[0] = 1
      this.lift[0] = this.swellHeight + this.selectLift
    }
  }

  wake(): void {
    this.isIdlePaused = false
  }

  setWaveParams(
    swellHeight: number,
    selectLift: number,
    waveStagger = SHELF_WAVE_PHASE_SLOTS
  ): void {
    this.swellHeight = swellHeight
    this.selectLift = selectLift
    this.waveStagger = Number.isFinite(waveStagger) ? Math.max(0, Math.min(4.0, waveStagger)) : SHELF_WAVE_PHASE_SLOTS
    this.wake()
  }

  setCustomCamera(yaw: number, pitch: number, dist: number, fov: number, immediate = false): void {
    this.camYaw.target = yaw
    this.camPitch.target = pitch
    this.camDist.target = dist
    this.camFov.target = fov
    if (immediate) {
      this.camYaw.value = yaw
      this.camYaw.velocity = 0
      this.camPitch.value = pitch
      this.camPitch.velocity = 0
      this.camDist.value = dist
      this.camDist.velocity = 0
      this.camFov.value = fov
      this.camFov.velocity = 0
    }
    this.wake()
  }

  setCameraPreset(preset: CameraPreset): void {
    this.resetPan(false)
    if (preset === 'room') {
      this.camYaw.target = -0.96
      this.camPitch.target = 0.145
      this.camDist.target = 43.0
      this.camFov.target = 12.2
    } else if (preset === 'overview') {
      this.camYaw.target = -0.72
      this.camPitch.target = 0.56
      this.camDist.target = 46.0
      this.camFov.target = 22.0
    } else {
      this.camYaw.target = -0.52
      this.camPitch.target = 0.16
      this.camDist.target = 22.0
      this.camFov.target = 14.0
    }
    this.wake()
  }

  orbitBy(dYaw: number, dPitch: number): void {
    this.camYaw.target = Math.max(-1.45, Math.min(1.45, this.camYaw.target + dYaw))
    this.camPitch.target = Math.max(0.08, Math.min(1.15, this.camPitch.target + dPitch))
    this.wake()
  }

  zoomBy(delta: number): void {
    this.camDist.target = Math.max(14.0, Math.min(68.0, this.camDist.target + delta))
    this.wake()
  }

  panByScreen(dRight: number, dUp: number): void {
    const yaw = this.camYaw.target
    const pitch = this.camPitch.target
    const rightX = Math.cos(yaw)
    const rightZ = -Math.sin(yaw)
    const upX = -Math.sin(yaw) * Math.sin(pitch)
    const upY = Math.cos(pitch)
    const upZ = -Math.cos(yaw) * Math.sin(pitch)

    this.panX.target = Math.max(-60, Math.min(60, this.panX.target + rightX * dRight + upX * dUp))
    this.panY.target = Math.max(-4.5, Math.min(22, this.panY.target + upY * dUp))
    this.panZ.target = Math.max(-60, Math.min(60, this.panZ.target + rightZ * dRight + upZ * dUp))
    this.wake()
  }

  resetPan(immediate = false): void {
    this.panX.target = 0
    this.panY.target = 0
    this.panZ.target = 0
    if (immediate) {
      this.panX.value = 0
      this.panX.velocity = 0
      this.panY.value = 0
      this.panY.velocity = 0
      this.panZ.value = 0
      this.panZ.velocity = 0
    }
    this.wake()
  }

  setSelected(index: number, x: number, z: number, immediate = false): void {
    if (this.totalCount === 0) return
    this.setHovered(-1, -1, 0)
    this.selectedIndex = Math.max(0, Math.min(this.totalCount - 1, index))
    this.focusX.target = x
    this.focusZ.target = z
    if (immediate) {
      this.focusX.value = x
      this.focusX.velocity = 0
      this.focusZ.value = z
      this.focusZ.velocity = 0
      this.waveSlotInitialized = false
    }
    this.wake()
  }

  setHovered(index: number, shelf: number, slot: number): void {
    const changed = this.hoveredIndex !== index
    this.hoveredIndex = index
    if (index >= 0) {
      if (this.hoverShelf !== shelf) {
        this.hoverShelf = shelf
        this.hoverSlotSpring.value = slot
        this.hoverSlotSpring.velocity = 0
      }
      this.hoverSlotSpring.target = slot
      this.hoverAmp.target = 1
    } else {
      this.hoverAmp.target = 0
    }
    if (changed) this.wake()
  }

  setInspect(on: boolean): void {
    const next = on ? 2 : 0
    if (this.inspectOn !== on || this.inspect.target !== next) {
      this.setHovered(-1, -1, 0)
      this.inspectOn = on
      this.inspect.target = next
      this.wake()
    }
  }

  step(
    dtRaw: number,
    shelves: Int32Array,
    slots: Int32Array,
    selShelf: number,
    selSlot: number
  ): boolean {
    const dt = Math.min(Math.max(dtRaw, 0.0005), 0.04)
    let active = false

    if (stepSpring(this.focusX, dt)) active = true
    if (stepSpring(this.focusZ, dt)) active = true
    if (stepSpring(this.panX, dt)) active = true
    if (stepSpring(this.panY, dt)) active = true
    if (stepSpring(this.panZ, dt)) active = true
    if (stepSpring(this.inspect, dt)) active = true
    if (stepSpring(this.inspectOffsetX, dt)) active = true
    if (stepSpring(this.inspectScaleMul, dt)) active = true
    if (stepSpring(this.camYaw, dt)) active = true
    if (stepSpring(this.camPitch, dt)) active = true
    if (stepSpring(this.camDist, dt)) active = true
    if (stepSpring(this.camFov, dt)) active = true
    if (stepSpring(this.hoverSlotSpring, dt)) active = true
    if (stepSpring(this.hoverAmp, dt)) active = true

    const liftStiff = 200
    const liftDamp = 24
    const clearStiff = 120
    const clearDamp = 22
    const gapStiff = 190
    const gapDamp = 24

    const hovAmp = this.hoverAmp.value
    const hovSlot = this.hoverSlotSpring.value

    if (!this.waveSlotInitialized) {
      this.centerWaveSlot.value = selSlot
      this.centerWaveSlot.target = selSlot
      this.centerWaveSlot.velocity = 0
      for (let r = 0; r < WAVE_RINGS; r++) {
        this.posWaveSlots[r].value = selSlot
        this.posWaveSlots[r].target = selSlot
        this.posWaveSlots[r].velocity = 0
        this.negWaveSlots[r].value = selSlot
        this.negWaveSlots[r].target = selSlot
        this.negWaveSlots[r].velocity = 0
      }
      this.waveSlotInitialized = true
    }

    this.centerWaveSlot.target = selSlot
    if (stepSpring(this.centerWaveSlot, dt)) active = true
    for (let r = 0; r < WAVE_RINGS; r++) {
      this.posWaveSlots[r].target = r === 0 ? this.centerWaveSlot.value : this.posWaveSlots[r - 1].value
      if (stepSpring(this.posWaveSlots[r], dt)) active = true
      this.negWaveSlots[r].target = r === 0 ? this.centerWaveSlot.value : this.negWaveSlots[r - 1].value
      if (stepSpring(this.negWaveSlots[r], dt)) active = true
    }

    for (let i = 0; i < this.totalCount; i++) {
      const s = shelves[i]
      const slot = slots[i]
      const isSel = i === this.selectedIndex

      const dShelf = s - selShelf
      const absShelf = Math.abs(dShelf)
      const crestSlot =
        absShelf === 0
          ? selSlot
          : dShelf > 0
            ? this.posWaveSlots[Math.min(WAVE_RINGS - 1, absShelf - 1)].value
            : this.negWaveSlots[Math.min(WAVE_RINGS - 1, absShelf - 1)].value
      const dSlot = slot - crestSlot
      let targetLift = roomSwell(dSlot, dShelf, this.swellHeight, this.waveStagger)
      if (isSel) targetLift += this.selectLift

      if (hovAmp > 0.005 && s === this.hoverShelf && !isSel) {
        const hd = slot - hovSlot
        targetLift += 0.58 * hovAmp * Math.exp(-(hd * hd) / 4.5)
      }

      let targetZOff = 0
      if (s === selShelf && !isSel) {
        targetZOff = slot < selSlot ? -0.26 : 0.26
      }

      const shelfScale = absShelf === 0 ? 1 : 1 / (1 + 0.42 * Math.min(3, absShelf))
      const caseLiftStiff = liftStiff * shelfScale
      const caseLiftDamp = absShelf === 0 ? liftDamp : 2 * 0.88 * Math.sqrt(caseLiftStiff)

      const dLift = targetLift - this.lift[i]
      if (Math.abs(dLift) > 0.0004 || Math.abs(this.liftVel[i]) > 0.0004) {
        const a = caseLiftStiff * dLift - caseLiftDamp * this.liftVel[i]
        this.liftVel[i] += a * dt
        this.lift[i] += this.liftVel[i] * dt
        active = true
      } else {
        this.lift[i] = targetLift
        this.liftVel[i] = 0
      }

      const dGap = targetZOff - this.zOffset[i]
      if (Math.abs(dGap) > 0.0004 || Math.abs(this.zOffsetVel[i]) > 0.0004) {
        const a = gapStiff * dGap - gapDamp * this.zOffsetVel[i]
        this.zOffsetVel[i] += a * dt
        this.zOffset[i] += this.zOffsetVel[i] * dt
        active = true
      } else {
        this.zOffset[i] = targetZOff
        this.zOffsetVel[i] = 0
      }

      const targetClear = isSel || i === this.hoveredIndex ? 1 : 0
      const dClear = targetClear - this.clear[i]
      if (Math.abs(dClear) > 0.0004 || Math.abs(this.clearVel[i]) > 0.0004) {
        const a = clearStiff * dClear - clearDamp * this.clearVel[i]
        this.clearVel[i] += a * dt
        this.clear[i] = Math.max(0, Math.min(1, this.clear[i] + this.clearVel[i] * dt))
        active = true
      } else {
        this.clear[i] = targetClear
        this.clearVel[i] = 0
      }
    }

    this.isIdlePaused = !active
    return active
  }
}

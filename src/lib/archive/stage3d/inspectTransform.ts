import { Box3, Euler, MathUtils, Matrix4, Quaternion, Ray, Vector3 } from 'three'

/** The shelf camera is user configurable. Frame the lifted case in CSS pixels,
 * leaving space for the inspection controls, independently of the shelf zoom. */
export function inspectFrame(
  width: number, height: number, distance: number, fov: number,
  size: { w: number; h: number; d: number }, explode: number, solo: boolean,
  shift: number, pitch: number, yaw: number, specHeight = 120
) {
  const spread = MathUtils.smoothstep(explode, 0, 0.54)
  const lifted = MathUtils.smoothstep(explode, 0.35, 0.93)
  const narrow = width <= 980
  const rail = narrow ? 60 : 34
  // The spec can wrap in either locale. Use its rendered height and keep
  // the optical centre halfway between the top and the first visible control.
  const bottom = solo ? 76 + rail + specHeight : 76 + rail * MathUtils.smoothstep(explode, 0, 0.14)
  const top = 26
  const safeW = Math.max(120, width - 64 - 2 * Math.abs(shift))
  const safeH = Math.max(120, height - bottom - top)
  const cameraGap = Math.min(distance * 0.56, 24)
  const worldPerPx = 2 * cameraGap * Math.tan(MathUtils.degToRad(fov * 0.5)) / Math.max(1, height)
  // The CAD stack spreads 9 units along its optical axis, the heat sink
  // and index slide out vertically. Leave room for rotation and perspective.
  const extentW = size.w + spread * (5.6 + 1.8 * Math.abs(Math.sin(yaw)))
  const extentH = size.h + spread * (1.95 + 5.8 * Math.abs(Math.sin(pitch))) + 2.45 * lifted
  const scale = Math.min(safeW / extentW, safeH / extentH) * 0.94 * worldPerPx
  // At a steep angle the nearest corner projects larger than the centre.
  // Bound that projection without zooming in as the case turns edge-on.
  const sx = Math.abs(Math.sin(pitch)), cx = Math.abs(Math.cos(pitch))
  const sy = Math.abs(Math.sin(yaw)), cy = Math.abs(Math.cos(yaw))
  const depth = sx * size.h + cx * size.d
  const front = (sy * size.w + cy * depth) * 0.5 / cameraGap
  const fit = (px: number, span: number) => px * worldPerPx / (span + px * worldPerPx * front)
  const limit = Math.min(fit(safeW, cy * size.w + sy * depth), fit(safeH, cx * size.h + sx * size.d))
  return {
    offset: distance - cameraGap, worldPerPx, scale: Math.min(scale, limit), safeW, safeH,
    centerY: (bottom - top) * 0.5 * worldPerPx + 0.35 * spread * scale,
    centerX: shift * worldPerPx + 0.77 * spread * scale
  }
}

// Case geometry uses a floor anchor. Turn it around its optical centre instead.
export class InspectTransform {
  private readonly rotation = new Quaternion()
  private readonly angles = new Euler()
  private readonly pivot = new Vector3()
  private readonly offset = new Vector3()
  private readonly inverse = new Matrix4()
  private readonly bounds = new Box3()
  private readonly localRay = new Ray()

  rotate(position: Vector3, orientation: Quaternion, height: number, pitch: number, yaw: number): void {
    this.pivot.set(0, height * 0.5, 0)
    this.offset.copy(this.pivot).applyQuaternion(orientation)
    orientation.multiply(this.rotation.setFromEuler(this.angles.set(pitch, yaw, 0, 'YXZ')))
    position.add(this.offset.sub(this.pivot.applyQuaternion(orientation)))
  }

  record(matrix: Matrix4, size: { w: number; h: number; d: number }): void {
    this.inverse.copy(matrix).invert()
    this.bounds.min.set(-size.w / 2, 0, -size.d / 2)
    this.bounds.max.set(size.w / 2, size.h, size.d / 2)
    this.bounds.expandByScalar(0.025)
  }

  contains(ray: Ray): boolean {
    return !this.bounds.isEmpty() && this.localRay.copy(ray).applyMatrix4(this.inverse).intersectsBox(this.bounds)
  }
}

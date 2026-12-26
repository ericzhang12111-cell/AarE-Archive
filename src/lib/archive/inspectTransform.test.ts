import test from 'node:test'
import assert from 'node:assert/strict'
import { Matrix4, Quaternion, Ray, Vector3 } from 'three'
import { inspectFrame, InspectTransform } from './stage3d/inspectTransform.ts'

test('shelf camera presets keep the lifted shell inside the same inspection area', () => {
  const size = { w: 4.5, h: 3.5, d: 0.4 }
  for (const [width, height] of [[560, 488], [724, 569], [1232, 811]]) {
    for (const explode of [0, 0.3, 1]) {
      const reference = inspectFrame(width, height, 43, 12.2, size, explode, false, 0, 0, 0)
      for (const [distance, fov] of [[22, 14], [46, 22], [14, 12], [68, 20]]) {
        const frame = inspectFrame(width, height, distance, fov, size, explode, false, 0, 0, 0)
        assert.ok(frame.offset > 0 && frame.offset < distance)
        const px = frame.scale / frame.worldPerPx
        assert.ok(Math.abs(px - reference.scale / reference.worldPerPx) < 1e-6)
        assert.ok(px * size.w <= frame.safeW && px * size.h <= frame.safeH)
      }
    }
    const solo = inspectFrame(width, height, 43, 12.2, size, 0, true, 0, 0, 0)
    assert.ok(solo.safeH <= height - 190)
  }
})

test('a wrapped spec card moves the solo part up by half the added height', () => {
  const frame = (height: number, solo: boolean) => inspectFrame(
    724, 569, 43, 12, { w: 4.5, h: 3.5, d: 0.4 }, 0, solo, 0, 0, 0, height
  )
  const normal = frame(115, true)
  const wrapped = frame(149, true)
  assert.equal(normal.safeH - wrapped.safeH, 34)
  assert.ok(Math.abs((wrapped.centerY - normal.centerY) / normal.worldPerPx - 17) < 1e-6)
  assert.deepEqual(frame(115, false), frame(149, false))
})

test('ordinary shells rotate around the same centre at every viewing angle', () => {
  const hero = new InspectTransform()
  for (const yaw of [0, 0.5, Math.PI, 5.7]) {
    const position = new Vector3(1, 2, 3)
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.2)
    const centre = new Vector3(0, 1.7, 0).applyQuaternion(rotation).add(position)
    hero.rotate(position, rotation, 3.4, 0.8, yaw)
    assert.ok(new Vector3(0, 1.7, 0).applyQuaternion(rotation).add(position).distanceTo(centre) < 1e-6)
  }
})

test('hero hit testing survives reuse of the draw matrix and respects the thin rotated edge', () => {
  const hero = new InspectTransform()
  const transform = new Matrix4().makeRotationY(Math.PI / 2).setPosition(2, 0, 1)
  hero.record(transform, { w: 4, h: 3, d: 0.3 })
  transform.identity()
  const ray = new Ray(new Vector3(2, 1.5, 10), new Vector3(0, 0, -1))
  assert.ok(hero.contains(ray))
  assert.equal(ray.origin.z, 10)
  ray.origin.x += 0.25
  assert.ok(!hero.contains(ray))
})

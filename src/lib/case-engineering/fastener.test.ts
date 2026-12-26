import assert from 'node:assert/strict'
import test from 'node:test'
import * as THREE from 'three'
import { createFastenerDetail } from './fastener.ts'

test('the close-up is one pickable lock with a recessed socket and owned resources', () => {
  const part = createFastenerDetail()
  const parent = new THREE.Group()
  parent.add(part.root)
  const bounds = new THREE.Box3().setFromObject(part.root)
  assert.equal(part.root.userData.part, 8)
  assert.ok(bounds.min.z < -1.5 && bounds.max.z > 1.5)
  const hit = (x: number) => new THREE.Raycaster(
    new THREE.Vector3(x, 0, 3), new THREE.Vector3(0, 0, -1)
  ).intersectObject(part.root, true)[0]
  assert.equal(hit(0.01).object.name, 'Socket floor')
  assert.equal(hit(0.32).object.name, 'Hex socket')
  assert.ok(hit(0.01).distance - hit(0.32).distance > 0.15)

  const owned = new Set<THREE.BufferGeometry | THREE.Material>()
  part.root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      owned.add(o.geometry)
      owned.add(o.material)
    }
  })
  let released = 0
  for (const r of owned) r.addEventListener('dispose', () => released++)
  part.dispose()
  assert.equal(parent.children.length, 0)
  assert.equal(released, owned.size)
})

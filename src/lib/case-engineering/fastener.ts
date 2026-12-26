import * as THREE from 'three'

// The four installed fasteners stay on the assembly. Under magnification one
// representative part can fill the viewport, including the socket's inside.
export function createFastenerDetail() {
  const root = new THREE.Group()
  root.name = 'FST-09'
  root.userData.part = 8
  const titanium = new THREE.MeshStandardMaterial({ color: 0xb8bab9, metalness: 0.78, roughness: 0.31 })
  const lip = new THREE.MeshStandardMaterial({ color: 0xe2dfd7, metalness: 0.83, roughness: 0.22 })
  const gunmetal = new THREE.MeshStandardMaterial({ color: 0x616769, metalness: 0.72, roughness: 0.38 })
  const seal = new THREE.MeshStandardMaterial({ color: 0x232629, metalness: 0.15, roughness: 0.66 })
  const bronze = new THREE.MeshStandardMaterial({ color: 0xc38143, metalness: 0.68, roughness: 0.32 })
  const geometries: THREE.BufferGeometry[] = []

  function add(name: string, geometry: THREE.BufferGeometry, material: THREE.Material) {
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = true
    geometries.push(geometry)
    root.add(mesh)
  }

  type Profile = [number, number][]
  function turn(name: string, material: THREE.Material, profile: Profile) {
    const points = profile.map(([radius, z]) => new THREE.Vector2(radius, z))
    add(name, new THREE.LatheGeometry(points, 80).rotateX(Math.PI / 2), material)
  }

  turn('Shoulder', titanium, [
    [0, -1.53], [0.19, -1.53], [0.23, -1.49], [0.24, -1.46], [0.24, -0.19],
    [0.247, -0.15], [0.263, -0.12], [0.265, -0.10], [0.265, 0.92],
    [0.28, 0.96], [0.38, 1.02], [0, 1.02]
  ])
  const profile: Profile = []
  for (let i = 0; i < 9; i++) {
    const z = -1.42 + i * 0.135
    profile.push([0.239, z], [0.278, z + 0.027], [0.294, z + 0.044],
      [0.294, z + 0.072], [0.278, z + 0.084], [0.239, z + 0.11])
  }
  turn('Nine grip rings', gunmetal, profile)
  turn('Retainer', bronze, [[0.26, 0.79], [0.31, 0.81], [0.31, 0.85], [0.26, 0.87]])
  turn('Captive washer', seal, [
    [0.265, 0.92], [0.62, 0.92], [0.68, 0.94], [0.695, 0.97],
    [0.695, 1.023], [0.675, 1.052], [0.58, 1.063], [0.26, 1.063]
  ])
  turn('Collar', titanium, [
    [0, 1.04], [0.568, 1.04], [0.606, 1.075], [0.609, 1.093],
    [0.609, 1.25], [0.596, 1.27], [0.535, 1.317], [0, 1.317]
  ])
  turn('Polished rim', lip, [
    [0.596, 1.233], [0.622, 1.252], [0.622, 1.278], [0.588, 1.303],
    [0.545, 1.322], [0.52, 1.322], [0.51, 1.288]
  ])
  const head = new THREE.Shape()
  head.absarc(0, 0, 0.498, 0, Math.PI * 2, false)
  const socket = new THREE.Path()
  for (let i = 0; i < 6; i++) {
    const a = -i * Math.PI / 3
    const x = Math.cos(a) * 0.232, y = Math.sin(a) * 0.232
    if (i === 0) socket.moveTo(x, y)
    else socket.lineTo(x, y)
  }
  socket.closePath()
  head.holes.push(socket)
  const crown = new THREE.ExtrudeGeometry(head, {
    depth: 0.155, bevelSize: 0.022, bevelThickness: 0.022, bevelSegments: 3, curveSegments: 40
  })
  add('Hex socket', crown.translate(0, 0, 1.335), gunmetal)
  turn('Socket floor', seal, [[0, 1.318], [0.29, 1.318], [0.29, 1.326], [0, 1.326]])

  return {
    root,
    dispose() {
      root.removeFromParent()
      for (const g of geometries) g.dispose()
      for (const m of [titanium, lip, gunmetal, seal, bronze]) m.dispose()
    }
  }
}

import type { BufferGeometry, InstancedMesh, LightShadow, MeshStandardMaterial, Object3D, ShaderMaterial, Texture, WebGLRenderer } from 'three'

function nextFrame(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => resolve()))
}

// A user may switch skins or leave a workspace mid-link. Three's compileAsync
// polls material.currentProgram even after a renderer is gone, and misses the
// first variant when both the opaque and translucent variants share a material.
// After compile(), track the actual linked programs while this scene is alive.
export async function waitForPrograms(renderer: WebGLRenderer, current: () => boolean): Promise<void> {
  const gl = renderer.getContext()
  const ext = gl.getExtension('KHR_parallel_shader_compile')
  if (!ext) return
  const pending = new Set(renderer.info.programs ?? [])
  const deadline = performance.now() + 2000
  while (current() && !gl.isContextLost() && performance.now() < deadline) {
    for (const entry of pending) {
      if (!entry.program || gl.getProgramParameter(entry.program as WebGLProgram, ext.COMPLETION_STATUS_KHR)) {
        pending.delete(entry)
      }
    }
    if (!pending.size) return
    await nextFrame()
  }
}

// A texture's upload can outlive the JS call by many frames. Yield to input
// while the GPU drains the queue instead of blocking on first draw.
export async function uploadSceneTextures(
  renderer: WebGLRenderer, root: Object3D, current: () => boolean, skip?: Texture
): Promise<void> {
  const textures = new Set<Texture>()
  root.traverse(node => {
    const { material } = node as InstancedMesh
    if (!material) return
    for (const item of Array.isArray(material) ? material : [material]) {
      const m = item as MeshStandardMaterial
      for (const tex of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.emissiveMap]) {
        if (tex && tex !== skip && !tex.isRenderTargetTexture) textures.add(tex)
      }
    }
  })
  for (const tex of textures) renderer.initTexture(tex)
  const gl = renderer.getContext()
  if (!('fenceSync' in gl) || gl.isContextLost()) return
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
  if (!fence) return
  gl.flush()
  try {
    const deadline = performance.now() + 500
    do {
      await nextFrame()
      if (!current() || gl.isContextLost()) return
      if (gl.clientWaitSync(fence, 0, 0) !== gl.TIMEOUT_EXPIRED) break
    } while (performance.now() < deadline)
  } finally {
    if (!gl.isContextLost() && gl.isSync(fence)) gl.deleteSync(fence)
  }
}

// Three replaces its WebGL caches on restoration. Unregister the old caches'
// dispose handlers while the old context is lost, before any VAO or buffer can
// be deleted against the new context. CPU attributes remain available for upload.
export function releaseSceneBuffers(scene: Object3D): void {
  const geometries = new Set<BufferGeometry>()
  const textures = new Set<Texture>()
  const remember = (candidate: unknown) => {
    const texture = candidate as Texture | undefined
    if (texture?.isTexture && !texture.isRenderTargetTexture) textures.add(texture)
  }
  scene.traverse(node => {
    const mesh = node as InstancedMesh
    if (mesh.geometry?.isBufferGeometry) geometries.add(mesh.geometry)
    if (mesh.isInstancedMesh) mesh.dispose()
    if (mesh.material) {
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        for (const value of Object.values(material)) remember(value)
        const shader = material as ShaderMaterial
        if (shader.isShaderMaterial) {
          for (const uniform of Object.values(shader.uniforms)) remember(uniform.value)
        }
      }
    }
    const shadow = (node as Object3D & { shadow?: LightShadow }).shadow
    if (shadow?.map) {
      shadow.map.dispose()
      shadow.map = null
      shadow.needsUpdate = true
    }
  })
  for (const geometry of geometries) geometry.dispose()
  for (const texture of textures) texture.dispose()
}

import assert from 'node:assert/strict'
import test from 'node:test'
import { Group, Mesh, MeshStandardMaterial, Texture, WebGLRenderTarget, type WebGLRenderer } from 'three'
import { releaseSceneBuffers, uploadSceneTextures, waitForPrograms } from '../src/shared/threeContext.ts'

test('shader preparation checks both variants and stops querying when a new batch replaces it', async () => {
  const calls: number[] = []
  let active = true
  const gl = {
    getExtension: () => ({ COMPLETION_STATUS_KHR: 37297 }),
    isContextLost: () => false,
    getProgramParameter: (id: number) => {
      assert.ok(active)
      calls.push(id)
      return id === 2
    }
  }
  const renderer = {
    getContext: () => gl,
    info: { programs: [{ program: 1 }, { program: 2 }, { program: undefined }] }
  } as unknown as WebGLRenderer
  const previous = globalThis.requestAnimationFrame
  try {
    globalThis.requestAnimationFrame = (frame) => {
      active = false
      queueMicrotask(() => frame(16))
      return 1
    }
    await waitForPrograms(renderer, () => active)
    assert.deepEqual(calls, [1, 2])
  } finally {
    if (previous) globalThis.requestAnimationFrame = previous
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
  }
})

test('shared finish maps upload once, skip the dynamic cover and never upload a render target', async () => {
  const group = new Group()
  const finish = new Texture()
  const cover = new Texture()
  const target = new WebGLRenderTarget(4, 4)
  const panel = new MeshStandardMaterial({ map: cover, roughnessMap: finish, metalnessMap: finish })
  const glass = new MeshStandardMaterial({ map: target.texture })
  const mesh = new Mesh(undefined, [panel, glass])
  group.add(mesh, new Mesh(mesh.geometry, panel))
  const uploads: Texture[] = []
  const renderer = {
    initTexture: (t: Texture) => uploads.push(t),
    getContext: () => ({})
  } as unknown as WebGLRenderer
  await uploadSceneTextures(renderer, group, () => true, cover)
  assert.deepEqual(uploads, [finish])

  const disposed: string[] = []
  finish.addEventListener('dispose', () => disposed.push('finish'))
  cover.addEventListener('dispose', () => disposed.push('cover'))
  mesh.geometry.addEventListener('dispose', () => disposed.push('geometry'))
  target.texture.addEventListener('dispose', () => disposed.push('target'))
  releaseSceneBuffers(group)
  assert.deepEqual(disposed.sort(), ['cover', 'finish', 'geometry'])
  target.dispose()
})

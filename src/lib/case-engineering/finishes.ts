import * as T from 'three'
import { artwork, type Stock } from './parts.ts'
import aluminium from './anodized-normal.png?url'
import roughness from './anodized-roughness.png?url'
import steel from './steel-gloss.png?url'
import polymer from './molded-normal.png?url'

interface CachedFinishSet {
  grain: T.Texture
  anodized: T.Texture | null
  satin: T.Texture
}

const finishCache = new Map<boolean, Promise<CachedFinishSet>>()

function configureTile(map: T.Texture, repeat: number): T.Texture {
  map.wrapS = map.wrapT = T.RepeatWrapping
  map.repeat.setScalar(repeat)
  map.colorSpace = T.NoColorSpace
  map.anisotropy = 8
  return map
}

function loadFinishSet(dark: boolean): Promise<CachedFinishSet> {
  const existing = finishCache.get(dark)
  if (existing) return existing
  const promise = (async () => {
    const loader = new T.TextureLoader()
    const [grain, anodized, brushed] = await Promise.all([
      loader.loadAsync(dark ? aluminium : polymer),
      dark ? loader.loadAsync(roughness) : Promise.resolve(null),
      loader.loadAsync(steel)
    ])
    configureTile(grain, dark ? 0.54 : 0.88)
    if (anodized) configureTile(anodized, 0.54)

    // The specular-workflow scan is very glossy. Narrow its range for a satin
    // machined finish. Blue stays at 1 for glTF's packed metallic channel.
    // Keep the conversion on CPU; a GPU readback would stall behind PMREM.
    const satin = artwork('Satin steel', 768, 768, (c) => {
      c.drawImage(brushed.image, 0, 0)
      const pixels = c.getImageData(0, 0, 768, 768)
      const rgb = pixels.data
      for (let i = 0; i < rgb.length; i += 4) {
        rgb[i + 1] = 178 + (222 - rgb[i + 1]) * 2.6
        rgb[i] = rgb[i + 2] = 255
      }
      c.putImageData(pixels, 0, 0)
    }, { willReadFrequently: true })
    brushed.dispose()
    configureTile(satin, 0.51)
    return { grain, anodized, satin }
  })().catch((err) => {
    finishCache.delete(dark)
    throw err
  })
  finishCache.set(dark, promise)
  return promise
}

// Keep the shell colour independent of texture detail. The finish should
// change the shape of the highlight, not print a pattern on the object.
// Shared textures are cached per `dark` polarity and must NOT be disposed per assembly.
export async function finishes(dark: boolean, base: Stock, trim: Stock[]) {
  const { grain, anodized, satin } = await loadFinishSet(dark)
  const textures = new Set<T.Texture>([grain, satin])
  if (anodized) textures.add(anodized)

  base.normalMap = grain
  base.normalScale.setScalar(dark ? 1.25 : 0.18)
  if (anodized) {
    base.roughnessMap = anodized
    base.roughness = 0.89
  }

  for (const metal of trim) {
    metal.roughnessMap = metal.metalnessMap = satin
    metal.roughness /= 0.7
  }
  return textures
}

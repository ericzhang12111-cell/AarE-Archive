import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { CaseSkinId } from '../../style/types.ts'
import {
  isHighDetailSkin,
  resolveBaseSkin,
  resolveSectionalVariant,
  type BaseCaseSkinId
} from '../../case-engineering/detailPolicy.ts'
import archiveUrl from './models/archive.glb?url'
import blackoutUrl from './models/blackout.glb?url'
import frostUrl from './models/frost.glb?url'
import marbleUrl from './models/marble.glb?url'
import rhineUrl from './models/rhine.glb?url'
import rawManifest from './models/manifest.json'

export interface CaseCoverSpec {
  x0: number
  y0: number
  x1: number
  y1: number
  z: number
}

export interface CaseSizeSpec {
  w: number
  h: number
  d: number
}

export interface CaseManifestEntry {
  file: string
  triangles: number
  submeshes: number
  size: CaseSizeSpec
  cover: CaseCoverSpec
}

export interface CaseModelPart {
  name: string
  geometry: THREE.BufferGeometry
  material: THREE.Material
  renderOrder: number
  isIndexTab: boolean
  isDecal: boolean
}

export interface LoadedCaseModel {
  skin: CaseSkinId
  parts: CaseModelPart[]
  cover: CaseCoverSpec
  size: CaseSizeSpec
}

export interface CasePbrUniforms {
  uSelPos: { value: THREE.Vector3 }
  uKeyDir: { value: THREE.Vector3 }
  uFloorGlowColor: { value: THREE.Vector3 }
  uFloorGlowPower: { value: number }
  uFloorRadiusSq: { value: number }
  uSssColor: { value: THREE.Vector3 }
  uSssStrength: { value: number }
  uContactAoStrength: { value: number }
  uSlotDensityAo: { value: number }
  uAoTint: { value: THREE.Vector3 }
  uWarmTint: { value: THREE.Vector3 }
  uWarmTintMix: { value: number }
  uPolymerRoughness: { value: number }
  uRhineAgarMode: { value: number }
}

export const casePbrUniforms: CasePbrUniforms = {
  uSelPos: { value: new THREE.Vector3(0, 0, 0) },
  uKeyDir: { value: new THREE.Vector3(-0.5, 0.7, 0.5).normalize() },
  uFloorGlowColor: { value: new THREE.Vector3(1.0, 0.68, 0.36) },
  uFloorGlowPower: { value: 0.78 },
  uFloorRadiusSq: { value: 306.25 },
  uSssColor: { value: new THREE.Vector3(1.0, 0.67, 0.35) },
  uSssStrength: { value: 0.58 },
  uContactAoStrength: { value: 0.76 },
  uSlotDensityAo: { value: 1.0 },
  uAoTint: { value: new THREE.Vector3(0.42, 0.31, 0.22) },
  uWarmTint: { value: new THREE.Vector3(0.824, 0.706, 0.549) },
  uWarmTintMix: { value: 0.86 },
  uPolymerRoughness: { value: 0.58 },
  uRhineAgarMode: { value: 0.0 }
}

const MANIFEST = rawManifest as Record<BaseCaseSkinId, CaseManifestEntry>

const SKIN_GLB_URLS: Record<BaseCaseSkinId, string> = {
  archive: archiveUrl,
  blackout: blackoutUrl,
  rhine: rhineUrl,
  frost: frostUrl,
  marble: marbleUrl
}

const loader = new GLTFLoader()
const modelCache = new Map<CaseSkinId, Promise<LoadedCaseModel>>()

export function getCaseManifestEntry(skin: CaseSkinId): CaseManifestEntry {
  const base = resolveBaseSkin(skin)
  return MANIFEST[base] ?? MANIFEST.archive
}

export function buildCoverQuadFromSpec(cover: CaseCoverSpec): THREE.BufferGeometry {
  const { x0, y0, x1, y1, z } = cover
  const positions = new Float32Array([
    x0, y0, z,
    x1, y0, z,
    x1, y1, z,
    x0, y1, z
  ])
  const normals = new Float32Array([
    0, 0, 1,
    0, 0, 1,
    0, 0, 1,
    0, 0, 1
  ])
  const uvs = new Float32Array([
    0, 0,
    1, 0,
    1, 1,
    0, 1
  ])
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setIndex([0, 1, 2, 0, 2, 3])
  return geo
}

function injectPbrCaseEffects(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  isShellBody: boolean,
  isLeftBar: boolean
): void {
  mat.customProgramCacheKey = () =>
    `rhine-case-pbr-v5-${isShellBody ? 'body' : 'acc'}-${isLeftBar ? 'lbar' : 'std'}`
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSelPos = casePbrUniforms.uSelPos
    shader.uniforms.uKeyDir = casePbrUniforms.uKeyDir
    shader.uniforms.uFloorGlowColor = casePbrUniforms.uFloorGlowColor
    shader.uniforms.uFloorGlowPower = casePbrUniforms.uFloorGlowPower
    shader.uniforms.uFloorRadiusSq = casePbrUniforms.uFloorRadiusSq
    shader.uniforms.uSssColor = casePbrUniforms.uSssColor
    shader.uniforms.uSssStrength = casePbrUniforms.uSssStrength
    shader.uniforms.uContactAoStrength = casePbrUniforms.uContactAoStrength
    shader.uniforms.uSlotDensityAo = casePbrUniforms.uSlotDensityAo
    shader.uniforms.uAoTint = casePbrUniforms.uAoTint
    shader.uniforms.uWarmTint = casePbrUniforms.uWarmTint
    shader.uniforms.uWarmTintMix = isShellBody ? casePbrUniforms.uWarmTintMix : { value: 0.0 }
    shader.uniforms.uPolymerRoughness = casePbrUniforms.uPolymerRoughness
    shader.uniforms.uRhineAgarMode = casePbrUniforms.uRhineAgarMode
    shader.uniforms.uIsShellBody = { value: isShellBody ? 1.0 : 0.0 }
    shader.uniforms.uIsLeftBar = { value: isLeftBar ? 1.0 : 0.0 }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vCaseWorldPos;
        varying float vCaseLocalY;
        varying float vCaseLocalZ;
        varying vec3 vCaseWorldNormal;`
      )
      .replace(
        '#include <project_vertex>',
        `vec4 caseWp = vec4(transformed, 1.0);
        mat3 caseNMat = mat3(modelMatrix);
        #ifdef USE_INSTANCING
          caseWp = instanceMatrix * caseWp;
          caseNMat = mat3(modelMatrix * instanceMatrix);
        #endif
        caseWp = modelMatrix * caseWp;
        vCaseWorldPos = caseWp.xyz;
        vCaseLocalY = transformed.y;
        vCaseLocalZ = transformed.z;
        vCaseWorldNormal = normalize(caseNMat * objectNormal);
        #include <project_vertex>`
      )

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSelPos;
        uniform vec3 uKeyDir;
        uniform vec3 uFloorGlowColor;
        uniform float uFloorGlowPower;
        uniform float uFloorRadiusSq;
        uniform vec3 uSssColor;
        uniform float uSssStrength;
        uniform float uContactAoStrength;
        uniform float uSlotDensityAo;
        uniform vec3 uAoTint;
        uniform vec3 uWarmTint;
        uniform float uWarmTintMix;
        uniform float uPolymerRoughness;
        uniform float uRhineAgarMode;
        uniform float uIsShellBody;
        uniform float uIsLeftBar;
        varying vec3 vCaseWorldPos;
        varying float vCaseLocalY;
        varying float vCaseLocalZ;
        varying vec3 vCaseWorldNormal;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        if (uIsShellBody > 0.5 && uWarmTintMix > 0.001) {
          vec3 tintLin = pow(max(uWarmTint, vec3(0.0)), vec3(2.2));
          diffuseColor.rgb = mix(diffuseColor.rgb, tintLin, clamp(uWarmTintMix, 0.0, 1.0));
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        if (uIsShellBody > 0.5) {
          roughnessFactor = mix(roughnessFactor, clamp(uPolymerRoughness, 0.16, 0.96), 0.85);
        }
        // Tokuyoshi/Kaplanyan geometric specular anti-aliasing for sub-pixel chamfers
        vec3 dndu = dFdx(vCaseWorldNormal);
        vec3 dndv = dFdy(vCaseWorldNormal);
        float specVar = 0.25 * (dot(dndu, dndu) + dot(dndv, dndv));
        float kernelR2 = min(2.0 * specVar, 0.28);
        roughnessFactor = clamp(sqrt(clamp(roughnessFactor * roughnessFactor + kernelR2, 0.0, 1.0)), 0.22, 0.96);`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        vec3 caseWN = normalize(vCaseWorldNormal);
        vec3 viewWorldDir = normalize(cameraPosition - vCaseWorldPos);
        vec3 keyWorldDir = normalize(uKeyDir);
        float caseHeightNorm = smoothstep(0.0, 3.42, vCaseLocalY);
        float baseLiftAo = smoothstep(0.35, 1.90, vCaseWorldPos.y - vCaseLocalY);
        float faceZPenalty = mix(0.58, 1.0, abs(caseWN.z));
        float rawAo = (1.0 - caseHeightNorm) * (1.0 - baseLiftAo * 0.88) * faceZPenalty;
        float aoFactor = clamp(1.0 - rawAo * uContactAoStrength * clamp(uSlotDensityAo, 0.5, 1.5), 0.12, 1.0);
        vec3 creviceTone = mix(uAoTint, vec3(1.0), aoFactor);
        reflectedLight.directDiffuse *= mix(vec3(1.0), creviceTone, 0.55);
        reflectedLight.indirectDiffuse *= creviceTone;
        reflectedLight.indirectSpecular *= mix(vec3(1.0), creviceTone, 0.72);

        // Beer-Lambert stacked agar absorption & Fresnel rim translucency matching original RhinE Lab
        // (render_room_rhine.sh: sky .25 floor 1.5, stacked Beer-Lambert warm-taupe absorption)
        if (uRhineAgarMode > 0.5 && uIsShellBody > 0.5) {
          float restMask = 1.0 - baseLiftAo;
          float burial = 1.0 - smoothstep(0.0, 3.38, vCaseLocalY);
          float graze = 1.0 - abs(dot(caseWN, viewWorldDir));
          float faceVertical = smoothstep(0.10, 0.80, abs(caseWN.z) + abs(caseWN.x) * 0.4);
          float topBevel = smoothstep(3.38, 3.50, vCaseLocalY) * smoothstep(0.35, 0.85, caseWN.y);
          float stackDepth = ((1.35 + 2.20 * burial) * mix(0.85, 1.35, faceVertical) + restMask * 1.65) * (1.0 - topBevel * 0.45) * clamp(uContactAoStrength, 0.4, 1.6);
          vec3 agarAbsorb = pow(vec3(0.84, 0.87, 0.89), vec3(stackDepth));
          float dimSkyMass = mix(0.68, 1.0, baseLiftAo);
          reflectedLight.directDiffuse *= agarAbsorb * dimSkyMass;
          reflectedLight.indirectDiffuse *= agarAbsorb * dimSkyMass;
          reflectedLight.indirectSpecular *= mix(agarAbsorb * dimSkyMass, vec3(1.0), 0.18 + 0.35 * baseLiftAo);

          float thinRim = pow(clamp(graze, 0.0, 1.0), 3.2) * (0.28 + 0.26 * baseLiftAo + 0.24 * topBevel) * smoothstep(0.5, 3.45, vCaseLocalY);
          reflectedLight.indirectSpecular += vec3(0.88, 0.96, 1.0) * thinRim;

          if (uIsLeftBar > 0.5) {
            float footGlow = pow(1.0 - smoothstep(0.0, 2.85, vCaseLocalY), 1.55) * (0.35 + 0.85 * baseLiftAo);
            reflectedLight.indirectDiffuse += vec3(0.95, 0.93, 0.89) * footGlow * uFloorGlowPower * 0.65;
          }
        }

        float dSelXZ = length(vCaseWorldPos.xz - uSelPos.xz);
        float poolAtten = exp(-(dSelXZ * dSelXZ) / max(20.0, uFloorRadiusSq));
        float verticalScatter = pow(1.0 - smoothstep(0.0, 3.25, vCaseLocalY), 1.45);
        float backTrans = pow(clamp(dot(-viewWorldDir, keyWorldDir) * 0.5 + 0.5, 0.0, 1.0), 2.2) * 0.45;
        float wrapLight = max(0.0, (dot(caseWN, keyWorldDir) + 0.45) / 1.45) * 0.22;
        vec3 sssCol = pow(max(uSssColor, vec3(0.0)), vec3(2.2));
        vec3 floorCol = pow(max(uFloorGlowColor, vec3(0.0)), vec3(2.2));
        float creviceDamp = mix(0.28, 1.0, aoFactor);
        // Keep metal and printed inserts free of the polymer's internal scattering.
        reflectedLight.indirectDiffuse += floorCol * (poolAtten * verticalScatter * uFloorGlowPower * mix(0.045, 0.18, uIsShellBody) * creviceDamp);
        reflectedLight.indirectDiffuse += sssCol * ((poolAtten * verticalScatter * 0.42 + backTrans + wrapLight) * uIsShellBody * uSssStrength * 0.33 * creviceDamp);
        #ifdef AARE_FROST
          // A polished sheet is clearest face-on. Retain the opaque silhouette at grazing angles.
          float clarity = 1.0 - smoothstep(0.17, 0.49, uPolymerRoughness);
          float fresnel = pow(1.0 - clamp(abs(dot(caseWN, viewWorldDir)), 0.0, 1.0), 3.0);
          diffuseColor.a *= mix(1.0, 0.46 + 0.54 * fresnel, clarity);
          reflectedLight.indirectSpecular += fresnel * clarity * mix(vec3(0.64), floorCol, 0.32);
        #endif`
      )
  }
}

function tuneMaterial(
  rawMat: THREE.Material,
  meshName: string,
  skin: CaseSkinId
): { material: THREE.Material; renderOrder: number; isDecal: boolean } {
  const mat = rawMat.clone()
  const label = `${meshName} ${mat.name}`.toLowerCase()
  const isDecal =
    label.includes('decal_') ||
    label.includes('topographic') ||
    label.includes('r_etch') ||
    label.includes('r etch') ||
    label.includes('r_label') ||
    label.includes('r label') ||
    label.includes('label_paper_ext')

  if (mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshPhysicalMaterial) {
    mat.envMapIntensity = skin === 'blackout' ? 0.92 : skin === 'rhine' ? 0.78 : 0.68
    mat.roughness = Math.max(mat.roughness, skin === 'blackout' ? 0.23 : 0.18)
    // The exported frosted glass has no PBR factors. glTF's default metalness is 1.
    const frostedSheet = /磨砂半透明|毛玻璃/.test(label)
    if (frostedSheet) {
      mat.metalness = 0.02
      mat.roughness = 0.32
      if (skin === 'frost') {
        mat.defines = { ...mat.defines, AARE_FROST: 1 }
        mat.transparent = true
      }
    }
    if (mat instanceof THREE.MeshPhysicalMaterial) {
      if (typeof mat.anisotropy === 'number') {
        mat.anisotropy = Math.min(mat.anisotropy, 0.22)
      }
      if (typeof mat.transmission === 'number' && mat.transmission > 0) {
        mat.transmission = 0
        mat.opacity = Math.min(mat.opacity, 0.48)
        mat.transparent = true
      }
    }

    if (label.includes('status') && mat.emissiveIntensity > 0) {
      mat.toneMapped = true
      mat.emissiveIntensity = Math.min(mat.emissiveIntensity || 1.0, 1.05)
    }

    if (isDecal) {
      mat.transparent = true
      mat.depthWrite = false
      mat.polygonOffset = true
      mat.polygonOffsetFactor = -2
      mat.polygonOffsetUnits = -2
      mat.side = THREE.FrontSide
      mat.needsUpdate = true
      return { material: mat, renderOrder: 2, isDecal: true }
    }

    const isProtectedPart =
      label.includes('chrome') ||
      label.includes('screw') ||
      label.includes('ring') ||
      label.includes('copper') ||
      label.includes('print') ||
      label.includes('etch') ||
      label.includes('mini glass') ||
      label.includes('optical well') ||
      (mat.metalness > 0.35) ||
      label.includes('steel') ||
      label.includes('metal') ||
      label.includes('titanium') ||
      label.includes('brass') ||
      label.includes('orange') ||
      label.includes('pip') ||
      label.includes('ink') ||
      label.includes('label') ||
      label.includes('recess') ||
      label.includes('tray') ||
      label.includes('status') ||
      label.includes('white rule') ||
      label.includes('inlay') ||
      // MeshStandardMaterial defaults to intensity 1 even when its emissive colour is black.
      (mat.emissiveIntensity > 0 && mat.emissive.getHex() !== 0)

    const isLeftBar = skin === 'rhine' && (label.includes('left_bar') || label.includes('r_left'))
    if (skin === 'blackout' && label.includes('anodised')) {
      mat.roughness = Math.max(mat.roughness, 0.39)
    }
    const isShellBody = !isProtectedPart
    injectPbrCaseEffects(mat, isShellBody, isLeftBar)

    if (skin === 'rhine') {
      if (label.includes('inner_frost')) {
        mat.transparent = true
        mat.opacity = 0.74
        mat.depthWrite = true
        mat.side = THREE.FrontSide
        mat.needsUpdate = true
        return { material: mat, renderOrder: 1, isDecal: false }
      }
      if (label.includes('agar')) {
        mat.transparent = true
        mat.opacity = 0.88
        mat.depthWrite = true
        mat.side = THREE.FrontSide
        mat.needsUpdate = true
        return { material: mat, renderOrder: 0, isDecal: false }
      }
      if (isLeftBar) {
        mat.transparent = true
        mat.opacity = 0.84
        mat.depthWrite = true
        mat.side = THREE.FrontSide
        mat.needsUpdate = true
        return { material: mat, renderOrder: 0, isDecal: false }
      }
    }

    if (mat.opacity < 0.99 || mat.transparent) {
      mat.transparent = true
      mat.depthWrite = true
      mat.side = THREE.FrontSide
      mat.needsUpdate = true
      return { material: mat, renderOrder: 1, isDecal: false }
    }
  }
  return { material: mat, renderOrder: 0, isDecal: false }
}

/** Material.clone() drops the archive's onBeforeCompile hook. The isolated
 * viewer needs its own lights and must never change a live shelf's uniforms. */
export function cloneUnboxMaterial(source: THREE.Material, skin: CaseSkinId): THREE.Material {
  const mat = source.clone()
  if (!(mat instanceof THREE.MeshStandardMaterial)) return mat
  if (source instanceof THREE.MeshStandardMaterial) mat.defines = { ...source.defines }
  const base = resolveBaseSkin(skin)
  const dark = base === 'blackout'
  const lab = base === 'rhine'
  mat.customProgramCacheKey = () => 'unbox-' + source.customProgramCacheKey()
  mat.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer)
    const u = shader.uniforms
    if (!u.uIsShellBody) return
    u.uKeyDir = { value: new THREE.Vector3(-4.2, 6, 5.5).normalize() }
    u.uSelPos = { value: new THREE.Vector3() }
    u.uFloorGlowColor = { value: new THREE.Vector3(1, 0.77, 0.51) }
    u.uFloorGlowPower = { value: dark ? 0.16 : 0.34 }
    u.uFloorRadiusSq = { value: 36 }
    u.uSssColor = { value: new THREE.Vector3(1, 0.8, 0.62) }
    u.uSssStrength = { value: dark ? 0.025 : 0.28 }
    u.uContactAoStrength = { value: 0.38 }
    u.uSlotDensityAo = { value: 0.75 }
    u.uAoTint = { value: new THREE.Vector3(0.34, 0.3, 0.26) }
    u.uWarmTint = { value: new THREE.Vector3(0.92, 0.86, 0.76) }
    u.uWarmTintMix = { value: base === 'archive' ? 0.26 : 0 }
    u.uPolymerRoughness = { value: lab ? 0.26 : base === 'frost' ? 0.32 : 0.46 }
    u.uRhineAgarMode = { value: lab ? 1 : 0 }
  }
  return mat
}

export function loadCaseModel(skin: CaseSkinId): Promise<LoadedCaseModel> {
  const cached = modelCache.get(skin)
  if (cached) return cached

  if (isHighDetailSkin(skin)) {
    const baseSkin = resolveBaseSkin(skin)
    const entry = getCaseManifestEntry(baseSkin)
    const promise = (async (): Promise<LoadedCaseModel> => {
      const baseModel = await loadCaseModel(baseSkin)
      const dummyCanvas = document.createElement('canvas')
      dummyCanvas.width = 16
      dummyCanvas.height = 16
      const dctx = dummyCanvas.getContext('2d')
      if (dctx) {
        dctx.fillStyle = '#141618'
        dctx.fillRect(0, 0, 16, 16)
      }
      const dummyCover = new THREE.CanvasTexture(dummyCanvas)
      dummyCover.colorSpace = THREE.SRGBColorSpace

      const { makeAssembly } = await import('../../case-engineering/assembly.ts')
      const built = await makeAssembly(baseModel, dummyCover, {
        variant: resolveSectionalVariant(skin),
        exteriorOnly: true
      })
      try {
        built.root.position.y = baseModel.size.h * 0.5
        built.root.updateMatrixWorld(true)

        const EXTERIOR_LAYERS = new Set([0, 3, 5, 6, 7, 8])
        const keptMats = new Set<THREE.Material>()
        const keptTexs = new Set<THREE.Texture>()
        const parts: CaseModelPart[] = []

        for (let i = 0; i < built.list.length; i++) {
          if (!EXTERIOR_LAYERS.has(i)) continue
          built.list[i].traverse((obj) => {
            if (!(obj instanceof THREE.Mesh) || !obj.geometry) return
            const geo = obj.geometry.clone()
            geo.applyMatrix4(obj.matrixWorld)
            const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material
            keptMats.add(rawMat)
            const std = rawMat as THREE.MeshStandardMaterial
            for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap'] as const) {
              const tex = std[key]
              if (tex) keptTexs.add(tex)
            }
            parts.push({
              name: obj.name,
              geometry: geo,
              material: rawMat,
              renderOrder: obj.renderOrder,
              isIndexTab: false,
              isDecal: /decal|type plate|index paper|optical register/i.test(obj.name)
            })
          })
        }

        built.root.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return
          obj.geometry.dispose()
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
          for (const m of mats) {
            if (keptMats.has(m)) continue
            const std = m as THREE.MeshStandardMaterial
            for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap'] as const) {
              const tex = std[key]
              if (tex && !keptTexs.has(tex)) tex.dispose()
            }
            m.dispose()
          }
        })
        dummyCover.dispose()
        dummyCanvas.width = 0
        dummyCanvas.height = 0

        parts.sort((a, b) => a.renderOrder - b.renderOrder)
        return {
          skin,
          parts,
          cover: entry.cover,
          size: entry.size
        }
      } catch (err) {
        built.dispose()
        dummyCover.dispose()
        dummyCanvas.width = 0
        dummyCanvas.height = 0
        throw err
      }
    })().catch((err) => {
      modelCache.delete(skin)
      throw err
    })

    modelCache.set(skin, promise)
    return promise
  }

  const baseSkin = resolveBaseSkin(skin)
  const url = SKIN_GLB_URLS[baseSkin] ?? SKIN_GLB_URLS.archive
  const entry = getCaseManifestEntry(baseSkin)

  const promise = new Promise<LoadedCaseModel>((resolve, reject) => {
    loader.load(
      url,
      (gltf) => {
        gltf.scene.updateMatrixWorld(true)
        const parts: CaseModelPart[] = []

        gltf.scene.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh) || !obj.geometry) return
          const geo = obj.geometry.clone()
          geo.applyMatrix4(obj.matrixWorld)
          if (!geo.attributes.normal) {
            geo.computeVertexNormals()
          }

          const rawMat = Array.isArray(obj.material) ? obj.material[0] : obj.material
          const { material, renderOrder, isDecal } = rawMat
            ? tuneMaterial(rawMat, obj.name, baseSkin)
            : { material: new THREE.MeshStandardMaterial({ color: 0xeae8e3 }), renderOrder: 0, isDecal: false }

          parts.push({
            name: obj.name,
            geometry: geo,
            material,
            renderOrder,
            isIndexTab: obj.name.toLowerCase().includes('index'),
            isDecal
          })
        })

        parts.sort((a, b) => a.renderOrder - b.renderOrder)

        resolve({
          skin,
          parts,
          cover: entry.cover,
          size: entry.size
        })
      },
      undefined,
      (err) => {
        modelCache.delete(skin)
        reject(err)
      }
    )
  })

  modelCache.set(skin, promise)
  return promise
}

import * as THREE from 'three'
import { releaseSceneBuffers, uploadSceneTextures, waitForPrograms } from '../../shared/threeContext.ts'
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import type { CaseSkinId } from '../style/types.ts'
import {
  cloneUnboxMaterial,
  getCaseManifestEntry,
  loadCaseModel,
  type LoadedCaseModel
} from '../archive/stage3d/modelLoader.ts'
import {
  UNBOX_DURATION_MS,
  classifyCasePart,
  computeUnboxPhotoPlacement,
  evaluateUnboxFrame,
  type UnboxPartRole
} from './unboxChoreography.ts'
import {
  isHighDetailSkin,
  resolveBaseSkin,
  resolveSectionalVariant
} from '../case-engineering/detailPolicy.ts'
import {
  applyPocketDisassembly,
  createDisassemblyGuides,
  type DisassemblyGuideHandle
} from '../case-engineering/pocketDisassembly.ts'

interface SectionalUnboxAssembly {
  root: THREE.Group
  list: THREE.Group[]
  travel: THREE.Vector3[]
  separate: (t: number) => void
  dispose: () => void
}

interface UniqueMatState {
  mat: THREE.Material
  baseOpacity: number
  baseTransparent: boolean
  baseDepthWrite: boolean
}

export interface UnboxTargetRect {
  left: number
  top: number
  width: number
  height: number
}

export interface UnboxStageOptions {
  container: HTMLElement
  skin: CaseSkinId
  theme: 'dark' | 'light'
  photoUrl: string
  photoAspect?: number | null
  rotation?: 0 | 90 | 180 | 270
  flipH?: boolean
  flipV?: boolean
  targetRect: UnboxTargetRect | null
  onProgress?: (stage2dOpacity: number, t: number) => void
  onReady?: () => void
  onComplete: () => void
}

interface AnimatedPart {
  mesh: THREE.Mesh
  role: UnboxPartRole
  material: THREE.Material
  baseOpacity: number
  baseTransparent: boolean
  baseDepthWrite: boolean
}

function fadeShell(mat: THREE.Material, base: Omit<UniqueMatState, 'mat'>, opacity: number): void {
  const fading = opacity < 0.999
  const transparent = fading || base.baseTransparent
  mat.opacity = base.baseOpacity * opacity
  mat.depthWrite = !fading && base.baseDepthWrite
  if (mat.transparent !== transparent) {
    mat.transparent = transparent
    mat.needsUpdate = true
  }
}

// Telephoto cinema framing matching 01 ARCHIVE aesthetic with full headroom for exploded layers & top-slot extraction
const CAMERA_FOV = 18
const CAMERA_Z = 20.6
const TARGET_PHOTO_Z = 0.35

export class UnboxStage3D {
  private opts: UnboxStageOptions
  private renderer: THREE.WebGLRenderer | null = null
  private scene: THREE.Scene
  private camera: THREE.PerspectiveCamera
  private pmremTarget: THREE.WebGLRenderTarget | null = null
  private caseRoot: THREE.Group
  private partsGroup: THREE.Group
  private animatedParts: AnimatedPart[] = []
  private clonedMaterials: THREE.Material[] = []
  private opticalPane: THREE.Mesh<RoundedBoxGeometry, THREE.MeshPhysicalMaterial> | null = null

  private detailAssembly: SectionalUnboxAssembly | null = null
  private detailGuides: DisassemblyGuideHandle | null = null
  private detailBackingTex: THREE.CanvasTexture | null = null
  private uniqueDetailMats: UniqueMatState[] = []
  private detailMediaCarrierZ = 0

  private contactShadowTex: THREE.CanvasTexture
  private contactShadowSprite: THREE.Sprite
  private contactShadowMat: THREE.SpriteMaterial

  private photoPivot: THREE.Group
  private photoBackingGeo: THREE.BoxGeometry
  private photoBackingMat: THREE.MeshStandardMaterial
  private photoBackingMesh: THREE.Mesh
  private photoMesh: THREE.Mesh
  private photoGeo: THREE.PlaneGeometry
  private photoMat: THREE.MeshBasicMaterial
  private photoTexture: THREE.Texture | null = null
  private textureAspect: number | null = null
  private hintAspect: number | null = null
  private viewportW = 1
  private viewportH = 1

  private modelEntry = getCaseManifestEntry('archive')
  private modelReady = false
  private programsReady = false
  private preparing = false
  private gpuEpoch = 0
  private paused = false
  private progress = 0
  private lastFrameMs = 0
  private disposed = false
  private completed = false
  private rafId = 0
  private startMs = 0
  private restoreTimer = 0
  private lostAt = 0
  private ro: ResizeObserver | null = null

  private readonly startWorldPos = new THREE.Vector3()
  private readonly startWorldQuat = new THREE.Quaternion()
  private readonly endWorldPos = new THREE.Vector3()
  private readonly endWorldQuat = new THREE.Quaternion()
  private readonly tiltQuat = new THREE.Quaternion()
  private readonly tiltEuler = new THREE.Euler()

  constructor(opts: UnboxStageOptions) {
    this.opts = opts
    this.modelEntry = getCaseManifestEntry(opts.skin)
    if (opts.photoAspect && Number.isFinite(opts.photoAspect) && opts.photoAspect > 0) {
      this.hintAspect = opts.photoAspect
    }
    this.scene = new THREE.Scene()
    const w = Math.max(1, opts.container.clientWidth)
    const h = Math.max(1, opts.container.clientHeight)
    this.viewportW = w
    this.viewportH = h
    this.camera = new THREE.PerspectiveCamera(CAMERA_FOV, w / h, 0.2, 80)
    this.camera.position.set(0, 0, CAMERA_Z)
    this.camera.lookAt(0, 0, 0)

    this.caseRoot = new THREE.Group()
    this.partsGroup = new THREE.Group()
    this.caseRoot.add(this.partsGroup)
    this.scene.add(this.caseRoot)

    // Soft grounded studio contact shadow beneath the specimen case
    this.contactShadowTex = this.createContactShadowTexture(opts.theme)
    this.contactShadowMat = new THREE.SpriteMaterial({
      map: this.contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0
    })
    this.contactShadowSprite = new THREE.Sprite(this.contactShadowMat)
    this.contactShadowSprite.renderOrder = -2
    this.scene.add(this.contactShadowSprite)

    // Ultra-thin archival carrier plate that supports the photo during extraction and vanishes before 2D handover
    this.photoBackingGeo = new THREE.BoxGeometry(1, 1, 0.028)
    this.photoBackingMat = new THREE.MeshStandardMaterial({
      color: opts.theme === 'dark' ? 0x181a1d : 0xeae7df,
      roughness: 0.62,
      metalness: 0.14,
      transparent: true,
      opacity: 0,
      depthWrite: false
    })
    this.photoBackingMesh = new THREE.Mesh(this.photoBackingGeo, this.photoBackingMat)
    this.photoBackingMesh.position.z = -0.022
    this.photoBackingMesh.renderOrder = 2
    this.photoBackingMesh.visible = false

    this.photoGeo = new THREE.PlaneGeometry(1, 1)
    // Unlit & non-tone-mapped so extracted photo matches the 2D <img> sRGB color/exposure exactly at handover
    this.photoMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1,
      depthWrite: true,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    })
    this.photoPivot = new THREE.Group()
    this.photoMesh = new THREE.Mesh(this.photoGeo, this.photoMat)
    this.photoMesh.renderOrder = 3
    this.photoMesh.visible = false
    this.photoPivot.add(this.photoBackingMesh, this.photoMesh)
    this.scene.add(this.photoPivot)

    try {
      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance'
      })
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      renderer.setSize(w, h, false)
      renderer.outputColorSpace = THREE.SRGBColorSpace
      renderer.toneMapping = THREE.ACESFilmicToneMapping
      const isDarkSkin = resolveBaseSkin(opts.skin) === 'blackout'
      renderer.toneMappingExposure =
        opts.theme === 'dark' ? (isDarkSkin ? 1.12 : 1.02) : isDarkSkin ? 1.06 : 0.98
      renderer.setClearColor(0x000000, 0)
      renderer.domElement.style.width = '100%'
      renderer.domElement.style.height = '100%'
      renderer.domElement.style.display = 'block'
      opts.container.appendChild(renderer.domElement)
      this.renderer = renderer
      renderer.domElement.addEventListener('webglcontextlost', this.onContextLost)
      renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored)
      this.buildEnvironment(renderer)
      this.scene.environmentIntensity = isDarkSkin ? 0.78 : 0.56
    } catch {
      this.finishImmediately()
      return
    }

    this.setupLights(opts.theme, opts.skin)
    this.loadPhotoTexture(opts.photoUrl)
    void this.attachCaseModel(opts.skin)

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.resize())
      this.ro.observe(opts.container)
    }

    this.startMs = performance.now()
    this.rafId = requestAnimationFrame(this.tick)
  }

  private buildEnvironment(renderer: THREE.WebGLRenderer) {
    // Cache the limit before submitting the environment convolution so the
    // incoming photo doesn't need to drain the GPU queue to query it.
    renderer.capabilities.getMaxAnisotropy()
    const pmrem = new THREE.PMREMGenerator(renderer)
    const env = new RoomEnvironment()
    try {
      this.pmremTarget?.dispose()
      this.pmremTarget = pmrem.fromScene(env, 0.04)
      this.scene.environment = this.pmremTarget.texture
    } finally {
      env.dispose()
      pmrem.dispose()
    }
  }

  private readonly onContextLost = (event: Event) => {
    event.preventDefault()
    if (this.completed || this.disposed || this.restoreTimer) return
    cancelAnimationFrame(this.rafId)
    this.rafId = 0
    this.lostAt = performance.now()
    this.gpuEpoch++
    this.preparing = this.programsReady = false
    releaseSceneBuffers(this.scene)
    this.pmremTarget?.dispose()
    this.pmremTarget = null
    // A transient effect must never block access to the underlying photo.
    this.restoreTimer = window.setTimeout(() => this.finishImmediately(), 600)
  }

  private readonly onContextRestored = () => {
    if (!this.restoreTimer || !this.renderer || this.disposed || this.completed) return
    window.clearTimeout(this.restoreTimer)
    this.restoreTimer = 0
    try {
      this.buildEnvironment(this.renderer)
      this.resize()
      this.startMs += performance.now() - this.lostAt
      this.lastFrameMs = 0
      this.requestFrame()
    } catch {
      this.finishImmediately()
    }
  }

  private setupLights(theme: 'dark' | 'light', skin: CaseSkinId): void {
    const isDarkSkin = resolveBaseSkin(skin) === 'blackout'
    const hemi = new THREE.HemisphereLight(
      0xfffdfa,
      theme === 'dark' ? 0x201d19 : 0xbdb7ac,
      theme === 'dark' ? 0.82 : 0.95
    )
    this.scene.add(hemi)

    // Calibrated GPT Case Lab key + cool rim edge rig
    const keyDir = new THREE.DirectionalLight(0xffedd9, isDarkSkin ? 2.05 : 1.45)
    keyDir.position.set(-4.2, 6.0, 5.5)
    this.scene.add(keyDir)

    const edgeDir = new THREE.DirectionalLight(0xe5f3ff, isDarkSkin ? 2.3 : 1.65)
    edgeDir.position.set(3.4, 4.2, -5.0)
    this.scene.add(edgeDir)

    const coolRimPoint = new THREE.PointLight(0xc4dbff, isDarkSkin ? 9.5 : 4.2, 20, 1.5)
    coolRimPoint.position.set(4.8, -1.2, 2.8)
    this.scene.add(coolRimPoint)

    const warmWashPoint = new THREE.PointLight(0xffedce, isDarkSkin ? 4.4 : 2.4, 20, 1.5)
    warmWashPoint.position.set(-3.2, 2.2, 2.4)
    this.scene.add(warmWashPoint)
  }

  private createContactShadowTexture(theme: 'dark' | 'light'): THREE.CanvasTexture {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const ctx = canvas.getContext('2d')!
    const grad = ctx.createRadialGradient(128, 128, 6, 128, 128, 128)
    if (theme === 'dark') {
      grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)')
      grad.addColorStop(0.5, 'rgba(0, 0, 0, 0.28)')
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
    } else {
      grad.addColorStop(0, 'rgba(22, 26, 25, 0.42)')
      grad.addColorStop(0.52, 'rgba(26, 30, 30, 0.16)')
      grad.addColorStop(1, 'rgba(26, 30, 30, 0)')
    }
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, 256, 256)
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    return tex
  }

  private loadPhotoTexture(url: string): void {
    if (!url) return
    const loader = new THREE.TextureLoader()
    if (!/^(blob:|data:)/i.test(url)) {
      loader.setCrossOrigin('anonymous')
    }
    loader.load(
      url,
      (tex) => {
        if (this.disposed) {
          tex.dispose()
          return
        }
        tex.colorSpace = THREE.SRGBColorSpace
        tex.anisotropy = Math.min(4, this.renderer?.capabilities.getMaxAnisotropy() ?? 4)
        tex.center.set(0.5, 0.5)
        tex.repeat.set(this.opts.flipH ? -1 : 1, this.opts.flipV ? -1 : 1)
        const img = tex.image as { width?: number; height?: number } | undefined
        if (img && img.width && img.height && img.width > 0 && img.height > 0) {
          this.textureAspect = img.width / img.height
        }
        this.photoTexture = tex
        this.photoMat.map = tex
        this.photoMat.needsUpdate = true
        this.photoMesh.visible = true
      },
      undefined,
      () => {
        this.finishImmediately()
      }
    )
  }

  private createDetailBackingTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 512
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#141618'
    ctx.fillRect(0, 0, 512, 512)
    ctx.strokeStyle = '#2d3134'
    ctx.lineWidth = 4
    ctx.strokeRect(18, 18, 476, 476)
    ctx.strokeStyle = '#25292d'
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(42, 460)
    ctx.lineTo(470, 460)
    ctx.stroke()
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    return tex
  }

  private async attachCaseModel(skin: CaseSkinId): Promise<void> {
    try {
      // A sectional case needs only the original shell as a source. Building
      // the shelf's instanced copy here would construct and discard a second PCB.
      const model: LoadedCaseModel = await loadCaseModel(resolveBaseSkin(skin))
      if (this.disposed) return
      this.modelEntry = {
        file: '',
        triangles: 0,
        submeshes: model.parts.length,
        size: model.size,
        cover: model.cover
      }

      if (isHighDetailSkin(skin)) {
        try {
          const baseSkin = resolveBaseSkin(skin)
          const { makeAssembly } = await import('../case-engineering/assembly.ts')
          if (this.disposed) return
          const backing = this.createDetailBackingTexture()
          this.detailBackingTex = backing
          const built = await makeAssembly(model, backing, {
            variant: resolveSectionalVariant(skin)
          })
          if (this.disposed) {
            built.dispose()
            return
          }
          const guides = createDisassemblyGuides(
            baseSkin === 'rhine',
            this.opts.theme === 'dark'
          )
          // Deduplicate shared materials so fading the retreating stack never fights or ghosts
          const seen = new Set<THREE.Material>()
          const uniqueMats: UniqueMatState[] = []
          for (const layer of built.list) {
            layer.traverse((obj) => {
              if (obj instanceof THREE.Mesh) {
                const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
                for (const mat of mats) {
                  if (seen.has(mat)) continue
                  seen.add(mat)
                  uniqueMats.push({
                    mat,
                    baseOpacity: typeof mat.opacity === 'number' ? mat.opacity : 1,
                    baseTransparent: Boolean(mat.transparent),
                    baseDepthWrite: Boolean(mat.depthWrite)
                  })
                }
              }
            })
          }
          this.detailAssembly = built
          this.detailGuides = guides
          this.uniqueDetailMats = uniqueMats
          this.partsGroup.add(built.root, guides.lines)
          this.modelReady = true

          return
        } catch {
          this.detailGuides?.dispose()
          this.detailGuides = null
          this.detailBackingTex?.dispose()
          this.detailBackingTex = null
          this.detailAssembly = null
          this.uniqueDetailMats = []
        }
      }

      const halfH = model.size.h * 0.5
      for (const part of model.parts) {
        const mat = cloneUnboxMaterial(part.material, skin)
        this.clonedMaterials.push(mat)
        const baseOpacity = typeof mat.opacity === 'number' ? mat.opacity : 1
        const baseTransparent = Boolean(mat.transparent)
        const baseDepthWrite = Boolean(mat.depthWrite)

        if (!part.geometry.boundingBox) part.geometry.computeBoundingBox()
        const role = classifyCasePart(part.name, part.geometry.boundingBox ?? undefined)
        const mesh = new THREE.Mesh(part.geometry, mat)
        mesh.position.set(0, -halfH, 0)
        mesh.renderOrder = part.renderOrder
        this.partsGroup.add(mesh)

        this.animatedParts.push({
          mesh,
          role,
          material: mat,
          baseOpacity,
          baseTransparent,
          baseDepthWrite
        })
      }
      // Some exported front panels only contain printed marks. A physical
      // substrate keeps them readable as a single moving optical component.
      // The Lab case already has a lens, so its sheet lines the rear frame.
      const lab = resolveBaseSkin(skin) === 'rhine'
      const glass = new THREE.MeshPhysicalMaterial({
        color: this.opts.theme === 'dark' ? 0x91a6ae : 0x49585b,
        roughness: 0.19, metalness: 0.17, clearcoat: 0.85,
        clearcoatRoughness: 0.16, transparent: true, depthWrite: false,
        envMapIntensity: 1.35
      })
      glass.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
          vec3 eye = normalize(vViewPosition);
          float edge = pow(1.0 - abs(dot(normal, eye)), 2.0);
          float band = dot(reflect(-eye, normal), normalize(vec3(0.71, 0.32, -0.45)));
          float softbox = smoothstep(0.66, 0.85, abs(band));
          outgoingLight += vec3(0.33, 0.38, 0.42) * (softbox + edge);
          diffuseColor.a *= clamp(0.12 + edge * 0.72 + softbox * 0.09, 0.0, 1.0);
          #include <opaque_fragment>
        `)
      }
      const plate = new RoundedBoxGeometry(model.size.w - (lab ? 0.48 : 0.18), model.size.h - 0.12, 0.048, 3, 0.022)
      this.opticalPane = new THREE.Mesh(plate, glass)
      this.opticalPane.renderOrder = 1
      this.partsGroup.add(this.opticalPane)
      this.modelReady = true

    } catch {
      this.finishImmediately()
    }
  }

  setTargetRect(rect: UnboxTargetRect | null): void {
    this.opts.targetRect = rect
    if (this.paused) this.requestFrame()
  }

  setPhotoAspect(aspect: number | null): void {
    if (aspect && Number.isFinite(aspect) && aspect > 0) {
      this.hintAspect = aspect
    }
  }

  private resize(): void {
    if (!this.renderer || this.disposed) return
    const w = Math.max(1, this.opts.container.clientWidth)
    const h = Math.max(1, this.opts.container.clientHeight)
    this.viewportW = w
    this.viewportH = h
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h, false)
    if (this.paused) this.requestFrame()
  }

  private computeTargetWorldRect(): { x: number; y: number; w: number; h: number } {
    const vw = Math.max(1, this.opts.container.clientWidth)
    const vh = Math.max(1, this.opts.container.clientHeight)
    const dist = CAMERA_Z - TARGET_PHOTO_Z
    const halfH = dist * Math.tan((CAMERA_FOV * Math.PI) / 360)
    const halfW = halfH * (vw / vh)

    const tr = this.opts.targetRect
    if (!tr || tr.width <= 0 || tr.height <= 0) {
      const fallbackH = halfH * 1.4
      const aspect = this.resolveDisplayPhotoAspect({ w: 4, h: 3 })
      return { x: 0, y: 0, w: fallbackH * aspect, h: fallbackH }
    }
    const cx = tr.left + tr.width * 0.5
    const cy = tr.top + tr.height * 0.5
    return {
      x: ((cx / vw) * 2 - 1) * halfW,
      y: (1 - (cy / vh) * 2) * halfH,
      w: (tr.width / vw) * (2 * halfW),
      h: (tr.height / vh) * (2 * halfH)
    }
  }

  private resolveDisplayPhotoAspect(target: { w: number; h: number }): number {
    const rawAspect =
      this.textureAspect && Number.isFinite(this.textureAspect) && this.textureAspect > 0
        ? this.textureAspect
        : this.hintAspect && Number.isFinite(this.hintAspect) && this.hintAspect > 0
          ? this.hintAspect
          : null
    if (rawAspect) {
      const rot = this.opts.rotation ?? 0
      return rot === 90 || rot === 270 ? 1 / rawAspect : rawAspect
    }
    if (target.w > 0 && target.h > 0) {
      return target.w / target.h
    }
    return 4 / 3
  }

  private renderAt(tNorm: number): void {
    if (!this.renderer || this.disposed) return
    const vw = Math.max(1, this.opts.container.clientWidth)
    const vh = Math.max(1, this.opts.container.clientHeight)
    if (vw !== this.viewportW || vh !== this.viewportH) {
      this.resize()
    }
    const f = evaluateUnboxFrame(tNorm)

    // Telephoto cinema dolly-in returning to exact CAMERA_Z at t >= 0.90
    this.camera.position.z = CAMERA_Z + f.cameraDollyZ

    const isSectional = this.modelReady && this.detailAssembly !== null
    // Keep the optical centre fixed while the rest of the housing recedes.
    this.caseRoot.rotation.set(f.caseRotX, f.caseRotY, 0)
    this.caseRoot.position.set(f.casePosX + (isSectional ? 0.47 * f.frontSlideAside : 0),
      f.casePosY + (isSectional ? 0.22 * f.frontSlideAside : 0), 0)
    // Frame the physical span of the disassembled layers, even when a side
    // panel narrows the viewport. The final image still uses the measured DOM rect.
    const span = isSectional ? 12.35 : 11.3
    const fullScale = Math.min(1, (this.camera.aspect * 5.85) / this.modelEntry.size.w)
    const openScale = Math.min(isSectional ? 0.76 : 0.96, (this.camera.aspect * 5.7) / span)
    const caseScale = f.caseScale * THREE.MathUtils.lerp(fullScale, openScale, f.frontSlideAside)
    this.caseRoot.scale.setScalar(caseScale)
    this.caseRoot.updateMatrixWorld(true)

    const halfH = this.modelEntry.size.h * 0.5
    // Update soft grounded studio contact shadow
    const shadowW = isSectional ? 6.6 + f.frontSlideAside * 2.8 : 6.0
    this.contactShadowSprite.scale.set(shadowW, 1.35, 1)
    this.contactShadowSprite.position.set(
      this.caseRoot.position.x,
      this.caseRoot.position.y - halfH * caseScale - 0.36,
      f.shellRetreatZ - 4.5
    )
    this.contactShadowMat.opacity = f.contactShadowOpacity
    this.contactShadowSprite.visible = f.contactShadowOpacity > 0.005

    let activeCarrierDz = 0
    let activeCarrierDy = 0
    if (isSectional && this.detailAssembly) {
      const u = Math.max(0, Math.min(1, (tNorm - 0.14) / (0.46 - 0.14)))
      const explodeBeat = u < 0.5 ? 4 * u * u * u : 1 - ((-2 * u + 2) ** 3) / 2
      const { mediaCarrierZ } = applyPocketDisassembly(
        this.detailAssembly,
        explodeBeat,
        'unbox'
      )
      this.detailMediaCarrierZ = mediaCarrierZ
      activeCarrierDz = this.detailMediaCarrierZ

      // Reset group rotations before applying clean mechanical slide-aside clearances
      for (const lg of this.detailAssembly.list) {
        lg.rotation.set(0, 0, 0)
      }
      const list = this.detailAssembly.list
      // Depth separates on the mounting axes first. Track the front assembly
      // left and the heat spreader / PCB right, exposing the optical carrier.
      const shift = resolveBaseSkin(this.opts.skin) === 'rhine' ? 0 : 1.04
      for (const [layer, offset] of [2.25, 1.86, 1.38, 0.68, 0, 0, -2.24 - shift, -2.8 - shift * 0.6, -2.46 - shift].entries()) {
        list[layer].position.x += offset * f.frontSlideAside
      }
      list[8].position.z += 0.86 * f.lockUnseatSpin

      this.detailAssembly.root.position.z = f.shellRetreatZ
      if (this.detailGuides) {
        this.detailGuides.lines.position.z = f.shellRetreatZ
      }
      this.detailGuides?.update(list, f.guideOpacity * 0.72 * (1 - f.frontSlideAside * 0.55))

      const visibleStack = f.shellOpacity > 0.005
      for (const lg of list) {
        lg.visible = visibleStack
      }
      for (const item of this.uniqueDetailMats) {
        fadeShell(item.mat, item, f.shellOpacity)
      }
    } else if (this.modelReady) {
      this.partsGroup.position.set(0, f.caseDropY, f.shellRetreatZ)
      activeCarrierDy = 0.16 * f.sleeveSlideY
      activeCarrierDz = 0.34 * f.sleeveSlideY
      if (this.opticalPane) {
        const lab = resolveBaseSkin(this.opts.skin) === 'rhine'
        const move = lab ? f.parts.chassis : f.parts.front_cover
        this.opticalPane.position.set(move.dx + (lab ? 0.22 : 0), move.dy, move.dz + (lab ? -0.08 : 0.135))
        this.opticalPane.material.opacity = Math.min(f.shellOpacity, move.opacity)
        this.opticalPane.visible = this.opticalPane.material.opacity > 0.005
      }
      for (const p of this.animatedParts) {
        const isLabRim = p.role === 'rail_left' && resolveBaseSkin(this.opts.skin) === 'rhine'
        const move = f.parts[isLabRim ? 'chassis' : p.role]
        const opacity = Math.min(f.shellOpacity, move.opacity)
        p.mesh.position.set(move.dx - (isLabRim ? 0.36 * f.frontSlideAside : 0), move.dy - halfH, move.dz)
        p.mesh.rotation.set(move.rx, move.ry, 0)
        p.mesh.visible = opacity > 0.005
        fadeShell(p.material, p, opacity)
      }
    }

    // Seat photo cleanly in front of carrier plate (+0.055) with exact locked aspect across every frame
    const cov = this.modelEntry.cover
    const localCenter = new THREE.Vector3(
      (cov.x0 + cov.x1) * 0.5,
      (cov.y0 + cov.y1) * 0.5 - halfH + activeCarrierDy,
      cov.z + 0.055 + activeCarrierDz
    )
    this.startWorldPos.copy(localCenter).applyMatrix4(this.caseRoot.matrixWorld)
    this.caseRoot.getWorldQuaternion(this.startWorldQuat)

    const target = this.computeTargetWorldRect()
    const padW = (cov.x1 - cov.x0) * caseScale * 0.94
    const padH = (cov.y1 - cov.y0) * caseScale * 0.94
    const displayAspect = this.resolveDisplayPhotoAspect(target)
    const placement = computeUnboxPhotoPlacement({
      photoAspect: displayAspect,
      padW,
      padH,
      targetW: target.w,
      targetH: target.h,
      photoExtract: f.photoExtract
    })

    this.endWorldPos.set(target.x, target.y, TARGET_PHOTO_Z + f.photoPopZ)
    this.tiltEuler.set(0, f.photoTiltY, 0)
    this.tiltQuat.setFromEuler(this.tiltEuler)
    this.endWorldQuat.copy(this.tiltQuat)

    this.photoPivot.position.lerpVectors(this.startWorldPos, this.endWorldPos, f.photoExtract)
    this.photoPivot.quaternion.slerpQuaternions(this.startWorldQuat, this.endWorldQuat, f.photoExtract)

    const rot = this.opts.rotation ?? 0
    const rot90 = rot === 90 || rot === 270
    const meshW = rot90 ? placement.curH : placement.curW
    const meshH = rot90 ? placement.curW : placement.curH
    this.photoMesh.rotation.z = -(rot * Math.PI) / 180
    this.photoMesh.scale.set(meshW, meshH, 1)
    this.photoMesh.visible = this.photoTexture !== null && f.overlayOpacity > 0.001
    this.photoMat.opacity = 1

    const backingBorder = 1 + 0.028 * f.backingOpacity
    this.photoBackingMesh.rotation.z = this.photoMesh.rotation.z
    this.photoBackingMesh.scale.set(meshW * backingBorder, meshH * backingBorder, 1)
    this.photoBackingMat.opacity = f.backingOpacity
    this.photoBackingMesh.visible = this.photoTexture !== null && f.backingOpacity > 0.01

    this.opts.container.style.opacity = String(f.overlayOpacity)

    this.renderer.render(this.scene, this.camera)
    this.opts.onProgress?.(f.stage2dOpacity, f.t)
  }

  // Both the opaque shell and its translucent retreat need their own shader
  // variants. Prepare both before the animation clock starts, including after
  // context restoration. Never mutate the model loader's shared materials.
  private async preparePlayback(): Promise<void> {
    const renderer = this.renderer
    if (!renderer) return
    this.preparing = true
    const epoch = this.gpuEpoch
    const current = () => epoch === this.gpuEpoch && !this.disposed && !this.completed
    const fade = (opacity: number) => {
      for (const m of this.uniqueDetailMats) fadeShell(m.mat, m, opacity)
      for (const p of this.animatedParts) fadeShell(p.material, p, opacity)
    }
    try {
      fade(0.5)
      renderer.compile(this.scene, this.camera)
      fade(1)
      renderer.compile(this.scene, this.camera)
      await waitForPrograms(renderer, current)
      if (!current()) return
      await uploadSceneTextures(renderer, this.scene, current)
    } catch {
      if (!current()) return
      fade(1)
    }
    if (current()) {
      this.programsReady = true
      this.lastFrameMs = 0
      this.opts.onReady?.()
      this.requestFrame()
    }
  }

  private tick = (now: number): void => {
    if (this.disposed || this.completed) return
    this.rafId = 0
    if (!this.modelReady || !this.photoTexture || !this.programsReady) {
      if (this.modelReady && this.photoTexture && !this.preparing) {
        this.startMs = now
        void this.preparePlayback()
      }
      if (now - this.startMs > 1400) {
        this.finishImmediately()
        return
      }
      this.rafId = requestAnimationFrame(this.tick)
      return
    }
    // Shader setup and the first texture upload must not consume the latch beat.
    if (!this.paused && this.lastFrameMs) {
      const delta = THREE.MathUtils.clamp(now - this.lastFrameMs, 0, 64)
      this.progress = Math.min(1, this.progress + delta / UNBOX_DURATION_MS)
    }
    this.lastFrameMs = now
    this.renderAt(this.progress)
    if (this.progress >= 1) {
      this.finishImmediately()
      return
    }
    if (!this.paused) this.rafId = requestAnimationFrame(this.tick)
  }

  private requestFrame(): void {
    if (!this.rafId && !this.disposed && !this.completed && !this.restoreTimer) {
      this.rafId = requestAnimationFrame(this.tick)
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    this.lastFrameMs = 0
    this.requestFrame()
  }

  seek(fraction: number): void {
    if (!Number.isFinite(fraction)) return
    this.progress = THREE.MathUtils.clamp(fraction, 0, 1)
    this.setPaused(true)
  }

  private finishImmediately(): void {
    if (this.completed || this.disposed) return
    window.clearTimeout(this.restoreTimer)
    this.completed = true
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.opts.onProgress?.(1, 1)
    this.opts.onComplete()
  }

  skip(): void {
    this.finishImmediately()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    window.clearTimeout(this.restoreTimer)
    if (this.rafId) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.ro?.disconnect()
    this.ro = null

    for (const mat of this.clonedMaterials) {
      mat.dispose()
    }
    this.clonedMaterials = []
    this.animatedParts = []
    this.opticalPane?.geometry.dispose()
    this.opticalPane?.material.dispose()
    this.opticalPane = null
    this.detailGuides?.dispose()
    this.detailGuides = null
    this.detailAssembly?.dispose()
    this.detailAssembly = null
    this.uniqueDetailMats = []
    this.detailBackingTex?.dispose()
    this.detailBackingTex = null

    this.contactShadowMat.dispose()
    this.contactShadowTex.dispose()
    this.photoBackingGeo.dispose()
    this.photoBackingMat.dispose()
    this.photoGeo.dispose()
    this.photoMat.dispose()
    this.photoTexture?.dispose()
    this.photoTexture = null

    this.pmremTarget?.dispose()
    this.pmremTarget = null

    if (this.renderer) {
      const dom = this.renderer.domElement
      dom.removeEventListener('webglcontextlost', this.onContextLost)
      dom.removeEventListener('webglcontextrestored', this.onContextRestored)
      this.renderer.dispose()
      if (!this.renderer.getContext().isContextLost()) this.renderer.forceContextLoss()
      dom.parentElement?.removeChild(dom)
      this.renderer = null
    }
  }
}

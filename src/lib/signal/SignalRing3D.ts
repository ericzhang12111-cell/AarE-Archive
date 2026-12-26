import * as THREE from 'three'
import { releaseSceneBuffers } from '../../shared/threeContext.ts'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { RENDER_QUALITY_PRESETS, type RenderQualityId } from '../style/types.ts'
import type { RingPulse } from './ringMath.ts'
import type {
  Signal3DPerfStats,
  Signal3DSubjectId,
  SignalRenderConfig
} from './signalRenderConfig.ts'
import mobiusGlbUrl from './assets/mobius-ring.glb?url'
import rawFiber3d from './assets/ring-fiber3d.json'

interface Fiber3DAsset {
  count: number
  worldWidth: number
  bounds: { min: [number, number, number]; max: [number, number, number] }
  points: number[]
  normals: number[]
  sides: number[]
}

interface SubjectSceneRecord {
  root: THREE.Object3D
  triangles: number
  worldWidth: number
  mixer: THREE.AnimationMixer | null
  hasAnimation: boolean
  nonEmissiveEntries: Array<{ mesh: THREE.Mesh; mat: THREE.Material }>
  emissiveEntries: Array<{
    mesh: THREE.Mesh
    origMat: THREE.MeshStandardMaterial
    bloomMat: THREE.MeshBasicMaterial
    baseEmissiveIntensity: number
  }>
  glassMeshes: THREE.Mesh[]
  inlayMeshes: THREE.Mesh[]
}

const FIBER_3D = rawFiber3d as Fiber3DAsset
const MAX_SHADER_PULSES = 7

export interface SignalRing3DFrameInput {
  playing: boolean
  energy: number
  bass: number
  surge: number
  pulses: RingPulse[]
}

const FIBER_VERTEX_SHADER = /* glsl */ `
  attribute float aTrackU;
  attribute float aEdge;
  varying float vTrackU;
  varying float vEdge;

  void main() {
    vTrackU = aTrackU;
    vEdge = aEdge;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const FIBER_FRAGMENT_SHADER = /* glsl */ `
  uniform vec4 uPulses[${MAX_SHADER_PULSES}];
  uniform float uPulseGlow;
  uniform float uEnergy;
  uniform float uDarkMode;
  uniform float uPlaying;

  varying float vTrackU;
  varying float vEdge;

  void main() {
    float headBoost = 0.0;
    float trailGlow = 0.0;

    for (int i = 0; i < ${MAX_SHADER_PULSES}; i++) {
      vec4 p = uPulses[i];
      if (p.w < 0.5) continue;
      float head = p.x;
      float len = max(0.015, p.y);
      float alpha = p.z;
      float distBehind = fract(head - vTrackU);
      if (distBehind <= len) {
        float t = distBehind / len;
        float axial = pow(max(0.0, 1.0 - t), 1.45);
        float headSpike = exp(-pow(t * 9.5, 2.0));
        trailGlow += alpha * axial;
        headBoost += alpha * headSpike;
      }
    }

    float baseline = 0.032 + 0.055 * uEnergy * uPlaying;
    float radialCore = exp(-pow(vEdge * 2.5, 2.0));
    float radialSoft = exp(-pow(vEdge * 1.25, 2.0));

    float total = baseline * radialSoft + (trailGlow * radialSoft + headBoost * 1.15 * radialCore) * uPulseGlow;
    if (total <= 0.002) discard;

    vec3 deepOrange = mix(vec3(1.0, 0.34, 0.04), vec3(1.0, 0.38, 0.05), uDarkMode);
    vec3 hotCore = mix(vec3(1.0, 0.86, 0.62), vec3(1.0, 0.90, 0.70), uDarkMode);
    float coreMix = clamp((headBoost * 0.85 + trailGlow * 0.30) * radialCore, 0.0, 1.0);
    vec3 col = mix(deepOrange, hotCore, coreMix) * (total * mix(1.10, 1.50, uDarkMode));

    gl_FragColor = vec4(col, clamp(total * 0.82, 0.0, 1.0));
  }
`

const SIGNAL_FINAL_SHADER = {
  uniforms: {
    tScene: { value: null },
    tBloom: { value: null },
    uBgSrgb: { value: new THREE.Color('#0b0b0b') },
    uDarkMode: { value: 1.0 },
    uExposure: { value: 1.08 },
    uContrast: { value: 1.06 },
    uVignette: { value: 0.16 },
    uBloomEnabled: { value: 1.0 },
    uRingAspect: { value: 1.6 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tScene;
    uniform sampler2D tBloom;
    uniform vec3 uBgSrgb;
    uniform float uDarkMode;
    uniform float uExposure;
    uniform float uContrast;
    uniform float uVignette;
    uniform float uBloomEnabled;
    uniform float uRingAspect;
    varying vec2 vUv;

    const mat3 LINEAR_REC2020_TO_LINEAR_SRGB = mat3(
      vec3( 1.6605, -0.1246, -0.0182),
      vec3(-0.5876,  1.1329, -0.1006),
      vec3(-0.0728, -0.0083,  1.1187)
    );
    const mat3 LINEAR_SRGB_TO_LINEAR_REC2020 = mat3(
      vec3(0.6274, 0.0691, 0.0164),
      vec3(0.3293, 0.9195, 0.0880),
      vec3(0.0433, 0.0113, 0.8956)
    );

    vec3 agxDefaultContrastApprox(vec3 x) {
      vec3 x2 = x * x;
      vec3 x4 = x2 * x2;
      return + 15.5 * x4 * x2
             - 40.14 * x4 * x
             + 31.96 * x4
             - 6.868 * x2 * x
             + 0.4298 * x2
             + 0.1191 * x
             - 0.00232;
    }

    vec3 agxToneMapping(vec3 color) {
      const mat3 AgXInsetMatrix = mat3(
        vec3(0.856627153315983,  0.137318972929847,  0.11189821299995),
        vec3(0.0951212405381588, 0.761241990602591,  0.0767994186031903),
        vec3(0.0482516061458583, 0.101439036467562,  0.811302368396859)
      );
      const mat3 AgXOutsetMatrix = mat3(
        vec3( 1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
        vec3(-0.11060664309660323, 1.157823702216272,  -0.11060664309660294),
        vec3(-0.016493938717834573,-0.016493938717834257, 1.2519364065950405)
      );
      const float AgxMinEv = -12.47393;
      const float AgxMaxEv = 4.026069;
      color = LINEAR_SRGB_TO_LINEAR_REC2020 * max(color, vec3(0.0));
      color = AgXInsetMatrix * color;
      color = max(color, vec3(1e-10));
      color = log2(color);
      color = (color - AgxMinEv) / (AgxMaxEv - AgxMinEv);
      color = clamp(color, 0.0, 1.0);
      color = agxDefaultContrastApprox(color);
      color = AgXOutsetMatrix * color;
      color = pow(max(vec3(0.0), color), vec3(2.2));
      color = LINEAR_REC2020_TO_LINEAR_SRGB * color;
      return clamp(color, 0.0, 1.0);
    }

    vec3 linearToSrgb(vec3 c) {
      vec3 lo = c * 12.92;
      vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), c));
    }

    float ign(vec2 p) {
      return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
    }

    void main() {
      vec4 scenePx = texture2D(tScene, vUv);
      vec3 halo = uBloomEnabled > 0.5 ? texture2D(tBloom, vUv).rgb : vec3(0.0);

      // Straight-alpha unpremultiply for crisp zero-fringe AA against exact Paper / Void CSS background
      float a = clamp(scenePx.a, 0.0, 1.0);
      vec3 ringLin = a > 0.001 ? scenePx.rgb / a : vec3(0.0);
      ringLin += halo * mix(0.58, 1.0, uDarkMode);
      ringLin *= uExposure;

      vec3 ringMapped = agxToneMapping(ringLin);
      // Blender AgX - Base Contrast look + subtle chroma recovery
      ringMapped = pow(max(ringMapped, vec3(0.0)), vec3(1.12));
      vec3 ringSrgb = linearToSrgb(ringMapped);
      float ringLuma = dot(ringSrgb, vec3(0.2126, 0.7152, 0.0722));
      ringSrgb = mix(vec3(ringLuma), ringSrgb, 1.14);
      ringSrgb = clamp((ringSrgb - 0.5) * uContrast + 0.5, 0.0, 1.0);

      // Convert linear uBgSrgb uniform back to sRGB so empty pixels match CSS Paper #eeede7 / Void #0b0b0b byte-for-byte
      vec2 centered = (vUv - 0.5) * vec2(max(1.0, uRingAspect), 1.0);
      float r2 = dot(centered, centered);
      float vigMask = uDarkMode > 0.5 ? uVignette : 0.0;
      vec3 bgBaseSrgb = linearToSrgb(uBgSrgb);
      vec3 bgSrgb = bgBaseSrgb * (1.0 - vigMask * smoothstep(0.22, 1.28, r2));

      // The ring already includes HDR bloom. Spill onto uncovered background only.
      if (uBloomEnabled > 0.5 && a < 1.0) {
        vec3 spill = halo * uExposure;
        if (uDarkMode > 0.5) {
          bgSrgb += linearToSrgb(spill / (1.0 + spill)) * 0.44;
        } else {
          bgSrgb += (1.0 - bgSrgb) * spill / (0.12 + spill);
        }
      }
      vec3 outSrgb = mix(bgSrgb, ringSrgb, a);

      // 8-bit IGN dither eliminates gradient banding
      outSrgb += (ign(gl_FragCoord.xy) - 0.5) / 255.0;
      gl_FragColor = vec4(clamp(outSrgb, 0.0, 1.0), 1.0);
    }
  `
}

export class SignalRing3D {
  private readonly container: HTMLElement
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  private readonly camera: THREE.PerspectiveCamera
  private pmremGenerator: THREE.PMREMGenerator
  private envDayTarget: THREE.WebGLRenderTarget | null = null
  private envNightTarget: THREE.WebGLRenderTarget | null = null

  private readonly ringPivot = new THREE.Group()
  private mobiusRecord: SubjectSceneRecord | null = null
  private customRecord: SubjectSceneRecord | null = null
  private activeSubject: Signal3DSubjectId = 'mobius'
  private customUrl: string | null = null
  private subjectLoadToken = 0
  private fiberMesh: THREE.Mesh | null = null
  private shadowPlane: THREE.Mesh | null = null
  private shadowMat: THREE.ShadowMaterial | null = null

  // Lights
  private readonly keyTarget = new THREE.Object3D()
  private readonly keyLight = new THREE.DirectionalLight(0xffffff, 2.2)
  private readonly rimLightA = new THREE.DirectionalLight(0xeef4ff, 2.4)
  private readonly rimLightB = new THREE.DirectionalLight(0xeef4ff, 1.9)
  private readonly fillLight = new THREE.DirectionalLight(0xffe0c4, 0.7)
  private readonly hemiLight = new THREE.HemisphereLight(0xf6f5f0, 0x161618, 0.55)
  private readonly pulseLights = [
    new THREE.PointLight(0xff6b1a, 0, 2.2, 1.0),
    new THREE.PointLight(0xff7d28, 0, 2.0, 1.0)
  ]

  // Materials managed dynamically by theme & Render FX config
  private shellMat: THREE.MeshPhysicalMaterial | null = null
  private grooveMat: THREE.MeshStandardMaterial | null = null
  private clearOuterMat: THREE.MeshPhysicalMaterial | null = null
  private clearInnerMat: THREE.MeshPhysicalMaterial | null = null
  private coilMat: THREE.MeshPhysicalMaterial | null = null
  private coreMat: THREE.MeshStandardMaterial | null = null
  private brassMat: THREE.MeshStandardMaterial | null = null
  private inlayMat: THREE.MeshPhysicalMaterial | null = null
  private tickMat: THREE.MeshStandardMaterial | null = null
  private glassUniforms = {
    uGlassClarity: { value: 1.0 },
    uDarkMode: { value: 1.0 }
  }
  private shellSssUniforms = {
    uSssStrength: { value: 0.14 },
    uSssColor: { value: new THREE.Color('#fff1dc') },
    uDarkMode: { value: 0.0 }
  }

  private readonly fiberMat: THREE.ShaderMaterial
  private readonly pulseVecs: THREE.Vector4[] = Array.from(
    { length: MAX_SHADER_PULSES },
    () => new THREE.Vector4(0, 0.08, 0, 0)
  )

  // Multi-pass HDR pipeline (emissive-only selective bloom target prevents metallic bloom fog)
  private sceneTarget: THREE.WebGLRenderTarget
  private bloomSourceTarget: THREE.WebGLRenderTarget
  private readonly bloomOccluderMat = new THREE.MeshBasicMaterial({ color: 0x000000 })
  private readonly bloomInlayMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color().setRGB(1.0, 0.32, 0.06)
  })
  private readonly bloomPass: UnrealBloomPass
  private readonly finalQuadScene = new THREE.Scene()
  private readonly finalQuadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly finalQuadGeo: THREE.PlaneGeometry
  private readonly finalMat: THREE.ShaderMaterial

  private quality: RenderQualityId
  private config: SignalRenderConfig
  private theme: 'light' | 'dark'
  private msaaSamples = 0
  private activeDpr = 1
  private viewW = 640
  private viewH = 420
  private renderW = 640
  private renderH = 420
  private ringCenterY = 210
  private ringWidthCss = 480

  // Camera orbit / sway / zoom spring
  private yawCurrent = 0
  private yawTarget = 0
  private pitchCurrent = THREE.MathUtils.degToRad(10)
  private pitchTarget = THREE.MathUtils.degToRad(10)
  private zoomCurrent = 1.0
  private zoomTarget = 1.0
  private swayPhase = 0
  private orbitAccum = 0
  private dragging = false
  private dragLastX = 0
  private dragLastY = 0

  private triangles = 0
  private drawCalls = 0
  private readonly frameTimes = new Float32Array(24)
  private frameWrite = 0
  private frameCount = 0
  private lastTelemetryAt = 0
  private disposed = false
  private contextLost = false
  private needsRender = true
  private onWake?: () => void
  private onModelError?: () => void
  private shadowDirty = true
  private onStats?: (stats: Signal3DPerfStats) => void

  constructor(
    container: HTMLElement,
    initialTheme: 'light' | 'dark',
    initialQuality: RenderQualityId,
    initialConfig: SignalRenderConfig,
    callbacks?: {
      onWake?: () => void
      onModelError?: () => void
      onStats?: (stats: Signal3DPerfStats) => void
    }
  ) {
    this.container = container
    this.theme = initialTheme
    this.quality = initialQuality
    this.config = { ...initialConfig }
    this.onWake = callbacks?.onWake
    this.onModelError = callbacks?.onModelError
    this.onStats = callbacks?.onStats

    const qSpec = RENDER_QUALITY_PRESETS[initialQuality] ?? RENDER_QUALITY_PRESETS.ultra
    this.activeDpr = Math.min(window.devicePixelRatio || 1, qSpec.dprCap)

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      alpha: false
    })
    this.renderer.setPixelRatio(this.activeDpr)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.NoToneMapping
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.autoUpdate = false
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(18.5, 1.5, 0.25, 100)

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer)

    this.keyTarget.position.set(0, 0, 0)
    this.scene.add(this.keyTarget)
    this.keyLight.target = this.keyTarget
    this.keyLight.castShadow = true
    this.keyLight.shadow.mapSize.set(512, 512)
    this.keyLight.shadow.camera.near = 1
    this.keyLight.shadow.camera.far = 35
    this.keyLight.shadow.camera.left = -6.5
    this.keyLight.shadow.camera.right = 6.5
    this.keyLight.shadow.camera.top = 5.5
    this.keyLight.shadow.camera.bottom = -5.5
    this.keyLight.shadow.bias = -0.0005
    this.keyLight.shadow.normalBias = 0.025
    this.keyLight.shadow.radius = 14.0

    this.rimLightA.target = this.keyTarget
    this.rimLightB.target = this.keyTarget
    this.fillLight.target = this.keyTarget

    for (const rim of [this.rimLightA, this.rimLightB]) {
      rim.shadow.mapSize.set(1024, 1024)
      rim.shadow.camera.near = 1
      rim.shadow.camera.far = 22
      rim.shadow.camera.left = -3.8
      rim.shadow.camera.right = 3.8
      rim.shadow.camera.top = 2.8
      rim.shadow.camera.bottom = -2.8
      rim.shadow.bias = -0.0005
      rim.shadow.normalBias = 0.022
      rim.shadow.radius = 3.5
    }

    this.scene.add(
      this.keyLight,
      this.rimLightA,
      this.rimLightB,
      this.fillLight,
      this.hemiLight,
      this.ringPivot
    )
    this.ringPivot.add(this.pulseLights[0], this.pulseLights[1])

    // Light-mode airy museum shadow catcher under the floating ring (oversized so edges fade cleanly off-frame)
    this.shadowMat = new THREE.ShadowMaterial({ color: 0x2a2520, opacity: 0.055 })
    const shadowGeo = new THREE.PlaneGeometry(40, 40)
    shadowGeo.rotateX(-Math.PI / 2)
    this.shadowPlane = new THREE.Mesh(shadowGeo, this.shadowMat)
    this.shadowPlane.position.y = -1.92
    this.shadowPlane.receiveShadow = true
    this.scene.add(this.shadowPlane)

    // 2-lap glowing optical pulse filament
    this.fiberMat = new THREE.ShaderMaterial({
      uniforms: {
        uPulses: { value: this.pulseVecs },
        uPulseGlow: { value: this.config.inlayGlow },
        uEnergy: { value: 0 },
        uDarkMode: { value: initialTheme === 'dark' ? 1.0 : 0.0 },
        uPlaying: { value: 0.0 }
      },
      vertexShader: FIBER_VERTEX_SHADER,
      fragmentShader: FIBER_FRAGMENT_SHADER,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide
    })
    this.buildFiberMesh()

    // Multi-pass HDR MSAA scene target + depth-occluded emissive-only selective UnrealBloomPass
    this.msaaSamples = Math.min(qSpec.msaaSamples, this.renderer.capabilities.maxSamples || 0)
    this.sceneTarget = this.createSceneTarget(640, 420, this.msaaSamples)
    this.bloomSourceTarget = new THREE.WebGLRenderTarget(320, 210, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: 0
    })

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(320, 210),
      this.config.bloomStrength,
      this.config.bloomRadius,
      this.config.bloomThreshold
    )
    // Three's bloom pass writes its blurred mips back to the read buffer. Overwrite
    // the emissive mask so that we keep the halo alone, without a second HDR pair.
    this.bloomPass.blendMaterial.blending = THREE.NoBlending

    // Screen composite quad (unpremultiplied MSAA silhouette + AgX + emissive bloom halo + IGN dither)
    this.finalMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: this.sceneTarget.texture },
        tBloom: { value: this.bloomSourceTarget.texture },
        uBgSrgb: { value: new THREE.Color(initialTheme === 'dark' ? '#0b0b0b' : '#eeede7') },
        uDarkMode: { value: initialTheme === 'dark' ? 1.0 : 0.0 },
        uExposure: { value: this.config.exposure },
        uContrast: { value: this.config.contrast },
        uVignette: { value: this.config.vignette },
        uBloomEnabled: { value: this.config.bloomEnabled ? 1.0 : 0.0 },
        uRingAspect: { value: 1.5 }
      },
      vertexShader: SIGNAL_FINAL_SHADER.vertexShader,
      fragmentShader: SIGNAL_FINAL_SHADER.fragmentShader,
      depthTest: false,
      depthWrite: false
    })
    this.finalQuadGeo = new THREE.PlaneGeometry(2, 2)
    const quad = new THREE.Mesh(this.finalQuadGeo, this.finalMat)
    this.finalQuadScene.add(quad)

    this.activeSubject = 'mobius'
    this.applyLightingAndTheme()
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost)
    this.renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored)
    this.loadMobiusGlb()
  }

  get available(): boolean {
    return !this.contextLost && !this.disposed
  }

  private handleContextLost = (event: Event): void => {
    event.preventDefault()
    this.contextLost = true
    this.dragging = false
    releaseSceneBuffers(this.scene)
    releaseSceneBuffers(this.finalQuadScene)
    this.sceneTarget.dispose()
    this.bloomSourceTarget.dispose()
    this.bloomPass.dispose()
    this.envDayTarget?.dispose()
    this.envNightTarget?.dispose()
    this.envDayTarget = this.envNightTarget = null
    this.pmremGenerator.dispose()
    this.onWake?.()
  }

  private handleContextRestored = (): void => {
    if (this.disposed || !this.contextLost) return
    // Three rebuilds the renderer first. Generated reflections have no CPU
    // pixels to re-upload, so render the current studio map again.
    this.contextLost = false
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer)
    this.applyResizeTargets()
    this.applyLightingAndTheme()
    this.needsRender = true
    this.onWake?.()
  }

  private createSceneTarget(width: number, height: number, samples: number): THREE.WebGLRenderTarget {
    const clamped = Math.max(0, Math.min(samples, this.renderer.capabilities.maxSamples || 0))
    return new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: clamped
    })
  }

  private buildFiberMesh(): void {
    const count = FIBER_3D.count
    const pts = FIBER_3D.points
    const nrms = FIBER_3D.normals
    const sides = FIBER_3D.sides
    if (!count || pts.length < count * 3) return

    const halfWidth = 0.020
    const lift = 0.011
    const positions = new Float32Array((count + 1) * 2 * 3)
    const trackU = new Float32Array((count + 1) * 2)
    const edges = new Float32Array((count + 1) * 2)
    const indices: number[] = []

    for (let i = 0; i <= count; i++) {
      const src = i % count
      const i3 = src * 3
      const px = pts[i3] + nrms[i3] * lift
      const py = pts[i3 + 1] + nrms[i3 + 1] * lift
      const pz = pts[i3 + 2] + nrms[i3 + 2] * lift
      const sx = sides[i3] * halfWidth
      const sy = sides[i3 + 1] * halfWidth
      const sz = sides[i3 + 2] * halfWidth

      const v0 = i * 2
      const v1 = v0 + 1
      positions[v0 * 3] = px - sx
      positions[v0 * 3 + 1] = py - sy
      positions[v0 * 3 + 2] = pz - sz
      positions[v1 * 3] = px + sx
      positions[v1 * 3 + 1] = py + sy
      positions[v1 * 3 + 2] = pz + sz

      const u = i / count
      trackU[v0] = u
      trackU[v1] = u
      edges[v0] = -1
      edges[v1] = 1

      if (i < count) {
        const a = v0
        const b = v1
        const c = (i + 1) * 2
        const d = c + 1
        indices.push(a, c, b, b, c, d)
      }
    }

    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    geo.setAttribute('aTrackU', new THREE.BufferAttribute(trackU, 1))
    geo.setAttribute('aEdge', new THREE.BufferAttribute(edges, 1))
    geo.setIndex(indices)

    this.fiberMesh = new THREE.Mesh(geo, this.fiberMat)
    this.fiberMesh.renderOrder = 2
    this.fiberMesh.frustumCulled = false
    this.ringPivot.add(this.fiberMesh)
  }

  private buildStudioEnv(dark: boolean): THREE.WebGLRenderTarget {
    const envScene = new THREE.Scene()
    const geos: THREE.BufferGeometry[] = []
    const mats: THREE.Material[] = []

    const addPanel = (
      geo: THREE.BufferGeometry,
      color: THREE.ColorRepresentation,
      intensity: number,
      pos?: [number, number, number],
      lookOrigin = true,
      side: THREE.Side = THREE.FrontSide
    ) => {
      const col = new THREE.Color(color).multiplyScalar(intensity)
      const mat = new THREE.MeshBasicMaterial({ color: col, side })
      const mesh = new THREE.Mesh(geo, mat)
      if (pos) mesh.position.set(pos[0], pos[1], pos[2])
      if (lookOrigin) mesh.lookAt(0, 0, 0)
      envScene.add(mesh)
      geos.push(geo)
      mats.push(mat)
    }

    if (!dark) {
      // Mid-tone studio dome (matches build_ring.py world(..., 0.38)) + tabletop negative-fill flags for rich metallic copper crevices
      addPanel(
        new THREE.SphereGeometry(28, 32, 24),
        new THREE.Color().setRGB(0.76, 0.72, 0.65),
        0.40,
        undefined,
        false,
        THREE.BackSide
      )
      // Negative-fill dark-taupe reflection flags to carve burnished copper & brass contrast
      addPanel(new THREE.PlaneGeometry(14, 7), 0x2e2923, 0.26, [-9.5, -3.5, 4.5])
      addPanel(new THREE.PlaneGeometry(14, 7), 0x2e2923, 0.26, [9.5, -3.5, 4.5])
      addPanel(new THREE.PlaneGeometry(20, 5), 0x2a2520, 0.24, [0, -1.5, -11.0])
      // Key overhead-left warm softbox card
      addPanel(new THREE.PlaneGeometry(12, 12), 0xfff8ec, 3.60, [-5.5, 7.0, 8.0])
      // Rear-right studio rim softbox card
      addPanel(new THREE.PlaneGeometry(11, 10), 0xfaf9f5, 2.80, [6.5, 4.5, -5.0])
      // Gentle front-bottom warm bounce card
      addPanel(new THREE.PlaneGeometry(16, 10), 0xe8dfd0, 0.58, [2.0, -3.5, 9.5])
    } else {
      // Exact build_ring.py dark studio void: near-black dome (0.006,0.006,0.007) + tight Rim L/R & Top disks + minimal warm bounce
      addPanel(
        new THREE.SphereGeometry(28, 32, 24),
        new THREE.Color().setRGB(0.006, 0.006, 0.007),
        1.0,
        undefined,
        false,
        THREE.BackSide
      )
      addPanel(
        new THREE.CircleGeometry(2.0, 24),
        new THREE.Color().setRGB(0.92, 0.95, 1.0),
        3.4,
        [-7.0, 3.0, -4.0]
      )
      addPanel(
        new THREE.CircleGeometry(2.0, 24),
        new THREE.Color().setRGB(0.92, 0.95, 1.0),
        2.8,
        [7.0, 2.0, -5.0]
      )
      addPanel(
        new THREE.CircleGeometry(2.6, 24),
        new THREE.Color().setRGB(0.95, 0.97, 1.0),
        1.15,
        [-1.0, 8.0, 4.0]
      )
      addPanel(
        new THREE.CircleGeometry(2.8, 24),
        new THREE.Color().setRGB(1.0, 0.55, 0.30),
        0.22,
        [1.0, -4.0, 7.0]
      )
      // Subtle low warm-copper grazing accent cards so recessed coils retain burnt copper warmth without washing out shell
      addPanel(
        new THREE.PlaneGeometry(4.5, 1.8),
        new THREE.Color().setRGB(0.95, 0.45, 0.18),
        0.18,
        [-6.5, -2.5, 5.5]
      )
      addPanel(
        new THREE.PlaneGeometry(4.5, 1.8),
        new THREE.Color().setRGB(0.95, 0.45, 0.18),
        0.18,
        [6.5, -2.5, 5.5]
      )
    }

    const target = this.pmremGenerator.fromScene(envScene, 0.04)
    for (const g of geos) g.dispose()
    for (const m of mats) m.dispose()
    return target
  }

  private buildGlassMaterial(side: THREE.Side): THREE.MeshPhysicalMaterial {
    const isInner = side === THREE.BackSide ? 1.0 : 0.0
    const mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#ffffff'),
      roughness: 0.032,
      metalness: 0.0,
      ior: 1.46,
      reflectivity: 0.9,
      clearcoat: 1.0,
      clearcoatRoughness: 0.025,
      envMapIntensity: 0.95,
      transparent: true,
      opacity: side === THREE.FrontSide ? 0.14 : 0.08,
      depthWrite: false,
      side
    })

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGlassClarity = this.glassUniforms.uGlassClarity
      shader.uniforms.uDarkMode = this.glassUniforms.uDarkMode
      shader.uniforms.uIsInner = { value: isInner }
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uGlassClarity;
          uniform float uDarkMode;
          uniform float uIsInner;`
        )
        .replace(
          '#include <dithering_fragment>',
          `
          vec3 glassV = normalize(vViewPosition);
          float ndv = clamp(abs(dot(normalize(normal), glassV)), 0.0, 1.0);
          float clarity = clamp(uGlassClarity, 0.2, 1.6);
          if (uDarkMode > 0.5) {
            // Seen-through-glass void #0b0b0b: crystal-clear center + razor-thin curved edge reflection
            float fresnelDark = pow(1.0 - ndv, 3.8);
            float edgeRimDark = smoothstep(0.72, 0.985, 1.0 - ndv);
            float innerScale = mix(1.0, 0.35, uIsInner);
            vec3 edgeCol = mix(vec3(0.72, 0.46, 0.28), vec3(0.82, 0.84, 0.88), smoothstep(0.92, 0.995, 1.0 - ndv));
            gl_FragColor.rgb = gl_FragColor.rgb * (0.38 * edgeRimDark + 0.46) + edgeCol * (fresnelDark * 0.42 + edgeRimDark * 0.22) * clarity * innerScale;
            float darkAlpha = mix(0.035, 0.50 * innerScale, clamp(fresnelDark * 0.85 + edgeRimDark * 0.72, 0.0, 1.0));
            gl_FragColor.a = clamp(darkAlpha, 0.015, 0.54);
          } else {
            float fresnel = pow(1.0 - ndv, 4.5);
            float edgeRim = smoothstep(0.66, 0.995, 1.0 - ndv);
            vec3 rimTint = vec3(0.95, 0.78, 0.68);
            gl_FragColor.rgb += rimTint * fresnel * 0.24 * clarity;
            float baseAlpha = gl_FragColor.a;
            gl_FragColor.a = clamp(mix(baseAlpha * 0.08, min(0.72, baseAlpha * 2.8), fresnel + edgeRim * 0.42), 0.015, 0.74);
          }
          #include <dithering_fragment>
          `
        )
    }
    return mat
  }

  private buildShellMaterial(): THREE.MeshPhysicalMaterial {
    const mat = new THREE.MeshPhysicalMaterial({
      color: 0xddd6c8,
      roughness: 0.54,
      metalness: 0.0,
      sheen: 0.34,
      sheenRoughness: 0.48,
      sheenColor: new THREE.Color('#fff7eb'),
      clearcoat: 0.06,
      clearcoatRoughness: 0.38,
      envMapIntensity: 0.88
    })

    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSssStrength = this.shellSssUniforms.uSssStrength
      shader.uniforms.uSssColor = this.shellSssUniforms.uSssColor
      shader.uniforms.uDarkMode = this.shellSssUniforms.uDarkMode
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uSssStrength;
          uniform vec3 uSssColor;
          uniform float uDarkMode;`
        )
        .replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
          float sssWrap = 0.45 + 0.55 * max(0.0, dot(geometryNormal, normalize(vec3(-0.35, 0.65, 0.65))));
          float underLift = 0.35 + 0.65 * (1.0 - abs(geometryNormal.y));
          reflectedLight.indirectDiffuse += diffuseColor.rgb * uSssColor * (uSssStrength * mix(0.32, 0.06, uDarkMode) * sssWrap * underLift);`
        )
    }
    return mat
  }

  private loadMobiusGlb(): void {
    const loader = new GLTFLoader()
    loader.load(
      mobiusGlbUrl,
      (gltf) => {
        if (this.disposed) {
          this.disposeRawScene(gltf.scene)
          return
        }
        const root = gltf.scene

        this.shellMat = this.buildShellMaterial()
        this.grooveMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color().setRGB(0.13, 0.12, 0.11),
          roughness: 0.62,
          metalness: 0.0,
          emissive: new THREE.Color().setRGB(1.0, 0.30, 0.04),
          emissiveIntensity: 0.0
        })
        this.clearOuterMat = this.buildGlassMaterial(THREE.FrontSide)
        this.clearInnerMat = this.buildGlassMaterial(THREE.BackSide)
        this.coilMat = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color().setRGB(0.95, 0.52, 0.30),
          metalness: 0.96,
          roughness: 0.22,
          clearcoat: 0.16,
          clearcoatRoughness: 0.20,
          envMapIntensity: 1.25
        })
        this.coreMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color().setRGB(0.86, 0.50, 0.30),
          metalness: 0.95,
          roughness: 0.28,
          envMapIntensity: 1.15
        })
        this.brassMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color().setRGB(0.88, 0.70, 0.38),
          metalness: 0.96,
          roughness: 0.20,
          envMapIntensity: 1.15
        })
        this.inlayMat = new THREE.MeshPhysicalMaterial({
          color: new THREE.Color().setRGB(1.0, 0.30, 0.03),
          roughness: 0.40,
          metalness: 0.0,
          clearcoat: 0.40,
          clearcoatRoughness: 0.20,
          emissive: new THREE.Color().setRGB(1.0, 0.32, 0.06),
          emissiveIntensity: 0.76
        })
        this.tickMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color().setRGB(0.11, 0.105, 0.10),
          roughness: 0.72,
          metalness: 0.0,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2
        })

        const clearClones: THREE.Mesh[] = []
        const nonEmissiveEntries: Array<{ mesh: THREE.Mesh; mat: THREE.Material }> = []
        const glassMeshes: THREE.Mesh[] = []
        const inlayMeshes: THREE.Mesh[] = []
        let tris = 0

        root.traverse((obj) => {
          const mesh = obj as THREE.Mesh
          if (!mesh.isMesh) return
          const indexCount = mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position?.count ?? 0
          tris += Math.round(indexCount / 3)

          const rawMat = mesh.material as THREE.Material
          const name = (rawMat?.name || mesh.name || '').toLowerCase()
          if (rawMat) {
            const mats = Array.isArray(rawMat) ? rawMat : [rawMat]
            for (const m of mats) {
              const std = m as THREE.MeshStandardMaterial
              std.map?.dispose()
              std.normalMap?.dispose()
              std.roughnessMap?.dispose()
              std.metalnessMap?.dispose()
              std.aoMap?.dispose()
              std.emissiveMap?.dispose()
              m.dispose()
            }
          }

          if (name.includes('clear')) {
            mesh.material = this.clearOuterMat!
            mesh.renderOrder = 4
            mesh.castShadow = false
            mesh.receiveShadow = false
            glassMeshes.push(mesh)

            const inner = new THREE.Mesh(mesh.geometry, this.clearInnerMat!)
            inner.name = `${mesh.name}_inner`
            inner.position.copy(mesh.position)
            inner.rotation.copy(mesh.rotation)
            inner.scale.copy(mesh.scale)
            inner.renderOrder = 3
            clearClones.push(inner)
            glassMeshes.push(inner)
          } else if (name.includes('coil')) {
            mesh.material = this.coilMat!
            mesh.renderOrder = 1
            mesh.castShadow = true
            mesh.receiveShadow = true
            nonEmissiveEntries.push({ mesh, mat: this.coilMat! })
          } else if (name.includes('core')) {
            mesh.material = this.coreMat!
            mesh.renderOrder = 1
            mesh.castShadow = true
            mesh.receiveShadow = true
            nonEmissiveEntries.push({ mesh, mat: this.coreMat! })
          } else if (name.includes('brass') || name.includes('wire')) {
            mesh.material = this.brassMat!
            mesh.renderOrder = 1
            mesh.castShadow = true
            mesh.receiveShadow = true
            nonEmissiveEntries.push({ mesh, mat: this.brassMat! })
          } else if (name.includes('inlay')) {
            mesh.material = this.inlayMat!
            mesh.renderOrder = 1
            mesh.castShadow = false
            mesh.receiveShadow = false
            inlayMeshes.push(mesh)
          } else if (name.includes('tick')) {
            mesh.material = this.tickMat!
            mesh.renderOrder = 1
            mesh.castShadow = false
            mesh.receiveShadow = false
            nonEmissiveEntries.push({ mesh, mat: this.tickMat! })
          } else if (name.includes('groove')) {
            mesh.material = this.grooveMat!
            mesh.renderOrder = 0
            mesh.castShadow = true
            mesh.receiveShadow = true
            nonEmissiveEntries.push({ mesh, mat: this.grooveMat! })
          } else {
            mesh.material = this.shellMat!
            mesh.renderOrder = 0
            mesh.castShadow = true
            mesh.receiveShadow = true
            nonEmissiveEntries.push({ mesh, mat: this.shellMat! })
          }
        })

        for (const inner of clearClones) {
          root.add(inner)
        }

        this.mobiusRecord = {
          root,
          triangles: tris,
          worldWidth: FIBER_3D.worldWidth || 5.44,
          mixer: null,
          hasAnimation: false,
          nonEmissiveEntries,
          emissiveEntries: [],
          glassMeshes,
          inlayMeshes
        }
        this.ringPivot.add(root)
        this.syncSubjectVisibility()
        this.applyLightingAndTheme()
        this.needsRender = true
        this.onWake?.()
      },
      undefined,
      (err) => {
        console.error('[SignalRing3D] Failed to load mobius-ring.glb:', err)
      }
    )
  }

  private getActiveRecord(): SubjectSceneRecord | null {
    if (this.activeSubject === 'custom') return this.customRecord
    return this.mobiusRecord
  }

  private disposeSubjectRecord(record: SubjectSceneRecord | null): void {
    if (!record) return
    if (record.mixer) {
      record.mixer.stopAllAction()
      record.mixer.uncacheRoot(record.root)
    }
    this.ringPivot.remove(record.root)
    for (const em of record.emissiveEntries) {
      em.bloomMat.dispose()
    }
    this.disposeRawScene(record.root)
  }

  private disposeRawScene(root: THREE.Object3D): void {
    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    const textures = new Set<THREE.Texture>()
    const skeletons = new Set<THREE.Skeleton>()
    root.traverse((obj) => {
      const mesh = obj as THREE.SkinnedMesh
      if (!mesh.geometry) return
      geometries.add(mesh.geometry)
      if (mesh.isSkinnedMesh) skeletons.add(mesh.skeleton)
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const mat of mats) if (mat) materials.add(mat)
    })
    for (const geometry of geometries) geometry.dispose()
    for (const skeleton of skeletons) skeleton.dispose()
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) textures.add(value)
      }
      material.dispose()
    }
    for (const texture of textures) texture.dispose()
  }

  private loadExternalSubjectGlb(url: string): void {
    const token = ++this.subjectLoadToken
    const loader = new GLTFLoader()
    loader.load(
      url,
      (gltf) => {
        if (this.disposed || token !== this.subjectLoadToken) {
          this.disposeRawScene(gltf.scene)
          return
        }
        const rawRoot = gltf.scene
        let mixer: THREE.AnimationMixer | null = null
        let hasAnimation = false
        if (gltf.animations && gltf.animations.length > 0) {
          mixer = new THREE.AnimationMixer(rawRoot)
          const action = mixer.clipAction(gltf.animations[0])
          action.setLoop(THREE.LoopRepeat, Infinity)
          action.play()
          mixer.update(0)
          hasAnimation = true
        }

        // Wrap in a container so center & scale normalize any arbitrary GLB to worldWidth ~ 5.45
        const container = new THREE.Group()
        rawRoot.updateMatrixWorld(true)
        const box = new THREE.Box3().setFromObject(rawRoot)
        if (box.isEmpty()) {
          this.disposeRawScene(rawRoot)
          this.setSubject('mobius')
          this.onModelError?.()
          return
        }
        const size = new THREE.Vector3()
        const center = new THREE.Vector3()
        box.getSize(size)
        box.getCenter(center)
        const maxSpan = Math.max(size.x, size.y, size.z, 1e-3)
        const normScale = 5.45 / Math.max(size.x, maxSpan * 0.72)
        rawRoot.position.sub(center)
        container.scale.setScalar(normScale)
        container.add(rawRoot)

        const nonEmissiveEntries: SubjectSceneRecord['nonEmissiveEntries'] = []
        const emissiveEntries: SubjectSceneRecord['emissiveEntries'] = []
        let tris = 0

        container.traverse((obj) => {
          const mesh = obj as THREE.Mesh
          if (!mesh.isMesh) return
          if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
            mesh.frustumCulled = false
          }
          const indexCount = mesh.geometry.index
            ? mesh.geometry.index.count
            : (mesh.geometry.attributes.position?.count ?? 0)
          tris += Math.round(indexCount / 3)
          mesh.castShadow = true
          mesh.receiveShadow = true

          const mat = mesh.material as THREE.MeshStandardMaterial
          if (mat && mat.isMeshStandardMaterial) {
            const matName = (mat.name || mesh.name || '').toLowerCase()
            // Convert plume/feather cutouts from BLEND to sharp depth-sorted ALPHA CUTOUT
            if (mat.transparent || matName.includes('plume') || matName.includes('02')) {
              mat.transparent = false
              mat.alphaTest = 0.45
              mat.depthWrite = true
              mat.side = THREE.DoubleSide
              mat.needsUpdate = true
            }
            if (mat.emissiveMap || mat.emissive.r + mat.emissive.g + mat.emissive.b > 0.05) {
              const baseInt = mat.emissiveIntensity > 0 ? mat.emissiveIntensity : 1.4
              const bloomMat = new THREE.MeshBasicMaterial({
                color: mat.emissiveMap ? 0xffffff : mat.emissive.clone(),
                map: mat.emissiveMap ?? null,
                side: mat.side,
                alphaTest: 0
              })
              emissiveEntries.push({
                mesh,
                origMat: mat,
                bloomMat,
                baseEmissiveIntensity: baseInt
              })
            } else {
              nonEmissiveEntries.push({ mesh, mat })
            }
          } else if (mat) {
            nonEmissiveEntries.push({ mesh, mat })
          }
        })

        const rec: SubjectSceneRecord = {
          root: container,
          triangles: tris,
          worldWidth: 5.45,
          mixer,
          hasAnimation,
          nonEmissiveEntries,
          emissiveEntries,
          glassMeshes: [],
          inlayMeshes: []
        }

        this.ringPivot.add(container)
        this.disposeSubjectRecord(this.customRecord)
        this.customRecord = rec

        this.syncSubjectVisibility()
        this.applyLightingAndTheme()
        this.needsRender = true
        this.onWake?.()
      },
      undefined,
      (err) => {
        if (this.disposed || token !== this.subjectLoadToken) return
        console.warn('[SignalRing3D] Failed to load custom GLB:', err)
        this.setSubject('mobius')
        this.onModelError?.()
      }
    )
  }

  private syncSubjectVisibility(): void {
    if (this.mobiusRecord) this.mobiusRecord.root.visible = this.activeSubject === 'mobius'
    if (this.customRecord) this.customRecord.root.visible = this.activeSubject === 'custom'
    if (this.fiberMesh) this.fiberMesh.visible = this.activeSubject === 'mobius'
    const active = this.getActiveRecord()
    this.triangles = active?.triangles ?? 0
  }

  public setSubject(subject: Signal3DSubjectId, customUrl?: string | null): void {
    const nextUrl = subject === 'custom' ? (customUrl ?? this.customUrl) : null
    if (subject === 'custom' && !nextUrl) return
    const urlChanged = subject === 'custom' && nextUrl !== this.customUrl
    if (this.activeSubject === subject && !urlChanged) return

    this.activeSubject = subject
    if (subject === 'custom' && nextUrl) {
      this.customUrl = nextUrl
      this.loadExternalSubjectGlb(nextUrl)
    } else {
      this.subjectLoadToken++
      this.customUrl = null
      this.disposeSubjectRecord(this.customRecord)
      this.customRecord = null
    }

    this.syncSubjectVisibility()
    this.applyLightingAndTheme()
    this.needsRender = true
    this.onWake?.()
  }

  public getActiveSubject(): Signal3DSubjectId {
    return this.activeSubject
  }

  public setTheme(theme: 'light' | 'dark'): void {
    if (this.theme === theme) return
    this.theme = theme
    this.applyLightingAndTheme()
    this.needsRender = true
  }

  public setRenderConfig(next: SignalRenderConfig): void {
    this.config = { ...next }
    this.applyLightingAndTheme()
    this.needsRender = true
  }

  public setRenderQuality(qualityId: RenderQualityId): void {
    if (this.quality === qualityId) return
    this.quality = qualityId
    const qSpec = RENDER_QUALITY_PRESETS[qualityId] ?? RENDER_QUALITY_PRESETS.ultra
    const targetSamples = Math.min(qSpec.msaaSamples, this.renderer.capabilities.maxSamples || 0)

    this.activeDpr = Math.min(window.devicePixelRatio || 1, qSpec.dprCap)
    this.renderer.setPixelRatio(this.activeDpr)

    if (targetSamples !== this.msaaSamples) {
      this.msaaSamples = targetSamples
      this.sceneTarget.dispose()
      this.sceneTarget = this.createSceneTarget(this.renderW, this.renderH, targetSamples)
      this.finalMat.uniforms.tScene.value = this.sceneTarget.texture
    }

    this.keyLight.shadow.mapSize.set(512, 512)
    if (this.keyLight.shadow.map) {
      this.keyLight.shadow.map.dispose()
      this.keyLight.shadow.map = null
    }

    this.applyResizeTargets()
    this.applyLightingAndTheme()
    this.needsRender = true
  }

  private applyLightingAndTheme(): void {
    this.shadowDirty = true
    const dark = this.theme === 'dark'
    const c = this.config
    const qSpec = RENDER_QUALITY_PRESETS[this.quality] ?? RENDER_QUALITY_PRESETS.ultra

    const isMobius = this.activeSubject === 'mobius'
    if (this.available) {
      const environment = dark
        ? (this.envNightTarget ??= this.buildStudioEnv(true))
        : (this.envDayTarget ??= this.buildStudioEnv(false))
      this.scene.environment = environment.texture
    }
    this.scene.environmentIntensity =
      c.envIntensity * (isMobius ? (dark ? 0.58 : 0.78) : dark ? 0.98 : 0.92)
    this.glassUniforms.uGlassClarity.value = c.glassClarity
    this.glassUniforms.uDarkMode.value = dark ? 1.0 : 0.0
    this.shellSssUniforms.uDarkMode.value = dark ? 1.0 : 0.0
    this.shellSssUniforms.uSssColor.value.setRGB(
      dark ? 0.46 : 0.969,
      dark ? 0.43 : 0.902,
      dark ? 0.40 : 0.808
    )

    this.finalMat.uniforms.uBgSrgb.value.set(dark ? '#0b0b0b' : '#eeede7')
    this.finalMat.uniforms.uDarkMode.value = dark ? 1.0 : 0.0
    this.finalMat.uniforms.uExposure.value = c.exposure
    this.finalMat.uniforms.uContrast.value = c.contrast
    this.finalMat.uniforms.uVignette.value = c.vignette

    // Emissive-only bloom pass: metal coils & brass seam rings never enter bloomSourceTarget
    this.bloomPass.strength = c.bloomStrength * qSpec.bloomScale * (dark ? 0.85 : 0.35)
    this.bloomPass.radius = c.bloomRadius
    this.bloomPass.threshold = c.bloomThreshold * (dark ? 1.0 : 1.15)

    this.rimLightA.castShadow = dark && isMobius
    this.rimLightB.castShadow = dark && isMobius

    const L = c.lightIntensity
    if (!isMobius && dark) {
      // Sculptural portrait studio rig framing the upper-right diving head, golden halo & sweeping left tail loop
      this.keyLight.color.setRGB(1.0, 0.96, 0.90)
      this.keyLight.position.set(3.8, 5.2, 8.2)
      this.keyLight.intensity = 2.05 * L

      this.rimLightA.color.setRGB(0.68, 0.92, 0.90)
      this.rimLightA.position.set(-7.8, 3.8, -4.5)
      this.rimLightA.intensity = 2.35 * L

      this.rimLightB.color.setRGB(1.0, 0.78, 0.44)
      this.rimLightB.position.set(7.5, 4.5, -3.5)
      this.rimLightB.intensity = 2.15 * L

      this.fillLight.color.setRGB(0.95, 0.64, 0.34)
      this.fillLight.position.set(-1.0, -4.5, 7.2)
      this.fillLight.intensity = 0.55 * L

      this.hemiLight.color.setRGB(0.32, 0.34, 0.36)
      this.hemiLight.groundColor.setRGB(0.16, 0.12, 0.09)
      this.hemiLight.intensity = 0.48 * L
    } else if (!isMobius && !dark) {
      // Architectural gallery studio rig for textured ink-and-gold subjects on Light Paper
      this.keyLight.color.setRGB(1.0, 0.98, 0.94)
      this.keyLight.position.set(3.2, 5.8, 8.5)
      this.keyLight.intensity = 1.65 * L

      this.rimLightA.color.setRGB(0.86, 0.94, 0.95)
      this.rimLightA.position.set(-6.8, 3.2, -4.2)
      this.rimLightA.intensity = 0.90 * L

      this.rimLightB.color.setRGB(1.0, 0.84, 0.58)
      this.rimLightB.position.set(6.8, 4.2, -3.8)
      this.rimLightB.intensity = 1.20 * L

      this.fillLight.color.setRGB(1.0, 0.95, 0.88)
      this.fillLight.position.set(-1.5, -2.5, 8.8)
      this.fillLight.intensity = 0.32 * L

      this.hemiLight.color.setRGB(0.94, 0.91, 0.86)
      this.hemiLight.groundColor.setRGB(0.64, 0.60, 0.54)
      this.hemiLight.intensity = 0.42 * L
    } else if (dark) {
      // Exact build_ring.py dark rig ratios: Rim L : Rim R : Top : Warm bounce ≈ 1.00 : 0.78 : 0.11 : 0.045
      this.keyLight.color.setRGB(0.95, 0.97, 1.0)
      this.keyLight.position.set(-1.0, 8.0, 4.0)
      this.keyLight.intensity = 0.40 * L

      this.rimLightA.color.setRGB(0.92, 0.95, 1.0)
      this.rimLightA.position.set(-7.0, 3.0, -4.0)
      this.rimLightA.intensity = 3.30 * L

      this.rimLightB.color.setRGB(0.92, 0.95, 1.0)
      this.rimLightB.position.set(7.0, 2.0, -5.0)
      this.rimLightB.intensity = 2.65 * L

      this.fillLight.color.setRGB(1.0, 0.55, 0.30)
      this.fillLight.position.set(1.0, -4.0, 7.0)
      this.fillLight.intensity = 0.15 * L

      this.hemiLight.color.setRGB(0.09, 0.09, 0.095)
      this.hemiLight.groundColor.setRGB(0.035, 0.025, 0.020)
      this.hemiLight.intensity = 0.16 * L
    } else {
      // build_ring.py Day studio rig: sculptural warm key + crisp shading rolloff + warm ground bounce
      this.keyLight.color.setRGB(1.0, 0.985, 0.955)
      this.keyLight.position.set(-5.0, 6.2, 8.2)
      this.keyLight.intensity = 1.45 * L

      this.rimLightA.color.setRGB(0.98, 0.985, 1.0)
      this.rimLightA.position.set(6.0, 4.2, -4.0)
      this.rimLightA.intensity = 0.85 * L

      this.rimLightB.color.setRGB(1.0, 0.96, 0.91)
      this.rimLightB.position.set(-5.0, -2.5, 7.0)
      this.rimLightB.intensity = 0.18 * L

      this.fillLight.color.setRGB(1.0, 0.97, 0.92)
      this.fillLight.position.set(2.0, -2.2, 9.0)
      this.fillLight.intensity = 0.24 * L

      this.hemiLight.color.setRGB(0.92, 0.88, 0.81)
      this.hemiLight.groundColor.setRGB(0.66, 0.62, 0.55)
      this.hemiLight.intensity = 0.36 * L
    }

    if (this.shadowPlane && this.shadowMat) {
      this.shadowPlane.visible = !dark
      this.shadowMat.opacity = dark ? 0 : 0.055
    }

    if (this.shellMat && this.grooveMat && this.tickMat && this.inlayMat && this.coilMat && this.brassMat && this.coreMat) {
      if (dark) {
        // SY_Uber_[bcmp] SoftPlastic_G neutral cool-graphite matte: Reflectance@Normal=0, Roughness=0.67 sheen
        this.shellMat.color.setRGB(0.28, 0.275, 0.268)
        this.shellMat.roughness = 0.64
        this.shellMat.metalness = 0.0
        this.shellMat.specularIntensity = 0.06
        this.shellMat.sheen = 0.62
        this.shellMat.sheenRoughness = 0.67
        this.shellMat.sheenColor.setRGB(0.42, 0.415, 0.41)
        this.shellMat.clearcoat = 0.055
        this.shellMat.envMapIntensity = 0.30
        this.grooveMat.color.setRGB(0.035, 0.032, 0.030)
        this.grooveMat.emissive.setRGB(1.0, 0.34, 0.05)
        this.tickMat.color.setRGB(0.025, 0.024, 0.024)
        this.coilMat.color.setRGB(0.95, 0.52, 0.30)
        this.coilMat.metalness = 0.98
        this.coilMat.roughness = 0.22
        this.coilMat.clearcoat = 0.14
        this.coreMat.color.setRGB(0.86, 0.50, 0.30)
        this.coreMat.metalness = 0.96
        this.brassMat.color.setRGB(0.88, 0.68, 0.38)
        this.brassMat.metalness = 0.98
        this.brassMat.roughness = 0.22
      } else {
        this.shellMat.color.setRGB(0.74, 0.69, 0.61)
        this.shellMat.roughness = 0.50
        this.shellMat.metalness = 0.0
        this.shellMat.specularIntensity = 1.0
        this.shellMat.sheen = 0.25
        this.shellMat.sheenRoughness = 0.48
        this.shellMat.sheenColor.setRGB(0.96, 0.92, 0.84)
        this.shellMat.clearcoat = 0.08
        this.shellMat.envMapIntensity = 0.72
        this.grooveMat.color.setRGB(0.13, 0.12, 0.11)
        this.grooveMat.emissive.setRGB(1.0, 0.30, 0.04)
        this.tickMat.color.setRGB(0.11, 0.105, 0.10)
        this.coilMat.color.setRGB(0.95, 0.52, 0.30)
        this.coilMat.metalness = 0.96
        this.coilMat.roughness = 0.22
        this.coilMat.clearcoat = 0.16
        this.coreMat.color.setRGB(0.86, 0.50, 0.30)
        this.coreMat.metalness = 0.95
        this.brassMat.color.setRGB(0.88, 0.70, 0.38)
        this.brassMat.metalness = 0.96
        this.brassMat.roughness = 0.20
      }
      this.coilMat.envMapIntensity = (dark ? 0.85 : 1.25) * Math.max(0.5, c.envIntensity)
      this.coreMat.envMapIntensity = (dark ? 0.78 : 1.15) * Math.max(0.5, c.envIntensity)
      this.brassMat.envMapIntensity = (dark ? 0.72 : 1.15) * Math.max(0.5, c.envIntensity)
      if (this.clearOuterMat && this.clearInnerMat) {
        if (dark) {
          this.clearOuterMat.color.setRGB(0.0, 0.0, 0.0)
          this.clearInnerMat.color.setRGB(0.0, 0.0, 0.0)
          this.clearOuterMat.ior = 1.15
          this.clearInnerMat.ior = 1.15
          this.clearOuterMat.roughness = 0.035
          this.clearInnerMat.roughness = 0.035
          this.clearOuterMat.clearcoat = 0.7
          this.clearInnerMat.clearcoat = 0.22
          this.clearOuterMat.opacity = 0.10
          this.clearInnerMat.opacity = 0.05
          this.clearOuterMat.envMapIntensity = 0.55
          this.clearInnerMat.envMapIntensity = 0.25
        } else {
          this.clearOuterMat.color.set('#ffffff')
          this.clearInnerMat.color.set('#ffffff')
          this.clearOuterMat.ior = 1.46
          this.clearInnerMat.ior = 1.46
          this.clearOuterMat.roughness = 0.032
          this.clearInnerMat.roughness = 0.032
          this.clearOuterMat.clearcoat = 1.0
          this.clearInnerMat.clearcoat = 1.0
          this.clearOuterMat.opacity = 0.14
          this.clearInnerMat.opacity = 0.08
          this.clearOuterMat.envMapIntensity = 0.85
          this.clearInnerMat.envMapIntensity = 0.65
        }
      }
      this.inlayMat.color.setRGB(1.0, 0.30, 0.03)
      this.inlayMat.emissive.setRGB(1.0, 0.32, 0.06)
      this.inlayMat.emissiveIntensity = (dark ? 0.62 : 0.76) * c.inlayGlow
    }

    this.fiberMat.uniforms.uPulseGlow.value = c.inlayGlow
    this.fiberMat.uniforms.uDarkMode.value = dark ? 1.0 : 0.0
  }

  public syncLayout(width: number, height: number, ringCenterY: number, ringWidthCss: number): void {
    const w = Math.max(120, Math.round(width))
    const h = Math.max(120, Math.round(height))
    const sizeChanged = w !== this.viewW || h !== this.viewH
    const layoutChanged =
      sizeChanged ||
      Math.abs(ringCenterY - this.ringCenterY) > 0.5 ||
      Math.abs(ringWidthCss - this.ringWidthCss) > 0.5

    if (!layoutChanged) return
    this.viewW = w
    this.viewH = h
    this.ringCenterY = ringCenterY
    this.ringWidthCss = ringWidthCss

    if (sizeChanged) {
      this.applyResizeTargets()
    }
    this.updateCameraProjection()
    this.needsRender = true
  }

  private applyResizeTargets(): void {
    const qSpec = RENDER_QUALITY_PRESETS[this.quality] ?? RENDER_QUALITY_PRESETS.ultra
    this.activeDpr = Math.min(window.devicePixelRatio || 1, qSpec.dprCap)
    this.renderer.setPixelRatio(this.activeDpr)
    this.renderer.setSize(this.viewW, this.viewH, false)

    this.renderW = Math.max(1, Math.round(this.viewW * this.activeDpr))
    this.renderH = Math.max(1, Math.round(this.viewH * this.activeDpr))

    this.sceneTarget.setSize(this.renderW, this.renderH)
    const bloomW = Math.max(64, Math.round(this.renderW * 0.5))
    const bloomH = Math.max(64, Math.round(this.renderH * 0.5))
    this.bloomSourceTarget.setSize(bloomW, bloomH)
    this.bloomPass.setSize(bloomW, bloomH)
    this.finalMat.uniforms.uRingAspect.value = this.viewW / Math.max(1, this.viewH)
  }

  private updateCameraProjection(): void {
    const aspect = this.viewW / Math.max(1, this.viewH)
    this.camera.aspect = aspect
    const offsetY = Math.round(this.ringCenterY - this.viewH * 0.5)
    this.camera.setViewOffset(this.viewW, this.viewH, 0, -offsetY, this.viewW, this.viewH)
    this.camera.updateProjectionMatrix()
  }

  public beginDrag(clientX: number, clientY: number): void {
    this.dragging = true
    this.dragLastX = clientX
    this.dragLastY = clientY
    this.needsRender = true
  }

  public moveDrag(clientX: number, clientY: number): void {
    if (!this.dragging) return
    const dx = clientX - this.dragLastX
    const dy = clientY - this.dragLastY
    this.dragLastX = clientX
    this.dragLastY = clientY
    this.yawTarget -= dx * 0.0085
    this.pitchTarget = Math.max(-0.92, Math.min(1.05, this.pitchTarget + dy * 0.0075))
    this.needsRender = true
  }

  public endDrag(): void {
    this.dragging = false
  }

  public zoomBy(deltaY: number): void {
    const factor = deltaY > 0 ? 0.92 : 1.08
    this.zoomTarget = Math.max(0.68, Math.min(1.70, this.zoomTarget * factor))
    this.needsRender = true
  }

  public resetCamera(): void {
    this.yawTarget = 0
    this.pitchTarget = THREE.MathUtils.degToRad(10)
    this.zoomTarget = 1.0
    this.orbitAccum = 0
    this.needsRender = true
  }

  public needsActiveLoop(playing: boolean): boolean {
    if (!this.available) return false
    if (playing || this.dragging || this.needsRender) return true
    if (this.config.motion === 'orbit') return true
    const yawDiff = Math.abs(this.yawTarget - this.yawCurrent)
    const pitchDiff = Math.abs(this.pitchTarget - this.pitchCurrent)
    const zoomDiff = Math.abs(this.zoomTarget - this.zoomCurrent)
    return yawDiff > 5e-4 || pitchDiff > 5e-4 || zoomDiff > 5e-4
  }

  public renderFrame(dt: number, input: SignalRing3DFrameInput): void {
    if (!this.available) return

    const stepDt = Math.min(0.05, Math.max(0, dt))
    const spring = stepDt > 0 ? Math.min(1, stepDt * 12) : 1
    this.yawCurrent += (this.yawTarget - this.yawCurrent) * spring
    this.pitchCurrent += (this.pitchTarget - this.pitchCurrent) * spring
    this.zoomCurrent += (this.zoomTarget - this.zoomCurrent) * spring

    if (input.playing && stepDt > 0) {
      this.swayPhase += stepDt * (0.95 + input.energy * 0.65)
    }
    if (this.config.motion === 'orbit' && !this.dragging && stepDt > 0) {
      this.orbitAccum += stepDt * (input.playing ? 0.36 : 0.24)
    }

    const swayYaw =
      this.config.motion === 'sway' && input.playing
        ? Math.sin(this.swayPhase) * THREE.MathUtils.degToRad(6.8)
        : 0
    const swayPitch =
      this.config.motion === 'sway' && input.playing
        ? Math.cos(this.swayPhase * 0.72) * THREE.MathUtils.degToRad(3.2)
        : 0

    // Frame camera accurately so worldWidth fills exact ringWidthCss * zoomCurrent
    const activeRec = this.getActiveRecord()
    const worldW = activeRec?.worldWidth || FIBER_3D.worldWidth || 5.44
    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov)
    const aspect = this.viewW / Math.max(1, this.viewH)
    const hTan = Math.tan(vFovRad * 0.5) * aspect
    const halfWorldPx = (Math.max(120, this.ringWidthCss) * this.zoomCurrent) * 0.5
    // Apply the small audio breath as camera movement so static geometry can
    // reuse its shadow maps through pulses and camera orbits.
    const breath = 1 + 0.008 * Math.min(1, Math.max(0, input.bass)) * (input.playing ? 1 : 0)
    const desiredFraction = Math.min(0.95, halfWorldPx / Math.max(60, this.viewW * 0.5)) * breath
    const dist = Math.max(5.2, Math.min(28.0, (worldW * 0.5) / (hTan * desiredFraction)))

    const totalYaw = this.yawCurrent + swayYaw + this.orbitAccum
    const totalPitch = this.pitchCurrent + swayPitch
    const cosP = Math.cos(totalPitch)
    this.camera.position.set(
      Math.sin(totalYaw) * cosP * dist,
      Math.sin(totalPitch) * dist,
      Math.cos(totalYaw) * cosP * dist
    )
    this.camera.lookAt(0, 0, 0)
    this.camera.updateMatrixWorld()

    // Advance skeletal idle animation smoothly when playing or orbiting (idle paused keeps 0 FPS)
    if (activeRec?.mixer && stepDt > 0 && (input.playing || this.config.motion === 'orbit')) {
      activeRec.mixer.update(stepDt * (0.78 + input.energy * 0.72 + input.surge * 0.45))
      this.shadowDirty = true
    }

    // Update 3D pulse uniforms & moving pulse point lights
    const dark = this.theme === 'dark'
    this.fiberMat.uniforms.uEnergy.value = input.energy
    this.fiberMat.uniforms.uPlaying.value = input.playing ? 1.0 : 0.0

    for (let i = 0; i < MAX_SHADER_PULSES; i++) {
      const p = input.pulses[i]
      if (p) {
        const effectiveAlpha = input.playing ? p.a : p.a * 0.65
        this.pulseVecs[i].set(p.p, p.len, effectiveAlpha, 1.0)
      } else {
        this.pulseVecs[i].set(0, 0.08, 0, 0)
      }
    }

    if (this.inlayMat) {
      const beatBoost = 1.0 + (input.playing ? input.energy * 0.40 + input.surge * 1.05 : 0)
      this.inlayMat.emissiveIntensity = (dark ? 0.62 : 0.76) * this.config.inlayGlow * beatBoost
    }
    if (this.grooveMat) {
      this.grooveMat.emissiveIntensity = dark
        ? 0.048 + (input.playing ? input.energy * 0.05 : 0.0) * this.config.inlayGlow
        : 0.0
    }

    if (activeRec && this.activeSubject !== 'mobius') {
      const beatBoost = 1.0 + (input.playing ? input.energy * 0.45 + input.surge * 1.15 : 0)
      for (const em of activeRec.emissiveEntries) {
        em.origMat.emissiveIntensity = em.baseEmissiveIntensity * this.config.inlayGlow * beatBoost
      }
    }

    // Move 2 gentle orange point lights safely offset outside the ring for soft bounce without inverse-square flare
    const fiberCount = FIBER_3D.count
    const fiberPts = FIBER_3D.points
    const fiberNrms = FIBER_3D.normals
    for (let k = 0; k < this.pulseLights.length; k++) {
      const light = this.pulseLights[k]
      if (this.activeSubject !== 'mobius') {
        light.position.set(k === 0 ? 1.55 : -1.65, k === 0 ? 0.75 : -0.35, k === 0 ? 1.05 : 0.85)
        light.intensity = input.playing
          ? (dark ? 0.52 : 0.16) * (0.4 + input.bass * 1.2) * this.config.inlayGlow
          : 0
        continue
      }
      const p = input.pulses[input.pulses.length - 1 - k]
      if (p && fiberCount > 0) {
        const idx = (Math.floor(p.p * fiberCount) % fiberCount + fiberCount) % fiberCount
        const i3 = idx * 3
        const lift = 0.34
        light.position.set(
          fiberPts[i3] + fiberNrms[i3] * lift,
          fiberPts[i3 + 1] + fiberNrms[i3 + 1] * lift,
          fiberPts[i3 + 2] + fiberNrms[i3 + 2] * lift
        )
        light.intensity = (dark ? 0.22 : 0.06) * p.a * this.config.inlayGlow * (input.playing ? 1.0 : 0.35)
      } else {
        light.intensity = 0
      }
    }

    // Render Pass 1: 4x MSAA HDR RGBA16F scene (update shadows once on Pass 1, skip on Pass 2!)
    this.renderer.shadowMap.needsUpdate = this.renderer.shadowMap.enabled && this.shadowDirty
    this.renderer.setRenderTarget(this.sceneTarget)
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.clear(true, true, false)
    this.renderer.render(this.scene, this.camera)
    this.renderer.shadowMap.needsUpdate = false
    this.shadowDirty = false
    this.drawCalls = this.renderer.info.render.calls

    // Render Pass 2: Depth-occluded emissive-only HDR Bloom (non-emissive surfaces render black depth occluders)
    const useBloom = this.config.bloomEnabled && this.bloomPass.strength > 0.001 &&
      activeRec && (activeRec.inlayMeshes.length > 0 || activeRec.emissiveEntries.length > 0)
    this.finalMat.uniforms.uBloomEnabled.value = useBloom ? 1 : 0
    if (useBloom && activeRec) {
      if (this.inlayMat) {
        this.bloomInlayMat.color.copy(this.inlayMat.emissive).multiplyScalar(this.inlayMat.emissiveIntensity)
      }

      const prevShadowVis = this.shadowPlane ? this.shadowPlane.visible : false
      if (this.shadowPlane) this.shadowPlane.visible = false
      for (const entry of activeRec.nonEmissiveEntries) {
        entry.mesh.material = this.bloomOccluderMat
      }
      for (const g of activeRec.glassMeshes) {
        g.visible = false
      }
      for (const m of activeRec.inlayMeshes) {
        m.material = this.bloomInlayMat
      }
      for (const em of activeRec.emissiveEntries) {
        em.bloomMat.color.copy(em.origMat.emissive).multiplyScalar(em.origMat.emissiveIntensity)
        em.mesh.material = em.bloomMat
      }

      try {
        this.renderer.setRenderTarget(this.bloomSourceTarget)
        this.renderer.setClearColor(0x000000, 1)
        this.renderer.clear(true, true, false)
        this.renderer.render(this.scene, this.camera)
      } finally {
        if (this.shadowPlane) this.shadowPlane.visible = prevShadowVis
        for (const entry of activeRec.nonEmissiveEntries) {
          entry.mesh.material = entry.mat
        }
        for (const g of activeRec.glassMeshes) {
          g.visible = true
        }
        if (this.inlayMat) {
          for (const m of activeRec.inlayMeshes) {
            m.material = this.inlayMat
          }
        }
        for (const em of activeRec.emissiveEntries) {
          em.mesh.material = em.origMat
        }
      }

      this.bloomPass.render(this.renderer, this.bloomSourceTarget, this.bloomSourceTarget, stepDt, false)
    }

    // Render Pass 3: Screen composite (AgX + emissive bloom halo + IGN dither + exact CSS bg match)
    this.renderer.setRenderTarget(null)
    this.renderer.setClearColor(dark ? 0x0b0b0b : 0xeeede7, 1)
    this.renderer.clear(true, false, false)
    this.renderer.render(this.finalQuadScene, this.finalQuadCam)

    this.needsRender = false
    this.emitPerfStats(stepDt, input.playing)
  }

  private emitPerfStats(stepDt: number, playing: boolean): void {
    if (!this.onStats) return
    if (stepDt > 0) {
      this.frameTimes[this.frameWrite] = stepDt * 1000
      this.frameWrite = (this.frameWrite + 1) % this.frameTimes.length
      this.frameCount = Math.min(this.frameTimes.length, this.frameCount + 1)
    }
    const now = performance.now()
    if (now - this.lastTelemetryAt < 250) return
    this.lastTelemetryAt = now

    let sum = 0
    for (let i = 0; i < this.frameCount; i++) sum += this.frameTimes[i]
    const avgMs = this.frameCount > 0 ? sum / this.frameCount : 16.67
    const fps = !this.needsActiveLoop(playing) ? 0 : Math.min(240, Math.round(1000 / Math.max(4.1, avgMs)))

    this.onStats({
      fps,
      msaaSamples: this.msaaSamples,
      quality: this.quality,
      triangles: this.triangles,
      drawCalls: this.drawCalls,
      idle: !this.needsActiveLoop(playing)
    })
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.handleContextRestored)
    this.onWake = undefined
    this.onModelError = undefined
    this.onStats = undefined
    this.sceneTarget.dispose()
    this.bloomSourceTarget.dispose()
    this.bloomOccluderMat.dispose()
    this.bloomInlayMat.dispose()
    this.bloomPass.dispose()
    this.envDayTarget?.dispose()
    this.envNightTarget?.dispose()
    this.pmremGenerator.dispose()

    this.fiberMesh?.geometry.dispose()
    this.fiberMat.dispose()
    this.shadowPlane?.geometry.dispose()
    this.shadowMat?.dispose()
    this.finalQuadGeo.dispose()
    this.finalMat.dispose()
    this.keyLight.shadow.map?.dispose()
    this.rimLightA.shadow.map?.dispose()
    this.rimLightB.shadow.map?.dispose()

    for (const mat of [
      this.shellMat,
      this.grooveMat,
      this.clearOuterMat,
      this.clearInnerMat,
      this.coilMat,
      this.coreMat,
      this.brassMat,
      this.inlayMat,
      this.tickMat
    ]) {
      mat?.dispose()
    }

    if (this.mobiusRecord) {
      this.mobiusRecord.root.traverse((obj) => {
        const mesh = obj as THREE.Mesh
        if (mesh.isMesh) mesh.geometry.dispose()
      })
    }
    this.disposeSubjectRecord(this.customRecord)
    this.mobiusRecord = null
    this.customRecord = null

    this.renderer.dispose()
    if (!this.renderer.getContext().isContextLost()) this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }
}

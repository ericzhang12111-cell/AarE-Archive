import * as THREE from 'three'
import { inspectFrame, InspectTransform } from './inspectTransform.ts'
import { releaseSceneBuffers, uploadSceneTextures, waitForPrograms } from '../../../shared/threeContext.ts'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import type { CaseSummary } from '../../../shared/ipc.ts'
import {
  kelvinToRgb,
  hexToRgb,
  RENDER_QUALITY_PRESETS,
  type CaseSkinId,
  type CustomLightRig,
  type RenderQualityId,
  type VisualStyleConfig
} from '../../style/types.ts'
import {
  createCoverAtlas,
  INSPECT_COVER_PX,
  resolveInspectCoverUrl,
  type CoverAtlasHandle
} from './coverAtlas.ts'
import { RoomDynamics, type CameraPreset } from './dynamics.ts'
import {
  buildCoverQuadFromSpec,
  casePbrUniforms,
  getCaseManifestEntry,
  loadCaseModel,
  type LoadedCaseModel
} from './modelLoader.ts'
import { packRealCases, shelfWindow, SLOTS_PER_SHELF, type PackedRoomItem, type PackedRoomLayout } from './packCases.ts'
import {
  clampExplodeProgress,
  isHighDetailSkin,
  normalizeIsolatedPart,
  resolveBaseSkin,
  resolveSectionalVariant,
  type HighDetailSkin
} from '../../case-engineering/detailPolicy.ts'
import { createFastenerDetail } from '../../case-engineering/fastener.ts'
import {
  applyPocketDisassembly,
  createDisassemblyGuides,
  type DisassemblyGuideHandle
} from '../../case-engineering/pocketDisassembly.ts'

interface SectionalAssemblyHandle {
  root: THREE.Group
  list: THREE.Group[]
  travel: THREE.Vector3[]
  separate: (t: number) => void
  dispose: () => void
}

export interface CalloutScreenPoint {
  visible: boolean
  x: number
  y: number
  archiveNo: string
  title: string
}

export interface Stage3DPerfTelemetry {
  gpuRenderer: string
  gpuFullRenderer: string
  gpuVendor: string
  isIntegratedWarning: boolean
  quality: RenderQualityId
  fps: number
  frameMs: number
  p95Ms: number
  backingWidth: number
  backingHeight: number
  dpr: number
  msaaSamples: number
  shadowSize: number
  dofTaps: number
  gtaoEnabled: boolean
  drawCalls: number
  triangles: number
  activeInstances: number
  idle: boolean
}

function computeSphericalPos(
  originX: number,
  originY: number,
  originZ: number,
  azDeg: number,
  elDeg: number,
  distance: number
): [number, number, number] {
  const az = -0.95 - (azDeg * Math.PI) / 180
  const el = (elDeg * Math.PI) / 180
  const cosE = Math.cos(el)
  return [
    originX + Math.sin(az) * cosE * distance,
    originY + Math.sin(el) * distance,
    originZ + Math.cos(az) * cosE * distance
  ]
}

const COVER_VERTEX_SHADER = /* glsl */ `
  attribute vec4 aTileUv;
  attribute float aClear;
  // x: selected (0/1), y: hovered (0/1), z: liftAmount, w: isEmptyFiller (0/1)
  attribute vec4 aRoomState;

  varying vec2 vLocalUv;
  varying vec4 vTileUv;
  varying float vClear;
  varying vec4 vState;
  varying vec3 vWorldPos;

  void main() {
    vLocalUv = uv;
    vTileUv = aTileUv;
    vClear = aClear;
    vState = aRoomState;

    vec4 worldPos = instanceMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`

const COVER_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uSharpAtlas;
  uniform sampler2D uBlurAtlas;
  uniform sampler2D uInspectCover;
  uniform float uInspectCoverReady;
  uniform float uFrostStrength;
  uniform float uCoverTransmit;
  uniform float uShowOutline;
  uniform vec3 uAccentColor;
  uniform vec3 uFogColor;
  uniform vec3 uKeyColor;
  uniform float uKeyPower;
  uniform float uAmbientFloor;
  uniform float uFogNear;
  uniform float uFogFar;

  varying vec2 vLocalUv;
  varying vec4 vTileUv;
  varying float vClear;
  varying vec4 vState;
  varying vec3 vWorldPos;

  vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }

  void main() {
    float edgeDist = min(min(vLocalUv.x, 1.0 - vLocalUv.x), min(vLocalUv.y, 1.0 - vLocalUv.y));
    float shadowCatcher = smoothstep(0.0, 0.055, edgeDist);

    vec2 tileUv = vec2(
      vTileUv.x + vLocalUv.x * vTileUv.z,
      vTileUv.y + (1.0 - vLocalUv.y) * vTileUv.w
    );

    vec3 sharp = toLinear(texture2D(uSharpAtlas, tileUv).rgb);
    if (uInspectCoverReady > 0.5 && vState.x > 0.5 && vState.w < 0.5) {
      vec2 inspectUv = vec2(vLocalUv.x, 1.0 - vLocalUv.y);
      sharp = toLinear(texture2D(uInspectCover, inspectUv).rgb);
    }
    vec3 blurred = toLinear(texture2D(uBlurAtlas, tileUv).rgb);
    float clr = uFrostStrength < 0.01 ? 1.0 : clamp(vClear, 0.0, 1.0);
    vec3 art = mix(blurred, sharp, clr);

    float liftFactor = clamp(vState.z / 2.0, 0.0, 1.0);
    float ao = mix(0.58 + 0.42 * smoothstep(0.0, 0.68, vLocalUv.y), 1.0, liftFactor);

    vec3 envLightTint = mix(vec3(1.0), toLinear(uKeyColor), clamp(0.18 * uKeyPower, 0.0, 0.34));

    if (vState.w > 0.5) {
      float lumFog = dot(uFogColor, vec3(0.299, 0.587, 0.114));
      vec3 basePlate = lumFog > 0.5 ? uFogColor * 0.36 : uFogColor * 0.84 + vec3(0.06);
      art = toLinear(basePlate) * envLightTint;
      art *= mix(0.72, 1.0, shadowCatcher) * ao;
    } else {
      art *= envLightTint * mix(0.76, 1.0, shadowCatcher) * ao * mix(0.88, 1.15, clamp(uAmbientFloor + uKeyPower * 0.2, 0.0, 1.25));
      float veil = (1.0 - clr) * uFrostStrength * mix(0.68, 0.24, clamp(uCoverTransmit, 0.0, 1.0));
      art = mix(art, toLinear(vec3(0.90, 0.86, 0.79)) * envLightTint, veil);
    }

    float streakDiag = (vLocalUv.x * 0.72 + vLocalUv.y * 0.68);
    float streak = smoothstep(0.60, 0.68, streakDiag) * (1.0 - smoothstep(0.68, 0.78, streakDiag));
    art += toLinear(uKeyColor) * 0.04 * uKeyPower * streak * mix(0.3, 1.0, clr);

    if (uFrostStrength >= 0.01 && vState.w < 0.5) {
      float scanBand = exp(-pow((vLocalUv.y - clr) * 28.0, 2.0));
      float scanActive = smoothstep(0.02, 0.15, clr) * (1.0 - smoothstep(0.85, 0.99, clr));
      art = mix(art, toLinear(uAccentColor), scanBand * scanActive * 0.82);
    }

    if (vState.x > 0.5) {
      bool cornerX = vLocalUv.x < 0.030 || vLocalUv.x > 0.970;
      bool cornerY = vLocalUv.y < 0.030 || vLocalUv.y > 0.970;
      if (cornerX && cornerY) {
        art = toLinear(uAccentColor) * 1.15;
      } else if (edgeDist < 0.008) {
        art = mix(art, toLinear(uAccentColor), 0.45);
      }
    } else if (vState.y > 0.5 && uShowOutline > 0.5 && edgeDist < 0.014) {
      art = mix(art, toLinear(uAccentColor), 0.82);
    }

    float viewDist = length(cameraPosition - vWorldPos);
    float fogFactor = smoothstep(uFogNear, uFogFar, viewDist);
    vec3 finalCol = mix(art, toLinear(uFogColor), clamp(fogFactor, 0.0, 0.985));

    gl_FragColor = vec4(finalCol, 1.0);
  }
`

// Bake a small photographic light tent once. The gaps between panels give metal
// highlights a dark edge without extra light sources in the runtime scene.
function buildStudioEnvironment(generator: THREE.PMREMGenerator): THREE.WebGLRenderTarget {
  const studio = new THREE.Scene()
  studio.background = new THREE.Color(0x27292d)
  const plane = new THREE.PlaneGeometry()
  const panels: THREE.MeshBasicMaterial[] = []
  function panel(x: number, y: number, z: number, width: number, height: number, power: number, color = 0xffffff) {
    const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power) })
    panels.push(material)
    const mesh = new THREE.Mesh(plane, material)
    mesh.position.set(x, y, z)
    mesh.scale.set(width, height, 1)
    mesh.lookAt(0, 0, 0)
    studio.add(mesh)
  }
  panel(-5, 6, 2, 6, 9, 5.6)
  panel(2, 7, -3, 10, 1.7, 8.2)
  panel(6, 1, 3, 1.2, 10, 9, 0xdbe9ff)
  panel(-3, 1, -6, 1.4, 9, 7.5)
  panel(-2, 0, 7, 6, 5, 1.5)
  panel(0, -6, 1, 10, 9, 0.48, 0xffecd9)
  try {
    return generator.fromScene(studio, 0.018)
  } finally {
    plane.dispose()
    for (const material of panels) material.dispose()
  }
}

const FLOOR_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`

const FLOOR_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uSelPos;
  uniform vec3 uFloorGlowColor;
  uniform float uFloorGlowPower;
  uniform float uFloorRadiusSq;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;

  varying vec3 vWorldPos;

  vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }

  void main() {
    float distSel = length(vWorldPos.xz - uSelPos.xz);
    float d2 = distSel * distSel;
    float rSq = max(20.0, uFloorRadiusSq);
    float pool = exp(-d2 / rSq);
    float outerWash = exp(-d2 / max(120.0, rSq * 5.2)) * 0.24;
    vec3 fogLin = uFogColor;
    vec3 glowLin = toLinear(uFloorGlowColor);

    vec3 col = fogLin + glowLin * ((pool + outerWash) * uFloorGlowPower * 0.38);

    float viewDist = length(cameraPosition - vWorldPos);
    float fogFactor = smoothstep(uFogNear, uFogFar, viewDist);
    vec3 finalCol = mix(col, fogLin, clamp(fogFactor, 0.0, 0.99));
    gl_FragColor = vec4(finalCol, 1.0);
  }
`

// One instanced pass for the entire shelf. A soft rectangular contact patch
// stays on the deck and fades as the user lifts a case out of the array.
function contactMaterial(w: number, d: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uBase: { value: new THREE.Vector2(w * 0.5, d * 0.5) },
      uStrength: casePbrUniforms.uContactAoStrength
    },
    vertexShader: /* glsl */ `
      varying vec2 vOffset;
      varying float vLift;
      void main() {
        vec3 origin = instanceMatrix[3].xyz;
        // During inspection the unselected cases descend below the deck.
        vLift = abs(origin.y);
        vOffset = position.xz;
        vec3 deck = vec3(origin.x, -0.014, origin.z) + position;
        gl_Position = projectionMatrix * viewMatrix * vec4(deck, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec2 uBase;
      uniform float uStrength;
      varying vec2 vOffset;
      varying float vLift;
      void main() {
        vec2 delta = max(abs(vOffset) - uBase, 0.0);
        float r = length(delta);
        float core = exp(-r * 14.0 - vLift * 5.0);
        float penumbra = exp(-r * 3.0 / (1.0 + vLift) - vLift * 0.90) * (1.0 - smoothstep(0.4, 0.72, r));
        gl_FragColor = vec4(0.0, 0.0, 0.0, min(0.88, (0.55 * core + 0.52 * penumbra) * uStrength));
      }
    `
  })
}

const GTAO_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    tColor: { value: null },
    tDepth: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 800) },
    uInvProjection: { value: new THREE.Matrix4() },
    uProjScale: { value: 1800.0 },
    uCameraNear: { value: 0.5 },
    uCameraFar: { value: 260.0 },
    uGtaoEnabled: { value: 1.0 },
    uGtaoDirs: { value: 6 },
    uGtaoSteps: { value: 4 },
    uGtaoStrength: { value: 0.65 },
    uGtaoRadius: { value: 0.72 },
    uBounce: { value: new THREE.Color() },
    uKeySide: { value: 0.0 },
    uSweepRange: { value: new THREE.Vector2(46, 74) },
    uAoTint: { value: new THREE.Vector3(0.42, 0.31, 0.22) },
    uRefractStrength: { value: 0.0 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tColor;
    uniform sampler2D tDepth;
    uniform vec2 uResolution;
    uniform mat4 uInvProjection;
    uniform float uProjScale;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform float uGtaoEnabled;
    uniform int uGtaoDirs;
    uniform int uGtaoSteps;
    uniform float uGtaoStrength;
    uniform float uGtaoRadius;
    uniform vec3 uBounce;
    uniform float uKeySide;
    uniform vec2 uSweepRange;
    uniform vec3 uAoTint;
    uniform float uRefractStrength;
    varying vec2 vUv;

    vec3 reconstructViewPos(vec2 uv, float rawD) {
      vec4 clip = vec4(uv * 2.0 - 1.0, rawD * 2.0 - 1.0, 1.0);
      vec4 view = uInvProjection * clip;
      return view.xyz / max(0.0001, view.w);
    }

    vec3 computeViewNormal(vec2 uv, vec2 px, vec3 P, float dC) {
      vec2 uvL = clamp(uv - vec2(px.x, 0.0), vec2(0.001), vec2(0.999));
      vec2 uvR = clamp(uv + vec2(px.x, 0.0), vec2(0.001), vec2(0.999));
      vec2 uvD = clamp(uv - vec2(0.0, px.y), vec2(0.001), vec2(0.999));
      vec2 uvU = clamp(uv + vec2(0.0, px.y), vec2(0.001), vec2(0.999));

      float dL = texture2D(tDepth, uvL).r;
      float dR = texture2D(tDepth, uvR).r;
      float dD = texture2D(tDepth, uvD).r;
      float dU = texture2D(tDepth, uvU).r;

      vec3 pL = reconstructViewPos(uvL, dL);
      vec3 pR = reconstructViewPos(uvR, dR);
      vec3 pD = reconstructViewPos(uvD, dD);
      vec3 pU = reconstructViewPos(uvU, dU);

      vec3 dx = abs(pR.z - P.z) < abs(P.z - pL.z) ? (pR - P) : (P - pL);
      vec3 dy = abs(pU.z - P.z) < abs(P.z - pD.z) ? (pU - P) : (P - pD);
      vec3 N = normalize(cross(dx, dy));
      if (dot(N, -P) < 0.0) N = -N;
      return N;
    }

    float interleavedGradientNoise(vec2 xy) {
      return fract(52.9829189 * fract(dot(xy, vec2(0.06711056, 0.00583715))));
    }

    void main() {
      vec3 col = texture2D(tColor, vUv).rgb;
      float rawD = texture2D(tDepth, vUv).r;
      // Fade the sweep in with the fog so the finite floor never ends in a seam.
      vec3 P = reconstructViewPos(vUv, rawD);
      float sweep = smoothstep(uSweepRange.x, uSweepRange.y, -P.z);
      if (sweep > 0.0) {
        vec2 d = (vUv - vec2(0.5 + uKeySide * 0.28, 0.44)) * vec2(1.35, 1.8);
        float wash = exp(-dot(d,d) * 2.6);
        col = mix(col, col * (0.66 + 0.52 * wash) + uBounce * wash, sweep);
      }
      if (sweep >= 1.0 || rawD >= 0.9998 || (uGtaoEnabled < 0.5 && uRefractStrength <= 0.001)) {
        gl_FragColor = vec4(col, 1.0);
        return;
      }

      vec2 px = 1.0 / max(uResolution, vec2(1.0));
      vec3 N = computeViewNormal(vUv, px, P, rawD);

      if (uRefractStrength > 0.001) {
        vec2 refrOffset = N.xy * (2.2 * px);
        vec3 accRefr = vec3(0.0);
        float wRefr = 0.0;
        for (int r = 0; r < 4; r++) {
          float ang = float(r) * 1.5707963;
          vec2 jitter = vec2(cos(ang), sin(ang)) * (1.2 * px);
          vec2 tUv = clamp(vUv + refrOffset + jitter, vec2(0.001), vec2(0.999));
          float tD = textureLod(tDepth, tUv, 0.0).r;
          if (tD < 0.9998) {
            float tZ = reconstructViewPos(tUv, tD).z;
            if (abs(tZ - P.z) < 0.85) {
              accRefr += textureLod(tColor, tUv, 0.0).rgb;
              wRefr += 1.0;
            }
          }
        }
        if (wRefr > 0.5) {
          col = mix(col, accRefr / wRefr, (1.0 - sweep) * clamp(uRefractStrength * 0.22, 0.0, 0.35));
        }
      }

      if (uGtaoEnabled > 0.5 && uGtaoStrength > 0.01) {
        float ign = interleavedGradientNoise(gl_FragCoord.xy);
        float screenR = clamp(uGtaoRadius * uProjScale / max(1.0, -P.z), 4.0, 40.0);
        float r2 = uGtaoRadius * uGtaoRadius;
        float occTotal = 0.0;
        int dirs = max(1, uGtaoDirs);
        int steps = max(1, uGtaoSteps);

        for (int d = 0; d < 6; d++) {
          if (d >= dirs) break;
          float angle = ((float(d) + ign) / float(dirs)) * 3.14159265;
          vec2 dir = vec2(cos(angle), sin(angle));
          float maxPos = 0.0;
          float maxNeg = 0.0;

          for (int s = 1; s <= 4; s++) {
            if (s > steps) break;
            float frac = (float(s) - 0.35 + ign * 0.35) / float(steps);
            vec2 stepPx = dir * (frac * screenR) * px;

            vec2 uvP = clamp(vUv + stepPx, vec2(0.001), vec2(0.999));
            float dP = textureLod(tDepth, uvP, 0.0).r;
            if (dP < 0.9998) {
              vec3 diffP = reconstructViewPos(uvP, dP) - P;
              float dist2P = dot(diffP, diffP);
              if (dist2P > 0.0004 && dist2P < r2) {
                float horizP = clamp(dot(diffP * inversesqrt(dist2P), N) - 0.06, 0.0, 1.0);
                float falloffP = 1.0 - smoothstep(0.0, r2, dist2P);
                float thickP = 1.0 - smoothstep(uGtaoRadius * 0.75, uGtaoRadius * 1.85, abs(diffP.z));
                maxPos = max(maxPos, horizP * falloffP * thickP);
              }
            }

            vec2 uvN = clamp(vUv - stepPx, vec2(0.001), vec2(0.999));
            float dN = textureLod(tDepth, uvN, 0.0).r;
            if (dN < 0.9998) {
              vec3 diffN = reconstructViewPos(uvN, dN) - P;
              float dist2N = dot(diffN, diffN);
              if (dist2N > 0.0004 && dist2N < r2) {
                float horizN = clamp(dot(diffN * inversesqrt(dist2N), N) - 0.06, 0.0, 1.0);
                float falloffN = 1.0 - smoothstep(0.0, r2, dist2N);
                float thickN = 1.0 - smoothstep(uGtaoRadius * 0.75, uGtaoRadius * 1.85, abs(diffN.z));
                maxNeg = max(maxNeg, horizN * falloffN * thickN);
              }
            }
          }

          occTotal += 0.5 * (maxPos + maxNeg);
        }

        float occ = occTotal / float(dirs);
        float ao = clamp(1.0 - occ * uGtaoStrength, 0.24, 1.0);
        col *= mix(uAoTint, vec3(1.0), ao);
      }

      gl_FragColor = vec4(col, 1.0);
    }
  `
}

const REAL_DOF_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    tColor: { value: null },
    tDepth: { value: null },
    uResolution: { value: new THREE.Vector2(1280, 800) },
    uCameraNear: { value: 0.5 },
    uCameraFar: { value: 260.0 },
    uFocusDist: { value: 43.0 },
    uFocalRange: { value: 3.8 },
    uDofAperture: { value: 1.15 },
    uDofTaps: { value: 48 },
    uInspectDepth: { value: -1.0 },
    uInspectUvRect: { value: new THREE.Vector4(0, 0, 0, 0) }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform vec2 uResolution;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform float uFocusDist;
    uniform float uFocalRange;
    uniform float uDofAperture;
    uniform int uDofTaps;
    uniform float uInspectDepth;
    uniform vec4 uInspectUvRect;
    varying vec2 vUv;

    bool isInspected(vec2 uv, float linearZ) {
      return uInspectDepth > 0.0
        && linearZ <= uInspectDepth
        && uv.x >= uInspectUvRect.x && uv.x <= uInspectUvRect.z
        && uv.y >= uInspectUvRect.y && uv.y <= uInspectUvRect.w;
    }

    float linearizeDepth(float d) {
      float zNdc = d * 2.0 - 1.0;
      return (2.0 * uCameraNear * uCameraFar) / max(0.0001, uCameraFar + uCameraNear - zNdc * (uCameraFar - uCameraNear));
    }

    float computeCoc(float dist) {
      float delta = max(0.0, abs(dist - uFocusDist) - uFocalRange * 0.5);
      // Defocus follows the distance from the lens. Let the transition out of
      // the focus band roll off gradually instead of blurring the next slot.
      float blur = delta * (uFocusDist / max(dist, 1.0)) / max(1.0, uFocalRange * 1.9);
      return smoothstep(0.0, 1.18, blur) * uDofAperture;
    }

    vec3 clampFirefly(vec3 c) {
      float peak = max(c.r, max(c.g, c.b));
      if (peak <= 1.5) return c;
      float compressed = 1.5 + (peak - 1.5) / (1.0 + (peak - 1.5) * 0.85);
      return c * (compressed / peak);
    }

    float interleavedGradientNoise(vec2 xy) {
      return fract(52.9829189 * fract(dot(xy, vec2(0.06711056, 0.00583715))));
    }

    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      vec3 col = clampFirefly(base.rgb);
      if (uDofAperture <= 0.005) {
        gl_FragColor = vec4(col, 1.0);
        return;
      }

      float rawD = texture2D(tDepth, vUv).r;
      float centerDist = linearizeDepth(rawD);
      // The distant sweep is already smooth. Gathering across it scatters
      // MSAA edge pixels into a noisy halo around bright in-focus rims.
      float background = smoothstep(10.0, 20.0, centerDist - uFocusDist);
      if (background >= 1.0 || isInspected(vUv, centerDist)) {
        gl_FragColor = vec4(col, 1.0);
        return;
      }
      float coc = computeCoc(centerDist);
      if (coc <= 0.03) {
        gl_FragColor = vec4(col, 1.0);
        return;
      }

      float resScale = clamp(uResolution.y / 900.0, 0.75, 2.5);
      float maxPx = clamp(coc * 14.0 * resScale, 0.0, 42.0);
      vec2 pixelStep = 1.0 / max(uResolution, vec2(1.0));
      vec3 acc = col;
      float wSum = 1.0;

      // Up to 48-tap Golden-Angle Vogel Disc optical bokeh with IGN angular jitter & silhouette protection
      int taps = max(8, uDofTaps);
      float ign = interleavedGradientNoise(gl_FragCoord.xy);
      const float GOLDEN_ANGLE = 2.39996323;
      for (int i = 0; i < 48; i++) {
        if (i >= taps) break;
        float fi = float(i);
        float rNorm = sqrt((fi + 0.5) / float(taps));
        float theta = fi * GOLDEN_ANGLE + ign * 6.2831853;
        vec2 offset = vec2(cos(theta), sin(theta)) * (rNorm * maxPx) * pixelStep;
        vec2 tapUv = clamp(vUv + offset, vec2(0.001), vec2(0.999));

        float tapRaw = textureLod(tDepth, tapUv, 0.0).r;
        float tapDist = tapRaw >= 0.9999 ? uFocusDist + uFocalRange * 4.0 : linearizeDepth(tapRaw);
        if (isInspected(tapUv, tapDist)) {
          continue;
        }
        float tapCoc = computeCoc(tapDist);

        // A nearer sample can only bleed into the background inside its own blur disc.
        float sharpGuard = tapDist + 0.45 < centerDist
          ? smoothstep(0.0, 0.14, tapCoc - rNorm * coc * 0.92) : 1.0;
        vec3 tapRgb = clampFirefly(textureLod(tDiffuse, tapUv, 0.0).rgb);
        float luma = dot(tapRgb, vec3(0.299, 0.587, 0.114));
        float bokehBoost = 1.0 + smoothstep(0.7, 1.5, luma) * 0.20 * coc;
        float w = mix(0.28, 1.0, clamp(tapCoc / max(coc, 0.05), 0.0, 1.0)) * sharpGuard * bokehBoost;
        acc += tapRgb * w;
        wSum += w;
      }

      gl_FragColor = vec4(mix(acc / max(0.001, wSum), col, background), 1.0);
    }
  `
}

const VIGNETTE_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uVignette: { value: 0.28 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uVignette;
    varying vec2 vUv;

    float interleavedGradientNoise(vec2 xy) {
      return fract(52.9829189 * fract(dot(xy, vec2(0.06711056, 0.00583715))));
    }

    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      vec3 col = base.rgb;
      if (uVignette > 0.001) {
        vec2 vp = vUv - vec2(0.5);
        float vig = smoothstep(0.30, 0.92, dot(vp, vp) * 1.48);
        col *= 1.0 - vig * uVignette;
      }
      float dither = (interleavedGradientNoise(gl_FragCoord.xy) - 0.5) / 255.0;
      // A full linear 8-bit step is visible as coarse noise in near-black ACES shadows.
      gl_FragColor = vec4(max(vec3(0.0), col + dither * clamp(sqrt(max(col, vec3(0.0))), 0.22, 1.0)), base.a);
    }
  `
}

export interface InspectAvoidRect {
  open: boolean
  x: number
  w: number
}

export interface DetailPartCallout {
  visible: boolean
  partIndex: number
  x: number
  y: number
}

export interface Stage3DCallbacks {
  onSelect: (item: CaseSummary | null, inspecting: boolean) => void
  onCallout: (selected: CalloutScreenPoint, hovered: CalloutScreenPoint) => void
  onTelemetry?: (telemetry: Stage3DPerfTelemetry) => void
  onCameraChange?: (cam: { yaw: number; pitch: number; distance: number; fov: number }) => void
  onDetailPartHover?: (callout: DetailPartCallout | null) => void
  onDetailPartSelect?: (partIndex: number | null) => void
  onInspectAvoidWidth?: number
}

export class ArchiveStage3D {
  private readonly container: HTMLElement
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  private readonly camera: THREE.PerspectiveCamera
  private pmremGenerator: THREE.PMREMGenerator
  private envRenderTarget: THREE.WebGLRenderTarget
  private contextLost = false
  private sceneTarget: THREE.WebGLRenderTarget
  private readonly composerTarget: THREE.WebGLRenderTarget
  private readonly composer: EffectComposer
  private readonly gtaoPass: ShaderPass
  private readonly dofPass: ShaderPass
  private readonly bloomPass: UnrealBloomPass
  private readonly vignettePass: ShaderPass
  readonly atlas: CoverAtlasHandle

  private rawCases: CaseSummary[] = []
  private firstShelf = 0
  private shelfNames: string[] = []
  private readonly caseIndex = new Map<string, number>()
  private layout: PackedRoomLayout = { items: [], realCount: 0, shelfCount: 0, shelfNames: [] }
  private dynamics = new RoomDynamics(0)
  private shelfArr = new Int32Array(0)
  private slotArr = new Int32Array(0)
  private readonly shelfLastSlot = new Map<number, number>()

  private activeSkinId: CaseSkinId
  private activeModel: LoadedCaseModel | null = null
  private modelLoadToken = 0
  private shelfCompiling = false
  private gpuEpoch = 0
  private linking: symbol | null = null
  private readonly retired: (() => void)[] = []
  private currentStyle: VisualStyleConfig
  private lastAppliedCameraSig = ''
  private lastAppliedPitchSig = ''

  private partMeshes: THREE.InstancedMesh[] = []
  private shadowProxyMesh: THREE.InstancedMesh | null = null
  private contacts: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null
  private sharedInstanceMatrix: THREE.InstancedBufferAttribute | null = null
  private drawOrder = new Int32Array(0)
  private depthScores = new Float32Array(0)
  private lastSortYaw = Number.NaN
  private needsDepthSort = true
  private needsShadowUpdate = true
  private lastLightOriginX = Number.NaN
  private lastLightOriginZ = Number.NaN
  private lastHoverPickMs = 0

  private coverGeo: THREE.BufferGeometry
  private coverMesh: THREE.InstancedMesh | null = null
  private coverMat: THREE.ShaderMaterial
  private readonly inspectCoverCanvas: HTMLCanvasElement
  private readonly inspectCoverCtx: CanvasRenderingContext2D
  private readonly inspectCoverTex: THREE.CanvasTexture
  private inspectCoverActiveUrl = ''
  private inspectCoverLoadedUrl = ''
  private inspectCoverToken = 0
  private inspectSettleTimer: number | null = null

  private readonly detailCoverCanvas: HTMLCanvasElement
  private readonly detailCoverCtx: CanvasRenderingContext2D
  private readonly detailCoverTex: THREE.CanvasTexture
  private detailAtlasDirty = true
  private lastDetailTileIdx = -1
  private readonly detailParent = new THREE.Group()
  private readonly detailMeshHost = new THREE.Group()
  private readonly detailRimPoint = new THREE.PointLight(0xc4dbff, 0, 14, 1.8)
  private readonly detailWashPoint = new THREE.PointLight(0xffedce, 0, 14, 1.8)
  private detailBaseH = 3.3
  private detailIsolatedPart: number | null = null
  private specHeight = 120
  private previewWorldPerPixel = 0
  private detailAssembly: SectionalAssemblyHandle | null = null
  private detailFastener: ReturnType<typeof createFastenerDetail> | null = null
  private detailGuides: DisassemblyGuideHandle | null = null
  private detailAssemblySkin: HighDetailSkin | null = null
  private detailLoadingSkin: HighDetailSkin | null = null
  private detailLoadToken = 0
  private detailExplodeVal = 0
  private detailExplodeTarget = 0
  private detailHoveredPart = -1
  private detailRailHoveredPart = -1
  private readonly detailPartHoverLift = new Float32Array(9)
  private lastEmittedDetailCalloutSig = ''
  private lastDetailPartClick = -1
  private lastDetailPartClickAt = 0
  private readonly detailHighlightLines: THREE.LineSegments
  private readonly detailHighlightMat: THREE.LineBasicMaterial
  private readonly tmpPartBox = new THREE.Box3()
  private readonly tmpPartCenter = new THREE.Vector3()
  private readonly tmpPartSize = new THREE.Vector3()
  private readonly tmpPartAnchor = new THREE.Vector3()
  private inspectOrbitYaw = 0
  private inspectOrbitYawTarget = 0
  private inspectOrbitPitch = 0
  private inspectOrbitPitchTarget = 0
  private readonly tmpInspectMat = new THREE.Matrix4()
  private readonly hero = new InspectTransform()
  private readonly tmpSoloBounds = new THREE.Box3()
  private readonly tmpSoloCenter = new THREE.Vector3()
  private readonly tmpSoloSize = new THREE.Vector3()

  private readonly floorGeo: THREE.PlaneGeometry
  private readonly floorMat: THREE.ShaderMaterial
  private readonly floorMesh: THREE.Mesh

  private attrTileUv: THREE.InstancedBufferAttribute | null = null
  private attrClear: THREE.InstancedBufferAttribute | null = null
  private attrCoverState: THREE.InstancedBufferAttribute | null = null

  // Real Three.js PBR studio lights + soft shadow maps
  private readonly keyTarget = new THREE.Object3D()
  private readonly keyDirLight = new THREE.DirectionalLight(0xffffff, 2.2)
  private readonly keySpotLight = new THREE.SpotLight(0xffffff, 240, 120, Math.PI * 0.28, 0.45, 1.2)
  private readonly keyPointLight = new THREE.PointLight(0xffffff, 240, 120, 1.2)
  private readonly softboxFillA = new THREE.PointLight(0xffffff, 80, 90, 1.3)
  private readonly softboxFillB = new THREE.PointLight(0xffffff, 80, 90, 1.3)
  private readonly rimLight = new THREE.DirectionalLight(0xffdcb8, 1.8)
  private readonly floorLight = new THREE.PointLight(0xffb56b, 40, 48, 1.4)
  private readonly hemiLight = new THREE.HemisphereLight(0xf6f5f0, 0x262628, 0.45)

  // Live light gizmo inside StylePanel preview
  private lightGizmoGroup: THREE.Group | null = null
  private lightOrb: THREE.Mesh | null = null
  private lightOrbMat: THREE.MeshBasicMaterial | null = null
  private lightRay: THREE.Line | null = null
  private lightRayMat: THREE.LineBasicMaterial | null = null

  private rafId = 0
  private lastTickMs = 0
  private viewW = 1
  private viewH = 1
  private renderW = 1
  private renderH = 1
  private activeDpr = 1
  private activeQuality: RenderQualityId = 'ultra'
  private activeMsaaSamples = 0
  private activeShadowSize = 0
  private readonly gpuFullRenderer: string
  private readonly gpuShortRenderer: string
  private readonly gpuVendor: string
  private readonly isIntegratedWarning: boolean
  private readonly frameDeltaRing = new Float32Array(30)
  private avoidRect: InspectAvoidRect = { open: false, x: 0, w: 0 }
  private frameDeltaWrite = 0
  private frameDeltaCount = 0
  private lastTelemetryEmitMs = 0
  private lastSceneDrawCalls = 0
  private lastSceneTriangles = 0
  private isStageIdle = true
  private disposed = false
  private paused = false
  private readonly previewMode: boolean
  private smoothFocusDist = Number.NaN
  private lastEmittedSelCalloutSig = ''
  private lastEmittedHovCalloutSig = ''
  private lastCasePbrState: {
    originX: number
    originZ: number
    keyPos: [number, number, number]
    floorCol: [number, number, number]
    floorGlowPower: number
    floorRadiusSq: number
    sssCol: [number, number, number]
    tintCol: [number, number, number]
  } | null = null
  private outputPass: OutputPass

  private dragMode: 'none' | 'orbit' | 'pan' | 'zoom' | 'inspectOrbit' = 'none'
  private dragStartX = 0
  private dragStartY = 0
  private activePointer = -1
  private pointerMoved = false
  private lastClickIndex = -1
  private lastClickAt = 0
  private wheelAccum = 0
  private wheelShiftAccum = 0
  private cameraEmitTimer: number | null = null
  private readonly pressedPanKeys = new Set<'w' | 'a' | 's' | 'd'>()

  private readonly camTarget = new THREE.Vector3(0, 2.2, 0)
  private readonly tmpPos = new THREE.Vector3()
  private readonly tmpQuat = new THREE.Quaternion()
  private readonly tmpScale = new THREE.Vector3(1, 1, 1)
  private readonly tmpMat = new THREE.Matrix4()
  private readonly tmpCorner = new THREE.Vector3()
  private readonly tmpSelCenter = new THREE.Vector3()
  private readonly tmpBasePos = new THREE.Vector3()
  private readonly tmpForward = new THREE.Vector3()
  private readonly tmpCamRight = new THREE.Vector3()
  private readonly tmpCamUp = new THREE.Vector3()
  private readonly tmpFrontWorld = new THREE.Vector3()
  private readonly tmpBoxMin = new THREE.Vector3()
  private readonly tmpBoxMax = new THREE.Vector3()
  private readonly tmpBox = new THREE.Box3()
  private readonly tmpInspectCorner = new THREE.Vector3()
  private readonly tmpInspectView = new THREE.Vector3()
  private readonly raycaster = new THREE.Raycaster()
  private readonly pointerNdc = new THREE.Vector2()

  private readonly callbacks: Stage3DCallbacks
  private resizeObs: ResizeObserver | null = null

  constructor(
    container: HTMLElement,
    initialCases: CaseSummary[],
    initialStyle: VisualStyleConfig,
    callbacks: Stage3DCallbacks,
    previewMode = false,
    initialSelectedId: string | null = null
  ) {
    this.container = container
    this.callbacks = callbacks
    this.previewMode = previewMode
    this.activeSkinId = initialStyle.caseSkin
    this.currentStyle = initialStyle

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
      powerPreference: 'high-performance',
      alpha: false,
      preserveDrawingBuffer: true
    })
    const initQuality = RENDER_QUALITY_PRESETS[initialStyle.renderQuality] ?? RENDER_QUALITY_PRESETS.ultra
    this.activeQuality = initQuality.id
    this.activeDpr = Math.min(window.devicePixelRatio || 1, initQuality.dprCap)
    this.renderer.setPixelRatio(this.activeDpr)

    const glCtx = this.renderer.getContext()
    const dbgInfo = glCtx.getExtension('WEBGL_debug_renderer_info')
    const rawRenderer = dbgInfo
      ? String(glCtx.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) || '')
      : String(glCtx.getParameter(glCtx.RENDERER) || 'WebGL2 GPU')
    const rawVendor = dbgInfo
      ? String(glCtx.getParameter(dbgInfo.UNMASKED_VENDOR_WEBGL) || '')
      : String(glCtx.getParameter(glCtx.VENDOR) || '')
    this.gpuFullRenderer = rawRenderer || 'WebGL2 GPU'
    this.gpuVendor = rawVendor
    const angleMatch = /^ANGLE \([^,]+,\s*([^,(]+)/i.exec(this.gpuFullRenderer)
    this.gpuShortRenderer = (angleMatch ? angleMatch[1] : this.gpuFullRenderer)
      .replace(/\s+Direct3D11.*$/i, '')
      .replace(/^NVIDIA GeForce /i, 'NVIDIA ')
      .trim()
    this.isIntegratedWarning =
      /(radeon\(tm\) graphics|intel\(r\) (uhd|iris|hd)|swiftshader|llvmpipe|microsoft basic)/i.test(this.gpuFullRenderer) &&
      !/(rtx|gtx|rx \d|radeon pro|arc a)/i.test(this.gpuFullRenderer)
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.0
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.autoUpdate = false
    this.renderer.shadowMap.type = THREE.PCFShadowMap
    this.renderer.domElement.style.display = 'block'
    this.renderer.domElement.style.width = '100%'
    this.renderer.domElement.style.height = '100%'
    this.container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(initialStyle.camera.fov || 12.2, 1.5, 0.5, 260)

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer)
    this.envRenderTarget = buildStudioEnvironment(this.pmremGenerator)
    this.scene.environment = this.envRenderTarget.texture
    this.scene.environmentIntensity = 0.42

    // Configure dynamic soft shadow maps (1024 -> 4096 based on quality tier)
    const initShadowSize = initQuality.shadowSize
    this.activeShadowSize = initShadowSize
    this.keyTarget.position.set(0, 1.65, 0)
    this.scene.add(this.keyTarget)
    this.keyDirLight.target = this.keyTarget
    this.keyDirLight.castShadow = true
    this.keyDirLight.shadow.mapSize.set(initShadowSize, initShadowSize)
    this.keyDirLight.shadow.camera.near = 2
    this.keyDirLight.shadow.camera.far = 96
    this.keyDirLight.shadow.camera.left = -14
    this.keyDirLight.shadow.camera.right = 14
    this.keyDirLight.shadow.camera.top = 14
    this.keyDirLight.shadow.camera.bottom = -14
    this.keyDirLight.shadow.bias = -0.00028
    this.keyDirLight.shadow.normalBias = 0.032
    this.keyDirLight.shadow.radius = 2.8

    this.keySpotLight.target = this.keyTarget
    this.keySpotLight.castShadow = true
    this.keySpotLight.shadow.mapSize.set(initShadowSize, initShadowSize)
    this.keySpotLight.shadow.bias = -0.00032
    this.keySpotLight.shadow.normalBias = 0.028
    this.keySpotLight.shadow.radius = 2.6

    this.rimLight.target = this.keyTarget
    this.scene.add(
      this.keyDirLight,
      this.keySpotLight,
      this.keyPointLight,
      this.softboxFillA,
      this.softboxFillB,
      this.rimLight,
      this.floorLight,
      this.hemiLight
    )

    // Illuminated glowing studio floor deck (disabled in small StylePanel single-case preview)
    this.floorGeo = new THREE.PlaneGeometry(280, 280)
    this.floorGeo.rotateX(-Math.PI / 2)
    this.floorMat = new THREE.ShaderMaterial({
      uniforms: {
        uSelPos: { value: new THREE.Vector3(0, 0, 0) },
        uFloorGlowColor: { value: new THREE.Vector3(1.0, 0.68, 0.36) },
        uFloorGlowPower: { value: 0.78 },
        uFloorRadiusSq: { value: 306.25 },
        uFogColor: { value: new THREE.Vector3(0.13, 0.1, 0.075) },
        uFogNear: { value: 46.0 },
        uFogFar: { value: 74.0 }
      },
      vertexShader: FLOOR_VERTEX_SHADER,
      fragmentShader: FLOOR_FRAGMENT_SHADER
    })
    this.floorMesh = new THREE.Mesh(this.floorGeo, this.floorMat)
    this.floorMesh.position.y = -0.02
    this.floorMesh.visible = !this.previewMode
    this.scene.add(this.floorMesh)

    const maxAniso = Math.min(16, this.renderer.capabilities.getMaxAnisotropy())
    this.atlas = createCoverAtlas(
      () => {
        this.detailAtlasDirty = true
        this.wake()
      },
      {
        maxTextureSize: this.renderer.capabilities.maxTextureSize,
        renderer: this.renderer,
        maxAnisotropy: maxAniso
      }
    )
    this.inspectCoverCanvas = document.createElement('canvas')
    this.inspectCoverCanvas.width = INSPECT_COVER_PX
    this.inspectCoverCanvas.height = INSPECT_COVER_PX
    this.inspectCoverCtx = this.inspectCoverCanvas.getContext('2d')!
    this.inspectCoverCtx.imageSmoothingEnabled = true
    this.inspectCoverCtx.imageSmoothingQuality = 'high'
    this.inspectCoverTex = new THREE.CanvasTexture(this.inspectCoverCanvas)
    this.inspectCoverTex.colorSpace = THREE.NoColorSpace
    this.inspectCoverTex.minFilter = THREE.LinearMipmapLinearFilter
    this.inspectCoverTex.magFilter = THREE.LinearFilter
    this.inspectCoverTex.generateMipmaps = true
    this.inspectCoverTex.flipY = false
    this.inspectCoverTex.anisotropy = maxAniso

    // Upright sRGB cover texture exclusively for high-detail sectional CAD cases (makeAssembly)
    this.detailCoverCanvas = document.createElement('canvas')
    this.detailCoverCanvas.width = INSPECT_COVER_PX
    this.detailCoverCanvas.height = INSPECT_COVER_PX
    this.detailCoverCtx = this.detailCoverCanvas.getContext('2d')!
    this.detailCoverCtx.imageSmoothingEnabled = true
    this.detailCoverCtx.imageSmoothingQuality = 'high'
    this.detailCoverTex = new THREE.CanvasTexture(this.detailCoverCanvas)
    this.detailCoverTex.colorSpace = THREE.SRGBColorSpace
    this.detailCoverTex.minFilter = THREE.LinearMipmapLinearFilter
    this.detailCoverTex.magFilter = THREE.LinearFilter
    this.detailCoverTex.generateMipmaps = true
    this.detailCoverTex.flipY = true
    this.detailCoverTex.anisotropy = maxAniso
    this.detailParent.add(this.detailMeshHost, this.detailRimPoint, this.detailWashPoint)
    this.detailMeshHost.visible = false
    this.scene.add(this.detailParent)

    // Non-destructive CAD highlight bracket (never mutates shared PBR materials)
    const hlVerts = new Float32Array([
      -0.5, -0.5, -0.5,  0.5, -0.5, -0.5,   0.5, -0.5, -0.5,  0.5,  0.5, -0.5,
       0.5,  0.5, -0.5, -0.5,  0.5, -0.5,  -0.5,  0.5, -0.5, -0.5, -0.5, -0.5,
      -0.5, -0.5,  0.5,  0.5, -0.5,  0.5,   0.5, -0.5,  0.5,  0.5,  0.5,  0.5,
       0.5,  0.5,  0.5, -0.5,  0.5,  0.5,  -0.5,  0.5,  0.5, -0.5, -0.5,  0.5,
      -0.5, -0.5, -0.5, -0.5, -0.5,  0.5,   0.5, -0.5, -0.5,  0.5, -0.5,  0.5,
       0.5,  0.5, -0.5,  0.5,  0.5,  0.5,  -0.5,  0.5, -0.5, -0.5,  0.5,  0.5
    ])
    const hlGeo = new THREE.BufferGeometry()
    hlGeo.setAttribute('position', new THREE.BufferAttribute(hlVerts, 3))
    this.detailHighlightMat = new THREE.LineBasicMaterial({
      color: 0xff7a01,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      toneMapped: false
    })
    this.detailHighlightLines = new THREE.LineSegments(hlGeo, this.detailHighlightMat)
    this.detailHighlightLines.renderOrder = 12
    this.detailHighlightLines.frustumCulled = false
    this.detailHighlightLines.visible = false
    this.scene.add(this.detailHighlightLines)

    this.coverMat = this.buildCoverMaterial(initialStyle)
    this.coverGeo = buildCoverQuadFromSpec(getCaseManifestEntry(initialStyle.caseSkin).cover)

    // Hardware MSAA HDR render target + resolved depth -> Screen-Space GTAO -> 48-Tap Bokeh DOF -> HDR Bloom -> Dithered Vignette -> ACES Output
    const clampedInitSamples = Math.min(initQuality.msaaSamples, this.renderer.capabilities.maxSamples || 0)
    this.activeMsaaSamples = clampedInitSamples
    this.sceneTarget = this.createSceneTarget(1, 1, clampedInitSamples)

    this.composerTarget = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter
    })
    this.composer = new EffectComposer(this.renderer, this.composerTarget)

    this.gtaoPass = new ShaderPass(GTAO_SHADER)
    this.gtaoPass.clear = true
    this.gtaoPass.uniforms.tColor.value = this.sceneTarget.texture
    this.gtaoPass.uniforms.tDepth.value = this.sceneTarget.depthTexture
    this.gtaoPass.uniforms.uGtaoEnabled.value = initQuality.gtaoEnabled ? 1.0 : 0.0
    this.gtaoPass.uniforms.uGtaoDirs.value = initQuality.gtaoDirs
    this.gtaoPass.uniforms.uGtaoSteps.value = initQuality.gtaoSteps
    this.composer.addPass(this.gtaoPass)

    this.dofPass = new ShaderPass(REAL_DOF_SHADER)
    this.dofPass.uniforms.tColor.value = this.sceneTarget.texture
    this.dofPass.uniforms.tDepth.value = this.sceneTarget.depthTexture
    this.dofPass.uniforms.uDofTaps.value = initQuality.dofTaps
    this.composer.addPass(this.dofPass)

    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(800, 600), 0.18, 0.55, 0.92)
    this.composer.addPass(this.bloomPass)

    this.vignettePass = new ShaderPass(VIGNETTE_GRADE_SHADER)
    this.composer.addPass(this.vignettePass)
    this.outputPass = new OutputPass()
    this.composer.addPass(this.outputPass)

    if (this.previewMode) {
      this.initLightGizmo()
    }

    this.setStyleConfig(initialStyle)
    this.setCases(initialCases, initialSelectedId)
    this.requestModelLoad(initialStyle.caseSkin)

    if (this.previewMode) {
      this.applyPreviewCamera()
    }

    this.resize()
    this.bindEvents()
    this.wake()
  }

  private createSceneTarget(width: number, height: number, samples: number): THREE.WebGLRenderTarget {
    const clamped = Math.max(0, Math.min(samples, this.renderer.capabilities.maxSamples || 0))
    const target = new THREE.WebGLRenderTarget(Math.max(1, width), Math.max(1, height), {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: clamped,
      resolveDepthBuffer: true,
      storeMultisampledDepthBuffer: true
    })
    const depthTex = new THREE.DepthTexture(Math.max(1, width), Math.max(1, height), THREE.UnsignedIntType)
    depthTex.format = THREE.DepthFormat
    depthTex.minFilter = THREE.NearestFilter
    depthTex.magFilter = THREE.NearestFilter
    target.depthTexture = depthTex
    return target
  }

  private applyRenderQuality(qualityId: RenderQualityId): void {
    const spec = RENDER_QUALITY_PRESETS[qualityId] ?? RENDER_QUALITY_PRESETS.ultra
    this.activeQuality = spec.id

    const targetSamples = Math.min(spec.msaaSamples, this.renderer.capabilities.maxSamples || 0)
    if (targetSamples !== this.activeMsaaSamples) {
      this.activeMsaaSamples = targetSamples
      this.sceneTarget.depthTexture?.dispose()
      this.sceneTarget.dispose()
      this.sceneTarget = this.createSceneTarget(this.renderW, this.renderH, targetSamples)
      this.gtaoPass.uniforms.tColor.value = this.sceneTarget.texture
      this.gtaoPass.uniforms.tDepth.value = this.sceneTarget.depthTexture
      this.dofPass.uniforms.tColor.value = this.sceneTarget.texture
      this.dofPass.uniforms.tDepth.value = this.sceneTarget.depthTexture
    }

    if (spec.shadowSize !== this.activeShadowSize) {
      this.activeShadowSize = spec.shadowSize
      for (const light of [this.keyDirLight, this.keySpotLight]) {
        light.shadow.mapSize.set(spec.shadowSize, spec.shadowSize)
        if (light.shadow.map) {
          light.shadow.map.dispose()
          light.shadow.map = null
        }
      }
      this.needsShadowUpdate = true
    }

    this.gtaoPass.uniforms.uGtaoEnabled.value = spec.gtaoEnabled ? 1.0 : 0.0
    this.gtaoPass.uniforms.uGtaoDirs.value = spec.gtaoDirs
    this.gtaoPass.uniforms.uGtaoSteps.value = spec.gtaoSteps
    this.dofPass.uniforms.uDofTaps.value = spec.dofTaps

    this.resize(true)
  }

  private requestModelLoad(skin: CaseSkinId): void {
    const token = ++this.modelLoadToken
    loadCaseModel(skin)
      .then((model) => {
        if (this.disposed || token !== this.modelLoadToken) return
        this.activeModel = model
        this.rebuildMeshesOnly()
        this.needsShadowUpdate = true
        this.syncGpuBuffers()
        void this.prepareShelf()
      })
      .catch((err) => {
        console.error('[ArchiveStage3D] Failed to load GLB model for skin', skin, err)
      })
  }

  // Three derives shader variants from both the render target and visible
  // lights. Issue all links together, then let KHR_parallel_shader_compile
  // poll readiness without blocking the first movement of a selected case.
  private async preparePrograms(root: THREE.Object3D): Promise<void> {
    const previous = this.renderer.getRenderTarget()
    try {
      this.renderer.setRenderTarget(this.sceneTarget)
      try {
        this.renderer.compile(root, this.camera, this.scene)
      } finally {
        this.renderer.setRenderTarget(previous)
      }
      // With KHR_parallel_shader_compile the browser still queries completion
      // after a skin change. Deleting an in-flight program invalidates that
      // query. Detach immediately, but release its materials after linking.
      // The new batch includes every still-pending program on this renderer.
      const batch = Symbol()
      this.linking = batch
      try {
        await waitForPrograms(this.renderer, () => this.linking === batch)
      } finally {
        if (this.linking === batch) this.releaseRetired()
      }
    } catch {
      // Normal rendering still works on drivers without shader precompilation.
    }
  }

  private retire(release: () => void): void {
    if (this.linking) this.retired.push(release)
    else release()
  }

  private releaseRetired(): void {
    this.linking = null
    for (const release of this.retired.splice(0)) release()
  }

  private async prepareShelf(): Promise<void> {
    if (this.contextLost || this.disposed || !this.activeModel) return
    const epoch = ++this.gpuEpoch
    this.shelfCompiling = true
    await this.preparePrograms(this.scene)
    if (this.disposed || epoch !== this.gpuEpoch) return
    this.shelfCompiling = false
    this.wake()
    if (!isHighDetailSkin(this.activeSkinId) || this.paused) return
    // Give the shelf its first frame before allocating the single active
    // sectional model. Other skins stay unloaded.
    requestAnimationFrame(() => {
      if (!this.disposed && !this.paused && epoch === this.gpuEpoch) {
        this.ensureDetailAssembly(this.activeSkinId)
      }
    })
  }

  private async prepareDetail(token: number, skin: HighDetailSkin): Promise<void> {
    const epoch = this.gpuEpoch
    const current = () => !this.disposed && !this.contextLost &&
      token === this.detailLoadToken && epoch === this.gpuEpoch
    if (!current()) return
    await this.preparePrograms(this.detailMeshHost)
    if (!current()) return
    try {
      await uploadSceneTextures(this.renderer, this.detailMeshHost, current, this.detailCoverTex)
      // Shadow programs are only created by a shadow pass. Prime them off
      // screen, after the texture uploads, without presenting a second case.
      if (!current()) return
      if (!this.paused && !this.shelfCompiling) {
        const previous = this.renderer.getRenderTarget()
        this.detailMeshHost.visible = true
        try {
          this.renderer.setRenderTarget(this.sceneTarget)
          this.renderer.shadowMap.needsUpdate = true
          this.renderer.render(this.scene, this.camera)
        } finally {
          this.detailMeshHost.visible = false
          this.renderer.setRenderTarget(previous)
        }
      }
    } catch {
      // A failed optional warm-up must not make the loader rebuild every frame.
    } finally {
      if (current()) {
        this.detailLoadingSkin = null
        this.detailAssemblySkin = skin
        this.needsShadowUpdate = true
        this.wake()
      }
    }
  }

  private releaseDetailMeshes(): void {
    const assembly = this.detailAssembly, fastener = this.detailFastener, guides = this.detailGuides
    if (assembly || fastener || guides) this.retire(() => {
      assembly?.dispose()
      fastener?.dispose()
      guides?.dispose()
    })
    this.detailAssembly = null
    this.detailFastener = null
    this.detailGuides = null
    this.detailMeshHost.clear()
  }

  private disposeDetailAssembly(): void {
    this.detailLoadToken++
    this.detailLoadingSkin = null
    this.releaseDetailMeshes()
    this.detailAssemblySkin = null
    this.detailIsolatedPart = null
    this.detailHoveredPart = -1
    this.detailRailHoveredPart = -1
    this.detailPartHoverLift.fill(0)
    this.detailHighlightLines.visible = false
    this.emitDetailPartCallout(null)
    this.detailRimPoint.intensity = 0
    this.detailWashPoint.intensity = 0
    this.detailMeshHost.visible = false
  }

  private ensureDetailAssembly(skin: CaseSkinId): void {
    if (this.disposed || this.contextLost || this.shelfCompiling) return
    if (!isHighDetailSkin(skin)) {
      if (this.detailAssembly || this.detailAssemblySkin || this.detailLoadingSkin) {
        this.disposeDetailAssembly()
      }
      return
    }
    const shelfModel = this.activeModel
    if (!shelfModel || shelfModel.skin !== skin) return
    if (this.detailAssembly && this.detailAssemblySkin === skin) return
    if (this.detailLoadingSkin === skin) return

    const token = ++this.detailLoadToken
    this.releaseDetailMeshes()
    this.detailAssemblySkin = null
    this.detailLoadingSkin = skin

    const baseSkin = resolveBaseSkin(skin)
    void Promise.all([
      loadCaseModel(baseSkin),
      import('../../case-engineering/assembly.ts')
    ])
      .then(async ([baseModel, { makeAssembly }]) => {
        const built = await makeAssembly(baseModel, this.detailCoverTex, {
          variant: resolveSectionalVariant(skin)
        })
        return { baseModel, built }
      })
      .then(({ baseModel, built }) => {
        if (
          this.disposed ||
          token !== this.detailLoadToken ||
          !this.activeModel ||
          this.activeModel.skin !== skin
        ) {
          built.dispose()
          return
        }
        this.detailBaseH = baseModel.size.h
        built.root.position.y = baseModel.size.h * 0.5
        built.root.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            const mat = obj.material as THREE.Material
            obj.castShadow = !mat.transparent
            obj.receiveShadow = true
          }
        })
        const guides = createDisassemblyGuides(
          resolveBaseSkin(skin) === 'rhine',
          this.currentStyle.theme === 'dark'
        )
        guides.lines.position.y = baseModel.size.h * 0.5
        this.detailMeshHost.add(built.root, guides.lines)
        this.detailAssembly = built
        this.detailGuides = guides
        this.detailAtlasDirty = true
        return this.prepareDetail(token, skin)
      })
      .catch((err) => {
        if (token === this.detailLoadToken) {
          this.detailLoadingSkin = null
          this.detailAssemblySkin = null
        }
        console.error('[ArchiveStage3D] Failed to build high-detail sectional case for skin', skin, err)
      })
  }

  setDetailExplode(target: number): void {
    const next = clampExplodeProgress(target)
    const prev = this.detailExplodeTarget
    this.detailExplodeTarget = next
    if (next <= 0.005) {
      this.detailIsolatedPart = null
    }
    if (this.previewMode) {
      this.dynamics.camDist.target = this.detailIsolatedPart !== null ? 18.2 : 17.8 + next * 6.8
      if (next > 0.05 && prev <= 0.05) {
        this.dynamics.camYaw.target = -0.54
      } else if (next <= 0.005 && prev > 0.005) {
        this.dynamics.camYaw.target = -0.44
      }
    } else if (next <= 0.005 && prev > 0.005) {
      this.inspectOrbitYawTarget = 0
      this.inspectOrbitPitchTarget = 0
    }
    if (this.dynamics.inspectOn || this.previewMode) {
      this.ensureDetailAssembly(this.activeSkinId)
    }
    this.wake()
  }

  getDetailExplode(): number {
    return this.detailExplodeTarget
  }

  setSpecHeight(height: number): void {
    if (!height || this.specHeight === height) return
    this.specHeight = height
    this.wake()
  }

  setIsolatedDetailPart(partIndex: number | null): void {
    const next = normalizeIsolatedPart(partIndex)
    if (next === this.detailIsolatedPart) return
    this.detailIsolatedPart = next
    this.needsShadowUpdate = true
    if (next !== null) {
      if (this.detailExplodeTarget < 0.85) {
        this.detailExplodeTarget = 1
      }
      this.inspectOrbitYawTarget = 0
      this.inspectOrbitPitchTarget = 0
      if (this.previewMode) {
        this.dynamics.camDist.target = 18.2
      }
      if (this.dynamics.inspectOn || this.previewMode) {
        this.ensureDetailAssembly(this.activeSkinId)
      }
    } else if (this.previewMode) {
      this.dynamics.camDist.target = 17.8 + this.detailExplodeTarget * 6.8
    }
    this.wake()
  }

  getIsolatedDetailPart(): number | null {
    return this.detailIsolatedPart
  }

  setHoveredDetailPart(partIndex: number | null): void {
    const next =
      typeof partIndex === 'number' && Number.isInteger(partIndex) && partIndex >= 0 && partIndex < 9
        ? partIndex
        : -1
    if (next === this.detailRailHoveredPart) return
    this.detailRailHoveredPart = next
    this.wake()
  }

  private emitDetailPartCallout(callout: DetailPartCallout | null): void {
    const sig = callout?.visible
      ? `1|${callout.partIndex}|${Math.round(callout.x * 2) / 2}|${Math.round(callout.y * 2) / 2}`
      : '0'
    if (sig === this.lastEmittedDetailCalloutSig) return
    this.lastEmittedDetailCalloutSig = sig
    this.callbacks.onDetailPartHover?.(callout?.visible ? callout : null)
  }

  private isDetailPickingActive(): boolean {
    return (
      isHighDetailSkin(this.activeSkinId) &&
      this.detailAssembly !== null &&
      this.detailAssemblySkin === this.activeSkinId &&
      this.detailMeshHost.visible &&
      (this.previewMode || this.dynamics.inspectOn) &&
      (this.detailExplodeVal > 0.12 || this.detailIsolatedPart !== null)
    )
  }

  private pickDetailPartAt(clientX: number, clientY: number): number {
    if (!this.detailAssembly || !this.detailMeshHost.visible) return -1
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return -1
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointerNdc, this.camera)
    this.detailParent.updateMatrixWorld(true)
    const visibleTargets = this.detailFastener?.root.visible
      ? [this.detailFastener.root]
      : this.detailAssembly.list.filter((g) => g.visible)
    if (visibleTargets.length === 0) return -1
    const hits = this.raycaster.intersectObjects(visibleTargets, true)
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object
      while (cur) {
        if (typeof cur.userData?.part === 'number') {
          return cur.userData.part as number
        }
        cur = cur.parent
      }
    }
    return -1
  }

  private isPointOnHeroCase(clientX: number, clientY: number): boolean {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointerNdc, this.camera)
    // Both closed shells have the same local envelope. A world-space AABB
    // also includes invisible guides and swallows clicks beside a tilted case.
    // Exploded layers take the separate pickDetailPartAt path.
    return this.hero.contains(this.raycaster.ray)
  }

  resetInspectOrbit(): void {
    this.inspectOrbitYawTarget = 0
    this.inspectOrbitPitchTarget = 0
    this.wake()
  }

  private initLightGizmo(): void {
    this.lightGizmoGroup = new THREE.Group()
    this.lightOrbMat = new THREE.MeshBasicMaterial({ color: 0xffd7b0, toneMapped: false })
    this.lightOrb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), this.lightOrbMat)
    this.lightRayMat = new THREE.LineBasicMaterial({
      color: 0xff7a01,
      transparent: true,
      opacity: 0.65,
      toneMapped: false
    })
    const rayGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 1.65, 0)
    ])
    this.lightRay = new THREE.Line(rayGeo, this.lightRayMat)
    this.lightGizmoGroup.add(this.lightOrb, this.lightRay)
    this.scene.add(this.lightGizmoGroup)
  }

  private updateLightGizmo(keyColor: [number, number, number], rig: CustomLightRig): void {
    if (!this.lightOrb || !this.lightOrbMat || !this.lightRay || !this.lightRayMat) return
    const previewDist = 2.6 + ((rig.distance - 6) / 59) * 3.4
    const [gx, gy, gz] = computeSphericalPos(0, 1.65, 0, rig.azimuth, rig.elevation, previewDist)
    this.lightOrb.position.set(gx, gy, gz)
    const sizeScale = 0.75 + (rig.size / 36) * 0.85
    this.lightOrb.scale.set(sizeScale, sizeScale, sizeScale)
    this.lightOrbMat.color.setRGB(keyColor[0], keyColor[1], keyColor[2], THREE.SRGBColorSpace)
    this.lightRayMat.color.setRGB(keyColor[0], keyColor[1], keyColor[2], THREE.SRGBColorSpace)
    this.lightRay.geometry.setFromPoints([
      new THREE.Vector3(gx, gy, gz),
      new THREE.Vector3(0, 1.65, 0)
    ])
  }

  private resolveRigColor(rig: CustomLightRig): [number, number, number] {
    return rig.colorMode === 'custom' ? hexToRgb(rig.colorHex) : kelvinToRgb(rig.kelvin)
  }

  private applyPreviewCamera(): void {
    this.dynamics.camYaw.value = -0.44
    this.dynamics.camYaw.target = -0.44
    this.dynamics.camPitch.value = 0.22
    this.dynamics.camPitch.target = 0.22
    this.dynamics.camDist.value = 17.8
    this.dynamics.camDist.target = 17.8
    this.dynamics.camFov.value = 23.0
    this.dynamics.camFov.target = 23.0
  }

  private buildCoverMaterial(style: VisualStyleConfig): THREE.ShaderMaterial {
    const rig = style.customLight
    const keyCol = this.resolveRigColor(rig)
    const fog = hexToRgb(style.optics.fogColorHex)

    return new THREE.ShaderMaterial({
      uniforms: {
        uSharpAtlas: { value: this.atlas.sharpTexture },
        uBlurAtlas: { value: this.atlas.blurTexture },
        uInspectCover: { value: this.inspectCoverTex },
        uInspectCoverReady: { value: 0.0 },
        uFrostStrength: { value: style.material.coverFrost ? style.material.coverFrostAmount : 0.0 },
        uCoverTransmit: { value: style.material.coverTransmit },
        uShowOutline: { value: style.hoverMode === 'outline' ? 1.0 : 0.0 },
        uAccentColor: { value: new THREE.Vector3(1.0, 0.478, 0.004) },
        uFogColor: { value: new THREE.Vector3(...fog) },
        uKeyColor: { value: new THREE.Vector3(...keyCol) },
        uKeyPower: { value: rig.power * style.lightIntensity },
        uAmbientFloor: { value: rig.ambient * style.lightIntensity },
        uFogNear: { value: 46.0 },
        uFogFar: { value: 74.0 }
      },
      vertexShader: COVER_VERTEX_SHADER,
      fragmentShader: COVER_FRAGMENT_SHADER
    })
  }

  private updatePbrLights(originX: number, originZ: number): void {
    const style = this.currentStyle
    const rig = style.customLight
    const inten = style.lightIntensity
    const keyCol = this.resolveRigColor(rig)
    const rimCol = kelvinToRgb(rig.rimKelvin)
    const floorCol = hexToRgb(style.arrayFloor.floorColorHex)
    const sssCol = hexToRgb(style.material.sssColorHex)
    const tintCol = hexToRgb(style.material.polymerTintHex)

    const keyPos = computeSphericalPos(originX, 1.65, originZ, rig.azimuth, rig.elevation, rig.distance)
    const rimPos = computeSphericalPos(originX, 1.65, originZ, rig.rimAzimuth, rig.rimElevation, 28)

    this.keyTarget.position.set(originX, 1.65, originZ)
    this.keyTarget.updateMatrixWorld()

    const threeKeyColor = new THREE.Color().setRGB(keyCol[0], keyCol[1], keyCol[2], THREE.SRGBColorSpace)
    const threeRimColor = new THREE.Color().setRGB(rimCol[0], rimCol[1], rimCol[2], THREE.SRGBColorSpace)
    const threeFloorColor = new THREE.Color().setRGB(floorCol[0], floorCol[1], floorCol[2], THREE.SRGBColorSpace)

    this.keyDirLight.intensity = 0
    this.keySpotLight.intensity = 0
    this.keyPointLight.intensity = 0
    this.softboxFillA.intensity = 0
    this.softboxFillB.intensity = 0

    const distScale = Math.max(0.35, Math.pow(rig.distance, 1.25) * 0.28)
    const soft = style.material.shadowSoftness
    this.keyDirLight.castShadow = soft > 0.02 && (rig.kind === 'directional' || rig.kind === 'area')
    this.keySpotLight.castShadow = soft > 0.02 && rig.kind === 'spot'
    this.keyDirLight.shadow.radius = 0.6 + soft * 3.4
    this.keySpotLight.shadow.radius = 0.6 + soft * 3.0

    if (rig.kind === 'directional') {
      this.keyDirLight.color.copy(threeKeyColor)
      this.keyDirLight.position.set(...keyPos)
      this.keyDirLight.intensity = 1.85 * rig.power * inten
    } else if (rig.kind === 'spot') {
      this.keySpotLight.color.copy(threeKeyColor)
      this.keySpotLight.position.set(...keyPos)
      this.keySpotLight.angle = THREE.MathUtils.clamp((10 + rig.size * 1.1) * (Math.PI / 180), 0.16, Math.PI * 0.44)
      this.keySpotLight.penumbra = 0.55
      this.keySpotLight.decay = 1.15
      this.keySpotLight.distance = Math.max(95, rig.distance * 3.5)
      this.keySpotLight.intensity = 4.2 * rig.power * inten * distScale
    } else if (rig.kind === 'point') {
      this.keyPointLight.color.copy(threeKeyColor)
      this.keyPointLight.position.set(...keyPos)
      this.keyPointLight.decay = 1.2
      this.keyPointLight.distance = Math.max(90, rig.distance * 3.2)
      this.keyPointLight.intensity = 3.2 * rig.power * inten * distScale
    } else {
      this.keyDirLight.color.copy(threeKeyColor)
      this.keyDirLight.position.set(...keyPos)
      this.keyDirLight.intensity = 1.32 * rig.power * inten

      const spread = Math.max(3.0, rig.size * 0.45)
      const [fxA, fyA, fzA] = computeSphericalPos(originX, 1.65, originZ, rig.azimuth - spread * 2.2, rig.elevation + 6, Math.max(10, rig.distance))
      const [fxB, fyB, fzB] = computeSphericalPos(originX, 1.65, originZ, rig.azimuth + spread * 2.2, Math.max(8, rig.elevation - 6), Math.max(10, rig.distance))
      this.softboxFillA.color.copy(threeKeyColor)
      this.softboxFillA.position.set(fxA, fyA, fzA)
      this.softboxFillA.distance = Math.max(90, rig.distance * 3.2)
      this.softboxFillA.intensity = 0.48 * rig.power * inten * distScale

      this.softboxFillB.color.copy(threeKeyColor)
      this.softboxFillB.position.set(fxB, fyB, fzB)
      this.softboxFillB.distance = Math.max(90, rig.distance * 3.2)
      this.softboxFillB.intensity = 0.36 * rig.power * inten * distScale
    }

    this.rimLight.color.copy(threeRimColor)
    this.rimLight.position.set(...rimPos)
    this.rimLight.intensity = rig.rimEnabled ? 1.85 * rig.rimPower * inten : 0

    const floorGlowPower = style.arrayFloor.floorGlow * Math.max(0.25, rig.floorGlow) * inten
    const floorRadiusSq = style.arrayFloor.floorRadius * style.arrayFloor.floorRadius
    this.floorLight.color.copy(threeFloorColor)
    this.floorLight.position.set(originX, -1.6, originZ)
    this.floorLight.intensity = 7.5 * floorGlowPower

    // Sync shared Contact AO + Warm SSS + Polymer shader uniforms across all GLB meshes
    this.lastCasePbrState = {
      originX,
      originZ,
      keyPos,
      floorCol,
      floorGlowPower,
      floorRadiusSq,
      sssCol,
      tintCol
    }
    this.syncCasePbrUniforms()
    this.lastLightOriginX = originX
    this.lastLightOriginZ = originZ
    this.needsShadowUpdate = true

    this.floorMat.uniforms.uSelPos.value.set(originX, 0, originZ)
    this.floorMat.uniforms.uFloorGlowColor.value.set(...floorCol)
    this.floorMat.uniforms.uFloorGlowPower.value = floorGlowPower
    this.floorMat.uniforms.uFloorRadiusSq.value = floorRadiusSq

    const isDark = style.theme === 'dark'
    casePbrUniforms.uAoTint.value.set(
      isDark ? 0.42 : 0.22,
      isDark ? 0.31 : 0.25,
      isDark ? 0.22 : 0.30
    )
    const spec = RENDER_QUALITY_PRESETS[this.activeQuality] ?? RENDER_QUALITY_PRESETS.ultra
    this.gtaoPass.uniforms.uGtaoStrength.value = THREE.MathUtils.clamp(style.material.contactAo * 0.58, 0.0, 0.88)
    this.gtaoPass.uniforms.uAoTint.value.set(
      isDark ? 0.42 : 0.30,
      isDark ? 0.31 : 0.32,
      isDark ? 0.22 : 0.36
    )
    this.gtaoPass.uniforms.uRefractStrength.value =
      spec.refractionEnabled && (style.caseSkin === 'rhine' || style.studioPreset === 'clear-glass') ? 1.0 : 0.0

    this.gtaoPass.uniforms.uKeySide.value = Math.sin(THREE.MathUtils.degToRad(rig.azimuth))
    this.gtaoPass.uniforms.uBounce.value.copy(threeKeyColor).lerp(threeRimColor, rig.rimEnabled ? 0.38 : 0)
      .multiplyScalar((isDark ? 0.055 : 0.22) * rig.ambient * inten * rig.power)
    this.hemiLight.color.setHex(isDark ? 0xdadce2 : 0xffffff)
    this.hemiLight.groundColor.setHex(isDark ? 0x1e1a16 : 0x2a2f36)
    this.hemiLight.intensity = (isDark ? 0.18 : 0.14) + rig.ambient * (isDark ? 1.45 : 1.1) * inten
    this.scene.environmentRotation.y = THREE.MathUtils.degToRad(rig.azimuth + 36)
    this.scene.environmentIntensity = (0.20 + rig.ambient * 0.88) * Math.min(1.3, inten)
    this.renderer.toneMappingExposure = 0.88 + (inten - 1.0) * 0.30
  }

  private syncCasePbrUniforms(): void {
    const p = this.lastCasePbrState
    const style = this.currentStyle
    if (!p || !style) return
    const isDark = style.theme === 'dark'
    casePbrUniforms.uSelPos.value.set(p.originX, 0, p.originZ)
    casePbrUniforms.uKeyDir.value.set(p.keyPos[0] - p.originX, p.keyPos[1] - 1.65, p.keyPos[2] - p.originZ).normalize()
    casePbrUniforms.uFloorGlowColor.value.set(...p.floorCol)
    casePbrUniforms.uFloorGlowPower.value = p.floorGlowPower
    casePbrUniforms.uFloorRadiusSq.value = p.floorRadiusSq
    casePbrUniforms.uSssColor.value.set(...p.sssCol)
    casePbrUniforms.uSssStrength.value = style.material.sssStrength
    casePbrUniforms.uContactAoStrength.value = this.previewMode ? style.material.contactAo * 0.45 : style.material.contactAo
    casePbrUniforms.uSlotDensityAo.value = 0.6 / Math.max(0.45, style.arrayFloor.slotPitchZ)
    casePbrUniforms.uWarmTint.value.set(...p.tintCol)
    casePbrUniforms.uWarmTintMix.value = style.material.polymerTintMix
    casePbrUniforms.uPolymerRoughness.value = style.material.polymerRoughness
    casePbrUniforms.uRhineAgarMode.value = style.caseSkin === 'rhine' ? 1.0 : 0.0
    casePbrUniforms.uAoTint.value.set(
      isDark ? 0.42 : 0.22,
      isDark ? 0.31 : 0.25,
      isDark ? 0.22 : 0.30
    )
  }

  setStyleConfig(style: VisualStyleConfig): void {
    const skinChanged = style.caseSkin !== this.activeSkinId
    const qualityChanged = style.renderQuality !== this.activeQuality
    this.activeSkinId = style.caseSkin
    // A hidden parent would remove its lights and recompile every shelf
    // material when inspection starts. Hide just the geometry while at rest.
    this.detailParent.visible = isHighDetailSkin(style.caseSkin)
    this.currentStyle = style
    if (qualityChanged) {
      this.applyRenderQuality(style.renderQuality)
    }

    const pitchSig = `${style.arrayFloor.slotPitchZ.toFixed(3)}|${style.arrayFloor.shelfPitchX.toFixed(3)}`
    const pitchChanged = this.lastAppliedPitchSig !== '' && this.lastAppliedPitchSig !== pitchSig
    this.lastAppliedPitchSig = pitchSig

    this.dynamics.setWaveParams(
      style.arrayFloor.swellHeight,
      style.arrayFloor.selectLift,
      style.arrayFloor.waveStagger
    )

    const camSig = `${style.camera.yaw.toFixed(3)}|${style.camera.pitch.toFixed(3)}|${style.camera.distance.toFixed(2)}|${style.camera.fov.toFixed(2)}`
    if (!this.previewMode && this.lastAppliedCameraSig !== camSig) {
      const immediate = this.lastAppliedCameraSig === ''
      this.lastAppliedCameraSig = camSig
      this.dynamics.setCustomCamera(
        style.camera.yaw,
        style.camera.pitch,
        style.camera.distance,
        style.camera.fov,
        immediate
      )
    }

    if (pitchChanged && this.rawCases.length > 0 && !this.previewMode) {
      const curId = this.layout.items[this.dynamics.selectedIndex]?.summary.caseId ?? null
      this.setCases(this.rawCases, curId)
    }

    const rig = style.customLight
    const keyCol = this.resolveRigColor(rig)
    const fog = hexToRgb(style.optics.fogColorHex)
    const inten = style.lightIntensity

    const bgColor = new THREE.Color().setRGB(fog[0], fog[1], fog[2], THREE.SRGBColorSpace)
    this.scene.background = bgColor
    const focusDist = this.camera.position.distanceTo(this.camTarget)
    const fogNear = Math.max(12.0, focusDist + 3.0)
    const fogFar = fogNear + Math.max(12.0, 0.72 / Math.max(0.008, style.optics.fogDensity))
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.color.copy(bgColor)
      this.scene.fog.near = fogNear
      this.scene.fog.far = fogFar
    } else {
      this.scene.fog = new THREE.Fog(bgColor.getHex(), fogNear, fogFar)
    }

    this.floorMat.uniforms.uFogColor.value.set(bgColor.r, bgColor.g, bgColor.b)
    this.floorMat.uniforms.uFogNear.value = fogNear
    this.floorMat.uniforms.uFogFar.value = fogFar
    this.gtaoPass.uniforms.uSweepRange.value.set(fogNear, fogFar)

    const selItem = this.layout.items[this.dynamics.selectedIndex]
    const originX = !this.previewMode && this.layout.realCount > 0 ? this.dynamics.focusX.value : (selItem ? selItem.x : 0)
    const originZ = !this.previewMode && this.layout.realCount > 0 ? this.dynamics.focusZ.value : (selItem ? selItem.z : 0)
    this.updatePbrLights(originX, originZ)

    const cu = this.coverMat.uniforms
    cu.uFrostStrength.value = style.material.coverFrost ? style.material.coverFrostAmount : 0.0
    cu.uCoverTransmit.value = style.material.coverTransmit
    cu.uShowOutline.value = style.hoverMode === 'outline' ? 1.0 : 0.0
    cu.uFogColor.value.set(...fog)
    cu.uKeyColor.value.set(...keyCol)
    cu.uKeyPower.value = rig.power * inten
    cu.uAmbientFloor.value = rig.ambient * inten
    cu.uFogNear.value = fogNear
    cu.uFogFar.value = fogFar

    this.bloomPass.enabled = !this.previewMode && style.optics.enableBloom
    this.bloomPass.strength = style.optics.enableBloom ? style.optics.bloomStrength : 0.0
    this.bloomPass.threshold = style.optics.bloomThreshold
    this.bloomPass.radius = style.optics.bloomRadius

    this.dofPass.uniforms.uFocalRange.value = style.optics.dofFocalRange
    this.dofPass.uniforms.uDofAperture.value =
      !this.previewMode && !this.dynamics.inspectOn && style.optics.enableDof ? style.optics.dofAperture : 0.0
    this.vignettePass.uniforms.uVignette.value = this.previewMode ? 0.0 : style.optics.vignette

    if (this.previewMode) {
      this.updateLightGizmo(keyCol, rig)
    }
    this.detailGuides?.setTheme(style.theme === 'dark')

    if (skinChanged) {
      this.gpuEpoch++
      this.shelfCompiling = false
      this.coverGeo.dispose()
      this.coverGeo = buildCoverQuadFromSpec(getCaseManifestEntry(style.caseSkin).cover)
      this.disposeDetailAssembly()
      if (this.activeModel && this.activeModel.skin !== style.caseSkin) {
        this.activeModel = null
      }
      this.requestModelLoad(style.caseSkin)
      this.rebuildMeshesOnly()
    }

    this.needsShadowUpdate = true
    this.wake()
  }

  private disposeInstancedMeshes(): void {
    for (const mesh of this.partMeshes) {
      this.scene.remove(mesh)
      mesh.dispose()
    }
    this.partMeshes = []

    if (this.contacts) {
      this.scene.remove(this.contacts)
      this.contacts.geometry.dispose()
      const material = this.contacts.material
      this.retire(() => material.dispose())
      this.contacts.dispose()
      this.contacts = null
    }

    if (this.shadowProxyMesh) {
      this.scene.remove(this.shadowProxyMesh)
      this.shadowProxyMesh.geometry.dispose()
      const material = this.shadowProxyMesh.material as THREE.Material
      this.retire(() => material.dispose())
      this.shadowProxyMesh.dispose()
      this.shadowProxyMesh = null
    }

    if (this.coverMesh) {
      this.scene.remove(this.coverMesh)
      this.coverMesh.geometry.dispose()
      this.coverMesh.dispose()
      this.coverMesh = null
    }
    this.sharedInstanceMatrix = null
  }

  private rebuildMeshesOnly(): void {
    const n = this.layout.items.length
    this.disposeInstancedMeshes()
    if (n === 0) return

    this.drawOrder = new Int32Array(n)
    this.depthScores = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      this.drawOrder[i] = i
    }
    this.needsDepthSort = true

    const sharedMatAttr = new THREE.InstancedBufferAttribute(new Float32Array(n * 16), 16)
    sharedMatAttr.setUsage(THREE.DynamicDrawUsage)
    this.sharedInstanceMatrix = sharedMatAttr

    const tileUvs = new Float32Array(n * 4)
    const clears = new Float32Array(n)
    const states = new Float32Array(n * 4)

    for (let i = 0; i < n; i++) {
      const it = this.layout.items[i]
      const [u0, v0, uw, vh] = this.atlas.tileUv(it.atlasTile)
      tileUvs[i * 4] = u0
      tileUvs[i * 4 + 1] = v0
      tileUvs[i * 4 + 2] = uw
      tileUvs[i * 4 + 3] = vh
      clears[i] = this.dynamics.clear[i]
      states[i * 4 + 3] = it.isEmptyFiller ? 1 : 0
    }

    const maxAniso = Math.min(16, this.renderer.capabilities.getMaxAnisotropy())
    if (this.activeModel && this.activeModel.skin === this.activeSkinId) {
      for (const part of this.activeModel.parts) {
        if (!this.previewMode && part.isIndexTab) continue
        const m = part.material as THREE.MeshStandardMaterial
        for (const tex of [m.map, m.roughnessMap, m.metalnessMap, m.normalMap, m.aoMap, m.emissiveMap]) {
          if (tex && tex.anisotropy !== maxAniso) {
            tex.anisotropy = maxAniso
            tex.needsUpdate = true
          }
        }
        const inst = new THREE.InstancedMesh(part.geometry, part.material, n)
        inst.instanceMatrix = sharedMatAttr
        inst.frustumCulled = false
        inst.renderOrder = part.renderOrder
        inst.castShadow = false
        inst.receiveShadow = !part.isDecal
        this.scene.add(inst)
        this.partMeshes.push(inst)
      }
    }

    // Single 12-triangle box proxy shadow caster across all instances (716x lighter shadow pass)
    const entry = getCaseManifestEntry(this.activeSkinId)
    const proxyGeo = new THREE.BoxGeometry(entry.size.w, entry.size.h, entry.size.d)
    proxyGeo.translate(0, entry.size.h * 0.5, 0)
    const proxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })
    const proxyMesh = new THREE.InstancedMesh(proxyGeo, proxyMat, n)
    proxyMesh.instanceMatrix = sharedMatAttr
    proxyMesh.frustumCulled = false
    proxyMesh.castShadow = true
    proxyMesh.receiveShadow = false
    proxyMesh.renderOrder = 999
    this.scene.add(proxyMesh)
    this.shadowProxyMesh = proxyMesh

    if (!this.previewMode) {
      const { w, d } = entry.size
      const patch = new THREE.PlaneGeometry(w + 1.44, d + 1.44)
      patch.rotateX(-Math.PI / 2)
      this.contacts = new THREE.InstancedMesh(patch, contactMaterial(w, d), n)
      this.contacts.instanceMatrix = sharedMatAttr
      this.contacts.frustumCulled = false
      this.contacts.renderOrder = -1
      this.scene.add(this.contacts)
    }

    const coverGeoInst = this.coverGeo.clone()
    this.attrTileUv = new THREE.InstancedBufferAttribute(tileUvs, 4)
    this.attrClear = new THREE.InstancedBufferAttribute(clears, 1)
    this.attrCoverState = new THREE.InstancedBufferAttribute(states, 4)
    coverGeoInst.setAttribute('aTileUv', this.attrTileUv)
    coverGeoInst.setAttribute('aClear', this.attrClear)
    coverGeoInst.setAttribute('aRoomState', this.attrCoverState)
    this.coverMesh = new THREE.InstancedMesh(coverGeoInst, this.coverMat, n)
    this.coverMesh.instanceMatrix = sharedMatAttr
    this.coverMesh.frustumCulled = false
    this.coverMesh.renderOrder = 0
    this.scene.add(this.coverMesh)
    this.needsShadowUpdate = true
  }

  setCases(cases: CaseSummary[], selectedId: string | null): void {
    if (cases !== this.rawCases) {
      this.caseIndex.clear()
      this.shelfNames = []
      this.shelfLastSlot.clear()
      for (let i = 0; i < cases.length; i++) {
        this.caseIndex.set(cases[i].caseId, i)
        if (i % SLOTS_PER_SHELF === 0) {
          this.shelfNames.push(`SHELF ${String(this.shelfNames.length + 1).padStart(2, '0')} · ${cases[i].kind.toUpperCase()}`)
        }
      }
    }
    this.rawCases = cases
    this.loadShelfWindow(selectedId)
  }

  private loadShelfWindow(selectedId: string | null): void {
    const windowRange = shelfWindow(this.rawCases.length, selectedId ? (this.caseIndex.get(selectedId) ?? 0) : 0)
    this.firstShelf = this.previewMode ? 0 : windowRange.firstShelf
    const cases = this.previewMode ? this.rawCases : this.rawCases.slice(windowRange.start, windowRange.end)
    this.lastClickIndex = -1
    this.lastClickAt = 0
    const prevYaw = this.dynamics.camYaw.target
    const prevPitch = this.dynamics.camPitch.target
    const prevDist = this.dynamics.camDist.target
    const prevFov = this.dynamics.camFov.target

    this.inspectCoverActiveUrl = ''
    this.inspectCoverLoadedUrl = ''
    this.inspectCoverToken++
    if (this.inspectSettleTimer !== null) {
      window.clearTimeout(this.inspectSettleTimer)
      this.inspectSettleTimer = null
    }
    this.coverMat.uniforms.uInspectCoverReady.value = 0.0
    this.smoothFocusDist = Number.NaN
    this.lastLightOriginX = Number.NaN
    this.lastLightOriginZ = Number.NaN

    this.atlas.syncCases(cases)
    this.layout = packRealCases(
      cases,
      !this.previewMode,
      this.currentStyle.arrayFloor.slotPitchZ,
      this.currentStyle.arrayFloor.shelfPitchX
    )
    for (let i = 0; i < this.layout.realCount; i++) {
      const it = this.layout.items[i]
      it.atlasTile = this.atlas.tileForCase(it.summary, it.index)
    }
    const n = this.layout.items.length
    this.dynamics = new RoomDynamics(n)
    this.dynamics.setWaveParams(
      this.currentStyle.arrayFloor.swellHeight,
      this.currentStyle.arrayFloor.selectLift,
      this.currentStyle.arrayFloor.waveStagger
    )
    if (this.previewMode) {
      this.applyPreviewCamera()
    } else {
      this.dynamics.setCustomCamera(prevYaw, prevPitch, prevDist, prevFov, true)
    }

    this.shelfArr = new Int32Array(n)
    this.slotArr = new Int32Array(n)
    for (let i = 0; i < n; i++) {
      this.shelfArr[i] = this.layout.items[i].shelfIndex
      this.slotArr[i] = this.layout.items[i].zSlot
    }

    this.rebuildMeshesOnly()

    if (this.layout.realCount > 0) {
      let idx = 0
      if (selectedId) {
        const found = this.layout.items.findIndex((it) => !it.isEmptyFiller && it.summary.caseId === selectedId)
        if (found >= 0) idx = found
      }
      const chosen = this.layout.items[idx]
      this.shelfLastSlot.set(this.firstShelf + chosen.shelfIndex, chosen.slotIndex)
      this.dynamics.setSelected(idx, chosen.x, chosen.z, true)
    } else {
      this.dynamics.selectedIndex = -1
      this.dynamics.hoveredIndex = -1
      this.dynamics.setInspect(false)
      this.emitCallouts(
        { visible: false, x: 0, y: 0, archiveNo: '', title: '' },
        { visible: false, x: 0, y: 0, archiveNo: '', title: '' }
      )
    }

    this.wake()
  }

  getLayoutInfo(): {
    realCount: number
    shelfCount: number
    shelfNames: string[]
    selectedShelf: number
    selectedSlot: number
    currentShelfRealCount: number
  } {
    const sel = this.layout.items[this.dynamics.selectedIndex]
    const selectedShelf = sel && !sel.isEmptyFiller ? sel.shelfIndex : 0
    const selectedSlot = sel && !sel.isEmptyFiller ? sel.slotIndex : 0
    let currentShelfRealCount = 0
    for (let i = 0; i < this.layout.realCount; i++) {
      if (this.layout.items[i].shelfIndex === selectedShelf) currentShelfRealCount++
    }
    return {
      realCount: this.rawCases.length,
      shelfCount: this.previewMode ? this.layout.shelfCount : this.shelfNames.length,
      shelfNames: this.previewMode ? this.layout.shelfNames : this.shelfNames,
      selectedShelf: this.firstShelf + selectedShelf,
      selectedSlot,
      currentShelfRealCount
    }
  }

  setSelectedCase(caseId: string | null, inspect = false): void {
    if (!caseId || this.layout.realCount === 0) {
      this.dynamics.selectedIndex = -1
      this.dynamics.hoveredIndex = -1
      this.dynamics.setInspect(false)
      this.detailExplodeTarget = 0
      this.detailIsolatedPart = null
      this.inspectOrbitYawTarget = 0
      this.inspectOrbitPitchTarget = 0
      this.emitCallouts(
        { visible: false, x: 0, y: 0, archiveNo: '', title: '' },
        { visible: false, x: 0, y: 0, archiveNo: '', title: '' }
      )
      this.wake()
      return
    }
    const globalIndex = this.caseIndex.get(caseId)
    if (globalIndex === undefined) return
    if (!this.previewMode && shelfWindow(this.rawCases.length, globalIndex).firstShelf !== this.firstShelf) {
      this.detailIsolatedPart = null
      this.detailExplodeTarget = this.detailExplodeVal = 0
      this.inspectOrbitPitch = this.inspectOrbitPitchTarget = 0
      this.inspectOrbitYaw = this.inspectOrbitYawTarget = 0
      this.loadShelfWindow(caseId)
    }
    const idx = globalIndex - this.firstShelf * SLOTS_PER_SHELF
    const prevIdx = this.dynamics.selectedIndex
    if (idx !== prevIdx) {
      this.detailExplodeTarget = 0
      this.detailIsolatedPart = null
      this.inspectOrbitYawTarget = 0
      this.inspectOrbitPitchTarget = 0
      this.detailAtlasDirty = true
    } else if (!inspect) {
      this.detailExplodeTarget = 0
      this.detailIsolatedPart = null
      this.inspectOrbitYawTarget = 0
      this.inspectOrbitPitchTarget = 0
    }
    const it = this.layout.items[idx]
    this.shelfLastSlot.set(this.firstShelf + it.shelfIndex, it.slotIndex)
    this.dynamics.setSelected(idx, it.x, it.z)
    this.dynamics.setInspect(inspect)
    if (inspect) this.ensureDetailAssembly(this.activeSkinId)
    this.wake()
  }

  setPaused(paused: boolean): void {
    if (this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.dynamics.setHovered(-1, -1, 0)
      if (this.rafId) {
        cancelAnimationFrame(this.rafId)
        this.rafId = 0
      }
      this.dragMode = 'none'
      this.clearPanKeys()
    } else {
      this.ensureDetailAssembly(this.activeSkinId)
      this.wake()
    }
  }

  setHoveredCase(caseId: string | null): void {
    if (!caseId) {
      if (this.dynamics.hoveredIndex === -1) return
      this.dynamics.setHovered(-1, -1, 0)
      this.wake()
      return
    }
    const idx = this.layout.items.findIndex((it) => !it.isEmptyFiller && it.summary.caseId === caseId)
    if (idx >= 0) {
      const it = this.layout.items[idx]
      this.dynamics.setHovered(idx, it.shelfIndex, it.zSlot)
    } else {
      this.dynamics.setHovered(-1, -1, 0)
    }
    this.wake()
  }

  setInspectAvoidRect(rect: InspectAvoidRect): void {
    const changed =
      this.avoidRect.open !== rect.open ||
      Math.abs(this.avoidRect.x - rect.x) > 1 ||
      Math.abs(this.avoidRect.w - rect.w) > 1
    this.avoidRect = { ...rect }
    if (changed && (this.dynamics.inspectOn || this.dynamics.inspect.value > 0.01)) {
      this.wake()
    }
  }

  isInspecting(): boolean {
    return this.dynamics.inspectOn
  }

  toggleInspect(): boolean {
    if (this.layout.realCount === 0) return false
    const idx = Math.min(Math.max(0, this.dynamics.selectedIndex), this.layout.realCount - 1)
    const next = !this.dynamics.inspectOn
    if (next) {
      this.clearPanKeys()
      this.ensureDetailAssembly(this.activeSkinId)
    } else {
      this.detailExplodeTarget = 0
      this.detailIsolatedPart = null
      this.inspectOrbitYawTarget = 0
      this.inspectOrbitPitchTarget = 0
    }
    this.dynamics.setInspect(next)
    const it = this.layout.items[idx]
    if (it) {
      this.callbacks.onSelect(it.summary, next)
    }
    this.wake()
    return next
  }

  private selectGlobalIndex(index: number, inspect: boolean): void {
    const summary = this.rawCases[index]
    if (!summary) return
    this.setSelectedCase(summary.caseId, inspect)
    this.callbacks.onSelect(summary, inspect)
  }

  stepCase(delta: number): void {
    const count = this.rawCases.length
    if (!count || delta === 0) return
    const cur = this.firstShelf * SLOTS_PER_SHELF + Math.max(0, this.dynamics.selectedIndex)
    this.selectGlobalIndex(((cur + delta) % count + count) % count, this.dynamics.inspectOn)
  }

  stepCaseInShelf(delta: number): void {
    if (this.dynamics.inspectOn) return this.stepCase(delta)
    const item = this.layout.items[this.dynamics.selectedIndex]
    if (!item || !delta) return
    const start = (this.firstShelf + item.shelfIndex) * SLOTS_PER_SHELF
    const count = Math.min(this.rawCases.length - start, SLOTS_PER_SHELF)
    const slot = Math.max(0, Math.min(count - 1, item.slotIndex + delta))
    if (slot !== item.slotIndex) this.selectGlobalIndex(start + slot, false)
  }

  stepShelf(delta: number, wrap = true): void {
    const sc = this.shelfNames.length
    if (sc <= 1 || this.layout.realCount === 0 || this.dynamics.inspectOn || delta === 0) return
    const curItem = this.layout.items[this.dynamics.selectedIndex]
    const curShelf = this.firstShelf + (curItem?.shelfIndex ?? 0)
    const nextShelf = wrap
      ? (curShelf + delta + sc) % sc
      : Math.max(0, Math.min(sc - 1, curShelf + delta))
    if (nextShelf === curShelf) return

    const slot = this.shelfLastSlot.get(nextShelf) ?? curItem?.slotIndex ?? 0
    this.selectGlobalIndex(Math.min(this.rawCases.length - 1, nextShelf * SLOTS_PER_SHELF + slot), false)
  }

  randomPick(): void {
    const count = this.rawCases.length
    if (count <= 1) return
    const cur = this.firstShelf * SLOTS_PER_SHELF + Math.max(0, this.dynamics.selectedIndex)
    const pick = Math.floor(Math.random() * (count - 1))
    this.selectGlobalIndex(pick >= cur ? pick + 1 : pick, false)
  }

  setCameraPreset(preset: CameraPreset): void {
    if (preset === 'room') {
      const c = this.currentStyle.camera
      this.dynamics.resetPan(false)
      this.dynamics.setCustomCamera(c.yaw, c.pitch, c.distance, c.fov)
    } else {
      this.dynamics.setCameraPreset(preset)
    }
    this.wake()
  }

  zoomBy(delta: number, immediateEmit = false): void {
    if (this.dynamics.inspectOn && !this.previewMode) return
    this.dynamics.zoomBy(delta)
    this.emitCameraChange(immediateEmit)
    this.wake()
  }

  panByScreen(dRight: number, dUp: number): void {
    if (this.previewMode || this.dynamics.inspectOn) return
    this.dynamics.panByScreen(dRight, dUp)
    this.wake()
  }

  setPanKey(key: 'w' | 'a' | 's' | 'd', pressed: boolean): void {
    if (!pressed) {
      this.pressedPanKeys.delete(key)
      return
    }
    if (this.previewMode || this.dynamics.inspectOn || this.paused) return
    this.pressedPanKeys.add(key)
    this.wake()
  }

  clearPanKeys(): void {
    this.pressedPanKeys.clear()
  }

  resetPan(): void {
    this.dynamics.resetPan(false)
    this.wake()
  }

  private updateCamera(): void {
    const yaw = this.dynamics.camYaw.value
    const pitch = this.dynamics.camPitch.value
    const aspect = Math.max(0.4, this.viewW / Math.max(1, this.viewH))
    const narrowScale = aspect < 1.05 ? 1.05 / Math.max(0.55, aspect) : 1.0
    const spread = this.previewMode && this.detailIsolatedPart === null
      ? THREE.MathUtils.smoothstep(this.detailExplodeVal, 0.08, 0.56) : 0
    const dist = this.dynamics.camDist.value * narrowScale *
      (1 + spread * THREE.MathUtils.clamp((1.42 - aspect) * 0.48, 0.06, 0.32))
    const fov = this.dynamics.camFov.value
    // Use the default solo viewing distance for the studio fit. Zooming
    // afterwards should move the camera without resizing the part to match.
    if (this.previewMode && this.detailIsolatedPart !== null) {
      this.previewWorldPerPixel = 2 * 18.2 * narrowScale * Math.tan(THREE.MathUtils.degToRad(fov / 2)) / this.viewH
    }
    const shiftX = this.previewMode ? 0 : this.currentStyle.camera.targetShiftX
    const targetY = this.previewMode ? 2.1 : this.currentStyle.camera.targetY

    this.camTarget.set(
      this.dynamics.focusX.value + Math.cos(yaw) * shiftX + this.dynamics.panX.value,
      targetY + this.dynamics.panY.value,
      this.dynamics.focusZ.value - Math.sin(yaw) * shiftX + this.dynamics.panZ.value + spread * 1.85
    )
    const cosP = Math.cos(pitch)
    this.camera.fov = fov
    this.camera.aspect = aspect
    this.camera.position.set(
      this.camTarget.x + Math.sin(yaw) * cosP * dist,
      this.camTarget.y + Math.sin(pitch) * dist,
      this.camTarget.z + Math.cos(yaw) * cosP * dist
    )
    this.camera.lookAt(this.camTarget)
    this.camera.updateProjectionMatrix()
    this.camera.updateMatrixWorld()

    const focusDist = this.camera.position.distanceTo(this.camTarget)
    const fogNear = Math.max(12.0, focusDist + 3.0)
    const fogFar = fogNear + Math.max(12.0, 0.72 / Math.max(0.008, this.currentStyle.optics.fogDensity))
    if (this.scene.fog instanceof THREE.Fog) {
      this.scene.fog.near = fogNear
      this.scene.fog.far = fogFar
    }
    this.floorMat.uniforms.uFogNear.value = fogNear
    this.floorMat.uniforms.uFogFar.value = fogFar
    this.gtaoPass.uniforms.uSweepRange.value.set(fogNear, fogFar)
    this.coverMat.uniforms.uFogNear.value = fogNear
    this.coverMat.uniforms.uFogFar.value = fogFar
  }

  private sortDrawOrderIfNeeded(yaw: number): boolean {
    const n = this.layout.items.length
    if (n <= 1) return false
    if (!this.needsDepthSort && Number.isFinite(this.lastSortYaw) && Math.abs(yaw - this.lastSortYaw) <= 0.1) {
      return false
    }
    this.needsDepthSort = false
    this.lastSortYaw = yaw
    const fwdX = -Math.sin(yaw)
    const fwdZ = -Math.cos(yaw)
    for (let i = 0; i < n; i++) {
      const it = this.layout.items[i]
      this.drawOrder[i] = i
      this.depthScores[i] = it.x * fwdX + it.z * fwdZ
    }
    const scores = this.depthScores
    this.drawOrder.sort((a, b) => scores[b] - scores[a])
    return true
  }

  private paintInspectCover(
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
    targetUrl: string,
    token: number
  ): void {
    if (this.disposed || token !== this.inspectCoverToken || srcW <= 0 || srcH <= 0) return
    const minSide = Math.min(srcW, srcH)
    const srcX = (srcW - minSide) * 0.5
    const srcY = (srcH - minSide) * 0.5
    this.inspectCoverCtx.clearRect(0, 0, INSPECT_COVER_PX, INSPECT_COVER_PX)
    this.inspectCoverCtx.drawImage(
      source,
      srcX,
      srcY,
      minSide,
      minSide,
      0,
      0,
      INSPECT_COVER_PX,
      INSPECT_COVER_PX
    )
    this.inspectCoverTex.needsUpdate = true
    this.detailCoverCtx.clearRect(0, 0, INSPECT_COVER_PX, INSPECT_COVER_PX)
    this.detailCoverCtx.drawImage(
      source,
      srcX,
      srcY,
      minSide,
      minSide,
      0,
      0,
      INSPECT_COVER_PX,
      INSPECT_COVER_PX
    )
    this.detailCoverTex.needsUpdate = true
    this.detailAtlasDirty = false
    this.inspectCoverLoadedUrl = targetUrl
    this.coverMat.uniforms.uInspectCoverReady.value = 1.0
    this.wake()
  }

  private syncDetailCoverTexture(tileIdx: number): void {
    const useHiRes = !this.previewMode && this.inspectCoverLoadedUrl !== '' && this.inspectCoverLoadedUrl === this.inspectCoverActiveUrl
    if (useHiRes) return
    if (this.detailAtlasDirty || tileIdx !== this.lastDetailTileIdx) {
      this.atlas.copyTileToCanvas(tileIdx, this.detailCoverCtx, INSPECT_COVER_PX)
      this.detailCoverTex.needsUpdate = true
      this.detailAtlasDirty = false
      this.lastDetailTileIdx = tileIdx
    }
  }

  private async loadInspectCover(url: string, token: number): Promise<void> {
    if (this.disposed || token !== this.inspectCoverToken) return
    if (typeof fetch === 'function' && typeof createImageBitmap === 'function' && !/^data:image\/svg/i.test(url)) {
      try {
        const res = await fetch(url)
        if (!res.ok || this.disposed || token !== this.inspectCoverToken) return
        const blob = await res.blob()
        if (this.disposed || token !== this.inspectCoverToken) return
        const bitmap = await createImageBitmap(blob)
        try {
          if (!this.disposed && token === this.inspectCoverToken && bitmap.width > 0) {
            this.paintInspectCover(bitmap, bitmap.width, bitmap.height, url, token)
          }
        } finally {
          bitmap.close()
        }
        return
      } catch {
        // Fallback to HTMLImageElement if fetch/createImageBitmap rejects a scheme or format
      }
    }
    if (this.disposed || token !== this.inspectCoverToken) return
    await new Promise<void>((resolve) => {
      const img = new Image()
      if (!/^(blob:|data:)/i.test(url)) {
        img.crossOrigin = 'anonymous'
      }
      img.decoding = 'async'
      img.onload = () => {
        if (!this.disposed && token === this.inspectCoverToken && img.naturalWidth > 0) {
          this.paintInspectCover(img, img.naturalWidth, img.naturalHeight, url, token)
        }
        resolve()
      }
      img.onerror = () => resolve()
      img.src = url
    })
  }

  private syncInspectHiResCover(): void {
    const isInspecting = !this.previewMode && (this.dynamics.inspectOn || this.dynamics.inspect.value > 0.02)
    const sel = !this.previewMode ? this.layout.items[this.dynamics.selectedIndex] : undefined
    const targetUrl =
      sel && !sel.isEmptyFiller && sel.summary.online && sel.summary.coverUrl
        ? resolveInspectCoverUrl(sel.summary.coverUrl)
        : ''

    if (!targetUrl) {
      if (this.inspectSettleTimer !== null) {
        window.clearTimeout(this.inspectSettleTimer)
        this.inspectSettleTimer = null
      }
      if (this.inspectCoverActiveUrl !== '') {
        this.inspectCoverToken++
        this.inspectCoverActiveUrl = ''
        this.inspectCoverLoadedUrl = ''
        this.detailAtlasDirty = true
        this.coverMat.uniforms.uInspectCoverReady.value = 0.0
      }
      return
    }

    if (this.inspectCoverLoadedUrl === targetUrl) {
      if (this.inspectSettleTimer !== null) {
        window.clearTimeout(this.inspectSettleTimer)
        this.inspectSettleTimer = null
      }
      this.inspectCoverActiveUrl = targetUrl
      this.coverMat.uniforms.uInspectCoverReady.value = 1.0
      return
    }

    if (targetUrl === this.inspectCoverActiveUrl && this.inspectSettleTimer === null) return

    if (!isInspecting) {
      if (targetUrl !== this.inspectCoverActiveUrl) {
        this.inspectCoverActiveUrl = targetUrl
        this.inspectCoverToken++
        this.coverMat.uniforms.uInspectCoverReady.value = 0.0
        if (this.inspectSettleTimer !== null) {
          window.clearTimeout(this.inspectSettleTimer)
        }
        const token = this.inspectCoverToken
        this.inspectSettleTimer = window.setTimeout(() => {
          this.inspectSettleTimer = null
          if (!this.disposed && token === this.inspectCoverToken) {
            void this.loadInspectCover(targetUrl, token)
          }
        }, 90)
      }
      return
    }

    if (this.inspectSettleTimer !== null) {
      window.clearTimeout(this.inspectSettleTimer)
      this.inspectSettleTimer = null
    }
    this.inspectCoverActiveUrl = targetUrl
    const token = ++this.inspectCoverToken
    this.coverMat.uniforms.uInspectCoverReady.value = 0.0
    void this.loadInspectCover(targetUrl, token)
  }

  private emitCallouts(selected: CalloutScreenPoint, hovered: CalloutScreenPoint): void {
    if (this.previewMode) return
    const sig = (pt: CalloutScreenPoint): string =>
      pt.visible
        ? `1|${(Math.round(pt.x * 2) / 2).toFixed(1)}|${(Math.round(pt.y * 2) / 2).toFixed(1)}|${pt.archiveNo}|${pt.title}`
        : '0'
    const selSig = sig(selected)
    const hovSig = sig(hovered)
    if (selSig === this.lastEmittedSelCalloutSig && hovSig === this.lastEmittedHovCalloutSig) {
      return
    }
    this.lastEmittedSelCalloutSig = selSig
    this.lastEmittedHovCalloutSig = hovSig
    this.callbacks.onCallout(selected, hovered)
  }

  private syncGpuBuffers(dtSec = 1 / 60, settled = false): void {
    this.updateCamera()
    this.syncInspectHiResCover()
    const n = this.layout.items.length
    if (
      n === 0 ||
      !this.coverMesh ||
      !this.attrCoverState ||
      !this.attrClear ||
      !this.attrTileUv ||
      !this.sharedInstanceMatrix
    ) {
      return
    }

    const didSort = this.sortDrawOrderIfNeeded(this.dynamics.camYaw.value)
    const insp = this.dynamics.inspect.value
    const lowerShelf = this.previewMode ? 0 : THREE.MathUtils.smoothstep(insp, 1.1, 1.96)
    const coverStateArr = this.attrCoverState.array as Float32Array
    const clearArr = this.attrClear.array as Float32Array
    const tileUvArr = this.attrTileUv.array as Float32Array
    const sharedMatArr = this.sharedInstanceMatrix.array as Float32Array

    this.gtaoPass.uniforms.uInvProjection.value.copy(this.camera.projectionMatrixInverse)
    this.gtaoPass.uniforms.uProjScale.value = this.renderH * 0.5 * this.camera.projectionMatrix.elements[5]

    this.dofPass.uniforms.uFocalRange.value = this.currentStyle.optics.dofFocalRange
    this.dofPass.uniforms.uDofAperture.value =
      !this.previewMode && this.currentStyle.optics.enableDof
        ? this.currentStyle.optics.dofAperture
        : 0.0

    const selItem = this.layout.items[this.dynamics.selectedIndex]
    if (this.layout.realCount > 0 && !this.previewMode) {
      const lx = this.dynamics.focusX.value
      const lz = this.dynamics.focusZ.value
      if (
        Number.isNaN(this.lastLightOriginX) ||
        Math.hypot(lx - this.lastLightOriginX, lz - this.lastLightOriginZ) > 0.002
      ) {
        this.updatePbrLights(lx, lz)
      }
    }
    if (selItem) {
      const fx = this.previewMode ? selItem.x : this.dynamics.focusX.value
      const fz = this.previewMode
        ? selItem.z + this.dynamics.zOffset[selItem.index]
        : this.dynamics.focusZ.value
      this.tmpSelCenter.set(fx, this.dynamics.lift[selItem.index] + 1.65, fz)
      // Depth texture is axial view-space Z, not radial distance to the camera.
      const targetFocusDist = -this.tmpSelCenter.applyMatrix4(this.camera.matrixWorldInverse).z
        + this.currentStyle.optics.dofFocusOffset
      if (Number.isNaN(this.smoothFocusDist) || this.previewMode || settled) {
        this.smoothFocusDist = targetFocusDist
      } else {
        const alpha = 1 - Math.exp(-22 * Math.min(Math.max(dtSec, 0.001), 0.1))
        this.smoothFocusDist += (targetFocusDist - this.smoothFocusDist) * alpha
      }
      this.dofPass.uniforms.uFocusDist.value = this.smoothFocusDist
    }

    const camLookQuat = this.camera.quaternion
    const entry = getCaseManifestEntry(this.activeSkinId)
    let selectedCallout: CalloutScreenPoint = { visible: false, x: 0, y: 0, archiveNo: '', title: '' }
    let hoveredCallout: CalloutScreenPoint = { visible: false, x: 0, y: 0, archiveNo: '', title: '' }
    let inspectMaskActive = false
    let detailShownThisFrame = false

    for (let drawSlot = 0; drawSlot < n; drawSlot++) {
      const i = this.drawOrder[drawSlot]
      const it = this.layout.items[i]
      const isSel = i === this.dynamics.selectedIndex
      const isHov = i === this.dynamics.hoveredIndex

      if (didSort) {
        const [u0, v0, uw, vh] = this.atlas.tileUv(it.atlasTile)
        const u4 = drawSlot * 4
        tileUvArr[u4] = u0
        tileUvArr[u4 + 1] = v0
        tileUvArr[u4 + 2] = uw
        tileUvArr[u4 + 3] = vh
      }

      clearArr[drawSlot] = this.dynamics.clear[i]
      const s4 = drawSlot * 4
      coverStateArr[s4] = isSel ? 1 : 0
      coverStateArr[s4 + 1] = isHov ? 1 : 0
      coverStateArr[s4 + 2] = this.dynamics.lift[i]
      coverStateArr[s4 + 3] = it.isEmptyFiller ? 1 : 0

      const baseZ = it.z + this.dynamics.zOffset[i]
      const liftY = this.previewMode ? this.dynamics.lift[i] * 0.42 : this.dynamics.lift[i]
      let smoothTurn = 0
      let frame: ReturnType<typeof inspectFrame> | undefined

      if (!this.previewMode && isSel && insp > 0.005) {
        const liftT = Math.min(1, insp)
        const turnT = THREE.MathUtils.clamp(insp - 1, 0, 1)
        const smoothLift = liftT * liftT * (3 - 2 * liftT)
        smoothTurn = turnT * turnT * (3 - 2 * turnT)

        this.tmpBasePos.set(it.x, liftY + smoothLift * 1.4, baseZ)
        this.tmpForward.copy(this.camera.position).sub(this.camTarget).normalize()
        this.tmpCamRight.set(1, 0, 0).applyQuaternion(camLookQuat)
        this.tmpCamUp.set(0, 1, 0).applyQuaternion(camLookQuat)
        const avoidRightPx = this.callbacks.onInspectAvoidWidth ?? 0
        const maxRightPx = Math.max(320, this.viewW - avoidRightPx)
        let shiftPx = avoidRightPx > 0 ? -avoidRightPx * 0.5 : 0
        if (this.avoidRect.open && this.viewW > 320) {
          const termL = this.avoidRect.x
          const termR = Math.min(maxRightPx, this.avoidRect.x + this.avoidRect.w)
          const leftClear = Math.max(0, termL)
          const rightClear = Math.max(0, maxRightPx - termR)
          if (termR > 0 && termL < maxRightPx) {
            const targetCenterPx =
              rightClear >= leftClear
                ? (termR + maxRightPx) * 0.5
                : leftClear * 0.5
            shiftPx = Math.max(
              -this.viewW * 0.34,
              Math.min(this.viewW * 0.34, targetCenterPx - this.viewW * 0.5)
            )
          }
        }
        const soloActive =
          this.detailIsolatedPart !== null &&
          isHighDetailSkin(this.activeSkinId) &&
          this.detailAssembly !== null &&
          this.detailAssemblySkin === this.activeSkinId
        const expFactor = isHighDetailSkin(this.activeSkinId) && !soloActive ? this.detailExplodeVal : 0
        frame = inspectFrame(this.viewW, this.viewH, this.camera.position.distanceTo(this.camTarget),
          this.camera.fov, entry.size, expFactor, soloActive, shiftPx, this.inspectOrbitPitch, this.inspectOrbitYaw, this.specHeight)
        const sc = soloActive ? 1 : THREE.MathUtils.lerp(1, frame.scale, smoothTurn)
        this.tmpFrontWorld
          .copy(this.camTarget)
          .addScaledVector(this.tmpForward, frame.offset)
          .addScaledVector(this.tmpCamRight, frame.centerX)
          .addScaledVector(this.tmpCamUp, frame.centerY - (soloActive ? 0 : entry.size.h * 0.5 * sc))

        this.tmpPos.lerpVectors(this.tmpBasePos, this.tmpFrontWorld, smoothTurn)
        this.tmpQuat.identity().slerp(camLookQuat, smoothTurn)
        this.tmpScale.set(sc, sc, sc)
      } else {
        this.tmpPos.set(it.x, liftY - lowerShelf * (entry.size.h + 2.5), baseZ)
        this.tmpQuat.identity()
        this.tmpScale.set(1, 1, 1)
      }

      const wantsDetail =
        isHighDetailSkin(this.activeSkinId) &&
        ((this.previewMode && i === 0) || (!this.previewMode && isSel && insp > 0.005))

      if (wantsDetail) {
        this.ensureDetailAssembly(this.activeSkinId)
      }

      if (smoothTurn > 0 && !(wantsDetail && this.detailAssembly && this.detailAssemblySkin === this.activeSkinId)) {
        this.hero.rotate(this.tmpPos, this.tmpQuat, entry.size.h * this.tmpScale.y,
          this.inspectOrbitPitch * smoothTurn, this.inspectOrbitYaw * smoothTurn)
      }
      this.tmpInspectMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale)

      if (wantsDetail && this.detailAssembly && this.detailAssemblySkin === this.activeSkinId) {
        this.syncDetailCoverTexture(it.atlasTile)
        const soloActive = this.detailIsolatedPart !== null
        const lockCloseup = this.detailIsolatedPart === 8
        this.detailAssembly.root.visible = !lockCloseup
        if (this.detailFastener) this.detailFastener.root.visible = lockCloseup
        let soloScale = 1.0
        let cutawayRotX = 0
        let cutawayRotY = 0

        if (lockCloseup) {
          if (!this.detailFastener) {
            this.detailFastener = createFastenerDetail()
            this.detailMeshHost.add(this.detailFastener.root)
          }
          this.detailGuides?.update(this.detailAssembly.list, 0)
          if (this.previewMode) {
            this.tmpSoloSize.set(3.55, 2.38, 0)
            this.detailFastener.root.rotation.set(-0.32, -1.02, 0, 'YXZ')
          } else {
            cutawayRotX = -0.33
            cutawayRotY = -0.99
            if (frame) soloScale = 0.91 * frame.worldPerPx * Math.min(frame.safeH / 2.38, frame.safeW / 3.55)
          }
        } else if (soloActive) {
          const soloIdx = this.detailIsolatedPart!
          for (let li = 0; li < this.detailAssembly.list.length; li++) {
            this.detailAssembly.list[li].visible = li === soloIdx
          }
          applyPocketDisassembly(
            this.detailAssembly,
            0,
            this.previewMode ? 'single' : 'inspect'
          )
          this.detailGuides?.update(this.detailAssembly.list, 0)
          const g = this.detailAssembly.list[soloIdx]
          this.tmpSoloBounds.makeEmpty()
          if (g) {
            for (const child of g.children) {
              if (child instanceof THREE.Mesh) {
                if (!child.geometry.boundingBox) child.geometry.computeBoundingBox()
                if (child.geometry.boundingBox) this.tmpSoloBounds.union(child.geometry.boundingBox)
              }
            }
          }
          if (g && !this.tmpSoloBounds.isEmpty()) {
            this.tmpSoloBounds.getCenter(this.tmpSoloCenter)
            this.tmpSoloBounds.getSize(this.tmpSoloSize)
            this.detailAssembly.root.position.set(
              -this.tmpSoloCenter.x,
              -this.tmpSoloCenter.y,
              -this.tmpSoloCenter.z * g.scale.z
            )
            if (frame) {
              soloScale = 0.89 * frame.worldPerPx * Math.min(
                frame.safeH / Math.max(0.9, this.tmpSoloSize.y),
                frame.safeW / Math.max(1.3, this.tmpSoloSize.x)
              )
            }
          } else {
            this.detailAssembly.root.position.set(0, this.detailBaseH * 0.5, 0)
          }
          cutawayRotX = 0.14
          cutawayRotY = -0.34
        } else {
          for (let li = 0; li < this.detailAssembly.list.length; li++) {
            this.detailAssembly.list[li].visible = true
          }
          this.detailAssembly.root.position.set(0, this.detailBaseH * 0.5, 0)
          const { state } = applyPocketDisassembly(
            this.detailAssembly,
            this.detailExplodeVal,
            this.previewMode ? 'single' : 'inspect'
          )
          // Subtle non-destructive CAD hover micro-lift along the part's outward axis
          if (this.detailExplodeVal > 0.12) {
            for (let li = 0; li < Math.min(9, this.detailAssembly.list.length); li++) {
              const lift = this.detailPartHoverLift[li]
              if (lift <= 0.002) continue
              const g = this.detailAssembly.list[li]
              const amt = 0.16 * lift
              if (li === 1) g.position.y += amt
              else if (li === 5) g.position.y -= amt
              else if (li === 0 || li === 2 || li === 3) g.position.z -= amt
              else g.position.z += amt
            }
          }
          this.detailGuides?.update(
            this.detailAssembly.list,
            state.guideOpacity * (this.previewMode ? 0.72 : 0.78)
          )
          cutawayRotX = state.cutawayRotX
          cutawayRotY = state.cutawayRotY * (this.previewMode ? 1 : 1.48)
        }

        if (this.previewMode && soloActive) {
          const top = 88
          const bottom = this.specHeight + (this.viewW <= 920 ? 82 : 54)
          const pixel = this.previewWorldPerPixel
          this.tmpPos.y = this.camTarget.y + (bottom - top) * 0.5 * pixel
          soloScale = 0.83 * pixel * Math.min(
            Math.max(120, this.viewH - bottom - top) / Math.max(0.9, this.tmpSoloSize.y),
            Math.max(120, this.viewW - 48) / Math.max(1.3, this.tmpSoloSize.x)
          )
        }
        const isDarkCase = resolveBaseSkin(this.activeSkinId) === 'blackout'
        // These lights move with the inspection rig. Compensate for distance
        // falloff on close-ups so the graphite ribs still read on a large screen.
        const darkShell = isDarkCase && (this.detailIsolatedPart === 0 || this.detailIsolatedPart === 1 ||
          this.detailIsolatedPart === 3 || this.detailIsolatedPart === 6)
        const soloLight = lockCloseup ? 2.3 : this.detailIsolatedPart === 3 ? 3.1 : darkShell ? 6.2 : isDarkCase ? 3.0 : 2.1
        if (darkShell) {
          this.detailRimPoint.position.set(-1.7, 0.82, 3.8)
          if (this.detailIsolatedPart === 6) this.detailWashPoint.position.set(-1.4, -2.2, 3.1)
          else this.detailWashPoint.position.set(1.7, -0.42, 3.6)
        } else {
          this.detailRimPoint.position.set(4.2, 2.2, 2.6)
          this.detailWashPoint.position.set(-2.8, 2.4, 2.2)
        }
        this.detailRimPoint.distance = this.detailWashPoint.distance = 14 * soloScale
        this.detailRimPoint.color.setHex(soloActive ? 0xfff0d9 : 0xc4dbff)
        const lightPresence = (this.previewMode ? 0.92 : smoothTurn) * (soloActive
          ? soloLight * Math.pow(soloScale, this.detailRimPoint.decay)
          : 0.25 + 0.75 * this.detailExplodeVal)
        this.detailRimPoint.intensity = (isDarkCase ? 3.4 : 1.5) * lightPresence
        this.detailWashPoint.intensity = (isDarkCase ? 1.9 : 0.9) * lightPresence

        this.detailParent.position.copy(this.tmpPos)
        if (!this.previewMode) {
          this.detailParent.quaternion.copy(this.tmpQuat)
          this.hero.rotate(this.detailParent.position, this.detailParent.quaternion,
            soloActive ? 0 : this.detailBaseH * this.tmpScale.y,
            (this.inspectOrbitPitch + cutawayRotX) * smoothTurn,
            (this.inspectOrbitYaw + cutawayRotY) * smoothTurn)
        } else {
          this.detailParent.quaternion.copy(this.tmpQuat)
        }
        this.detailParent.scale.copy(this.tmpScale).multiplyScalar(soloScale)
        this.detailMeshHost.visible = true
        this.detailParent.updateMatrixWorld(true)
        this.tmpInspectMat.compose(
          this.detailParent.position,
          this.detailParent.quaternion,
          this.detailParent.scale
        )
        detailShownThisFrame = true

        // Non-destructive CAD orange bracket & floating callout for hovered exploded part
        const activeHoverPart =
          this.detailHoveredPart >= 0 ? this.detailHoveredPart : this.detailRailHoveredPart
        const canHighlightPart =
          activeHoverPart >= 0 &&
          activeHoverPart < this.detailAssembly.list.length &&
          this.detailExplodeVal > 0.12 && !soloActive
        if (canHighlightPart) {
          const targetGroup = this.detailAssembly.list[activeHoverPart]
          if (targetGroup && targetGroup.visible) {
            this.tmpPartBox.setFromObject(targetGroup)
            if (!this.tmpPartBox.isEmpty()) {
              this.tmpPartBox.getCenter(this.tmpPartCenter)
              this.tmpPartBox.getSize(this.tmpPartSize)
              this.detailHighlightLines.position.copy(this.tmpPartCenter)
              this.detailHighlightLines.scale.set(
                Math.max(0.18, this.tmpPartSize.x + 0.08),
                Math.max(0.18, this.tmpPartSize.y + 0.08),
                Math.max(0.08, this.tmpPartSize.z + 0.08)
              )
              this.detailHighlightMat.opacity = 0.62
              this.detailHighlightLines.visible = true

              if (this.detailHoveredPart >= 0) {
                this.tmpPartAnchor.set(
                  this.tmpPartBox.max.x,
                  this.tmpPartBox.max.y,
                  this.tmpPartCenter.z
                )
                this.tmpPartAnchor.project(this.camera)
                const sx = Math.max(96, Math.min(this.viewW - 140, (this.tmpPartAnchor.x * 0.5 + 0.5) * this.viewW))
                const sy = Math.max(48, Math.min(this.viewH - 110, (-this.tmpPartAnchor.y * 0.5 + 0.5) * this.viewH))
                this.emitDetailPartCallout({
                  visible: this.tmpPartAnchor.z < 1,
                  partIndex: this.detailHoveredPart,
                  x: sx,
                  y: sy
                })
              } else {
                this.emitDetailPartCallout(null)
              }
            } else {
              this.detailHighlightLines.visible = false
              this.emitDetailPartCallout(null)
            }
          } else {
            this.detailHighlightLines.visible = false
            this.emitDetailPartCallout(null)
          }
        } else {
          this.detailHighlightLines.visible = false
          this.emitDetailPartCallout(null)
        }

        // Hide both the contact patch and instanced shell while the CAD model is visible.
        this.tmpPos.set(it.x, 999.0, baseZ)
        this.tmpScale.set(0, 0, 0)
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale)
        this.tmpMat.toArray(sharedMatArr, drawSlot * 16)
      } else if (
        this.previewMode &&
        i !== 0 &&
        (this.detailIsolatedPart !== null || this.detailExplodeVal > 0.02) &&
        isHighDetailSkin(this.activeSkinId) &&
        this.detailAssembly !== null &&
        this.detailAssemblySkin === this.activeSkinId
      ) {
        this.tmpPos.set(it.x, 999.0, baseZ)
        this.tmpScale.set(0, 0, 0)
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale)
        this.tmpMat.toArray(sharedMatArr, drawSlot * 16)
      } else {
        this.tmpMat.copy(this.tmpInspectMat)
        this.tmpMat.toArray(sharedMatArr, drawSlot * 16)
      }

      if (!this.previewMode && isSel && insp > 0.005) {
        // tmpInspectMat is overwritten by every subsequent draw slot.
        this.hero.record(this.tmpInspectMat, entry.size)
        const exp =
          isHighDetailSkin(this.activeSkinId) && this.detailAssembly ? this.detailExplodeVal : 0
        const hx = entry.size.w * 0.52 + exp * 0.45
        const y0 = -0.08 - exp * 1.8
        const y1 = entry.size.h + 0.35 + exp * 1.8
        const hz = entry.size.d * 0.65 + exp * 6.2
        let minU = Infinity
        let maxU = -Infinity
        let minV = Infinity
        let maxV = -Infinity
        let maxViewZ = 0

        for (const cx of [-hx, hx]) {
          for (const cy of [y0, y1]) {
            for (const cz of [-hz, hz]) {
              this.tmpInspectCorner.set(cx, cy, cz).applyMatrix4(this.tmpInspectMat)
              this.tmpInspectView.copy(this.tmpInspectCorner).applyMatrix4(this.camera.matrixWorldInverse)
              maxViewZ = Math.max(maxViewZ, -this.tmpInspectView.z)
              this.tmpInspectCorner.project(this.camera)
              const u = this.tmpInspectCorner.x * 0.5 + 0.5
              const v = this.tmpInspectCorner.y * 0.5 + 0.5
              if (u < minU) minU = u
              if (u > maxU) maxU = u
              if (v < minV) minV = v
              if (v > maxV) maxV = v
            }
          }
        }

        const padU = 4 / Math.max(1, this.viewW)
        const padV = 4 / Math.max(1, this.viewH)
        this.dofPass.uniforms.uInspectDepth.value = maxViewZ + 0.35
        this.dofPass.uniforms.uInspectUvRect.value.set(minU - padU, minV - padV, maxU + padU, maxV + padV)
        inspectMaskActive = true
      }

      if (!this.previewMode && !it.isEmptyFiller && (isSel || isHov)) {
        this.tmpCorner.set(entry.cover.x1, entry.cover.y1, entry.cover.z + 0.02).applyMatrix4(this.tmpInspectMat).project(this.camera)
        const sx = (this.tmpCorner.x * 0.5 + 0.5) * this.viewW
        const sy = (-this.tmpCorner.y * 0.5 + 0.5) * this.viewH
        const vis = !this.dynamics.inspectOn && this.tmpCorner.z < 1 && sx > 30 && sx < this.viewW - 40 && sy > 24 && sy < this.viewH - 24
        const pt: CalloutScreenPoint = {
          visible: vis,
          x: sx,
          y: sy,
          archiveNo: it.summary.archiveNo,
          title: it.summary.title
        }
        if (isSel) selectedCallout = pt
        else hoveredCallout = pt
      }
    }

    if (this.lightGizmoGroup) {
      this.lightGizmoGroup.visible = !detailShownThisFrame ||
        (this.detailIsolatedPart === null && this.detailExplodeVal < 0.02)
    }
    if (!detailShownThisFrame) {
      this.detailMeshHost.visible = false
      this.detailRimPoint.intensity = 0
      this.detailWashPoint.intensity = 0
      this.detailHighlightLines.visible = false
      this.detailHoveredPart = -1
      this.emitDetailPartCallout(null)
    }

    if (!inspectMaskActive) {
      this.dofPass.uniforms.uInspectDepth.value = -1.0
    }

    this.emitCallouts(selectedCallout, hoveredCallout)

    this.sharedInstanceMatrix.needsUpdate = true
    if (didSort) this.attrTileUv.needsUpdate = true
    this.attrCoverState.needsUpdate = true
    this.attrClear.needsUpdate = true
  }

  getTelemetry(): Stage3DPerfTelemetry {
    const count = this.frameDeltaCount
    let avgMs = 0
    let p95Ms = 0
    if (count > 0) {
      const sorted: number[] = []
      let sum = 0
      for (let i = 0; i < count; i++) {
        const v = this.frameDeltaRing[i]
        sum += v
        sorted.push(v)
      }
      sorted.sort((a, b) => a - b)
      avgMs = sum / count
      p95Ms = sorted[Math.min(count - 1, Math.floor(count * 0.95))]
    }
    const fps = avgMs > 0.1 ? Math.round(1000 / avgMs) : 0
    return {
      gpuRenderer: this.gpuShortRenderer,
      gpuFullRenderer: this.gpuFullRenderer,
      gpuVendor: this.gpuVendor,
      isIntegratedWarning: this.isIntegratedWarning,
      quality: this.activeQuality,
      fps,
      frameMs: Math.round(avgMs * 10) / 10,
      p95Ms: Math.round(p95Ms * 10) / 10,
      backingWidth: this.renderW,
      backingHeight: this.renderH,
      dpr: Math.round(this.activeDpr * 100) / 100,
      msaaSamples: this.activeMsaaSamples,
      shadowSize: this.activeShadowSize,
      dofTaps: Number(this.dofPass.uniforms.uDofTaps.value) || 16,
      gtaoEnabled: Number(this.gtaoPass.uniforms.uGtaoEnabled.value) > 0.5,
      drawCalls: this.lastSceneDrawCalls,
      triangles: this.lastSceneTriangles,
      activeInstances: this.layout.items.length,
      idle: this.isStageIdle
    }
  }

  private emitTelemetry(force = false): void {
    if (!this.callbacks.onTelemetry) return
    const now = performance.now()
    if (!force && now - this.lastTelemetryEmitMs < 250) return
    this.lastTelemetryEmitMs = now
    this.callbacks.onTelemetry(this.getTelemetry())
  }

  wake(): void {
    if (this.disposed || this.paused || this.contextLost) return
    this.isStageIdle = false
    this.dynamics.wake()
    if (this.rafId === 0) {
      this.lastTickMs = performance.now()
      this.rafId = requestAnimationFrame(this.tick)
    }
  }

  private readonly tick = (nowMs: number): void => {
    if (this.disposed || this.paused || this.contextLost) return
    this.rafId = 0

    const dtMs = nowMs - this.lastTickMs
    this.lastTickMs = nowMs

    const panningActive = !this.previewMode && !this.dynamics.inspectOn && this.pressedPanKeys.size > 0
    if (panningActive) {
      let moveRight = (this.pressedPanKeys.has('d') ? 1 : 0) - (this.pressedPanKeys.has('a') ? 1 : 0)
      let moveUp = (this.pressedPanKeys.has('w') ? 1 : 0) - (this.pressedPanKeys.has('s') ? 1 : 0)
      if (moveRight !== 0 && moveUp !== 0) {
        moveRight *= Math.SQRT1_2
        moveUp *= Math.SQRT1_2
      }
      if (moveRight !== 0 || moveUp !== 0) {
        const dtPan = Math.min(Math.max(dtMs * 0.001, 0.004), 0.04)
        const speed = Math.max(5.0, this.dynamics.camDist.value * 0.28)
        this.dynamics.panByScreen(moveRight * speed * dtPan, moveUp * speed * dtPan)
      }
    }

    const dtSec = dtMs * 0.001
    const sel = this.layout.items[this.dynamics.selectedIndex]
    const hasMotion = this.dynamics.step(
      dtSec,
      this.shelfArr,
      this.slotArr,
      sel ? sel.shelfIndex : 0,
      sel ? sel.zSlot : 0
    )

    const expAlpha = 1 - Math.exp(-12 * Math.min(Math.max(dtSec, 0.001), 0.1))
    const dExp = this.detailExplodeTarget - this.detailExplodeVal
    const dYaw = this.inspectOrbitYawTarget - this.inspectOrbitYaw
    const dPitch = this.inspectOrbitPitchTarget - this.inspectOrbitPitch
    let detailMotion = false
    if (Math.abs(dExp) > 0.0008) {
      this.detailExplodeVal += dExp * expAlpha
      detailMotion = true
    } else {
      this.detailExplodeVal = this.detailExplodeTarget
    }
    if (Math.abs(dYaw) > 0.0008) {
      this.inspectOrbitYaw += dYaw * expAlpha
      detailMotion = true
    } else {
      this.inspectOrbitYaw = this.inspectOrbitYawTarget
    }
    if (Math.abs(dPitch) > 0.0008) {
      this.inspectOrbitPitch += dPitch * expAlpha
      detailMotion = true
    } else {
      this.inspectOrbitPitch = this.inspectOrbitPitchTarget
    }
    const activeHoverPart =
      this.detailHoveredPart >= 0 ? this.detailHoveredPart : this.detailRailHoveredPart
    const hoverAlpha = 1 - Math.exp(-16 * Math.min(Math.max(dtSec, 0.001), 0.1))
    for (let li = 0; li < 9; li++) {
      const target = li === activeHoverPart ? 1 : 0
      const diff = target - this.detailPartHoverLift[li]
      if (Math.abs(diff) > 0.002) {
        this.detailPartHoverLift[li] += diff * hoverAlpha
        detailMotion = true
      } else {
        this.detailPartHoverLift[li] = target
      }
    }
    const anyMotion = hasMotion || detailMotion

    if (anyMotion) {
      this.needsShadowUpdate = true
      if (dtMs > 0.5 && dtMs < 250) {
        this.frameDeltaRing[this.frameDeltaWrite] = dtMs
        this.frameDeltaWrite = (this.frameDeltaWrite + 1) % this.frameDeltaRing.length
        if (this.frameDeltaCount < this.frameDeltaRing.length) this.frameDeltaCount++
      }
    }

    const settled = !anyMotion && !panningActive
    this.renderFrame(dtSec, settled)

    this.isStageIdle = settled
    this.emitTelemetry(settled)

    if (!settled) {
      this.rafId = requestAnimationFrame(this.tick)
    }
  }

  private renderFrame(dtSec = 1 / 60, settled = false): void {
    if (this.disposed || this.contextLost || this.shelfCompiling) return
    this.syncGpuBuffers(dtSec, settled)
    this.syncCasePbrUniforms()

    if (this.needsShadowUpdate) {
      this.renderer.shadowMap.needsUpdate = true
      this.needsShadowUpdate = false
    }

    this.renderer.setRenderTarget(this.sceneTarget)
    this.renderer.clear()
    this.renderer.render(this.scene, this.camera)
    this.lastSceneDrawCalls = this.renderer.info.render.calls
    this.lastSceneTriangles = this.renderer.info.render.triangles
    this.renderer.setRenderTarget(null)
    this.composer.render()
  }

  private pickCaseAt(clientX: number, clientY: number): number {
    const rect = this.renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return -1
    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointerNdc, this.camera)

    const ray = this.raycaster.ray
    const entry = getCaseManifestEntry(this.activeSkinId)
    const halfW = entry.size.w * 0.5
    const halfD = entry.size.d * 0.5
    let bestIdx = -1
    let bestT = Infinity

    for (let i = 0; i < this.layout.realCount; i++) {
      const it = this.layout.items[i]
      const z = it.z + this.dynamics.zOffset[i]
      const minY = this.dynamics.lift[i]
      this.tmpBoxMin.set(it.x - halfW, minY, z - halfD)
      this.tmpBoxMax.set(it.x + halfW, minY + entry.size.h, z + halfD)
      this.tmpBox.set(this.tmpBoxMin, this.tmpBoxMax)
      const hit = ray.intersectBox(this.tmpBox, this.tmpPos)
      if (hit) {
        const dist = hit.distanceTo(ray.origin)
        if (dist < bestT) {
          bestT = dist
          bestIdx = i
        }
      }
    }
    return bestIdx
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.dragMode !== 'none') {
      if (e.pointerId !== this.activePointer) return
      if (!this.pointerMoved && Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY) <= 4) return
      this.pointerMoved = true
    }
    if (this.dragMode === 'inspectOrbit') {
      const dx = e.clientX - this.dragStartX
      const dy = e.clientY - this.dragStartY
      this.dragStartX = e.clientX
      this.dragStartY = e.clientY
      this.inspectOrbitYawTarget += dx * 0.008
      // Preserve smooth travel across the rear seam and take the short path on reset.
      if (Math.abs(this.inspectOrbitYawTarget) > Math.PI) {
        const turn = Math.sign(this.inspectOrbitYawTarget) * Math.PI * 2
        this.inspectOrbitYawTarget -= turn
        this.inspectOrbitYaw -= turn
      }
      this.inspectOrbitPitchTarget = Math.max(-0.85, Math.min(0.85, this.inspectOrbitPitchTarget + dy * 0.006))
      this.wake()
      return
    }
    if (this.dragMode === 'orbit') {
      const dx = e.clientX - this.dragStartX
      const dy = e.clientY - this.dragStartY
      this.dragStartX = e.clientX
      this.dragStartY = e.clientY
      this.dynamics.orbitBy(-dx * 0.0055, dy * 0.0045)
      this.wake()
      return
    }
    if (this.dragMode === 'zoom') {
      const dy = e.clientY - this.dragStartY
      this.dragStartX = e.clientX
      this.dragStartY = e.clientY
      this.dynamics.zoomBy(dy * 0.14)
      this.wake()
      return
    }
    if (this.dragMode === 'pan') {
      const dx = e.clientX - this.dragStartX
      const dy = e.clientY - this.dragStartY
      this.dragStartX = e.clientX
      this.dragStartY = e.clientY
      this.dynamics.panByScreen(-dx * 0.028, dy * 0.028)
      this.wake()
      return
    }

    if (e.target !== this.renderer.domElement) return
    const now = performance.now()
    if (now - this.lastHoverPickMs < 33) return
    this.lastHoverPickMs = now

    if (this.isDetailPickingActive()) {
      const partIdx = this.pickDetailPartAt(e.clientX, e.clientY)
      if (partIdx !== this.detailHoveredPart) {
        this.detailHoveredPart = partIdx
        this.renderer.domElement.style.cursor = partIdx >= 0 ? 'pointer' : ''
        this.wake()
      }
      return
    }
    if (this.detailHoveredPart !== -1) {
      this.detailHoveredPart = -1
      this.renderer.domElement.style.cursor = ''
      this.emitDetailPartCallout(null)
      this.wake()
    }
    if (this.previewMode || this.dynamics.inspectOn) return
    const idx = this.pickCaseAt(e.clientX, e.clientY)
    if (idx >= 0) {
      const it = this.layout.items[idx]
      this.dynamics.setHovered(idx, it.shelfIndex, it.zSlot)
    } else {
      this.dynamics.setHovered(-1, -1, 0)
    }
    if (!this.dynamics.isIdlePaused) this.wake()
  }

  private readonly onPointerLeave = (): void => {
    this.setHoveredCase(null)
    if (this.detailHoveredPart !== -1) {
      this.detailHoveredPart = -1
      this.renderer.domElement.style.cursor = ''
      this.emitDetailPartCallout(null)
      this.wake()
    }
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.dragMode !== 'none' || !e.isPrimary || e.button > 2) return
    this.activePointer = e.pointerId
    this.renderer.domElement.setPointerCapture(e.pointerId)
    this.dragStartX = e.clientX
    this.dragStartY = e.clientY
    this.pointerMoved = false
    if (!this.previewMode && this.dynamics.inspectOn && (e.button === 0 || e.button === 1)) {
      if (e.button === 1) e.preventDefault()
      this.dragMode = 'inspectOrbit'
      return
    }
    if (e.button === 1) {
      e.preventDefault()
      this.dragMode = 'orbit'
    } else if (e.button === 2) {
      e.preventDefault()
      this.dragMode = 'zoom'
    } else if (e.button === 0 && (e.altKey || this.previewMode)) {
      this.dragMode = 'orbit'
    } else if (e.button === 0) {
      this.dragMode = 'pan'
    }
  }

  private readonly onMiddleMouseGuard = (e: MouseEvent): void => {
    if (e.button === 1) e.preventDefault()
  }

  private emitCameraChange(immediate = false): void {
    if (this.previewMode || !this.callbacks.onCameraChange) return
    const yaw = Math.round(this.dynamics.camYaw.target * 1000) / 1000
    const pitch = Math.round(this.dynamics.camPitch.target * 1000) / 1000
    const distance = Math.round(this.dynamics.camDist.target * 10) / 10
    const fov = Math.round(this.dynamics.camFov.target * 10) / 10
    this.lastAppliedCameraSig = `${yaw.toFixed(3)}|${pitch.toFixed(3)}|${distance.toFixed(2)}|${fov.toFixed(2)}`
    const emit = () => {
      this.cameraEmitTimer = null
      if (!this.disposed) {
        this.callbacks.onCameraChange?.({ yaw, pitch, distance, fov })
      }
    }
    if (this.cameraEmitTimer !== null) {
      window.clearTimeout(this.cameraEmitTimer)
      this.cameraEmitTimer = null
    }
    if (immediate) {
      emit()
    } else {
      this.cameraEmitTimer = window.setTimeout(emit, 120)
    }
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.pointerId !== this.activePointer) return
    this.activePointer = -1
    const prevMode = this.dragMode
    this.dragMode = 'none'
    if ((prevMode === 'orbit' || prevMode === 'zoom') && this.pointerMoved) {
      this.emitCameraChange(true)
    }
    if (prevMode === 'none' || this.pointerMoved || e.button !== 0) return

    const now = performance.now()
    if (this.isDetailPickingActive()) {
      const partIdx = this.pickDetailPartAt(e.clientX, e.clientY)
      if (this.detailIsolatedPart === null) {
        if (partIdx >= 0) {
          this.setIsolatedDetailPart(partIdx)
          this.callbacks.onDetailPartSelect?.(partIdx)
          this.wake()
          return
        }
        if (!this.previewMode && this.dynamics.inspectOn) {
          this.dynamics.setInspect(false)
          this.detailExplodeTarget = 0
          this.detailIsolatedPart = null
          this.detailHoveredPart = -1
          this.renderer.domElement.style.cursor = ''
          this.emitDetailPartCallout(null)
          const item = this.layout.items[this.dynamics.selectedIndex]?.summary ?? null
          this.callbacks.onSelect(item, false)
          this.wake()
        }
        return
      }
      // Already in solo mode: background click or double-click returns cleanly to full exploded assembly
      if (partIdx < 0) {
        this.lastDetailPartClick = -1
        this.lastDetailPartClickAt = 0
        this.setIsolatedDetailPart(null)
        this.callbacks.onDetailPartSelect?.(null)
        this.wake()
        return
      }
      const isPartDouble = partIdx === this.lastDetailPartClick && now - this.lastDetailPartClickAt < 380
      if (isPartDouble) {
        this.lastDetailPartClick = -1
        this.lastDetailPartClickAt = 0
        this.setIsolatedDetailPart(null)
        this.callbacks.onDetailPartSelect?.(null)
        this.wake()
      } else {
        this.lastDetailPartClick = partIdx
        this.lastDetailPartClickAt = now
      }
      return
    }

    if (this.previewMode) return

    if (this.dynamics.inspectOn) {
      if (this.dynamics.inspect.value <= 0.005 || this.isPointOnHeroCase(e.clientX, e.clientY)) {
        const idx = this.dynamics.selectedIndex
        const isHeroDouble = idx === this.lastClickIndex && now - this.lastClickAt < 360
        if (isHeroDouble) {
          this.lastClickIndex = -1
          this.lastClickAt = 0
          return
        }
        this.lastClickIndex = idx
        this.lastClickAt = now
        return
      }
      this.lastClickIndex = -1
      this.lastClickAt = 0
      this.dynamics.setInspect(false)
      const item = this.layout.items[this.dynamics.selectedIndex]?.summary ?? null
      this.callbacks.onSelect(item, false)
      this.wake()
      return
    }

    const idx = this.pickCaseAt(e.clientX, e.clientY)
    if (idx < 0) return

    const isDouble = idx === this.lastClickIndex && now - this.lastClickAt < 360
    const item = this.layout.items[idx]
    this.shelfLastSlot.set(this.firstShelf + item.shelfIndex, item.slotIndex)

    if (isDouble) {
      this.lastClickIndex = -1
      this.lastClickAt = 0
      this.dynamics.setSelected(idx, item.x, item.z)
      this.dynamics.setInspect(true)
      this.callbacks.onSelect(item.summary, true)
    } else if (idx === this.dynamics.selectedIndex) {
      this.lastClickIndex = idx
      this.lastClickAt = now
      const nextInsp = !this.dynamics.inspectOn
      this.dynamics.setInspect(nextInsp)
      this.callbacks.onSelect(item.summary, nextInsp)
    } else {
      this.lastClickIndex = idx
      this.lastClickAt = now
      this.dynamics.setSelected(idx, item.x, item.z)
      this.dynamics.setInspect(false)
      this.callbacks.onSelect(item.summary, false)
    }
    this.wake()
  }

  private readonly onWheel = (e: WheelEvent): void => {
    if (this.previewMode) {
      e.preventDefault()
      this.dynamics.zoomBy(e.deltaY * 0.015)
      this.wake()
      return
    }
    if (e.ctrlKey || e.metaKey || e.altKey || (e.buttons & 2) !== 0) {
      e.preventDefault()
      if ((e.buttons & 2) !== 0) this.pointerMoved = true
      this.zoomBy(e.deltaY * 0.032, false)
      return
    }
    if (this.layout.realCount === 0) return

    e.preventDefault()
    const switchShelf =
      e.shiftKey || (Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.35 && Math.abs(e.deltaX) > 2)
    const rawDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX
    if (Math.abs(rawDelta) < 1) return

    const stepFromWheel = (currentAccum: number): { dir: number; nextAccum: number } => {
      if (Math.abs(rawDelta) >= 55) {
        return { dir: rawDelta > 0 ? 1 : -1, nextAccum: 0 }
      }
      const next = currentAccum + rawDelta
      if (Math.abs(next) >= 55) {
        return { dir: next > 0 ? 1 : -1, nextAccum: 0 }
      }
      return { dir: 0, nextAccum: next }
    }

    if (switchShelf) {
      const { dir, nextAccum } = stepFromWheel(this.wheelShiftAccum)
      this.wheelShiftAccum = nextAccum
      if (dir !== 0) this.stepShelf(dir, false)
      return
    }

    const { dir, nextAccum } = stepFromWheel(this.wheelAccum)
    this.wheelAccum = nextAccum
    if (dir !== 0) this.stepCaseInShelf(dir)
  }

  private readonly onDragAbort = (): void => {
    this.activePointer = -1
    this.setHoveredCase(null)
    this.clearPanKeys()
    if (this.dragMode !== 'none') {
      this.dragMode = 'none'
      this.pointerMoved = false
    }
  }

  private readonly onContextMenu = (e: MouseEvent): void => {
    e.preventDefault()
  }

  resize(force = false): void {
    if (this.disposed || this.contextLost) return
    const rect = this.container.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    const nextViewW = Math.max(1, Math.floor(rect.width))
    const nextViewH = Math.max(1, Math.floor(rect.height))
    const spec = RENDER_QUALITY_PRESETS[this.activeQuality] ?? RENDER_QUALITY_PRESETS.ultra
    const dpr = Math.min(window.devicePixelRatio || 1, spec.dprCap)
    const renderW = Math.max(1, Math.floor(nextViewW * dpr))
    const renderH = Math.max(1, Math.floor(nextViewH * dpr))
    if (
      !force &&
      nextViewW === this.viewW &&
      nextViewH === this.viewH &&
      renderW === this.renderW &&
      renderH === this.renderH &&
      dpr === this.activeDpr
    ) {
      return
    }
    this.viewW = nextViewW
    this.viewH = nextViewH
    this.activeDpr = dpr
    this.renderW = renderW
    this.renderH = renderH
    this.renderer.setPixelRatio(dpr)
    this.renderer.setSize(this.viewW, this.viewH, false)
    this.sceneTarget.setSize(renderW, renderH)
    this.composer.setPixelRatio(dpr)
    this.composer.setSize(this.viewW, this.viewH)
    this.bloomPass.setSize(
      Math.max(1, Math.floor(renderW * spec.bloomScale)),
      Math.max(1, Math.floor(renderH * spec.bloomScale))
    )
    this.gtaoPass.uniforms.uResolution.value.set(renderW, renderH)
    this.dofPass.uniforms.uResolution.value.set(renderW, renderH)
    if (this.layout.items.length > 0 && !this.paused && !this.disposed) {
      this.renderFrame(1 / 60, true)
    }
    this.wake()
    this.emitTelemetry(true)
  }

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault()
    this.contextLost = true
    this.releaseRetired()
    this.gpuEpoch++
    this.shelfCompiling = false
    // Drop GPU-only targets before Three creates the new context. Their old
    // framebuffer handles are not valid after webglcontextrestored.
    releaseSceneBuffers(this.scene)
    this.detailLoadToken++
    this.releaseDetailMeshes()
    this.detailLoadingSkin = this.detailAssemblySkin = null
    this.detailMeshHost.visible = false
    this.bloomPass.dispose()
    this.pmremGenerator.dispose()
    this.envRenderTarget.dispose()
    this.sceneTarget.dispose()
    this.composer.renderTarget1.dispose()
    this.composer.renderTarget2.dispose()
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
    this.onDragAbort()
    this.clearPanKeys()
  }

  private readonly onContextRestored = (): void => {
    if (this.disposed || !this.contextLost) return
    // Three restores its renderer first. Render-target contents have no CPU copy.
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer)
    this.envRenderTarget = buildStudioEnvironment(this.pmremGenerator)
    this.scene.environment = this.envRenderTarget.texture
    this.atlas.sharpTexture.needsUpdate = true
    this.atlas.blurTexture.needsUpdate = true
    this.needsShadowUpdate = true
    this.contextLost = false
    void this.prepareShelf()
    this.resize(true)
    this.wake()
  }

  private bindEvents(): void {
    const el = this.renderer.domElement
    el.addEventListener('webglcontextlost', this.onContextLost)
    el.addEventListener('webglcontextrestored', this.onContextRestored)
    window.addEventListener('pointermove', this.onPointerMove)
    el.addEventListener('pointerdown', this.onPointerDown)
    el.addEventListener('pointerleave', this.onPointerLeave)
    el.addEventListener('mousedown', this.onMiddleMouseGuard)
    el.addEventListener('auxclick', this.onMiddleMouseGuard)
    window.addEventListener('pointerup', this.onPointerUp)
    window.addEventListener('pointercancel', this.onDragAbort)
    window.addEventListener('blur', this.onDragAbort)
    el.addEventListener('wheel', this.onWheel, { passive: false })
    el.addEventListener('contextmenu', this.onContextMenu)
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.resize())
      this.resizeObs.observe(this.container)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.releaseRetired()
    this.clearPanKeys()
    if (this.cameraEmitTimer !== null) {
      window.clearTimeout(this.cameraEmitTimer)
      this.cameraEmitTimer = null
    }
    if (this.inspectSettleTimer !== null) {
      window.clearTimeout(this.inspectSettleTimer)
      this.inspectSettleTimer = null
    }
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.resizeObs?.disconnect()
    const el = this.renderer.domElement
    el.removeEventListener('webglcontextlost', this.onContextLost)
    el.removeEventListener('webglcontextrestored', this.onContextRestored)
    window.removeEventListener('pointermove', this.onPointerMove)
    el.removeEventListener('pointerdown', this.onPointerDown)
    el.removeEventListener('pointerleave', this.onPointerLeave)
    el.removeEventListener('mousedown', this.onMiddleMouseGuard)
    el.removeEventListener('auxclick', this.onMiddleMouseGuard)
    window.removeEventListener('pointerup', this.onPointerUp)
    window.removeEventListener('pointercancel', this.onDragAbort)
    window.removeEventListener('blur', this.onDragAbort)
    el.removeEventListener('wheel', this.onWheel)
    el.removeEventListener('contextmenu', this.onContextMenu)
    this.disposeInstancedMeshes()
    if (this.lightOrb) {
      this.lightOrb.geometry.dispose()
      this.lightOrbMat?.dispose()
    }
    if (this.lightRay) {
      this.lightRay.geometry.dispose()
      this.lightRayMat?.dispose()
    }
    this.floorGeo.dispose()
    this.floorMat.dispose()
    this.coverGeo.dispose()
    this.coverMat.dispose()
    this.gtaoPass.dispose()
    this.dofPass.dispose()
    this.bloomPass.dispose()
    this.vignettePass.dispose()
    this.outputPass.dispose()
    this.keyDirLight.shadow.map?.dispose()
    this.keySpotLight.shadow.map?.dispose()
    this.sceneTarget.depthTexture?.dispose()
    this.sceneTarget.dispose()
    this.composerTarget.dispose()
    this.composer.dispose()
    this.envRenderTarget.dispose()
    this.pmremGenerator.dispose()
    this.atlas.dispose()
    this.disposeDetailAssembly()
    this.detailHighlightLines.removeFromParent()
    this.detailHighlightLines.geometry.dispose()
    this.detailHighlightMat.dispose()
    this.detailCoverTex.dispose()
    this.detailCoverCanvas.width = 0
    this.detailCoverCanvas.height = 0
    this.inspectCoverTex.dispose()
    this.inspectCoverCanvas.width = 0
    this.inspectCoverCanvas.height = 0
    this.renderer.dispose()
    if (!this.renderer.getContext().isContextLost()) this.renderer.forceContextLoss()
    if (el.parentNode) el.parentNode.removeChild(el)
  }
}

export type { PackedRoomItem }

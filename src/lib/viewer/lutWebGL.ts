import { PRESETS, effectiveRecipeGrain } from './editRecipe.ts'
import type { LoadedLutAsset } from './lutAssets.ts'
import { drawGradedRegion, gradeTone, GRAIN_SIZE, GRAIN_TILE } from './grading.ts'
import { buildCompositeCurveLuts } from './toneCurve.ts'
import type { EditRecipe } from './types.ts'

// A 64 MiB upper bound on a single RGBA8 preview image, also respecting
// the hardware's smaller limit. Full-resolution export and loupe use the source.
export function fitPreviewTexture(width: number, height: number, limit: number) {
  const scale = Math.min(1, Math.min(limit, 4096) / Math.max(width, height))
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) }
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

const FRAG_SRC = `
precision highp float;
uniform sampler2D uImage;
uniform sampler2D uLut;
uniform sampler2D uCurveTex;
uniform sampler2D uGrain;
uniform vec2 uSensorSize;
uniform float uGrainAmp;
uniform float uBrightness;
uniform float uContrast;
uniform mat3 uTone[4];
uniform int uMatrixCount;
uniform float uCurveActive;
uniform float uLutActive;
uniform float uLutContribution;
uniform float uVigIntensity;
uniform float uVigSmoothness;
uniform float uVigRoundness;
varying vec2 vUv;

vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((max(c, 0.0) + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, step(c, vec3(0.04045)));
}

vec3 linearToSrgb(vec3 c) {
  vec3 cl = clamp(c, 0.0, 1.0);
  vec3 lo = cl * 12.92;
  vec3 hi = 1.055 * pow(max(cl, 0.000001), vec3(1.0 / 2.4)) - 0.055;
  return clamp(mix(hi, lo, step(cl, vec3(0.0031308))), 0.0, 1.0);
}

vec3 sampleLut3D(vec3 rgb) {
  vec3 c = clamp(rgb, 0.0, 1.0) * 31.0;
  float b0 = floor(c.b);
  float b1 = min(31.0, b0 + 1.0);
  float fb = c.b - b0;
  float v = (31.0 - c.g + 0.5) / 32.0;
  float u0 = (b0 * 32.0 + c.r + 0.5) / 1024.0;
  float u1 = (b1 * 32.0 + c.r + 0.5) / 1024.0;
  vec3 slice0 = texture2D(uLut, vec2(u0, v)).rgb;
  vec3 slice1 = texture2D(uLut, vec2(u1, v)).rgb;
  return mix(slice0, slice1, fb);
}

void main() {
  vec4 src = texture2D(uImage, vUv);
  vec3 rgb = src.rgb;

  rgb = clamp(rgb * uBrightness, 0.0, 1.0);
  rgb = clamp((rgb - 0.5) * uContrast + 0.5, 0.0, 1.0);
  for (int i = 0; i < 4; ++i) {
    if (i < uMatrixCount) rgb = clamp(uTone[i] * rgb, 0.0, 1.0);
  }
  rgb = floor(rgb * 255.0 + 0.5) / 255.0;

  if (uCurveActive > 0.5) {
    float cr = texture2D(uCurveTex, vec2((rgb.r * 255.0 + 0.5) / 256.0, 0.5)).r;
    float cg = texture2D(uCurveTex, vec2((rgb.g * 255.0 + 0.5) / 256.0, 0.5)).g;
    float cb = texture2D(uCurveTex, vec2((rgb.b * 255.0 + 0.5) / 256.0, 0.5)).b;
    rgb = vec3(cr, cg, cb);
  }

  // Endfield UberPost applies Vignette in Linear HDR space BEFORE LinearToSRGB and _UserLut
  if (uVigIntensity > 0.001) {
    float rExp = (1.0 - uVigRoundness) * 6.0 + uVigRoundness;
    vec2 d = pow(clamp(abs(vUv - 0.5) * (uVigIntensity * 3.0), 0.0, 1.0), vec2(rExp));
    float base = clamp(1.0 - dot(d, d), 0.0, 1.0);
    float vf = pow(base, uVigSmoothness * 5.0);
    rgb = floor(linearToSrgb(srgbToLinear(rgb) * vf) * 255.0 + 0.5) / 255.0;
  }

  if (uLutActive > 0.5) {
    vec3 graded = sampleLut3D(rgb);
    rgb = mix(rgb, graded, uLutContribution);
  }

  if (uGrainAmp > 0.0) {
    vec2 tile = (floor(vUv * uSensorSize) + 0.5) / ${GRAIN_SIZE}.0;
    float n = texture2D(uGrain, tile).r * 2.0 - 1.0;
    rgb += vec3(floor(n * uGrainAmp + 0.5) / 255.0);
  }
  gl_FragColor = vec4(rgb, src.a);
}
`

interface GlState {
  gl: WebGLRenderingContext
  maxTexture: number
  maxOutput: number
  program: WebGLProgram
  quadBuffer: WebGLBuffer
  posLoc: number
  uniforms: {
    image: WebGLUniformLocation | null
    lut: WebGLUniformLocation | null
    curveTex: WebGLUniformLocation | null
    grain: WebGLUniformLocation | null
    grainAmp: WebGLUniformLocation | null
    sensorSize: WebGLUniformLocation | null
    brightness: WebGLUniformLocation | null
    contrast: WebGLUniformLocation | null
    tone: WebGLUniformLocation | null
    matrixCount: WebGLUniformLocation | null
    curveActive: WebGLUniformLocation | null
    lutActive: WebGLUniformLocation | null
    lutContribution: WebGLUniformLocation | null
    vigIntensity: WebGLUniformLocation | null
    vigSmoothness: WebGLUniformLocation | null
    vigRoundness: WebGLUniformLocation | null
  }
  photoTex: WebGLTexture | null
  curveTex: WebGLTexture | null
  grainTex: WebGLTexture | null
  curveBytes: Uint8Array
  fallbackLutTex: WebGLTexture | null
  lastImgEl: HTMLImageElement | null
  lastImgSrc: string
  lastImgW: number
  lastImgH: number
  lutTextures: Map<string, WebGLTexture>
}

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader) return null
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function initWebGL(canvas: HTMLCanvasElement): GlState | null {
  const gl = canvas.getContext('webgl', {
    antialias: false,
    alpha: true,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
    premultipliedAlpha: false
  })
  if (!gl) return null

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs)
    if (fs) gl.deleteShader(fs)
    return null
  }

  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    return null
  }
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  gl.deleteShader(vs)
  gl.deleteShader(fs)

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    return null
  }

  const quadBuffer = gl.createBuffer()
  if (!quadBuffer) {
    gl.deleteProgram(program)
    return null
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW
  )

  const viewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS)
  const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE)
  const grainTex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, grainTex)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, GRAIN_SIZE, GRAIN_SIZE, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, GRAIN_TILE)

  return {
    gl,
    maxTexture,
    maxOutput: Math.min(maxTexture, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), viewport[0], viewport[1]),
    program,
    quadBuffer,
    posLoc: gl.getAttribLocation(program, 'aPos'),
    uniforms: {
      image: gl.getUniformLocation(program, 'uImage'),
      lut: gl.getUniformLocation(program, 'uLut'),
      curveTex: gl.getUniformLocation(program, 'uCurveTex'),
      grain: gl.getUniformLocation(program, 'uGrain'),
      grainAmp: gl.getUniformLocation(program, 'uGrainAmp'),
      sensorSize: gl.getUniformLocation(program, 'uSensorSize'),
      brightness: gl.getUniformLocation(program, 'uBrightness'),
      contrast: gl.getUniformLocation(program, 'uContrast'),
      tone: gl.getUniformLocation(program, 'uTone[0]'),
      matrixCount: gl.getUniformLocation(program, 'uMatrixCount'),
      curveActive: gl.getUniformLocation(program, 'uCurveActive'),
      lutActive: gl.getUniformLocation(program, 'uLutActive'),
      lutContribution: gl.getUniformLocation(program, 'uLutContribution'),
      vigIntensity: gl.getUniformLocation(program, 'uVigIntensity'),
      vigSmoothness: gl.getUniformLocation(program, 'uVigSmoothness'),
      vigRoundness: gl.getUniformLocation(program, 'uVigRoundness')
    },
    photoTex: gl.createTexture(),
    grainTex,
    curveTex: gl.createTexture(),
    curveBytes: new Uint8Array(256 * 4),
    fallbackLutTex: gl.createTexture(),
    lastImgEl: null,
    lastImgSrc: '',
    lastImgW: 0,
    lastImgH: 0,
    lutTextures: new Map()
  }
}

export class LutStageRenderer {
  readonly canvas: HTMLCanvasElement
  private glState: GlState | null
  private useFallback2d = false
  private disposed = false
  private contextChanged?: (restored: boolean) => void

  constructor(canvas: HTMLCanvasElement, contextChanged?: (restored: boolean) => void) {
    this.canvas = canvas
    this.contextChanged = contextChanged
    canvas.addEventListener('webglcontextlost', this.onLost)
    canvas.addEventListener('webglcontextrestored', this.onRestored)
    this.glState = initWebGL(canvas)
    this.useFallback2d = !this.glState
  }

  private onLost = (event: Event) => {
    event.preventDefault()
    this.glState = null
    this.contextChanged?.(false)
  }

  private onRestored = () => {
    this.glState = initWebGL(this.canvas)
    this.useFallback2d = !this.glState
    this.contextChanged?.(true)
  }

  render(
    img: HTMLImageElement,
    targetW: number,
    targetH: number,
    lut: LoadedLutAsset | null,
    recipe: EditRecipe
  ): boolean {
    const { w, h } = fitPreviewTexture(targetW, targetH, this.glState?.maxOutput ?? 4096)
    if (this.disposed || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return false

    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }

    if (!this.useFallback2d && this.glState) {
      const ok = this.renderWebGL(this.glState, img, w, h, lut, recipe)
      if (ok) return true
      return false
    }
    if (!this.useFallback2d) return false
    return this.renderCanvas2D(img, lut, recipe)
  }

  private renderWebGL(
    st: GlState,
    img: HTMLImageElement,
    w: number,
    h: number,
    lut: LoadedLutAsset | null,
    recipe: EditRecipe
  ): boolean {
    const { gl } = st
    if (gl.isContextLost()) return false

    const nw = img.naturalWidth
    const nh = img.naturalHeight
    const srcKey = img.currentSrc || img.src

    try {
      if (!st.photoTex) st.photoTex = gl.createTexture()
      if (!st.photoTex) return false

      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, st.photoTex)

      if (st.lastImgEl !== img || st.lastImgSrc !== srcKey || st.lastImgW !== nw || st.lastImgH !== nh) {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        const size = fitPreviewTexture(nw, nh, st.maxTexture)
        if (nw === size.w && nh === size.h) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
        } else {
          const canvas = document.createElement('canvas')
          canvas.width = size.w
          canvas.height = size.h
          const ctx = canvas.getContext('2d')
          if (!ctx) return false
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(img, 0, 0, size.w, size.h)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas)
          canvas.width = canvas.height = 0
        }
        if (gl.getError() !== gl.NO_ERROR) return false
        st.lastImgEl = img
        st.lastImgSrc = srcKey
        st.lastImgW = nw
        st.lastImgH = nh
      }

      if (lut) {
        let lutTex = st.lutTextures.get(lut.url) ?? null
        if (!lutTex) {
          lutTex = gl.createTexture()
          if (!lutTex) return false
          gl.activeTexture(gl.TEXTURE1)
          gl.bindTexture(gl.TEXTURE_2D, lutTex)
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
          gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, lut.image)
          gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL)
          st.lutTextures.set(lut.url, lutTex)
          if (st.lutTextures.size > 4) {
            const oldest = st.lutTextures.keys().next().value
            if (oldest) {
              gl.deleteTexture(st.lutTextures.get(oldest)!)
              st.lutTextures.delete(oldest)
            }
          }
        } else {
          st.lutTextures.delete(lut.url)
          st.lutTextures.set(lut.url, lutTex)
          gl.activeTexture(gl.TEXTURE1)
          gl.bindTexture(gl.TEXTURE_2D, lutTex)
        }
      } else {
        if (!st.fallbackLutTex) st.fallbackLutTex = gl.createTexture()
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, st.fallbackLutTex)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          1,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          new Uint8Array([0, 0, 0, 255])
        )
      }

      const curveLuts = buildCompositeCurveLuts(recipe.curves)
      if (!st.curveTex) st.curveTex = gl.createTexture()
      if (st.curveTex) {
        gl.activeTexture(gl.TEXTURE2)
        gl.bindTexture(gl.TEXTURE_2D, st.curveTex)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
        for (let i = 0; i < 256; i++) {
          const off = i * 4
          st.curveBytes[off] = curveLuts.r[i]
          st.curveBytes[off + 1] = curveLuts.g[i]
          st.curveBytes[off + 2] = curveLuts.b[i]
          st.curveBytes[off + 3] = 255
        }
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          256,
          1,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          st.curveBytes
        )
      }

      gl.viewport(0, 0, w, h)
      gl.useProgram(st.program)
      gl.bindBuffer(gl.ARRAY_BUFFER, st.quadBuffer)
      if (st.posLoc >= 0) {
        gl.enableVertexAttribArray(st.posLoc)
        gl.vertexAttribPointer(st.posLoc, 2, gl.FLOAT, false, 0, 0)
      }

      const tone = gradeTone(recipe)
      const preset = PRESETS[recipe.preset]
      const vig = preset?.vignette

      gl.uniform1i(st.uniforms.image, 0)
      gl.uniform1i(st.uniforms.lut, 1)
      gl.uniform1i(st.uniforms.curveTex, 2)
      gl.activeTexture(gl.TEXTURE3)
      gl.bindTexture(gl.TEXTURE_2D, st.grainTex)
      gl.uniform1i(st.uniforms.grain, 3)
      gl.uniform1f(st.uniforms.grainAmp, effectiveRecipeGrain(recipe) * 0.26)
      gl.uniform2f(st.uniforms.sensorSize, nw, nh)
      gl.uniform1f(st.uniforms.brightness, tone.brightness)
      gl.uniform1f(st.uniforms.contrast, tone.contrast)
      gl.uniform1i(st.uniforms.matrixCount, tone.matrices.length)
      if (tone.matrices.length) {
        const packed = new Float32Array(tone.matrices.length * 9)
        tone.matrices.forEach((matrix, i) => packed.set(matrix, i * 9))
        gl.uniformMatrix3fv(st.uniforms.tone, false, packed)
      }
      gl.uniform1f(st.uniforms.curveActive, curveLuts.active ? 1 : 0)
      gl.uniform1f(st.uniforms.lutActive, lut ? 1 : 0)
      gl.uniform1f(st.uniforms.lutContribution, preset?.lutContribution ?? 1)
      gl.uniform1f(st.uniforms.vigIntensity, vig?.intensity ?? 0)
      gl.uniform1f(st.uniforms.vigSmoothness, vig?.smoothness ?? 0)
      gl.uniform1f(st.uniforms.vigRoundness, vig?.roundness ?? 1)

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      return true
    } catch {
      return false
    }
  }

  private renderCanvas2D(
    img: HTMLImageElement,
    lut: LoadedLutAsset | null,
    recipe: EditRecipe
  ): boolean {
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return false

    try {
      const { naturalWidth: sourceW, naturalHeight: sourceH } = img
      drawGradedRegion(ctx, img, { x: 0, y: 0, w: sourceW, h: sourceH, sourceW, sourceH }, recipe, lut?.lutData ?? null, false)
      return true
    } catch {
      return false
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.canvas.removeEventListener('webglcontextlost', this.onLost)
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored)
    const st = this.glState
    if (!st) return
    const { gl } = st
    if (st.photoTex) gl.deleteTexture(st.photoTex)
    if (st.curveTex) gl.deleteTexture(st.curveTex)
    if (st.grainTex) gl.deleteTexture(st.grainTex)
    if (st.fallbackLutTex) gl.deleteTexture(st.fallbackLutTex)
    for (const tex of st.lutTextures.values()) {
      gl.deleteTexture(tex)
    }
    st.lutTextures.clear()
    gl.deleteBuffer(st.quadBuffer)
    gl.deleteProgram(st.program)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    this.glState = null
  }
}

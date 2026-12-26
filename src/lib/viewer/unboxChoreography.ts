export type UnboxPartRole =
  | 'latch'
  | 'front_cover'
  | 'rail_top'
  | 'rail_bottom'
  | 'rail_left'
  | 'rail_right'
  | 'chassis'

export const UNBOX_DURATION_MS = 2450

export interface UnboxPartTransform {
  dx: number
  dy: number
  dz: number
  rx: number
  ry: number
  opacity: number
}

export interface UnboxFrameState {
  t: number
  caseRotY: number
  caseRotX: number
  casePosX: number
  casePosY: number
  caseScale: number
  cameraDollyZ: number
  contactShadowOpacity: number
  backingOpacity: number
  frontSlideAside: number
  lockUnseatSpin: number
  sleeveSlideY: number
  caseDropY: number
  caseSlideOutX: number
  shellRetreatZ: number
  shellOpacity: number
  guideOpacity: number
  photoExtract: number
  photoPopZ: number
  photoTiltY: number
  overlayOpacity: number
  stage2dOpacity: number
  parts: Record<UnboxPartRole, UnboxPartTransform>
}

export function classifyCasePart(partName: string, bounds?: {
  min: { x: number; y: number }; max: { x: number; y: number }
}): UnboxPartRole {
  // GLTFLoader strips periods and replaces spaces. Multi-material rails are
  // split into anonymous Cube00x meshes, but their local bounds are stable.
  if (bounds) {
    const { min, max } = bounds
    if (max.x - min.x > 3.5 && max.y - min.y < 0.18) {
      if (max.y < 0.2) return 'rail_bottom'
      if (min.y > 3.1) return 'rail_top'
    }
    if (max.y - min.y > 2.85 && max.x - min.x < 0.5) {
      if (max.x < -1.75) return 'rail_left'
      if (min.x > 1.75) return 'rail_right'
    }
  }
  const s = partName.trim().toLowerCase().replace(/[_. ]+/g, ' ')
  if (
    s.includes('index tab') ||
    s.includes('screw')
  ) {
    return 'latch'
  }
  if (
    /\b(etch|print)\b/.test(s) ||
    /(?:金属白|磨砂银) ?001/.test(s) ||
    s.includes('dark titanium') || s === 'mat titanium' ||
    s.includes('inner frost') ||
    s.includes('decal ') ||
    s.includes('r label') ||
    s.includes('orange pip')
  ) {
    return 'front_cover'
  }
  if (/rail h ?001/.test(s)) {
    return 'rail_top'
  }
  if (s.includes('rail h')) {
    return 'rail_bottom'
  }
  if (/rail v ?001/.test(s)) {
    return 'rail_right'
  }
  if (s.includes('rail v') || s.includes('r rim l') || s.includes('left bar')) {
    return 'rail_left'
  }
  return 'chassis'
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.max(0, Math.min(1, v))
}

function window01(t: number, start: number, end: number): number {
  if (end <= start) return t >= end ? 1 : 0
  return clamp01((t - start) / (end - start))
}

function easeOutCubic(x: number): number {
  const c = clamp01(x)
  return 1 - (1 - c) ** 3
}

function easeInOutCubic(x: number): number {
  const c = clamp01(x)
  return c < 0.5 ? 4 * c * c * c : 1 - ((-2 * c + 2) ** 3) / 2
}

export interface UnboxPhotoPlacementInput {
  photoAspect: number
  padW: number
  padH: number
  targetW: number
  targetH: number
  photoExtract: number
}

export interface UnboxPhotoPlacement {
  startW: number
  startH: number
  endW: number
  endH: number
  curW: number
  curH: number
}

function fitRectPreserveAspect(
  boxW: number,
  boxH: number,
  aspect: number
): { w: number; h: number } {
  const safeBoxW = Number.isFinite(boxW) && boxW > 0 ? boxW : 1
  const safeBoxH = Number.isFinite(boxH) && boxH > 0 ? boxH : 1
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : safeBoxW / safeBoxH
  if (safeAspect >= safeBoxW / safeBoxH) {
    return { w: safeBoxW, h: safeBoxW / safeAspect }
  }
  return { w: safeBoxH * safeAspect, h: safeBoxH }
}

/**
 * Computes aspect-locked start, target, and interpolated world dimensions for the
 * extracted photo plane. Both the initial case cover pad and the final 2D handover
 * rect are strictly aspect-fitted (`object-fit: contain` semantics) so curW / curH
 * stays mathematically equal to `photoAspect` for every t in [0, 1].
 */
export function computeUnboxPhotoPlacement(
  input: UnboxPhotoPlacementInput
): UnboxPhotoPlacement {
  const fallbackAspect =
    Number.isFinite(input.targetW) &&
    input.targetW > 0 &&
    Number.isFinite(input.targetH) &&
    input.targetH > 0
      ? input.targetW / input.targetH
      : 4 / 3
  const aspect =
    Number.isFinite(input.photoAspect) && input.photoAspect > 0
      ? input.photoAspect
      : fallbackAspect
  const extract = clamp01(input.photoExtract)

  const start = fitRectPreserveAspect(input.padW, input.padH, aspect)
  const end = fitRectPreserveAspect(input.targetW, input.targetH, aspect)

  const curW = start.w + (end.w - start.w) * extract
  const curH = curW / aspect

  return {
    startW: start.w,
    startH: start.h,
    endW: end.w,
    endH: end.h,
    curW,
    curH
  }
}

export function evaluateUnboxFrame(tNorm: number): UnboxFrameState {
  const t = clamp01(tNorm)

  // Beat 1 (0.00 -> 0.14): Poised studio arrival with grounded contact shadow
  const arrive = easeOutCubic(window01(t, 0.0, 0.14))
  // Beat 2 (0.14 -> 0.46): Turn smoothly into 3/4 isometric cutaway angle & fully open case while solid
  const cutaway = easeInOutCubic(window01(t, 0.14, 0.46))

  const caseRotY = -0.10 + (-0.52 - -0.10) * cutaway
  const caseRotX = 0.04 + (0.16 - 0.04) * cutaway
  const casePosX = -0.18 * cutaway
  const casePosY = -0.14 * (1 - arrive)
  const caseScale = 0.94 + 0.06 * arrive

  // Subtle telephoto dolly-in that returns to EXACT 0 by t = 0.90 for zero-snap handover
  const dollyProg = window01(t, 0.10, 0.90)
  const cameraDollyZ =
    dollyProg <= 0 || dollyProg >= 1 ? 0 : -0.64 * Math.sin(Math.PI * dollyProg)

  // Mode 1 (9-layer mechanical cases): unseat fasteners -> slide bezel/lens/locks aside cleanly
  const lockUnseatSpin = easeOutCubic(window01(t, 0.14, 0.30))
  const frontSlideAside = easeInOutCubic(window01(t, 0.20, 0.46))

  // The carrier rises slightly after the retention rails clear the photograph.
  const sleeveSlideY = easeInOutCubic(window01(t, 0.16, 0.46))

  // Release the hardware, then separate the glass, rails, and backplate.
  const latchMove = easeOutCubic(window01(t, 0.16, 0.32))
  const latchFade = 1 - easeInOutCubic(window01(t, 0.46, 0.64))
  const frontMove = easeInOutCubic(window01(t, 0.18, 0.41))
  const frontFade = 1 - easeInOutCubic(window01(t, 0.46, 0.62))
  const chassisBack = easeInOutCubic(window01(t, 0.20, 0.46))
  const railMove = easeInOutCubic(window01(t, 0.17, 0.38))
  const railFade = 1 - easeInOutCubic(window01(t, 0.46, 0.64))

  // Dotted blueprint guide lines fade cleanly before the case vanishes
  const guideOpacity =
    easeOutCubic(window01(t, 0.18, 0.32)) * (1 - easeInOutCubic(window01(t, 0.46, 0.60)))

  // Beat 3 (0.46 -> 0.64): Case fades COMPLETELY out FIRST while photo stays strictly poised (photoExtract === 0)
  const caseFade = easeInOutCubic(window01(t, 0.46, 0.64))
  const shellRetreatZ = -0.55 * caseFade
  const caseDropY = -0.35 * caseFade
  const caseSlideOutX = casePosX - 0.35 * caseFade
  const shellOpacity = 1 - caseFade
  const contactShadowOpacity = arrive * (1 - easeInOutCubic(window01(t, 0.46, 0.62)))

  // Archival specimen carrier mount visible while poised/extracting, cleanly gone before borderless handover
  const backingOpacity =
    easeOutCubic(window01(t, 0.14, 0.26)) * (1 - easeInOutCubic(window01(t, 0.72, 0.86)))

  // Beat 4 (0.64 -> 0.90): ONLY AFTER shellOpacity === 0, photo rotates flat & glides to TARGET_PHOTO_Z
  const photoExtract = easeInOutCubic(window01(t, 0.64, 0.90))
  const popProgress = window01(t, 0.64, 0.90)
  const photoPopZ =
    popProgress <= 0 || popProgress >= 1 ? 0 : 0.56 * Math.sin(Math.PI * popProgress)
  const photoTiltY = 0

  // Beat 5 (0.90 -> 1.00): Pixel-locked optical handover to borderless 2D stage
  const stage2dOpacity = easeInOutCubic(window01(t, 0.90, 0.96))
  const overlayOpacity = 1 - easeInOutCubic(window01(t, 0.93, 1.0))

  return {
    t,
    caseRotY,
    caseRotX,
    casePosX,
    casePosY,
    caseScale,
    cameraDollyZ,
    contactShadowOpacity,
    backingOpacity,
    frontSlideAside,
    lockUnseatSpin,
    sleeveSlideY,
    caseDropY,
    caseSlideOutX,
    shellRetreatZ,
    shellOpacity,
    guideOpacity,
    photoExtract,
    photoPopZ,
    photoTiltY,
    overlayOpacity,
    stage2dOpacity,
    parts: {
      latch: {
        dx: -2.82 * frontSlideAside,
        dy: 0.46 * latchMove,
        dz: 0.74 * latchMove + 1.4 * frontMove,
        rx: 0,
        ry: 0,
        opacity: latchFade
      },
      front_cover: {
        dx: -2.65 * frontSlideAside,
        dy: 0.08 * frontMove,
        dz: 1.36 * frontMove,
        rx: 0,
        ry: 0,
        opacity: frontFade
      },
      rail_top: {
        dx: 0,
        dy: 0.68 * railMove,
        dz: 0,
        rx: 0,
        ry: 0,
        opacity: railFade
      },
      rail_bottom: {
        dx: 0,
        dy: -0.68 * railMove,
        dz: 0,
        rx: 0,
        ry: 0,
        opacity: railFade
      },
      rail_left: {
        dx: -0.36 * railMove,
        dy: 0,
        dz: 0,
        rx: 0,
        ry: 0,
        opacity: railFade
      },
      rail_right: {
        dx: 0.36 * railMove,
        dy: 0,
        dz: 0,
        rx: 0,
        ry: 0,
        opacity: railFade
      },
      chassis: {
        dx: 1.85 * chassisBack,
        dy: 0,
        dz: -1.75 * chassisBack,
        rx: 0,
        ry: 0,
        opacity: 1
      }
    }
  }
}

import type { CaseSkinId } from '../style/types.ts'

export const HIGH_DETAIL_SKINS = [
  'aare-archive',
  'aare-blackout',
  'aare-rhine',
  'aare-v3-archive',
  'aare-v3-blackout',
  'aare-v3-rhine'
] as const
export type HighDetailSkin = (typeof HIGH_DETAIL_SKINS)[number]
export type SectionalVariant = 'v3' | 'v4'
export type BaseCaseSkinId = 'archive' | 'blackout' | 'rhine' | 'frost' | 'marble'

export interface SectionalPartMeta {
  index: number
  code: string
  zh: string
  en: string
}

export const SECTIONAL_PARTS: readonly SectionalPartMeta[] = [
  { index: 0, code: '01', zh: '背板', en: 'Backplate' },
  { index: 1, code: '02', zh: '散热组件', en: 'Heat sink' },
  { index: 2, code: '03', zh: '电路板', en: 'Logic board' },
  { index: 3, code: '04', zh: '承力框', en: 'Chassis' },
  { index: 4, code: '05', zh: '媒体层', en: 'Media carrier' },
  { index: 5, code: '06', zh: '索引模块', en: 'Index' },
  { index: 6, code: '07', zh: '前面板', en: 'Bezel' },
  { index: 7, code: '08', zh: '透明视窗', en: 'Lens' },
  { index: 8, code: '09', zh: '锁紧件', en: 'Fasteners' }
]

export function normalizeIsolatedPart(index: number | null | undefined): number | null {
  if (typeof index !== 'number' || !Number.isFinite(index)) return null
  const i = Math.trunc(index)
  return i >= 0 && i < SECTIONAL_PARTS.length ? i : null
}

export interface SectionalPartSpec {
  index: number
  code: string
  specCode: string
  zh: string
  en: string
  thicknessMm: string
  materialZh: string
  materialEn: string
  finishZh: string
  finishEn: string
  roleZh: string
  roleEn: string
  variantBadge: string
}

export function getSectionalPartSpec(
  partIndex: number,
  skin: CaseSkinId
): SectionalPartSpec | null {
  const idx = normalizeIsolatedPart(partIndex)
  if (idx === null || !isHighDetailSkin(skin)) return null
  const meta = SECTIONAL_PARTS[idx]
  const base = resolveBaseSkin(skin)
  const variant = resolveSectionalVariant(skin)
  const variantBadge = `${variant.toUpperCase()} · ${
    base === 'blackout' ? 'DARK' : base === 'rhine' ? 'LAB' : 'ARCHIVE'
  }`

  const shellMat =
    base === 'blackout'
      ? { zh: '6061-T6 阳极氧化铝', en: '6061-T6 Anodised Al', finZh: '喷砂硬质阳极氧化', finEn: 'Bead-blasted hard anodise' }
      : base === 'rhine'
        ? { zh: '光学磨砂琼脂亚克力', en: 'Frosted Agar Acrylic', finZh: '双面微蚀哑光', finEn: 'Dual-side micro-etch matte' }
        : { zh: '丝绒哑光 ABS 工程塑料', en: 'Silk-matte ABS Polymer', finZh: '精密细纹注塑', finEn: 'Precision molded satin' }

  const trimFinish =
    base === 'blackout'
      ? { zh: '深枪灰拉丝钝化', en: 'Gunmetal brushed finish' }
      : { zh: 'CNC 倒角缎面拉丝', en: 'CNC chamfered satin' }

  const specs: Array<Omit<SectionalPartSpec, 'index' | 'code' | 'zh' | 'en' | 'variantBadge'>> = [
    {
      specCode: 'PLT-01 // REAR',
      thicknessMm: base === 'rhine' ? '1.80 mm' : '2.20 mm',
      materialZh: shellMat.zh,
      materialEn: shellMat.en,
      finishZh: `${shellMat.finZh} · 铭牌激光刻蚀`,
      finishEn: `${shellMat.finEn} · Laser nameplate`,
      roleZh: '承载后部散热通风栅与四点锁紧锚座，形成刚性背壳。',
      roleEn: 'Vents heat through the rear slots and anchors the four corner bolts.'
    },
    {
      specCode: 'HX-02 // THERMAL',
      thicknessMm: '1.65 mm',
      materialZh: '石墨复合翅片 / 紫铜热管',
      materialEn: 'Graphite Fins / Copper Bus',
      finishZh: '17 片阵列微铣 + 双导热铜轨',
      finishEn: '17-fin micro-milled + dual Cu rails',
      roleZh: '独立向上抽离的模块化散热组件，疏导主控板热流。',
      roleEn: 'Draws heat from the logic board. The module lifts out from the top.'
    },
    {
      specCode: 'PCB-03 // LOGIC',
      thicknessMm: '1.20 mm',
      materialZh: base === 'rhine' ? '浅青玻纤 FR-4 / 沉金焊盘' : '深绿玻纤 FR-4 / 沉金焊盘',
      materialEn: base === 'rhine' ? 'Pale FR-4 / ENIG Gold' : 'Dark FR-4 / ENIG Gold',
      finishZh: '双面阻焊丝印 · 11 颗封装芯片',
      finishEn: 'Dual-side solder mask · 11 IC pkgs',
      roleZh: '集成 AarE 音频/媒体主处理器、DAC 与光学总线金手指。',
      roleEn: 'Houses the AarE signal processor, DAC and optical bus contacts.'
    },
    {
      specCode: 'FRM-04 // CHASSIS',
      thicknessMm: '3.40 mm',
      materialZh: base === 'blackout' ? 'CNC 钛灰合金承力内框' : 'CNC 切削钛合金内框',
      materialEn: 'CNC Milled Titanium Frame',
      finishZh: variant === 'v3' ? `${trimFinish.zh} · 琥珀侧嵌条` : trimFinish.zh,
      finishEn: variant === 'v3' ? `${trimFinish.en} · Amber side inlays` : trimFinish.en,
      roleZh: '整盒主要抗扭骨架，限位媒体槽与索引卡匣插入轨道。',
      roleEn: 'Resists twisting and keeps the media bay and index rail aligned.'
    },
    {
      specCode: 'CAR-05 // MEDIA',
      thicknessMm: '1.10 mm',
      materialZh: '阳极石墨托板 · 光学印刷层',
      materialEn: 'Graphite Carrier · Cover Plate',
      finishZh: '高色域无偏光直印贴合',
      finishEn: 'Zero-glare direct colour lamination',
      roleZh: '独立托举专辑封面与高分辨率照片画板的核心载体。',
      roleEn: 'Holds the cover art or photograph in place behind the lens.'
    },
    {
      specCode: 'IDX-06 // CARTRIDGE',
      thicknessMm: '2.10 mm',
      materialZh: base === 'rhine' ? '冷白哑光卡纸 / 琼脂套壳' : '阳极铝卡座 / 编码标贴',
      materialEn: base === 'rhine' ? 'Matte Card / Agar Sleeve' : 'Anodised Sleeve / Serial Card',
      finishZh: variant === 'v3' ? '琥珀状态灯 + ∞ 莫比乌斯徽记' : '高对比丝印编号 + 精密触点',
      finishEn: variant === 'v3' ? 'Amber lamp + ∞ Möbius badge' : 'High-contrast silk + gold pins',
      roleZh: base === 'rhine' ? '左侧可拔插 RL 001 实验室索引模块。' : '右侧可拔插 AE 0402 序列索引卡匣。',
      roleEn: base === 'rhine' ? 'Removable RL 001 cleanroom index cartridge.' : 'Removable AE 0402 serial index cartridge.'
    },
    {
      specCode: 'BZL-07 // BEZEL',
      thicknessMm: '1.90 mm',
      materialZh: shellMat.zh,
      materialEn: shellMat.en,
      finishZh: variant === 'v3' ? `${shellMat.finZh} · 四角橙色定位标` : shellMat.finZh,
      finishEn: variant === 'v3' ? `${shellMat.finEn} · Orange corner tabs` : shellMat.finEn,
      roleZh: '前部开窗装饰面板，精确裁切 1:1 媒体展示视口。',
      roleEn: 'Frames the square opening above the artwork.'
    },
    {
      specCode: 'OPT-08 // LENS',
      thicknessMm: '0.85 mm',
      materialZh: '多层 AR 镀膜光学玻璃',
      materialEn: 'Multi-coated AR Optical Glass',
      finishZh: '低反射钢化 · 四角准星刻线',
      finishEn: 'Low-reflectance · Corner reticle etch',
      roleZh: '保护媒体层免受灰尘侵扰，保留通透边缘折射高光。',
      roleEn: 'Keeps dust off the artwork and reduces reflections on the viewing surface.'
    },
    {
      specCode: 'FST-09 // LOCKS',
      thicknessMm: 'Ø 3.8 mm × 4',
      materialZh: '精车钛合金防脱滚花螺栓',
      materialEn: 'Turned Titanium Captive Bolts',
      finishZh: '9 齿防滑滚花 + 内六角沉头',
      finishEn: '9-ring knurl + hex socket cap',
      roleZh: '四枚螺栓锁紧盒体四角。拆解时先旋松螺栓，再分离各层。',
      roleEn: 'Loosen the four captive bolts before separating the layers.'
    }
  ]

  return {
    index: idx,
    code: meta.code,
    zh: meta.zh,
    en: meta.en,
    variantBadge,
    ...specs[idx]
  }
}

export type SectionalSeparateMode = 'inspect' | 'single' | 'unbox'

const MODE_MAX_SEPARATION: Record<SectionalSeparateMode, number> = {
  inspect: 0.48,
  single: 0.64,
  unbox: 0.34
}

export function isHighDetailSkin(skin: CaseSkinId): skin is HighDetailSkin {
  return (
    skin === 'aare-archive' ||
    skin === 'aare-blackout' ||
    skin === 'aare-rhine' ||
    skin === 'aare-v3-archive' ||
    skin === 'aare-v3-blackout' ||
    skin === 'aare-v3-rhine'
  )
}

export function resolveSectionalVariant(skin: CaseSkinId): SectionalVariant {
  return skin === 'aare-v3-archive' ||
    skin === 'aare-v3-blackout' ||
    skin === 'aare-v3-rhine'
    ? 'v3'
    : 'v4'
}

export function resolveBaseSkin(skin: CaseSkinId): BaseCaseSkinId {
  if (skin === 'aare-archive' || skin === 'aare-v3-archive') return 'archive'
  if (skin === 'aare-blackout' || skin === 'aare-v3-blackout') return 'blackout'
  if (skin === 'aare-rhine' || skin === 'aare-v3-rhine') return 'rhine'
  return skin
}

export function clampExplodeProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

export function computeSectionalSeparate(
  progress: number,
  mode: SectionalSeparateMode
): number {
  return clampExplodeProgress(progress) * MODE_MAX_SEPARATION[mode]
}

function easeInOutCubic(x: number): number {
  const c = clampExplodeProgress(x)
  return c < 0.5 ? 4 * c * c * c : 1 - ((-2 * c + 2) ** 3) / 2
}

/**
 * Computes per-layer opacity for the 9-part sectional case during 03 VIEWER unboxing:
 * - Front layers (6: Aperture bezel, 7: Optical laminate, 8: Captive locks) clear cleanly
 *   between t = 0.40 and t = 0.60 so the extracted aspect-locked photo plane never collides
 *   with or sits behind semi-transparent front glazing.
 * - Rear/internal chassis layers (0..5) remain solid while separating behind the photo and
 *   fade smoothly alongside `shellOpacity` as the photo takes center stage.
 */
export function computeUnboxSectionalLayerOpacity(
  tNorm: number,
  layerIndex: number,
  shellOpacity: number
): number {
  const t = clampExplodeProgress(tNorm)
  const baseShell = clampExplodeProgress(shellOpacity)
  if (layerIndex >= 6) {
    const frontClear = 1 - easeInOutCubic((t - 0.40) / (0.60 - 0.40))
    return frontClear * baseShell
  }
  return baseShell
}

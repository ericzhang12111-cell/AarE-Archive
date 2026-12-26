import type {
  CaseSkinId, HoverMode, LightKind, RenderQualityId, RoomLightId, RoomSurfaceId, StudioPresetId
} from './types.ts'

// Only presentation varies by language. Preset IDs, imported names and shader
// parameters remain identical when switching locale.
interface Description {
  label: string
  shortLabel: string
  note: string
}

export const zhQuality: Record<RenderQualityId, Description> = {
  balanced: {
    label: '均衡 · 节能', shortLabel: '均衡',
    note: '1.5× DPR · 无 MSAA · 1024 阴影 · 16 点散景 · 半分辨率光晕'
  },
  high: {
    label: '高 · 影棚', shortLabel: '高',
    note: '2× DPR · 4× MSAA · 2048 阴影 · GTAO · 32 点散景'
  },
  ultra: {
    label: '极致 · 电影', shortLabel: '极致',
    note: '2× DPR · 4× MSAA · 4096 阴影 · 全分辨率 GTAO · 48 点散景与全分辨率光晕'
  }
}

export const zhStudio: Record<Exclude<StudioPresetId, 'custom'>, Description> = {
  'warm-studio': {
    label: '暖调影棚 · L3', shortLabel: '暖调',
    note: '米色哑光树脂配深接触阴影，暖光透过表层，长焦虚化柔和。'
  },
  'cream-polymer': {
    label: '奶油树脂 · 次表面散射', shortLabel: '奶油',
    note: '琥珀色地面反光透过半透明奶油色外壳，背景柔和散焦。'
  },
  'rhine-lab': {
    label: 'RHINE LAB · 洁净室', shortLabel: 'RHINE',
    note: '暖灰磨砂树脂，象牙白柔光与白色索引板。'
  },
  'white-gallery': {
    label: 'ARCHIVE · 白色展厅 L2', shortLabel: '白色展厅',
    note: '展厅轨道灯照亮象牙白丝哑外壳，接触阴影勾勒盒体轮廓。'
  },
  'blackout-rim': {
    label: 'BLACKOUT · 轮廓光 L5', shortLabel: 'BLACKOUT',
    note: '暖黑背景下，香槟色轮廓光勾勒炭黑阳极氧化金属。'
  },
  'obsidian-warm': {
    label: 'BLACKOUT · 暖光 L1', shortLabel: '暖黑 L1',
    note: '2900 K 侧光照亮古铜色氧化边缘，琥珀色光线掠过地面。'
  },
  'clear-glass': {
    label: '光学玻璃 · 焦散', shortLabel: '玻璃',
    note: '高光半透明外壳折射金色光纹，背景呈现柔亮的散景。'
  }
}

export const zhSkins: Record<CaseSkinId, Description> = {
  archive: {
    label: 'ARCHIVE · 丝哑白', shortLabel: 'ARCHIVE',
    note: '原版白色丝哑外壳，配细刻度、斜通风口与嵌入式橙色角标。'
  },
  blackout: {
    label: 'BLACKOUT · 阳极氧化铝', shortLabel: 'BLACKOUT',
    note: '原版黑色阳极氧化铝，亮黑包边、等高线纹理与状态灯。'
  },
  rhine: {
    label: 'RHINE LAB · 原版', shortLabel: 'RHINE LAB',
    note: '磨砂琼脂玻璃，左侧白色标签，右侧透窗与外露角螺钉。'
  },
  frost: {
    label: 'FROST · 奶油树脂', shortLabel: 'FROST',
    note: '暖奶油色半透明树脂将地面的反射光柔和散开。'
  },
  marble: {
    label: 'MARBLE · 岩石标本', shortLabel: 'MARBLE',
    note: '暖色纹理大理石框架，象牙白树脂包边与橙色顶部索引片。'
  },
  'aare-archive': {
    label: 'AarE V4 · ARCHIVE', shortLabel: 'V4 白色',
    note: '九层丝哑 ABS 机身，钛紧固件、光学玻璃与内置电路板。'
  },
  'aare-blackout': {
    label: 'AarE V4 · BLACKOUT', shortLabel: 'V4 黑色',
    note: '九层阳极氧化铝外壳，拉丝钢饰边、等高线索引与电路板。'
  },
  'aare-rhine': {
    label: 'AarE V4 · RHINE LAB', shortLabel: 'V4 实验室',
    note: '九层琼脂质感磨砂外壳，半透明边框、RL 001 模块与散热片。'
  },
  'aare-v3-archive': {
    label: 'AarE V3 · ARCHIVE', shortLabel: 'V3 白色',
    note: '九层丝哑 ABS 盒体，琥珀色索引灯、边框标记与侧边嵌条。'
  },
  'aare-v3-blackout': {
    label: 'AarE V3 · BLACKOUT', shortLabel: 'V3 黑色',
    note: '九层阳极氧化铝盒体，琥珀色索引灯、角标与侧边嵌条。'
  },
  'aare-v3-rhine': {
    label: 'AarE V3 · RHINE LAB', shortLabel: 'V3 实验室',
    note: '九层琼脂质感磨砂盒体，琥珀色状态灯、钛边框卡扣与 RL 001 索引卡。'
  }
}

export const zhSurface: Record<RoomSurfaceId, string> = {
  white: '白色', cream: '奶油色', blackout: '黑色', 'rhine-lab': 'RHINE LAB'
}

export const zhLight: Record<RoomLightId, string> = {
  'warm-key': 'L1 · 暖色主光', 'top-light': 'L2 · 顶光', backlight: 'L3 · 逆光',
  'two-tone': 'L5 · 双色光', softbox: 'L6 · 柔光箱', 'floor-glow': 'PV · 地面辉光', custom: '自定义灯组'
}

export const zhLightKind: Record<LightKind, string> = {
  area: '柔光箱', spot: '聚光灯', point: '点光源', directional: '平行光'
}

export const zhHover: Record<HoverMode, string> = {
  outline: '描边', label: '标签', none: '关闭'
}

import { PRESETS } from './editRecipe.ts'
import type { AppLocale } from '../settings/settingsStore.ts'
import type { EditPreset, PlateTemplateId, PlateTone } from './types.ts'

// Keep preset IDs and printed film stock names independent from the interface language.
const filters: Record<EditPreset, [string, string]> = {
  original: ['原图', '保留原始色彩和明暗层次'],
  'swiss-mono': ['瑞士黑白', '银盐相纸的细腻灰阶'],
  'warm-film': ['暖色胶片', '钨丝灯下的琥珀暖调'],
  'cold-lab': ['冷调实验室', '荧光灯下的冷青色调'],
  'high-contrast': ['高对比', '强化画面明暗层次'],
  'ef-bright': ['明亮', '提亮中间调，画面轻盈通透'],
  'ef-cool': ['冷调', '深蓝阴影，清冷的蓝色基调'],
  'ef-refreshing': ['清新', '水青色与薄荷绿交织的夏日光感'],
  'ef-dark': ['暗色', '压低暗部，保留工业质感'],
  'ef-monochrome': ['黑白', '纪实摄影的银灰影调'],
  'ef-spring': ['春', '暖金色日光下的鲜绿'],
  'ef-thespian': ['文艺', '橄榄绿阴影与聚光灯般的高光'],
  'ef-teal-orange': ['蓝橙', '青蓝暗部与暖色肤色形成对比'],
  'ef-black-gold': ['黑金', '深黑阴影与琥珀色高光'],
  'ef-warm': ['温暖', '高对比阳光与柔和暗角'],
  'ef-pale': ['苍白', '暮色蓝灰与镜头暗角'],
  'ef-film-stock': ['胶片', '暖棕色光晕和柔和的高光过渡'],
  'ef-hues-of-hope': ['希望色彩', '银灰底色中保留天蓝'],
  'ef-sanguine-recall': ['血忆', '在深色灰阶中保留绯红'],
  'ef-wuling': ['武陵印象', '水墨般的雾绿与柔和青色'],
  'ef-golden-sunset': ['金色黄昏', '落日暖光与暮色钴蓝']
}

export function filterText(id: EditPreset, locale: AppLocale) {
  if (locale === 'zh') return { label: filters[id][0], note: filters[id][1] }
  return { label: PRESETS[id].label.split(' · ')[0], note: PRESETS[id].note }
}

export const templateText: Record<PlateTemplateId, [string, string]> = {
  'aare-bottom': ['底部铭牌', '在下方留白处标注拍摄信息与色板'],
  'swiss-margin': ['画廊宽边', '宽边画框，左右分列简短图注'],
  'lab-sidecar': ['实验室档案', '沿侧边竖排档案与镜头信息'],
  'contact-card': ['胶片印样', '带定位标记的暗房样片']
}

export const paperText: Record<PlateTone, string> = {
  paper: '暖白', carbon: '炭黑', cleanroom: '冷白'
}

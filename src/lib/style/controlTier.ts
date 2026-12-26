export type StyleControlTier = 'basic' | 'advanced'

export const STYLE_TIER_STORAGE_KEY = 'rhine.stage1.styleControlTier.v1'

export function loadStyleControlTier(storage?: Pick<Storage, 'getItem'> | null): StyleControlTier {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!target) return 'basic'
  try {
    return target.getItem(STYLE_TIER_STORAGE_KEY) === 'advanced' ? 'advanced' : 'basic'
  } catch {
    return 'basic'
  }
}

export function saveStyleControlTier(
  tier: StyleControlTier,
  storage?: Pick<Storage, 'setItem'> | null
): StyleControlTier {
  const normalized: StyleControlTier = tier === 'advanced' ? 'advanced' : 'basic'
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (target) {
    try {
      target.setItem(STYLE_TIER_STORAGE_KEY, normalized)
    } catch {
      // ignore storage quota errors
    }
  }
  return normalized
}

export type AppLocale = 'zh' | 'en'

export interface AppSettings {
  version: 1
  locale: AppLocale
  albumSlideshow: boolean
  unboxOnOpen: boolean
  globalGrain: boolean
  closeToTray: boolean
}

export const APP_SETTINGS_STORAGE_KEY = 'rhine.stage1.appSettings.v1'

export const DEFAULT_APP_SETTINGS: AppSettings = {
  version: 1,
  locale: 'zh',
  albumSlideshow: false,
  unboxOnOpen: true,
  globalGrain: true,
  closeToTray: false
}

export function createDefaultAppSettings(): AppSettings {
  return { ...DEFAULT_APP_SETTINGS }
}

export function sanitizeAppSettings(raw: unknown): AppSettings {
  if (!raw || typeof raw !== 'object') return createDefaultAppSettings()
  const r = raw as Record<string, unknown>
  return {
    version: 1,
    locale: r.locale === 'en' || r.locale === 'zh' ? r.locale : DEFAULT_APP_SETTINGS.locale,
    albumSlideshow:
      typeof r.albumSlideshow === 'boolean' ? r.albumSlideshow : DEFAULT_APP_SETTINGS.albumSlideshow,
    unboxOnOpen:
      typeof r.unboxOnOpen === 'boolean' ? r.unboxOnOpen : DEFAULT_APP_SETTINGS.unboxOnOpen,
    globalGrain:
      typeof r.globalGrain === 'boolean' ? r.globalGrain : DEFAULT_APP_SETTINGS.globalGrain,
    closeToTray:
      typeof r.closeToTray === 'boolean' ? r.closeToTray : DEFAULT_APP_SETTINGS.closeToTray
  }
}

export function loadAppSettings(storage?: Pick<Storage, 'getItem'> | null): AppSettings {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return createDefaultAppSettings()
  try {
    const raw = store.getItem(APP_SETTINGS_STORAGE_KEY)
    if (!raw) return createDefaultAppSettings()
    return sanitizeAppSettings(JSON.parse(raw))
  } catch {
    return createDefaultAppSettings()
  }
}

export function saveAppSettings(
  next: AppSettings,
  storage?: Pick<Storage, 'setItem'> | null
): AppSettings {
  const clean = sanitizeAppSettings(next)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage quota errors
    }
  }
  return clean
}

export function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let val = bytes / 1024
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx += 1
  }
  return `${val >= 100 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`
}

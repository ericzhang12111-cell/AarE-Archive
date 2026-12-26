export type GridPageSize = 12 | 24 | 48 | 96 | 'all'
export type GridColumns = 'auto' | 3 | 4 | 6 | 8

export const GRID_PREFS_STORAGE_KEY = 'rhine.stage1.gridPrefs.v1'

export const DB_ROW_HEIGHT = 38
export const GRID_GAP = 14

/** Visible items plus three rows either side. Fixed pitches keep the scroll
 * thumb stable even when a cover finishes decoding or a long title arrives. */
export function visibleRange(total: number, top: number, height: number, pitch: number, columns = 1) {
  const rows = Math.ceil(total / columns)
  const visible = Math.max(1, Math.ceil(height / pitch))
  const first = Math.min(Math.max(0, rows - visible), Math.max(0, Math.floor(top / pitch)))
  const from = Math.max(0, first - 3)
  const to = Math.min(rows, first + visible + 4)
  return {
    start: from * columns, end: Math.min(total, to * columns),
    before: from * pitch, after: (rows - to) * pitch
  }
}

export function gridMetrics(width: number, columns: GridColumns) {
  const count = columns === 'auto' ? Math.max(1, Math.floor((width + GRID_GAP) / (196 + GRID_GAP))) : columns
  const widthPerCard = Math.floor((width - (count - 1) * GRID_GAP) / count)
  return { columns: count, pitch: Math.max(148, widthPerCard + 69) + GRID_GAP }
}

export const GRID_PAGE_SIZE_OPTIONS: readonly GridPageSize[] = [12, 24, 48, 96, 'all']
export const GRID_COLUMNS_OPTIONS: readonly GridColumns[] = ['auto', 3, 4, 6, 8]

export interface GridViewPrefs {
  pageSize: GridPageSize
  columns: GridColumns
}

export const DEFAULT_GRID_VIEW_PREFS: GridViewPrefs = {
  pageSize: 24,
  columns: 'auto'
}

export interface GridPaginationResult<T> {
  items: T[]
  page: number
  totalPages: number
  startIndex: number
  endIndex: number
  totalItems: number
}

export function sanitizeGridViewPrefs(raw: unknown): GridViewPrefs {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_GRID_VIEW_PREFS }
  const r = raw as Record<string, unknown>
  const pageSize: GridPageSize =
    r.pageSize === 12 || r.pageSize === 24 || r.pageSize === 48 || r.pageSize === 96 || r.pageSize === 'all'
      ? r.pageSize
      : DEFAULT_GRID_VIEW_PREFS.pageSize
  const columns: GridColumns =
    r.columns === 'auto' || r.columns === 3 || r.columns === 4 || r.columns === 6 || r.columns === 8
      ? r.columns
      : DEFAULT_GRID_VIEW_PREFS.columns
  return { pageSize, columns }
}

export function loadGridViewPrefs(storage?: Pick<Storage, 'getItem'> | null): GridViewPrefs {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return { ...DEFAULT_GRID_VIEW_PREFS }
  try {
    const raw = store.getItem(GRID_PREFS_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_GRID_VIEW_PREFS }
    return sanitizeGridViewPrefs(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_GRID_VIEW_PREFS }
  }
}

export function saveGridViewPrefs(
  prefs: GridViewPrefs,
  storage?: Pick<Storage, 'setItem'> | null
): GridViewPrefs {
  const clean = sanitizeGridViewPrefs(prefs)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(GRID_PREFS_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore quota/private storage errors
    }
  }
  return clean
}

export function paginateItems<T>(
  items: readonly T[],
  requestedPage: number,
  pageSize: GridPageSize
): GridPaginationResult<T> {
  const totalItems = items.length
  if (totalItems === 0 || pageSize === 'all') {
    return {
      items: items.slice(),
      page: 1,
      totalPages: 1,
      startIndex: 0,
      endIndex: totalItems,
      totalItems
    }
  }

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize))
  const page = Math.min(totalPages, Math.max(1, Math.floor(requestedPage || 1)))
  const startIndex = (page - 1) * pageSize
  const endIndex = Math.min(totalItems, startIndex + pageSize)
  return {
    items: items.slice(startIndex, endIndex),
    page,
    totalPages,
    startIndex,
    endIndex,
    totalItems
  }
}

export function buildPaginationWindow(
  current: number,
  total: number
): Array<number | 'ellipsis'> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1)
  }
  const out: Array<number | 'ellipsis'> = [1]
  const left = Math.max(2, current - 1)
  const right = Math.min(total - 1, current + 1)
  if (left > 2) out.push('ellipsis')
  for (let p = left; p <= right; p++) {
    out.push(p)
  }
  if (right < total - 1) out.push('ellipsis')
  out.push(total)
  return out
}

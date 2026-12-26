import type { ArchiveFilter, ArchiveLayout, ArchiveSort, ArchiveSortDir } from '../archive/caseAdapter.ts'

export interface SessionViewState {
  version: 1
  browseMode: 'items' | 'groups'
  archiveLayout: ArchiveLayout
  archiveFilter: ArchiveFilter
  archiveSort: ArchiveSort
  archiveSortDir: ArchiveSortDir
}

export const SESSION_STATE_STORAGE_KEY = 'rhine.stage1.session.v1'

export const DEFAULT_SESSION_STATE: SessionViewState = {
  version: 1,
  browseMode: 'items',
  archiveLayout: 'room',
  archiveFilter: 'all',
  archiveSort: 'archiveNo',
  archiveSortDir: 'asc'
}

const VALID_FILTERS = new Set<ArchiveFilter>(['all', 'audio', 'photo', 'video', 'mixed', 'artbook'])
const VALID_LAYOUTS = new Set<ArchiveLayout>(['room', 'grid', 'db'])
const VALID_SORTS = new Set<ArchiveSort>(['archiveNo', 'year', 'title', 'picked', 'itemCount', 'kind', 'online'])

export function createDefaultSessionState(): SessionViewState {
  return { ...DEFAULT_SESSION_STATE }
}

export function sanitizeSessionState(raw: unknown): SessionViewState {
  if (!raw || typeof raw !== 'object') return createDefaultSessionState()
  const r = raw as Record<string, unknown>
  return {
    version: 1,
    browseMode: r.browseMode === 'items' || r.browseMode === 'groups'
      ? r.browseMode
      : DEFAULT_SESSION_STATE.browseMode,
    archiveLayout: typeof r.archiveLayout === 'string' && VALID_LAYOUTS.has(r.archiveLayout as ArchiveLayout)
      ? (r.archiveLayout as ArchiveLayout)
      : DEFAULT_SESSION_STATE.archiveLayout,
    archiveFilter: typeof r.archiveFilter === 'string' && VALID_FILTERS.has(r.archiveFilter as ArchiveFilter)
      ? (r.archiveFilter as ArchiveFilter)
      : DEFAULT_SESSION_STATE.archiveFilter,
    archiveSort: typeof r.archiveSort === 'string' && VALID_SORTS.has(r.archiveSort as ArchiveSort)
      ? (r.archiveSort as ArchiveSort)
      : DEFAULT_SESSION_STATE.archiveSort,
    archiveSortDir: r.archiveSortDir === 'asc' || r.archiveSortDir === 'desc'
      ? r.archiveSortDir
      : DEFAULT_SESSION_STATE.archiveSortDir
  }
}

export function loadSessionState(storage?: Pick<Storage, 'getItem'> | null): SessionViewState {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (!store) return createDefaultSessionState()
  try {
    const raw = store.getItem(SESSION_STATE_STORAGE_KEY)
    if (!raw) return createDefaultSessionState()
    return sanitizeSessionState(JSON.parse(raw))
  } catch {
    return createDefaultSessionState()
  }
}

export function saveSessionState(
  next: SessionViewState,
  storage?: Pick<Storage, 'setItem'> | null
): SessionViewState {
  const clean = sanitizeSessionState(next)
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null)
  if (store) {
    try {
      store.setItem(SESSION_STATE_STORAGE_KEY, JSON.stringify(clean))
    } catch {
      // ignore storage quota errors
    }
  }
  return clean
}

export function patchSessionState(
  partial: Partial<SessionViewState>,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
): SessionViewState {
  const cur = loadSessionState(storage)
  return saveSessionState({ ...cur, ...partial, version: 1 }, storage)
}

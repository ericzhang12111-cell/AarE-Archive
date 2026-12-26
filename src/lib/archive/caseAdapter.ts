import type { CaseSummary } from '../../shared/ipc.ts'

export type ArchiveFilter = 'all' | CaseSummary['kind']
export type ArchiveSort = 'archiveNo' | 'title' | 'kind' | 'itemCount' | 'picked' | 'year' | 'online'
export type ArchiveSortDir = 'asc' | 'desc'
export type ArchiveLayout = 'room' | 'grid' | 'db'
export type ArchiveOrigin = 'picked' | 'custom' | 'folder' | 'item'

export interface ArchiveCaseNode {
  caseId: string
  archiveNo: string
  title: string
  kind: CaseSummary['kind']
  kindLabel: string
  origin: ArchiveOrigin
  originLabel: string
  aspectRatio: number
  resolvedShell: 'rhine' | 'lab'
  coverUrl?: string
  itemCount: number
  pickedCount: number
  year?: number
  online: boolean
}

export interface ArchiveStats {
  totalCases: number
  onlineCases: number
  offlineCases: number
  totalItems: number
  totalPicked: number
  byKind: Record<CaseSummary['kind'], number>
}

const KIND_ASPECT: Record<CaseSummary['kind'], number> = {
  audio: 1.0,
  photo: 1.24,
  video: 1.45,
  mixed: 1.08,
  artbook: 0.84
}

const KIND_LABELS: Record<CaseSummary['kind'], string> = {
  audio: 'AUDIO',
  photo: 'PHOTO',
  video: 'VIDEO',
  mixed: 'MIXED',
  artbook: 'ARTBOOK'
}
const KIND_ZH: Record<CaseSummary['kind'], string> = {
  audio: '音频', photo: '照片', video: '视频', mixed: '混合', artbook: '画册'
}
const ORIGIN_ZH: Record<ArchiveOrigin, string> = {
  picked: '收藏', custom: '自建', folder: '目录', item: '单项'
}
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function resolveCaseOrigin(caseId: string): { origin: ArchiveOrigin; originLabel: string } {
  if (caseId === '1') return { origin: 'picked', originLabel: 'PICKED' }
  if (caseId.startsWith('item:')) return { origin: 'item', originLabel: 'ITEM' }
  if (caseId.startsWith('dir:')) return { origin: 'folder', originLabel: 'ALBUM' }
  return { origin: 'custom', originLabel: 'CUSTOM' }
}

export function toArchiveNode(summary: CaseSummary, locale: 'zh' | 'en' = 'en'): ArchiveCaseNode {
  const { origin, originLabel } = resolveCaseOrigin(summary.caseId)
  return {
    caseId: summary.caseId,
    archiveNo: summary.archiveNo,
    title: summary.title,
    kind: summary.kind,
    kindLabel: locale === 'zh' ? KIND_ZH[summary.kind] : KIND_LABELS[summary.kind] ?? 'ARCHIVE',
    origin,
    originLabel: locale === 'zh' ? ORIGIN_ZH[origin] : originLabel,
    aspectRatio: KIND_ASPECT[summary.kind] ?? 1.08,
    resolvedShell: summary.caseStyle ?? 'rhine',
    coverUrl: summary.coverUrl,
    itemCount: summary.itemCount,
    pickedCount: summary.pickedCount,
    year: summary.year,
    online: summary.online
  }
}

export function defaultSortDir(sort: ArchiveSort): ArchiveSortDir {
  return sort === 'year' || sort === 'picked' || sort === 'itemCount' || sort === 'online' ? 'desc' : 'asc'
}

export function filterAndSortCases(
  cases: CaseSummary[],
  filter: ArchiveFilter,
  sort: ArchiveSort,
  query = '',
  sortDir?: ArchiveSortDir
): CaseSummary[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const filtered = cases.filter((c) => {
    if (filter !== 'all' && c.kind !== filter) return false
    if (!words.length) return true
    const haystack = [c.title, c.archiveNo, c.kind, KIND_ZH[c.kind], c.artist, c.subtitle, c.year].join(' ').toLowerCase()
    return words.every((word) => haystack.includes(word))
  })

  const dirMul = (sortDir ?? defaultSortDir(sort)) === 'desc' ? -1 : 1

  return filtered.sort((a, b) => {
    let cmp = 0
    if (sort === 'title') cmp = natural.compare(a.title, b.title)
    else if (sort === 'kind') cmp = a.kind.localeCompare(b.kind)
    else if (sort === 'itemCount') cmp = a.itemCount - b.itemCount
    else if (sort === 'year') cmp = (a.year ?? 0) - (b.year ?? 0)
    else if (sort === 'picked') cmp = a.pickedCount - b.pickedCount
    else if (sort === 'online') cmp = Number(a.online) - Number(b.online)
    else cmp = natural.compare(a.archiveNo, b.archiveNo)

    if (cmp !== 0) return cmp * dirMul
    return natural.compare(a.archiveNo, b.archiveNo)
  })
}

export function summarizeArchive(cases: CaseSummary[]): ArchiveStats {
  const byKind: Record<CaseSummary['kind'], number> = {
    audio: 0,
    photo: 0,
    video: 0,
    mixed: 0,
    artbook: 0
  }
  let onlineCases = 0
  let totalItems = 0
  let totalPicked = 0

  for (const c of cases) {
    if (c.online) onlineCases++
    totalItems += Math.max(0, c.itemCount)
    totalPicked += Math.max(0, c.pickedCount)
    byKind[c.kind] = (byKind[c.kind] ?? 0) + 1
  }

  const pickedBox = cases.find((c) => c.caseId === '1')
  if (pickedBox) {
    totalPicked = Math.max(0, pickedBox.itemCount)
  }

  return {
    totalCases: cases.length,
    onlineCases,
    offlineCases: cases.length - onlineCases,
    totalItems,
    totalPicked,
    byKind
  }
}

import type { CaseSummary } from '../../shared/ipc.ts'
import type { Row } from '../../shared/library.ts'
import type { AppLocale } from '../settings/settingsStore.ts'

export type SearchCategory = 'all' | 'cases' | 'audio' | 'photo' | 'video' | 'picked'

export interface GlobalSearchHit {
  hitId: string
  source: 'case' | 'row'
  caseId: string
  itemId: number | null
  archiveNo: string
  title: string
  subtitle: string
  kind: 'audio' | 'photo' | 'video' | 'mixed' | 'artbook'
  coverUrl?: string
  online: boolean
  picked: boolean
  year?: number
  score: number
}

const zhKinds: Record<GlobalSearchHit['kind'], string> = {
  audio: '音频', photo: '照片', video: '视频', mixed: '混合', artbook: '画册'
}

export function hitKindLabel(hit: GlobalSearchHit, locale: AppLocale): string {
  const kind = locale === 'zh' ? zhKinds[hit.kind] : hit.kind.toUpperCase()
  return hit.source === 'case' ? kind : `${locale === 'zh' ? '库' : 'DB'}·${kind}`
}

function compareHits(a: GlobalSearchHit, b: GlobalSearchHit) {
  return b.score - a.score || a.archiveNo.localeCompare(b.archiveNo)
}

function filenameOnly(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

function scoreText(needle: string, primary: string, secondary: string, archiveNo: string): number {
  if (!needle) return 10
  const p = primary.toLowerCase()
  const s = secondary.toLowerCase()
  const a = archiveNo.toLowerCase()
  if (a === needle) return 120
  if (p === needle) return 110
  if (p.startsWith(needle)) return 90
  if (a.includes(needle)) return 80
  if (p.includes(needle)) return 70
  if (s.startsWith(needle)) return 55
  if (s.includes(needle)) return 40
  if (needle.includes(' ')) {
    const fields = [p, s, a]
    if (needle.split(/\s+/).every(word => fields.some(field => field.includes(word)))) return 35
  }
  return 0
}

export function searchLocalCases(
  groupCases: CaseSummary[],
  itemCases: CaseSummary[],
  query: string,
  category: SearchCategory,
  limit = 24,
  locale: AppLocale = 'en'
): GlobalSearchHit[] {
  const needle = query.trim().toLowerCase()
  const max = Number.isNaN(limit) ? 24 : Math.max(1, Math.floor(limit))
  const seenCaseIds = new Set<string>()
  const out: GlobalSearchHit[] = []

  const pushCase = (c: CaseSummary, sourceKind: 'group' | 'item') => {
    if (seenCaseIds.has(c.caseId)) return
    const isCaseGroup = sourceKind === 'group'
    const isPicked = c.caseId === '1' || c.pickedCount > 0
    if (category === 'cases' && !isCaseGroup) return
    if (category === 'picked' && !isPicked) return
    if ((category === 'audio' || category === 'photo' || category === 'video') && c.kind !== category) {
      return
    }
    const metadata = [c.subtitle, c.artist, c.year ? String(c.year) : ''].filter(Boolean)
    // Match either vocabulary regardless of which UI language is active.
    const count = `${c.itemCount} ${c.itemCount === 1 ? 'ITEM' : 'ITEMS'}`
    const zhCount = `${c.itemCount} 项`
    const s = needle
      ? scoreText(needle, c.title, `${[...metadata, count].join(' · ')} ${zhCount} ${c.kind} ${zhKinds[c.kind]}`, c.archiveNo)
      : 10
    if (needle && s === 0) return

    seenCaseIds.add(c.caseId)
    const parsedNum = c.caseId.startsWith('item:') ? Number(c.caseId.slice(5)) : null
    const hit: GlobalSearchHit = {
      hitId: `case:${c.caseId}`,
      source: 'case',
      caseId: c.caseId,
      itemId: parsedNum && Number.isSafeInteger(parsedNum) ? parsedNum : null,
      archiveNo: c.archiveNo,
      title: c.title,
      subtitle: [...metadata, locale === 'zh' ? zhCount : count].join(' · '),
      kind: c.kind,
      coverUrl: c.coverUrl,
      online: c.online,
      picked: isPicked,
      year: c.year,
      score: s + (isCaseGroup ? 12 : 4) + (c.online ? 3 : 0)
    }
    // The dialog only shows a few dozen results. Keep a sorted shortlist
    // instead of sorting the whole library on each keystroke.
    if (out.length >= max && compareHits(out[out.length - 1], hit) <= 0) return
    let low = 0
    let high = out.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (compareHits(out[mid], hit) <= 0) low = mid + 1
      else high = mid
    }
    out.splice(low, 0, hit)
    if (out.length > max) out.pop()
  }

  for (const g of groupCases) pushCase(g, 'group')
  if (category !== 'cases') {
    for (const it of itemCases) pushCase(it, 'item')
  }
  return out
}

export function mergeSearchHits(
  caseHits: GlobalSearchHit[],
  rows: Row[],
  query: string,
  category: SearchCategory,
  limit = 40
): GlobalSearchHit[] {
  const needle = query.trim().toLowerCase()
  const out = [...caseHits]
  const seenItemCaseIds = new Set(caseHits.map((h) => h.caseId))

  if (category !== 'cases') {
    for (const r of rows) {
      const caseId = `item:${r.id}`
      if (seenItemCaseIds.has(caseId)) continue
      const kind: GlobalSearchHit['kind'] =
        r.kind === 'audio' || r.kind === 'photo' || r.kind === 'video' ? r.kind : 'mixed'
      if (category === 'picked' && !r.picked) continue
      if ((category === 'audio' || category === 'photo' || category === 'video') && kind !== category) {
        continue
      }

      const title = r.title || filenameOnly(r.path)
      const metaParts = [
        r.isCueTrack ? 'CUE' : '',
        r.artist ?? '',
        r.album ?? '',
        r.camera ?? '',
        r.year ? String(r.year) : '',
        r.path
      ].filter(Boolean)
      const subtitle = metaParts.join(' · ')
      const archiveNo = `ITM-${String(r.id).padStart(5, '0')}`
      const s = scoreText(needle, title, subtitle, archiveNo)
      if (needle && s === 0) continue

      seenItemCaseIds.add(caseId)
      out.push({
        hitId: `row:${r.id}`,
        source: 'row',
        caseId,
        itemId: r.id,
        archiveNo,
        title,
        subtitle,
        kind,
        online: r.online,
        picked: r.picked,
        year: r.year,
        score: s + (r.online ? 2 : -5)
      })
    }
  }

  out.sort(compareHits)
  return out.slice(0, Math.max(1, limit))
}

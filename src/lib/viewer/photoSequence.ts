import type { CaseDetail, CaseSummary } from '../../shared/ipc.ts'
import type { PhotoViewItem } from './types.ts'

// Only the current file gets a full media grant via library_get_case.
// The rest of the rail uses the archive's existing thumbnail URLs.
export type FilmItem = Pick<PhotoViewItem, 'itemId' | 'title' | 'kind' | 'thumbUrl' | 'online' | 'picked'> & {
  url?: string
}

export interface PhotoSequence {
  rows: readonly FilmItem[]
  index: number
}

export function createPhotoSequence(cases: readonly CaseSummary[], caseId: string): PhotoSequence | null {
  if (!caseId.startsWith('item:')) return null
  const rows: FilmItem[] = []
  let index = -1
  for (const c of cases) {
    if (c.kind !== 'photo' || !c.online || !/^item:[1-9]\d*$/.test(c.caseId)) continue
    if (c.caseId === caseId) index = rows.length
    const thumbUrl = c.coverUrl?.replace(/(\/thumb\/cover-[\w-]+\?w=)960(?=&|$)/, (_, prefix) => prefix + '360')
    rows.push({ itemId: c.caseId.slice(5), title: c.title, kind: 'photo', thumbUrl, online: true, picked: c.pickedCount > 0 })
  }
  return index < 0 || rows.length < 2 ? null : { rows, index }
}

export function matchesSequencePhoto(detail: CaseDetail, itemId: string): boolean {
  const item = detail.visualItems[0]
  return detail.summary.caseId === 'item:' + itemId && detail.visualItems.length === 1 &&
    item.itemId === itemId && item.kind === 'photo' && item.online && Boolean(item.url)
}

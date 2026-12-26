export interface ManifestItemMeta {
  id: string
  name: string
  kind: 'photo' | 'audio' | 'video' | 'unknown'
}

export interface ManifestSummary {
  total: number
  photoCount: number
  audioCount: number
  videoCount: number
  inferredKind: 'photo' | 'audio' | 'video' | 'mixed' | 'empty'
  soundtrackReady: boolean
  coverItemId: string | null
}

export function isEditableCustomCaseId(caseId: string | null | undefined): boolean {
  return Boolean(caseId && /^\d+$/.test(caseId) && caseId !== '1')
}

export function isFolderCaseId(caseId: string | null | undefined): boolean {
  return Boolean(caseId?.startsWith('dir:'))
}

export function normalizeMediaKind(kind: string | undefined): 'photo' | 'audio' | 'video' | 'unknown' {
  if (kind === 'photo' || kind === 'audio' || kind === 'video') return kind
  return 'unknown'
}

export function summarizeManifest(
  order: readonly string[],
  kinds: Record<string, string | undefined>
): ManifestSummary {
  let photoCount = 0
  let audioCount = 0
  let videoCount = 0
  let firstPhoto: string | null = null
  let firstVideo: string | null = null
  let firstAudio: string | null = null

  for (const id of order) {
    const k = normalizeMediaKind(kinds[id])
    if (k === 'photo') {
      photoCount++
      if (!firstPhoto) firstPhoto = id
    } else if (k === 'audio') {
      audioCount++
      if (!firstAudio) firstAudio = id
    } else if (k === 'video') {
      videoCount++
      if (!firstVideo) firstVideo = id
    }
  }

  const presentKinds = [photoCount > 0, audioCount > 0, videoCount > 0].filter(Boolean).length
  let inferredKind: ManifestSummary['inferredKind'] = 'empty'
  if (order.length > 0) {
    if (presentKinds > 1) inferredKind = 'mixed'
    else if (photoCount > 0) inferredKind = 'photo'
    else if (audioCount > 0) inferredKind = 'audio'
    else if (videoCount > 0) inferredKind = 'video'
    else inferredKind = 'mixed'
  }

  return {
    total: order.length,
    photoCount,
    audioCount,
    videoCount,
    inferredKind,
    soundtrackReady: photoCount > 0 && audioCount > 0,
    coverItemId: firstPhoto ?? firstVideo ?? firstAudio ?? (order[0] ?? null)
  }
}

export function reorderIds(
  order: readonly string[],
  fromIndex: number,
  toIndex: number
): string[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= order.length ||
    toIndex >= order.length ||
    fromIndex === toIndex
  ) {
    return [...order]
  }
  const next = [...order]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

export function pinItemAsCover(order: readonly string[], itemId: string): string[] {
  const idx = order.indexOf(itemId)
  if (idx <= 0) return [...order]
  return reorderIds(order, idx, 0)
}

export function groupManifestByMedia(
  order: readonly string[],
  kinds: Record<string, string | undefined>
): string[] {
  const photos: string[] = []
  const videos: string[] = []
  const audios: string[] = []
  const others: string[] = []

  for (const id of order) {
    const k = normalizeMediaKind(kinds[id])
    if (k === 'photo') photos.push(id)
    else if (k === 'video') videos.push(id)
    else if (k === 'audio') audios.push(id)
    else others.push(id)
  }
  return [...photos, ...videos, ...audios, ...others]
}

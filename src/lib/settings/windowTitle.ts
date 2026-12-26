export const APP_WINDOW_BASE_TITLE = 'AarE Archive'

export interface WindowTitleInput {
  scene: 'archive' | 'composer' | 'viewer' | 'video' | 'signal' | 'style'
  playing: boolean
  trackTitle?: string | null
  videoTitle?: string | null
  selectedArchiveNo?: string | null
  selectedTitle?: string | null
}

function cleanPart(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

export function formatWindowTitle(input: WindowTitleInput): string {
  const videoTitle = cleanPart(input.videoTitle)
  if (input.scene === 'video' && videoTitle) {
    return `▶ ${videoTitle} — ${APP_WINDOW_BASE_TITLE}`
  }

  const trackTitle = cleanPart(input.trackTitle)
  if (input.playing && trackTitle) {
    return `▶ ${trackTitle} — ${APP_WINDOW_BASE_TITLE}`
  }

  if (input.scene === 'archive' || input.scene === 'viewer') {
    const archiveNo = cleanPart(input.selectedArchiveNo)
    const selectedTitle = cleanPart(input.selectedTitle)
    if (archiveNo && selectedTitle) {
      return `${archiveNo} · ${selectedTitle} — ${APP_WINDOW_BASE_TITLE}`
    }
  }

  return APP_WINDOW_BASE_TITLE
}

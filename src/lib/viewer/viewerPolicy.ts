import type { CaseStyle, PhotoViewItem } from './types.ts'

/**
 * Resolves specimen framing shell with exact Stage 1 precedence:
 * session manual override > frameless ('plain') once case has been unboxed >
 * item-level caseStyle > case fallback > 'plain'.
 */
export function resolveCaseStyle(
  item: PhotoViewItem | null,
  fallbackCaseStyle?: CaseStyle,
  userOverride?: CaseStyle | null,
  unboxed = false
): CaseStyle {
  if (userOverride) return userOverride
  if (unboxed) return 'plain'
  if (item?.caseStyle) return item.caseStyle
  if (fallbackCaseStyle) return fallbackCaseStyle
  return 'plain'
}

/**
 * Gates Edit Mode entry strictly on capability flag and an online photo specimen.
 */
export function canEnterEditMode(
  hasEditCapability: boolean,
  item: PhotoViewItem | null
): boolean {
  return Boolean(hasEditCapability && item && item.kind === 'photo' && item.online)
}

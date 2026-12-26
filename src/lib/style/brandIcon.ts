/**
 * Exact RhinE geometric ∞ Möbius emblem vector artwork & upgraded Windows desktop icon SVG.
 * Mirrors theme/js/lib/emblem.js proportions (lobes centered at x = ±1.42, radius 1.0, crossing gap).
 */

export const RHINE_MOBIUS_STROKE_BACK =
  'M -14.2,-10 A 10,10 0 1,0 -14.2,10 C -9,10 -5,4.2 -2.6,1.8 M 2.6,-1.8 C 5,-4.2 9,-10 14.2,-10 A 10,10 0 1,1 14.2,10'

export const RHINE_MOBIUS_STROKE_FRONT =
  'M -14.2,10 C -9,10 -5,4.2 0,0 C 5,-4.2 9,-10 14.2,-10'

export const RHINE_MOBIUS_FULL =
  'M 0,0 C -5.8,-6.2 -9.4,-10 -14.2,-10 A 10,10 0 1,0 -14.2,10 C -9.4,10 -5.8,6.2 0,0 C 5.8,-6.2 9.4,-10 14.2,-10 A 10,10 0 1,1 14.2,10 C 9.4,10 5.8,6.2 0,0 Z'

export const AARE_BRAND_IDENTITY = {
  wordmark: 'AARE',
  title: 'AARE ARCHIVE',
  subLead: 'TRIBUTARY',
  subStrong: 'TERMINAL',
  ariaLabel: 'AarE Archive Tributary Terminal'
} as const

/**
 * Crisp zero-radius Swiss monolith desktop application icon featuring the RhinE ∞ Möbius ring
 * and #ff7a01 optical signal square — suitable for src-tauri/icons/mark.svg -> .png / .ico.
 */
export const AARE_APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <rect width="128" height="128" fill="#141516"/>
  <rect x="6" y="6" width="116" height="116" fill="none" stroke="#36383b" stroke-width="2"/>
  <path d="M 55 24 L 73 24 L 103 98 L 85 98 L 64 43 L 43 98 L 25 98 Z" fill="#f2f0ea"/>
  <rect x="14" y="62" width="76" height="9" fill="#ff7a01"/>
  <rect x="90" y="62" width="24" height="9" fill="#f2f0ea"/>
  <rect x="102" y="14" width="12" height="12" fill="#ff7a01"/>
  <line x1="14" y1="110" x2="114" y2="110" stroke="#36383b" stroke-width="2"/>
</svg>`

export const RHINE_MOBIUS_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <rect width="128" height="128" fill="#171817"/>
  <rect x="6" y="6" width="116" height="116" fill="none" stroke="#42443e" stroke-width="2"/>
  <path d="M 41 44 A 20 20 0 1 0 41 84 C 50 84 56 75 60 69 M 68 59 C 72 53 78 44 87 44 A 20 20 0 1 1 87 84 C 79 84 73 77 69 71" fill="none" stroke="#b5b6ac" stroke-width="11.5" stroke-linecap="butt"/>
  <path d="M 41 44 C 50 44 57 54 64 64 C 71 74 78 84 87 84" fill="none" stroke="#eeede7" stroke-width="11.5" stroke-linecap="butt"/>
  <path d="M 41 44 C 50 44 57 54 64 64 C 71 74 78 84 87 84" fill="none" stroke="#ff7a01" stroke-width="2.4" stroke-linecap="round"/>
  <rect x="104" y="12" width="12" height="12" fill="#ff7a01"/>
  <line x1="16" y1="108" x2="112" y2="108" stroke="#42443e" stroke-width="2"/>
</svg>`

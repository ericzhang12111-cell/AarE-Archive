// Shared shell colors matching original RhinE theme DESIGN-SPEC §1 (Light Paper / Dark Void).
export const shellColors = {
  light: {
    paper: '#eeede7',
    ink: '#252821',
    inkSoft: '#4d4f49',
    muted: '#63665d',
    mark: '#8d9185',
    lineDim: '#8a8a84',
    lineFaint: '#cacac3',
    line: '#d2d1cb',
    panel: '#f4f3ee',
    panelHi: '#faf9f4',
    caseBg: '#e4e2da',
    well: '#e3e2db'
  },
  dark: {
    paper: '#0b0b0b',
    ink: '#f2f0ea',
    inkSoft: '#bbb9b4',
    muted: '#8c8b88',
    mark: '#8a8984',
    lineDim: '#73726f',
    lineFaint: '#393938',
    line: '#30302f',
    panel: '#111110',
    panelHi: '#181817',
    caseBg: '#1b1b1a',
    well: '#121212'
  },
  accent: '#ff7a01',
  onAccent: '#0b0b0b'
} as const

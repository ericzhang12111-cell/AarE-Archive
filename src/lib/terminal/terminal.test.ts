import test from 'node:test'
import assert from 'node:assert/strict'
import type { CaseSummary } from '../../shared/ipc.ts'
import {
  createStage1BootLines,
  executeStage1Command,
  localizeLine,
  termName,
  queryStage1Cases,
  type TerminalContext
} from './terminalCommands.ts'
import {
  TERMINAL_DISPLAY_FORMATS,
  computeTerminalThemeVars,
  contrastInkFor,
  hexToRgb,
  hsvToRgb,
  isDarkHex,
  isValidDisplayFormat,
  normalizeHex,
  rgbToHex,
  rgbToHsv
} from './terminalTheme.ts'

const SAMPLE_CASES: CaseSummary[] = [
  {
    caseId: 'case-01',
    archiveNo: 'ARC-001',
    title: 'Kyoto Winter Tape',
    kind: 'audio',
    itemCount: 9,
    pickedCount: 3,
    year: 2021,
    online: true
  },
  {
    caseId: 'case-02',
    archiveNo: 'ARC-002',
    title: 'Lunar Plate II',
    kind: 'photo',
    itemCount: 14,
    pickedCount: 5,
    year: 2023,
    online: true
  },
  {
    caseId: 'case-03',
    archiveNo: 'ARC-003',
    title: 'Cold Vault Reel',
    kind: 'video',
    itemCount: 3,
    pickedCount: 1,
    year: 2019,
    online: false
  }
]

function makeCtx(): TerminalContext {
  return {
    cases: SAMPLE_CASES,
    itemCount: 2,
    groupCount: 1,
    selectedCase: SAMPLE_CASES[0],
    selectedDetail: null,
    scene: 'archive',
    archiveLayout: 'room',
    browseMode: 'items',
    theme: 'light',
    playing: false,
    trackTitle: '01 Opening Signal.flac',
    volume: 0.85,
    muted: false,
    native: false
  }
}

test('createStage1BootLines summarizes online/offline counts and runtime mode', () => {
  const lines = createStage1BootLines(makeCtx())
  assert.equal(lines.length, 4)
  assert.match(lines[0].right ?? '', /3 CASES · 2 ONLINE/)
  assert.match(lines[2].right ?? '', /OFFLINE · 1 CACHED/)
  assert.equal(lines[2].redact, true)
})

test('terminal language switches preserve history, commands, user titles and actions', () => {
  const ctx = makeCtx()
  const [boot] = createStage1BootLines(ctx)
  assert.equal(localizeLine(boot, 'zh').right, '3 个档案盒 · 2 个在线')
  assert.equal(localizeLine(boot, 'en').right, '3 CASES · 2 ONLINE')
  const help = executeStage1Command('help', ctx).lines[1]
  assert.match(localizeLine(help, 'zh').left, /^ls /)
  assert.equal(localizeLine(help, 'zh').right, '列出档案盒')
  const stat = executeStage1Command('stat lunar', ctx)
  assert.equal(stat.selectCaseId, 'case-02')
  assert.equal(localizeLine(stat.lines[1], 'zh').left, '标题')
  assert.equal(localizeLine(stat.lines[1], 'zh').right, 'LUNAR PLATE II')
  const audio = executeStage1Command('play lunar', ctx)
  assert.equal(audio.playCaseId, 'case-02')
  assert.equal(localizeLine(audio.lines[0], 'zh').right, '- 播放音频')
  assert.equal(termName('ROOM', 'zh'), '展室')
  assert.equal(termName('room', 'en'), 'ROOM')
  assert.equal(executeStage1Command('preset constructor', ctx).switchStudioPreset, undefined)
})

test('queryStage1Cases supports kind, status, year, picked, and free-text filters', () => {
  assert.deepEqual(
    queryStage1Cases(SAMPLE_CASES, 'kind=photo year>=2022').items.map((c) => c.caseId),
    ['case-02']
  )
  assert.deepEqual(
    queryStage1Cases(SAMPLE_CASES, 'offline').items.map((c) => c.caseId),
    ['case-03']
  )
  assert.deepEqual(
    queryStage1Cases(SAMPLE_CASES, 'picked>=3 lunar').items.map((c) => c.caseId),
    ['case-02']
  )
})

test('executeStage1Command handles ls, find, stat, open, inspect, scene/layout, audio, theme, preset, and clear', () => {
  const ctx = makeCtx()

  const lsOffline = executeStage1Command('ls offline', ctx)
  assert.equal(lsOffline.lines.length, 2)
  assert.equal(lsOffline.lines[1].caseId, 'case-03')

  const found = executeStage1Command('find kind=photo', ctx)
  assert.match(found.lines[0].right ?? '', /1 HITS/)

  const st = executeStage1Command('stat ARC-002', ctx)
  assert.equal(st.selectCaseId, 'case-02')
  assert.match(st.lines[1].right ?? '', /LUNAR PLATE II/)

  const op = executeStage1Command('open 3', ctx)
  assert.equal(op.selectCaseId, 'case-03')
  assert.equal(op.switchScene, 'archive')

  const insp = executeStage1Command('inspect lunar', ctx)
  assert.equal(insp.selectCaseId, 'case-02')
  assert.equal(insp.inspectCase, true)
  assert.equal(insp.switchLayout, 'room')

  assert.equal(executeStage1Command('grid', ctx).switchLayout, 'grid')
  assert.equal(executeStage1Command('signal', ctx).switchScene, 'signal')
  assert.equal(executeStage1Command('dark', ctx).switchTheme, 'dark')
  assert.equal(executeStage1Command('preset warml1', ctx).switchStudioPreset, 'obsidian-warm')
  assert.equal(executeStage1Command('vol 65', ctx).setVolume, 0.65)
  assert.equal(executeStage1Command('mute', ctx).setMuted, true)
  assert.equal(executeStage1Command('unmute', ctx).setMuted, false)
  assert.equal(executeStage1Command('play ARC-002', ctx).playCaseId, 'case-02')
  assert.equal(executeStage1Command('clear', ctx).clearBuffer, true)

  const tree = executeStage1Command('tree', ctx)
  assert.match(tree.lines[1].right ?? '', /2 CASES/)

  const unknown = executeStage1Command('nonexistent_cmd_xyz', ctx)
  assert.equal(unknown.lines[0].tone, 'warn')
})

test('executeStage1Command supports display format switching and aliases', () => {
  const ctx = makeCtx()
  assert.equal(executeStage1Command('format compact', ctx).switchDisplayFormat, 'compact')
  assert.equal(executeStage1Command('fmt table', ctx).switchDisplayFormat, 'table')
  assert.equal(executeStage1Command('format tty', ctx).switchDisplayFormat, 'classic')
  assert.equal(executeStage1Command('format zen', ctx).switchDisplayFormat, 'minimal')
  assert.equal(executeStage1Command('format ledger', ctx).switchDisplayFormat, 'editorial')
  assert.equal(executeStage1Command('format badfmt', ctx).lines[0].tone, 'warn')
})

test('terminalTheme converts colors accurately and derives legible CSS theme variables', () => {
  assert.equal(normalizeHex('#abc'), '#aabbcc')
  assert.equal(normalizeHex('FF7A01'), '#ff7a01')
  assert.equal(normalizeHex('#zzzzzz'), null)

  const rgb = hexToRgb('#ff7a01')
  assert.deepEqual(rgb, { r: 255, g: 122, b: 1 })
  const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b)
  const back = hsvToRgb(hsv.h, hsv.s, hsv.v)
  assert.equal(rgbToHex(back.r, back.g, back.b), '#ff7a01')

  assert.equal(isDarkHex('#141513'), true)
  assert.equal(isDarkHex('#f4f3ee'), false)
  assert.equal(contrastInkFor('#141513'), '#f4f3ee')
  assert.equal(contrastInkFor('#5cf29c'), '#171815')

  assert.equal(TERMINAL_DISPLAY_FORMATS.length, 5)
  assert.equal(isValidDisplayFormat('table'), true)
  assert.equal(isValidDisplayFormat('bogus'), false)

  const smoked = computeTerminalThemeVars({ glassMode: 'smoked', customBg: null, customFg: null })
  assert.equal(smoked.bgHex, '#141513')
  assert.equal(smoked.fgHex, '#eeede7')
  assert.equal(smoked.alpha, 0.84)

  const custom = computeTerminalThemeVars({
    glassMode: 'frost',
    customBg: '#0a1612',
    customFg: '#5cf29c',
    bgAlpha: 0.1
  })
  assert.equal(custom.bgHex, '#0a1612')
  assert.equal(custom.fgHex, '#5cf29c')
  assert.equal(custom.alpha, 0.35)
  assert.equal(custom.cssVars['--tp-opt-bg'], '#0a1612')
  assert.equal(custom.cssVars['--tp-opt-fg'], '#5cf29c')
  assert.equal(custom.cssVars['--tp-bar-ink'], '#171815')
})

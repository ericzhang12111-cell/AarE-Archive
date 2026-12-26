import type { AppLocale } from '../settings/settingsStore.ts'
import type { CaseDetail, CaseSummary } from '../../shared/ipc.ts'
import type { StudioPresetId } from '../style/types.ts'
import { isValidDisplayFormat, type TerminalDisplayFormat } from './terminalTheme.ts'

export type TermLineTone = 'plain' | 'head' | 'dim' | 'ok' | 'warn'
export type TerminalScene = 'archive' | 'composer' | 'viewer' | 'signal' | 'style'
export type TerminalLayout = 'room' | 'grid' | 'db'

export interface TermOutputLine {
  index?: string
  left: string
  right?: string
  leftZh?: string
  rightZh?: string
  redact?: boolean
  tone: TermLineTone
  caseId?: string
}

// Keep localized values with the original output snapshot. Switching languages
// must never rerun a command or translate user-supplied titles as UI strings.
export function localizeLine(line: TermOutputLine, locale: AppLocale): TermOutputLine {
  if (locale === 'en') return line
  return { ...line, left: line.leftZh ?? line.left, right: line.rightZh ?? line.right }
}

const termNamesZh: Record<string, string> = {
  archive: '档案室', library: '媒体库', composer: '媒体库', viewer: '看图器',
  signal: '播放器', style: '样式', room: '展室', grid: '网格', db: '列表',
  items: '单件', groups: '分组', light: '浅色', dark: '深色', audio: '音频',
  photo: '照片', artbook: '画册', video: '视频', mixed: '混合',
  editorial: '账簿', compact: '紧凑', classic: '经典', table: '表格', minimal: '极简',
  play: '播放', pause: '暂停', prev: '上一首', next: '下一首',
  'warm-studio': '暖调影棚', 'cream-polymer': '奶油聚合物', 'white-gallery': '白色展厅',
  'blackout-rim': '黑色轮廓光', 'obsidian-warm': '黑曜石暖光', 'clear-glass': '透明玻璃',
  'rhine-lab': 'Rhine Lab'
}

export function termName(key: string, locale: AppLocale = 'zh'): string {
  if (locale === 'en') return key.toUpperCase()
  const name = key.toLowerCase()
  return Object.hasOwn(termNamesZh, name) ? termNamesZh[name] : key
}

export interface TerminalContext {
  cases: CaseSummary[]
  itemCount: number
  groupCount: number
  selectedCase: CaseSummary | null
  selectedDetail: CaseDetail | null
  scene: TerminalScene
  archiveLayout: TerminalLayout
  browseMode: 'items' | 'groups'
  theme: 'light' | 'dark'
  playing: boolean
  trackTitle: string | null
  volume: number
  muted: boolean
  native: boolean
}

export interface TermCommandOutcome {
  lines: TermOutputLine[]
  clearBuffer?: boolean
  resetLayout?: boolean
  selectCaseId?: string
  inspectCase?: boolean
  switchScene?: TerminalScene
  switchLayout?: TerminalLayout
  switchBrowseMode?: 'items' | 'groups'
  switchTheme?: 'light' | 'dark'
  switchStudioPreset?: Exclude<StudioPresetId, 'custom'>
  audioAction?: 'play' | 'pause' | 'toggle' | 'next' | 'prev'
  playCaseId?: string
  setVolume?: number
  toggleMute?: boolean
  setMuted?: boolean
  triggerScan?: boolean
  switchDisplayFormat?: TerminalDisplayFormat
}

export interface TerminalQueryResult {
  items: CaseSummary[]
  elapsedMs: number
}

const STUDIO_PRESET_ALIASES: Record<string, Exclude<StudioPresetId, 'custom'>> = {
  warm: 'warm-studio',
  'warm-studio': 'warm-studio',
  l3: 'warm-studio',
  cream: 'cream-polymer',
  'cream-polymer': 'cream-polymer',
  sss: 'cream-polymer',
  rhine: 'rhine-lab',
  'rhine-lab': 'rhine-lab',
  cleanroom: 'rhine-lab',
  white: 'white-gallery',
  'white-gallery': 'white-gallery',
  l2: 'white-gallery',
  blackout: 'blackout-rim',
  'blackout-rim': 'blackout-rim',
  l5: 'blackout-rim',
  warml1: 'obsidian-warm',
  obsidian: 'obsidian-warm',
  'obsidian-warm': 'obsidian-warm',
  l1: 'obsidian-warm',
  glass: 'clear-glass',
  'clear-glass': 'clear-glass',
  caustic: 'clear-glass'
}

const VALID_KINDS = new Set(['audio', 'photo', 'artbook', 'video', 'mixed'])

function kindShort(kind: CaseSummary['kind']): string {
  if (kind === 'audio') return 'AUD'
  if (kind === 'photo') return 'PHO'
  if (kind === 'artbook') return 'ART'
  if (kind === 'video') return 'VID'
  return 'MIX'
}

function formatCaseLine(c: CaseSummary, idx: number): TermOutputLine {
  const yearPart = c.year ? `${c.year} · ` : ''
  return {
    index: String(idx + 1).padStart(2, '0'),
    left: `${c.archiveNo} · ${c.title.toUpperCase()}`,
    right: c.online ? `${kindShort(c.kind)} · ${yearPart}${c.itemCount} ITEMS` : `- OFFLINE · ${kindShort(c.kind)}`, rightZh: c.online ? `${termName(c.kind)} · ${yearPart}${c.itemCount} 项` : `- 离线 · ${termName(c.kind)}`,
    redact: !c.online,
    tone: c.online ? 'plain' : 'dim',
    caseId: c.caseId
  }
}

function resolveTargetCase(token: string | undefined, ctx: TerminalContext): CaseSummary | null {
  const list = ctx.cases
  if (!token || !token.trim()) return ctx.selectedCase ?? list[0] ?? null
  const needle = token.trim().toLowerCase()
  const normalizedArc = /^\d+$/.test(needle) ? `arc-${needle.padStart(3, '0')}` : needle
  const normalizedArc4 = /^\d+$/.test(needle) ? `arc-${needle.padStart(4, '0')}` : needle

  return (
    list.find((c) => c.caseId.toLowerCase() === needle) ??
    list.find(
      (c) =>
        c.archiveNo.toLowerCase() === needle ||
        c.archiveNo.toLowerCase() === normalizedArc ||
        c.archiveNo.toLowerCase() === normalizedArc4
    ) ??
    list.find((c) => c.title.toLowerCase().includes(needle)) ??
    null
  )
}

/**
 * Filter live Stage 1 cases using shorthand qualifiers (`kind=`, `status=`, `year>=`, `picked>=`)
 * and free-text substring matching across title, archiveNo, and kind.
 */
export function queryStage1Cases(cases: CaseSummary[], rawQuery: string): TerminalQueryResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const tokens = rawQuery
    .trim()
    .split(/\s+/)
    .filter(Boolean)

  let kindFilter: string | null = null
  let statusFilter: 'online' | 'offline' | null = null
  let minYear: number | null = null
  let maxYear: number | null = null
  let exactYear: number | null = null
  let minPicked: number | null = null
  const freeTerms: string[] = []

  for (const rawTok of tokens) {
    const tok = rawTok.toLowerCase()
    if (tok.startsWith('kind=')) {
      kindFilter = tok.slice(5)
    } else if (tok.startsWith('status=')) {
      const val = tok.slice(7)
      if (val === 'online' || val === 'offline') statusFilter = val
    } else if (tok.startsWith('year>=')) {
      const n = Number(tok.slice(6))
      if (Number.isFinite(n)) minYear = n
    } else if (tok.startsWith('year<=')) {
      const n = Number(tok.slice(6))
      if (Number.isFinite(n)) maxYear = n
    } else if (tok.startsWith('year=')) {
      const n = Number(tok.slice(5))
      if (Number.isFinite(n)) exactYear = n
    } else if (tok.startsWith('picked>=')) {
      const n = Number(tok.slice(8))
      if (Number.isFinite(n)) minPicked = n
    } else if (tok === 'online' || tok === 'offline') {
      statusFilter = tok
    } else if (VALID_KINDS.has(tok)) {
      kindFilter = tok
    } else {
      freeTerms.push(tok)
    }
  }

  const items = cases.filter((c) => {
    if (kindFilter && c.kind.toLowerCase() !== kindFilter) return false
    if (statusFilter === 'online' && !c.online) return false
    if (statusFilter === 'offline' && c.online) return false
    const yr = c.year ?? 0
    if (exactYear !== null && yr !== exactYear) return false
    if (minYear !== null && yr < minYear) return false
    if (maxYear !== null && yr > maxYear) return false
    if (minPicked !== null && c.pickedCount < minPicked) return false

    if (freeTerms.length > 0) {
      const hay = `${c.archiveNo} ${c.title} ${c.kind}`.toLowerCase()
      if (!freeTerms.every((term) => hay.includes(term))) return false
    }
    return true
  })

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now()
  return {
    items,
    elapsedMs: Math.max(0.01, t1 - t0)
  }
}

/** Generate initial dotted-leader boot readout lines reflecting current library and audio runtime state. */
export function createStage1BootLines(ctx: TerminalContext): TermOutputLine[] {
  const onlineCount = ctx.cases.filter((c) => c.online).length
  const offlineCount = ctx.cases.length - onlineCount
  return [
    {
      index: '01',
      left: `ARCHIVE // ${ctx.browseMode.toUpperCase()}`, leftZh: `档案室 // ${termName(ctx.browseMode)}`,
      right: `${ctx.cases.length} CASES · ${onlineCount} ONLINE`, rightZh: `${ctx.cases.length} 个档案盒 · ${onlineCount} 个在线`,
      tone: 'plain'
    },
    {
      index: '02',
      left: 'VAULT SPLIT', leftZh: '分类统计',
      right: `${ctx.itemCount} ITEMS · ${ctx.groupCount} GROUPS`, rightZh: `${ctx.itemCount} 项 · ${ctx.groupCount} 组`,
      tone: 'plain'
    },
    {
      index: '03',
      left: 'OFFLINE INDEX', leftZh: '离线索引',
      right: offlineCount > 0 ? `- OFFLINE · ${offlineCount} CACHED` : '0 OFFLINE · READY', rightZh: offlineCount > 0 ? `- ${offlineCount} 个离线 · 已缓存` : '全部在线',
      redact: offlineCount > 0,
      tone: offlineCount > 0 ? 'dim' : 'ok'
    },
    {
      index: '04',
      left: 'RUNTIME BUS', leftZh: '运行环境',
      right: `${ctx.native ? 'TAURI NATIVE' : 'BROWSER PREVIEW'} · RO`, rightZh: ctx.native ? '桌面应用' : '浏览器预览',
      tone: 'ok'
    }
  ]
}

/** Parse and execute a control terminal command against live Stage 1 desktop state. */
export function executeStage1Command(raw: string, ctx: TerminalContext): TermCommandOutcome {
  const trimmed = raw.trim()
  if (!trimmed) return { lines: [] }

  const spaceIdx = trimmed.search(/\s/)
  const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase()
  const arg = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim()

  if (cmd === 'clear' || cmd === 'cls') {
    return { lines: [], clearBuffer: true }
  }

  if (cmd === 'reset') {
    return {
      resetLayout: true,
      lines: [{ left: 'TERMINAL GEOMETRY', leftZh: '终端布局', right: '- DEFAULT DOCK', rightZh: '- 恢复默认位置', redact: true, tone: 'ok' }]
    }
  }

  if (cmd === 'help' || cmd === '?') {
    return {
      lines: [
        { left: 'AARE // CONTROL TERMINAL', leftZh: 'AARE // 控制终端', right: 'COMMANDS', rightZh: '命令帮助', tone: 'head' },
        { index: '01', left: 'ls [kind|offline|online|<q>]', right: 'LIST SPECIMENS', rightZh: '列出档案盒', tone: 'plain' },
        { index: '02', left: 'find <query>', right: 'FILTER KIND / YEAR / PICKED', rightZh: '按类型、年份或精选数筛选', tone: 'plain' },
        { index: '03', left: 'stat [ARC-xxx]', right: 'INSPECT RECORD', rightZh: '查看档案详情', tone: 'plain' },
        { index: '04', left: 'open | inspect [ARC-xxx]', right: 'FOCUS / 3D PULL', rightZh: '选中 / 三维检视', tone: 'plain' },
        { index: '05', left: 'room | grid | db | items | groups', right: 'ARCHIVE SURFACE', rightZh: '切换档案室视图', tone: 'plain' },
        { index: '06', left: 'archive | library | viewer | signal | style', right: 'SWITCH SCENE', rightZh: '切换工作区', tone: 'plain' },
        { index: '07', left: 'play [ARC] | pause | next | prev | vol <%> | mute', right: 'AUDIO DECK', rightZh: '控制音频播放', tone: 'plain' },
        { index: '08', left: 'light | dark | preset <name> | format <fmt> | tree | scan | clear', right: 'THEME & SYSTEM', rightZh: '主题与系统', tone: 'plain' }
      ]
    }
  }

  if (cmd === 'format' || cmd === 'fmt') {
    const rawFmt = arg.toLowerCase()
    const FORMAT_ALIASES: Record<string, TerminalDisplayFormat> = {
      ledger: 'editorial',
      tty: 'classic',
      zen: 'minimal'
    }
    const target = FORMAT_ALIASES[rawFmt] ?? rawFmt
    if (isValidDisplayFormat(target)) {
      return {
        switchDisplayFormat: target,
        lines: [{ left: 'DISPLAY FORMAT', leftZh: '显示格式', right: `- ${target.toUpperCase()}`, rightZh: `- ${termName(target)}`, redact: true, tone: 'ok' }]
      }
    }
    return {
      lines: [{ left: 'usage: format <editorial|compact|classic|table|minimal>', leftZh: '用法　format <editorial|compact|classic|table|minimal>', tone: 'warn' }]
    }
  }

  if (cmd === 'room' || cmd === 'grid' || cmd === 'db' || cmd === 'view') {
    const target = (cmd === 'view' ? arg.toLowerCase() : cmd) as string
    if (target === 'room' || target === 'grid' || target === 'db') {
      return {
        switchScene: 'archive',
        switchLayout: target,
        lines: [
          {
            left: 'ARCHIVE SURFACE', leftZh: '档案室视图',
            right: `- ${target.toUpperCase()}`, rightZh: `- ${termName(target)}`,
            redact: true,
            tone: 'ok'
          }
        ]
      }
    }
    return {
      lines: [{ left: `aare: unknown layout '${target}' (use room, grid, or db)`, leftZh: `未知视图「${target}」，请输入 room、grid 或 db`, tone: 'warn' }]
    }
  }

  if (cmd === 'items' || cmd === 'groups') {
    return {
      switchScene: 'archive',
      switchBrowseMode: cmd,
      lines: [{ left: 'BROWSE MODE', leftZh: '浏览模式', right: `- ${cmd.toUpperCase()}`, rightZh: `- ${termName(cmd)}`, redact: true, tone: 'ok' }]
    }
  }

  if (cmd === 'archive' || cmd === 'library' || cmd === 'composer' || cmd === 'viewer' || cmd === 'signal' || cmd === 'style' || cmd === 'scene') {
    const rawTarget = cmd === 'scene' ? arg.toLowerCase() : cmd
    const normalized: TerminalScene | null =
      rawTarget === 'library' || rawTarget === 'composer'
        ? 'composer'
        : rawTarget === 'archive' || rawTarget === 'viewer' || rawTarget === 'signal' || rawTarget === 'style'
          ? rawTarget
          : null
    if (!normalized) {
      return {
        lines: [{ left: `aare: unknown scene '${rawTarget}' (archive|library|viewer|signal|style)`, leftZh: `未知工作区「${rawTarget}」，可选 archive、library、viewer、signal、style`, tone: 'warn' }]
      }
    }
    return {
      switchScene: normalized,
      lines: [
        {
          left: 'PRIMARY SCENE', leftZh: '工作区',
          right: `- ${normalized === 'composer' ? 'LIBRARY' : normalized.toUpperCase()}`, rightZh: `- ${termName(normalized)}`,
          redact: true,
          tone: 'ok'
        }
      ]
    }
  }

  if (cmd === 'light' || cmd === 'dark' || cmd === 'theme') {
    const target = cmd === 'theme' ? arg.toLowerCase() : cmd
    if (target === 'light' || target === 'dark') {
      return {
        switchTheme: target,
        lines: [{ left: 'COLOR SCHEME', leftZh: '界面配色', right: `- ${target.toUpperCase()}`, rightZh: `- ${termName(target)}`, redact: true, tone: 'ok' }]
      }
    }
    return {
      lines: [{ left: `usage: light | dark | theme <light|dark>`, leftZh: '用法　light | dark | theme <light|dark>', tone: 'warn' }]
    }
  }

  if (cmd === 'preset') {
    const key = arg.toLowerCase()
    const mapped = Object.hasOwn(STUDIO_PRESET_ALIASES, key) ? STUDIO_PRESET_ALIASES[key] : undefined
    if (!mapped) {
      return {
        lines: [
          {
            left: 'usage: preset <warm|cream|rhine|white|blackout|warml1|glass>', leftZh: '用法　preset <warm|cream|rhine|white|blackout|warml1|glass>',
            tone: 'warn'
          }
        ]
      }
    }
    return {
      switchStudioPreset: mapped,
      lines: [{ left: 'STUDIO PRESET', leftZh: '展室预设', right: `- ${mapped.toUpperCase()}`, rightZh: `- ${termName(mapped)}`, redact: true, tone: 'ok' }]
    }
  }

  if (cmd === 'play' || cmd === 'pause' || cmd === 'next' || cmd === 'prev') {
    if (cmd === 'play' && arg) {
      const target = resolveTargetCase(arg, ctx)
      if (!target) {
        return { lines: [{ left: `play: case not found '${arg}'`, leftZh: `未找到档案盒「${arg}」`, tone: 'warn' }] }
      }
      return {
        selectCaseId: target.caseId,
        playCaseId: target.caseId,
        lines: [
          {
            index: target.archiveNo.replace(/^ARC-/, ''),
            left: target.title.toUpperCase(),
            right: '- PLAY AUDIO', rightZh: '- 播放音频',
            redact: true,
            tone: 'ok',
            caseId: target.caseId
          }
        ]
      }
    }
    return {
      audioAction: cmd,
      lines: [
        {
          left: 'AUDIO TRANSPORT', leftZh: '播放控制',
          right: `- ${cmd.toUpperCase()}`, rightZh: `- ${termName(cmd)}`,
          redact: true,
          tone: 'ok'
        }
      ]
    }
  }

  if (cmd === 'vol' || cmd === 'volume') {
    if (!arg) {
      return {
        lines: [
          {
            left: 'MASTER OUTPUT LEVEL', leftZh: '主音量',
            right: ctx.muted ? `MUTED (${Math.round(ctx.volume * 100)}%)` : `${Math.round(ctx.volume * 100)}%`, rightZh: ctx.muted ? `静音（${Math.round(ctx.volume * 100)}%）` : `${Math.round(ctx.volume * 100)}%`,
            tone: ctx.muted ? 'dim' : 'ok'
          }
        ]
      }
    }
    const parsed = Number(arg.replace(/%$/, ''))
    if (!Number.isFinite(parsed)) {
      return { lines: [{ left: 'usage: vol <0..100>', leftZh: '用法　vol <0..100>', tone: 'warn' }] }
    }
    const pct = Math.max(0, Math.min(100, Math.round(parsed)))
    return {
      setVolume: pct / 100,
      lines: [{ left: 'MASTER OUTPUT LEVEL', leftZh: '主音量', right: `- ${pct}%`, redact: true, tone: 'ok' }]
    }
  }

  if (cmd === 'mute' || cmd === 'unmute') {
    const nextMuted = cmd === 'mute'
    return {
      setMuted: nextMuted,
      lines: [
        {
          left: 'AUDIO OUTPUT', leftZh: '音频输出',
          right: nextMuted ? '- MUTED' : '- UNMUTED', rightZh: nextMuted ? '- 已静音' : '- 已取消静音',
          redact: true,
          tone: 'ok'
        }
      ]
    }
  }

  if (cmd === 'scan' || cmd === 'rescan') {
    return {
      triggerScan: true,
      lines: [
        {
          left: 'LIBRARY INDEXER', leftZh: '媒体库扫描',
          right: ctx.native ? '- FOLDER PICKER OPEN' : 'BROWSER PREVIEW · N/A', rightZh: ctx.native ? '- 选择媒体目录' : '浏览器预览无法扫描',
          redact: ctx.native,
          tone: ctx.native ? 'ok' : 'warn'
        }
      ]
    }
  }

  if (cmd === 'ls' || cmd === 'list') {
    let subset = ctx.cases
    let scopeLabel = 'ALL'
    if (arg) {
      subset = queryStage1Cases(ctx.cases, arg).items
      scopeLabel = arg.toUpperCase()
    } else if (ctx.selectedCase) {
      const idx = ctx.cases.findIndex((c) => c.caseId === ctx.selectedCase?.caseId)
      const start = Math.max(0, idx - 3)
      subset = ctx.cases.slice(start, start + 10)
    }

    const slice = subset.slice(0, 12)
    if (slice.length === 0) {
      return { lines: [{ left: `ls(${scopeLabel})`, leftZh: `档案盒 // ${arg || '全部'}`, right: '- 0 MATCHES', rightZh: '- 无匹配结果', redact: true, tone: 'warn' }] }
    }
    return {
      lines: [
        { left: `SPECIMENS // ${scopeLabel}`, leftZh: `档案盒 // ${arg || '全部'}`, right: `${slice.length} / ${subset.length}`, tone: 'head' },
        ...slice.map((c, idx) => formatCaseLine(c, idx))
      ]
    }
  }

  if (cmd === 'find' || cmd === 'grep' || cmd === 'q') {
    if (!arg) {
      return { lines: [{ left: 'usage: find <query>  (e.g. kind=photo year>=2022)', leftZh: '用法　find <条件>，例如 find kind=photo year>=2022', tone: 'warn' }] }
    }
    const res = queryStage1Cases(ctx.cases, arg)
    const slice = res.items.slice(0, 12)
    return {
      lines: [
        { left: `QUERY // ${arg}`, leftZh: `查询 // ${arg}`, right: `${res.items.length} HITS · ${res.elapsedMs.toFixed(2)} MS`, rightZh: `${res.items.length} 项 · ${res.elapsedMs.toFixed(2)} 毫秒`, tone: 'head' },
        ...slice.map((c, idx) => formatCaseLine(c, idx)),
        ...(res.items.length > 12
          ? [{ left: 'OMITTED ROWS', leftZh: '未列出', right: `+${res.items.length - 12} MORE`, rightZh: `还有 ${res.items.length - 12} 项`, tone: 'dim' as const }]
          : [])
      ]
    }
  }

  if (cmd === 'stat' || cmd === 'info') {
    const target = resolveTargetCase(arg, ctx)
    if (!target) {
      return { lines: [{ left: `stat: specimen not found '${arg}'`, leftZh: `未找到档案盒「${arg}」`, tone: 'warn' }] }
    }
    const loadedDetail = ctx.selectedDetail?.summary.caseId === target.caseId ? ctx.selectedDetail : null
    const extraLines: TermOutputLine[] = loadedDetail
      ? [
          {
            index: '05',
            left: 'LOADED STREAMS', leftZh: '已加载内容',
            right: `${loadedDetail.audioSlices.length} AUDIO · ${loadedDetail.visualItems.length} VISUAL`, rightZh: `${loadedDetail.audioSlices.length} 条音频 · ${loadedDetail.visualItems.length} 项影像`,
            tone: 'plain'
          }
        ]
      : []

    return {
      selectCaseId: target.caseId,
      lines: [
        { index: '01', left: 'ARCHIVE NO', leftZh: '档案编号', right: target.archiveNo, tone: 'head', caseId: target.caseId },
        { index: '02', left: 'TITLE', leftZh: '标题', right: target.title.toUpperCase(), tone: 'plain' },
        {
          index: '03',
          left: 'SPEC // ITEMS', leftZh: '类型与数量',
          right: `${target.kind.toUpperCase()} · ${target.itemCount} ITEMS · ${target.pickedCount}★`, rightZh: `${termName(target.kind)} · ${target.itemCount} 项 · ${target.pickedCount}★`,
          tone: 'plain'
        },
        {
          index: '04',
          left: 'STORAGE STATUS', leftZh: '存储状态',
          right: target.online ? `ONLINE · ${target.year ?? '—'}` : '- OFFLINE VAULT', rightZh: target.online ? `在线 · ${target.year ?? '—'}` : '- 离线',
          redact: !target.online,
          tone: target.online ? 'ok' : 'dim'
        },
        ...extraLines
      ]
    }
  }

  if (cmd === 'open' || cmd === 'select' || cmd === 'cd') {
    const target = resolveTargetCase(arg, ctx)
    if (!target) {
      return { lines: [{ left: `open: specimen not found '${arg}'`, leftZh: `未找到档案盒「${arg}」`, tone: 'warn' }] }
    }
    return {
      selectCaseId: target.caseId,
      switchScene: 'archive',
      lines: [
        {
          index: target.archiveNo.replace(/^ARC-/, ''),
          left: target.title.toUpperCase(),
          right: '- FOCUSED', rightZh: '- 已选中',
          redact: true,
          tone: 'ok',
          caseId: target.caseId
        }
      ]
    }
  }

  if (cmd === 'inspect') {
    const target = resolveTargetCase(arg, ctx)
    if (!target) {
      return { lines: [{ left: `inspect: specimen not found '${arg}'`, leftZh: `未找到档案盒「${arg}」`, tone: 'warn' }] }
    }
    return {
      selectCaseId: target.caseId,
      inspectCase: true,
      switchScene: 'archive',
      switchLayout: 'room',
      lines: [
        {
          index: target.archiveNo.replace(/^ARC-/, ''),
          left: target.title.toUpperCase(),
          right: '- 3D INSPECT', rightZh: '- 三维检视',
          redact: true,
          tone: 'ok',
          caseId: target.caseId
        }
      ]
    }
  }

  if (cmd === 'tree') {
    const counts = new Map<string, number>()
    let onlineCount = 0
    for (const c of ctx.cases) {
      counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1)
      if (c.online) onlineCount++
    }
    const offlineCount = ctx.cases.length - onlineCount
    return {
      lines: [
        { left: 'ARCHIVE // TOPOLOGY', leftZh: '档案室 // 概览', right: `${ctx.cases.length} CASES`, rightZh: `${ctx.cases.length} 个档案盒`, tone: 'head' },
        { index: '01', left: 'MOUNTED ONLINE', leftZh: '可用档案盒', right: `${onlineCount} CASES READY`, rightZh: `${onlineCount} 个在线`, tone: 'ok' },
        {
          index: '02',
          left: 'OFFLINE VAULT', leftZh: '离线档案盒',
          right: offlineCount > 0 ? `- OFFLINE · ${offlineCount} CACHED` : '0 OFFLINE', rightZh: offlineCount > 0 ? `- ${offlineCount} 个离线 · 已缓存` : '全部在线',
          redact: offlineCount > 0,
          tone: 'dim'
        },
        {
          index: '03',
          left: 'ITEMS / GROUPS', leftZh: '单件 / 分组',
          right: `${ctx.itemCount} ITEMS · ${ctx.groupCount} GROUPS`, rightZh: `${ctx.itemCount} 项 · ${ctx.groupCount} 组`,
          tone: 'plain'
        },
        {
          index: '04',
          left: 'MEDIA DISTRIBUTION', leftZh: '媒体类型分布',
          right: `A:${counts.get('audio') ?? 0} P:${counts.get('photo') ?? 0} F:${counts.get('artbook') ?? 0} V:${counts.get('video') ?? 0} M:${counts.get('mixed') ?? 0}`, rightZh: `音频 ${counts.get('audio') ?? 0} · 照片 ${counts.get('photo') ?? 0} · 画册 ${counts.get('artbook') ?? 0} · 视频 ${counts.get('video') ?? 0} · 混合 ${counts.get('mixed') ?? 0}`,
          tone: 'dim'
        },
        {
          index: '05',
          left: 'AUDIO DECK', leftZh: '播放器',
          right: ctx.trackTitle
            ? `${ctx.playing ? 'LIVE' : 'PAUSED'} · ${ctx.trackTitle} (${ctx.muted ? 'MUTE' : `${Math.round(ctx.volume * 100)}%`})`
            : 'IDLE',
          rightZh: ctx.trackTitle
            ? `${ctx.playing ? '播放中' : '已暂停'} · ${ctx.trackTitle}（${ctx.muted ? '静音' : `${Math.round(ctx.volume * 100)}%`}）`
            : '空闲',
          tone: ctx.playing ? 'ok' : 'dim'
        }
      ]
    }
  }

  const fallback = queryStage1Cases(ctx.cases, trimmed)
  if (fallback.items.length > 0 && fallback.items.length < ctx.cases.length) {
    return {
      lines: [
        { left: `FILTER // ${trimmed}`, leftZh: `筛选 // ${trimmed}`, right: `${fallback.items.length} HITS`, rightZh: `${fallback.items.length} 项`, tone: 'head' },
        ...fallback.items.slice(0, 10).map((c, idx) => formatCaseLine(c, idx))
      ]
    }
  }

  return {
    lines: [{ left: `aare: unknown command '${cmd}' (try 'help')`, leftZh: `未知命令「${cmd}」，输入 help 查看帮助`, tone: 'warn' }]
  }
}

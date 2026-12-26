import type { AppLocale } from './settingsStore.ts'

export interface ShortcutEntry {
  keys: string[]
  action: string
}

export interface ShortcutGroup {
  id: string
  title: string
  items: ShortcutEntry[]
}

export interface UiStrings {
  nav: {
    archive: string
    library: string
    viewer: string
    signal: string
    style: string
    settings: string
  }
  mast: {
    browserPreview: string
    editCase: string
    saveAsCase: string
    searchBtn: string
    dropTitle: string
    dropSub: string
    light: string
    dark: string
    index: string
  }
  settings: {
    badge: string
    title: string
    subtitle: string
    close: string
    tabPreferences: string
    tabShortcuts: string
    tabsLabel: string
    sectionAppearance: string
    languageLabel: string
    languageNote: string
    zhOption: string
    enOption: string
    themeLabel: string
    light: string
    dark: string
    themeNote: string
    uiStyleLabel: string
    uiStyleNote: string
    uiStyleClassic: string
    uiStyleFusion: string
    sectionPlayback: string
    albumSlideshowLabel: string
    albumSlideshowNote: string
    unboxLabel: string
    unboxNote: string
    grainLabel: string
    grainNote: string
    trayLabel: string
    trayNote: string
    on: string
    off: string
    sectionCache: string
    cacheNote: string
    cachePreviewNote: string
    thumbsLabel: string
    coversLabel: string
    totalLabel: string
    filesUnit: string
    refreshCache: string
    clearCache: string
    confirmClearCache: string
    cancel: string
    clearingCache: string
    cacheSafeNote: string
    cacheReadError: string
    cacheClearError: string
    clearedPrefix: string
    sectionAbout: string
    versionLabel: string
    securityLabel: string
    securityValue: string
    shortcutsNote: string
  }
}

const ZH_STRINGS: UiStrings = {
  nav: {
    archive: '档案室',
    library: '媒体库',
    viewer: '看图器',
    signal: '信号台',
    style: '风格棚',
    settings: '设置'
  },
  mast: {
    browserPreview: '预览模式',
    editCase: '编辑档案盒',
    saveAsCase: '存为档案盒',
    searchBtn: '检索 · ^K',
    dropTitle: '释放以导入本地媒体目录',
    dropSub: '仅索引拖入的文件夹 · 绝不移动或修改原始文件',
    light: '浅色',
    dark: '深色',
    index: '目录 ↗'
  },
  settings: {
    badge: '06 · AarE 偏好设置',
    title: '系统设置',
    subtitle: '语言、界面、动效、磁盘缓存与快捷键',
    close: '关闭设置',
    tabPreferences: '常规与缓存',
    tabShortcuts: '快捷键速查',
    tabsLabel: '设置分类',
    sectionAppearance: '界面与主题',
    languageLabel: '界面语言',
    languageNote: '切换操作界面与提示的显示语言',
    zhOption: '中文',
    enOption: 'ENGLISH',
    themeLabel: '色彩主题',
    light: '浅色',
    dark: '深色',
    themeNote: '将浅色或深色主题应用到所有工作区',
    uiStyleLabel: '界面风格',
    uiStyleNote: '在瑞士工业风和磨砂圆角界面之间切换',
    uiStyleClassic: 'Classic',
    uiStyleFusion: 'Fusion',
    sectionPlayback: '播放与动效',
    albumSlideshowLabel: '专辑配乐放映',
    albumSlideshowNote: '开启后，含照片的专辑会将主按钮改为「配乐放映」。关闭时只播放音乐。',
    unboxLabel: '看图时播放开盒动画',
    unboxNote: '进入看图器时，照片从当前三维档案盒中抽出',
    grainLabel: '胶片颗粒',
    grainNote: '在工作区叠加细微的胶片颗粒',
    trayLabel: '关闭窗口时最小化到系统托盘',
    trayNote: '关闭窗口后音乐继续播放，可从托盘切歌或退出应用',
    on: '开启',
    off: '关闭',
    sectionCache: '磁盘缓存',
    cacheNote: '查看缩略图与音频封面的缓存占用空间。',
    cachePreviewNote: '当前为浏览器预览，请在桌面应用中查看和清理本地缓存。',
    thumbsLabel: '媒体缩略图',
    coversLabel: '音频封面',
    totalLabel: '缓存总占用',
    filesUnit: '个文件',
    refreshCache: '刷新统计',
    clearCache: '清理缓存',
    confirmClearCache: '确认清理',
    cancel: '取消',
    clearingCache: '正在清理…',
    cacheSafeNote: '仅清理生成的缩略图与封面缓存。原始媒体、媒体库索引和播放队列都会保留。',
    cacheReadError: '无法读取缓存统计，请重试。',
    cacheClearError: '无法清理缓存，请重试。',
    clearedPrefix: '已完成清理',
    sectionAbout: '版本与权限',
    versionLabel: '发行标识',
    securityLabel: 'IPC 权限边界',
    securityValue: 'Tauri v2 最小权限集 (main-minimal)',
    shortcutsNote: '快捷键在对应工作区生效。输入文字时，单键快捷操作会暂停。'
  }
}

const EN_STRINGS: UiStrings = {
  nav: {
    archive: 'ARCHIVE',
    library: 'LIBRARY',
    viewer: 'VIEWER',
    signal: 'SIGNAL',
    style: 'STYLE',
    settings: 'SETTINGS'
  },
  mast: {
    browserPreview: 'PREVIEW',
    editCase: 'EDIT CASE',
    saveAsCase: 'SAVE AS CASE',
    searchBtn: 'SEARCH ^K',
    dropTitle: 'DROP FOLDERS TO INDEX MEDIA',
    dropSub: 'Only local directories are indexed · source files stay untouched',
    light: 'LIGHT',
    dark: 'DARK',
    index: 'INDEX ↗'
  },
  settings: {
    badge: '06 · SYSTEM // AARE PREFERENCES',
    title: 'SYSTEM SETTINGS & CONTROL',
    subtitle: 'Language, unboxing animation, film grain texture, cache telemetry & shortcuts',
    close: 'Close settings',
    tabPreferences: 'PREFERENCES & CACHE',
    tabShortcuts: 'SHORTCUTS',
    tabsLabel: 'Settings sections',
    sectionAppearance: 'INTERFACE & THEME',
    languageLabel: 'DISPLAY LANGUAGE',
    languageNote: 'Choose the language for controls and messages.',
    zhOption: '中文',
    enOption: 'ENGLISH',
    themeLabel: 'COLOR THEME',
    light: 'LIGHT',
    dark: 'DARK',
    themeNote: 'Apply the light or dark theme across all workspaces.',
    uiStyleLabel: 'INTERFACE STYLE',
    uiStyleNote: 'Choose Swiss industrial styling or frosted, rounded controls.',
    uiStyleClassic: 'Classic (Swiss)',
    uiStyleFusion: 'Fusion',
    sectionPlayback: 'MOTION & PLAYBACK',
    albumSlideshowLabel: 'Album slideshow',
    albumSlideshowNote: 'Use Slideshow + OST as the main action for albums with photos. Turn off to play music only.',
    unboxLabel: 'Play 3D Case Unboxing on Viewer Open',
    unboxNote: 'Show the photo sliding out of its 3D case when the viewer opens.',
    grainLabel: 'Global Film Grain Overlay',
    grainNote: 'Add a subtle film texture across the workspace.',
    trayLabel: 'Minimize to System Tray on Close',
    trayNote: 'Keep music playing after closing the window. Use the tray to skip tracks or quit.',
    on: 'ON',
    off: 'OFF',
    sectionCache: 'DISK CACHE',
    cacheNote: 'View storage used by thumbnails and audio covers.',
    cachePreviewNote: 'Browser preview. Open the desktop app to manage the local cache.',
    thumbsLabel: 'THUMBNAILS',
    coversLabel: 'AUDIO COVERS',
    totalLabel: 'TOTAL CACHE',
    filesUnit: 'files',
    refreshCache: 'REFRESH',
    clearCache: 'CLEAR CACHE',
    confirmClearCache: 'CONFIRM CLEAR',
    cancel: 'CANCEL',
    clearingCache: 'CLEARING…',
    cacheSafeNote: 'Clearing the cache removes generated thumbnails and covers. Your media, library index and playback queue are kept.',
    cacheReadError: 'Unable to read cache statistics. Try again.',
    cacheClearError: 'Unable to clear the cache. Try again.',
    clearedPrefix: 'Cleared',
    sectionAbout: 'VERSION & PERMISSIONS',
    versionLabel: 'RELEASE ID',
    securityLabel: 'IPC CAPABILITY',
    securityValue: 'Tauri v2 Least-Privilege (main-minimal)',
    shortcutsNote: 'Shortcuts apply within their active workspace scene and automatically yield when typing in inputs.'
  }
}

export function getStrings(locale: AppLocale): UiStrings {
  return locale === 'en' ? EN_STRINGS : ZH_STRINGS
}

export function getShortcutGroups(locale: AppLocale): ShortcutGroup[] {
  const isEn = locale === 'en'
  return [
    {
      id: 'global',
      title: isEn ? 'GLOBAL & FLOATING TERMINAL' : '全局搜索与悬浮终端',
      items: [
        { keys: ['Ctrl', 'K'], action: isEn ? 'Open Global Archive & FTS5 Search' : '打开全局档案与全库检索' },
        { keys: ['/'], action: isEn ? 'Quick open Global Search (outside inputs)' : '快速呼出全局检索（非输入状态）' },
        { keys: ['`'], action: isEn ? 'Toggle floating Control Terminal' : '展开 / 收起悬浮控制终端' },
        { keys: ['Ctrl', ','], action: isEn ? 'Open / close System Settings' : '打开 / 关闭系统设置中心' },
        { keys: ['Esc'], action: isEn ? 'Close active Search / Settings modal' : '关闭搜索 / 设置弹窗或浮层' }
      ]
    },
    {
      id: 'archive',
      title: isEn ? '01 ARCHIVE · 3D & GRID STAGE' : '01 档案室 · 3D 与网格舞台',
      items: [
        { keys: [isEn ? 'MMB Drag' : '中键拖动'], action: isEn ? 'Rotate the camera around the selected shelf' : '旋转三维镜头' },
        { keys: [isEn ? 'RMB Drag' : '右键拖动'], action: isEn ? 'Zoom in or out' : '推近或拉远镜头' },
        { keys: ['W', 'A', 'S', 'D'], action: isEn ? 'Pan 3D camera up / down / left / right' : '镜头上下左右平移漫游' },
        { keys: [isEn ? 'Wheel' : '滚轮'], action: isEn ? 'Step between cases on a shelf. Hold Shift to change rows.' : '切换同一层档案盒，按住 Shift 切换架列' },
        { keys: [isEn ? 'Click Case' : '点击档案盒'], action: isEn ? 'Select or inspect a case' : '选中或检视档案盒' },
        { keys: ['Space'], action: isEn ? 'Explode / collapse 9-layer CAD case in INSPECT / SINGLE CASE' : '检视 / 单盒下展开或收起 9 层精密拆解' },
        { keys: ['1–9 / ← →'], action: isEn ? 'Jump or step CAD layer 01–09 when exploded' : '拆解态直跳 / 切换 01–09 工程层' },
        { keys: [isEn ? 'Click 3D Part' : '点击部件'], action: isEn ? 'Inspect a layer. Click the background or double-click to return.' : '单独检视部件，点击空白处或双击返回' }
      ]
    },
    {
      id: 'viewer',
      title: isEn ? '03 VIEWER · DARKROOM & SLIDESHOW' : '03 看图器 · 暗房修图与放映',
      items: [
        { keys: ['←', '→'], action: isEn ? 'Previous / Next media item' : '上一张 / 下一张视觉资产' },
        { keys: ['P'], action: isEn ? 'Toggle the picked star' : '切换精选星标' },
        { keys: ['E'], action: isEn ? 'Enter / Exit darkroom Edit mode' : '进入 / 退出暗房调色编辑模式' },
        { keys: ['Ctrl', 'Z'], action: isEn ? 'Undo darkroom edit step' : '暗房编辑撤销上一步 (Ctrl+Shift+Z 重做)' },
        { keys: ['Ctrl', 'S'], action: isEn ? 'Save darkroom recipe in Edit mode' : '暗房编辑模式快捷保存调色配方' },
        { keys: ['Space'], action: isEn ? 'Hold to compare original in Edit mode / Pause slideshow' : '编辑模式按住对比原图 / 幻灯片暂停' },
        { keys: ['Z / L'], action: isEn ? 'Toggle Loupe magnifier' : '开关精密放大镜观察器' },
        { keys: ['F'], action: isEn ? 'Toggle native fullscreen' : '切换原生全屏显示' },
        { keys: ['B / Shift+F'], action: isEn ? 'Show / hide bottom filmstrip' : '显示 / 隐藏底部胶片缩略条' },
        { keys: ['1 : 1'], action: isEn ? 'Double-click stage to toggle 100% zoom' : '双击画布快速切换适配 / 100% 缩放' }
      ]
    },
    {
      id: 'video',
      title: isEn ? '03 VIDEO · TIMECODE' : '03 视频播放 · 逐帧时码',
      items: [
        { keys: ['Space / K'], action: isEn ? 'Play / Pause video' : '播放 / 暂停视频' },
        { keys: ['←', '→'], action: isEn ? 'Seek -5s / +5s' : '快退 / 快进 5 秒' },
        { keys: [',', '.'], action: isEn ? 'Step -1 / +1 exact video frame' : '逐帧后退 / 前进 1 帧' },
        { keys: ['J', 'L'], action: isEn ? 'Seek -10s / +10s' : '长步进 -10s / +10s' },
        { keys: ['M / F'], action: isEn ? 'Mute / Toggle fullscreen' : '静音切换 / 全屏切换' },
        { keys: ['P / C'], action: isEn ? 'Video playlist / Subtitles' : '视频列表 / 字幕' },
        { keys: ['[ / ]'], action: isEn ? 'Decrease / increase playback speed' : '减慢 / 加快播放速度' }
      ]
    },
    {
      id: 'signal',
      title: isEn ? '04 SIGNAL · AUDIO DECK' : '04 信号台 · 无损音频控制台',
      items: [
        { keys: ['Space'], action: isEn ? 'Play / Pause active track' : '播放 / 暂停当前音轨' },
        { keys: ['←', '→'], action: isEn ? 'Seek -5s / +5s (Shift+Arrow for prev/next track)' : '快退 / 快进 5 秒（Shift+方向键切歌）' },
        { keys: ['[ / ]'], action: isEn ? 'Previous / Next track in queue' : '上一曲 / 下一曲' },
        { keys: ['M'], action: isEn ? 'Toggle mute' : '静音切换' },
        { keys: [isEn ? 'Volume wheel' : '音量条滚轮'], action: isEn ? 'Adjust volume by 5%' : '调整音量，每次 5%' },
        { keys: [isEn ? 'Drag row' : '拖动曲目'], action: isEn ? 'Reorder the playback queue' : '更改播放顺序' },
        { keys: [isEn ? 'Media keys' : '媒体键'], action: isEn ? 'Play, pause or skip tracks via Windows media controls' : '通过 Windows 媒体控件播放、暂停或切歌' }
      ]
    }
  ]
}

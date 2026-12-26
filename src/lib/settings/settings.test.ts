import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createDefaultAppSettings,
  formatCacheBytes,
  loadAppSettings,
  saveAppSettings,
  sanitizeAppSettings
} from './settingsStore.ts'
import {
  DEFAULT_SESSION_STATE,
  loadSessionState,
  patchSessionState,
  sanitizeSessionState
} from './sessionState.ts'
import { getShortcutGroups, getStrings } from './i18n.ts'
import { formatWindowTitle } from './windowTitle.ts'

test('sanitizeAppSettings falls back to safe defaults and validates fields', () => {
  const def = createDefaultAppSettings()
  assert.equal(def.locale, 'zh')
  assert.equal(def.albumSlideshow, false)
  assert.equal(def.unboxOnOpen, true)
  assert.equal(def.globalGrain, true)
  assert.equal(def.closeToTray, false)

  assert.deepEqual(sanitizeAppSettings(null), def)
  assert.deepEqual(
    sanitizeAppSettings({ locale: 'fr', unboxOnOpen: 'yes', globalGrain: 0, closeToTray: 'nope' }),
    def
  )
  assert.deepEqual(
    sanitizeAppSettings({ locale: 'en', unboxOnOpen: false, globalGrain: false, closeToTray: true }),
    { version: 1, locale: 'en', albumSlideshow: false, unboxOnOpen: false, globalGrain: false, closeToTray: true }
  )
})

test('album slideshows require explicit opt-in, including for existing settings', () => {
  const old = { version: 1, locale: 'en', unboxOnOpen: false, globalGrain: true, closeToTray: true }
  for (const value of [undefined, null, 'true', 1, false]) {
    const stored = JSON.stringify({ ...old, albumSlideshow: value })
    assert.deepEqual(loadAppSettings({ getItem: () => stored }), { ...old, albumSlideshow: false })
  }
})

test('app settings load/save round-trip via injected storage', () => {
  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }

  assert.deepEqual(loadAppSettings(storage), createDefaultAppSettings())
  saveAppSettings(
    { version: 1, locale: 'en', albumSlideshow: true, unboxOnOpen: false, globalGrain: true, closeToTray: true },
    storage
  )
  const loaded = loadAppSettings(storage)
  assert.equal(loaded.locale, 'en')
  assert.equal(loaded.albumSlideshow, true)
  saveAppSettings({ ...loaded, albumSlideshow: false }, storage)
  assert.equal(loadAppSettings(storage).albumSlideshow, false)
  assert.equal(loaded.unboxOnOpen, false)
  assert.equal(loaded.globalGrain, true)
  assert.equal(loaded.closeToTray, true)
})

test('formatCacheBytes renders readable archival storage units', () => {
  assert.equal(formatCacheBytes(0), '0 B')
  assert.equal(formatCacheBytes(512), '512 B')
  assert.equal(formatCacheBytes(1536), '1.5 KB')
  assert.equal(formatCacheBytes(48 * 1024 * 1024), '48.0 MB')
})

test('bilingual strings and shortcut cheatsheet groups are populated for zh and en', () => {
  const zh = getStrings('zh')
  const en = getStrings('en')
  assert.ok(zh.nav.settings.length > 0)
  assert.ok(en.nav.settings.length > 0)
  assert.notEqual(zh.settings.title, en.settings.title)
  assert.equal(zh.settings.light, '浅色')
  assert.equal(en.settings.dark, 'DARK')
  assert.deepEqual(Object.keys(zh.settings), Object.keys(en.settings))
  assert.ok(Object.values(en.settings).every(s => !/[\u3400-\u9fff]/u.test(s) || s === en.settings.zhOption))

  const zhGroups = getShortcutGroups('zh')
  const enGroups = getShortcutGroups('en')
  assert.equal(zhGroups.length, 5)
  assert.equal(enGroups.length, 5)
  assert.ok(zhGroups.every((g) => g.items.length >= 2))
  assert.ok(enGroups.every((g) => g.items.length >= 2))
  assert.ok(enGroups.find(g => g.id === 'video')?.title.startsWith('03 '))
  assert.ok(zhGroups.find(g => g.id === 'signal')?.title.startsWith('04 '))
})

test('sessionState sanitizes, persists, and patches browse/layout/filter preferences', () => {
  const mem = new Map<string, string>()
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v)
  }
  assert.deepEqual(sanitizeSessionState(null), DEFAULT_SESSION_STATE)
  assert.equal(DEFAULT_SESSION_STATE.browseMode, 'items')
  assert.equal(sanitizeSessionState({ browseMode: 'groups' }).browseMode, 'groups')
  assert.deepEqual(
    sanitizeSessionState({
      browseMode: 'bad',
      archiveLayout: 'cube',
      archiveFilter: 'raw',
      archiveSort: 'random',
      archiveSortDir: 'up'
    }),
    DEFAULT_SESSION_STATE
  )
  assert.deepEqual(loadSessionState(storage), DEFAULT_SESSION_STATE)
  patchSessionState({ browseMode: 'items', archiveLayout: 'grid', archiveFilter: 'photo' }, storage)
  patchSessionState({ archiveSort: 'year', archiveSortDir: 'desc' }, storage)
  assert.deepEqual(loadSessionState(storage), {
    version: 1,
    browseMode: 'items',
    archiveLayout: 'grid',
    archiveFilter: 'photo',
    archiveSort: 'year',
    archiveSortDir: 'desc'
  })
})

test('formatWindowTitle reflects active video, playing track, selected specimen, and fallback', () => {
  assert.equal(
    formatWindowTitle({ scene: 'video', playing: true, trackTitle: 'BGM', videoTitle: ' Endfield  PV ' }),
    '▶ Endfield PV — AarE Archive'
  )
  assert.equal(
    formatWindowTitle({ scene: 'signal', playing: true, trackTitle: '01 Telemetry Prelude', selectedArchiveNo: 'ARC-01', selectedTitle: 'Album' }),
    '▶ 01 Telemetry Prelude — AarE Archive'
  )
  assert.equal(
    formatWindowTitle({ scene: 'archive', playing: false, trackTitle: 'Paused Track', selectedArchiveNo: 'ARC-009', selectedTitle: 'Rhine Lab' }),
    'ARC-009 · Rhine Lab — AarE Archive'
  )
  assert.equal(
    formatWindowTitle({ scene: 'viewer', playing: false, selectedArchiveNo: 'PIC-042', selectedTitle: 'Portrait' }),
    'PIC-042 · Portrait — AarE Archive'
  )
  assert.equal(
    formatWindowTitle({ scene: 'style', playing: false, selectedArchiveNo: 'ARC-009', selectedTitle: 'Rhine Lab' }),
    'AarE Archive'
  )
  assert.equal(
    formatWindowTitle({ scene: 'archive', playing: false }),
    'AarE Archive'
  )
})

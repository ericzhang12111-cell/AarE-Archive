import { test } from 'node:test'
import assert from 'node:assert/strict'
import { get } from 'svelte/store'
import { INTERFACE_KEY, interfaceStyle, loadInterface, selectInterface, sessionOnly } from './interfacePreference.ts'
import { createDefaultStyleConfig, saveStyleConfig, STYLE_STORAGE_KEY } from './store.ts'
import { applyStudioPreset } from './types.ts'

test('new installs and upgraded profiles without a valid UI preference both prompt', () => {
  for (const value of [null, '', 'auto', 'Classic', 'undefined']) {
    assert.equal(loadInterface({ getItem: () => value }), null)
  }
  assert.equal(loadInterface({ getItem() { throw new Error('access denied') } }), null)
})

test('a saved choice survives restart, Studio changes and resets without modifying legacy data', () => {
  const values = new Map([[STYLE_STORAGE_KEY, '{"theme":"light","version":1}']])
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) }
  }
  assert.equal(loadInterface(storage), null)
  const previous = values.get(STYLE_STORAGE_KEY)
  selectInterface('classic', storage)
  assert.equal(values.get(STYLE_STORAGE_KEY), previous)
  assert.equal(loadInterface(storage), 'classic')
  selectInterface('fusion', storage)
  saveStyleConfig(applyStudioPreset(createDefaultStyleConfig(), 'rhine-lab'), storage)
  assert.equal(loadInterface(storage), 'fusion')
  saveStyleConfig(createDefaultStyleConfig(), storage)
  assert.equal(loadInterface(storage), 'fusion')
  selectInterface('classic', storage)
  assert.equal(values.get(INTERFACE_KEY), 'classic')
  assert.equal(get(interfaceStyle), 'classic')
})

test('storage failure allows a session-only choice and can be retried', () => {
  selectInterface('fusion', { setItem() { throw new Error('quota') } })
  assert.equal(get(interfaceStyle), 'fusion')
  assert.equal(get(sessionOnly), true)
  selectInterface('fusion', { setItem() {} })
  assert.equal(get(sessionOnly), false)
})

test('URL ?ui= override selects classic (or swiss alias) or fusion without clobbering storage', () => {
  const values = new Map([[INTERFACE_KEY, 'classic']])
  const storage = { getItem: (key: string) => values.get(key) ?? null }
  assert.equal(loadInterface(storage, '?ui=fusion'), 'fusion')
  assert.equal(loadInterface(storage, '?module=viewer&ui=swiss'), 'classic')
  assert.equal(loadInterface(storage, '?ui=classic'), 'classic')
  assert.equal(loadInterface(storage, '?ui=unknown'), 'classic')
  assert.equal(values.get(INTERFACE_KEY), 'classic')
})

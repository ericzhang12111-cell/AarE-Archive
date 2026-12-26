import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { validSlice, type PlaybackSlice } from '../src/shared/ipc.ts'

const slices: PlaybackSlice[] = JSON.parse(readFileSync(new URL('./slices.json', import.meta.url), 'utf8'))
test('CUE boundaries are shared, including non-integer milliseconds', () => {
  assert.ok(slices.every(validSlice))
  assert.equal(slices[0].endTicks, slices[1].startTicks)
  assert.equal(slices[1].endTicks, null)
  for (const overrides of [{ startTicks: -1 }, { timebaseDen: 0 }, { timebaseDen: 2 ** 32 }, { endTicks: 0 }, { startTicks: 0.5 }]) {
    assert.equal(validSlice({ ...slices[0], ...overrides }), false)
  }
})

test('Stage 1 uses a single shell and all three native services', () => {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/Stage1.json', import.meta.url), 'utf8'))
  const base = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'))
  assert.equal(base.build.devUrl, 'http://127.0.0.1:43100')
  assert.equal(config.identifier, 'com.rhine.desktop.stage1')
  assert.deepEqual(config.build.features, ['stage1'])
  assert.equal(config.app.windows[0].dragDropEnabled, true)
  const cargo = readFileSync(new URL('../src-tauri/Cargo.toml', import.meta.url),'utf8')
  const features = cargo.match(/^stage1 = (.*)$/m)?.[1]
  assert.deepEqual(JSON.parse(features ?? '[]').sort(), ['p02-audio','p03-media','p04-library'])
  for (const rule of ['img-src','media-src','connect-src']) {
    const directive = config.app.security.csp.split(';').find((part:string)=>part.trim().startsWith(rule+' '))
    assert.match(directive, /http:\/\/rhine-media\.localhost/)
  }
})

test('Stage 1 enforces minimal capabilities and release bundle settings', () => {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/Stage1.json', import.meta.url), 'utf8'))
  assert.equal(config.productName, 'AarE Archive')
  assert.equal(config.app.windows[0].label, 'main')
  assert.equal(config.bundle.active, true)
  assert.deepEqual(config.bundle.targets, ['nsis', 'msi'])
  for (const relIcon of config.bundle.icon as string[]) {
    assert.equal(existsSync(new URL('../src-tauri/' + relIcon, import.meta.url)), true, `missing icon ${relIcon}`)
  }

  const cap = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'))
  assert.equal(cap.local, true)
  assert.equal(cap.remote, undefined)
  assert.deepEqual(cap.windows, ['main'])
  const perms: string[] = cap.permissions
  assert.equal(perms.includes('core:default'), false)
  assert.equal(perms.some((p) => p.startsWith('core:path:')), false)
  assert.equal(perms.some((p) => p.startsWith('core:webview:allow-create')), false)
  assert.equal(perms.some((p) => p.startsWith('core:event:allow-emit')), false)
  assert.equal(perms.includes('core:window:allow-set-fullscreen'), true)
})

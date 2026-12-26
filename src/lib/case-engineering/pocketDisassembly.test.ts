import { test } from 'node:test'
import assert from 'node:assert/strict'

import { evaluatePocketDisassembly } from './pocketDisassemblyMath.ts'

test('evaluatePocketDisassembly orders locks -> Z-stack -> Y-ejection and turns into 3/4 isometric cutaway', () => {
  const closed = evaluatePocketDisassembly(0, 'inspect')
  assert.equal(closed.cutawayRotY, 0)
  assert.equal(closed.cutawayRotX, 0)
  assert.equal(closed.locksZ, 0)
  assert.equal(closed.stackZ, 0)
  assert.equal(closed.heatsinkY, 0)
  assert.equal(closed.indexY, 0)
  assert.equal(closed.guideOpacity, 0)
  assert.equal(closed.depthScale, 0.48)

  // Early phase (p = 0.10): captive locks unseat before stack starts moving, peripheral Y stays seated
  const early = evaluatePocketDisassembly(0.1, 'single')
  assert.ok(early.locksZ > 0.4)
  assert.equal(early.stackZ, 0)
  assert.equal(early.heatsinkY, 0)
  assert.equal(early.indexY, 0)
  assert.ok(early.cutawayRotY < -0.1)
  assert.ok(early.cutawayRotX > 0.03)
  assert.equal(early.depthScale, 0.62)

  // Mid phase (p = 0.44): locks finished, main Z-stack well underway, guide lines visible, Y peripherals still 0
  const mid = evaluatePocketDisassembly(0.44, 'inspect')
  assert.equal(mid.locksZ, 1)
  assert.ok(mid.stackZ > 0.7 && mid.stackZ < 1)
  assert.equal(mid.guideOpacity, 1)
  assert.equal(mid.heatsinkY, 0)
  assert.equal(mid.indexY, 0)

  // Phase 2 (p = 0.70): Z-stack & isometric angle cleared (1), heatsink & index eject along Y
  const phase2 = evaluatePocketDisassembly(0.7, 'unbox')
  assert.equal(phase2.stackZ, 1)
  assert.equal(phase2.cutawayRotY, -0.54)
  assert.equal(phase2.cutawayRotX, 0.18)
  assert.ok(phase2.heatsinkY > 0.5 && phase2.heatsinkY < 1)
  assert.ok(phase2.indexY > 0.3 && phase2.indexY < 1)
  assert.equal(phase2.depthScale, 0.34)

  // Full open (p = 1.0): all axes settled at 1
  const open = evaluatePocketDisassembly(1, 'inspect')
  assert.equal(open.locksZ, 1)
  assert.equal(open.stackZ, 1)
  assert.equal(open.heatsinkY, 1)
  assert.equal(open.indexY, 1)
  assert.equal(open.guideOpacity, 1)
})

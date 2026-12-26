import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyCasePart, evaluateUnboxFrame } from './unboxChoreography.ts'

test('loaded GLB names and split rail materials retain their disassembly roles', () => {
  for (const name of ['Mat_Black_print', 'Mat_金属白001', 'Mat_White_etch', 'Mat_Screen_print', 'Mat_Inner_Frost']) {
    assert.equal(classifyCasePart(name), 'front_cover')
  }
  assert.equal(classifyCasePart('R_rim_L'), 'rail_left')
  assert.equal(classifyCasePart('Mat_Screw_Titanium'), 'latch')
  assert.equal(classifyCasePart('Cube002_1', { min: { x: -2, y: 3.19 }, max: { x: 2, y: 3.27 } }), 'rail_top')
  assert.equal(classifyCasePart('Cube004', { min: { x: 1.86, y: 0.14 }, max: { x: 2, y: 3.16 } }), 'rail_right')
  assert.equal(classifyCasePart('Cube010_1', { min: { x: 1.15, y: 0.2 }, max: { x: 1.77, y: 3.1 } }), 'chassis')
})

test('the detached cover and rear plate clear opposite sides of the photograph', () => {
  const open = evaluateUnboxFrame(0.46)
  const x = (part: keyof typeof open.parts) =>
    open.parts[part].dx * Math.cos(open.caseRotY) + open.parts[part].dz * Math.sin(open.caseRotY)
  assert.ok(x('front_cover') < -2.8)
  assert.ok(x('chassis') > 2.3)
  assert.ok(open.parts.rail_top.dy > 0 && open.parts.rail_bottom.dy < 0)
  assert.ok(open.parts.rail_left.dx < 0 && open.parts.rail_right.dx > 0)
  assert.equal(open.photoExtract, 0)
})

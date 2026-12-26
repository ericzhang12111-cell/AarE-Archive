import { test } from 'node:test'
import assert from 'node:assert/strict'

import { createDefaultRecipe } from './editRecipe.ts'
import { RecipeHistory } from './recipeHistory.ts'

test('RecipeHistory records edits, ignores no-ops, supports undo/redo, and truncates future branch on new edit', () => {
  const base = createDefaultRecipe()
  const hist = new RecipeHistory(base, 5)
  assert.equal(hist.canUndo(), false)
  assert.equal(hist.canRedo(), false)

  assert.equal(hist.push({ ...base }), false)

  const step1 = { ...base, exposure: 18 }
  const step2 = { ...step1, contrast: -12 }
  assert.equal(hist.push(step1), true)
  assert.equal(hist.push(step2), true)
  assert.equal(hist.canUndo(), true)
  assert.equal(hist.canRedo(), false)

  const u1 = hist.undo()!
  assert.equal(u1.exposure, 18)
  assert.equal(u1.contrast, 0)
  assert.equal(hist.canRedo(), true)

  const u0 = hist.undo()!
  assert.equal(u0.exposure, 0)
  assert.equal(hist.canUndo(), false)

  const r1 = hist.redo()!
  assert.equal(r1.exposure, 18)

  // Branching from middle drops old redo tail
  const branch = { ...r1, warmth: 25 }
  hist.push(branch)
  assert.equal(hist.canRedo(), false)
  assert.equal(hist.current().warmth, 25)
  assert.equal(hist.current().contrast, 0)
})

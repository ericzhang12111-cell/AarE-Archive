import { cloneRecipe } from './editRecipe.ts'
import type { EditRecipe } from './types.ts'

export function recipesEqual(a: EditRecipe, b: EditRecipe): boolean {
  if (
    a.version !== b.version ||
    a.rotation !== b.rotation ||
    a.flipH !== b.flipH ||
    a.flipV !== b.flipV ||
    a.exposure !== b.exposure ||
    a.contrast !== b.contrast ||
    a.highlights !== b.highlights ||
    a.shadows !== b.shadows ||
    a.saturation !== b.saturation ||
    a.warmth !== b.warmth ||
    a.grain !== b.grain ||
    a.preset !== b.preset
  ) {
    return false
  }
  if (
    Math.abs(a.crop.x - b.crop.x) > 1e-5 ||
    Math.abs(a.crop.y - b.crop.y) > 1e-5 ||
    Math.abs(a.crop.w - b.crop.w) > 1e-5 ||
    Math.abs(a.crop.h - b.crop.h) > 1e-5
  ) {
    return false
  }
  return JSON.stringify(a.curves ?? null) === JSON.stringify(b.curves ?? null)
}

export class RecipeHistory {
  private readonly maxEntries: number
  private stack: EditRecipe[] = []
  private cursor = -1

  constructor(initial: EditRecipe, maxEntries = 50) {
    this.maxEntries = Math.max(2, maxEntries)
    this.reset(initial)
  }

  reset(initial: EditRecipe): void {
    this.stack = [cloneRecipe(initial)]
    this.cursor = 0
  }

  current(): EditRecipe {
    return cloneRecipe(this.stack[this.cursor])
  }

  canUndo(): boolean {
    return this.cursor > 0
  }

  canRedo(): boolean {
    return this.cursor >= 0 && this.cursor < this.stack.length - 1
  }

  push(next: EditRecipe): boolean {
    const cur = this.stack[this.cursor]
    if (cur && recipesEqual(cur, next)) return false
    if (this.cursor < this.stack.length - 1) {
      this.stack = this.stack.slice(0, this.cursor + 1)
    }
    this.stack.push(cloneRecipe(next))
    if (this.stack.length > this.maxEntries) {
      const drop = this.stack.length - this.maxEntries
      this.stack.splice(0, drop)
    }
    this.cursor = this.stack.length - 1
    return true
  }

  undo(): EditRecipe | null {
    if (!this.canUndo()) return null
    this.cursor -= 1
    return this.current()
  }

  redo(): EditRecipe | null {
    if (!this.canRedo()) return null
    this.cursor += 1
    return this.current()
  }
}

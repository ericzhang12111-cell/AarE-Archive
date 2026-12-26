import {
  PRESETS,
  clampCrop,
  cloneRecipe,
  createDefaultRecipe,
  isRecipeModified
} from './editRecipe.ts'
import { areCurvesModified, sanitizeCurves } from './toneCurve.ts'
import type { CropBox, EditPreset, EditRecipe } from './types.ts'

export const EDIT_RECIPES_STORAGE_KEY = 'rhine.stage1.editRecipes.v1'

function clampTone(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.max(-100, Math.min(100, Math.round(num)))
}

function clampGrain(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return 0
  return Math.max(0, Math.min(100, Math.round(num)))
}

function sanitizeRotation(value: unknown): 0 | 90 | 180 | 270 {
  if (value === 90 || value === 180 || value === 270) return value
  return 0
}

function sanitizePreset(value: unknown): EditPreset {
  if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, value)) {
    return value as EditPreset
  }
  return 'original'
}

export function sanitizeEditRecipe(raw: unknown): EditRecipe | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const base = createDefaultRecipe()
  const rawCrop = r.crop && typeof r.crop === 'object' ? (r.crop as Partial<CropBox>) : base.crop

  const cleanCurves = sanitizeCurves(r.curves)
  return {
    version: 1,
    rotation: sanitizeRotation(r.rotation),
    flipH: Boolean(r.flipH),
    flipV: Boolean(r.flipV),
    crop: clampCrop({
      x: typeof rawCrop.x === 'number' ? rawCrop.x : 0,
      y: typeof rawCrop.y === 'number' ? rawCrop.y : 0,
      w: typeof rawCrop.w === 'number' ? rawCrop.w : 1,
      h: typeof rawCrop.h === 'number' ? rawCrop.h : 1
    }),
    exposure: clampTone(r.exposure),
    contrast: clampTone(r.contrast),
    highlights: clampTone(r.highlights),
    shadows: clampTone(r.shadows),
    saturation: clampTone(r.saturation),
    warmth: clampTone(r.warmth),
    grain: clampGrain(r.grain),
    preset: sanitizePreset(r.preset),
    ...(areCurvesModified(cleanCurves) ? { curves: cleanCurves } : {})
  }
}

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null
  } catch {
    return null
  }
}

export function loadEditRecipes(storage?: Storage | null): Record<string, EditRecipe> {
  const store = resolveStorage(storage)
  if (!store) return {}
  try {
    const raw = store.getItem(EDIT_RECIPES_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, EditRecipe> = {}
    for (const [itemId, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!itemId) continue
      const clean = sanitizeEditRecipe(val)
      if (clean && isRecipeModified(clean)) {
        out[itemId] = clean
      }
    }
    return out
  } catch {
    return {}
  }
}

export function saveEditRecipes(
  recipes: Record<string, EditRecipe>,
  storage?: Storage | null
): Record<string, EditRecipe> {
  const clean: Record<string, EditRecipe> = {}
  for (const [itemId, recipe] of Object.entries(recipes)) {
    if (!itemId) continue
    const normalized = sanitizeEditRecipe(recipe)
    if (normalized && isRecipeModified(normalized)) {
      clean[itemId] = cloneRecipe(normalized)
    }
  }
  const store = resolveStorage(storage)
  if (store) {
    try {
      if (Object.keys(clean).length === 0) {
        store.removeItem(EDIT_RECIPES_STORAGE_KEY)
      } else {
        store.setItem(EDIT_RECIPES_STORAGE_KEY, JSON.stringify(clean))
      }
    } catch {
      // Ignore storage quota / privacy mode write errors; in-memory state still updates.
    }
  }
  return clean
}

export function upsertEditRecipe(
  current: Record<string, EditRecipe>,
  itemId: string,
  recipe: EditRecipe,
  storage?: Storage | null
): Record<string, EditRecipe> {
  const next = { ...current }
  const normalized = sanitizeEditRecipe(recipe)
  if (!itemId || !normalized || !isRecipeModified(normalized)) {
    delete next[itemId]
  } else {
    next[itemId] = cloneRecipe(normalized)
  }
  return saveEditRecipes(next, storage)
}

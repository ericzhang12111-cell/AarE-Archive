import type { ExifSummary } from './types.ts'

export function formatShutter(num: number, den: number): string {
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) {
    return ''
  }
  const sec = num / den
  if (sec >= 1) {
    return `${Number(sec.toFixed(sec >= 10 ? 0 : 1))}s`
  }
  const inv = den / num
  // Tolerate IEEE-754 near-integers like 1/49 or 1/125 stored in EXIF rationals.
  if (Math.abs(inv - Math.round(inv)) < 1e-3) {
    return `1/${Math.round(inv)}s`
  }
  return `1/${inv.toFixed(1)}s`
}

function readAscii(view: DataView, start: number, count: number): string | undefined {
  if (start < 0 || count <= 0 || start + count > view.byteLength) return undefined
  let out = ''
  for (let i = 0; i < count; i++) {
    const code = view.getUint8(start + i)
    if (code === 0) break
    out += String.fromCharCode(code)
  }
  const trimmed = out.trim()
  return trimmed.length ? trimmed : undefined
}

function readRational(view: DataView, offset: number, le: boolean): [number, number] | undefined {
  if (offset < 0 || offset + 8 > view.byteLength) return undefined
  return [view.getUint32(offset, le), view.getUint32(offset + 4, le)]
}

function readIfdTags(
  view: DataView,
  tiffStart: number,
  ifdRelOffset: number,
  le: boolean
): Map<number, { type: number; count: number; valueOffset: number; inline: boolean }> {
  const map = new Map<number, { type: number; count: number; valueOffset: number; inline: boolean }>()
  const ifdPos = tiffStart + ifdRelOffset
  if (ifdRelOffset === 0 || ifdPos < tiffStart || ifdPos + 2 > view.byteLength) return map

  const count = Math.min(256, view.getUint16(ifdPos, le))
  let pos = ifdPos + 2
  for (let i = 0; i < count; i++) {
    if (pos + 12 > view.byteLength) break
    const tag = view.getUint16(pos, le)
    const type = view.getUint16(pos + 2, le)
    const valCount = view.getUint32(pos + 4, le)
    const elemSize = type === 1 || type === 2 || type === 7 ? 1 : type === 3 ? 2 : type === 4 ? 4 : type === 5 || type === 10 ? 8 : 0
    if (elemSize > 0 && valCount > 0) {
      const totalBytes = elemSize * valCount
      if (totalBytes <= 4) {
        map.set(tag, { type, count: valCount, valueOffset: pos + 8, inline: true })
      } else {
        const rel = view.getUint32(pos + 8, le)
        const abs = tiffStart + rel
        if (abs >= tiffStart && abs + totalBytes <= view.byteLength) {
          map.set(tag, { type, count: valCount, valueOffset: abs, inline: false })
        }
      }
    }
    pos += 12
  }
  return map
}

function parseTiffBlock(view: DataView, tiffStart: number): ExifSummary | null {
  if (tiffStart + 8 > view.byteLength) return null
  const b0 = view.getUint8(tiffStart)
  const b1 = view.getUint8(tiffStart + 1)
  let le: boolean
  if (b0 === 0x49 && b1 === 0x49) le = true
  else if (b0 === 0x4d && b1 === 0x4d) le = false
  else return null

  if (view.getUint16(tiffStart + 2, le) !== 42) return null
  const firstIfdRel = view.getUint32(tiffStart + 4, le)
  const ifd0 = readIfdTags(view, tiffStart, firstIfdRel, le)

  const summary: ExifSummary = {}
  const makeEntry = ifd0.get(0x010f)
  if (makeEntry?.type === 2) summary.make = readAscii(view, makeEntry.valueOffset, makeEntry.count)
  const modelEntry = ifd0.get(0x0110)
  if (modelEntry?.type === 2) summary.model = readAscii(view, modelEntry.valueOffset, modelEntry.count)
  const orientEntry = ifd0.get(0x0112)
  if (orientEntry?.type === 3) summary.orientation = view.getUint16(orientEntry.valueOffset, le)
  const dateEntry = ifd0.get(0x0132)
  if (dateEntry?.type === 2) summary.capturedAt = readAscii(view, dateEntry.valueOffset, dateEntry.count)

  const exifPtrEntry = ifd0.get(0x8769)
  if (exifPtrEntry && (exifPtrEntry.type === 4 || exifPtrEntry.type === 3)) {
    const exifRel =
      exifPtrEntry.type === 4
        ? view.getUint32(exifPtrEntry.valueOffset, le)
        : view.getUint16(exifPtrEntry.valueOffset, le)
    const exifIfd = readIfdTags(view, tiffStart, exifRel, le)

    const expEntry = exifIfd.get(0x829a)
    if (expEntry?.type === 5) {
      const rat = readRational(view, expEntry.valueOffset, le)
      if (rat) {
        const s = formatShutter(rat[0], rat[1])
        if (s) summary.shutter = s
      }
    }

    const fEntry = exifIfd.get(0x829d)
    if (fEntry?.type === 5) {
      const rat = readRational(view, fEntry.valueOffset, le)
      if (rat && rat[1] > 0) {
        const val = rat[0] / rat[1]
        if (val > 0 && Number.isFinite(val)) {
          summary.aperture = `f/${Number(val.toFixed(val >= 10 ? 0 : 1))}`
        }
      }
    }

    const isoEntry = exifIfd.get(0x8827) ?? exifIfd.get(0x8833)
    if (isoEntry) {
      const isoVal =
        isoEntry.type === 3
          ? view.getUint16(isoEntry.valueOffset, le)
          : isoEntry.type === 4
            ? view.getUint32(isoEntry.valueOffset, le)
            : 0
      if (isoVal > 0) summary.iso = `ISO ${isoVal}`
    }

    const origDateEntry = exifIfd.get(0x9003)
    if (origDateEntry?.type === 2) {
      summary.capturedAt = readAscii(view, origDateEntry.valueOffset, origDateEntry.count) ?? summary.capturedAt
    }

    const focalEntry = exifIfd.get(0x920a)
    if (focalEntry?.type === 5) {
      const rat = readRational(view, focalEntry.valueOffset, le)
      if (rat && rat[1] > 0) {
        const mm = rat[0] / rat[1]
        if (mm > 0 && Number.isFinite(mm)) {
          summary.focalLength = `${Number(mm.toFixed(1))} mm`
        }
      }
    }

    const lensEntry = exifIfd.get(0xa434)
    if (lensEntry?.type === 2) {
      summary.lens = readAscii(view, lensEntry.valueOffset, lensEntry.count)
    }
  }

  return Object.values(summary).some((v) => v !== undefined) ? summary : null
}

export function parseExifFromBytes(bytes: Uint8Array): ExifSummary | null {
  if (bytes.byteLength < 12) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  // Raw TIFF header support
  if ((bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d)) {
    return parseTiffBlock(view, 0)
  }

  // JPEG SOI marker 0xFF 0xD8
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null

  let pos = 2
  while (pos + 4 <= bytes.byteLength) {
    if (bytes[pos] !== 0xff) break
    while (pos < bytes.byteLength && bytes[pos] === 0xff) pos++
    if (pos >= bytes.byteLength) break
    const marker = bytes[pos]
    pos++

    // Standalone markers (RSTn, TEM, SOI) or end markers (SOS / EOI)
    if (marker === 0xda || marker === 0xd9) break
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue

    if (pos + 2 > bytes.byteLength) break
    const segLen = view.getUint16(pos, false)
    if (segLen < 2 || pos + segLen > bytes.byteLength) break

    if (marker === 0xe1 && segLen >= 8) {
      const sig = readAscii(view, pos + 2, 6)
      // APP1 Exif signature: "Exif\0\0"
      if (
        sig === 'Exif' &&
        bytes[pos + 6] === 0 &&
        bytes[pos + 7] === 0
      ) {
        return parseTiffBlock(view, pos + 8)
      }
    }

    pos += segLen
  }

  return null
}

export async function readExif(url: string, signal?: AbortSignal): Promise<ExifSummary | null> {
  if (!url) return null
  if (url.startsWith('data:') && !url.startsWith('data:image/jpeg') && !url.startsWith('data:image/jpg')) {
    return null
  }
  try {
    const res = await fetch(url, {
      signal,
      headers: url.startsWith('data:') || url.startsWith('blob:') ? undefined : { Range: 'bytes=0-131071' }
    })
    if (!res.ok) return null
    const buf = await res.arrayBuffer()
    if (signal?.aborted) return null
    return parseExifFromBytes(new Uint8Array(buf))
  } catch {
    return null
  }
}

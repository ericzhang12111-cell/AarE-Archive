import type { ExportFormat, ExportSaveResult } from './types.ts'

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export async function saveExportBlob(
  blob: Blob,
  fileName: string,
  format: ExportFormat
): Promise<ExportSaveResult> {
  const ext = format === 'jpeg' ? 'jpg' : format
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const savedPath = await invoke<string | null>('p03_save_export_image', bytes, {
      headers: {
        'x-file-name': encodeURIComponent(fileName),
        'x-export-ext': ext
      }
    })
    if (!savedPath) return { status: 'cancelled' }
    return { status: 'saved', path: savedPath }
  }

  const url = URL.createObjectURL(blob)
  try {
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    return { status: 'saved', path: fileName }
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

export async function pickBatchExportDir(): Promise<{ token: string; dirPath: string } | null> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core')
    return invoke<{ token: string; dirPath: string } | null>('p03_pick_export_dir', {})
  }
  return { token: 'browser', dirPath: 'Browser Downloads' }
}

export async function saveBatchExportBlob(
  token: string,
  blob: Blob,
  fileName: string,
  format: ExportFormat
): Promise<string> {
  const ext = format === 'jpeg' ? 'jpg' : format
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    return invoke<string>('p03_save_batch_export_file', bytes, {
      headers: {
        'x-export-token': token,
        'x-file-name': encodeURIComponent(fileName),
        'x-export-ext': ext
      }
    })
  }
  const res = await saveExportBlob(blob, fileName, format)
  return res.status === 'saved' ? res.path : fileName
}

export async function copyCanvasPngToClipboard(canvas: HTMLCanvasElement): Promise<boolean> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard?.write ||
    typeof ClipboardItem === 'undefined'
  ) {
    return false
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) return false
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

// Browser-side image preparation for one-time secrets.
//
// Re-encoding through a canvas drops EXIF/GPS metadata and applies the EXIF
// orientation before encryption. GIFs are passed through unchanged: a canvas
// would flatten an animation to one frame, and GIF has no EXIF/GPS block.

const MAX_SIDE = 4096

export interface NormalizedImage {
  mime: string
  name: string
  bytes: Uint8Array
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality))
}

export async function normalizeSecretImage(file: File): Promise<NormalizedImage> {
  if (file.type === 'image/gif') {
    return {
      mime: file.type,
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    }
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('Could not read that image')
  }

  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not prepare that image')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)

    const preferred =
      file.type === 'image/png'
        ? 'image/png'
        : file.type === 'image/webp'
          ? 'image/webp'
          : 'image/jpeg'
    let blob = await canvasToBlob(
      canvas,
      preferred,
      preferred === 'image/png' ? undefined : 0.92,
    )
    if (!blob && preferred !== 'image/png') {
      blob = await canvasToBlob(canvas, 'image/png')
    }
    if (!blob) throw new Error('Could not prepare that image')

    return {
      mime: blob.type || preferred,
      name: file.name,
      bytes: new Uint8Array(await blob.arrayBuffer()),
    }
  } finally {
    bitmap.close()
  }
}

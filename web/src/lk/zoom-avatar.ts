export async function importZoomAvatar(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 3_000_000) throw new Error('Choose a PNG, JPEG or WebP under 3 MB.')
  const source = await createImageBitmap(file, { resizeWidth: 144, resizeHeight: 144, resizeQuality: 'high' })
  try {
    const canvas = document.createElement('canvas')
    canvas.width = source.width; canvas.height = source.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not read this avatar.')
    context.drawImage(source, 0, 0)
    const image = canvas.toDataURL('image/webp', 0.8)
    if (!image.startsWith('data:image/webp;base64,') || image.length > 70_000) throw new Error('Could not read this avatar.')
    return image
  } finally { source.close() }
}

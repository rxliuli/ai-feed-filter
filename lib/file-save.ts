export function isIOS(): boolean {
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent))
  )
}

export async function fileSave(blob: Blob, filename: string): Promise<boolean> {
  if (isIOS()) {
    const mimeType = blob.type.split(';')[0]?.trim() || 'application/octet-stream'
    const file = new File([blob], filename, { type: mimeType })
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] })
        return true
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return false
        }
        throw err
      }
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  return true
}

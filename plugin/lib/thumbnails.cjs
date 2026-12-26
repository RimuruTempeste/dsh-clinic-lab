'use strict'
// Window thumbnails for the target picker. Electron's desktopCapturer gives us
// native window previews (like Win+Tab) without asking DSH for a screenshot of
// each window. Only the main process passes desktopCapturer in; everything
// here is plain data so it can be tested with Node.
const SOURCE_ID = /^window:([^:]+):\d+$/
const THUMBNAIL_SIZE = { width: 480, height: 300 }
const JPEG_QUALITY = 82

function sourceWindowId(source) {
  const match = String(source?.id || '').match(SOURCE_ID)
  return match ? match[1] : ''
}

function dataUrl(prefix, buffer) {
  return buffer?.length ? prefix + buffer.toString('base64') : ''
}

function encodeSource(source) {
  if (!source?.thumbnail || source.thumbnail.isEmpty?.() || typeof source.thumbnail.toJPEG !== 'function') return null
  try {
    const image = dataUrl('data:image/jpeg;base64,', source.thumbnail.toJPEG(JPEG_QUALITY))
    if (!image) return null
    let icon = ''
    if (source.appIcon && !source.appIcon.isEmpty?.() && typeof source.appIcon.toPNG === 'function')
      icon = dataUrl('data:image/png;base64,', source.appIcon.toPNG())
    return { image, icon }
  } catch {
    return null
  }
}

// Match by the window identifier CUA reported. Some systems use another id
// scheme for desktopCapturer, so an unmatched window may fall back to a title
// only when that title is unique among still-unclaimed sources. Windows ids
// are the same HWND in both APIs, so a mismatch there stays blank rather than
// risking a preview of a different window.
function matchWindowSources(windows, sources, { titleFallback = true } = {}) {
  const list = Array.isArray(sources) ? sources : []
  const byId = new Map()
  for (const source of list) {
    const id = sourceWindowId(source)
    if (id && !byId.has(id)) byId.set(id, source)
  }
  const taken = new Set()
  const found = windows.map((win) => {
    const source = byId.get(String(win?.windowId)) || null
    if (source) taken.add(source)
    return source
  })
  if (!titleFallback) return found
  return found.map((source, i) => {
    if (source) return source
    const title = windows[i]?.title
    if (!title) return null
    const candidates = list.filter((s) => s.name === title && !taken.has(s))
    if (candidates.length !== 1) return null
    taken.add(candidates[0])
    return candidates[0]
  })
}

function createThumbnails({ desktopCapturer, logger = console, platform = process.platform } = {}) {
  const capture = async (windows) => {
    const list = Array.isArray(windows) ? windows : []
    const blank = list.map(() => null)
    if (!desktopCapturer || !list.length) return blank
    try {
      const sources = await desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: THUMBNAIL_SIZE,
        fetchWindowIcons: true,
      })
      return matchWindowSources(list, sources, { titleFallback: platform !== 'win32' }).map((source) =>
        source ? encodeSource(source) : null,
      )
    } catch (err) {
      logger?.warn?.('window thumbnails unavailable:', err?.message || err)
      return blank
    }
  }
  return { capture }
}

module.exports = { createThumbnails, matchWindowSources, encodeSource, sourceWindowId }

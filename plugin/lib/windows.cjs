'use strict'
// Native top-level windows for the flat picker. The list comes from the same
// Win32 HWND identifiers that desktopCapturer and DSH Computer Use use, so a
// chosen card can be matched directly by id. Everything is plain data so the
// parsing can be unit-tested without Electron.
const path = require('node:path')
const { execFile } = require('node:child_process')
const { sourceWindowId } = require('./thumbnails.cjs')

const SCRIPT = path.join(__dirname, 'windows.ps1')
const POWERSHELL_ARGS = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']
const SCREENSHOT_SIZE = { width: 1600, height: 1600 }

function parseWindows(text) {
  const raw = String(text || '').trim()
  if (!raw) return []
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    throw Error('窗口列表格式异常。')
  }
  const list = Array.isArray(data) ? data : [data]
  return list
    .filter((w) => w && w.hwnd && typeof w.title === 'string' && w.title.trim())
    .map((w) => ({
      hwnd: String(w.hwnd),
      pid: Number(w.pid) || 0,
      width: Number(w.width) || 0,
      height: Number(w.height) || 0,
      title: String(w.title).trim(),
      app: String(w.app || ''),
      exe: String(w.exe || ''),
    }))
}

function listWindows({ platform = process.platform, exec = execFile, script = SCRIPT } = {}) {
  if (platform !== 'win32') return Promise.resolve([])
  return new Promise((resolve, reject) => {
    try {
      exec('powershell.exe', [...POWERSHELL_ARGS, script], {
        encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024,
      }, (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || err.message || '').trim().split(/\r?\n/)[0].slice(0, 140)
          return reject(Error('无法读取窗口列表' + (detail ? '：' + detail : '。')))
        }
        try {
          resolve(parseWindows(stdout))
        } catch (e) {
          reject(e)
        }
      })
    } catch (err) {
      reject(Error('无法读取窗口列表：' + String(err?.message || err).slice(0, 140)))
    }
  })
}

function createWindowCapture({ desktopCapturer, logger = console } = {}) {
  // Large screenshot used only for the visual model. Small picker cards keep
  // using thumbnails.createThumbnails; this one returns raw JPEG bytes.
  async function shot(windowId) {
    if (!desktopCapturer) throw Error('窗口截图不可用。')
    let sources
    try {
      sources = await desktopCapturer.getSources({
        types: ['window'], thumbnailSize: SCREENSHOT_SIZE, fetchWindowIcons: false,
      })
    } catch (err) {
      logger?.warn?.('window screenshot unavailable:', err?.message || err)
      throw Error('无法截取所选窗口，请保持窗口可见后重试。')
    }
    let thumb
    try {
      const source = (sources || []).find((s) => sourceWindowId(s) === String(windowId))
      thumb = source?.thumbnail
    } catch {
      throw Error('未能截取所选窗口的画面，请保持窗口可见后重试。')
    }
    if (!thumb || (typeof thumb.isEmpty === 'function' && thumb.isEmpty())) {
      throw Error('未能截取所选窗口的画面，请保持窗口可见后重试。')
    }
    let size, buffer
    try {
      size = thumb.getSize()
      buffer = thumb.toJPEG(88)
    } catch {
      throw Error('未能截取所选窗口的画面，请保持窗口可见后重试。')
    }
    if (!buffer?.length || !(size?.width > 0) || !(size?.height > 0)) {
      throw Error('未能截取所选窗口的画面，请保持窗口可见后重试。')
    }
    return { buffer, width: size.width, height: size.height, mime: 'image/jpeg' }
  }
  return { shot }
}

module.exports = { parseWindows, listWindows, createWindowCapture }

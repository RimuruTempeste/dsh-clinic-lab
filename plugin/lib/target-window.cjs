'use strict'
const fs = require('node:fs')
const path = require('node:path')
const childProcess = require('node:child_process')

const TARGET_TITLE = '门诊病历 - Windows 客户端'
const READONLY_MARK = '只读预览'
const EXE_NAME = '门诊病历.exe'
const DEFAULT_POLL_MS = 300
const DEFAULT_TIMEOUT_MS = 8000
const SCRIPT = path.join(__dirname, 'target-window.ps1')

const trimPath = (value) => {
  if (typeof value !== 'string') return ''
  let s = value.trim()
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))
    s = s.slice(1, -1).trim()
  return s
}

function resolveTargetPath({ env = process.env, settings = {}, appRoot = path.resolve(__dirname, '..', '..'), existsSync = fs.existsSync } = {}) {
  const fromEnv = trimPath(env?.CLINIC_TARGET_EXE)
  const fromSettings = trimPath(settings?.targetExePath)
  const picked = fromEnv
    ? { source: 'env', path: path.resolve(fromEnv) }
    : fromSettings
      ? { source: 'settings', path: path.resolve(fromSettings) }
      : { source: 'default', path: path.resolve(appRoot, '..', EXE_NAME) }
  const exists = (() => {
    try {
      return !!existsSync(picked.path)
    } catch {
      return false
    }
  })()
  return { ...picked, exists }
}

function isReadOnlyTitle(title) {
  return String(title || '').includes(READONLY_MARK)
}

function exeTail(exe) {
  return String(exe || '').replace(/\//g, '\\').split('\\').pop().toLowerCase()
}

function matchesClinicWindow(row) {
  if (!row || !row.hwnd) return false
  const title = String(row.title || '').trim()
  if (/^门诊听记/.test(title)) return false
  if (title.startsWith('门诊病历')) return true
  if (String(row.app || row.appName || row.processName || '').trim() === '门诊病历') return true
  if (exeTail(row.exe) === EXE_NAME.toLowerCase()) return true
  return false
}

function normalizeRow(row) {
  if (!row || typeof row !== 'object') return null
  const hwndValue = row.hwnd ?? row.windowId
  if (hwndValue === undefined || hwndValue === null || String(hwndValue).trim() === '' || String(hwndValue) === '0')
    return null
  return {
    hwnd: String(hwndValue),
    pid: Number(row.pid) || 0,
    title: String(row.title || '').trim(),
    app: String(row.app || row.appName || row.processName || '').trim(),
    exe: String(row.exe || '').trim(),
    width: Number(row.width) || 0,
    height: Number(row.height) || 0,
    minimized: row.minimized === true || row.minimized === 1 || row.minimized === '1',
    visible: row.visible === undefined ? true : row.visible === true || row.visible === 1 || row.visible === '1',
    readOnly: row.readOnly === true || isReadOnlyTitle(row.title),
  }
}

function parseTargetWindowRows(raw) {
  let data
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw || '[]')
    } catch {
      throw Error('窗口列表格式异常')
    }
  } else data = raw
  const rows = Array.isArray(data) ? data : data && typeof data === 'object' ? [data] : []
  return rows.map(normalizeRow).filter(Boolean)
}

function hwndKey(hwnd) {
  const s = String(hwnd || '')
  if (/^\d+$/.test(s)) {
    try {
      return BigInt(s)
    } catch {
      /* ignore */
    }
  }
  const n = Number.parseInt(s.replace(/[^0-9]/g, ''), 10)
  return Number.isFinite(n) ? BigInt(n) : 0n
}

function latestWindow(rows) {
  return rows.slice().sort((a, b) => {
    const x = hwndKey(a.hwnd)
    const y = hwndKey(b.hwnd)
    return x === y ? 0 : x > y ? -1 : 1
  })[0]
}

function chooseClinicWindow(rows, { exePath = '', ownPids = [] } = {}) {
  const own = new Set((ownPids || []).map(Number).filter(Boolean))
  const list = (Array.isArray(rows) ? rows : parseTargetWindowRows(rows || [])).map(normalizeRow).filter(Boolean)
    .filter((row) => !own.has(row.pid) && matchesClinicWindow(row))
  if (!list.length) return { kind: 'none' }
  const editable = list.filter((row) => !row.readOnly && !isReadOnlyTitle(row.title))
  if (!editable.length) return { kind: 'readonly', window: latestWindow(list), windows: list }
  const exact = editable.filter((row) => row.title === TARGET_TITLE)
  if (exact.length) return { kind: 'ready', window: latestWindow(exact), windows: exact }
  if (exePath) {
    const wanted = path.resolve(exePath).toLowerCase()
    const exactExe = editable.filter((row) => row.exe && path.resolve(row.exe).toLowerCase() === wanted)
    if (exactExe.length === 1) return { kind: 'ready', window: exactExe[0], windows: exactExe }
    // 同 exe 的多个非标准标题窗口仍可能有不同病历内容，不能按 hwnd 擅自挑一个。
    if (exactExe.length > 1) return { kind: 'ambiguous', windows: exactExe }
  }
  if (editable.length === 1) return { kind: 'ready', window: editable[0], windows: editable }
  return { kind: 'ambiguous', windows: editable }
}

function execFileAsync(execFile, file, args, options) {
  return new Promise((resolve, reject) => {
    let settled = false
    const done = (error, stdout, stderr) => {
      if (settled) return
      settled = true
      if (error) reject(Object.assign(error, { stderr: String(stderr || '') }))
      else resolve(String(stdout || ''))
    }
    try {
      execFile(file, args, options, done)
    } catch (error) {
      done(error)
    }
  })
}

async function listTargetWindows({ platform = process.platform, execFile = childProcess.execFile, script = SCRIPT } = {}) {
  if (platform !== 'win32') return []
  try {
    const stdout = await execFileAsync(
      execFile,
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', 'list'],
      { timeout: 15000, windowsHide: true, encoding: 'utf8' },
    )
    return parseTargetWindowRows(stdout.trim() || '[]')
  } catch (error) {
    const detail = String(error?.stderr || error?.message || '无法读取窗口').split(/\r?\n/).filter(Boolean)[0]
    throw Error('无法读取窗口列表：' + detail.slice(0, 120))
  }
}

async function windowAction(action, hwnd, { platform = process.platform, execFile = childProcess.execFile, script = SCRIPT } = {}) {
  if (platform !== 'win32') return { ok: false }
  try {
    const stdout = await execFileAsync(
      execFile,
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action, '-Hwnd', String(hwnd)],
      { timeout: 8000, windowsHide: true, encoding: 'utf8' },
    )
    return JSON.parse(stdout.trim() || '{}')
  } catch {
    return { ok: false }
  }
}

function createTargetManager(deps = {}) {
  const {
    listWindows = () => listTargetWindows(),
    spawn,
    existsSync = fs.existsSync,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    pollMs = DEFAULT_POLL_MS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    restoreWindow = (win) => windowAction('restore', win.hwnd),
    foregroundWindow = (win) => windowAction('foreground', win.hwnd),
    prepareWindow = (win) => windowAction('prepare', win.hwnd),
    ownPids = [],
    env = process.env,
    appRoot = path.resolve(__dirname, '..', '..'),
    onLog,
  } = deps

  async function rows() {
    const list = await listWindows()
    return parseTargetWindowRows(list || [])
  }

  function resolve(settings = {}) {
    return resolveTargetPath({ env, settings, appRoot, existsSync })
  }

  async function ensureReady(window, { allowRestore = true, prepare = true } = {}) {
    let win = window
    if (win.minimized) {
      if (!allowRestore) return { ok: false, code: 'minimized', window: win, message: '门诊病历最小化了，请点一下任务栏里的门诊病历再试。' }
      const restored = await restoreWindow(win)
      if (restored?.ok === false) {
        return { ok: false, code: 'minimized', window: win, message: '门诊病历最小化了，请点一下任务栏里的门诊病历再试。' }
      }
      win = { ...win, minimized: false }
    }
    let prepared = null
    if (prepare) {
      prepared = await prepareWindow(win).catch(() => null)
    }
    return { ok: true, window: win, prepared }
  }

  async function locate({ settings = {}, autoStart = true, prepare = true, allowRestore = true } = {}) {
    const resolved = resolve(settings)
    if (!resolved.exists)
      return { ok: false, code: 'missing', path: resolved.path, source: resolved.source, message: '还没有找到门诊病历程序。' }
    const opts = { exePath: resolved.path, ownPids }
    try {
      let choice = chooseClinicWindow(await rows(), opts)
      if (choice.kind === 'readonly')
        return { ok: false, code: 'readonly', window: choice.window, windows: choice.windows, exePath: resolved.path, source: resolved.source, message: '先把门诊病历切回编辑。' }
      if (choice.kind === 'ambiguous')
        return { ok: false, code: 'ambiguous', windows: choice.windows, exePath: resolved.path, source: resolved.source, message: '同时开着多个门诊病历窗口，请在「更多… → 写入窗口」里选一个。' }
      if (choice.kind === 'ready') {
        const ready = await ensureReady(choice.window, { allowRestore, prepare })
        if (!ready.ok) return { ...ready, exePath: resolved.path, source: resolved.source }
        return {
          ok: true,
          window: ready.window,
          windows: choice.windows,
          prepared: ready.prepared,
          exePath: resolved.path,
          source: resolved.source,
        }
      }
      if (!autoStart)
        return { ok: false, code: 'none', exePath: resolved.path, source: resolved.source, message: '门诊病历还没有打开。' }
      try {
        const child = spawn(resolved.path, [], {
          cwd: path.dirname(resolved.path),
          detached: true,
          stdio: 'ignore',
        })
        let spawnError = null
        child?.once?.('error', (error) => { spawnError = error })
        if (child && typeof child.on === 'function' && !child.listenerCount?.('error'))
          child.on('error', (error) => { spawnError = error })
        child?.unref?.()
        onLog?.({ event: 'spawn', exePath: resolved.path })
        const maxPolls = Math.max(1, Math.ceil(Number(timeoutMs) / Math.max(1, Number(pollMs))))
        for (let i = 0; i < maxPolls; i++) {
          await sleep(pollMs)
          if (spawnError) {
            return {
              ok: false,
              code: 'spawn',
              exePath: resolved.path,
              source: resolved.source,
              message: '门诊病历没有打开成功，请手动打开后再试。',
            }
          }
          choice = chooseClinicWindow(await rows(), opts)
          if (choice.kind === 'readonly')
            return { ok: false, code: 'readonly', window: choice.window, windows: choice.windows, exePath: resolved.path, source: resolved.source, message: '先把门诊病历切回编辑。' }
          if (choice.kind === 'ready') {
            const ready = await ensureReady(choice.window, { allowRestore, prepare })
            if (!ready.ok) return { ...ready, exePath: resolved.path, source: resolved.source }
            return {
              ok: true,
              window: ready.window,
              windows: choice.windows,
              prepared: ready.prepared,
              waitedMs: (i + 1) * pollMs,
              exePath: resolved.path,
              source: resolved.source,
            }
          }
          if (choice.kind === 'ambiguous')
            return { ok: false, code: 'ambiguous', windows: choice.windows, exePath: resolved.path, source: resolved.source, message: '同时开着多个门诊病历窗口，请在「更多… → 写入窗口」里选一个。' }
        }
      } catch (error) {
        return {
          ok: false,
          code: 'spawn',
          exePath: resolved.path,
          source: resolved.source,
          message: '门诊病历没有打开成功，请手动打开后再试。',
        }
      }
      return {
        ok: false,
        code: 'timeout',
        exePath: resolved.path,
        source: resolved.source,
        message: '门诊病历窗口还没出现，请点一下任务栏里的门诊病历再试。',
      }
    } catch (error) {
      return {
        ok: false,
        code: 'error',
        exePath: resolved.path,
        source: resolved.source,
        message: '读取窗口时出了点问题，请再试一次。',
      }
    }
  }

  async function candidates({ settings = {} } = {}) {
    const resolved = resolve(settings)
    const all = await rows().catch(() => [])
    const own = new Set((ownPids || []).map(Number).filter(Boolean))
    return all
      .filter((row) => !own.has(row.pid) && matchesClinicWindow(row))
      .map((row) => ({ ...row, readOnly: row.readOnly || isReadOnlyTitle(row.title), exePath: resolved.path }))
  }

  return {
    resolve,
    locate,
    candidates,
    prepare: (win) => prepareWindow(win),
    foreground: (win) => foregroundWindow(win),
    restore: (win) => restoreWindow(win),
  }
}

module.exports = {
  TARGET_TITLE,
  READONLY_MARK,
  EXE_NAME,
  DEFAULT_POLL_MS,
  DEFAULT_TIMEOUT_MS,
  resolveTargetPath,
  isReadOnlyTitle,
  matchesClinicWindow,
  parseTargetWindowRows,
  chooseClinicWindow,
  listTargetWindows,
  windowAction,
  createTargetManager,
}

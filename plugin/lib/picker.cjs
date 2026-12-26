'use strict'
// Window picker: one flat list of visible windows (screenshot + title), no
// application step and no required visit number. The built-in simulator keeps
// its DOM driver so the offline practice flow still works.
const { createDriver } = require('./controls.cjs')
const { createVisualDriver } = require('./visual-driver.cjs')

function createPicker({ remote, release, notify, openSimulator, listWindows, capture, look, ownPids = [], logger = console, wait }) {
  let active, windows = [], serial = 0, pending = false
  const offline = () => ({ source: 'none', token: serial, id: '', fields: {}, blocked: true, undo: false })
  const inspect = async (refresh = false) => {
    const current = active
    if (!current) return offline()
    if (current.external && !refresh) return current.cache
    let snapshot
    try {
      snapshot = await current.driver.inspect()
    } catch (err) {
      if (active !== current) return offline()
      throw err
    }
    if (active !== current) return offline()
    return current.cache = {
      ...snapshot,
      token: current.token,
      source: current.external ? 'cua' : 'dom',
      title: current.title,
      name: snapshot.name || (current.external ? '' : '内置模拟病历'),
    }
  }
  function stop() {
    active?.driver.cancel()
    release()
  }
  async function disconnect(keepConnection = false) {
    const old = active
    active = null
    serial++
    if (!keepConnection) release()
    old?.driver.cancel()
    if (old && !old.external) {
      await old.driver.preview({ visit: old.cache.id, fields: {} }).catch(() => {})
    }
    return offline()
  }
  async function select(command) {
    if (pending) throw Error('上一项操作尚未完成。')
    pending = true
    try {
      if (command.action === 'detach') return await disconnect()
      if (command.action === 'refresh') {
        if (!active?.external) throw Error('请先选择外部窗口。')
        return await inspect(true)
      }
      if (command.action === 'list') {
        windows = []
        const rows = await listWindows()
        const own = new Set(ownPids.map(Number))
        windows = (rows || []).filter((w) =>
          w && w.hwnd && w.title && !own.has(Number(w.pid)) && !/^门诊听记/.test(w.title))
        if (!windows.length) throw Error('没有可见的窗口，请先打开并显示病历窗口。')
        let thumbs = windows.map(() => null)
        if (typeof capture === 'function') {
          // Previews are optional: a capture failure must never block choosing a window.
          try {
            const previews = await capture(windows.map((w) => ({ windowId: String(w.hwnd), title: w.title })))
            thumbs = windows.map((_, i) => previews?.[i] || null)
          } catch (err) {
            logger?.warn?.('window thumbnails unavailable:', err?.message || err)
          }
        }
        return {
          titles: windows.map((w) => w.title),
          ids: windows.map((w) => String(w.hwnd)),
          current: active?.external ? String(active.target.hwnd) : '',
          thumbs,
        }
      }
      let next
      if (command.action === 'simulator') {
        const web = await openSimulator()
        if (active?.web === web) return await inspect()
        next = { web, title: '内置模拟病历', driver: createDriver(web, null, notify) }
      } else if (command.action === 'bind') {
        const w = windows[command.index]
        if (!Number.isInteger(command.index) || !w) throw Error('请先选择病历窗口。')
        const target = { exe: w.exe || '', appName: w.app || '', hwnd: String(w.hwnd), title: w.title }
        next = {
          external: true, appName: w.app || '', title: w.title, target,
          driver: createVisualDriver({ target, remote, look, notify, wait }),
        }
      } else throw Error('未知的病历操作。')
      const snapshot = await next.driver.inspect()
      await disconnect(next.external)
      windows = []
      if (next.web?.isDestroyed()) throw Error('模拟窗口已关闭。')
      next.token = ++serial
      next.cache = {
        ...snapshot,
        token: serial,
        source: next.external ? 'cua' : 'dom',
        title: next.title,
        name: snapshot.name || (next.external ? '' : '内置模拟病历'),
      }
      active = next
      return next.cache
    } catch (err) {
      release()
      throw err
    } finally {
      pending = false
    }
  }
  return {
    select, inspect, stop,
    cancelSelection() {
      if (pending) return
      // A cancelled picker must not drop an already chosen window's connection.
      if (!active?.external) release()
      windows = []
    },
    closed(web) {
      if (active?.web === web) {
        active.driver.cancel()
        active = null
        serial++
      }
    },
    clear() {
      if (pending) throw Error('请等待病历操作结束。')
      active?.driver.clear()
      if (active?.cache) active.cache.undo = false
    },
    preview(q) {
      if (active && !active.external && active.token === q.token) return active.driver.preview(q)
    },
    async batch(q) {
      const current = active
      if (pending || !current || q.token !== current.token || (!current.external && q.visit !== current.cache.id))
        throw Error('目标已变化，请重新核对。')
      pending = true
      let keepConnection = false
      try {
        const result = await current.driver.batch(q)
        if (current.external && active === current && result.error) {
          // Do not reopen a cancelled or refused connection just to refresh the UI.
          for (const key of result.written) current.cache.fields[key] = q.undo ? '' : q.fields[key]
          current.cache.undo = result.undo
        } else if (current.external && active === current) {
          if (result.snapshot) {
            current.cache = {
              ...result.snapshot, token: current.token, source: 'cua',
              title: current.title, name: result.snapshot.name || '',
            }
          } else {
            try {
              await inspect(true)
            } catch {
              current.cache.blocked = true
              result.error ||= '无法再次核对窗口，请核对已填写内容并重新选择窗口。'
            }
          }
        }
        // Only reuse a live session after a successful readback on the same binding.
        keepConnection = active === current && !result.error && !current.cache.blocked
        const { snapshot, ...out } = result
        return out
      } finally {
        pending = false
        if (current.external && !keepConnection) release()
      }
    },
  }
}
module.exports = { createPicker }

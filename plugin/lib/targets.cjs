'use strict'
const { createDriver } = require('./controls.cjs')

// Only this main-process object retains DSH identifiers. The panel sends list indices.
function createTargets({ remote, release, notify, openSimulator, capture }) {
  let active, apps = [], windows = [], appId, appName, serial = 0, pending = false
  const offline = () => ({ source: 'none', token: serial, id: '', fields: {}, blocked: true, undo: false })
  const inspect = async (refresh = false) => {
    const current = active
    if (!current) return offline()
    if (current.external && !refresh) return current.cache
    let snapshot
    try {
      snapshot = await current.driver.inspect(current.visit)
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
      name: snapshot.name || current.appName || 'DSH 病历',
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
        if (!active?.external) throw Error('请先连接外部病历。')
        return await inspect(true)
      }
      if (command.action === 'apps') {
        release()
        apps = []
        windows = []
        apps = await remote({ op: 'apps' })
        return apps.map((a) => a.name)
      }
      if (command.action === 'windows') {
        const app = apps[command.index]
        if (!Number.isInteger(command.index) || !app) throw Error('请先选择应用。')
        windows = []
        // Committing to a different connection invalidates the previous write token,
        // even if DSH times out before the new window list is returned.
        if (active?.external) await disconnect(true)
        appId = app.id
        appName = app.name
        windows = await remote({ op: 'windows', target: { appId } })
        const listed = { titles: windows.map((w) => w.title), systemInput: windows[0]?.systemInput === true }
        if (typeof capture === 'function') {
          // Previews are optional: a capture failure must never block choosing a window.
          try {
            const previews = await capture(windows)
            listed.thumbs = windows.map((_, i) => previews?.[i] || null)
          } catch {
            listed.thumbs = windows.map(() => null)
          }
        }
        return listed
      }
      let next
      if (command.action === 'simulator') {
        const web = await openSimulator()
        if (active?.web === web) return await inspect()
        next = { web, title: '内置模拟病历', driver: createDriver(web, null, notify) }
      } else if (command.action === 'bind') {
        const w = windows[command.index]
        if (!Number.isInteger(command.index) || !w) throw Error('请先选择病历窗口。')
        const target = { appId, windowId: w.windowId, title: w.title, system: command.system === true && w.systemInput === true }
        const driver = createDriver(null, (op, args) => {
          const { visit, key, before, after, activate, focusId } = args
          return remote({ op, target, visit, key, before, after, activate, focusId })
        }, notify)
        next = { external: true, appName, title: w.title, driver }
      } else throw Error('未知的病历操作。')
      const snapshot = await next.driver.inspect()
      await disconnect(next.external)
      apps = []
      windows = []
      if (next.web?.isDestroyed()) throw Error('模拟窗口已关闭。')
      next.visit = next.external ? snapshot.id : undefined
      next.token = ++serial
      next.cache = {
        ...snapshot, token: serial, source: next.external ? 'cua' : 'dom',
        title: next.title, name: snapshot.name || next.appName || 'DSH 病历',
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
      release()
      apps = []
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
      if (pending || !current || q.token !== current.token || q.visit !== current.cache.id)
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
          try {
            await inspect(true)
          } catch {
            current.cache.blocked = true
            result.error ||= '无法再次核对窗口，请检查已填写内容并重新选择病历。'
          }
        }
        // Only reuse a live session after a successful readback on the same binding.
        keepConnection = active === current && !result.error && !current.cache.blocked
        return result
      } finally {
        pending = false
        if (current.external && !keepConnection) release()
      }
    },
  }
}
module.exports = { createTargets }

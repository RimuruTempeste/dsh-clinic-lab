'use strict'
// Window picker: one flat list of visible windows (screenshot + title), no
// application step and no required visit number. The built-in simulator keeps
// its DOM driver so the offline practice flow still works.
const { createDriver } = require('./controls.cjs')
const { createVisualDriver } = require('./visual-driver.cjs')
const { matchesClinicWindow, isReadOnlyTitle } = require('./target-window.cjs')

function createPicker({
  remote, release, notify, openSimulator, listWindows, capture, look, ownPids = [],
  logger = console, wait, activity, autoTarget = null, whitelistOnly = false, foreground = null,
}) {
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
        try {
          return await inspect(true)
        } catch (err) {
          if (active?.cache) {
            active.cache = {
              ...active.cache,
              needsLook: true,
              lookError: String(err?.message || err).slice(0, 160),
            }
          }
          throw err
        }
      }
      if (command.action === 'list') {
        windows = []
        const rows = await listWindows()
        const own = new Set(ownPids.map(Number))
        const candidates = (rows || []).filter((w) =>
          w && w.hwnd && w.title && !own.has(Number(w.pid)) && !/^门诊听记/.test(w.title))
        const clinic = candidates.filter((w) => matchesClinicWindow(w))
        windows = whitelistOnly
          ? clinic.filter((w) => !isReadOnlyTitle(w.title) && !w.readOnly)
          : candidates
        if (!windows.length) {
          if (whitelistOnly && clinic.length) throw Error('先把门诊病历切回编辑。')
          throw Error('没有可见的窗口，请先打开并显示病历窗口。')
        }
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
      let next, lookFailure = null
      if (command.action === 'simulator') {
        const web = await openSimulator()
        if (active?.web === web) return await inspect()
        next = { web, title: '内置模拟病历', driver: createDriver(web, null, notify, { activity }) }
      } else if (command.action === 'auto') {
        if (typeof autoTarget !== 'function') throw Error('请选择病历窗口。')
        const found = await autoTarget()
        if (!found?.ok) throw Error(found?.message || '门诊病历还没准备好。')
        const w = found.window
        if (!w) throw Error('门诊病历还没准备好。')
        if (whitelistOnly && !matchesClinicWindow(w)) throw Error('只能写入门诊病历窗口。')
        if (isReadOnlyTitle(w.title) || w.readOnly) throw Error('先把门诊病历切回编辑。')
        // 本次会话已绑定的门诊窗口仍然存活时优先复用：不抢走医生手动选择的
        // 实例，也不重建 driver，因此 token 与整批撤销记录都保留。
        if (active?.external) {
          let alive = false
          if (typeof listWindows === 'function') {
            try {
              const rows = await listWindows()
              alive = (rows || []).some((row) =>
                row && String(row.hwnd) === String(active.target.hwnd) && matchesClinicWindow(row) &&
                !isReadOnlyTitle(row.title) && !row.readOnly)
            } catch {
              alive = false
            }
          } else {
            alive = String(active.target.hwnd) === String(w.hwnd)
          }
          if (alive) return active.cache
        }
        const target = {
          exe: w.exe || found.exePath || '',
          appName: w.app || '门诊病历',
          hwnd: String(w.hwnd),
          title: w.title || '门诊病历 - Windows 客户端',
        }
        next = {
          external: true,
          appName: target.appName,
          title: target.title,
          target,
          driver: createVisualDriver({ target, remote, look, notify, wait, activity, logger }),
        }
      } else if (command.action === 'bind') {
        const w = windows[command.index]
        if (!Number.isInteger(command.index) || !w) throw Error('请先选择病历窗口。')
        if (whitelistOnly && !matchesClinicWindow(w)) throw Error('只能写入门诊病历窗口。')
        if (isReadOnlyTitle(w.title) || w.readOnly) throw Error('先把门诊病历切回编辑。')
        const target = { exe: w.exe || '', appName: w.app || '', hwnd: String(w.hwnd), title: w.title }
        next = {
          external: true, appName: w.app || '', title: w.title, target,
          driver: createVisualDriver({ target, remote, look, notify, wait, activity, logger }),
        }
      } else throw Error('未知的病历操作。')
      let snapshot
      if (next.external && (command.action === 'auto' || (command.action === 'bind' && whitelistOnly))) {
        try {
          snapshot = await next.driver.inspect()
        } catch (err) {
          lookFailure = String(err?.message || err).replace(/^Error:\s*/, '').slice(0, 160)
          snapshot = {
            id: '', name: '', fields: {}, points: {}, blocked: false, notice: '', undo: false,
            needsLook: true, lookError: lookFailure,
          }
        }
      } else await (async () => { snapshot = await next.driver.inspect() })()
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
      if (command.action !== 'refresh') release()
      throw err
    } finally {
      pending = false
    }
  }
  return {
    select, inspect, stop,
    resume() {
      active?.driver.resume?.()
    },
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
        if (current.external && typeof foreground === 'function') {
          // 医生刚点过听记窗口的「写入病历」，目标窗口此时不在前台；先把它置前再点栏，
          // 不做任何多余点击。置前失败就不盲点，直接交还医生处理。
          let raised
          try { raised = await foreground(current.target) } catch { raised = null }
          if (!raised || raised.ok === false || raised.foreground === false)
            throw Error('没能把门诊病历切到前台，请点一下门诊病历窗口再试。')
        }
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

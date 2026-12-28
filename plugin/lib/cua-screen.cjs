'use strict'
// Window actions for the screenshot-based flow: click one relative point and
// optionally replace/type text. No accessibility tree, labels or visit ids are
// required. The function below is serialized into DSH's cua_run_code program.

async function operate(cua, params) {
  const { op, target } = params || {}
  const cap = await cua.getCapabilities()
  if (cap.sessionLocked) throw Error('请先解锁 Windows 桌面。')
  // DSH's cua_run_code facade reports `windows`; other layers use the Node `win32` name.
  if (!['win32', 'windows'].includes(cap.platform)) throw Error('当前窗口视觉填写仅支持 Windows。')
  const apps = (await cua.listApps()).filter((a) => a.isRunning !== false)
  // Windows paths are case-insensitive and may use either slash. Some apps
  // also have an alias identity instead of their exe path (Edge reports
  // `MSEdge` on this DSH build), so fall back to the process/display name.
  const pathKey = (p) => String(p || '').replace(/\//g, '\\').toLowerCase()
  const exe = target && typeof target.exe === 'string' ? target.exe : ''
  const appName = target && typeof target.appName === 'string' ? target.appName : ''
  let matches = exe ? apps.filter((a) => pathKey(a.id) === pathKey(exe)) : []
  if (!matches.length && appName) {
    const name = appName.toLowerCase()
    matches = apps.filter((a) => String(a.displayName || '').toLowerCase() === name)
    if (!matches.length) {
      matches = apps.filter((a) => {
        const id = pathKey(a.id)
        return id === name || id.endsWith('\\' + name + '.exe')
      })
    }
  }
  if (matches.length !== 1) throw Error('目标窗口所属的应用已关闭，请重新选择窗口。')
  const app = await cua.getApp(matches[0].id)
  const windows = (await app.getWindows()).filter((w) => w && w.isOnScreen)
  const found = windows.find((w) => String(w.windowId) === String(target.hwnd))
  if (!found) throw Error('目标窗口已关闭或不可见，请重新选择窗口。')
  if (op === 'probe') return { ok: true, title: found.title, systemInput: cap.systemInput === true }
  if (op !== 'fill') throw Error('未知的窗口操作。')
  const point = params.point
  if (!Array.isArray(point) || point.length !== 2 ||
      point.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 999))
    throw Error('输入框位置无效，请重新识别。')
  const text = params.text
  if (typeof text !== 'string' || text.length > 3000 || /[\x00-\x08\x0b-\x1f]/.test(text))
    throw Error('请核对字段文本。')
  const input = cap.systemInput === true && params.system === true ? { useSystemInput: true } : {}
  const check = (r) => { if (!r || r.dispatched !== true) throw Error('未能向窗口发送键鼠操作，请检查 DSH 键鼠授权。') }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  // DSH pauses synthetic input briefly after recent keyboard activity (including
  // the click on Computer Use's own consent dialog) and while another desktop
  // action is in flight. Such a request was not performed, so wait and resend.
  const send = async (action) => {
    for (let attempt = 0; ; attempt++) {
      try {
        check(await action())
        return
      } catch (e) {
        const busy = /USER_ACTIVE|Recent user input|DESKTOP_QUEUE_TIMEOUT|desktop queue was busy/i.test(String(e?.message || e))
        if (!busy || attempt >= 9) throw e
        await sleep(1200)
      }
    }
  }
  const win = await app.getWindow(String(target.hwnd))
  // DSH only admits a window click after a fresh observation of this window.
  // Current DSH builds report `coordinateSpace: "screenshot-pixels"` and accept
  // 0–1000 normalized points (older builds used `relative`). Read a detailed
  // snapshot: the native bounds of each field also let us check the model's
  // point before any key is sent. The screenshot point is measured against the
  // whole window, so a point that is a little off (for example a few pixels
  // inside the bottom of the field above) must fall back to the centre of the
  // requested field instead of filling the wrong one.
  const tree = await win.getAccessibilityTree({ details: true, maxElements: 400, maxDepth: 12 })
  const FIELD_IDS = { 主诉: '111', 现病史: '112', 既往史: '113', 过敏史: '114', 体格检查: '115', 辅助检查结果: '116' }
  let clickPoint = point
  let fieldLine = ''
  const fieldLabel = typeof params.field === 'string' ? params.field : ''
  const fieldId = Object.prototype.hasOwnProperty.call(FIELD_IDS, fieldLabel) ? FIELD_IDS[fieldLabel] : ''
  const frame = found.bounds
  const validFrame = frame && ['x', 'y', 'width', 'height'].every((k) => typeof frame[k] === 'number' && Number.isFinite(frame[k])) &&
    frame.width > 0 && frame.height > 0
  if (fieldId && validFrame) {
    const line = String(tree || '').split(/\r?\n/).find((l) =>
      l.includes('automationId="' + fieldId + '"') && l.includes('bounds=[') && l.includes('"' + fieldLabel + '" ='))
    fieldLine = line || ''
    const m = line && line.match(/bounds=\[(-?\d+),(-?\d+),(\d+),(\d+)\]/)
    if (m) {
      const bx = Number(m[1]), by = Number(m[2]), bw = Number(m[3]), bh = Number(m[4])
      const sx = frame.x + (point[0] / 1000) * frame.width
      const sy = frame.y + (point[1] / 1000) * frame.height
      const inside = sx >= bx && sx < bx + bw && sy >= by && sy < by + bh
      if (!inside && bw > 0 && bh > 0) {
        const clamp = (n) => Math.max(0, Math.min(999, Math.round(n)))
        clickPoint = [
          clamp(((bx + bw / 2 - frame.x) / frame.width) * 1000),
          clamp(((by + bh / 2 - frame.y) / frame.height) * 1000),
        ]
      }
    }
  }
  const coords = cap.coordinateSpace === 'screenshot-pixels' ? { normalized: true } : { relative: true }
  await send(() => win.click(clickPoint, { ...coords, ...input }))
  await sleep(220)
  if (params.clear) {
    // The old Ctrl+A shortcut does not select all in this Win32 form, so clear
    // through the control's text selection when DSH provides it; fall back to
    // Ctrl+A / Backspace elsewhere.
    let cleared = false
    if (fieldLine) {
      const elemId = (fieldLine.match(/^\s*-\s*\[([^\]]+)\]/) || [])[1] || ''
      const valueMatch = fieldLine.match(new RegExp('"' + fieldLabel + '"\\s*=\\s*("(?:\\\\.|[^"\\\\])*")'))
      let beforeText = ''
      try {
        beforeText = valueMatch ? JSON.parse(valueMatch[1]) : ''
      } catch {}
      if (elemId && beforeText && typeof win.selectText === 'function') {
        try {
          await send(() => win.selectText(elemId, beforeText, { selectionType: 'text' }))
          await sleep(120)
          await send(() => win.pressKey('backspace', [], input))
          await sleep(120)
          cleared = true
        } catch {}
      }
    }
    if (!cleared) {
      await send(() => win.pressKey('a', ['ctrl'], input))
      await sleep(80)
      await send(() => win.pressKey('backspace', [], input))
      await sleep(120)
    }
  }
  if (text) await send(() => win.typeText(text))
  return { ok: true }
}

function buildCode(params) {
  return 'await (async()=>{try{const result=await (' + operate.toString() + ')(cua,' +
    JSON.stringify(params) + ');inspect("CLINIC_RESULT_"+encodeURIComponent(JSON.stringify(result)))}' +
    'catch(e){inspect("CLINIC_ERROR_"+encodeURIComponent(String(e.message||e).slice(0,200)))}})()'
}

async function runScreen(params, signal, connection) {
  const { op, target } = params || {}
  if (!['probe', 'fill'].includes(op)) throw Error('未知的电脑操作。')
  if (typeof target?.exe !== 'string' || typeof target?.hwnd !== 'string' || !target.hwnd)
    throw Error('请重新选择窗口。')
  if (op === 'fill') {
    const point = params.point
    if (!Array.isArray(point) || point.length !== 2 ||
        point.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 999))
      throw Error('输入框位置无效，请重新识别。')
    if (typeof params.text !== 'string' || params.text.length > 3000 || /[\x00-\x08\x0b-\x1f]/.test(params.text))
      throw Error('请核对字段文本。')
  }
  if (!connection) throw Error('无法确认 DSH 独立服务。')
  const text = await connection().run(buildCode(params), '门诊听记 · ' + ({
    probe: '确认目标窗口与键鼠权限',
    fill: params.clear ? '视觉定位后点击并清空一个病历栏' : '视觉定位后点击并填写一个病历栏',
  })[op], signal)
  const m = text.match(/CLINIC_(RESULT|ERROR)_([%a-zA-Z0-9.!~*'()_-]+)/)
  if (!m) throw Error('DSH 未返回完整结果，请核对目标窗口。')
  if (m[1] === 'ERROR') throw Error(decodeURIComponent(m[2]))
  try {
    return JSON.parse(decodeURIComponent(m[2]))
  } catch {
    throw Error('DSH 返回的操作结果不完整，请重新选择窗口。')
  }
}

async function viaHarness(ctx, agent, params, signal, connection) {
  if (agent && !ctx.get('tools')?.get('cua_run_code', agent))
    throw Error('请在 DSH 标准模式启用自动电脑操作，再重新打开 /clinic。')
  const status = await ctx.get('cuaAccess')?.systemStatus()
  if (!status) throw Error('无法确认 DSH 电脑操作权限。')
  if (status.platform === 'darwin' && (!status.accessibility || !status.screenRecording))
    throw Error('DSH 缺少辅助功能或屏幕录制权限。')
  if (status.sessionLocked) throw Error('请先解锁 Windows 桌面。')
  return runScreen(params, signal, connection)
}

module.exports = { operate, buildCode, runScreen, viaHarness }

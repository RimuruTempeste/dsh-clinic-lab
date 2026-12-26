'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { operate, buildCode, runScreen, viaHarness } = require('../plugin/lib/cua-screen.cjs')

const EXE = 'C:\\Clinic\\clinic.exe'
const target = { exe: EXE, appName: 'clinic', hwnd: '111', title: '门诊病历' }
const probe = { op: 'probe', target }
const fill = { op: 'fill', target, point: [500, 250], text: '眼红 3 天' }

function fakeCua({ systemInput = true, apps, windows, clickResult = { dispatched: true } } = {}) {
  const calls = { click: [], pressKey: [], typeText: [], getApp: [], getWindow: [], observe: [] }
  const win = {
    getAccessibilityTree: async (options) => { calls.observe.push(options); return 'Window "门诊病历"' },
    click: async (point, options) => { calls.click.push([point, options]); return clickResult },
    pressKey: async (key, modifiers, options) => { calls.pressKey.push([key, modifiers, options]); return { dispatched: true } },
    typeText: async (text) => { calls.typeText.push(text); return { dispatched: true } },
  }
  const app = {
    getWindows: async () => windows || [{ windowId: '111', title: '门诊病历', isOnScreen: true }],
    getWindow: async (id) => { calls.getWindow.push(id); return win },
  }
  const cua = {
    getCapabilities: async () => ({ platform: 'windows', sessionLocked: false, systemInput }),
    listApps: async () => apps || [{ id: EXE, displayName: 'Clinic', isRunning: true }],
    getApp: async (id) => { calls.getApp.push(id); return app },
  }
  return { cua, calls }
}

test('查看窗口操作只确认应用、可见窗口和键鼠权限，不点击', async () => {
  const f = fakeCua()
  const result = await operate(f.cua, probe)
  assert.deepEqual(result, { ok: true, title: '门诊病历', systemInput: true })
  assert.deepEqual(f.calls.getApp, [EXE])
  assert.deepEqual(f.calls.click, [])
  assert.deepEqual(f.calls.typeText, [])
  assert.deepEqual(f.calls.observe, [])
})

test('视觉定位后的填写：相对坐标点击，清空后输入', async () => {
  const f = fakeCua()
  const result = await operate(f.cua, { ...fill, clear: true, system: true })
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(f.calls.getWindow, ['111'])
  assert.deepEqual(f.calls.observe, [{ maxElements: 24, maxDepth: 2 }])
  assert.deepEqual(f.calls.click, [[[500, 250], { relative: true, useSystemInput: true }]])
  assert.deepEqual(f.calls.pressKey, [
    ['a', ['ctrl'], { useSystemInput: true }],
    ['backspace', [], { useSystemInput: true }],
  ])
  assert.deepEqual(f.calls.typeText, ['眼红 3 天'])
})

test('相对坐标点击前先观察目标窗口，观察失败时不碰键鼠', async () => {
  const order = []
  const f = fakeCua()
  const win = await f.cua.getApp(EXE).then((app) => app.getWindow('111'))
  const baseObserve = win.getAccessibilityTree
  const baseClick = win.click
  win.getAccessibilityTree = async (options) => { order.push('observe'); return baseObserve(options) }
  win.click = async (point, options) => { order.push('click'); return baseClick(point, options) }
  await operate(f.cua, fill)
  assert.deepEqual(order, ['observe', 'click'])

  const failed = fakeCua()
  const failedWin = await failed.cua.getApp(EXE).then((app) => app.getWindow('111'))
  failedWin.getAccessibilityTree = async () => { throw new Error('OBSERVATION_REQUIRED') }
  await assert.rejects(operate(failed.cua, fill), /OBSERVATION_REQUIRED/)
  assert.deepEqual(failed.calls.click, [])
  assert.deepEqual(failed.calls.typeText, [])
})

test('只有服务支持系统键鼠且请求了 system 时才走系统输入', async () => {
  const unsupported = fakeCua({ systemInput: false })
  await operate(unsupported.cua, { ...fill, clear: true, system: true })
  assert.deepEqual(unsupported.calls.click, [[[500, 250], { relative: true }]])
  assert.deepEqual(unsupported.calls.pressKey[0][2], {})

  const notRequested = fakeCua()
  await operate(notRequested.cua, { ...fill, system: false })
  assert.deepEqual(notRequested.calls.click, [[[500, 250], { relative: true }]])
})

test('应用按 exe 精确匹配，缺失 exe 时可用显示名兜底；找不到则拒绝', async () => {
  const fallback = fakeCua({ apps: [{ id: 'C:\\Other\\clinic.exe', displayName: 'Clinic', isRunning: true }] })
  await operate(fallback.cua, { op: 'probe', target: { ...target, exe: 'C:\\Old\\clinic.exe' } })
  assert.deepEqual(fallback.calls.getApp, ['C:\\Other\\clinic.exe'])

  const missing = fakeCua({ apps: [] })
  await assert.rejects(operate(missing.cua, probe), /目标窗口所属的应用已关闭/)
  const closed = fakeCua({ windows: [{ windowId: '222', title: '别的', isOnScreen: true }] })
  await assert.rejects(operate(closed.cua, probe), /目标窗口已关闭或不可见/)
  const hidden = fakeCua({ windows: [{ windowId: '111', title: '门诊病历', isOnScreen: false }] })
  await assert.rejects(operate(hidden.cua, probe), /目标窗口已关闭或不可见/)
})

test('应用 id 不是 exe 路径时也兼容：别名、路径大小写和进程名兜底', async () => {
  const alias = fakeCua({ apps: [{ id: 'MSEdge', displayName: 'msedge', isRunning: true }] })
  assert.equal((await operate(alias.cua, { op: 'probe', target: { ...target, exe: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', appName: 'msedge' } })).ok, true)
  assert.deepEqual(alias.calls.getApp, ['MSEdge'])

  const cased = fakeCua({ apps: [{ id: 'c:/Clinic/clinic.exe', displayName: '别的名字', isRunning: true }] })
  assert.equal((await operate(cased.cua, probe)).ok, true)
  assert.deepEqual(cased.calls.getApp, ['c:/Clinic/clinic.exe'])

  const byExeName = fakeCua({ apps: [{ id: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', displayName: 'Google Chrome', isRunning: true }] })
  assert.equal((await operate(byExeName.cua, { op: 'probe', target: { ...target, exe: '', appName: 'chrome' } })).ok, true)
  assert.deepEqual(byExeName.calls.getApp, ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'])

  const ambiguous = fakeCua({ apps: [{ id: 'MSEdge', displayName: 'msedge', isRunning: true }, { id: 'C:\\x\\msedge.exe', displayName: 'msedge', isRunning: true }] })
  await assert.rejects(operate(ambiguous.cua, { op: 'probe', target: { ...target, exe: 'C:\\nope\\msedge.exe', appName: 'msedge' } }), /目标窗口所属的应用已关闭/)
  assert.deepEqual(ambiguous.calls.getApp, [])
})

test('锁屏或非 Windows 时不会触碰窗口', async () => {
  const locked = fakeCua()
  locked.cua.getCapabilities = async () => ({ platform: 'windows', sessionLocked: true, systemInput: true })
  await assert.rejects(operate(locked.cua, probe), /解锁 Windows 桌面/)
  assert.deepEqual(locked.calls.getApp, [])

  const nodeNamed = fakeCua()
  nodeNamed.cua.getCapabilities = async () => ({ platform: 'win32', sessionLocked: false, systemInput: true })
  assert.equal((await operate(nodeNamed.cua, probe)).ok, true)

  const mac = fakeCua()
  mac.cua.getCapabilities = async () => ({ platform: 'darwin', sessionLocked: false, systemInput: true })
  await assert.rejects(operate(mac.cua, probe), /仅支持 Windows/)
  assert.deepEqual(mac.calls.getApp, [])
})

test('拒绝无效坐标、空操作、控制字符与超长文本；空文本只清空', async () => {
  for (const point of [[-1, 1], [1, 1000], [1], [1, '2'], [NaN, 3], null]) {
    const f = fakeCua()
    await assert.rejects(operate(f.cua, { ...fill, point }), /输入框位置无效/)
    assert.deepEqual(f.calls.click, [])
  }
  await assert.rejects(operate(fakeCua().cua, { ...fill, op: 'other' }), /未知的窗口操作/)
  await assert.rejects(operate(fakeCua().cua, { ...fill, text: 'a\u0001b' }), /请核对字段文本/)
  await assert.rejects(operate(fakeCua().cua, { ...fill, text: 'a'.repeat(3001) }), /请核对字段文本/)
  const clearOnly = fakeCua()
  await operate(clearOnly.cua, { ...fill, text: '', clear: true })
  assert.deepEqual(clearOnly.calls.typeText, [])
  assert.deepEqual(clearOnly.calls.pressKey.map((k) => k[0]), ['a', 'backspace'])
})

test('系统键鼠分发被拒绝时报错且不继续输入', async () => {
  const f = fakeCua({ clickResult: { dispatched: false } })
  await assert.rejects(operate(f.cua, { ...fill, system: true }), /未能向窗口发送键鼠操作/)
  assert.deepEqual(f.calls.typeText, [])
  assert.deepEqual(f.calls.pressKey, [])
})

test('键鼠遇到短暂 USER_ACTIVE 时等待后重试，真拒绝立刻报错', async () => {
  const f = fakeCua()
  const win = await f.cua.getApp(EXE).then((app) => app.getWindow('111'))
  const baseType = win.typeText
  let attempts = 0
  win.typeText = async (text) => {
    attempts += 1
    if (attempts === 1) throw new Error('USER_ACTIVE: Recent user input on this PC. typeText was not performed.')
    return baseType(text)
  }
  const started = Date.now()
  assert.deepEqual(await operate(f.cua, fill), { ok: true })
  assert.equal(attempts, 2)
  assert.deepEqual(f.calls.typeText, ['眼红 3 天'])
  assert.ok(Date.now() - started >= 1100)
  assert.deepEqual(f.calls.pressKey, [])

  const denied = fakeCua()
  const deniedWin = await denied.cua.getApp(EXE).then((app) => app.getWindow('111'))
  deniedWin.typeText = async () => { throw new Error('SESSION_LOCKED') }
  await assert.rejects(operate(denied.cua, fill), /SESSION_LOCKED/)
})

test('生成程序只把病历文字当数据，不执行其中文本', async () => {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  const f = fakeCua()
  const evil = '"\n); inspect("别执行") //'
  const messages = []
  await new AsyncFunction('cua', 'inspect', buildCode({ ...fill, text: evil, system: true }))(f.cua, (v) => {
    messages.push(String(v))
  })
  assert.deepEqual(f.calls.typeText, [evil])
  assert.equal(messages.length, 1)
  assert.match(messages[0], /^CLINIC_RESULT_/)
  assert.ok(!messages.some((m) => m.includes('别执行')))
})

test('生成程序捕获异常并用约定标记返回', async () => {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  const f = fakeCua({ apps: [] })
  const messages = []
  await new AsyncFunction('cua', 'inspect', buildCode(probe))(f.cua, (v) => messages.push(String(v)))
  assert.equal(messages.length, 1)
  assert.match(messages[0], /^CLINIC_ERROR_/)
  assert.match(decodeURIComponent(messages[0]), /目标窗口所属的应用已关闭/)
})

test('runScreen 调用独立服务并从约定标记读取结果', async () => {
  let seen = null
  const signal = new AbortController().signal
  const run = async (code, label, gotSignal) => {
    seen = { code, label, signal: gotSignal }
    return '日志前 CLINIC_RESULT_' + encodeURIComponent(JSON.stringify({ ok: true, n: 2 })) + ' 日志后'
  }
  const value = await runScreen(fill, signal, () => ({ run }))
  assert.deepEqual(value, { ok: true, n: 2 })
  assert.equal(seen.signal, signal)
  assert.match(seen.label, /视觉定位后点击并填写一个病历栏/)
  assert.match(seen.code, /CLINIC_RESULT_/)
  await runScreen(probe, signal, () => ({ run }))
  assert.equal(seen.label, '门诊听记 · 确认目标窗口与键鼠权限')
})

test('runScreen 传播模型/窗口错误并拒绝不完整结果', async () => {
  const sig = new AbortController().signal
  const reply = (text) => () => ({ run: async () => text })
  await assert.rejects(runScreen(probe, sig, reply('CLINIC_ERROR_' + encodeURIComponent('目标窗口已关闭'))), /目标窗口已关闭/)
  await assert.rejects(runScreen(probe, sig, reply('没有标记')), /未返回完整结果/)
  await assert.rejects(runScreen(probe, sig, reply('CLINIC_RESULT_%E0%A4%A')), /结果不完整/)
  await assert.rejects(runScreen({ op: 'other', target }, sig, reply('')), /未知的电脑操作/)
  await assert.rejects(runScreen({ op: 'probe', target: { exe: EXE } }, sig, reply('')), /请重新选择窗口/)
  await assert.rejects(runScreen(probe, sig, null), /无法确认 DSH 独立服务/)
  await assert.rejects(runScreen({ ...fill, point: [1000, 0] }, sig, reply('')), /输入框位置无效/)
  await assert.rejects(runScreen({ ...fill, text: 'a\u0001' }, sig, reply('')), /请核对字段文本/)
})

test('DSH 工具与权限不满足时不发出工具调用', async () => {
  const sig = new AbortController().signal
  let runs = 0
  const connection = () => ({ run: async () => { runs++; return 'CLINIC_RESULT_' + encodeURIComponent('{"ok":true}') } })
  const status = { platform: 'win32', sessionLocked: false }
  const ctx = (over = {}) => ({
    get: (key) => ({
      tools: { get: () => over.tool ?? true },
      cuaAccess: { systemStatus: () => over.status === undefined ? status : over.status },
    })[key],
  })
  assert.deepEqual(await viaHarness(ctx(), {}, probe, sig, connection), { ok: true })
  assert.equal(runs, 1)
  await assert.rejects(viaHarness(ctx({ tool: false }), {}, probe, sig, connection), /标准模式/)
  await assert.rejects(viaHarness(ctx({ status: null }), {}, probe, sig, connection), /无法确认 DSH 电脑操作权限/)
  await assert.rejects(
    viaHarness(ctx({ status: { platform: 'darwin', accessibility: false, screenRecording: false } }), {}, probe, sig, connection),
    /辅助功能或屏幕录制权限/,
  )
  await assert.rejects(viaHarness(ctx({ status: { platform: 'win32', sessionLocked: true } }), {}, probe, sig, connection), /解锁 Windows 桌面/)
  await assert.rejects(viaHarness(ctx(), {}, probe, sig, null), /独立服务/)
  assert.equal(runs, 1)
})

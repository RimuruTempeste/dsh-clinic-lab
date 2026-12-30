'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const T = require('../plugin/lib/target-window.cjs')

test('路径解析优先级：环境变量 → 设置 → 应用根目录上一级门诊病历.exe，缺失不报错', () => {
  const root = path.parse(process.cwd()).root
  const appRoot = path.join(root, 'clinic-fixture', 'eye-clinic', 'dsh-clinic-lab')
  const targetFromEnv = path.join(root, 'clinic-fixture', 'env', T.EXE_NAME)
  const targetFromSettings = path.join(root, 'clinic-fixture', 'settings', T.EXE_NAME)
  const checked = []
  const existsSync = (file) => {
    checked.push(file)
    return file === targetFromEnv
  }
  const fromEnv = T.resolveTargetPath({
    env: { CLINIC_TARGET_EXE: ` "${targetFromEnv}" ` },
    settings: { targetExePath: targetFromSettings },
    appRoot,
    existsSync,
  })
  assert.equal(fromEnv.source, 'env')
  assert.equal(fromEnv.path, targetFromEnv)
  assert.equal(fromEnv.exists, true)

  const fromSettings = T.resolveTargetPath({
    env: {},
    settings: { targetExePath: targetFromSettings },
    appRoot,
    existsSync,
  })
  assert.equal(fromSettings.source, 'settings')
  assert.equal(fromSettings.exists, false)

  const fallback = T.resolveTargetPath({ env: {}, settings: {}, appRoot, existsSync: () => false })
  assert.equal(fallback.source, 'default')
  assert.equal(fallback.path, path.resolve(appRoot, '..', '门诊病历.exe'))
  assert.equal(fallback.exists, false)
  assert.ok(checked.length >= 2)
})

test('窗口白名单：进程名 / exe 末尾 / 标题前缀，排除门诊听记与自身进程；只读标题识别', () => {
  assert.equal(T.isReadOnlyTitle('门诊病历 - Windows 客户端（只读预览）'), true)
  assert.equal(T.isReadOnlyTitle('门诊病历 - Windows 客户端'), false)
  assert.equal(T.matchesClinicWindow({ hwnd: '1', title: '别的', app: '门诊病历' }), true)
  assert.equal(T.matchesClinicWindow({ hwnd: '2', title: '别的', exe: 'E:\\x\\门诊病历.exe' }), true)
  assert.equal(T.matchesClinicWindow({ hwnd: '3', title: '门诊病历 - Windows 客户端' }), true)
  assert.equal(T.matchesClinicWindow({ hwnd: '4', title: '门诊听记' }), false)
  assert.equal(T.matchesClinicWindow({ hwnd: '5', title: '计算器', app: 'calc' }), false)
  const choice = T.chooseClinicWindow(
    [
      { hwnd: '11', title: '门诊病历 - Windows 客户端', app: '门诊病历', pid: 8 },
      { hwnd: '12', title: '门诊病历 - 只读预览', app: '门诊病历', pid: 9 },
    ],
    { ownPids: [8] },
  )
  assert.equal(choice.kind, 'readonly')
})

test('多实例选择：优先精确标题且 hwnd 最新；只有只读则拒绝；多个非精确保持歧义', () => {
  const rows = [
    { hwnd: '100', title: '门诊病历 - Windows 客户端', app: '门诊病历' },
    { hwnd: '102', title: '门诊病历 - Windows 客户端', app: '门诊病历' },
    { hwnd: '99', title: '门诊病历 - 只读预览', app: '门诊病历' },
    { hwnd: '200', title: '门诊病历 - 草稿', app: '门诊病历' },
  ]
  const exact = T.chooseClinicWindow(rows)
  assert.equal(exact.kind, 'ready')
  assert.equal(exact.window.hwnd, '102')

  const readOnly = T.chooseClinicWindow([{ hwnd: '1', title: '门诊病历 - 只读预览', app: '门诊病历' }])
  assert.equal(readOnly.kind, 'readonly')

  const ambiguous = T.chooseClinicWindow([
    { hwnd: '1', title: '门诊病历 - A', app: '门诊病历' },
    { hwnd: '2', title: '门诊病历 - B', app: '门诊病历' },
  ])
  assert.equal(ambiguous.kind, 'ambiguous')

  const byExe = T.chooseClinicWindow(
    [
      { hwnd: '1', title: '门诊病历 - A', exe: 'E:\\a\\门诊病历.exe' },
      { hwnd: '2', title: '门诊病历 - B', exe: 'E:\\b\\门诊病历.exe' },
    ],
    { exePath: 'E:\\b\\门诊病历.exe' },
  )
  assert.equal(byExe.kind, 'ready')
  assert.equal(byExe.window.hwnd, '2')
})

test('自动化目标：未运行启动并每 300ms 轮询，已运行直接绑定，最小化恢复，失败返回人话', async () => {
  const appRoot = path.resolve('clinic-fixture', 'eye-clinic', 'dsh-clinic-lab')
  const targetPath = path.resolve(appRoot, '..', T.EXE_NAME)
  const readyRow = {
    hwnd: '2689748', pid: 18592, title: '门诊病历 - Windows 客户端',
    app: '门诊病历', exe: 'E:\\全栈\\眼科病例2.0\\门诊病历.exe', width: 784, height: 982,
    visible: true, minimized: false,
  }
  let spawnedArgs = null
  let prepared = []
  let sleeps = []
  let pollCount = 0
  const manager = T.createTargetManager({
    existsSync: () => true,
    appRoot,
    listWindows: async () => {
      pollCount++
      return pollCount >= 3 ? [readyRow] : []
    },
    spawn: (file, args, options) => {
      spawnedArgs = { file, args, options }
      return { unref() {} }
    },
    sleep: async (ms) => { sleeps.push(ms) },
    prepareWindow: async (win) => { prepared.push(win.hwnd); return { ok: true } },
    restoreWindow: async () => ({ ok: true }),
    foregroundWindow: async () => ({ ok: true }),
  })
  const started = await manager.locate()
  assert.equal(started.ok, true)
  assert.equal(started.window.hwnd, '2689748')
  assert.equal(spawnedArgs.file, targetPath)
  assert.deepEqual(spawnedArgs.args, [])
  assert.equal(spawnedArgs.options.detached, true)
  assert.equal(spawnedArgs.options.stdio, 'ignore')
  assert.equal(spawnedArgs.options.cwd, path.dirname(targetPath))
  assert.deepEqual(sleeps, [300, 300])
  assert.equal(started.waitedMs, 600)
  assert.deepEqual(prepared, ['2689748'])

  // 已运行最小化：先恢复再绑定，不启动新进程。
  let spawned = 0
  const minimized = { ...readyRow, minimized: true }
  let restored = false
  const manager2 = T.createTargetManager({
    existsSync: () => true,
    listWindows: async () => [{ ...minimized, minimized: !restored }],
    spawn: () => { spawned++ },
    sleep: async () => {},
    prepareWindow: async () => ({ ok: true }),
    restoreWindow: async () => { restored = true; return { ok: true } },
  })
  const recovered = await manager2.locate()
  assert.equal(recovered.ok, true)
  assert.equal(recovered.window.minimized, false)
  assert.equal(spawned, 0)
  assert.equal(restored, true)

  // 恢复失败：行内让用户点任务栏，不盲点。
  const manager3 = T.createTargetManager({
    existsSync: () => true,
    listWindows: async () => [minimized],
    spawn: () => { spawned++ },
    sleep: async () => {},
    restoreWindow: async () => ({ ok: false }),
  })
  const noRestore = await manager3.locate()
  assert.equal(noRestore.ok, false)
  assert.equal(noRestore.code, 'minimized')
  assert.match(noRestore.message, /点一下任务栏/)

  // 只读窗口拒绝。
  const manager4 = T.createTargetManager({
    existsSync: () => true,
    listWindows: async () => [{ ...readyRow, title: '门诊病历 - 只读预览' }],
    spawn: () => { spawned++ },
  })
  const readonly = await manager4.locate()
  assert.equal(readonly.ok, false)
  assert.equal(readonly.code, 'readonly')
  assert.match(readonly.message, /切回编辑/)

  // 路径不存在时不启动也不抛错。
  const manager5 = T.createTargetManager({
    existsSync: () => false,
    listWindows: async () => [],
    spawn: () => { spawned++ },
  })
  const missing = await manager5.locate()
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'missing')

  // 8 秒超时。
  assert.equal(T.DEFAULT_POLL_MS, 300)
  assert.equal(T.DEFAULT_TIMEOUT_MS, 8000)
  let lateSpawned = 0
  const manager6 = T.createTargetManager({
    existsSync: () => true,
    listWindows: async () => [],
    spawn: () => { lateSpawned++ },
    sleep: async () => {},
  })
  const timeout = await manager6.locate()
  assert.equal(timeout.ok, false)
  assert.equal(timeout.code, 'timeout')
  assert.equal(lateSpawned, 1)
})

test('target-window.ps1 保持纯 ASCII（Windows PowerShell 5.1 无 BOM 中文兼容）', () => {
  const file = path.join(__dirname, '..', 'plugin', 'lib', 'target-window.ps1')
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(text.length > 100)
  assert.ok(/^[\x00-\x7f]*$/.test(text), '脚本里混入了非 ASCII 字符')
})

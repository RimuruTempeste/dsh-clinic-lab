'use strict'
const test = require('node:test'),
  assert = require('node:assert/strict')
const { operate, buildCode, viaHarness } = require('../plugin/lib/cua.cjs')
const { createDriver } = require('../plugin/lib/controls.cjs')
const target = { appId: 'app', windowId: 'demo', title: '眼科门诊医生工作站 · 仿真' }
const params = { op: 'edit', target, visit: 'DEMO-001', key: 'chief', before: '', after: '双眼视物模糊。' }
function fixture({
  mac = false,
  duplicate = false,
  visit = 'DEMO-001',
  changed = false,
  ignore = false,
  modal = false,
  lost = false, switchVisit = false, systemInput = true, denyClick = false,
} = {}) {
  let value = changed ? '已有原文' : '',
    calls = 0, focus = '', selected = false
  const ok = { dispatched: true }
  const clicks = []
  const win = {
    getAccessibilityTree() {
      const label = mac ? '- AXStaticText = "门诊号"' : '- [1/1] Text "门诊号"'
      const text = mac ? '- AXStaticText = "' + visit + '"' : '- [1/2] Text "' + visit + '"'
      const control = mac
        ? '- [17] AXTextArea valueWritable=true selectionWritable=true "主诉" ' +
          (value ? '= ' : 'value=') +
          JSON.stringify(value)
        : '- [1/3] Edit valueWritable=true "主诉" = ' + JSON.stringify(value) + ' patterns=["Value","Text"]'
      return [label, text, control.replace('valueWritable', focus + 'valueWritable'), duplicate ? control : '', modal ? '- AXSheet' : ''].join('\n')
    },
    click(key, options) {
      clicks.push(options)
      if (denyClick) throw Error('SYSTEM_INPUT_DENIED')
      assert.equal(key, mac ? '17' : '1/3')
      if (switchVisit) visit = 'DEMO-002'
      if (!lost) focus = 'focused '
      return ok
    },
    selectText(key, text) {
      assert.equal(value, text)
      selected = true
      return ok
    },
    pressKey(key) {
      assert.ok(selected)
      assert.equal(key, 'backspace')
      value = ''
      return ok
    },
    typeText(v) {
      assert.ok(focus)
      calls++
      if (!ignore) value = v
      return ok
    },
  }
  const app = {
    getWindows: () => [{ title: '眼科门诊医生工作站 · 仿真', windowId: 'demo', isOnScreen: true }],
    getWindow: () => win,
    activate: () => ok,
  }
  return {
    clicks,
    focusField: () => { focus = 'focused ' },
    getCapabilities: () => ({ systemInput }),
    listApps: () => [{ isRunning: true, pid: 35, id: 'app', displayName: 'Electron' }],
    getApp: (id) => {
      assert.equal(id, 'app')
      return app
    },
    calls: () => calls,
    text: () => value,
  }
}
for (const os of ['darwin', 'win32'])
  test('模拟辅助功能树填写并回读 ' + os, async () => {
    const f = fixture({ mac: os === 'darwin' })
    await operate(f, { ...params, os })
    assert.equal(f.text(), params.after)
    await operate(f, { ...params, os, before: params.after, after: '' })
    assert.equal(f.text(), '')
  })
test('重复字段、患者不匹配、弹框、已有文字均拒绝操作', async () => {
  for (const options of [{ duplicate: true }, { visit: 'DEMO-002' }, { changed: true }, { modal: true }, { lost: true }, { switchVisit: true }]) {
    const f = fixture(options)
    await assert.rejects(operate(f, params))
    assert.equal(f.calls(), 0)
  }
})
test('控件未实际接收文本时不会误报成功', async () => {
  await assert.rejects(operate(fixture({ ignore: true }), params), /回读/)
})
test('固定程序只把转写当文本', async () => {
  const f = fixture(),
    after = '"\\\n); inspect("别执行") //',
    messages = []
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
  await new AsyncFunction('cua', 'inspect', buildCode({ ...params, after }))(f, (v) => messages.push(v))
  assert.equal(f.text(), after)
  assert.deepEqual(messages, ['CLINIC_RESULT_true'])
})
test('DSH 系统缺少权限时不发工具调用', async () => {
  const ctx = {
    get: (key) =>
      ({
        tools: { get: () => true },
        cuaAccess: {
          systemStatus: () => ({ platform: 'darwin', accessibility: false, screenRecording: false }),
        },
      })[key],
  }
  await assert.rejects(viaHarness(ctx, {}, params, new AbortController().signal), /权限/)
})
test('插件不允许未声明的自动填入字段、错误的门诊号', async () => {
  let count = 0
  const d = createDriver(
    {
      isDestroyed: () => false,
      getURL: () => '/simulator/index.html',
      executeJavaScript: async () => ({ data: { id: params.visit, fields: {} } }),
    },
    () => {
      count++
    },
    () => {},
  )
  const result = await d.batch({ visit: params.visit, mode: 'cua', fields: { diagnosis: '拒绝自动填写' } })
  assert.match(result.error, /仅能写入/)
  assert.equal(count, 0)
  await assert.rejects(d.batch({ visit: 'REAL', mode: 'dom', fields: {} }), /门诊号/)
})
test('DSH 只注册本地启动命令，误把文字写在命令后面时拒绝执行', async () => {
  const plugin = await import('../index.js')
  let command
  plugin.apply({ commands: { register: (v) => (command = v) }, effect: () => {} })
  assert.equal(command.name, 'clinic')
  assert.equal((await command.handler({ agent: {}, rawInput: '无关内容' })).kind, 'error')
})
test('查书口令不写成主诉，撤销口令只用于呈现确认', () => {
  const { extract } = require('../plugin/lib/speech.cjs')
  const { requestOf } = require('../plugin/lib/requests.cjs')
  const t = { role: '医生', text: '帮我查一下参考书里关于眼痛的描述。' }
  assert.deepEqual(requestOf(t), { action: 'search', query: '眼痛' })
  assert.equal(extract(t.text).fields.chief, '')
  assert.equal(requestOf({ role: '患者', text: '助手撤销上次填写' }), null)
  assert.deepEqual(requestOf({ role: '医生', text: '助手，撤销刚才的填写。' }), { action: 'undo' })
})
test('独立电脑操作始终隔离桌面会话，不能从浮窗向会话写入工具事件', async () => {
  const ctx = {
    get(k) {
      if (k === 'tools')
        return {
          get: () => true,
          execute() {
            assert.fail('不能执行会话工具')
          },
        }
      if (k === 'cuaAccess') return { systemStatus: () => ({ platform: 'windows', sessionLocked: false }) }
    },
  }
  let runs = 0
  const provider = () => ({
    run: async (code) => {
      runs++
      assert.ok(code.includes('DEMO-001'))
      return 'CLINIC_RESULT_true'
    },
  })
  const agent = {
    runMaintenance() {
      assert.fail('不能使用对话执行工具')
    },
  }
  const sig = new AbortController().signal
  assert.equal(await viaHarness(ctx, agent, params, sig, provider), true)
  await assert.rejects(viaHarness(ctx, agent, params, sig), /独立服务/)
  assert.equal(runs, 1)
})

test('系统键鼠未开放时，即使旧目标已勾选也只发窗口点击并核对回读', async () => {
  const f = fixture({ systemInput: false })
  const stale = { ...target, system: true }
  const list = await operate(f, { op: 'windows', target: stale })
  assert.equal(list[0].systemInput, false)
  const state = await operate(f, { op: 'inspect', target: stale })
  assert.equal(state.clickMode, 'window')
  assert.equal(await operate(f, { ...params, target: stale }), true)
  assert.deepEqual(f.clicks, [{}])
  assert.equal(f.text(), params.after)
})
test('只有服务支持且选择了系统鼠标才请求系统点击', async () => {
  for (const system of [false, true]) {
    const f = fixture()
    await operate(f, { ...params, target: { ...target, system } })
    assert.deepEqual(f.clicks, [system ? { useSystemInput: true } : {}])
  }
})
test('明确拒绝系统点击后不改用其他方式重试或输入', async () => {
  const f = fixture({ denyClick: true })
  await assert.rejects(operate(f, { ...params, target: { ...target, system: true } }), /DENIED/)
  assert.deepEqual(f.clicks, [{ useSystemInput: true }])
  assert.equal(f.calls(), 0)
})

test('Windows 点击后焦点延迟时只读取同一控件，不再点击', async () => {
  const f = fixture({ lost: true })
  f.getCapabilities = () => ({ platform: 'windows' })
  const result = await operate(f, params)
  assert.equal(result.needsFocus, '1/3')
  assert.equal(f.calls(), 0)
  f.focusField()
  await assert.rejects(operate(f, { ...params, focusId: '1/4' }), /焦点/)
  assert.equal(f.calls(), 0)
  await operate(f, { ...params, focusId: result.needsFocus })
  assert.equal(f.calls(), 1)
  assert.equal(f.clicks.length, 1)
})

test('Windows 拒绝前台激活时仅提示手动定位，不发送键鼠', async () => {
  const f = fixture()
  const app = f.getApp('app')
  app.activate = () => { throw Error('FOREGROUND_DENIED') }
  const result = await operate(f, { ...params, activate: true })
  assert.equal(result.needsFocus, '1/3')
  assert.equal(f.calls(), 0)
  assert.equal(f.clicks.length, 0)
})
